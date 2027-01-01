use std::sync::Arc;

use serde::{Deserialize, Serialize};
#[cfg(test)]
use std::collections::HashMap;
#[cfg(test)]
use tauri::Manager;
use tauri::{AppHandle, Runtime};
use tokio::sync::RwLock;

use libregene_core::enzyme;
use libregene_core::file_io;
use libregene_core::models::{Feature, Primer, ProjectData, Segment};
use libregene_core::primer;
use libregene_core::project::ProjectManager;

use crate::payload::{
    alignment_mutation_response, broadcast_project_change_arcs,
    broadcast_project_change_arcs_excluding_source, broadcast_project_change_arcs_without_payload,
    broadcast_project_list_arcs, feature_mutation_response, filter_project,
    filter_project_without_enzymes, primer_mutation_response, prune_orphan_bindings,
    sidebar_project_list, with_mutation_meta, with_project_meta, with_projects_list, MutationField,
    ProjectParams,
};
use crate::state::{
    new_memory_project_id, normalize_project_path, validate_user_path, AgentTabs,
    CODON_OUTPUT_EXTS, SEQ_EXTS,
};

// ---------------------------------------------------------------------------
// Shared mutation/analysis cores — called by both the Tauri commands and the
// MCP server so every path goes through identical logic (recompute, dirty,
// broadcast). Each mirrors the command it was extracted from.
// ---------------------------------------------------------------------------

pub(crate) async fn do_open_file(
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    workspace: &crate::mcp::Workspace,
    path: String,
    record_index: Option<usize>,
    methylation_systems: Option<Vec<String>>,
    methylation_overlap: Option<i64>,
) -> Result<serde_json::Value, String> {
    validate_user_path(&path, SEQ_EXTS)?;
    let path = normalize_project_path(&path)?;
    let id = match record_index {
        // A split multi-record FASTA opens each record as its own project; the
        // project id must differ from the file path and from sibling records.
        Some(i) => format!("{}#record-{}", path, i),
        None => path.clone(),
    };
    let path_buf = std::path::PathBuf::from(&path);

    let result = tokio::task::spawn_blocking(move || -> Result<ProjectData, String> {
        let mut project = match record_index {
            Some(i) => {
                let ext = path_buf
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                let molecule_type = if ext == "faa" { "protein" } else { "dna" };
                let records =
                    file_io::fasta::parse_fasta_all_with_molecule_type(&path_buf, molecule_type)
                        .map_err(|e| e.to_string())?;
                records
                    .into_iter()
                    .nth(i)
                    .ok_or_else(|| format!("record index {} out of range", i))?
            }
            None => file_io::parse_file(&path_buf).map_err(|e| e.to_string())?,
        };
        if let Some(systems) = methylation_systems {
            project.methylation_systems = systems
                .into_iter()
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty())
                .collect();
        }
        if let Some(overlap) = methylation_overlap {
            project.methylation_overlap = overlap;
        }
        project.derived.enzymes.clear();
        if project.project_kind != "msa" {
            primer::recompute(&mut project);
        }
        Ok(project)
    })
    .await
    .map_err(|e| format!("task join error: {}", e))?;

    match result {
        Ok(project) => {
            let params = ProjectParams {
                enzyme_filter: Some("all".to_string()),
                row_start: None,
                row_end: None,
                cpl: None,
            };
            let mut return_data = filter_project_without_enzymes(&project, &params);
            return_data["id"] = serde_json::json!(id);

            let (projects, active_id) = {
                let mut pm = pm.write().await;
                // Reopening a file whose in-memory copy has unsaved changes
                // would silently discard them — refuse instead.
                if pm.is_dirty(&id) {
                    return Ok(serde_json::json!({
                        "error": "Project is already open with unsaved changes; save or discard them before reopening the file"
                    }));
                }
                if let Err(e) = pm.load(&id, project) {
                    return Ok(serde_json::json!({"error": e}));
                }
                if let Some(project) = pm.get_project_mut_by_id(&id) {
                    project.derived.template_revision = 0;
                }
                // A fresh load reflects the file on disk — clear any stale
                // dirty marker from a previous in-memory incarnation.
                pm.mark_clean(&id);
                return_data = with_project_meta(return_data, &pm, &id);
                (pm.list_projects(), pm.active_id().map(|s| s.to_string()))
            };
            // The load may have evicted another project; drop its bindings.
            prune_orphan_bindings(pm, agent_tabs, workspace).await;

            Ok(with_projects_list(
                return_data,
                &projects,
                active_id.as_deref(),
            ))
        }
        Err(e) => Ok(serde_json::json!({"error": e})),
    }
}

/// A feature to embed in a newly created project (see `create_project`).
/// Coordinates are 0-based inclusive; origin-wrapping features arrive as
/// multiple `segments`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewFeatureInput {
    pub name: String,
    pub ftype: String,
    pub color: String,
    pub strand: String,
    pub segments: Vec<Segment>,
}

/// Convert a [`NewFeatureInput`] into a project [`Feature`], deriving the
/// overall bounds from the segment list. None for empty segments. Bounds come
/// from the first segment's start and the last segment's end (segments are in
/// encoding order), so an origin-wrapping feature keeps its `start > end`
/// semantics instead of being flattened by min/max.
fn feature_from_input(input: NewFeatureInput, id: &str) -> Option<Feature> {
    if input.segments.is_empty() {
        return None;
    }
    let start = input.segments.first().map(|s| s.start).unwrap_or(0);
    let end = input.segments.last().map(|s| s.end).unwrap_or(0);
    Some(Feature {
        id: id.to_string(),
        name: input.name,
        start,
        end,
        color: input.color,
        ftype: input.ftype,
        segments: input.segments,
        strand: input.strand,
        notes: String::new(),
        translation: String::new(),
        qualifiers: Vec::new(),
    })
}

/// Create a new in-memory project from pasted sequence (empty-page "New
/// Sequence"). The virtual id is `untitled-{millis}-{counter}` (no extension) so the
/// frontend canDirectSave check fails and the first save goes through
/// Save As + rekey_project. IDs include a process-local counter so concurrent
/// creation cannot replace an existing unsaved project. Returns the same shape
/// as `do_open_file` plus the generated project id.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn do_create_project(
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    workspace: &crate::mcp::Workspace,
    name: String,
    sequence: String,
    molecule_type: String,
    topology: String,
    features: Vec<NewFeatureInput>,
) -> Result<serde_json::Value, String> {
    let seq = sequence.to_ascii_uppercase();
    if seq.is_empty() {
        return Ok(serde_json::json!({"error": "Sequence is empty"}));
    }
    let molecule = molecule_type.trim().to_ascii_lowercase();
    let molecule_type = match molecule.as_str() {
        "rna" | "protein" => molecule,
        _ => "dna".to_string(),
    };
    // RNA/Protein are single-strand: always linear. DNA honors the toggle.
    let topo = topology.trim().to_ascii_lowercase();
    let topology = if molecule_type == "dna" && topo != "linear" {
        "circular".to_string()
    } else {
        "linear".to_string()
    };

    let length = seq.len() as i64;
    for f in &features {
        for s in &f.segments {
            if s.start < 0 || s.end < 0 || s.start >= length || s.end >= length {
                return Ok(serde_json::json!({
                    "error": format!(
                        "feature '{}' segment {}..{} is out of bounds for a sequence of length {} (1-based inclusive)",
                        f.name, s.start + 1, s.end + 1, length
                    )
                }));
            }
        }
        // Encoding order (same shape annotate.rs emits): linear segments
        // ascending; an origin-wrapping feature leads with its tail, the one
        // descending transition marking the origin. Out-of-order segments
        // would make the first/last-derived bounds wrong (a phantom wrap).
        let descents = f
            .segments
            .windows(2)
            .filter(|w| w[1].start < w[0].start)
            .count();
        let ordered = f.segments.iter().all(|s| s.start <= s.end)
            && descents <= 1
            && (descents == 0
                || f.segments.first().unwrap().start > f.segments.last().unwrap().end);
        if !ordered {
            return Ok(serde_json::json!({
                "error": format!(
                    "feature '{}' segments are not in encoding order (ascending starts; a wrapping feature leads with its tail)",
                    f.name
                )
            }));
        }
    }

    let features: Vec<Feature> = features
        .into_iter()
        .enumerate()
        .filter_map(|(i, f)| feature_from_input(f, &format!("feature_{}", i)))
        .collect();

    let id = new_memory_project_id("untitled");

    let mut project = ProjectData {
        name,
        sequence: seq,
        length,
        topology,
        molecule_type,
        features,
        ..Default::default()
    };
    let computed = tokio::task::spawn_blocking(move || {
        enzyme::recompute(&mut project);
        primer::recompute(&mut project);
        libregene_core::translate::refresh_feature_translations(&mut project);
        project
    })
    .await
    .map_err(|e| format!("task join error: {}", e))?;

    let params = ProjectParams {
        enzyme_filter: Some("all".to_string()),
        row_start: None,
        row_end: None,
        cpl: None,
    };
    let mut return_data = filter_project(&computed, &params);
    if let Some(ref mut map) = return_data.as_object_mut() {
        map.insert("id".to_string(), serde_json::json!(id));
        map.insert("dirty".to_string(), serde_json::json!(true));
    }

    let (projects, active_id) = {
        let mut pm = pm.write().await;
        if let Err(e) = pm.load(&id, computed) {
            return Ok(serde_json::json!({"error": e}));
        }
        // New in-memory projects start dirty so closing them prompts a save.
        pm.mark_dirty(&id);
        return_data = with_project_meta(return_data, &pm, &id);
        (pm.list_projects(), pm.active_id().map(|s| s.to_string()))
    };
    // The load may have evicted another project; drop its bindings.
    prune_orphan_bindings(pm, agent_tabs, workspace).await;

    Ok(with_projects_list(
        return_data,
        &projects,
        active_id.as_deref(),
    ))
}

fn save_lock(key: &str) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    > = std::sync::OnceLock::new();
    let locks = LOCKS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    locks
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(key.to_string())
        .or_default()
        .clone()
}

pub(crate) async fn do_save_file(
    pm: &Arc<RwLock<ProjectManager>>,
    project_id: String,
    path: String,
    rekey: bool,
) -> Result<serde_json::Value, String> {
    let ext = validate_user_path(&path, CODON_OUTPUT_EXTS)?;
    let path = normalize_project_path(&path)?;
    let save_path = std::path::PathBuf::from(&path);
    let normalized_source_id =
        if project_id.starts_with("untitled-") || project_id.starts_with("snapshot-") {
            project_id.clone()
        } else {
            normalize_project_path(&project_id).unwrap_or_else(|_| project_id.clone())
        };
    let save_as = normalized_source_id != path;
    let mut lock_keys = vec![normalized_source_id.clone(), path.clone()];
    lock_keys.sort();
    lock_keys.dedup();
    let locks = lock_keys
        .iter()
        .map(|key| save_lock(key))
        .collect::<Vec<_>>();
    let mut _guards = Vec::with_capacity(locks.len());
    for lock in &locks {
        _guards.push(lock.lock().await);
    }

    if rekey && save_as {
        let target_open = pm.read().await.get_project_by_id(&path).is_some();
        if target_open {
            return Ok(serde_json::json!({
                "error": "The target file is already open as another project; close it before saving over it"
            }));
        }
    }

    let (project, saved_revision) = {
        let pm = pm.read().await;
        let project = pm.get_project_by_id(&project_id).cloned();
        let revision = pm.revision(&project_id);
        (project, revision)
    };
    let Some(snapshot) = project else {
        return Ok(serde_json::json!({"error": "Project not found"}));
    };
    if snapshot.project_kind == "msa"
        && (!matches!(ext.as_str(), "fa" | "fasta")
            || !file_io::fasta::is_msa_fasta_path(&save_path))
    {
        return Ok(
            serde_json::json!({"error": "MSA projects must be saved as .msa.fa or .msa.fasta"}),
        );
    }
    if snapshot.project_kind != "msa" && matches!(ext.as_str(), "fa" | "fasta") {
        return Ok(
            serde_json::json!({"error": "Single-sequence projects must be saved as GenBank"}),
        );
    }
    if snapshot.project_kind != "msa" && snapshot.molecule_type == "protein" && ext != "gpt" {
        return Ok(serde_json::json!({
            "error": "Protein projects must be saved as .gpt (GenBank protein format); .gbk/.gb cannot represent an amino-acid sequence"
        }));
    }

    let new_name = if save_as {
        save_path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .map(|s| s.strip_suffix(".msa").unwrap_or(&s).to_string())
            .map(|s| s.strip_suffix(".libregene").unwrap_or(&s).to_string())
    } else {
        None
    };
    let mut output = snapshot;
    libregene_core::translate::refresh_feature_translations(&mut output);
    if let Some(ref n) = new_name {
        output.name = n.clone();
    }
    let write_path = save_path.clone();
    let write_ext = ext.clone();
    let result = tokio::task::spawn_blocking(move || {
        if output.project_kind == "msa" {
            file_io::fasta::write_msa_fasta(&output, &write_path, false)
        } else if write_ext == "gpt" {
            file_io::gpt::write_gpt(&output, &write_path)
        } else {
            file_io::gbk::write_gbk(&output, &write_path)
        }
    })
    .await
    .map_err(|e| format!("task join error: {}", e))?;
    if let Err(e) = result {
        return Ok(serde_json::json!({"error": e.to_string()}));
    }

    let mut final_id = project_id.clone();
    let mut rekeyed_from = None;
    let (dirty, current_revision) = {
        let mut pm = pm.write().await;
        let unchanged = pm.revision(&project_id) == saved_revision;
        if rekey && save_as {
            if !pm.rename_id(&project_id, &path) {
                return Ok(serde_json::json!({
                    "error": "Save As could not rekey the project because the target project is already open"
                }));
            }
            rekeyed_from = Some(project_id.clone());
            final_id = path.clone();
        }
        if unchanged && (rekey || !save_as) {
            pm.mark_clean(&final_id);
            if let Some(n) = new_name {
                if let Some(live) = pm.get_project_mut_by_id(&final_id) {
                    live.name = n;
                }
            }
        }
        if let Some(live) = pm.get_project_mut_by_id(&final_id) {
            libregene_core::translate::refresh_feature_translations(live);
        }
        (pm.is_dirty(&final_id), pm.revision(&final_id))
    };
    let bytes = std::fs::metadata(&save_path).map(|m| m.len()).unwrap_or(0);
    Ok(serde_json::json!({
        "status": "ok",
        "projectId": final_id,
        "savedRevision": saved_revision,
        "currentRevision": current_revision,
        "dirty": dirty,
        "rekeyedFrom": rekeyed_from,
        "bytesWritten": bytes,
    }))
}

/// CAS write-back of the off-lock recomputed fields after a sequence edit:
/// land only when the live sequence still equals the one the recompute ran
/// on — a concurrent edit that landed in between triggered its own recompute,
/// so writing stale results back would clobber the newer state. Primers merge
/// by id: a concurrently added primer survives, a concurrently deleted one
/// stays gone, existing ones get their fresh binding sites.
fn merge_recomputed_after_edit(live: &mut ProjectData, computed: ProjectData) -> bool {
    if live.sequence != computed.sequence {
        return false;
    }
    live.derived.enzymes = computed.derived.enzymes;
    for cp in computed.primers {
        if let Some(pr) = live.primers.iter_mut().find(|pr| pr.id == cp.id) {
            *pr = cp;
        }
    }
    // Refresh translations on features still at their cloned coordinates;
    // features edited concurrently keep their state.
    for cf in &computed.features {
        if let Some(f) = live
            .features
            .iter_mut()
            .find(|f| f.id == cf.id && f.start == cf.start && f.end == cf.end)
        {
            f.translation = cf.translation.clone();
        }
    }
    // Alignments recomputed against the edited template; merge by id so a
    // concurrently added/removed alignment survives.
    for ca in &computed.alignments {
        if let Some(a) = live.alignments.iter_mut().find(|a| a.id == ca.id) {
            *a = ca.clone();
        }
    }
    true
}

fn commit_recomputed_project(
    pm: &mut ProjectManager,
    project_id: &str,
    expected_revision: u64,
    computed: ProjectData,
) -> bool {
    if pm.revision(project_id) != expected_revision {
        return false;
    }
    let template_revision = pm.template_revision(project_id);
    let Some(live) = pm.get_project_mut_by_id(project_id) else {
        return true;
    };
    let merged = merge_recomputed_after_edit(live, computed);
    if merged {
        live.derived.template_revision = template_revision;
    }
    merged
}

/// Clone the project, recompute enzymes/primers/translations/alignments
/// off-lock, CAS write the computed fields back and broadcast. Shared by
/// do_update_sequence and the MCP edit_sequence path (which writes the
/// sequence inside its own critical section, then calls this).
pub(crate) async fn recompute_after_sequence_change<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    exclude_source_payload: bool,
) -> Result<(), String> {
    loop {
        let (project_clone, expected_revision) = {
            let pm = pm.read().await;
            let revision = pm.revision(project_id);
            let project = pm.get_project_by_id(project_id).map(|p| ProjectData {
                // enzyme::recompute below rebuilds the whole enzyme list from the
                // embedded database, so cloning the existing Vec<Enzyme> (the
                // single heaviest field on large plasmids) is pure waste.
                // primers are NOT skipped: primer::recompute reads the existing
                // primer definitions to recompute their binding sites.
                derived: Default::default(),
                name: p.name.clone(),
                definition: p.definition.clone(),
                keywords: p.keywords.clone(),
                lab_host: p.lab_host.clone(),
                sequence: p.sequence.clone(),
                length: p.length,
                topology: p.topology.clone(),
                molecule_type: p.molecule_type.clone(),
                project_kind: p.project_kind.clone(),
                msa_rows: p.msa_rows.clone(),
                msa_aligned: p.msa_aligned,
                reference_row_id: p.reference_row_id.clone(),
                features: p.features.clone(),
                primers: p.primers.clone(),
                alignments: p.alignments.clone(),
                methylation_systems: p.methylation_systems.clone(),
                methylation_overlap: p.methylation_overlap,
                roi: p.roi,
                trace_path: p.trace_path.clone(),
                read_quality: p.read_quality.clone(),
                snapgene_history: p.snapgene_history.clone(),
                text_colors_top: p.text_colors_top.clone(),
                text_colors_bottom: p.text_colors_bottom.clone(),
            });
            (project, revision)
        };

        let Some(mut p) = project_clone else {
            break;
        };
        let computed = tokio::task::spawn_blocking(move || {
            enzyme::recompute(&mut p);
            primer::recompute(&mut p);
            libregene_core::translate::refresh_feature_translations(&mut p);
            libregene_core::align::realign_project(&mut p);
            p
        })
        .await
        .map_err(|e| format!("task join error: {}", e))?;

        // A concurrent edit invalidates only this attempt. Retry from the live
        // snapshot so derived data eventually catches up with the latest edit.
        let committed = {
            let mut pm = pm.write().await;
            commit_recomputed_project(&mut pm, project_id, expected_revision, computed)
        };
        if committed {
            break;
        }
    }

    if source == Some(crate::session_log::SESSION_ROLLBACK_SOURCE) {
        broadcast_project_change_arcs_without_payload(
            app_handle, pm, agent_tabs, project_id, source,
        )
        .await;
    } else if exclude_source_payload {
        broadcast_project_change_arcs_excluding_source(
            app_handle, pm, agent_tabs, project_id, source,
        )
        .await;
    } else {
        broadcast_project_change_arcs(app_handle, pm, agent_tabs, project_id, source).await;
    }
    Ok(())
}

async fn sequence_mutation_response(
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    project_id: &str,
    enzymes_stale: bool,
) -> Result<serde_json::Value, String> {
    let result = {
        let pm = pm.read().await;
        let params = ProjectParams {
            enzyme_filter: Some("all".to_string()),
            row_start: None,
            row_end: None,
            cpl: None,
        };
        let data = pm
            .get_project_by_id(project_id)
            .map(|p| filter_project_without_enzymes(p, &params))
            .unwrap_or_else(|| serde_json::json!({"error": "Project not found after update"}));
        let mut result = with_mutation_meta(
            data,
            &pm,
            project_id,
            &[
                MutationField::Sequence,
                MutationField::Features,
                MutationField::Primers,
                MutationField::Alignments,
                MutationField::TextColorsTop,
                MutationField::TextColorsBottom,
            ],
        );
        if let Some(map) = result.as_object_mut() {
            map.insert("enzymesStale".to_string(), serde_json::json!(enzymes_stale));
        }
        result
    };
    let (projects, active_id) = sidebar_project_list(pm, agent_tabs).await;
    Ok(with_projects_list(result, &projects, active_id.as_deref()))
}

/// Replace a project's sequence (and optionally its whole primer list, e.g.
/// an undo/redo snapshot — `Some` replaces `p.primers` wholesale and binding
/// sites are recomputed; `None` keeps the current primers), recompute
/// enzymes/primers/translations/alignments off-lock, write the computed
/// fields back under a sequence CAS (a stale recompute is dropped), mark
/// dirty and broadcast.
#[allow(clippy::too_many_arguments)]
async fn update_sequence_inner<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: String,
    sequence: String,
    primers: Option<Vec<Primer>>,
    expected_sequence: Option<&str>,
) -> Result<serde_json::Value, String> {
    let sequence_changed = {
        let mut pm = pm.write().await;
        let mut changed = false;
        if let Some(p) = pm.get_project_mut_by_id(&project_id) {
            if let Some(expected) = expected_sequence {
                if p.sequence != expected {
                    return Err(
                        "Sequence changed since codon optimization started; preview again before applying"
                            .to_string(),
                    );
                }
            }
            changed = p.sequence != sequence;
            p.sequence = sequence;
            p.length = p.sequence.len() as i64;
            if let Some(primers) = primers {
                p.primers = primers;
            }
            pm.bump_template_revision(&project_id);
            pm.mark_dirty(&project_id);
        }
        changed
    };

    recompute_after_sequence_change(app_handle, pm, agent_tabs, source, &project_id, true).await?;

    sequence_mutation_response(pm, agent_tabs, &project_id, sequence_changed).await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn do_update_sequence<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: String,
    sequence: String,
    primers: Option<Vec<Primer>>,
) -> Result<serde_json::Value, String> {
    update_sequence_inner(
        app_handle, pm, agent_tabs, source, project_id, sequence, primers, None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn do_update_sequence_if_unchanged<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: String,
    expected_sequence: &str,
    sequence: String,
) -> Result<serde_json::Value, String> {
    update_sequence_inner(
        app_handle,
        pm,
        agent_tabs,
        source,
        project_id,
        sequence,
        None,
        Some(expected_sequence),
    )
    .await
}

pub(crate) async fn do_transform_sequence<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    transform: libregene_core::sequence_transform::SequenceTransform,
) -> Result<serde_json::Value, String> {
    {
        let mut pm = pm.write().await;
        let Some(project) = pm.get_project_mut_by_id(project_id) else {
            return Err(format!("Project not found: {}", project_id));
        };
        libregene_core::sequence_transform::transform_sequence(project, transform)?;
        pm.bump_template_revision(project_id);
        pm.mark_dirty(project_id);
    }

    recompute_after_sequence_change(app_handle, pm, agent_tabs, source, project_id, true).await?;
    sequence_mutation_response(pm, agent_tabs, project_id, true).await
}

/// Refresh only the derived enzyme list, computing it first when an open or
/// edit invalidated the cache. The editor asks after painting the lightweight
/// project response.
pub(crate) async fn do_get_enzymes(
    pm: &Arc<RwLock<ProjectManager>>,
    project_id: &str,
) -> Result<serde_json::Value, String> {
    loop {
        let (mut snapshot, expected_revision) = {
            let pm = pm.read().await;
            let Some(project) = pm.get_project_by_id(project_id) else {
                return Ok(serde_json::json!({"error": "Project not found"}));
            };
            if pm.derived_is_current(project_id) {
                return Ok(serde_json::json!({
                    "projectId": project_id,
                    "revision": pm.revision(project_id),
                    "enzymeCount": project.derived.enzymes.len(),
                    "enzymes": &project.derived.enzymes,
                }));
            }
            (
                ProjectData {
                    sequence: project.sequence.clone(),
                    topology: project.topology.clone(),
                    molecule_type: project.molecule_type.clone(),
                    methylation_systems: project.methylation_systems.clone(),
                    methylation_overlap: project.methylation_overlap,
                    ..Default::default()
                },
                pm.revision(project_id),
            )
        };

        let computed = tokio::task::spawn_blocking(move || {
            enzyme::recompute(&mut snapshot);
            snapshot.derived.enzymes
        })
        .await
        .map_err(|e| format!("task join error: {}", e))?;

        let mut pm = pm.write().await;
        if pm.revision(project_id) == expected_revision {
            let template_revision = pm.template_revision(project_id);
            if let Some(project) = pm.get_project_mut_by_id(project_id) {
                project.derived.enzymes = computed;
                project.derived.template_revision = template_revision;
            }
        }
    }
}

pub(crate) async fn do_activate_project(
    pm: &Arc<RwLock<ProjectManager>>,
    id: String,
) -> Result<serde_json::Value, String> {
    let activated = {
        let mut pm = pm.write().await;
        pm.activate_project(&id)
    };
    if !activated {
        return Ok(serde_json::json!({"error": format!("project not found: {}", id)}));
    }

    let result = {
        let pm = pm.read().await;
        match pm.get_project() {
            Some(p) => {
                let projects = pm.list_projects();
                let active_id = pm.active_id().map(|s| s.to_string());
                let params = ProjectParams {
                    enzyme_filter: Some("all".to_string()),
                    row_start: None,
                    row_end: None,
                    cpl: None,
                };
                let mut filtered = filter_project(p, &params);
                if let Some(ref mut map) = filtered.as_object_mut() {
                    map.insert(
                        "projects".to_string(),
                        serde_json::to_value(&projects).unwrap_or_default(),
                    );
                    map.insert(
                        "activeId".to_string(),
                        serde_json::to_value(&active_id).unwrap_or_default(),
                    );
                }
                filtered
            }
            None => serde_json::json!({"error": "project not found"}),
        }
    };

    Ok(result)
}

/// Close (unload) a project and broadcast. `force` is required to close a
/// project with unsaved changes — the dirty check and the removal happen in
/// the same `pm` write critical section so a concurrent mutation cannot slip
/// in between (TOCTOU).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn do_delete_project<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    workspace: &crate::mcp::Workspace,
    source: Option<&str>,
    id: String,
    force: bool,
) -> Result<serde_json::Value, String> {
    enum Outcome {
        Closed,
        Dirty,
        Missing,
    }
    let outcome = {
        let mut pm = pm.write().await;
        if pm.get_project_by_id(&id).is_none() {
            Outcome::Missing
        } else if pm.is_dirty(&id) && !force {
            Outcome::Dirty
        } else {
            pm.close_project(&id);
            Outcome::Closed
        }
    };
    match outcome {
        Outcome::Closed => {
            {
                let mut at = agent_tabs.write().await;
                at.remove(&id);
            }
            // Workspace fragments extracted from this project die with it.
            crate::mcp::remove_fragments_of(workspace, &id).await;
            crate::session_log::remove_project(app_handle, &id).await;
            broadcast_project_list_arcs(app_handle, pm, agent_tabs, source).await;
            Ok(serde_json::json!({"status": "ok"}))
        }
        Outcome::Dirty => Ok(serde_json::json!({
            "error": "Project has unsaved changes — save_file first, or pass force: true to discard them"
        })),
        Outcome::Missing => Ok(serde_json::json!({"error": "project not found"})),
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn do_add_features_with_history<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    features: Vec<Feature>,
    record_history: bool,
) -> Result<serde_json::Value, String> {
    // Merge inside the write lock: cloning the feature list under a read
    // lock and overwriting it in a later write lock would silently drop
    // concurrent feature additions/removals landing between the two locks.
    {
        let mut pm = pm.write().await;
        if let Some(p) = pm.get_project_mut_by_id(project_id) {
            let existing_ids: std::collections::HashSet<String> =
                p.features.iter().map(|f| f.id.clone()).collect();
            for feature in features {
                if existing_ids.contains(&feature.id) {
                    if let Some(pos) = p.features.iter().position(|f| f.id == feature.id) {
                        p.features[pos] = feature;
                    }
                } else {
                    p.features.push(feature);
                }
            }
            libregene_core::file_io::color::ensure_automatic_feature_colors(&mut p.features);
            libregene_core::models::ensure_unique_feature_ids(&mut p.features);
            libregene_core::translate::refresh_feature_translations(p);
        }
        pm.mark_dirty(project_id);
    }

    let source = if record_history {
        source
    } else {
        Some(crate::session_log::SKIP_SESSION_HISTORY_SOURCE)
    };
    broadcast_project_change_arcs_excluding_source(app_handle, pm, agent_tabs, project_id, source)
        .await;

    Ok(feature_mutation_response(pm, agent_tabs, project_id).await)
}

pub(crate) async fn do_delete_feature<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    id: String,
) -> Result<serde_json::Value, String> {
    let feats = {
        let mut pm = pm.write().await;
        let exists = pm
            .get_project_by_id(project_id)
            .map(|p| p.features.iter().any(|f| f.id == id))
            .unwrap_or(false);
        if !exists {
            return Err(format!("Feature not found: {}", id));
        }
        let feats: Vec<Feature> = pm
            .get_project_by_id(project_id)
            .map(|p| p.features.iter().filter(|f| f.id != id).cloned().collect())
            .unwrap_or_default();
        if let Some(p) = pm.get_project_mut_by_id(project_id) {
            p.features = feats.clone();
        }
        pm.mark_dirty(project_id);
        feats
    };

    broadcast_project_change_arcs_excluding_source(app_handle, pm, agent_tabs, project_id, source)
        .await;

    let data = {
        let pm = pm.read().await;
        with_mutation_meta(
            serde_json::json!({ "features": feats }),
            &pm,
            project_id,
            &[MutationField::Features],
        )
    };
    let (projects, active_id) = sidebar_project_list(pm, agent_tabs).await;
    Ok(with_projects_list(data, &projects, active_id.as_deref()))
}

/// Apply `apply` to the feature `feature_id`, mark dirty and broadcast.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn do_update_feature<R: Runtime, F>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    feature_id: &str,
    apply: F,
) -> Result<serde_json::Value, String>
where
    F: FnOnce(&mut Feature) -> Result<(), String>,
{
    {
        let mut pm = pm.write().await;
        match pm.get_project_mut_by_id(project_id) {
            Some(p) => {
                match p.features.iter_mut().find(|f| f.id == feature_id) {
                    Some(f) => apply(f)?,
                    None => return Err(format!("Feature not found: {}", feature_id)),
                }
                libregene_core::translate::refresh_feature_translations(p);
            }
            None => return Err(format!("Project not found: {}", project_id)),
        }
        pm.mark_dirty(project_id);
    }

    broadcast_project_change_arcs_excluding_source(app_handle, pm, agent_tabs, project_id, source)
        .await;

    Ok(feature_mutation_response(pm, agent_tabs, project_id).await)
}

pub(crate) async fn do_update_features<R: Runtime, F>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    apply: F,
) -> Result<serde_json::Value, String>
where
    F: FnOnce(&mut libregene_core::models::ProjectData) -> Result<(), String>,
{
    {
        let mut pm = pm.write().await;
        match pm.get_project_mut_by_id(project_id) {
            Some(p) => {
                apply(p)?;
                libregene_core::translate::refresh_feature_translations(p);
            }
            None => return Err(format!("Project not found: {}", project_id)),
        }
        pm.mark_dirty(project_id);
    }

    broadcast_project_change_arcs_excluding_source(app_handle, pm, agent_tabs, project_id, source)
        .await;
    Ok(feature_mutation_response(pm, agent_tabs, project_id).await)
}

/// Color the sequence text of `[start, end]` (0-based inclusive) on one
/// strand; an empty `color` clears the span. `strand` is "+", "-" (DNA only)
/// or "both" (DNA only). The response carries the full canonicalized lists so
/// the caller can replace its local state wholesale.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn do_set_text_colors<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    strand: &str,
    start: i64,
    end: i64,
    color: &str,
) -> Result<serde_json::Value, String> {
    {
        let mut pm = pm.write().await;
        let Some(p) = pm.get_project_mut_by_id(project_id) else {
            return Ok(serde_json::json!({"error": format!("Project not found: {}", project_id)}));
        };
        let seq_len = p.length;
        let s = start.max(0);
        let e = end.min(seq_len - 1);
        if s > e || seq_len == 0 {
            return Ok(serde_json::json!({"error": "empty color range"}));
        }
        let color = if color.is_empty() {
            None
        } else {
            match libregene_core::file_io::color::normalize_color(color) {
                c if c.is_empty() => {
                    return Ok(serde_json::json!({"error": format!("invalid color: {}", color)}));
                }
                c => Some(c),
            }
        };
        let apply_top = strand == "+" || strand == "both";
        let apply_bottom = (strand == "-" || strand == "both") && p.is_dna();
        if !apply_top && !apply_bottom {
            return Ok(serde_json::json!({"error": format!("invalid strand: {}", strand)}));
        }
        if apply_top {
            p.text_colors_top = libregene_core::file_io::strand_colors::apply_text_color(
                &p.text_colors_top,
                s,
                e,
                color.as_deref(),
                seq_len,
            );
        }
        if apply_bottom {
            p.text_colors_bottom = libregene_core::file_io::strand_colors::apply_text_color(
                &p.text_colors_bottom,
                s,
                e,
                color.as_deref(),
                seq_len,
            );
        }
        pm.mark_dirty(project_id);
    }

    broadcast_project_change_arcs_excluding_source(app_handle, pm, agent_tabs, project_id, source)
        .await;

    let data = {
        let pm = pm.read().await;
        let data = match pm.get_project_by_id(project_id) {
            Some(p) => serde_json::json!({
                "textColorsTop": &p.text_colors_top,
                "textColorsBottom": &p.text_colors_bottom,
            }),
            None => serde_json::json!({"error": "Project not found"}),
        };
        with_mutation_meta(
            data,
            &pm,
            project_id,
            &[
                MutationField::TextColorsTop,
                MutationField::TextColorsBottom,
            ],
        )
    };
    let (projects, active_id) = sidebar_project_list(pm, agent_tabs).await;
    Ok(with_projects_list(data, &projects, active_id.as_deref()))
}

/// Cheap structural equality for the primers list (Primer has no PartialEq).
/// The snapshot/merge write-back guard only needs to detect whether list
/// membership or a user-owned primer definition changed, not binding-site internals.
pub(crate) fn primers_equal(a: &[Primer], b: &[Primer]) -> bool {
    a.len() == b.len()
        && a.iter().zip(b).all(|(x, y)| {
            x.id == y.id
                && x.name == y.name
                && x.r#type == y.r#type
                && x.primer_seq == y.primer_seq
                && x.hidden == y.hidden
        })
}

pub(crate) fn primer_definitions(primers: &[Primer]) -> Vec<Primer> {
    primers
        .iter()
        .map(|p| Primer {
            id: p.id.clone(),
            name: p.name.clone(),
            r#type: p.r#type.clone(),
            primer_seq: p.primer_seq.clone(),
            hidden: p.hidden,
            binding_sites: Vec::new(),
        })
        .collect()
}

pub(crate) fn merge_primer_updates(target: &mut Vec<Primer>, updates: Vec<Primer>) {
    for primer in updates {
        if let Some(pos) = target.iter().position(|p| p.id == primer.id) {
            target[pos] = primer;
        } else {
            target.push(primer);
        }
    }
}

#[cfg(test)]
pub(crate) async fn do_add_primer<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    primer: Primer,
) -> Result<serde_json::Value, String> {
    do_add_primer_with_history(app_handle, pm, agent_tabs, source, project_id, primer, true).await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn do_add_primer_with_history<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    primer: Primer,
    record_history: bool,
) -> Result<serde_json::Value, String> {
    // Snapshot → merge → recompute (off-lock) → write-back. The write-back
    // only lands when the primers list is unchanged since the snapshot;
    // otherwise a concurrent add slipped in and we retry onto the fresh list
    // (binding sites depend only on the template, which does not change).
    loop {
        let name_conflict = {
            let pm = pm.read().await;
            pm.get_project_by_id(project_id)
                .map(|p| {
                    if p.primers
                        .iter()
                        .any(|p| p.id != primer.id && p.name == primer.name)
                    {
                        Some("primer")
                    } else if p.features.iter().any(|f| f.name == primer.name) {
                        Some("feature")
                    } else {
                        None
                    }
                })
                .unwrap_or(None)
        };
        if let Some(kind) = name_conflict {
            return Ok(
                serde_json::json!({"error": format!("Primer name '{}' already exists as a {}", primer.name, kind)}),
            );
        }

        let snapshot = {
            let pm = pm.read().await;
            let revision = pm.revision(project_id);
            pm.get_project_by_id(project_id).map(|p| {
                (
                    p.sequence.clone(),
                    p.topology.clone(),
                    primer_definitions(&p.primers),
                    revision,
                )
            })
        };
        let Some((template, topology, existing, expected_revision)) = snapshot else {
            return Ok(serde_json::json!({"error": "Project not found"}));
        };

        let to_compute = primer.clone();
        let updated = tokio::task::spawn_blocking(move || {
            libregene_core::primer::align::recompute_all_primers(
                &template,
                &topology,
                &[to_compute],
            )
        })
        .await
        .map_err(|e| format!("task join error: {}", e))?;

        let wrote = {
            let mut pm = pm.write().await;
            let revision_matches = pm.revision(project_id) == expected_revision;
            match pm.get_project_mut_by_id(project_id) {
                Some(p) if revision_matches && primers_equal(&p.primers, &existing) => {
                    merge_primer_updates(&mut p.primers, updated);
                    pm.mark_dirty(project_id);
                    true
                }
                // The list changed under us (a concurrent add landed):
                // re-merge onto the fresh state instead of overwriting.
                Some(_) => false,
                None => return Ok(serde_json::json!({"error": "Project not found"})),
            }
        };
        if wrote {
            break;
        }
    }

    let source = if record_history {
        source
    } else {
        Some(crate::session_log::SKIP_SESSION_HISTORY_SOURCE)
    };
    broadcast_project_change_arcs_excluding_source(app_handle, pm, agent_tabs, project_id, source)
        .await;
    Ok(primer_mutation_response(pm, agent_tabs, project_id).await)
}

pub(crate) async fn do_delete_primer<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    id: String,
) -> Result<serde_json::Value, String> {
    {
        let mut pm = pm.write().await;
        let exists = pm
            .get_project_by_id(project_id)
            .map(|p| p.primers.iter().any(|pr| pr.id == id))
            .unwrap_or(false);
        if !exists {
            return Err(format!("Primer not found: {}", id));
        }
        let primers: Vec<Primer> = pm
            .get_project_by_id(project_id)
            .map(|p| p.primers.iter().filter(|pr| pr.id != id).cloned().collect())
            .unwrap_or_default();
        if let Some(p) = pm.get_project_mut_by_id(project_id) {
            p.primers = primers;
        }
        pm.mark_dirty(project_id);
    }

    broadcast_project_change_arcs_excluding_source(app_handle, pm, agent_tabs, project_id, source)
        .await;
    Ok(primer_mutation_response(pm, agent_tabs, project_id).await)
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn do_set_methylation<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    systems: Vec<String>,
    overlap: Option<i64>,
) -> Result<serde_json::Value, String> {
    let systems: Vec<String> = systems
        .into_iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let overlap = overlap.unwrap_or(2);

    let (project_data, expected_revision) = {
        let mut pm = pm.write().await;
        let project = if let Some(p) = pm.get_project_mut_by_id(project_id) {
            p.methylation_systems = systems;
            p.methylation_overlap = overlap;
            Some(p.clone())
        } else {
            None
        };
        if project.is_some() {
            pm.bump_revision(project_id);
        }
        (project, pm.revision(project_id))
    };

    let mut should_broadcast = true;
    if let Some(mut p) = project_data {
        let computed = tokio::task::spawn_blocking(move || {
            enzyme::recompute_methylation_only(&mut p);
            p
        })
        .await
        .map_err(|e| format!("task join error: {}", e))?;

        let mut pm = pm.write().await;
        if pm.revision(project_id) == expected_revision {
            if let Some(p) = pm.get_project_mut_by_id(project_id) {
                p.derived.enzymes = computed.derived.enzymes;
            }
        } else {
            should_broadcast = false;
        }
    }

    if should_broadcast {
        broadcast_project_change_arcs_excluding_source(
            app_handle, pm, agent_tabs, project_id, source,
        )
        .await;
    }

    let result = {
        let pm = pm.read().await;
        let data = pm
            .get_project_by_id(project_id)
            .map(|p| serde_json::json!({"enzymes": &p.derived.enzymes}))
            .unwrap_or(serde_json::json!({"error": "Project not found after methylation"}));
        with_mutation_meta(data, &pm, project_id, &[MutationField::Enzymes])
    };
    let (projects, active_id) = sidebar_project_list(pm, agent_tabs).await;

    Ok(with_projects_list(result, &projects, active_id.as_deref()))
}

/// Toggle a DNA project's topology (circular <-> linear) and recompute
/// topology-dependent data (enzymes, primer binding sites, translations).
pub(crate) async fn do_set_topology<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    topology: &str,
) -> Result<serde_json::Value, String> {
    let topology = topology.trim().to_ascii_lowercase();
    if topology != "circular" && topology != "linear" {
        return Err(format!("invalid topology: {}", topology));
    }

    {
        let mut pm = pm.write().await;
        match pm.get_project_mut_by_id(project_id) {
            Some(p) if p.molecule_type != "dna" => {
                return Ok(serde_json::json!({"error": "topology toggle is DNA-only"}));
            }
            Some(p) => {
                p.topology = topology;
                pm.bump_template_revision(project_id);
                pm.mark_dirty(project_id);
            }
            None => return Ok(serde_json::json!({"error": "project not found"})),
        }
    }

    recompute_after_sequence_change(app_handle, pm, agent_tabs, source, project_id, false).await?;

    let result = {
        let pm = pm.read().await;
        let params = ProjectParams {
            enzyme_filter: Some("all".to_string()),
            row_start: None,
            row_end: None,
            cpl: None,
        };
        let data = pm
            .get_project_by_id(project_id)
            .map(|p| filter_project(p, &params))
            .unwrap_or(serde_json::json!({"error": "Project not found after topology change"}));
        with_mutation_meta(
            data,
            &pm,
            project_id,
            &[
                MutationField::Topology,
                MutationField::Features,
                MutationField::Primers,
                MutationField::Enzymes,
            ],
        )
    };
    let (projects, active_id) = sidebar_project_list(pm, agent_tabs).await;

    Ok(with_projects_list(result, &projects, active_id.as_deref()))
}

/// Human-readable rejection reason for a failed read alignment. The prefix is
/// kept stable so callers can detect the family (`starts_with`).
pub(crate) fn alignment_reject_message(r: libregene_core::align::AlignReject) -> String {
    use libregene_core::align::{AlignReject, MIN_ALIGNED_LEN, MIN_IDENTITY};
    match r {
        AlignReject::LowIdentity { identity, .. } => format!(
            "No significant alignment found: identity {:.3} is below the {:.2} minimum",
            identity, MIN_IDENTITY
        ),
        AlignReject::TooShort { span } => format!(
            "No significant alignment found: aligned span {} bp is below the {} bp minimum",
            span, MIN_ALIGNED_LEN
        ),
        AlignReject::NoSignificantAlignment => "No significant alignment found".to_string(),
    }
}

/// Parse the legacy IPC field; distribution builds unify every value on the hybrid.
pub(crate) fn parse_align_algorithm(s: Option<&str>) -> libregene_core::align::AlignAlgorithm {
    s.and_then(libregene_core::align::AlignAlgorithm::parse)
        .unwrap_or_default()
}

/// CAS/merge write-back for a freshly computed alignment (same discipline as
/// do_add_primer): land the computed list wholesale only when the live
/// alignment ids still match the snapshot the new alignment's id was
/// allocated from; otherwise a concurrent add/remove slipped in — append the
/// new alignment onto the live list with an id re-allocated from the CURRENT
/// list, so the other writer's entry survives.
pub(crate) async fn commit_computed_alignment(
    pm: &Arc<RwLock<ProjectManager>>,
    project_id: &str,
    snapshot_ids: &[String],
    expected_revision: u64,
    computed: ProjectData,
) -> Option<String> {
    let mut pm = pm.write().await;
    if pm.template_revision(project_id) != expected_revision {
        return None;
    }
    let committed_id = if let Some(p) = pm.get_project_mut_by_id(project_id) {
        if p.alignments.len() == snapshot_ids.len()
            && p.alignments
                .iter()
                .zip(snapshot_ids)
                .all(|(a, id)| &a.id == id)
        {
            p.alignments = computed.alignments;
            p.alignments.last().map(|a| a.id.clone())
        } else if let Some(mut aln) = computed.alignments.into_iter().last() {
            aln.id = libregene_core::align::next_alignment_id(&p.alignments);
            let id = aln.id.clone();
            p.alignments.push(aln);
            Some(id)
        } else {
            None
        }
    } else {
        None
    };
    if committed_id.is_some() {
        pm.mark_dirty(project_id);
    }
    committed_id
}

pub(crate) async fn commit_computed_alignments(
    pm: &Arc<RwLock<ProjectManager>>,
    project_id: &str,
    expected_revision: u64,
    computed: Vec<libregene_core::models::Alignment>,
) -> Option<Vec<String>> {
    let mut pm = pm.write().await;
    if pm.template_revision(project_id) != expected_revision {
        return None;
    }
    let mut committed_ids = Vec::with_capacity(computed.len());
    {
        let p = pm.get_project_mut_by_id(project_id)?;
        for mut aln in computed {
            aln.id = libregene_core::align::next_alignment_id(&p.alignments);
            committed_ids.push(aln.id.clone());
            p.alignments.push(aln);
        }
    }
    if !committed_ids.is_empty() {
        pm.mark_dirty(project_id);
    }
    Some(committed_ids)
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn do_add_alignment_seq<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    name: String,
    seq: String,
    quality: Option<Vec<u8>>,
    trace_path: Option<String>,
    algorithm: libregene_core::align::AlignAlgorithm,
) -> Result<(serde_json::Value, Option<String>), String> {
    let (project_clone, expected_revision) = {
        let pm = pm.read().await;
        let revision = pm.template_revision(project_id);
        (pm.get_project_by_id(project_id).cloned(), revision)
    };
    let project_clone = match project_clone {
        Some(p) => p,
        None => return Ok((serde_json::json!({"error": "Project not found"}), None)),
    };
    if !project_clone.is_dna() {
        return Ok((
            serde_json::json!({"error": format!(
                "Alignments are only supported for DNA projects; project '{}' is a {} project",
                project_id, project_clone.molecule_type
            )}),
            None,
        ));
    }
    let snapshot_ids: Vec<String> = project_clone
        .alignments
        .iter()
        .map(|a| a.id.clone())
        .collect();

    let clean_seq: String = seq
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .collect::<String>()
        .to_uppercase();
    if clean_seq.is_empty() {
        return Ok((serde_json::json!({"error": "Sequence is empty"}), None));
    }

    let computed = tokio::task::spawn_blocking(move || -> Result<ProjectData, String> {
        let mut p = project_clone;
        let circular = p.topology == "circular";
        let mut aln = libregene_core::align::align_query_checked_with_quality(
            &p.sequence,
            &clean_seq,
            quality.as_deref(),
            circular,
            algorithm,
        )
        .map_err(alignment_reject_message)?;
        aln.name = if name.trim().is_empty() {
            "alignment".to_string()
        } else {
            name.trim().to_string()
        };
        aln.id = libregene_core::align::next_alignment_id(&p.alignments);
        aln.trace_path = trace_path;
        p.alignments.push(aln);
        Ok(p)
    })
    .await
    .map_err(|e| format!("task join error: {}", e))?;

    let computed = match computed {
        Ok(p) => p,
        Err(e) if e.starts_with("No significant alignment found") => return Err(e),
        Err(e) => return Ok((serde_json::json!({"error": e}), None)),
    };

    let alignment_id =
        commit_computed_alignment(pm, project_id, &snapshot_ids, expected_revision, computed).await;
    if alignment_id.is_none() {
        return Ok((
            serde_json::json!({"error": "Project changed while aligning; retry the alignment"}),
            None,
        ));
    }

    broadcast_project_change_arcs_excluding_source(app_handle, pm, agent_tabs, project_id, source)
        .await;
    Ok((
        alignment_mutation_response(pm, agent_tabs, project_id).await,
        alignment_id,
    ))
}

pub(crate) async fn do_remove_alignment<R: Runtime>(
    app_handle: &AppHandle<R>,
    pm: &Arc<RwLock<ProjectManager>>,
    agent_tabs: &AgentTabs,
    source: Option<&str>,
    project_id: &str,
    alignment_id: String,
) -> Result<serde_json::Value, String> {
    {
        let mut pm = pm.write().await;
        pm.remove_alignment(project_id, &alignment_id);
    }

    broadcast_project_change_arcs_excluding_source(app_handle, pm, agent_tabs, project_id, source)
        .await;
    Ok(alignment_mutation_response(pm, agent_tabs, project_id).await)
}

pub(crate) async fn do_find_orfs(
    pm: &Arc<RwLock<ProjectManager>>,
    project_id: &str,
    min_aa: Option<usize>,
) -> Result<Vec<Feature>, String> {
    let (sequence, topology) = {
        let pm = pm.read().await;
        let project = pm
            .get_project_by_id(project_id)
            .ok_or_else(|| "Project not found".to_string())?;
        (project.sequence.clone(), project.topology.clone())
    };

    let min_aa = min_aa.unwrap_or(75);
    tokio::task::spawn_blocking(move || {
        libregene_core::orf::find_orfs(&sequence, &topology, min_aa)
    })
    .await
    .map_err(|e| format!("task join error: {}", e))
}

pub(crate) async fn do_search_sequence(
    pm: &Arc<RwLock<ProjectManager>>,
    project_id: &str,
    query: String,
) -> Result<Vec<libregene_core::search::SeqMatch>, String> {
    let sequence = {
        let pm = pm.read().await;
        let project = pm
            .get_project_by_id(project_id)
            .ok_or_else(|| "Project not found".to_string())?;
        project.sequence.clone()
    };

    tokio::task::spawn_blocking(move || libregene_core::search::find_seq_matches(&sequence, &query))
        .await
        .map_err(|e| format!("task join error: {}", e))
}

/// Run automatic annotation of a project's sequence against the embedded
/// SnapGene feature database. Read-only: returns detected features, never
/// modifies the project (no dirty/broadcast). Coordinates are 0-based
/// inclusive; circular sequences may report origin-wrapping features with
/// `start > end` and split `segments`. DNA projects match at the nucleotide
/// level plus the protein level for CDS (codon-optimization-proof); protein
/// projects match the amino-acid sequence against the CDS translations; RNA
/// projects are unsupported and return an empty list.
pub(crate) async fn do_annotate_features(
    pm: &Arc<RwLock<ProjectManager>>,
    project_id: &str,
) -> Result<Vec<libregene_core::annotate::AnnotatedFeature>, String> {
    let (sequence, topology, molecule_type) = {
        let pm = pm.read().await;
        let project = pm
            .get_project_by_id(project_id)
            .ok_or_else(|| "Project not found".to_string())?;
        (
            project.sequence.clone(),
            project.topology.clone(),
            project.molecule_type.clone(),
        )
    };

    tokio::task::spawn_blocking(move || {
        if molecule_type == "protein" {
            libregene_core::annotate::annotate_protein(&sequence, topology == "circular")
        } else if molecule_type == "rna" {
            Vec::new()
        } else {
            libregene_core::annotate::annotate_sequence(&sequence, topology == "circular")
        }
    })
    .await
    .map_err(|e| format!("task join error: {}", e))
}

fn parse_optimize_method(s: &str) -> Result<libregene_core::codon::OptimizeMethod, String> {
    let normalized = s.trim().to_ascii_lowercase().replace('_', "");
    match normalized.as_str() {
        "usebestcodon" => Ok(libregene_core::codon::OptimizeMethod::UseBestCodon),
        "matchcodonusage" => Ok(libregene_core::codon::OptimizeMethod::MatchCodonUsage),
        "harmonizerca" => Ok(libregene_core::codon::OptimizeMethod::HarmonizeRca),
        _ => Err(format!(
            "unknown method '{}' (expected use_best_codon, match_codon_usage, or harmonize_rca)",
            s
        )),
    }
}

/// Resolve the codon-usage table: a caller-supplied custom table wins,
/// otherwise the built-in table for `species`.
pub(crate) fn codon_usage_table(
    species: &str,
    custom_table: Option<Vec<(char, String, f64)>>,
) -> Result<libregene_core::codon::CodonUsageTable, String> {
    match custom_table {
        Some(rows) => Ok(libregene_core::codon::table_from_custom(&rows)),
        None => match libregene_core::codon::get_table(species) {
            Some(t) => Ok(t.clone()),
            None => Err(format!(
                "unknown species '{}' (available: {})",
                species,
                libregene_core::codon::list_species().join(", ")
            )),
        },
    }
}

/// Build [`OptimizeOptions`] from the string `method` and the optional
/// source-table / avoidance / GC-window parameters shared by all callers.
pub(crate) fn codon_optimize_options(
    method: &str,
    original_species: Option<&str>,
    avoid_enzyme_sites: Option<Vec<String>>,
    gc_window: Option<(usize, f64, f64)>,
) -> Result<libregene_core::codon::OptimizeOptions, String> {
    let original_table = match original_species {
        Some(s) => Some(
            libregene_core::codon::get_table(s)
                .ok_or_else(|| format!("unknown species '{}'", s))?
                .clone(),
        ),
        None => None,
    };
    Ok(libregene_core::codon::OptimizeOptions {
        method: parse_optimize_method(method)?,
        original_table,
        avoid_enzyme_sites: avoid_enzyme_sites.unwrap_or_default(),
        gc_window,
        ..libregene_core::codon::OptimizeOptions::default()
    })
}

/// Shared codon-optimization core (Tauri commands + MCP `convert_sequence`): find
/// the CDS/mRNA feature, extract its coding sequence, run the optimizer, and
/// build the equal-length replacement sequence via `segments_on_template`
/// write-back (minus-strand pieces reverse-complemented). Read-only — callers
/// decide whether to apply via `do_update_sequence`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn codon_optimize(
    project: &ProjectData,
    feature_id: &str,
    species: &str,
    method: &str,
    custom_table: Option<Vec<(char, String, f64)>>,
    original_species: Option<&str>,
    avoid_enzyme_sites: Option<Vec<String>>,
    gc_window: Option<(usize, f64, f64)>,
) -> Result<
    (
        String,
        libregene_core::codon::OptimizeResult,
        libregene_core::codon::CodingDna,
    ),
    String,
> {
    let feature = project
        .features
        .iter()
        .find(|f| f.id == feature_id)
        .ok_or_else(|| format!("Feature not found: {}", feature_id))?;
    if feature.ftype != "CDS" && feature.ftype != "mRNA" {
        return Err(format!(
            "feature '{}' is {} (only CDS/mRNA can be codon-optimized)",
            feature_id, feature.ftype
        ));
    }
    let coding =
        libregene_core::codon::extract_codons(&project.sequence, feature, &project.topology)?;

    let table = codon_usage_table(species, custom_table)?;
    let opts = codon_optimize_options(method, original_species, avoid_enzyme_sites, gc_window)?;
    let result = libregene_core::codon::optimize_codons(&coding.codons, &table, &opts);

    let new_coding: String = result.new_codons.concat();
    let mut bytes = project.sequence.as_bytes().to_vec();
    let minus = feature.strand == "-";
    let mut off = 0usize;
    for &(s, e) in &coding.segments_on_template {
        let len = e - s + 1;
        let piece = &new_coding[off..off + len];
        if minus {
            let rc = libregene_core::utils::reverse_complement(piece);
            bytes[s..=e].copy_from_slice(rc.as_bytes());
        } else {
            bytes[s..=e].copy_from_slice(piece.as_bytes());
        }
        off += len;
    }
    let new_sequence = String::from_utf8(bytes).map_err(|e| e.to_string())?;
    Ok((new_sequence, result, coding))
}

pub(crate) async fn do_check_primers_binding(
    pm: &Arc<RwLock<ProjectManager>>,
    project_id: &str,
    primers: Vec<Primer>,
) -> Result<serde_json::Value, String> {
    let (template, topology) = {
        let pm = pm.read().await;
        let project = pm
            .get_project_by_id(project_id)
            .ok_or_else(|| "Project not found".to_string())?;
        (project.sequence.clone(), project.topology.clone())
    };

    let results = tokio::task::spawn_blocking(move || {
        let updated =
            libregene_core::primer::align::recompute_all_primers(&template, &topology, &primers);
        updated
            .into_iter()
            .map(|p| {
                let sites: Vec<serde_json::Value> = p
                    .binding_sites
                    .iter()
                    .map(|s| {
                        let (aligned_template, match_mask) =
                            libregene_core::primer::align::template_coverage(
                                &template,
                                &topology,
                                &p.primer_seq,
                                s,
                            );
                        serde_json::json!({
                            "strand": s.strand,
                            "templateStart": s.template_start,
                            "templateEnd": s.template_end,
                            "tm": s.tm,
                            "annealLen": libregene_core::primer::align::anneal_len(
                                &template, &topology, &p.primer_seq, s,
                            ),
                            "mismatchedTail": s.five_prime_tail.len(),
                            "alignedTemplate": aligned_template,
                            "matchMask": match_mask,
                        })
                    })
                    .collect();
                serde_json::json!({
                    "id": p.id,
                    "binds": !p.binding_sites.is_empty(),
                    "site": sites.first().cloned(),
                    "bindingSiteCount": p.binding_sites.len(),
                    "sites": sites,
                })
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| format!("task join error: {}", e))?;

    Ok(serde_json::json!({ "results": results }))
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn do_design_primer_candidates(
    pm: &Arc<RwLock<ProjectManager>>,
    project_id: &str,
    mode: String,
    seg: Option<Segment>,
    seg2: Option<Segment>,
    name: Option<String>,
    name1: Option<String>,
    name2: Option<String>,
    site_name: Option<String>,
    target_tm: f64,
    overlap_len: Option<usize>,
    arm_len: Option<usize>,
    mut_seq: Option<String>,
    fwd_tail: Option<String>,
    rev_tail: Option<String>,
    na_conc: Option<f64>,
    mg_conc: Option<f64>,
    dntp_conc: Option<f64>,
    tris_conc: Option<f64>,
    primer_conc: Option<f64>,
    tm_algorithm: Option<libregene_core::primer::thermodynamics::TmAlgorithm>,
) -> Result<Vec<libregene_core::primer::design::PrimerGroup>, String> {
    let (sequence, topology) = {
        let pm = pm.read().await;
        let project = pm
            .get_project_by_id(project_id)
            .ok_or_else(|| "Project not found".to_string())?;
        (project.sequence.clone(), project.topology.clone())
    };

    let tm_params = libregene_core::primer::thermodynamics::TmParams {
        algorithm: tm_algorithm.unwrap_or_default(),
        na_conc: na_conc.unwrap_or(0.050),
        mg_conc: mg_conc.unwrap_or(0.0),
        dntp_conc: dntp_conc.unwrap_or(0.0),
        tris_conc: tris_conc.unwrap_or(0.0),
        primer_conc: primer_conc.unwrap_or(2.5e-7),
    };

    let seg1 = seg.ok_or_else(|| "Segment required for primer design".to_string())?;
    let overlap_len = overlap_len.unwrap_or(20).max(8);
    let arm_len = arm_len.unwrap_or(20).max(8);
    let mut_seq = mut_seq.unwrap_or_default();

    tokio::task::spawn_blocking(
        move || -> Result<Vec<libregene_core::primer::design::PrimerGroup>, String> {
            let mut groups = match mode.as_str() {
                "amplify" => {
                    let name = name.unwrap_or_else(|| "Amplicon".to_string());
                    match (fwd_tail, rev_tail) {
                        (None, None) => libregene_core::primer::design::build_amplify_groups(
                            &sequence, &seg1, &name, target_tm, &topology, &tm_params,
                        ),
                        (f, r) => libregene_core::primer::design::build_amplify_groups_tailed(
                            &sequence,
                            &seg1,
                            &name,
                            target_tm,
                            &topology,
                            f.as_deref().unwrap_or(""),
                            r.as_deref().unwrap_or(""),
                            &tm_params,
                        ),
                    }
                }
                "oepcr" => {
                    let seg2 = seg2
                        .as_ref()
                        .ok_or_else(|| "Second segment required for OE-PCR".to_string())?;
                    let name1 = name1.unwrap_or_else(|| "Fragment 1".to_string());
                    let name2 = name2.unwrap_or_else(|| "Fragment 2".to_string());
                    libregene_core::primer::design::build_oepcr_groups(
                        &sequence,
                        &seg1,
                        seg2,
                        &name1,
                        &name2,
                        target_tm,
                        overlap_len,
                        &topology,
                        &tm_params,
                    )
                }
                "mutagenesis" => {
                    let site_name = site_name.unwrap_or_else(|| "Mutation".to_string());
                    libregene_core::primer::design::build_mutagenesis_groups(
                        &sequence, &seg1, &site_name, &mut_seq, target_tm, arm_len, &topology,
                        &tm_params,
                    )
                }
                other => return Err(format!("Unknown primer design mode: {other}")),
            };
            let segs: Vec<libregene_core::models::Segment> = match mode.as_str() {
                "amplify" | "mutagenesis" => vec![seg1],
                "oepcr" => {
                    let seg2 =
                        seg2.ok_or_else(|| "Second segment required for OE-PCR".to_string())?;
                    vec![seg1, seg2]
                }
                _ => Vec::new(),
            };
            libregene_core::primer::design::unify_candidate_tm(
                &sequence,
                &topology,
                &segs,
                &mut groups,
                &tm_params,
            );
            Ok(groups)
        },
    )
    .await
    .map_err(|e| format!("task join error: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::primers::compute_primer_alignment_sync;
    use crate::payload::resolve_project_id;
    use crate::state::{AgentTabs, AppState, TEXT_EXPORT_EXTS};

    #[tokio::test]
    async fn sequence_update_omits_enzymes_and_flags_the_refresh() {
        use tauri::test::{mock_builder, mock_context, noop_assets};

        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("mock app builds");
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .load(
                "p",
                ProjectData {
                    sequence: "GAATTCGGATCC".to_string(),
                    length: 12,
                    topology: "circular".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();
        app.manage(AppState {
            pm: pm.clone(),
            agent_tabs: Arc::new(RwLock::new(HashMap::new())),
            workspace: Arc::new(RwLock::new(Vec::new())),
            session_edit_log: Arc::new(RwLock::new(Default::default())),
            pending_opens: Arc::new(std::sync::Mutex::new(Vec::new())),
            tray_status: Arc::new(std::sync::Mutex::new(None)),
        });
        let state = app.state::<AppState>();

        let data = do_update_sequence(
            app.handle(),
            &pm,
            &state.agent_tabs,
            Some("main"),
            "p".to_string(),
            "GAATTAGGATCC".to_string(),
            None,
        )
        .await
        .unwrap();
        assert!(
            data.get("enzymes").is_none(),
            "enzymes must stay off the wire"
        );
        assert_eq!(data["enzymesStale"], serde_json::json!(true));
        let changed = data["changedFields"].as_array().unwrap();
        assert!(!changed.iter().any(|field| field == "enzymes"));

        let enzymes = do_get_enzymes(&pm, "p").await.unwrap();
        assert_eq!(enzymes["projectId"], serde_json::json!("p"));
        assert!(enzymes["revision"].as_u64().unwrap() >= 1);
        let list = enzymes["enzymes"].as_array().unwrap();
        assert_eq!(
            list.len(),
            enzymes["enzymeCount"].as_u64().unwrap() as usize
        );
        assert!(!list.iter().any(|e| e["name"] == "EcoRI"));

        // An identical sequence leaves the enzyme list valid: no refresh.
        let again = do_update_sequence(
            app.handle(),
            &pm,
            &state.agent_tabs,
            Some("main"),
            "p".to_string(),
            "GAATTAGGATCC".to_string(),
            None,
        )
        .await
        .unwrap();
        assert_eq!(again["enzymesStale"], serde_json::json!(false));
    }

    #[tokio::test]
    async fn sequence_transforms_recompute_enzyme_coordinates() {
        use tauri::test::{mock_builder, mock_context, noop_assets};

        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("mock app builds");
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        let mut project = ProjectData {
            sequence: "GAATTCGGATCC".to_string(),
            length: 12,
            topology: "circular".to_string(),
            ..Default::default()
        };
        enzyme::recompute(&mut project);
        let initial = project
            .derived
            .enzymes
            .iter()
            .find(|enzyme| enzyme.name == "EcoRI")
            .unwrap();
        assert_eq!(initial.rec_start, 0);
        pm.write().await.load("p", project).unwrap();
        app.manage(AppState {
            pm: pm.clone(),
            agent_tabs: Arc::new(RwLock::new(HashMap::new())),
            workspace: Arc::new(RwLock::new(Vec::new())),
            session_edit_log: Arc::new(RwLock::new(Default::default())),
            pending_opens: Arc::new(std::sync::Mutex::new(Vec::new())),
            tray_status: Arc::new(std::sync::Mutex::new(None)),
        });
        let state = app.state::<AppState>();

        let transformed = do_transform_sequence(
            app.handle(),
            &pm,
            &state.agent_tabs,
            Some("main"),
            "p",
            libregene_core::sequence_transform::SequenceTransform::ReverseComplement,
        )
        .await
        .unwrap();
        assert_eq!(transformed["sequence"], serde_json::json!("GGATCCGAATTC"));
        assert_eq!(transformed["enzymesStale"], serde_json::json!(true));
        let enzymes = do_get_enzymes(&pm, "p").await.unwrap();
        let ecori = enzymes["enzymes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|enzyme| enzyme["name"] == "EcoRI")
            .unwrap();
        assert_eq!(ecori["recStart"], serde_json::json!(6));

        do_transform_sequence(
            app.handle(),
            &pm,
            &state.agent_tabs,
            Some("main"),
            "p",
            libregene_core::sequence_transform::SequenceTransform::ResetOrigin(2),
        )
        .await
        .unwrap();
        let enzymes = do_get_enzymes(&pm, "p").await.unwrap();
        let ecori = enzymes["enzymes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|enzyme| enzyme["name"] == "EcoRI")
            .unwrap();
        assert_eq!(ecori["recStart"], serde_json::json!(4));
    }

    #[test]
    fn primer_alignment_rev_tail_at_circular_end() {
        // Regression: a reverse primer whose binding site ends at the very end
        // of a circular template and carries a non-matching 5' tail must still
        // produce an alignment (the tail overhang stays unaligned).
        let template: &str = "GCCACCATGGATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCATGCGGAGCAATCACAGGTGAGCAAAAAA";
        let primer = "ccgctcgagTTTTTTGCTCACCTGTGATTGCTCC";
        let tm = libregene_core::primer::thermodynamics::TmParams {
            algorithm: Default::default(),
            na_conc: 0.050,
            mg_conc: 0.0,
            dntp_conc: 0.0,
            tris_conc: 0.0,
            primer_conc: 2.5e-7,
        };
        let res = compute_primer_alignment_sync(template, true, "TIGR3-XhoI-R", primer, None, &tm)
            .expect("alignment computation failed");
        let cur = &res["current"];
        assert_eq!(cur["strand"], serde_json::json!(-1));
        let aln = cur["alignment"].as_str().expect("alignment text missing");
        assert!(
            aln.contains("3' <"),
            "expected reverse-primer arrows:\n{}",
            aln
        );
        assert!(
            aln.contains("GGAGCAATCACAGGTGAGCAAAAAA"),
            "template line:\n{}",
            aln
        );
        assert!(
            aln.contains("gagctcgcc"),
            "non-matching 5' tail must be visible as an overhang:\n{}",
            aln
        );
    }

    #[test]
    fn primer_alignment_rev_window_covers_footprint_end() {
        // Regression (MX5-R): a reverse primer annealing at the 3' end of a
        // linear template — footprint extends right of tp_3prime up to the
        // template end; the window must include those bases.
        let template: &str = "AATTTCTACTAAGTGTAGATACCGCAGCAGCGCAGTTGCGCTCAATTTCTACTAAGTGTAGATATGCGAATGCTCTGGTCAAAGCAGCTT";
        let primer = "AAGCTGCTTTGACCAGAGCATTCGCATATCTACACTTAGTAGAAATTGAGCGCAACTGCGCTGCTGCGGT";
        let tm = libregene_core::primer::thermodynamics::TmParams {
            algorithm: Default::default(),
            na_conc: 0.050,
            mg_conc: 0.0,
            dntp_conc: 0.0,
            tris_conc: 0.0,
            primer_conc: 2.5e-7,
        };
        let res = compute_primer_alignment_sync(template, false, "MX5-R", primer, None, &tm)
            .expect("alignment computation failed");
        let cur = &res["current"];
        assert_eq!(cur["strand"], serde_json::json!(-1));
        assert_eq!(cur["end"], serde_json::json!(90));
        let aln = cur["alignment"].as_str().expect("alignment text missing");
        assert!(
            aln.contains("CAGCTT"),
            "template line must reach position 90:\n{}",
            aln
        );
    }

    #[test]
    fn primer_alignment_supports_snapgene_compatible_tm() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("examples/BlueScribe-mEGFP.gbk");
        let project = libregene_core::file_io::parse_file(&path).unwrap();
        let params = libregene_core::primer::thermodynamics::TmParams {
            algorithm: libregene_core::primer::thermodynamics::TmAlgorithm::SnapGeneCompatible,
            ..Default::default()
        };
        let template = project.sequence.to_ascii_uppercase();
        let forward = &template[500..525];
        let reverse = libregene_core::utils::reverse_complement(forward);

        for (primer, expected) in [
            (forward.to_string(), 66.7),
            (format!("GTCACT{forward}"), 66.7),
            (reverse, 67.0),
        ] {
            let res = compute_primer_alignment_sync(
                &template,
                project.topology == "circular",
                "SnapGene-compatible primer",
                &primer,
                None,
                &params,
            )
            .unwrap_or_else(|error| panic!("{primer}: {error}"));
            assert_eq!(
                res["current"]["tmOptions"]["annealCore"],
                serde_json::json!(expected)
            );
        }
    }

    #[test]
    fn primer_alignment_reports_only_full_length_exact_matches() {
        let template = "GGATCCGATGCTAGCTAACCGGTATCGATGCCATGCACTAGCTAGCGTACGATCG";
        let forward = template[6..30].to_string();
        let mut mismatch = forward.clone().into_bytes();
        mismatch[12] = if mismatch[12] == b'A' { b'C' } else { b'A' };
        let mismatch = String::from_utf8(mismatch).unwrap();
        let reverse = libregene_core::utils::reverse_complement(&forward);

        for (primer, expected) in [
            (forward.clone(), true),
            (format!("GTCACT{forward}"), false),
            (mismatch, false),
            (reverse, true),
        ] {
            let res = compute_primer_alignment_sync(
                template,
                false,
                "match-classification-primer",
                &primer,
                None,
                &Default::default(),
            )
            .unwrap_or_else(|error| panic!("{primer}: {error}"));
            assert_eq!(
                res["current"]["perfectMatch"],
                serde_json::json!(expected),
                "{primer}"
            );
        }
    }

    #[test]
    fn primer_alignment_gap_disables_alignment_tm_mode() {
        // A genuine two-base deletion in the primer body (template supplies
        // two extra bases between the 5' flank and the fixed 3' seed) still
        // renders gap columns and disables the alignment-based Tm mode.
        let seed = "CGTACGCTAGCGATCGATCG";
        let flank = "TTAACCGGTT";
        let primer = format!("{flank}{seed}");
        let template = format!("GGGGGGGGGG{flank}AA{seed}TTTTTTTTTT");
        let params = libregene_core::primer::thermodynamics::TmParams::default();
        let res = compute_primer_alignment_sync(
            &template,
            false,
            "deletion-primer",
            &primer,
            None,
            &params,
        )
        .unwrap();
        let cur = &res["current"];

        assert_eq!(cur["alignmentTmAvailable"], serde_json::json!(false));
        assert_eq!(cur["alignmentHasGaps"], serde_json::json!(true));
        assert_eq!(cur["perfectMatch"], serde_json::json!(false));
        assert_eq!(
            cur["tmOptions"]["alignment"],
            cur["tmOptions"]["annealCore"]
        );
    }

    #[test]
    fn primer_alignment_does_not_force_gaps_into_five_prime_tail() {
        // mEGFP F carries a 5' tail "GTCACT" whose bases only match upstream
        // through gapped columns; the tail must hang instead of adding gaps.
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("examples/BlueScribe-mEGFP.gbk");
        let project = libregene_core::file_io::parse_file(&path).unwrap();
        let primer = project
            .primers
            .iter()
            .find(|primer| primer.name == "mEGFP F")
            .unwrap();
        let params = libregene_core::primer::thermodynamics::TmParams::default();
        let res = compute_primer_alignment_sync(
            &project.sequence,
            project.topology == "circular",
            &primer.name,
            &primer.primer_seq,
            None,
            &params,
        )
        .unwrap();
        let cur = &res["current"];

        assert_eq!(cur["alignmentHasGaps"], serde_json::json!(false));
        assert_eq!(cur["perfectMatch"], serde_json::json!(false));
        let alignment = cur["alignment"].as_str().expect("alignment text missing");
        assert!(
            alignment.contains("gtcact"),
            "5' tail must remain visible:\n{}",
            alignment
        );
        assert!(
            !alignment.contains('-'),
            "5' tail must not be forced into deletion columns:\n{}",
            alignment
        );
        assert!(
            alignment.contains("||||||||||||||||||||||||||"),
            "the full 26 bp footprint must stay matched:\n{}",
            alignment
        );
    }

    #[test]
    fn primer_alignment_recognizes_mutagenesis_insertions_and_deletions() {
        // Site-directed mutagenesis primers are perfect matches except for an
        // internal insertion or deletion; the dialog must show those columns
        // as gaps instead of hiding the mutation in a hanging tail.
        let left = "TTAACCGGTTACGTAC";
        let right = "CGTACGCTAGCGATCGAT";
        let upstream = "GATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATC";
        let downstream = "TTTTGTTCCCGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG";
        for (kind, extra_primer, extra_template, gap_count) in [
            ("insertion", "ACACAA", "", 6usize),
            ("insertion-long", "AAAAAAAAAAAAAAAAAAAA", "", 20),
            ("deletion", "", "GGGGGGGGGGGG", 12),
            ("deletion-long", "", "GGGGGGGGGGGGGGGGGGGG", 20),
        ] {
            let primer = format!("{left}{extra_primer}{right}");
            let template = format!("{upstream}{left}{extra_template}{right}{downstream}");
            let res = compute_primer_alignment_sync(
                &template,
                false,
                "mutagenesis",
                &primer,
                None,
                &Default::default(),
            )
            .unwrap_or_else(|error| panic!("{kind}: {error}"));
            let cur = &res["current"];
            assert_eq!(cur["strand"], serde_json::json!(1), "{kind}");
            assert_eq!(cur["alignmentHasGaps"], serde_json::json!(true), "{kind}");
            assert_eq!(cur["perfectMatch"], serde_json::json!(false), "{kind}");
            assert_eq!(
                cur["alignmentTmAvailable"],
                serde_json::json!(false),
                "{kind}"
            );
            let alignment = cur["alignment"].as_str().expect("alignment text missing");
            assert_eq!(
                alignment.matches('-').count(),
                gap_count,
                "{kind}: expected {gap_count} gap columns:\n{alignment}"
            );
            if !extra_primer.is_empty() {
                assert!(
                    alignment.contains(extra_primer),
                    "{kind}: inserted bases must stay visible:\n{alignment}"
                );
            }
        }
    }

    #[test]
    fn primer_alignment_includes_all_alternative_sites() {
        let tm = libregene_core::primer::thermodynamics::TmParams {
            algorithm: Default::default(),
            na_conc: 0.050,
            mg_conc: 0.0,
            dntp_conc: 0.0,
            tris_conc: 0.0,
            primer_conc: 2.5e-7,
        };
        let res = compute_primer_alignment_sync(
            "ACGTACGTACGTACGT",
            false,
            "repeat-primer",
            "ACGTAC",
            Some(6),
            &tm,
        )
        .expect("alignment computation failed");
        let alternatives = res["alternatives"]
            .as_array()
            .expect("alternatives missing");
        assert!(!alternatives.is_empty());
        for site in alternatives {
            let alignment = site["alignment"]
                .as_str()
                .unwrap_or_else(|| panic!("alternative alignment missing: {site}"));
            assert!(!alignment.trim().is_empty());
        }
    }

    #[test]
    fn primer_alignment_uses_authoritative_editor_sites_for_existing_primers() {
        let primer = "AAAACCCCGGGGTTTTTT";
        let template = format!("{}AAAA{}", primer, &primer[primer.len() - 10..]);
        let tm = libregene_core::primer::thermodynamics::TmParams::default();
        let stored = libregene_core::primer::align::compute_binding_sites(
            &template,
            primer,
            "fwd",
            "p1",
            "linear",
            f64::NEG_INFINITY,
        );
        assert_eq!(stored.len(), 1);

        let existing = crate::commands::primers::compute_primer_alignment_with_sites_sync(
            &template,
            false,
            "existing-primer",
            primer,
            Some(6),
            &tm,
            Some(stored),
        )
        .expect("stored site alignment");
        assert!(existing["alternatives"].as_array().unwrap().is_empty());

        let preview =
            compute_primer_alignment_sync(&template, false, "preview-primer", primer, Some(6), &tm)
                .expect("shorter preview seed finds the additional site");
        assert!(!preview["alternatives"].as_array().unwrap().is_empty());
    }

    #[test]
    fn primer_alignment_does_not_join_disconnected_tail_to_seed() {
        let primer = "AAAAAAAACCCCGGGGTTTT";
        let mut template: Vec<u8> = (0..500)
            .map(|i| match (i * 37 + i / 7) % 4 {
                0 => b'A',
                1 => b'C',
                2 => b'G',
                _ => b'T',
            })
            .collect();
        template[100..120].copy_from_slice(primer.as_bytes());
        template[235..239].copy_from_slice(b"AACC");
        template[299] = b'A';
        template[300..308].copy_from_slice(b"GGGGTTTT");
        let template = String::from_utf8(template).unwrap();
        let result = compute_primer_alignment_sync(
            &template,
            false,
            "synthetic-primer",
            primer,
            Some(8),
            &Default::default(),
        )
        .unwrap();
        let site = result["alternatives"]
            .as_array()
            .unwrap()
            .iter()
            .find(|site| site["strand"] == 1 && site["start"] == 300)
            .expect("alternative must start at its seed, not the distant tail match");
        assert_eq!(site["end"], 308);
        let alignment = site["alignment"].as_str().unwrap();
        assert!(alignment.contains("↑301"));
        assert!(alignment.contains("↑308"));
        assert!(!alignment.contains("↑236"));
    }

    #[test]
    fn validate_path_accepts_normal_sequence_file() {
        assert_eq!(
            validate_user_path("C:/some/dir/plasmid.gbk", SEQ_EXTS).unwrap(),
            "gbk"
        );
        assert_eq!(validate_user_path("plasmid.fa", SEQ_EXTS).unwrap(), "fa");
        assert_eq!(validate_user_path("reads.faa", SEQ_EXTS).unwrap(), "faa");
        assert_eq!(validate_user_path("genome.gbff", SEQ_EXTS).unwrap(), "gbff");
        assert_eq!(validate_user_path("entry.gp", SEQ_EXTS).unwrap(), "gp");
        assert_eq!(validate_user_path("mystery.seq", SEQ_EXTS).unwrap(), "seq");
    }

    #[test]
    fn validate_path_rejects_empty() {
        assert!(validate_user_path("   ", SEQ_EXTS).is_err());
    }

    #[test]
    fn validate_path_rejects_parent_traversal() {
        // The headline case: a raw path string from an untrusted caller must
        // not be able to escape a directory or point at arbitrary files via ..
        assert!(validate_user_path("../etc/passwd", SEQ_EXTS).is_err());
        assert!(validate_user_path("dir/../../secret.gbk", SEQ_EXTS).is_err());
        assert!(validate_user_path("../../../../Windows/System32/x.gbk", SEQ_EXTS).is_err());
    }

    #[test]
    fn validate_path_rejects_wrong_extension() {
        // Even a benign-looking path must have a sequence/export extension,
        // so an untrusted caller can't read/write e.g. .bashrc by extension swap.
        assert!(validate_user_path("notes.txt", SEQ_EXTS).is_err());
        assert!(validate_user_path("noext", SEQ_EXTS).is_err());
    }

    #[test]
    fn validate_path_accepts_text_exports_for_write() {
        assert_eq!(
            validate_user_path("enzymes.csv", TEXT_EXPORT_EXTS).unwrap(),
            "csv"
        );
        assert_eq!(
            validate_user_path("data.json", TEXT_EXPORT_EXTS).unwrap(),
            "json"
        );
        assert!(validate_user_path("evil.exe", TEXT_EXPORT_EXTS).is_err());
    }

    #[test]
    fn validate_path_accepts_codon_output_exts() {
        assert_eq!(
            validate_user_path("out.gbk", CODON_OUTPUT_EXTS).unwrap(),
            "gbk"
        );
        assert_eq!(
            validate_user_path("out.GB", CODON_OUTPUT_EXTS).unwrap(),
            "gb"
        );
        assert_eq!(
            validate_user_path("out.gpt", CODON_OUTPUT_EXTS).unwrap(),
            "gpt"
        );
        assert_eq!(
            validate_user_path("out.fasta", CODON_OUTPUT_EXTS).unwrap(),
            "fasta"
        );
        assert!(validate_user_path("out.ab1", CODON_OUTPUT_EXTS).is_err());
        assert!(validate_user_path("out.txt", CODON_OUTPUT_EXTS).is_err());
    }

    #[tokio::test]
    async fn open_file_response_carries_revision_for_stale_snapshot_guards() {
        let path = std::env::temp_dir().join(format!(
            "libregene-open-revision-{}.fasta",
            std::process::id()
        ));
        std::fs::write(&path, ">sequence\nACGT\n").unwrap();
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        let agent_tabs: AgentTabs = Arc::new(RwLock::new(HashMap::new()));
        let workspace: crate::mcp::Workspace = Arc::new(RwLock::new(Vec::new()));
        let out = do_open_file(
            &pm,
            &agent_tabs,
            &workspace,
            path.to_string_lossy().into_owned(),
            None,
            None,
            None,
        )
        .await
        .unwrap();
        assert!(out.get("error").is_none(), "{out}");
        let id = out["id"].as_str().unwrap();
        let revision = pm.read().await.revision(id);
        assert!(revision > 0);
        assert_eq!(out["revision"], revision);
        assert_eq!(out["projectId"], id);
        std::fs::remove_file(&path).ok();
    }

    #[tokio::test]
    async fn open_file_defers_enzymes_and_preserves_methylation_settings() {
        let path = std::env::temp_dir().join(format!(
            "libregene-open-deferred-enzymes-{}.fasta",
            std::process::id()
        ));
        std::fs::write(&path, ">sequence\nGAATTCGAATTC\n").unwrap();
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        let agent_tabs: AgentTabs = Arc::new(RwLock::new(HashMap::new()));
        let workspace: crate::mcp::Workspace = Arc::new(RwLock::new(Vec::new()));
        let out = do_open_file(
            &pm,
            &agent_tabs,
            &workspace,
            path.to_string_lossy().into_owned(),
            None,
            Some(vec!["Dam".to_string(), "dcm".to_string()]),
            Some(3),
        )
        .await
        .unwrap();
        assert!(out.get("error").is_none(), "{out}");
        assert_eq!(out["enzymesStale"], true);
        assert!(out.get("enzymes").is_none());
        let id = out["id"].as_str().unwrap();
        assert!(!pm.read().await.derived_is_current(id));

        let enzymes = do_get_enzymes(&pm, id).await.unwrap();
        assert!(!enzymes["enzymes"].as_array().unwrap().is_empty());
        let pm = pm.read().await;
        let project = pm.get_project_by_id(id).unwrap();
        assert_eq!(project.methylation_systems, ["dam", "dcm"]);
        assert_eq!(project.methylation_overlap, 3);
        assert!(pm.derived_is_current(id));
        drop(pm);
        std::fs::remove_file(&path).ok();
    }

    #[tokio::test]
    async fn save_as_adopts_chosen_file_stem_as_locus() {
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .open_project(
                "untitled-1".to_string(),
                ProjectData {
                    name: "Untitled".to_string(),
                    sequence: "GATTACAGTCGATTACAGTC".to_string(),
                    length: 20,
                    topology: "circular".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();
        let dir = std::env::temp_dir().join(format!("libregene-saveas-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("My Plasmid.gbk");
        let out = do_save_file(
            &pm,
            "untitled-1".to_string(),
            path.to_str().unwrap().to_string(),
            true,
        )
        .await
        .unwrap();
        assert!(out.get("error").is_none(), "{out}");
        let final_id = out["projectId"].as_str().unwrap();
        // In-memory name adopted the chosen stem.
        assert_eq!(
            pm.read().await.get_project_by_id(final_id).unwrap().name,
            "My Plasmid"
        );
        // LOCUS carries it (spaces → underscores).
        let text = std::fs::read_to_string(&path).unwrap();
        let first_line = text.lines().next().unwrap_or("");
        assert!(first_line.starts_with("LOCUS"), "{first_line}");
        assert!(first_line.contains("My_Plasmid"), "{first_line}");
        std::fs::remove_file(&path).ok();
    }

    #[tokio::test]
    async fn save_as_libregene_suffixes_roundtrip_without_leaking_into_names() {
        let dir =
            std::env::temp_dir().join(format!("libregene-saveas-native-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        for (molecule_type, sequence, extension) in [
            ("dna", "GATTACAGTCGATTACAGTC", "libregene.gbk"),
            ("protein", "MVS*", "libregene.gpt"),
        ] {
            let project_id = format!("untitled-native-{molecule_type}");
            let pm = Arc::new(RwLock::new(ProjectManager::new()));
            pm.write()
                .await
                .open_project(
                    project_id.clone(),
                    ProjectData {
                        name: "Untitled".to_string(),
                        sequence: sequence.to_string(),
                        length: sequence.len() as i64,
                        molecule_type: molecule_type.to_string(),
                        ..Default::default()
                    },
                )
                .unwrap();
            let path = dir.join(format!("Native.{extension}"));
            let out = do_save_file(&pm, project_id, path.to_string_lossy().into_owned(), true)
                .await
                .unwrap();
            assert!(out.get("error").is_none(), "{out}");

            let final_id = out["projectId"].as_str().unwrap();
            assert_eq!(
                pm.read().await.get_project_by_id(final_id).unwrap().name,
                "Native"
            );
            let parsed = file_io::parse_file(&path).unwrap();
            assert_eq!(parsed.name, "Native");
            assert_eq!(parsed.molecule_type, molecule_type);
            assert_eq!(parsed.sequence.len(), sequence.len());
            std::fs::remove_file(&path).ok();
        }
        std::fs::remove_dir(&dir).ok();
    }

    #[tokio::test]
    async fn direct_save_keeps_existing_locus_name() {
        let path =
            std::env::temp_dir().join(format!("libregene-directsave-{}.gbk", std::process::id()));
        let id = path.to_str().unwrap().to_string();
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .open_project(
                id.clone(),
                ProjectData {
                    name: "OriginalLocus".to_string(),
                    sequence: "GATTACAGTCGATTACAGTC".to_string(),
                    length: 20,
                    topology: "linear".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();
        let out = do_save_file(&pm, id.clone(), id.clone(), true)
            .await
            .unwrap();
        assert!(out.get("error").is_none(), "{out}");
        let text = std::fs::read_to_string(&path).unwrap();
        let first_line = text.lines().next().unwrap_or("");
        assert!(first_line.contains("OriginalLocus"), "{first_line}");
        std::fs::remove_file(&path).ok();
    }

    #[tokio::test]
    async fn check_primer_binding_returns_all_sites_best_first() {
        // "GATTACAGTC" occurs twice in the template (linear): 0..10 and 10..20.
        // (10-mer — a 7-mer has negative Tm under the SnapGene-aligned defaults
        // and would be filtered out by the tm threshold.)
        let tpl = "GATTACAGTCGATTACAGTC";
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .open_project(
                "p1".to_string(),
                ProjectData {
                    sequence: tpl.to_string(),
                    length: tpl.len() as i64,
                    topology: "linear".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();
        let primers = vec![Primer {
            id: "f1".to_string(),
            name: "f1".to_string(),
            r#type: "fwd".to_string(),
            primer_seq: "GATTACAGTC".to_string(),
            hidden: false,
            binding_sites: Vec::new(),
        }];
        let out = do_check_primers_binding(&pm, "p1", primers).await.unwrap();
        let results = out["results"].as_array().expect("results array");
        assert_eq!(results.len(), 1);
        let r0 = &results[0];
        assert_eq!(r0["id"], "f1");
        assert_eq!(r0["binds"], true);
        assert_eq!(r0["bindingSiteCount"], 2);
        let sites = r0["sites"].as_array().expect("sites array");
        assert_eq!(sites.len(), 2);
        // Every site carries the documented fields.
        for s in sites {
            for key in [
                "strand",
                "templateStart",
                "templateEnd",
                "tm",
                "annealLen",
                "mismatchedTail",
                "alignedTemplate",
                "matchMask",
            ] {
                assert!(s.get(key).is_some(), "site missing field {}", key);
            }
        }
        // `site` is the best (first) site; `sites` is best-first (Tm desc).
        let starts: Vec<i64> = sites
            .iter()
            .map(|s| s["templateStart"].as_i64().unwrap())
            .collect();
        assert_eq!(r0["site"]["templateStart"], sites[0]["templateStart"]);
        assert!(starts.contains(&0) && starts.contains(&10));
        let tms: Vec<f64> = sites.iter().map(|s| s["tm"].as_f64().unwrap()).collect();
        assert!(tms.windows(2).all(|w| w[0] >= w[1]));
    }

    #[tokio::test]
    async fn check_primer_binding_reports_tail_coverage() {
        // Enzyme-tail primer: "GCG" protect+site-like tail whose 3'-most base
        // happens to match the template next to the anneal core. The footprint
        // stops at the first 5'-ward mismatch, but alignedTemplate/matchMask
        // must expose the tail's per-base pairing against the template.
        let tpl = "TGCGTACGCTAGCTA";
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .open_project(
                "p1".to_string(),
                ProjectData {
                    sequence: tpl.to_string(),
                    length: tpl.len() as i64,
                    topology: "linear".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();
        let primers = vec![Primer {
            id: "t1".to_string(),
            name: "t1".to_string(),
            r#type: "fwd".to_string(),
            primer_seq: "AGCGTACGCTAGCTA".to_string(),
            hidden: false,
            binding_sites: Vec::new(),
        }];
        let out = do_check_primers_binding(&pm, "p1", primers).await.unwrap();
        let r0 = &out["results"][0];
        let site = &r0["sites"][0];
        // Footprint: primer[1..] "GCGTACGCTAGCTA" matches template[1..15];
        // primer[0] 'A' faces template[0] 'T' — a mismatch the mask must show.
        assert_eq!(site["mismatchedTail"], 1);
        assert_eq!(site["alignedTemplate"], "TGCGTACGCTAGCTA");
        assert_eq!(site["matchMask"], ".||||||||||||||");
        // annealLen covers the tail bases that pair (14), beyond a nominal
        // 13-bp design core — the documented design/check discrepancy.
        assert_eq!(site["annealLen"], 14);
    }

    #[tokio::test]
    async fn resolve_project_id_uses_active_project() {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("mock app builds");
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .open_project(
                "p1".to_string(),
                ProjectData {
                    sequence: "GATTACA".to_string(),
                    length: 7,
                    topology: "linear".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();
        app.manage(AppState {
            pm: pm.clone(),
            agent_tabs: Arc::new(RwLock::new(HashMap::new())),
            workspace: Arc::new(RwLock::new(Vec::new())),
            session_edit_log: Arc::new(RwLock::new(Default::default())),
            pending_opens: Arc::new(std::sync::Mutex::new(Vec::new())),
            tray_status: Arc::new(std::sync::Mutex::new(None)),
        });
        let state = app.state::<AppState>();
        assert_eq!(resolve_project_id(&state).await.unwrap(), "p1");
    }

    #[tokio::test]
    async fn concurrent_primer_adds_do_not_clobber_each_other() {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("mock app builds");
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .open_project(
                "p1".to_string(),
                ProjectData {
                    sequence: "GATTACAGATTACAGATTACA".to_string(),
                    length: 21,
                    topology: "linear".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();
        let agent_tabs: AgentTabs = Arc::new(RwLock::new(HashMap::new()));
        let mk = |id: &str| Primer {
            id: id.to_string(),
            name: id.to_string(),
            r#type: "fwd".to_string(),
            primer_seq: "GATTACA".to_string(),
            hidden: false,
            binding_sites: Vec::new(),
        };

        // Two adds racing on the same empty list: each snapshots the same
        // state, so a naive last-writer-wins write-back would drop one.
        let (a, b) = tokio::join!(
            do_add_primer(app.handle(), &pm, &agent_tabs, None, "p1", mk("f1"),),
            do_add_primer(app.handle(), &pm, &agent_tabs, None, "p1", mk("f2"),),
        );
        a.unwrap();
        b.unwrap();

        let pm = pm.read().await;
        let p = pm.get_project_by_id("p1").unwrap();
        let names: Vec<&str> = p.primers.iter().map(|pr| pr.name.as_str()).collect();
        assert!(
            names.contains(&"f1") && names.contains(&"f2"),
            "both primers must survive a concurrent add: {:?}",
            names
        );
    }

    #[tokio::test]
    async fn add_primer_preserves_existing_binding_sites() {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("mock app builds");
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        let existing = Primer {
            id: "old".to_string(),
            name: "old".to_string(),
            r#type: "fwd".to_string(),
            primer_seq: "GATTACA".to_string(),
            hidden: false,
            binding_sites: vec![libregene_core::models::PrimerBindingSite {
                primer_id: "old".to_string(),
                strand: 1,
                template_start: 999,
                template_end: 1000,
                tm: 0.0,
                gc_content: 0.0,
                match_score: 0,
                has_3_prime_mismatch: false,
                five_prime_tail: String::new(),
                three_prime_tail: String::new(),
                display_tail: String::new(),
                alignment: Default::default(),
            }],
        };
        pm.write()
            .await
            .open_project(
                "p1".to_string(),
                ProjectData {
                    sequence: "GATTACA".repeat(10),
                    length: 70,
                    topology: "linear".to_string(),
                    primers: vec![existing],
                    ..Default::default()
                },
            )
            .unwrap();
        let agent_tabs: AgentTabs = Arc::new(RwLock::new(HashMap::new()));
        do_add_primer(
            app.handle(),
            &pm,
            &agent_tabs,
            None,
            "p1",
            Primer {
                id: "new".to_string(),
                name: "new".to_string(),
                r#type: "fwd".to_string(),
                primer_seq: "GATTACAGATTACA".to_string(),
                hidden: false,
                binding_sites: Vec::new(),
            },
        )
        .await
        .unwrap();

        let pm = pm.read().await;
        let primers = &pm.get_project_by_id("p1").unwrap().primers;
        let old = primers.iter().find(|p| p.id == "old").unwrap();
        assert_eq!(old.binding_sites[0].template_start, 999);
        assert!(!primers
            .iter()
            .find(|p| p.id == "new")
            .unwrap()
            .binding_sites
            .is_empty());
    }

    #[tokio::test]
    async fn create_project_validates_feature_segment_encoding_order() {
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        let agent_tabs: AgentTabs = Arc::new(RwLock::new(HashMap::new()));
        let workspace: crate::mcp::Workspace = Arc::new(RwLock::new(Vec::new()));
        let seq = "A".repeat(5000);
        let nf = |name: &str, segments: Vec<Segment>| NewFeatureInput {
            name: name.to_string(),
            ftype: "gene".to_string(),
            color: "#fff".to_string(),
            strand: "+".to_string(),
            segments,
        };

        // Origin-wrapping feature in encoding order (tail first) keeps
        // start > end semantics instead of being flattened.
        let ok = do_create_project(
            &pm,
            &agent_tabs,
            &workspace,
            "circ".to_string(),
            seq.clone(),
            "dna".to_string(),
            "circular".to_string(),
            vec![nf(
                "wrap",
                vec![
                    Segment {
                        start: 4900,
                        end: 4999,
                        color: None,
                    },
                    Segment {
                        start: 0,
                        end: 99,
                        color: None,
                    },
                ],
            )],
        )
        .await
        .unwrap();
        let feats = ok["features"].as_array().unwrap();
        assert_eq!(feats[0]["start"], 4900);
        assert_eq!(feats[0]["end"], 99);

        // Head-before-tail disorder → explicit error instead of a phantom wrap.
        let bad = do_create_project(
            &pm,
            &agent_tabs,
            &workspace,
            "circ2".to_string(),
            seq.clone(),
            "dna".to_string(),
            "circular".to_string(),
            vec![nf(
                "bad",
                vec![
                    Segment {
                        start: 0,
                        end: 99,
                        color: None,
                    },
                    Segment {
                        start: 4900,
                        end: 4999,
                        color: None,
                    },
                    Segment {
                        start: 200,
                        end: 299,
                        color: None,
                    },
                ],
            )],
        )
        .await
        .unwrap();
        assert!(
            bad["error"].as_str().unwrap().contains("encoding order"),
            "{}",
            bad
        );

        // A segment with start > end is not a linear span → error.
        let bad2 = do_create_project(
            &pm,
            &agent_tabs,
            &workspace,
            "circ3".to_string(),
            seq.clone(),
            "dna".to_string(),
            "circular".to_string(),
            vec![nf(
                "bad2",
                vec![Segment {
                    start: 100,
                    end: 50,
                    color: None,
                }],
            )],
        )
        .await
        .unwrap();
        assert!(bad2["error"].as_str().is_some(), "{}", bad2);

        // Multi-segment linear feature (ascending, no wrap) stays valid.
        let ok2 = do_create_project(
            &pm,
            &agent_tabs,
            &workspace,
            "linear".to_string(),
            seq.clone(),
            "dna".to_string(),
            "linear".to_string(),
            vec![nf(
                "multi",
                vec![
                    Segment {
                        start: 10,
                        end: 20,
                        color: None,
                    },
                    Segment {
                        start: 30,
                        end: 40,
                        color: None,
                    },
                ],
            )],
        )
        .await
        .unwrap();
        let feats2 = ok2["features"].as_array().unwrap();
        assert_eq!(feats2[0]["start"], 10);
        assert_eq!(feats2[0]["end"], 40);
    }

    #[tokio::test]
    async fn concurrent_project_creation_preserves_both_unsaved_projects() {
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        let agent_tabs: AgentTabs = Arc::new(RwLock::new(HashMap::new()));
        let workspace: crate::mcp::Workspace = Arc::new(RwLock::new(Vec::new()));
        let create = |name: &str, sequence: String| {
            do_create_project(
                &pm,
                &agent_tabs,
                &workspace,
                name.to_string(),
                sequence,
                "dna".to_string(),
                "linear".to_string(),
                Vec::new(),
            )
        };
        let (first, second) = tokio::join!(
            create("first", "A".repeat(100)),
            create("second", "C".repeat(100))
        );
        let first = first.unwrap();
        let second = second.unwrap();
        let first_id = first["id"].as_str().unwrap();
        let second_id = second["id"].as_str().unwrap();
        assert_ne!(first_id, second_id);

        let pm = pm.read().await;
        assert_eq!(
            pm.get_project_by_id(first_id).unwrap().sequence,
            "A".repeat(100)
        );
        assert_eq!(
            pm.get_project_by_id(second_id).unwrap().sequence,
            "C".repeat(100)
        );
        assert!(pm.is_dirty(first_id));
        assert!(pm.is_dirty(second_id));
        assert_eq!(first["revision"], pm.revision(first_id));
        assert_eq!(second["revision"], pm.revision(second_id));
        assert_eq!(first["projectId"], first_id);
        assert_eq!(second["projectId"], second_id);
    }

    #[tokio::test]
    async fn concurrent_alignment_adds_do_not_clobber_each_other() {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("mock app builds");
        // Pseudo-random 200 bp template (repeats would confuse the aligner).
        let mut seq = String::new();
        let mut x = 7u64;
        for _ in 0..200 {
            x = x
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            seq.push(b"ACGT"[(x >> 33) as usize & 3] as char);
        }
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .open_project(
                "p1".to_string(),
                ProjectData {
                    sequence: seq.clone(),
                    length: 200,
                    topology: "linear".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();
        let agent_tabs: AgentTabs = Arc::new(RwLock::new(HashMap::new()));
        let read = seq[20..170].to_string();

        // Two adds racing on the same empty alignment list: each snapshots
        // the same state, so a naive last-writer-wins write-back would drop
        // one alignment (and both would allocate the same id).
        let (a, b) = tokio::join!(
            do_add_alignment_seq(
                app.handle(),
                &pm,
                &agent_tabs,
                None,
                "p1",
                "r1".to_string(),
                read.clone(),
                None,
                None,
                libregene_core::align::AlignAlgorithm::SmithWaterman,
            ),
            do_add_alignment_seq(
                app.handle(),
                &pm,
                &agent_tabs,
                None,
                "p1",
                "r2".to_string(),
                read.clone(),
                None,
                None,
                libregene_core::align::AlignAlgorithm::SmithWaterman,
            ),
        );
        a.unwrap();
        b.unwrap();

        let pm = pm.read().await;
        let p = pm.get_project_by_id("p1").unwrap();
        let names: Vec<&str> = p.alignments.iter().map(|al| al.name.as_str()).collect();
        assert!(
            names.contains(&"r1") && names.contains(&"r2"),
            "both alignments must survive a concurrent add: {:?}",
            names
        );
        let ids: std::collections::HashSet<&str> =
            p.alignments.iter().map(|al| al.id.as_str()).collect();
        assert_eq!(ids.len(), p.alignments.len(), "ids must be unique");
    }

    #[tokio::test]
    async fn commit_computed_alignment_merges_onto_changed_list() {
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .open_project(
                "p1".to_string(),
                ProjectData {
                    sequence: "ACGT".repeat(50),
                    length: 200,
                    topology: "linear".to_string(),
                    alignments: vec![
                        libregene_core::models::Alignment {
                            id: "aln-1".to_string(),
                            name: "old".to_string(),
                            ..Default::default()
                        },
                        // A concurrent add that slipped in after the snapshot.
                        libregene_core::models::Alignment {
                            id: "aln-9".to_string(),
                            name: "concurrent".to_string(),
                            ..Default::default()
                        },
                    ],
                    ..Default::default()
                },
            )
            .unwrap();
        // The computed state derives from a snapshot of [aln-1] plus the new
        // alignment (id allocated from the snapshot).
        let computed = ProjectData {
            alignments: vec![
                libregene_core::models::Alignment {
                    id: "aln-1".to_string(),
                    name: "old".to_string(),
                    ..Default::default()
                },
                libregene_core::models::Alignment {
                    id: "aln-2".to_string(),
                    name: "new".to_string(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let revision = pm.read().await.template_revision("p1");
        commit_computed_alignment(&pm, "p1", &["aln-1".to_string()], revision, computed).await;
        let pmr = pm.read().await;
        let p = pmr.get_project_by_id("p1").unwrap();
        let ids: Vec<&str> = p.alignments.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids.len(), 3, "{ids:?}");
        assert!(ids.contains(&"aln-1") && ids.contains(&"aln-9"), "{ids:?}");
        let new = p.alignments.iter().find(|a| a.name == "new").unwrap();
        assert!(
            new.id != "aln-2" || !ids[..2].contains(&"aln-2"),
            "id re-allocated from the live list: {ids:?}"
        );
    }

    #[tokio::test]
    async fn stale_alignment_result_is_rejected_after_template_change() {
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .open_project(
                "p1".to_string(),
                ProjectData {
                    sequence: "ACGT".repeat(50),
                    length: 200,
                    alignments: vec![libregene_core::models::Alignment {
                        id: "aln-1".to_string(),
                        name: "old".to_string(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            )
            .unwrap();
        let revision = pm.read().await.template_revision("p1");
        pm.write().await.bump_template_revision("p1");
        let computed = ProjectData {
            alignments: vec![libregene_core::models::Alignment {
                id: "aln-2".to_string(),
                name: "stale".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let committed =
            commit_computed_alignment(&pm, "p1", &["aln-1".to_string()], revision, computed).await;
        assert_eq!(committed, None);
        let pm = pm.read().await;
        let p = pm.get_project_by_id("p1").unwrap();
        assert_eq!(p.alignments.len(), 1);
        assert_eq!(p.alignments[0].name, "old");
    }

    #[tokio::test]
    async fn commit_computed_alignment_batch_appends_atomically() {
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .open_project(
                "p1".to_string(),
                ProjectData {
                    sequence: "ACGT".repeat(50),
                    length: 200,
                    topology: "linear".to_string(),
                    alignments: vec![libregene_core::models::Alignment {
                        id: "aln-9".to_string(),
                        name: "existing".to_string(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            )
            .unwrap();
        let revision = pm.read().await.template_revision("p1");
        let computed = ["first", "second"]
            .map(|name| libregene_core::models::Alignment {
                name: name.to_string(),
                ..Default::default()
            })
            .into_iter()
            .collect();
        let ids = commit_computed_alignments(&pm, "p1", revision, computed)
            .await
            .unwrap();
        assert_eq!(ids.len(), 2);
        {
            let pm = pm.read().await;
            let p = pm.get_project_by_id("p1").unwrap();
            assert_eq!(p.alignments.len(), 3);
            assert_eq!(p.alignments[1].name, "first");
            assert_eq!(p.alignments[2].name, "second");
            assert!(p
                .alignments
                .iter()
                .all(|a| a.id != "aln-9" || a.name == "existing"));
        }

        pm.write().await.bump_template_revision("p1");
        let stale = vec![libregene_core::models::Alignment {
            name: "stale".to_string(),
            ..Default::default()
        }];
        assert_eq!(
            commit_computed_alignments(&pm, "p1", revision, stale).await,
            None
        );
        assert_eq!(
            pm.read()
                .await
                .get_project_by_id("p1")
                .unwrap()
                .alignments
                .len(),
            3
        );
    }

    #[tokio::test]
    async fn save_as_rejects_an_already_open_target_without_overwriting_it() {
        let dir =
            std::env::temp_dir().join(format!("libregene-open-target-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a_path = dir.join("a.gbk");
        let b_path = dir.join("b.gbk");
        let a_id = crate::normalize_project_path(a_path.to_str().unwrap()).unwrap();
        let b_id = crate::normalize_project_path(b_path.to_str().unwrap()).unwrap();
        let project = |name: &str, sequence: &str| ProjectData {
            name: name.to_string(),
            sequence: sequence.to_string(),
            length: sequence.len() as i64,
            topology: "linear".to_string(),
            ..Default::default()
        };
        file_io::gbk::write_gbk(&project("B", "CCCC"), &b_path).unwrap();
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write().await.load(&a_id, project("A", "AAAA")).unwrap();
        pm.write().await.load(&b_id, project("B", "CCCC")).unwrap();
        let out = do_save_file(&pm, a_id, b_path.to_string_lossy().into_owned(), true)
            .await
            .unwrap();
        assert!(out.get("error").is_some(), "{out}");
        assert_eq!(file_io::parse_file(&b_path).unwrap().sequence, "CCCC");
        assert!(pm.read().await.get_project_by_id(&b_id).is_some());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn crossed_save_as_calls_return_without_deadlock() {
        let dir =
            std::env::temp_dir().join(format!("libregene-crossed-save-as-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a_path = dir.join("a.gbk");
        let b_path = dir.join("b.gbk");
        let a_id = crate::normalize_project_path(a_path.to_str().unwrap()).unwrap();
        let b_id = crate::normalize_project_path(b_path.to_str().unwrap()).unwrap();
        let project = |name: &str, sequence: &str| ProjectData {
            name: name.to_string(),
            sequence: sequence.to_string(),
            length: sequence.len() as i64,
            topology: "linear".to_string(),
            ..Default::default()
        };
        file_io::gbk::write_gbk(&project("A", "AAAA"), &a_path).unwrap();
        file_io::gbk::write_gbk(&project("B", "CCCC"), &b_path).unwrap();
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write().await.load(&a_id, project("A", "AAAA")).unwrap();
        pm.write().await.load(&b_id, project("B", "CCCC")).unwrap();

        let results = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            tokio::join!(
                do_save_file(&pm, a_id.clone(), b_id.clone(), true),
                do_save_file(&pm, b_id.clone(), a_id.clone(), true)
            )
        })
        .await
        .expect("crossed Save As calls must not deadlock");

        for result in [results.0, results.1] {
            let out = result.unwrap();
            assert!(out.get("error").is_some(), "{out}");
        }
        assert_eq!(file_io::parse_file(&a_path).unwrap().sequence, "AAAA");
        assert_eq!(file_io::parse_file(&b_path).unwrap().sequence, "CCCC");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn codon_sequence_update_rejects_stale_snapshot() {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("mock app builds");
        let pm = Arc::new(RwLock::new(ProjectManager::new()));
        pm.write()
            .await
            .open_project(
                "p1".to_string(),
                ProjectData {
                    sequence: "GAGGAGGAGTAA".to_string(),
                    length: 12,
                    topology: "linear".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();
        let agent_tabs: AgentTabs = Arc::new(RwLock::new(HashMap::new()));

        let err = do_update_sequence_if_unchanged(
            app.handle(),
            &pm,
            &agent_tabs,
            None,
            "p1".to_string(),
            "TTTTTTTTTTTT",
            "GAAGAAGAATAA".to_string(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("Sequence changed"), "{err}");
        let pm = pm.read().await;
        let project = pm.get_project_by_id("p1").unwrap();
        assert_eq!(project.sequence, "GAGGAGGAGTAA");
        assert_eq!(project.length, 12);
    }

    #[test]
    fn merge_recomputed_after_edit_cas_and_primer_merge() {
        let mk_primer = |id: &str, sites: usize| Primer {
            id: id.to_string(),
            name: id.to_string(),
            r#type: "fwd".to_string(),
            primer_seq: "ACGT".to_string(),
            hidden: false,
            binding_sites: vec![
                libregene_core::models::PrimerBindingSite {
                    primer_id: id.to_string(),
                    strand: 1,
                    template_start: 0,
                    template_end: 4,
                    tm: 60.0,
                    gc_content: 0.5,
                    match_score: 4,
                    has_3_prime_mismatch: false,
                    five_prime_tail: String::new(),
                    three_prime_tail: String::new(),
                    display_tail: String::new(),
                    alignment: Default::default(),
                };
                sites
            ],
        };
        // Same sequence: enzymes replaced, existing primer's sites updated,
        // concurrently added primer kept, concurrently deleted primer gone.
        let mut live = ProjectData {
            sequence: "ACGTACGT".to_string(),
            length: 8,
            primers: vec![mk_primer("keep", 0), mk_primer("added", 1)],
            ..Default::default()
        };
        let computed = ProjectData {
            sequence: "ACGTACGT".to_string(),
            length: 8,
            derived: libregene_core::models::DerivedProjectData {
                enzymes: vec![libregene_core::models::Enzyme {
                    name: "EcoRI".to_string(),
                    ..Default::default()
                }],
                template_revision: 0,
            },
            primers: vec![mk_primer("keep", 2), mk_primer("deleted", 3)],
            ..Default::default()
        };
        assert!(merge_recomputed_after_edit(&mut live, computed));
        assert_eq!(live.derived.enzymes.len(), 1);
        assert_eq!(live.derived.enzymes[0].name, "EcoRI");
        let ids: Vec<&str> = live.primers.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["keep", "added"], "{ids:?}");
        assert_eq!(live.primers[0].binding_sites.len(), 2);
        assert_eq!(live.primers[1].binding_sites.len(), 1);

        // Sequence changed under the recompute: nothing is written back.
        let mut live = ProjectData {
            sequence: "TTTT".to_string(),
            length: 4,
            ..Default::default()
        };
        let computed = ProjectData {
            sequence: "ACGTACGT".to_string(),
            length: 8,
            derived: libregene_core::models::DerivedProjectData {
                enzymes: vec![libregene_core::models::Enzyme {
                    name: "EcoRI".to_string(),
                    ..Default::default()
                }],
                template_revision: 0,
            },
            ..Default::default()
        };
        assert!(!merge_recomputed_after_edit(&mut live, computed));
        assert!(live.derived.enzymes.is_empty());
    }

    #[test]
    fn recompute_commit_rejects_stale_revision_and_accepts_latest() {
        let mut pm = ProjectManager::new();
        pm.load(
            "p1",
            ProjectData {
                sequence: "ACGTACGT".to_string(),
                length: 8,
                ..Default::default()
            },
        )
        .unwrap();
        let stale_revision = pm.revision("p1");
        let computed = ProjectData {
            sequence: "ACGTACGT".to_string(),
            length: 8,
            derived: libregene_core::models::DerivedProjectData {
                enzymes: vec![libregene_core::models::Enzyme {
                    name: "EcoRI".to_string(),
                    ..Default::default()
                }],
                template_revision: 0,
            },
            ..Default::default()
        };

        pm.mark_dirty("p1");
        assert!(!commit_recomputed_project(
            &mut pm,
            "p1",
            stale_revision,
            computed.clone()
        ));
        assert!(pm
            .get_project_by_id("p1")
            .unwrap()
            .derived
            .enzymes
            .is_empty());

        let latest_revision = pm.revision("p1");
        assert!(commit_recomputed_project(
            &mut pm,
            "p1",
            latest_revision,
            computed
        ));
        assert_eq!(pm.get_project_by_id("p1").unwrap().derived.enzymes.len(), 1);
    }
}
