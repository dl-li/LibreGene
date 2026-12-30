use super::common::*;
use crate::mcp::*;
use libregene_core::models::ProjectData;

/// Assert the unified envelope keys of a success response.
fn assert_envelope(v: &serde_json::Value, project_id: Option<&str>) {
    assert_eq!(v["ok"], true, "ok missing/false: {v}");
    assert!(
        v["message"].as_str().is_some_and(|m| !m.is_empty()),
        "message: {v}"
    );
    if let Some(id) = project_id {
        assert_eq!(v["projectId"], id, "{v}");
    }
}

/// Sorted top-level keys of a JSON object, for shape comparisons.
fn keys(v: &serde_json::Value) -> Vec<String> {
    let mut k: Vec<String> = v
        .as_object()
        .map(|o| o.keys().cloned().collect())
        .unwrap_or_default();
    k.sort();
    k
}

#[test]
fn wire_params_are_camel_case() {
    // The camelCase spellings deserialize...
    let req: EditSequenceRequest = serde_json::from_value(serde_json::json!({
        "projectId": "p",
        "start": 1,
        "end": 2,
        "replacementPath": "/tmp/x.gbk",
        "expectedOld": "AC",
        "strand": "+",
    }))
    .expect("camelCase edit_sequence request");
    assert_eq!(req.project_id, "p");
    assert_eq!(req.replacement_path.as_deref(), Some("/tmp/x.gbk"));
    assert_eq!(req.expected_old.as_deref(), Some("AC"));

    // ...and the old snake_case spelling no longer addresses them.
    let stale = serde_json::from_value::<EditSequenceRequest>(serde_json::json!({
        "project_id": "p",
        "start": 1,
        "end": 2,
        "replacement": "AC",
    }));
    assert!(stale.is_err(), "snake_case params must not deserialize");

    let seq: SequenceRequest = serde_json::from_value(serde_json::json!({
        "projectId": "p",
        "featureId": "f1",
        "featureOffset": 3,
        "flank": 5,
    }))
    .expect("camelCase read_sequence request");
    assert_eq!(seq.feature_offset, Some(3));

    let convert: ConvertItem = serde_json::from_value(serde_json::json!({
        "inputPath": "/tmp/in.gbk",
        "outputPath": "/tmp/out.gbk",
        "revComp": true,
        "avoidEnzymeSites": ["GAATTC"],
    }))
    .expect("camelCase convert item");
    assert_eq!(convert.rev_comp, Some(true));
    assert_eq!(convert.output_path.as_deref(), Some("/tmp/out.gbk"));

    // add_alignment takes the read sequence as `seq` (legacy alias: `bases`).
    let aln: AddAlignmentRequest = serde_json::from_value(serde_json::json!({
        "projectId": "p",
        "name": "r1",
        "seq": "ACGT",
    }))
    .expect("add_alignment seq");
    assert_eq!(aln.seq.as_deref(), Some("ACGT"));
    let aln: AddAlignmentRequest = serde_json::from_value(serde_json::json!({
        "projectId": "p",
        "name": "r1",
        "bases": "ACGT",
    }))
    .expect("add_alignment legacy bases alias");
    assert_eq!(aln.seq.as_deref(), Some("ACGT"));
}

#[tokio::test]
async fn read_tools_share_the_success_envelope() {
    let server = handler_with_project(enzyme_test_project()).await;

    let overview = server
        .get_project_overview(Parameters(OverviewRequest {
            project_id: "enz".to_string(),
            include_enzymes: Some(true),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&overview, Some("enz"));
    assert_eq!(overview["unit"], "bp", "{overview}");
    assert!(overview.get("text").is_none(), "{overview}");
    assert_eq!(overview["project"]["length"], 200, "{overview}");
    assert!(overview["features"].is_array(), "{overview}");
    assert!(overview["primers"].is_array(), "{overview}");
    assert!(overview["alignments"].is_array(), "{overview}");
    assert!(
        overview["enzymes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["name"] == "EcoRI"),
        "{overview}"
    );
    assert!(overview.get("regionView").is_none(), "{overview}");

    let region = server
        .get_region_view(Parameters(RegionRequest {
            project_id: "enz".to_string(),
            start: 1,
            end: 60,
            include_enzymes: Some(true),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&region, Some("enz"));
    assert_eq!(
        region["region"],
        serde_json::json!({"start": 1, "end": 60}),
        "{region}"
    );
    assert!(region.get("text").is_none(), "{region}");
    assert!(region["features"].is_array(), "{region}");
    assert!(region["restrictionSites"].is_array(), "{region}");
    assert!(region["alignments"].is_array(), "{region}");
    assert!(
        region["restrictionSites"]
            .as_array()
            .unwrap()
            .iter()
            .any(|site| {
                site["enzymes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|name| name == "EcoRI")
            }),
        "{region}"
    );

    let read = server
        .read_sequence(Parameters(SequenceRequest {
            project_id: "enz".to_string(),
            start: Some(5),
            end: Some(25),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&read, Some("enz"));
    assert_eq!(read["mode"], "window", "{read}");
    assert_eq!(read["start"], 5, "{read}");
    assert_eq!(read["end"], 25, "{read}");
    assert_eq!(read["length"], 21, "{read}");
    assert_eq!(read["sequence"].as_str().unwrap().len(), 21, "{read}");

    let sites = server
        .find_restriction_sites(Parameters(FindRestrictionSitesRequest {
            project_id: "enz".to_string(),
            enzymes: Some(vec!["EcoRI".to_string()]),
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&sites, Some("enz"));
    let site = &sites["enzymes"][0]["sites"][0];
    let site_keys = keys(site);
    for expected in [
        "recStart",
        "recEnd",
        "recSeq",
        "strand",
        "cuts",
        "unique",
        "methylationBlocked",
        "hasCutsOutsideRecognitionSite",
    ] {
        assert!(site_keys.contains(&expected.to_string()), "{site}");
    }
    assert_eq!(sites["enzymes"][0]["siteCount"], 1, "{sites}");

    let primers = server
        .test_primers(Parameters(TestPrimersRequest {
            project_id: "enz".to_string(),
            primers: vec![PrimerInput {
                name: "p1".to_string(),
                r#type: "fwd".to_string(),
                seq: Some("ACGTACGTACGTACGTACGT".to_string()),
                hash: None,
            }],
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&primers, Some("enz"));
    assert_eq!(primers["unit"], "bp", "{primers}");
}

#[tokio::test]
async fn list_workspace_uses_the_envelope_without_a_project_id() {
    let server = handler_with_project(dna_test_project()).await;
    let v = server.list_workspace().await.unwrap().0;
    assert_envelope(&v, None);
    assert!(v.get("projectId").is_none(), "{v}");
    assert_eq!(v["projects"][0]["unit"], "bp", "{v}");
    assert!(v["projects"][0]["sequenceHash"].is_string(), "{v}");
}

#[tokio::test]
async fn mutation_and_edit_tools_share_the_envelope() {
    let server = handler_with_project(edit_test_project()).await;

    let feature = server
        .update_features(Parameters(UpdateFeaturesRequest {
            project_id: "edit_test".to_string(),
            operations: vec![FeatureOperation {
                action: FeatureAction::Create,
                feature_id: None,
                name: Some("tag".to_string()),
                ftype: Some("CDS".to_string()),
                start: Some(10),
                end: Some(30),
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
    assert_envelope(&feature, Some("edit_test"));
    assert_eq!(feature["unit"], "bp", "{feature}");
    assert!(feature["results"][0]["featureId"].is_string(), "{feature}");
    assert!(
        feature["results"][0]["feature"]["start"].is_i64(),
        "{feature}"
    );
    assert!(feature.get("text").is_none(), "{feature}");

    let edited = server
        .edit_sequence(Parameters(EditSequenceRequest {
            project_id: "edit_test".to_string(),
            start: 10,
            end: 12,
            replacement: Some("AAA".to_string()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&edited, Some("edit_test"));
    assert_eq!(edited["unit"], "bp", "{edited}");
    assert!(edited.get("regionView").is_none(), "{edited}");
    assert!(edited.get("regionViewBefore").is_none(), "{edited}");
    assert!(
        edited["contextBefore"]["start"].as_i64().is_some(),
        "{edited}"
    );
    assert!(
        edited["contextBefore"]["sequence"].as_str().is_some(),
        "{edited}"
    );
}

#[tokio::test]
async fn failure_envelopes_keep_the_project_id() {
    let server = handler_with_project(edit_test_project()).await;
    let bad_range = server
        .edit_sequence(Parameters(EditSequenceRequest {
            project_id: "edit_test".to_string(),
            start: 500,
            end: 510,
            replacement: Some("A".to_string()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(bad_range["ok"], false, "{bad_range}");
    assert_eq!(bad_range["projectId"], "edit_test", "{bad_range}");
    assert!(
        bad_range["message"]
            .as_str()
            .unwrap()
            .contains("out of bounds"),
        "{bad_range}"
    );
}

#[tokio::test]
async fn primer_site_shape_is_shared_by_both_primer_tools() {
    let project = dna_test_project();
    let template = project.sequence.clone();
    let server = handler_with_project(project).await;

    // A 20 nt oligo taken from the template binds it once.
    let seq = template[40..60].to_string();

    let added = server
        .update_primers(Parameters(UpdatePrimersRequest {
            project_id: "feat".to_string(),
            operations: vec![PrimerOperation {
                action: PrimerAction::Create,
                name: Some("p1".to_string()),
                r#type: Some("fwd".to_string()),
                seq: Some(seq.clone()),
                ..Default::default()
            }],
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&added, Some("feat"));
    let added_primer = &added["results"][0]["primer"];
    assert!(added_primer["id"].is_string(), "{added}");
    assert_eq!(added_primer["length"], 20, "{added}");
    assert_eq!(added_primer["bindingSiteCount"], 1, "{added}");
    let added_keys = keys(&added_primer["sites"][0]);

    let checked = server
        .test_primers(Parameters(TestPrimersRequest {
            project_id: "feat".to_string(),
            primers: vec![PrimerInput {
                name: "p1".to_string(),
                r#type: "fwd".to_string(),
                seq: Some(seq.clone()),
                hash: None,
            }],
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&checked, Some("feat"));
    assert_eq!(
        keys(&checked["primers"][0]["sites"][0]),
        added_keys,
        "{checked}"
    );
    assert_eq!(checked["primers"][0]["name"], "p1", "{checked}");
    assert_eq!(checked["primers"][0]["type"], "fwd", "{checked}");
    assert_eq!(checked["primers"][0]["length"], 20, "{checked}");
    // update_primers and the test_primers binding check must agree on the site.
    assert_eq!(
        added_primer["sites"][0]["templateStart"],
        checked["primers"][0]["sites"][0]["templateStart"],
        "{checked}"
    );
    assert_eq!(
        added_primer["sites"][0]["annealLength"], checked["primers"][0]["sites"][0]["annealLength"],
        "{checked}"
    );
}

#[tokio::test]
async fn test_primers_reports_the_amplicon_size() {
    let project = dna_test_project();
    let template = project.sequence.clone();
    let server = handler_with_project(project).await;

    // Fwd binds 11..30 on the plus strand; rev binds 81..100 on the minus
    // strand → the product spans 11..100 = 90 bp.
    let fwd = template[10..30].to_string();
    let rev = libregene_core::utils::reverse_complement(&template[80..100]);

    let checked = server
        .test_primers(Parameters(TestPrimersRequest {
            project_id: "feat".to_string(),
            primers: vec![
                PrimerInput {
                    name: "F".to_string(),
                    r#type: "fwd".to_string(),
                    seq: Some(fwd),
                    hash: None,
                },
                PrimerInput {
                    name: "R".to_string(),
                    r#type: "rev".to_string(),
                    seq: Some(rev),
                    hash: None,
                },
            ],
        }))
        .await
        .unwrap()
        .0;
    let amp = &checked["amplicon"];
    assert_eq!(amp["forwardStart"], 11, "{checked}");
    assert_eq!(amp["reverseEnd"], 100, "{checked}");
    assert_eq!(amp["length"], 90, "{checked}");
    assert!(amp["note"].as_str().is_some(), "{checked}");

    // A single primer cannot define an amplicon.
    let single = server
        .test_primers(Parameters(TestPrimersRequest {
            project_id: "feat".to_string(),
            primers: vec![PrimerInput {
                name: "F".to_string(),
                r#type: "fwd".to_string(),
                seq: Some(template[10..30].to_string()),
                hash: None,
            }],
        }))
        .await
        .unwrap()
        .0;
    assert!(single.get("amplicon").is_none(), "{single}");
}

#[tokio::test]
async fn test_primers_amplicon_includes_unannealed_five_prime_tails() {
    let project = dna_test_project();
    let template = project.sequence.clone();
    let server = handler_with_project(project).await;
    let fwd = format!("GGCGGATCC{}", &template[10..30]);
    let rev = format!(
        "GCGAAGCTT{}",
        libregene_core::utils::reverse_complement(&template[80..100])
    );
    let checked = server
        .test_primers(Parameters(TestPrimersRequest {
            project_id: "feat".to_string(),
            primers: vec![
                PrimerInput {
                    name: "F".to_string(),
                    r#type: "fwd".to_string(),
                    seq: Some(fwd),
                    hash: None,
                },
                PrimerInput {
                    name: "R".to_string(),
                    r#type: "rev".to_string(),
                    seq: Some(rev),
                    hash: None,
                },
            ],
        }))
        .await
        .unwrap()
        .0;
    let amp = &checked["amplicon"];
    assert_eq!(amp["templateSpanLength"], 92, "{checked}");
    assert_eq!(amp["forwardTailLength"], 7, "{checked}");
    assert_eq!(amp["reverseTailLength"], 9, "{checked}");
    assert_eq!(amp["length"], 108, "{checked}");
}

#[tokio::test]
async fn design_primers_candidates_are_labelled_and_recommended() {
    let server = handler_with_project(alignment_test_project("linear")).await;
    let v = server
        .design_primers(Parameters(DesignPrimersRequest {
            project_id: "aln_test".to_string(),
            mode: "amplify".to_string(),
            seg: Some(SegParam {
                start: 21,
                end: 120,
            }),
            target_tm: 60.0,
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&v, Some("aln_test"));
    assert_eq!(v["mode"], "amplify", "{v}");
    let groups = v["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 2, "{v}");
    for group in groups {
        let ty = group["type"].as_str().unwrap();
        let idx = group["recommendedIndex"].as_u64().unwrap() as usize;
        let cands = group["candidates"].as_array().unwrap();
        assert!(idx < cands.len(), "{group}");
        for (i, c) in cands.iter().enumerate() {
            assert_eq!(c["id"], format!("{}-{}", ty, i + 1), "{c}");
            assert_eq!(c["recommended"], i == idx, "{c}");
            for key in [
                "seq",
                "tail",
                "tailLength",
                "annealLength",
                "tm",
                "gcPercent",
            ] {
                assert!(c.get(key).is_some(), "candidate missing {key}: {c}");
            }
            assert!(c.get("annealLen").is_none(), "{c}");
            assert!(c.get("gc").is_none(), "{c}");
        }
        assert_eq!(
            cands.iter().filter(|c| c["recommended"] == true).count(),
            1,
            "{group}"
        );
    }
}

#[tokio::test]
async fn design_primers_reports_mode_mismatched_parameters() {
    let server = handler_with_project(alignment_test_project("linear")).await;
    let v = server
        .design_primers(Parameters(DesignPrimersRequest {
            project_id: "aln_test".to_string(),
            mode: "amplify".to_string(),
            seg: Some(SegParam {
                start: 21,
                end: 120,
            }),
            target_tm: 60.0,
            // oepcr-only parameters on an amplify call
            name1: Some("left".to_string()),
            seg2: Some(SegParam {
                start: 130,
                end: 180,
            }),
            // mutagenesis-only parameter
            mut_seq: Some("AAA".to_string()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&v, Some("aln_test"));
    let notes = v["notes"].as_array().expect("notes array");
    let joined = notes
        .iter()
        .filter_map(|n| n.as_str())
        .collect::<Vec<_>>()
        .join("; ");
    assert!(joined.contains("oepcr"), "{v}");
    assert!(joined.contains("mutagenesis"), "{v}");
    assert_eq!(notes.len(), 2, "{v}");
}

#[tokio::test]
async fn reverse_translation_without_a_stop_codon_is_noted() {
    let server = test_handler();
    let out = server
        .convert_sequence(Parameters(convert_req(vec![ConvertItem {
            sequence: Some("MVS".to_string()),
            from: Some("protein".to_string()),
            to: Some("dna".to_string()),
            species: Some("e_coli".to_string()),
            ..Default::default()
        }])))
        .await
        .unwrap()
        .0;
    assert_eq!(out["ok"], true, "{out}");
    assert_eq!(out["okCount"], 1, "{out}");
    let item = &out["results"][0];
    assert!(
        item["notes"][0].as_str().unwrap().contains("stop codon"),
        "{item}"
    );
    // gcPercent* are percentages (0-100), not fractions.
    let with_stop = server
        .convert_sequence(Parameters(convert_req(vec![ConvertItem {
            sequence: Some("MVS*".to_string()),
            from: Some("protein".to_string()),
            to: Some("dna".to_string()),
            species: Some("e_coli".to_string()),
            ..Default::default()
        }])))
        .await
        .unwrap()
        .0;
    let item = &with_stop["results"][0];
    assert!(item.get("notes").is_none(), "{item}");
    let gc = item["gcPercentAfter"].as_f64().unwrap();
    assert!((0.0..=100.0).contains(&gc), "{item}");
    assert_eq!(item["gcPercentAfter"], item["gcPercentBefore"], "{item}");
}

#[test]
fn tool_descriptions_are_concise_and_state_their_response() {
    let mut tools = LibreGeneMcp::<tauri::test::MockRuntime>::tool_router().list_all();
    crate::mcp::splice_species_keys(&mut tools);
    let names: Vec<String> = tools.iter().map(|t| t.name.to_string()).collect();
    for expected in [
        "list_workspace",
        "close_project",
        "reload_project",
        "copy_project",
        "update_primers",
    ] {
        assert!(
            names.iter().any(|n| n == expected),
            "missing tool {expected}"
        );
    }
    assert_eq!(tools.len(), 20, "unexpected tool count");
    for t in tools {
        assert_ne!(
            t.name, "list_species",
            "species keys live in the convert_sequence description"
        );
        assert_ne!(
            t.name, "set_feature",
            "feature edits are unified in update_features"
        );
        assert_ne!(t.name, "list_projects", "renamed to list_workspace");
        assert_ne!(
            t.name, "search_sequence",
            "search_sequence is a bash-replaceable string scan"
        );
        assert_ne!(t.name, "search_enzymes", "search_enzymes was removed; name discovery is find_restriction_sites' unknownEnzymes.similar");
        assert_ne!(t.name, "check_primer_binding", "renamed to test_primers");
        assert_ne!(
            t.name, "list_primers",
            "stored primers live in get_project_overview's structured primers array"
        );
        assert_ne!(
            t.name, "inspect_primers",
            "split: stored primers moved to get_project_overview, the ad-hoc check is test_primers"
        );
        let d = t.description.as_deref().unwrap_or_default();
        assert!(!d.is_empty(), "{} has no description", t.name);
        let lower = d.to_lowercase();
        assert!(
            !lower.contains("agent tab"),
            "{} uses obsolete agent-tab semantics",
            t.name
        );
        assert!(
            !d.contains("readLength") && !d.contains("readBase"),
            "{} uses sequencing-specific response fields",
            t.name
        );
        let schema = t
            .output_schema
            .as_ref()
            .unwrap_or_else(|| panic!("{} has no outputSchema", t.name));
        assert_eq!(
            schema.get("type").and_then(|v| v.as_str()),
            Some("object"),
            "{}",
            t.name
        );
        assert!(
            schema["properties"]["ok"].is_object(),
            "{} outputSchema lacks ok",
            t.name
        );
        assert!(
            schema["properties"]["message"].is_object(),
            "{} outputSchema lacks message",
            t.name
        );
        assert!(
            schema["properties"]
                .as_object()
                .is_some_and(|p| p.len() > 2),
            "{} outputSchema has no tool-specific fields",
            t.name
        );
        // Concise enough to stay readable in an agent's context: the longest
        // tool (convert_sequence) sits well under this bound.
        assert!(
            d.len() <= 3000,
            "{} description is {} chars — condense it",
            t.name,
            d.len()
        );
    }
}

#[tokio::test]
async fn convert_sequence_description_lists_the_builtin_species() {
    // The species keys have no tool of their own: `list_tools` splices the
    // authoritative core table into the convert_sequence description.
    let mut tools = LibreGeneMcp::<tauri::test::MockRuntime>::tool_router().list_all();
    crate::mcp::splice_species_keys(&mut tools);
    let convert = tools
        .iter()
        .find(|t| t.name == "convert_sequence")
        .expect("convert_sequence tool");
    let desc = convert.description.as_deref().unwrap_or_default();
    assert!(
        !desc.contains("{species}"),
        "placeholder left unreplaced: {desc}"
    );
    let keys = libregene_core::codon::list_species();
    assert!(!keys.is_empty(), "no built-in species");
    for key in keys {
        assert!(desc.contains(key), "missing species '{key}' in: {desc}");
    }
    for t in &tools {
        let d = t.description.as_deref().unwrap_or_default();
        assert!(!d.contains("{species}"), "{} left a placeholder", t.name);
    }
}

#[test]
fn tool_metadata_is_bounded_and_constrains_enums_and_batches() {
    let mut tools = LibreGeneMcp::<tauri::test::MockRuntime>::tool_router().list_all();
    crate::mcp::splice_species_keys(&mut tools);
    let descriptions: usize = tools
        .iter()
        .map(|t| t.description.as_ref().map(|d| d.len()).unwrap_or(0))
        .sum();
    let input_chars: usize = tools
        .iter()
        .map(|t| serde_json::to_string(&t.input_schema).unwrap().len())
        .sum();
    let output_chars: usize = tools
        .iter()
        .map(|t| {
            serde_json::to_string(t.output_schema.as_ref().unwrap())
                .unwrap()
                .len()
        })
        .sum();
    println!(
        "MCP metadata: descriptions={descriptions} inputSchema={input_chars} outputSchema={output_chars}"
    );
    assert!(
        descriptions < 18_000,
        "tool descriptions total {} chars",
        descriptions
    );
    assert!(
        output_chars < 45_000,
        "tool output schemas total {} chars",
        output_chars
    );

    let update_primers = tools.iter().find(|t| t.name == "update_primers").unwrap();
    let primer_ops = &update_primers.input_schema["properties"]["operations"];
    assert_eq!(primer_ops["maxItems"], 256, "{primer_ops}");
    let primer_schema = serde_json::to_string(&update_primers.input_schema).unwrap();
    assert!(primer_schema.contains("\"fwd\"") && primer_schema.contains("\"rev\""));
    assert!(primer_schema.contains("\"create\"") && primer_schema.contains("\"delete\""));
    let update_features = tools.iter().find(|t| t.name == "update_features").unwrap();
    let ops = &update_features.input_schema["properties"]["operations"];
    assert_eq!(ops["minItems"], 1, "{ops}");
    assert_eq!(ops["maxItems"], 256, "{ops}");
    let convert = tools.iter().find(|t| t.name == "convert_sequence").unwrap();
    let items = &convert.input_schema["properties"]["items"];
    assert_eq!(items["maxItems"], 64, "{items}");
    let read_sequence = tools.iter().find(|t| t.name == "read_sequence").unwrap();
    assert_eq!(
        read_sequence.input_schema["oneOf"]
            .as_array()
            .unwrap()
            .len(),
        4,
        "{:?}",
        read_sequence.input_schema
    );
    let edit_sequence = tools.iter().find(|t| t.name == "edit_sequence").unwrap();
    assert_eq!(
        edit_sequence.input_schema["oneOf"]
            .as_array()
            .unwrap()
            .len(),
        3,
        "{:?}",
        edit_sequence.input_schema
    );
    let add_alignment = tools.iter().find(|t| t.name == "add_alignment").unwrap();
    assert_eq!(
        add_alignment.input_schema["oneOf"]
            .as_array()
            .unwrap()
            .len(),
        3,
        "{:?}",
        add_alignment.input_schema
    );
    for tool in &tools {
        let annotations = tool
            .annotations
            .as_ref()
            .unwrap_or_else(|| panic!("{} has no annotations", tool.name));
        assert!(
            annotations.read_only_hint.is_some(),
            "{} lacks readOnlyHint",
            tool.name
        );
        assert!(
            annotations.destructive_hint.is_some(),
            "{} lacks destructiveHint",
            tool.name
        );
        assert!(
            annotations.idempotent_hint.is_some(),
            "{} lacks idempotentHint",
            tool.name
        );
        assert_eq!(
            annotations.open_world_hint,
            Some(false),
            "{} must be closed-world",
            tool.name
        );
    }
    for name in [
        "list_workspace",
        "get_project_overview",
        "get_region_view",
        "read_sequence",
        "find_restriction_sites",
        "test_primers",
        "find_orfs",
        "design_primers",
    ] {
        let tool = tools.iter().find(|t| t.name == name).unwrap();
        assert_eq!(
            tool.annotations.as_ref().unwrap().read_only_hint,
            Some(true),
            "{name}"
        );
    }
    for name in [
        "edit_sequence",
        "update_features",
        "update_primers",
        "save_file",
        "close_project",
        "reload_project",
    ] {
        let tool = tools.iter().find(|t| t.name == name).unwrap();
        assert_eq!(
            tool.annotations.as_ref().unwrap().destructive_hint,
            Some(true),
            "{name}"
        );
    }
}

fn json_type_ok(expected: &str, value: &serde_json::Value) -> bool {
    match expected {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "boolean" => value.is_boolean(),
        "null" => value.is_null(),
        "number" => value.is_number(),
        "integer" => value.is_i64() || value.is_u64(),
        _ => true,
    }
}

fn validate_json_schema(
    schema: &serde_json::Value,
    value: &serde_json::Value,
    path: &str,
) -> Result<(), String> {
    if let Some(any_of) = schema.get("anyOf").and_then(|v| v.as_array()) {
        if !any_of
            .iter()
            .any(|branch| validate_json_schema(branch, value, path).is_ok())
        {
            return Err(format!("{path}: matches no anyOf branch"));
        }
        return Ok(());
    }
    if let Some(expected) = schema.get("type") {
        match expected {
            serde_json::Value::String(t) => {
                if !json_type_ok(t, value) {
                    return Err(format!("{path}: expected {t}, got {value}"));
                }
            }
            serde_json::Value::Array(types) => {
                if !types
                    .iter()
                    .any(|t| t.as_str().is_some_and(|t| json_type_ok(t, value)))
                {
                    return Err(format!("{path}: expected one of {types:?}, got {value}"));
                }
            }
            _ => {}
        }
    }
    if let Some(enum_values) = schema.get("enum").and_then(|v| v.as_array()) {
        if !enum_values.contains(value) {
            return Err(format!("{path}: {value} not in enum"));
        }
    }
    if let Some(obj) = value.as_object() {
        if let Some(required) = schema.get("required").and_then(|v| v.as_array()) {
            for key in required {
                if let Some(key) = key.as_str() {
                    if !obj.contains_key(key) {
                        return Err(format!("{path}: missing required field {key}"));
                    }
                }
            }
        }
        if let Some(props) = schema.get("properties").and_then(|v| v.as_object()) {
            for (key, prop_schema) in props {
                if let Some(prop_value) = obj.get(key) {
                    validate_json_schema(prop_schema, prop_value, &format!("{path}.{key}"))?;
                }
            }
        }
    }
    if let Some(items) = schema.get("items") {
        if let Some(array) = value.as_array() {
            for (i, item) in array.iter().enumerate() {
                validate_json_schema(items, item, &format!("{path}[{i}]"))?;
            }
        }
    }
    Ok(())
}

fn validate_tool_output(tools: &[rmcp::model::Tool], name: &str, value: &serde_json::Value) {
    let tool = tools.iter().find(|t| t.name == name).unwrap();
    let schema = tool.output_schema.as_ref().unwrap();
    let schema_value = serde_json::Value::Object(schema.as_ref().clone());
    validate_json_schema(&schema_value, value, name)
        .unwrap_or_else(|e| panic!("{e}\noutput: {value}"));
}

#[tokio::test]
async fn tool_outputs_conform_to_declared_output_schemas() {
    let mut tools = LibreGeneMcp::<tauri::test::MockRuntime>::tool_router().list_all();
    crate::mcp::splice_species_keys(&mut tools);
    for tool in &tools {
        validate_tool_output(
            &tools,
            &tool.name,
            &serde_json::json!({"ok": true, "message": "ok"}),
        );
        validate_tool_output(
            &tools,
            &tool.name,
            &serde_json::json!({"ok": false, "message": "err"}),
        );
    }

    let project = edit_test_project();
    let template = project.sequence.clone();
    let server = handler_with_project(project).await;

    let v = server.list_workspace().await.unwrap().0;
    validate_tool_output(&tools, "list_workspace", &v);

    let overview = server
        .get_project_overview(Parameters(OverviewRequest {
            project_id: "edit_test".to_string(),
            include_enzymes: Some(true),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "get_project_overview", &overview);
    assert!(
        overview["features"][0].get("translationBasis").is_none(),
        "compact feature summaries omit heavy fields: {overview}"
    );
    let detailed = server
        .get_project_overview(Parameters(OverviewRequest {
            project_id: "edit_test".to_string(),
            include_details: Some(true),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "get_project_overview", &detailed);
    assert_eq!(
        detailed["features"][0]["translationBasis"],
        "libregene-dna-derived"
    );

    let region = server
        .get_region_view(Parameters(RegionRequest {
            project_id: "edit_test".to_string(),
            start: 1,
            end: 100,
            include_enzymes: Some(true),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "get_region_view", &region);

    let read = server
        .read_sequence(Parameters(SequenceRequest {
            project_id: "edit_test".to_string(),
            start: Some(1),
            end: Some(20),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "read_sequence", &read);
    let read_err = server
        .read_sequence(Parameters(SequenceRequest {
            project_id: "edit_test".to_string(),
            start: Some(1),
            end: Some(10_000),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "read_sequence", &read_err);

    let sites = server
        .find_restriction_sites(Parameters(FindRestrictionSitesRequest {
            project_id: "edit_test".to_string(),
            enzymes: Some(vec!["EcoRI".to_string()]),
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "find_restriction_sites", &sites);

    let primers = server
        .test_primers(Parameters(TestPrimersRequest {
            project_id: "edit_test".to_string(),
            primers: vec![PrimerInput {
                name: "p1".to_string(),
                r#type: "fwd".to_string(),
                seq: Some(template[0..20].to_string()),
                hash: None,
            }],
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "test_primers", &primers);

    let orfs = server
        .find_orfs(Parameters(FindOrfsRequest {
            project_id: "edit_test".to_string(),
            min_aa: Some(5),
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "find_orfs", &orfs);

    let designed = server
        .design_primers(Parameters(DesignPrimersRequest {
            project_id: "edit_test".to_string(),
            mode: "amplify".to_string(),
            seg: Some(SegParam { start: 1, end: 40 }),
            target_tm: 55.0,
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "design_primers", &designed);

    let converted = server
        .convert_sequence(Parameters(convert_req(vec![ConvertItem {
            sequence: Some("ATGGTGAGCTAA".to_string()),
            to: Some("rna".to_string()),
            ..Default::default()
        }])))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "convert_sequence", &converted);

    let added = server
        .add_to_workspace(Parameters(AddToWorkspaceRequest {
            project_id: "edit_test".to_string(),
            start: Some(1),
            end: Some(20),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "add_to_workspace", &added);

    let created_primer = server
        .update_primers(Parameters(update_primers_req(
            "edit_test",
            vec![create_primer_op("p1", "fwd", Some(&template[0..20]), None)],
        )))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "update_primers", &created_primer);

    let created_feature = server
        .update_features(Parameters(UpdateFeaturesRequest {
            project_id: "edit_test".to_string(),
            operations: vec![FeatureOperation {
                action: FeatureAction::Create,
                feature_id: None,
                name: Some("newf".to_string()),
                ftype: Some("CDS".to_string()),
                start: Some(1),
                end: Some(9),
                segments: None,
                strand: None,
                color: None,
                notes: None,
            }],
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "update_features", &created_feature);

    let edited = server
        .edit_sequence(Parameters(EditSequenceRequest {
            project_id: "edit_test".to_string(),
            start: 1,
            end: 1,
            replacement: Some("A".to_string()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "edit_sequence", &edited);

    let aligned = server
        .add_alignment(Parameters(AddAlignmentRequest {
            project_id: "edit_test".to_string(),
            name: "a1".to_string(),
            seq: Some(template[0..120].to_string()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "add_alignment", &aligned);

    let map = server
        .render_map(Parameters(RenderMapRequest {
            project_id: "edit_test".to_string(),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    validate_tool_output(&tools, "render_map", &map);
    assert!(map.get("jpg").is_none(), "{map}");
}

#[tokio::test]
async fn domain_failures_are_mcp_tool_errors_with_structured_content() {
    use rmcp::handler::server::tool::IntoCallToolResult;
    use rmcp::model::CallToolResponse;

    let server = handler_with_project(dna_test_project()).await;
    let failed = server
        .read_sequence(Parameters(SequenceRequest {
            project_id: "feat".to_string(),
            start: Some(1),
            end: Some(100_000),
            ..Default::default()
        }))
        .await
        .unwrap();
    match failed.into_call_tool_result().unwrap() {
        CallToolResponse::Complete(result) => {
            assert_eq!(result.is_error, Some(true), "{result:?}");
            let structured = result
                .structured_content
                .as_ref()
                .expect("structured error content");
            assert_eq!(structured["ok"], false, "{structured}");
            assert!(structured["message"].is_string(), "{structured}");
            assert!(
                result.content.iter().any(|block| block
                    .as_text()
                    .is_some_and(|text| text.text.contains("\"ok\":false"))),
                "text fallback must carry the envelope: {result:?}"
            );
        }
        other => panic!("unexpected tool response: {other:?}"),
    }

    let ok = server.list_workspace().await.unwrap();
    match ok.into_call_tool_result().unwrap() {
        CallToolResponse::Complete(result) => {
            assert_eq!(result.is_error, Some(false), "{result:?}");
            assert_eq!(result.structured_content.unwrap()["ok"], true);
        }
        other => panic!("unexpected tool response: {other:?}"),
    }
}

#[tokio::test]
async fn find_orfs_is_read_only_and_returns_structured_features() {
    let seq = format!("GGATG{}TAAGG", "GCT".repeat(10));
    let project = ProjectData {
        name: "orf_test".to_string(),
        sequence: seq,
        length: 38,
        topology: "linear".to_string(),
        molecule_type: "dna".to_string(),
        ..Default::default()
    };
    let server = handler_with_project(project).await;
    let v = server
        .find_orfs(Parameters(FindOrfsRequest {
            project_id: "orf_test".to_string(),
            min_aa: Some(5),
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&v, Some("orf_test"));
    assert_eq!(v["unit"], "bp", "{v}");
    assert_eq!(v["minAa"], 5, "{v}");
    assert!(v["orfCount"].as_u64().unwrap() >= 1, "{v}");
    assert_eq!(
        v["orfCount"],
        v["orfs"].as_array().unwrap().len() as u64,
        "{v}"
    );
    assert!(v["orfs"][0]["start"].as_i64().unwrap() >= 1, "1-based: {v}");
    assert!(v.get("text").is_none(), "{v}");
    assert!(
        v.get("featureCount").is_none(),
        "old field name must not reappear: {v}"
    );
    let pm = server.pm.read().await;
    assert!(pm
        .get_project_by_id("orf_test")
        .unwrap()
        .features
        .is_empty());
}

#[tokio::test]
async fn add_alignment_uses_count_suffixed_field_names() {
    let project = alignment_test_project("linear");
    let template = project.sequence.clone();
    let server = handler_with_project(project).await;
    let v = server
        .add_alignment(Parameters(AddAlignmentRequest {
            project_id: "aln_test".to_string(),
            name: "read1".to_string(),
            seq: Some(template[50..150].to_string()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_envelope(&v, Some("aln_test"));
    for new in ["mismatchCount", "insertionCount", "deletionCount"] {
        assert!(v.get(new).is_some(), "missing {new}: {v}");
        assert!(
            v["alignments"][0].get(new).is_some(),
            "alignments[0] missing {new}: {v}"
        );
    }
    // Tombstones: the pre-rename count field names must not come back.
    for old in ["mismatches", "insertions", "deletions"] {
        assert!(v.get(old).is_none(), "old field {old} reappeared: {v}");
        assert!(
            v["alignments"][0].get(old).is_none(),
            "alignments[0] old field {old}: {v}"
        );
    }
}

#[tokio::test]
async fn region_view_alignment_columns_are_opt_in() {
    use libregene_core::models::{AlignSegment, Alignment};

    let mut project = alignment_test_project("linear");
    let read = project.sequence[10..=29].to_string();
    project.alignments = vec![Alignment {
        id: "aln-1".into(),
        name: "read1".into(),
        length: read.len(),
        strand: "+".into(),
        identity: 1.0,
        segments: vec![AlignSegment {
            start: 10,
            end: 29,
            chars: read.clone(),
        }],
        insertions: Vec::new(),
        seq: read,
        quality: None,
        algorithm: "blast".into(),
        trace_path: None,
    }];
    let server = handler_with_project(project).await;

    let off = server
        .get_region_view(Parameters(RegionRequest {
            project_id: "aln_test".to_string(),
            start: 1,
            end: 40,
            include_text: Some(true),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert!(
        off["text"].as_str().unwrap().contains("ALIGNMENT DIFFS"),
        "{off}"
    );
    assert!(
        !off["text"].as_str().unwrap().contains("ALIGNMENT VIEW"),
        "{off}"
    );

    let on = server
        .get_region_view(Parameters(RegionRequest {
            project_id: "aln_test".to_string(),
            start: 1,
            end: 40,
            show_alignment_columns: Some(true),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert!(
        on["text"]
            .as_str()
            .unwrap()
            .contains("ALIGNMENT VIEW IN REGION"),
        "{on}"
    );
}

#[tokio::test]
async fn overview_and_region_enzyme_details_are_opt_in_and_compact() {
    let mut project = enzyme_test_project();
    project.features = vec![
        feature("car", "CAR", 0, 11, "+"),
        feature("other", "ZsGreen1", 20, 31, "+"),
    ];
    let server = handler_with_project(project).await;

    let overview = server
        .get_project_overview(Parameters(OverviewRequest {
            project_id: "enz".to_string(),
            feature_filter: Some("CAR".to_string()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(overview["featureCount"], 1, "{overview}");
    assert_eq!(overview["features"].as_array().unwrap().len(), 1);
    assert_eq!(overview["features"][0]["name"], "CAR");
    assert!(overview["enzymeCount"].as_u64().unwrap() > 0);
    assert!(overview.get("enzymes").is_none(), "{overview}");

    let overview_with_enzymes = server
        .get_project_overview(Parameters(OverviewRequest {
            project_id: "enz".to_string(),
            include_enzymes: Some(true),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert_eq!(
        overview_with_enzymes["enzymeCount"],
        overview["enzymeCount"]
    );
    assert!(!overview_with_enzymes["enzymes"]
        .as_array()
        .unwrap()
        .is_empty());

    let text_without_enzymes = server
        .get_project_overview(Parameters(OverviewRequest {
            project_id: "enz".to_string(),
            include_text: Some(true),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert!(!text_without_enzymes["text"]
        .as_str()
        .unwrap()
        .contains("ENZYMES"));

    let region = server
        .get_region_view(Parameters(RegionRequest {
            project_id: "enz".to_string(),
            start: 35,
            end: 50,
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert!(region["restrictionSiteCount"].as_u64().unwrap() > 0);
    assert!(region.get("restrictionSites").is_none(), "{region}");

    let region_text = server
        .get_region_view(Parameters(RegionRequest {
            project_id: "enz".to_string(),
            start: 35,
            end: 50,
            include_text: Some(true),
            compact: Some(false),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert!(!region_text["text"]
        .as_str()
        .unwrap()
        .contains("ENZYMES CUTTING IN REGION"));

    let compact = server
        .get_region_view(Parameters(RegionRequest {
            project_id: "enz".to_string(),
            start: 35,
            end: 50,
            include_enzymes: Some(true),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    let compact_site = &compact["restrictionSites"][0];
    assert!(compact_site.get("recStart").is_some());
    assert!(compact_site.get("recEnd").is_some());
    assert!(compact_site.get("enzymes").is_some());
    assert!(compact_site.get("cuts").is_none(), "{compact_site}");
    assert!(compact_site.get("recSeq").is_none(), "{compact_site}");

    let detailed = server
        .get_region_view(Parameters(RegionRequest {
            project_id: "enz".to_string(),
            start: 35,
            end: 50,
            include_enzymes: Some(true),
            compact: Some(false),
            ..Default::default()
        }))
        .await
        .unwrap()
        .0;
    assert!(detailed["restrictionSites"][0].get("cuts").is_some());
    assert!(detailed["restrictionSites"][0].get("recSeq").is_some());
}
