use super::common::*;
use crate::mcp::*;
use libregene_core::models::{Feature, Primer, ProjectData};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};
use tokio::sync::RwLock;

async fn handler_with_project_at(id: &str, project: ProjectData) -> LibreGeneMcp<MockRuntime> {
    let app = mock_builder()
        .build(mock_context(noop_assets()))
        .expect("mock app builds");
    let pm = Arc::new(RwLock::new(libregene_core::project::ProjectManager::new()));
    pm.write().await.load(id, project).unwrap();
    LibreGeneMcp::new(
        app.handle().clone(),
        pm,
        Arc::new(RwLock::new(HashMap::new())),
        Arc::new(RwLock::new(Vec::new())),
    )
}

fn temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("libregene-mcp-{}-{}", tag, std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn tiny_dna(name: &str, len: usize, seed: u64) -> ProjectData {
    let seq = synthetic_dna(len, seed);
    ProjectData {
        name: name.to_string(),
        sequence: seq,
        length: len as i64,
        topology: "linear".to_string(),
        molecule_type: "dna".to_string(),
        ..Default::default()
    }
}

#[tokio::test]
async fn reload_project_rereads_disk_and_respects_the_dirty_guard() {
    let dir = temp_dir("reload");
    let path = dir.join("reload.libregene.gbk");
    let id = crate::normalize_project_path(path.to_str().unwrap()).unwrap();
    let original = tiny_dna("reload", 60, 1);
    libregene_core::file_io::gbk::write_gbk(&original, &path).unwrap();
    let server = handler_with_project_at(&id, original.clone()).await;

    let mut replaced = original.clone();
    replaced.sequence = synthetic_dna(70, 2);
    replaced.length = 70;
    replaced.features = vec![feature("f_new", "new_gene", 0, 9, "+")];
    libregene_core::file_io::gbk::write_gbk(&replaced, &path).unwrap();

    let out = server
        .reload_project(Parameters(ReloadProjectRequest {
            project_id: id.clone(),
            force: None,
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(out["ok"], true, "{out}");
    assert_eq!(out["reloaded"], true, "{out}");
    assert_eq!(out["locked"], true, "{out}");
    {
        let pm = server.pm.read().await;
        let live = pm.get_project_by_id(&id).unwrap();
        assert_eq!(live.length, 70);
        assert_eq!(live.features[0].name, "new_gene");
        assert!(!pm.is_dirty(&id));
    }

    // Concurrent unsaved edits block a reload unless forced.
    server.pm.write().await.mark_dirty(&id);
    let mut changed_again = replaced.clone();
    changed_again.sequence = synthetic_dna(80, 3);
    changed_again.length = 80;
    libregene_core::file_io::gbk::write_gbk(&changed_again, &path).unwrap();
    let refused = server
        .reload_project(Parameters(ReloadProjectRequest {
            project_id: id.clone(),
            force: None,
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(refused["ok"], false, "{refused}");
    assert_eq!(
        server
            .pm
            .read()
            .await
            .get_project_by_id(&id)
            .unwrap()
            .length,
        70
    );

    let forced = server
        .reload_project(Parameters(ReloadProjectRequest {
            project_id: id.clone(),
            force: Some(true),
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(forced["ok"], true, "{forced}");
    assert_eq!(forced["length"], 80, "{forced}");
    assert_eq!(
        server
            .pm
            .read()
            .await
            .get_project_by_id(&id)
            .unwrap()
            .length,
        80
    );
    assert!(!server.pm.read().await.is_dirty(&id));
    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test]
async fn close_project_requires_force_for_dirty_and_clears_the_project() {
    let server = handler_with_project(tiny_dna("to_close", 40, 4)).await;
    server.pm.write().await.mark_dirty("to_close");
    let refused = server
        .close_project(Parameters(CloseProjectRequest {
            project_id: "to_close".to_string(),
            force: None,
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(refused["ok"], false, "{refused}");
    assert!(server
        .pm
        .read()
        .await
        .get_project_by_id("to_close")
        .is_some());

    let closed = server
        .close_project(Parameters(CloseProjectRequest {
            project_id: "to_close".to_string(),
            force: Some(true),
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(closed["ok"], true, "{closed}");
    assert_eq!(closed["closedId"], "to_close", "{closed}");
    assert!(server
        .pm
        .read()
        .await
        .get_project_by_id("to_close")
        .is_none());
}

#[tokio::test]
async fn copy_project_opens_an_independent_copy_without_touching_the_source() {
    let dir = temp_dir("copy");
    let source_path = dir.join("source.libregene.gbk");
    let source_id = crate::normalize_project_path(source_path.to_str().unwrap()).unwrap();
    let mut source = tiny_dna("source", 50, 5);
    source.features = vec![feature("f1", "gene", 5, 14, "+")];
    libregene_core::file_io::gbk::write_gbk(&source, &source_path).unwrap();
    let server = handler_with_project_at(&source_id, source.clone()).await;
    server.pm.write().await.mark_dirty(&source_id);

    let copy_path = dir.join("copy.libregene.gbk");
    let out = server
        .copy_project(Parameters(CopyProjectRequest {
            project_id: source_id.clone(),
            path: copy_path.to_string_lossy().into_owned(),
            overwrite: None,
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(out["ok"], true, "{out}");
    let copy_id = crate::normalize_project_path(copy_path.to_str().unwrap()).unwrap();
    assert_eq!(out["projectId"], copy_id, "{out}");
    assert_eq!(out["copiedFrom"], source_id, "{out}");
    assert_eq!(out["locked"], true, "{out}");
    {
        let pm = server.pm.read().await;
        let copied = pm.get_project_by_id(&copy_id).unwrap();
        let live_source = pm.get_project_by_id(&source_id).unwrap();
        assert_eq!(copied.sequence, live_source.sequence);
        assert_eq!(copied.features.len(), 1);
        assert_eq!(copied.features[0].name, "gene");
        assert!(!pm.is_dirty(&copy_id));
        assert!(pm.is_dirty(&source_id), "source dirty state must survive");
        assert_eq!(pm.get_project_by_id(&source_id).unwrap().name, "source");
    }
    // Copy is independent: editing it must not affect the source.
    let edited = server
        .edit_sequence(Parameters(EditSequenceRequest {
            project_id: copy_id.clone(),
            start: 1,
            end: 1,
            replacement: Some("A".to_string()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(edited["ok"], true, "{edited}");
    {
        let pm = server.pm.read().await;
        let live_source = pm.get_project_by_id(&source_id).unwrap();
        assert_eq!(live_source.sequence, source.sequence);
    }

    // A path that is already open cannot be copied onto.
    let again = server
        .copy_project(Parameters(CopyProjectRequest {
            project_id: source_id.clone(),
            path: copy_path.to_string_lossy().into_owned(),
            overwrite: Some(true),
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(again["ok"], false, "{again}");
    let plain = server
        .copy_project(Parameters(CopyProjectRequest {
            project_id: source_id.clone(),
            path: dir.join("plain.gbk").to_string_lossy().into_owned(),
            overwrite: None,
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(
        plain["ok"], false,
        "copy_project needs the native suffix: {plain}"
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test]
async fn whole_project_gbk_save_preserves_primer_bind_features_and_primer_case() {
    let dir = temp_dir("export-fidelity");
    let seq = "TTTTACGTACGTACGTACGTACGT".to_string();
    let mut project = ProjectData {
        name: "export_fidelity".to_string(),
        sequence: seq.clone(),
        length: seq.len() as i64,
        topology: "linear".to_string(),
        molecule_type: "dna".to_string(),
        features: vec![Feature {
            id: "legacy_pb".to_string(),
            name: "legacy_primer_bind".to_string(),
            start: 0,
            end: 5,
            color: "#60A5FA".to_string(),
            ftype: "primer_bind".to_string(),
            segments: Vec::new(),
            strand: "+".to_string(),
            notes: String::new(),
            translation: String::new(),
            qualifiers: Vec::new(),
        }],
        primers: vec![Primer {
            id: "p_keep_id".to_string(),
            name: "tail_primer".to_string(),
            r#type: "fwd".to_string(),
            primer_seq: "AAAAACGTACGTACGTACGTACGT".to_string(),
            hidden: false,
            binding_sites: Vec::new(),
        }],
        ..Default::default()
    };
    libregene_core::primer::recompute(&mut project);
    let server = handler_with_project(project).await;
    let out_path = dir.join("fidelity.libregene.gbk");
    let out = server
        .save_file(Parameters(SaveFileRequest {
            project_id: "export_fidelity".to_string(),
            path: out_path.to_string_lossy().into_owned(),
            region: None,
            overwrite: None,
            include_text: None,
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(out["ok"], true, "{out}");

    let parsed = libregene_core::file_io::parse_file(&out_path).unwrap();
    assert_eq!(parsed.features.len(), 1, "primer_bind feature must survive");
    assert_eq!(parsed.features[0].ftype, "primer_bind");
    assert_eq!(parsed.features[0].id, "legacy_pb");
    assert_eq!(parsed.primers.len(), 1);
    assert_eq!(parsed.primers[0].id, "p_keep_id");
    assert_eq!(parsed.primers[0].r#type, "fwd");
    assert_eq!(
        parsed.primers[0].primer_seq, "AAAAACGTACGTACGTACGTACGT",
        "primer 5' tail case must survive the export"
    );
    std::fs::remove_dir_all(&dir).ok();
}
