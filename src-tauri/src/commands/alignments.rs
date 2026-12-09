use tauri::{AppHandle, State};

use libregene_core::enzyme;
use libregene_core::file_io;
use libregene_core::primer;

use crate::kernels::{
    alignment_reject_message, commit_computed_alignments, do_add_alignment_seq,
    do_remove_alignment, parse_align_algorithm,
};
use crate::payload::{
    alignment_mutation_response, filter_project, prune_orphan_bindings, with_project_meta,
    with_projects_list, ProjectParams,
};
use crate::state::{new_memory_project_id, validate_user_path, AppState, SEQ_EXTS};

// ---------------------------------------------------------------------------
// Tauri commands — alignments
// ---------------------------------------------------------------------------

#[tauri::command]
pub(crate) async fn add_alignment(
    webview_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    app_handle: AppHandle,
    project_id: String,
    path: String,
    algorithm: Option<String>,
) -> Result<serde_json::Value, String> {
    validate_user_path(&path, SEQ_EXTS)?;
    let result = add_alignments(
        webview_window,
        state,
        app_handle,
        project_id,
        vec![path],
        algorithm,
    )
    .await?;
    if result["added"].as_u64() == Some(1) {
        return Ok(result["data"].clone());
    }
    let error = result["failed"][0]["error"]
        .as_str()
        .unwrap_or("Alignment failed")
        .to_string();
    if error.starts_with("No significant alignment found") {
        return Err(error);
    }
    Ok(serde_json::json!({"error": error}))
}

type AlignmentFailure = (usize, String, String);

fn alignment_batch_response(
    added: usize,
    data: serde_json::Value,
    mut failures: Vec<AlignmentFailure>,
) -> serde_json::Value {
    failures.sort_by_key(|(index, _, _)| *index);
    let failed = failures
        .into_iter()
        .map(|(_, path, error)| serde_json::json!({"path": path, "error": error}))
        .collect::<Vec<_>>();
    serde_json::json!({"added": added, "failed": failed, "data": data})
}

fn alignment_batch_error(paths: &[String], error: &str) -> serde_json::Value {
    alignment_batch_response(
        0,
        serde_json::Value::Null,
        paths
            .iter()
            .enumerate()
            .map(|(index, path)| (index, path.clone(), error.to_string()))
            .collect(),
    )
}

#[tauri::command]
pub(crate) async fn add_alignments(
    webview_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    app_handle: AppHandle,
    project_id: String,
    paths: Vec<String>,
    algorithm: Option<String>,
) -> Result<serde_json::Value, String> {
    if paths.is_empty() {
        return Ok(serde_json::json!({"added": 0, "failed": [], "data": null}));
    }
    let algorithm = parse_align_algorithm(algorithm.as_deref());
    let (sequence, circular, expected_revision) = {
        let pm = state.pm.read().await;
        let Some(project) = pm.get_project_by_id(&project_id) else {
            return Ok(alignment_batch_error(&paths, "Project not found"));
        };
        if !project.is_dna() {
            return Ok(alignment_batch_error(
                &paths,
                &format!(
                    "Alignments are only supported for DNA projects; project '{}' is a {} project",
                    project_id, project.molecule_type
                ),
            ));
        }
        (
            project.sequence.clone(),
            project.topology == "circular",
            pm.template_revision(&project_id),
        )
    };

    let mut failures = Vec::new();
    let mut files = Vec::new();
    for (index, path) in paths.into_iter().enumerate() {
        match validate_user_path(&path, SEQ_EXTS) {
            Ok(ext) => files.push((index, path, ext)),
            Err(error) => failures.push((index, path, error)),
        }
    }

    let computed = tokio::task::spawn_blocking(move || {
        let mut parsed_files = Vec::new();
        for (index, path, ext) in files {
            let path_buf = std::path::PathBuf::from(&path);
            match file_io::parse_file(&path_buf) {
                Ok(project) if project.sequence.is_empty() => {
                    failures.push((index, path, "File contains no sequence".to_string()));
                }
                Ok(project) => parsed_files.push((index, path, path_buf, ext, project)),
                Err(error) => failures.push((index, path, error.to_string())),
            }
        }
        let reads = parsed_files
            .iter()
            .map(|(_, _, _, _, project)| (project.sequence.clone(), project.read_quality.clone()))
            .collect::<Vec<_>>();
        let results =
            libregene_core::align::align_queries_with_quality(&sequence, &reads, circular, algorithm);
        let mut alignments = Vec::new();
        for ((index, path, path_buf, ext, _), result) in parsed_files.into_iter().zip(results) {
            match result {
                Ok(mut aln) => {
                    aln.name = path_buf
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("alignment")
                        .to_string();
                    if ext == "ab1" {
                        aln.trace_path = Some(path.clone());
                    }
                    alignments.push((index, path, aln));
                }
                Err(error) => failures.push((index, path, alignment_reject_message(error))),
            }
        }
        (alignments, failures)
    })
    .await
    .map_err(|e| format!("task join error: {}", e))?;
    let (computed, mut failures) = computed;

    if computed.is_empty() {
        return Ok(alignment_batch_response(
            0,
            serde_json::Value::Null,
            failures,
        ));
    }

    let (computed_paths, alignments): (Vec<(usize, String)>, Vec<_>) = computed
        .into_iter()
        .map(|(index, path, aln)| ((index, path), aln))
        .unzip();
    let committed =
        commit_computed_alignments(&state.pm, &project_id, expected_revision, alignments).await;
    let Some(committed_ids) = committed else {
        failures.extend(computed_paths.into_iter().map(|(index, path)| {
            (
                index,
                path,
                "Project changed while aligning; retry the alignment".to_string(),
            )
        }));
        return Ok(alignment_batch_response(
            0,
            serde_json::Value::Null,
            failures,
        ));
    };

    crate::payload::broadcast_project_change_arcs_excluding_source(
        &app_handle,
        &state.pm,
        &state.agent_tabs,
        &project_id,
        Some(webview_window.label()),
    )
    .await;
    let data = alignment_mutation_response(&state.pm, &state.agent_tabs, &project_id).await;
    Ok(alignment_batch_response(
        committed_ids.len(),
        data,
        failures,
    ))
}

#[tauri::command]
pub(crate) async fn add_alignment_seq(
    webview_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    app_handle: AppHandle,
    project_id: String,
    name: String,
    seq: String,
    algorithm: Option<String>,
) -> Result<serde_json::Value, String> {
    let algorithm = parse_align_algorithm(algorithm.as_deref());

    do_add_alignment_seq(
        &app_handle,
        &state.pm,
        &state.agent_tabs,
        Some(webview_window.label()),
        &project_id,
        name,
        seq,
        None,
        None,
        algorithm,
    )
    .await
    .map(|(payload, _)| payload)
}

#[tauri::command]
pub(crate) async fn remove_alignment(
    webview_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    app_handle: AppHandle,
    project_id: String,
    alignment_id: String,
) -> Result<serde_json::Value, String> {
    do_remove_alignment(
        &app_handle,
        &state.pm,
        &state.agent_tabs,
        Some(webview_window.label()),
        &project_id,
        alignment_id,
    )
    .await
}

/// Load the chromatogram (trace channels + peak positions) of an .ab1 file.
/// Traces are fetched lazily by the frontend and never travel inside the
/// project payload — a single read is ~100 KB of sample data.
/// Chromatogram model/parsing ported from GenePad (https://github.com/GenePad),
/// provided by the GenePad team / https://github.com/Masterchiefm.
#[tauri::command]
pub(crate) async fn get_chromatogram(
    path: String,
) -> Result<libregene_core::models::Chromatogram, String> {
    validate_user_path(&path, &["ab1"])?;
    tokio::task::spawn_blocking(move || {
        libregene_core::file_io::ensure_within_size_limit(std::path::Path::new(&path))
            .map_err(|e| e.to_string())?;
        let data = std::fs::read(&path).map_err(|e| e.to_string())?;
        libregene_core::file_io::ab1::extract_chromatogram(&data).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("task join error: {}", e))?
}

// ---------------------------------------------------------------------------
// Tauri commands — SnapGene history snapshots
// ---------------------------------------------------------------------------

/// Whether `project_id` refers to a project opened from a `.dna` file (the
/// project id of a file-opened project is its path).
fn is_snapgene_dna_path(project_id: &str) -> bool {
    std::path::Path::new(project_id)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("dna"))
}

/// The SnapGene history of `project_id` for the Snapshots dialog: the
/// in-memory subtree a snapshot project carries wins, otherwise the source
/// `.dna` file is re-read on demand — snapshot sequences never travel with
/// get_project/broadcast payloads. `entries` is null when there is none.
#[tauri::command]
pub(crate) async fn get_snapgene_history(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<serde_json::Value, String> {
    let file_backed;
    {
        let pm = state.pm.read().await;
        let project = pm
            .get_project_by_id(&project_id)
            .ok_or("project not found")?;
        if let Some(history) = &project.snapgene_history {
            return Ok(serde_json::json!({ "entries": history.entries }));
        }
        file_backed = project.is_dna() && is_snapgene_dna_path(&project_id);
    }
    if !file_backed {
        return Ok(serde_json::json!({ "entries": null }));
    }
    let path = std::path::PathBuf::from(&project_id);
    let result = tokio::task::spawn_blocking(move || {
        libregene_core::file_io::ensure_within_size_limit(&path).map_err(|e| e.to_string())?;
        let data = std::fs::read(&path).map_err(|e| e.to_string())?;
        Ok::<_, String>(
            libregene_core::file_io::snapgene_history::parse_snapgene_history(&data)
                .map(|history| history.entries),
        )
    })
    .await
    .map_err(|e| format!("task join error: {}", e))?;
    match result {
        Ok(entries) => Ok(serde_json::json!({ "entries": entries })),
        Err(e) => Ok(serde_json::json!({ "error": e })),
    }
}

/// Open one SnapGene history snapshot as a new in-memory project: sequence +
/// snapshot-time features/primers/topology, plus the node's complete subtree
/// history carried along (root = the snapshot) so nested snapshots stay
/// openable — GenePad's "open snapshot as independent document" semantics.
/// Works both on `.dna`-file projects and on snapshot projects themselves.
/// The virtual id `snapshot-<millis>-<counter>` has no file extension, so the
/// first save always goes through Save As.
#[tauri::command]
pub(crate) async fn open_snapgene_snapshot(
    state: State<'_, AppState>,
    project_id: String,
    node_id: u32,
) -> Result<serde_json::Value, String> {
    enum Source {
        Memory(libregene_core::models::SnapGeneHistoryData),
        File(std::path::PathBuf),
    }
    let source = {
        let pm = state.pm.read().await;
        let project = pm
            .get_project_by_id(&project_id)
            .ok_or("project not found")?;
        if let Some(history) = &project.snapgene_history {
            Source::Memory(history.clone())
        } else if project.is_dna() && is_snapgene_dna_path(&project_id) {
            Source::File(std::path::PathBuf::from(&project_id))
        } else {
            return Ok(serde_json::json!({
                "error": "this project has no SnapGene history (only .dna files and opened snapshots carry one)"
            }));
        }
    };
    let result = tokio::task::spawn_blocking(move || {
        let history = match source {
            Source::Memory(history) => history,
            Source::File(path) => {
                libregene_core::file_io::ensure_within_size_limit(&path)
                    .map_err(|e| e.to_string())?;
                let data = std::fs::read(&path).map_err(|e| e.to_string())?;
                libregene_core::file_io::snapgene_history::parse_snapgene_history(&data)
                    .ok_or("this file carries no SnapGene history")?
            }
        };
        let mut project = libregene_core::file_io::snapgene_history::snapshot_project_from_history(
            &history, node_id,
        )
        .ok_or("snapshot not found (its sequence may be unavailable)")?;
        enzyme::recompute(&mut project);
        primer::recompute(&mut project);
        libregene_core::translate::refresh_feature_translations(&mut project);
        Ok::<_, String>(project)
    })
    .await
    .map_err(|e| format!("task join error: {}", e))?;
    let project = match result {
        Ok(p) => p,
        Err(e) => return Ok(serde_json::json!({ "error": e })),
    };

    let id = new_memory_project_id("snapshot");

    let params = ProjectParams {
        enzyme_filter: Some("all".to_string()),
        row_start: None,
        row_end: None,
        cpl: None,
    };
    let mut return_data = filter_project(&project, &params);
    if let Some(ref mut map) = return_data.as_object_mut() {
        map.insert("id".to_string(), serde_json::json!(id));
    }

    let (projects, active_id) = {
        let mut pm = state.pm.write().await;
        if let Err(e) = pm.load(&id, project) {
            return Ok(serde_json::json!({ "error": e }));
        }
        return_data = with_project_meta(return_data, &pm, &id);
        (pm.list_projects(), pm.active_id().map(|s| s.to_string()))
    };
    // The load may have evicted another project; drop its bindings.
    prune_orphan_bindings(&state.pm, &state.agent_tabs, &state.workspace).await;

    Ok(with_projects_list(
        return_data,
        &projects,
        active_id.as_deref(),
    ))
}
