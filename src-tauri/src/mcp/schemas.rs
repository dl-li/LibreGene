//! MCP output schemas.
//!
//! Tool handlers build their JSON manually (flexible domain failures reuse the
//! same envelope), so these schemas document the success/failure envelope and
//! the per-tool additions. They are intentionally top-level complete with
//! compact nested shapes; nested objects allow additional properties so small
//! additive fields do not break clients.

use rmcp::model::JsonObject;
use serde_json::{json, Map, Value};
use std::sync::Arc;

fn object(properties: Map<String, Value>) -> Value {
    json!({
        "type": "object",
        "properties": properties,
        "required": ["ok", "message"],
        "additionalProperties": true,
    })
}

fn int() -> Value {
    json!({"type": "integer"})
}

fn num() -> Value {
    json!({"type": "number"})
}

fn string() -> Value {
    json!({"type": "string"})
}

fn boolean() -> Value {
    json!({"type": "boolean"})
}

fn strings() -> Value {
    json!({"type": "array", "items": {"type": "string"}})
}

fn nullable_string() -> Value {
    json!({"type": ["string", "null"]})
}

fn object_map() -> Value {
    json!({"type": "object", "additionalProperties": true})
}

fn feature() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": string(),
            "name": string(),
            "start": int(),
            "end": int(),
            "color": string(),
            "ftype": string(),
            "segments": {"type": "array", "items": object_map()},
            "strand": string(),
            "notes": string(),
            "translation": string(),
            "qualifiers": {"type": "array", "items": {"type": "array", "items": string()}},
            "sourceTranslation": string(),
            "translationBasis": string(),
        },
        "additionalProperties": true,
    })
}

fn primer_site() -> Value {
    json!({
        "type": "object",
        "properties": {
            "strand": int(),
            "templateStart": int(),
            "templateEnd": int(),
            "tm": num(),
            "annealLength": int(),
            "tailLength": int(),
            "alignedTemplate": string(),
            "matchMask": string(),
        },
        "additionalProperties": true,
    })
}

fn primer() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": string(),
            "name": string(),
            "type": string(),
            "sequence": string(),
            "length": int(),
            "bindingSiteCount": int(),
            "sites": {"type": "array", "items": primer_site()},
        },
        "additionalProperties": true,
    })
}

fn primer_impact() -> Value {
    json!({
        "type": "object",
        "properties": {
            "primerId": string(),
            "name": string(),
            "beforeBindingSiteCount": int(),
            "afterBindingSiteCount": int(),
            "status": {
                "type": "string",
                "enum": [
                    "added",
                    "lostBinding",
                    "gainedBinding",
                    "siteCountChanged",
                    "bindingShifted",
                    "superseded",
                    "removedUnbound",
                    "removed"
                ],
            },
        },
        "additionalProperties": true,
    })
}

fn alignment() -> Value {
    json!({
        "type": "object",
        "properties": {
            "alignmentId": string(),
            "name": string(),
            "identity": num(),
            "strand": string(),
            "algorithm": string(),
            "segmentCount": int(),
            "alignedLength": int(),
            "queryLength": int(),
            "mismatchCount": int(),
            "insertionCount": int(),
            "deletionCount": int(),
            "coverage": {"type": "array", "items": object_map()},
            "coverageNote": string(),
        },
        "additionalProperties": true,
    })
}

fn enzyme_site() -> Value {
    json!({
        "type": "object",
        "properties": {
            "recStart": int(),
            "recEnd": int(),
            "recSeq": string(),
            "strand": string(),
            "cuts": {"type": "array", "items": object_map()},
            "unique": boolean(),
            "methylationBlocked": boolean(),
            "hasCutsOutsideRecognitionSite": boolean(),
            "note": string(),
        },
        "additionalProperties": true,
    })
}

fn restriction_group() -> Value {
    json!({
        "type": "object",
        "properties": {
            "enzymes": strings(),
            "enzymeCount": int(),
            "recStart": int(),
            "recEnd": int(),
            "recSeq": string(),
            "strand": string(),
            "cuts": {"type": "array", "items": object_map()},
            "unique": boolean(),
            "methylationBlocked": boolean(),
            "hasCutsOutsideRecognitionSite": boolean(),
            "note": string(),
        },
        "additionalProperties": true,
    })
}

fn removed_feature() -> Value {
    json!({
        "type": "object",
        "properties": {
            "name": string(),
            "ftype": string(),
            "location": string(),
        },
        "additionalProperties": true,
    })
}

fn clipped_feature() -> Value {
    json!({
        "type": "object",
        "properties": {
            "name": string(),
            "ftype": string(),
            "before": object_map(),
            "after": object_map(),
            "beforeSegments": {"type": "array", "items": object_map()},
            "afterSegments": {"type": "array", "items": object_map()},
        },
        "additionalProperties": true,
    })
}

fn workspace_entry() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": string(),
            "name": string(),
            "length": int(),
            "moleculeType": string(),
            "unit": string(),
            "featureCount": int(),
            "source": string(),
            "temporary": boolean(),
            "sequenceHash": string(),
            "revCompHash": nullable_string(),
        },
        "additionalProperties": true,
    })
}

fn base_props() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("ok".into(), boolean());
    m.insert("message".into(), string());
    m.insert("notes".into(), strings());
    m.insert("warnings".into(), strings());
    m.insert("text".into(), string());
    m.insert("suggestedFix".into(), string());
    m.insert("sequenceHash".into(), string());
    m.insert("revCompHash".into(), nullable_string());
    m
}

fn add(mut m: Map<String, Value>, extra: Value) -> Map<String, Value> {
    if let Value::Object(obj) = extra {
        for (k, v) in obj {
            m.insert(k, v);
        }
    }
    m
}

/// Build the schema for a tool's structured result.
pub(crate) fn output_schema(tool: &str) -> Arc<JsonObject> {
    let props = match tool {
        "list_workspace" => add(
            base_props(),
            json!({
                "projects": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": string(),
                            "name": string(),
                            "length": int(),
                            "topology": string(),
                            "moleculeType": string(),
                            "projectKind": string(),
                            "dirty": boolean(),
                            "revision": int(),
                            "agentLocked": {"type": ["boolean", "null"]},
                            "unit": string(),
                            "sequenceHash": string(),
                            "revCompHash": nullable_string(),
                        },
                        "additionalProperties": true,
                    },
                },
                "activeId": nullable_string(),
                "workspace": {"type": "array", "items": workspace_entry()},
            }),
        ),
        "add_to_workspace" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "added": {"type": "array", "items": workspace_entry()},
                "workspaceCount": int(),
            }),
        ),
        "get_project_overview" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "project": {
                    "type": "object",
                    "properties": {
                        "name": string(),
                        "length": int(),
                        "topology": string(),
                        "moleculeType": string(),
                        "roi": object_map(),
                    },
                    "additionalProperties": true,
                },
                "featureCount": int(),
                "features": {"type": "array", "items": feature()},
                "primerCount": int(),
                "primers": {"type": "array", "items": primer()},
                "enzymeCount": int(),
                "enzymes": {"type": "array", "items": {"type": "object", "properties": {"name": string(), "siteCount": int()}, "additionalProperties": true}},
                "alignmentCount": int(),
                "alignments": {"type": "array", "items": alignment()},
                "methylation": object_map(),
            }),
        ),
        "get_region_view" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "region": {"type": "object", "properties": {"start": int(), "end": int()}, "additionalProperties": true},
                "featureCount": int(),
                "features": {"type": "array", "items": feature()},
                "primerCount": int(),
                "primers": {"type": "array", "items": primer()},
                "restrictionSiteCount": int(),
                "restrictionSites": {"type": "array", "items": restriction_group()},
                "alignmentCount": int(),
                "alignments": {"type": "array", "items": alignment()},
            }),
        ),
        "render_map" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "view": string(),
                "width": num(),
                "height": num(),
                "featureCount": int(),
                "format": string(),
                "mimeType": string(),
                "path": string(),
                "bytesWritten": int(),
            }),
        ),
        "read_sequence" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "mode": string(),
                "start": int(),
                "end": int(),
                "length": int(),
                "sequence": string(),
                "startContext": object_map(),
                "endContext": object_map(),
                "input": object_map(),
                "position": int(),
                "base": string(),
                "codonPositions": {"type": "array", "items": int()},
                "features": {"type": "array", "items": object_map()},
                "translations": {"type": "array", "items": object_map()},
            }),
        ),
        "find_restriction_sites" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "enzymeCount": int(),
                "enzymes": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": string(),
                            "siteCount": int(),
                            "sites": {"type": "array", "items": enzyme_site()},
                            "note": string(),
                        },
                        "additionalProperties": true,
                    },
                },
                "unknownEnzymes": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": string(),
                            "message": string(),
                            "similar": strings(),
                        },
                        "additionalProperties": true,
                    },
                },
            }),
        ),
        "test_primers" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "primerCount": int(),
                "primers": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": string(),
                            "type": string(),
                            "length": int(),
                            "binds": boolean(),
                            "bindingSiteCount": int(),
                            "site": {
                                "anyOf": [primer_site(), {"type": "null"}],
                            },
                            "sites": {"type": "array", "items": primer_site()},
                        },
                        "additionalProperties": true,
                    },
                },
                "amplicon": {
                    "type": "object",
                    "properties": {
                        "forwardStart": int(),
                        "reverseEnd": int(),
                        "length": int(),
                        "templateSpanLength": int(),
                        "forwardTailLength": int(),
                        "reverseTailLength": int(),
                        "note": string(),
                    },
                    "additionalProperties": true,
                },
            }),
        ),
        "open_project" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "locked": boolean(),
                "reused": boolean(),
            }),
        ),
        "close_project" => add(
            base_props(),
            json!({
                "projectId": string(),
                "closedId": string(),
            }),
        ),
        "reload_project" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "reloaded": boolean(),
                "length": int(),
                "locked": boolean(),
            }),
        ),
        "copy_project" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "copiedFrom": string(),
                "path": string(),
                "length": int(),
                "locked": boolean(),
            }),
        ),
        "save_file" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "path": string(),
                "length": int(),
                "bytesWritten": int(),
                "primerCount": int(),
                "primers": strings(),
            }),
        ),
        "edit_sequence" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "oldLength": int(),
                "newLength": int(),
                "contextBefore": object_map(),
                "contextAfter": object_map(),
                "removedFeatures": {"type": "array", "items": removed_feature()},
                "clippedFeatures": {"type": "array", "items": clipped_feature()},
                "transferredFeatures": strings(),
                "transferredPrimers": strings(),
                "primerImpacts": {"type": "array", "items": primer_impact()},
                "primerPolicy": {"type": "string", "enum": ["keep", "removeUnbound"]},
                "textBefore": string(),
                "currentContent": string(),
            }),
        ),
        "update_features" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "operationCount": int(),
                "createdCount": int(),
                "updatedCount": int(),
                "deletedCount": int(),
                "results": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "index": int(),
                            "action": string(),
                            "featureId": string(),
                            "feature": feature(),
                        },
                        "additionalProperties": true,
                    },
                },
                "failedOperation": object_map(),
            }),
        ),
        "update_primers" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "operationCount": int(),
                "createdCount": int(),
                "updatedCount": int(),
                "deletedCount": int(),
                "results": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "index": int(),
                            "action": string(),
                            "primerId": string(),
                            "primer": primer(),
                        },
                        "additionalProperties": true,
                    },
                },
                "failedOperation": object_map(),
            }),
        ),
        "add_alignment" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "significant": boolean(),
                "alignmentId": string(),
                "name": string(),
                "identity": num(),
                "strand": string(),
                "algorithm": string(),
                "segmentCount": int(),
                "alignedLength": int(),
                "queryLength": int(),
                "mismatchCount": int(),
                "insertionCount": int(),
                "deletionCount": int(),
                "mismatchDetails": {"type": "array", "items": object_map()},
                "deletionDetails": {"type": "array", "items": object_map()},
                "insertionDetails": {"type": "array", "items": object_map()},
                "coverage": {"type": "array", "items": object_map()},
                "orientedSequence": string(),
                "window": object_map(),
                "alignments": {"type": "array", "items": alignment()},
            }),
        ),
        "find_orfs" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "minAa": int(),
                "orfCount": int(),
                "orfs": {"type": "array", "items": feature()},
            }),
        ),
        "design_primers" => add(
            base_props(),
            json!({
                "projectId": string(),
                "unit": string(),
                "mode": string(),
                "groups": {"type": "array", "items": object_map()},
                "mutation": object_map(),
                "internalSites": {"type": "array", "items": object_map()},
                "internalSiteCount": int(),
                "product": object_map(),
                "cdsOverlaps": {"type": "array", "items": object_map()},
            }),
        ),
        "convert_sequence" => add(
            base_props(),
            json!({
                "resultCount": int(),
                "okCount": int(),
                "failedCount": int(),
                "results": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "index": int(),
                            "ok": boolean(),
                            "from": string(),
                            "to": string(),
                            "unit": string(),
                            "message": string(),
                            "sequence": string(),
                            "length": int(),
                            "path": string(),
                            "projectId": string(),
                            "notes": strings(),
                            "aa": string(),
                            "codonCount": int(),
                            "newCodons": int(),
                            "caiBefore": num(),
                            "caiAfter": num(),
                            "gcPercentBefore": num(),
                            "gcPercentAfter": num(),
                            "repairs": {"type": "array", "items": object_map()},
                            "repairCount": int(),
                            "unresolved": strings(),
                            "method": string(),
                            "species": string(),
                            "sequenceHash": string(),
                            "revCompHash": nullable_string(),
                        },
                        "additionalProperties": true,
                    },
                },
            }),
        ),
        _ => base_props(),
    };
    Arc::new(object(props).as_object().cloned().unwrap_or_default())
}
