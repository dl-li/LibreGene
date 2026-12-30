use super::common::*;
use crate::mcp::*;
use libregene_core::models::{Primer, ProjectData};

fn primer(id: &str, name: &str, seq: &str, r#type: &str) -> Primer {
    Primer {
        id: id.to_string(),
        name: name.to_string(),
        r#type: r#type.to_string(),
        primer_seq: seq.to_string(),
        hidden: false,
        binding_sites: Vec::new(),
    }
}

fn project_with_primers(name: &str) -> ProjectData {
    let seq = synthetic_dna(240, 11);
    let mut p = ProjectData {
        name: name.to_string(),
        sequence: seq.clone(),
        length: 240,
        topology: "linear".to_string(),
        molecule_type: "dna".to_string(),
        features: vec![feature("f_gene", "gene", 100, 109, "+")],
        primers: vec![
            primer("p1", "p1", &seq[40..60], "fwd"),
            primer("p2", "p2", &seq[160..180], "fwd"),
        ],
        ..Default::default()
    };
    libregene_core::primer::recompute(&mut p);
    p
}

#[tokio::test]
async fn update_primers_batch_crud_validates_atomically() {
    let server = handler_with_project(project_with_primers("primer_crud")).await;
    let seq = server
        .pm
        .read()
        .await
        .get_project_by_id("primer_crud")
        .unwrap()
        .sequence
        .clone();
    let new_seq = seq[80..100].to_string();
    let new_primer_seq = seq[120..140].to_string();
    let out = server
        .update_primers(Parameters(update_primers_req(
            "primer_crud",
            vec![
                update_primer_op("p1", Some("p1_renamed"), Some("rev"), Some(&new_seq), None),
                delete_primer_op("p2"),
                create_primer_op("p3", "fwd", Some(&new_primer_seq), None),
            ],
        )))
        .await
        .unwrap()
        .0;
    assert_eq!(out["ok"], true, "{out}");
    assert_eq!(out["operationCount"], 3, "{out}");
    assert_eq!(out["createdCount"], 1, "{out}");
    assert_eq!(out["updatedCount"], 1, "{out}");
    assert_eq!(out["deletedCount"], 1, "{out}");
    assert_eq!(out["results"][0]["action"], "update", "{out}");
    assert_eq!(out["results"][0]["primerId"], "p1", "{out}");
    assert_eq!(out["results"][0]["primer"]["name"], "p1_renamed", "{out}");
    assert_eq!(out["results"][0]["primer"]["type"], "rev", "{out}");
    assert_eq!(out["results"][0]["primer"]["sequence"], new_seq, "{out}");
    assert_eq!(out["results"][1]["action"], "delete", "{out}");
    assert_eq!(out["results"][1]["primerId"], "p2", "{out}");
    assert_eq!(out["results"][2]["action"], "create", "{out}");
    assert_eq!(out["results"][2]["primer"]["name"], "p3", "{out}");
    let p3_id = out["results"][2]["primerId"].as_str().unwrap().to_string();
    {
        let pm = server.pm.read().await;
        let p = pm.get_project_by_id("primer_crud").unwrap();
        let updated = p.primers.iter().find(|pr| pr.id == "p1").unwrap();
        assert_eq!(updated.name, "p1_renamed");
        assert_eq!(updated.r#type, "rev");
        assert_eq!(updated.primer_seq, new_seq);
        assert_eq!(p.primers.len(), 2, "p2 deleted, p3 created");
        assert!(p
            .primers
            .iter()
            .any(|pr| pr.id == p3_id && pr.name == "p3"));
        assert!(p.primers.iter().all(|pr| pr.id != "p2"));
    }

    // A failed operation rolls the whole batch back.
    let conflict = server
        .update_primers(Parameters(update_primers_req(
            "primer_crud",
            vec![
                create_primer_op("p4", "fwd", Some(&seq[140..160]), None),
                update_primer_op("p1", Some("gene"), None, None, None),
            ],
        )))
        .await
        .unwrap()
        .0;
    assert_eq!(conflict["ok"], false, "{conflict}");
    assert_eq!(conflict["failedOperation"]["index"], 1, "{conflict}");
    assert_eq!(
        conflict["failedOperation"]["action"], "update",
        "{conflict}"
    );
    {
        let pm = server.pm.read().await;
        let p = pm.get_project_by_id("primer_crud").unwrap();
        assert_eq!(p.primers.len(), 2, "failed batch must not create p4");
        assert!(p.primers.iter().all(|pr| pr.name != "p4"));
        assert!(p.primers.iter().any(|pr| pr.name == "p1_renamed"));
    }

    // A name that clashes with a feature or another primer is rejected.
    let feature_conflict = server
        .update_primers(Parameters(update_primers_req(
            "primer_crud",
            vec![update_primer_op("p1", Some("gene"), None, None, None)],
        )))
        .await
        .unwrap()
        .0;
    assert_eq!(feature_conflict["ok"], false, "{feature_conflict}");
    let duplicate = server
        .update_primers(Parameters(update_primers_req(
            "primer_crud",
            vec![create_primer_op("p3", "fwd", Some(&seq[160..180]), None)],
        )))
        .await
        .unwrap()
        .0;
    assert_eq!(duplicate["ok"], false, "{duplicate}");

    let missing = server
        .update_primers(Parameters(update_primers_req(
            "primer_crud",
            vec![delete_primer_op("does_not_exist")],
        )))
        .await
        .unwrap()
        .0;
    assert_eq!(missing["ok"], false, "{missing}");
    let empty = server
        .update_primers(Parameters(UpdatePrimersRequest {
            project_id: "primer_crud".to_string(),
            operations: Vec::new(),
            include_text: None,
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(empty["ok"], false, "{empty}");
    let ids: Vec<_> = {
        let pm = server.pm.read().await;
        pm.get_project_by_id("primer_crud")
            .unwrap()
            .primers
            .iter()
            .map(|pr| pr.id.clone())
            .collect()
    };
    assert!(ids.contains(&p3_id), "{ids:?}");
}

fn write_replacement_with_primer() -> (std::path::PathBuf, std::path::PathBuf, String) {
    let seq = synthetic_dna(20, 77);
    let mut src = ProjectData {
        name: "replace_src".to_string(),
        sequence: seq.clone(),
        length: 20,
        topology: "linear".to_string(),
        molecule_type: "dna".to_string(),
        features: vec![feature("new_feat", "new_feat", 0, 4, "+")],
        primers: vec![primer("new_p", "p1", &seq, "fwd")],
        ..Default::default()
    };
    libregene_core::primer::recompute(&mut src);
    let dir = std::env::temp_dir().join(format!(
        "libregene-mcp-primer-replace-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("replacement.gbk");
    libregene_core::file_io::gbk::write_gbk(&src, &path).unwrap();
    (dir, path, seq)
}

#[tokio::test]
async fn edit_sequence_supersedes_fully_covered_primer_when_replacement_carries_primers() {
    let (_dir, path, _repl_seq) = write_replacement_with_primer();
    let mut project = project_with_primers("primer_replace");
    project.features = vec![feature("f_covered", "covered", 40, 59, "+")];
    libregene_core::primer::recompute(&mut project);
    let server = handler_with_project(project).await;

    // Replace 1-based 41..60 = the first primer's whole binding site.
    let out = server
        .edit_sequence(Parameters(EditSequenceRequest {
            project_id: "primer_replace".to_string(),
            start: 41,
            end: 60,
            replacement_path: Some(path.to_string_lossy().into_owned()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(out["ok"], true, "{out}");
    assert_eq!(
        out["transferredPrimers"],
        serde_json::json!(["p1"]),
        "{out}"
    );
    let impacts = out["primerImpacts"].as_array().expect("primerImpacts");
    assert!(
        impacts
            .iter()
            .any(|i| i["primerId"] == "p1" && i["status"] == "superseded"),
        "{out}"
    );
    assert!(
        impacts
            .iter()
            .any(|i| i["primerId"] == "new_p" && i["status"] == "added"),
        "{out}"
    );
    {
        let pm = server.pm.read().await;
        let p = pm.get_project_by_id("primer_replace").unwrap();
        assert_eq!(
            p.primers.len(),
            2,
            "one old primer replaced, one kept: {:?}",
            p.primers
                .iter()
                .map(|x| (&x.id, &x.name))
                .collect::<Vec<_>>()
        );
        assert!(
            p.primers.iter().all(|x| x.name != "p1 (2)"),
            "covered old primer must be removed before unique-name resolution: {:?}",
            p.primers
                .iter()
                .map(|x| (&x.id, &x.name))
                .collect::<Vec<_>>()
        );
        let added = p
            .primers
            .iter()
            .find(|x| x.id == "new_p")
            .expect("replacement primer");
        assert_eq!(added.name, "p1");
        assert!(!added.binding_sites.is_empty());
        assert!(
            p.features.iter().any(|f| f.name == "new_feat"),
            "replacement feature transferred; features={:?}",
            p.features
                .iter()
                .map(|f| (&f.id, &f.name, f.start, f.end))
                .collect::<Vec<_>>()
        );
        assert!(
            p.features.iter().all(|f| f.id != "f_covered"),
            "covered feature superseded"
        );
    }
    std::fs::remove_dir_all(_dir).ok();
}

fn damage_primer_project(name: &str) -> ProjectData {
    let seq = synthetic_dna(240, 13);
    let mut p = ProjectData {
        name: name.to_string(),
        sequence: seq.clone(),
        length: 240,
        topology: "linear".to_string(),
        molecule_type: "dna".to_string(),
        primers: vec![
            primer("p1", "p1", &seq[40..60], "fwd"),
            primer("p_other", "p_other", &seq[150..170], "fwd"),
        ],
        ..Default::default()
    };
    libregene_core::primer::recompute(&mut p);
    p
}

#[tokio::test]
async fn edit_sequence_reports_lost_binding_and_remove_unbound_policy_cleans_it() {
    let seq = synthetic_dna(240, 13);

    // Default policy: primer survives, structured feedback reports the lost site.
    let keep_server = handler_with_project(damage_primer_project("primer_keep")).await;
    let original = &seq[40..60];
    let replacement: String = original
        .chars()
        .map(|c| match c {
            'A' => 'C',
            'C' => 'G',
            'G' => 'T',
            _ => 'A',
        })
        .collect();
    let out = keep_server
        .edit_sequence(Parameters(EditSequenceRequest {
            project_id: "primer_keep".to_string(),
            start: 41,
            end: 60,
            replacement: Some(replacement.clone()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(out["ok"], true, "{out}");
    assert_eq!(out["primerPolicy"], "keep", "{out}");
    assert!(
        out["primerImpacts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["primerId"] == "p1"
                && i["status"] == "lostBinding"
                && i["afterBindingSiteCount"] == 0),
        "{out}"
    );
    assert_eq!(
        keep_server
            .pm
            .read()
            .await
            .get_project_by_id("primer_keep")
            .unwrap()
            .primers
            .len(),
        2,
        "keep policy must retain the unbound primer"
    );

    // removeUnbound cleans the primer and reports it.
    let clean_server = handler_with_project(damage_primer_project("primer_clean")).await;
    let out = clean_server
        .edit_sequence(Parameters(EditSequenceRequest {
            project_id: "primer_clean".to_string(),
            start: 41,
            end: 60,
            replacement: Some(replacement),
            primer_policy: Some(PrimerPolicy::RemoveUnbound),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(out["ok"], true, "{out}");
    assert_eq!(out["primerPolicy"], "removeUnbound", "{out}");
    assert!(
        out["primerImpacts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["primerId"] == "p1" && i["status"] == "removedUnbound"),
        "{out}"
    );
    {
        let pm = clean_server.pm.read().await;
        let p = pm.get_project_by_id("primer_clean").unwrap();
        assert!(
            p.primers.iter().all(|x| x.id != "p1"),
            "{:?}",
            p.primers.iter().map(|x| &x.id).collect::<Vec<_>>()
        );
        assert!(p.primers.iter().any(|x| x.id == "p_other"));
    }
}
