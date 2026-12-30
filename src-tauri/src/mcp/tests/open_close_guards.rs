use super::common::*;
use crate::mcp::*;
use libregene_core::models::ProjectData;
use libregene_core::project::ProjectManager;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::test::{mock_builder, mock_context, noop_assets};
use tokio::sync::RwLock;

#[test]
fn project_id_is_required_on_project_tools() {
    assert!(
        serde_json::from_value::<EditSequenceRequest>(serde_json::json!({
            "start": 1,
            "end": 2,
            "replacement": "AA"
        }))
        .is_err()
    );
    assert!(
        serde_json::from_value::<SequenceRequest>(serde_json::json!({
            "start": 1,
            "end": 10
        }))
        .is_err()
    );
    assert!(serde_json::from_value::<OverviewRequest>(serde_json::json!({})).is_err());
}

#[tokio::test]
async fn project_tools_lock_and_modify_user_opened_projects_directly() {
    let server = handler_with_user_project(edit_test_project()).await;
    let edited = server
        .edit_sequence(Parameters(EditSequenceRequest {
            project_id: "edit_test".to_string(),
            start: 1,
            end: 2,
            replacement: Some("AA".to_string()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(edited["ok"], true, "{edited}");
    assert!(server.agent_tabs.read().await["edit_test"].locked);

    let updated = server
        .update_features(Parameters(UpdateFeaturesRequest {
            project_id: "edit_test".to_string(),
            operations: vec![FeatureOperation {
                action: FeatureAction::Create,
                feature_id: None,
                name: Some("x".to_string()),
                ftype: Some("misc_feature".to_string()),
                start: Some(1),
                end: Some(5),
                segments: None,
                strand: None,
                color: None,
                notes: None,
            }],
            include_text: None,
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(updated["ok"], true, "{updated}");

    server
        .read_sequence(Parameters(SequenceRequest {
            project_id: "edit_test".to_string(),
            start: Some(1),
            end: Some(10),
            ..Default::default()
        }))
        .await
        .unwrap();
}

#[tokio::test]
async fn unknown_project_does_not_create_a_lock() {
    let server = handler_with_user_project(edit_test_project()).await;
    let err = server
        .read_sequence(Parameters(SequenceRequest {
            project_id: "missing".to_string(),
            start: Some(1),
            end: Some(10),
            ..Default::default()
        }))
        .await
        .err()
        .expect("unknown project must fail");
    assert!(err.message.contains("Project not found"), "{err}");
    assert!(server.agent_tabs.read().await.is_empty());
}

#[tokio::test]
async fn tool_call_relocks_unlocked_project() {
    let app = mock_builder()
        .build(mock_context(noop_assets()))
        .expect("mock app builds");
    let pm = Arc::new(RwLock::new(ProjectManager::new()));
    let project = edit_test_project();
    let id = project.name.clone();
    pm.write().await.load(&id, project).unwrap();
    let agent_tabs: crate::AgentTabs = Arc::new(RwLock::new(HashMap::new()));
    // The user has unlocked the tab.
    agent_tabs
        .write()
        .await
        .insert(id.clone(), crate::AgentTabMeta { locked: false });
    let server = LibreGeneMcp::new(
        app.handle().clone(),
        pm,
        agent_tabs.clone(),
        Arc::new(RwLock::new(Vec::new())),
    );
    // Any tool call that resolves the project re-locks the tab.
    server
        .read_sequence(Parameters(SequenceRequest {
            project_id: id.clone(),
            start: Some(1),
            end: Some(10),
            ..Default::default()
        }))
        .await
        .unwrap();
    assert!(agent_tabs.read().await[&id].locked);
}

#[tokio::test]
async fn open_project_loads_and_locks_fresh_file() {
    let (dir, path) = write_temp_gbk("open", "fresh.gbk");
    let server = test_handler();
    let out = server
        .open_project(Parameters(OpenProjectRequest {
            path: path.to_string_lossy().into_owned(),
            include_text: Some(true),
            ..Default::default()
        }))
        .await
        .unwrap();
    let v = out.0;
    let id = v["projectId"].as_str().unwrap().to_string();
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(v["projectId"], id, "{v}");
    assert!(v["text"].is_string(), "{v}");
    assert_eq!(v["unit"], "bp", "{v}");
    assert_eq!(v["locked"], true, "{v}");
    {
        let pm = server.pm.read().await;
        assert!(pm.get_project_by_id(&id).is_some(), "project loaded");
    }
    assert!(
        server.agent_tabs.read().await[&id].locked,
        "fresh open locks the project for agent access"
    );
    // The bound project accepts mutations.
    let out = server
        .edit_sequence(Parameters(EditSequenceRequest {
            project_id: id.clone(),
            start: 1,
            end: 2,
            replacement: Some("AA".to_string()),
            ..Default::default()
        }))
        .await
        .unwrap();
    assert_eq!(out.0["ok"], true, "{}", out.0);
    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test]
async fn open_project_reuses_and_locks_existing_project() {
    // handler_with_project pre-loads AND pre-binds the project; the id
    // doubles as the "path" key here.
    let server = handler_with_project(edit_test_project()).await;
    let out = server
        .open_project(Parameters(OpenProjectRequest {
            path: "edit_test".to_string(),
            ..Default::default()
        }))
        .await
        .unwrap();
    let v = out.0;
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(v["reused"], true, "{v}");
    assert_eq!(v["locked"], true, "{v}");
}

#[tokio::test]
async fn open_project_reuses_and_locks_user_opened_project() {
    let server = handler_with_user_project(edit_test_project()).await;
    let out = server
        .open_project(Parameters(OpenProjectRequest {
            path: "edit_test".to_string(),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(out["ok"], true, "{out}");
    assert_eq!(out["reused"], true, "{out}");
    assert_eq!(out["locked"], true, "{out}");
    assert!(server.agent_tabs.read().await["edit_test"].locked);
}

#[tokio::test]
async fn msa_projects_are_rejected_before_loading_or_locking() {
    let dir = std::env::temp_dir().join(format!("libregene-mcp-msa-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("alignment.msa.fa");
    std::fs::write(&path, ">one\nACGT\n>two\nA-GT\n").unwrap();
    let server = test_handler();

    let out = server
        .open_project(Parameters(OpenProjectRequest {
            path: path.to_string_lossy().into_owned(),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(out["ok"], false, "{out}");
    assert!(out["message"].as_str().unwrap().contains("MSA"), "{out}");
    let id = crate::normalize_project_path(path.to_str().unwrap()).unwrap();
    assert!(server.pm.read().await.get_project_by_id(&id).is_none());
    assert!(server.agent_tabs.read().await.is_empty());
    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test]
async fn project_tools_reject_user_opened_msa_projects() {
    let server = handler_with_user_project(ProjectData {
        name: "msa".to_string(),
        project_kind: "msa".to_string(),
        ..Default::default()
    })
    .await;

    let err = server
        .update_features(Parameters(UpdateFeaturesRequest {
            project_id: "msa".to_string(),
            operations: vec![FeatureOperation {
                action: FeatureAction::Create,
                feature_id: None,
                name: Some("x".to_string()),
                ftype: Some("misc_feature".to_string()),
                start: Some(1),
                end: Some(1),
                segments: None,
                strand: None,
                color: None,
                notes: None,
            }],
            include_text: None,
        }))
        .await
        .err()
        .expect("MSA feature edits must be rejected");
    assert!(err.message.contains("MSA"), "{err}");
    assert!(server.agent_tabs.read().await.is_empty());

    let err = server
        .open_project(Parameters(OpenProjectRequest {
            path: "msa".to_string(),
            ..Default::default()
        }))
        .await
        .err()
        .expect("MSA projects must not be reused");
    assert!(err.message.contains("MSA"), "{err}");
}

#[tokio::test]
async fn open_project_binds_path_with_parens_and_spaces() {
    // Project locks are keyed by the raw project id (= path), so paths with
    // parens/spaces work without sanitization.
    let (dir, path) = write_temp_gbk("open-parens", "my project (v2).gbk");
    let server = test_handler();
    let out = server
        .open_project(Parameters(OpenProjectRequest {
            path: path.to_string_lossy().into_owned(),
            ..Default::default()
        }))
        .await
        .unwrap();
    let v = out.0;
    let id = v["projectId"].as_str().unwrap().to_string();
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(v["projectId"], id, "{v}");
    assert!(server.agent_tabs.read().await.contains_key(&id));
    std::fs::remove_dir_all(&dir).ok();
}
