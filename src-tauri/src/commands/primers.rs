use tauri::{AppHandle, State};

use libregene_core::models::{Primer, PrimerBindingSite, Segment};

use crate::kernels::{
    do_add_primer_with_history, do_check_primers_binding, do_delete_primer,
    do_design_primer_candidates, merge_primer_updates, primer_definitions, primers_equal,
};
use crate::payload::primer_mutation_response;
use crate::state::AppState;

// ---------------------------------------------------------------------------
// Tauri commands — primers
// ---------------------------------------------------------------------------

#[tauri::command]
pub(crate) async fn get_primers(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<serde_json::Value, String> {
    let pm = state.pm.read().await;
    match pm.get_project_by_id(&project_id) {
        Some(p) => {
            let primers: Vec<serde_json::Value> = p
                .primers
                .iter()
                .map(|primer| serde_json::to_value(primer).unwrap_or_default())
                .collect();
            Ok(serde_json::json!(primers))
        }
        None => Ok(serde_json::json!([])),
    }
}

#[tauri::command]
pub(crate) async fn add_primer(
    webview_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    app_handle: AppHandle,
    project_id: String,
    primer: Primer,
    record_history: Option<bool>,
) -> Result<serde_json::Value, String> {
    do_add_primer_with_history(
        &app_handle,
        &state.pm,
        &state.agent_tabs,
        Some(webview_window.label()),
        &project_id,
        primer,
        record_history.unwrap_or(true),
    )
    .await
}

#[tauri::command]
pub(crate) async fn delete_primer(
    webview_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    app_handle: AppHandle,
    project_id: String,
    id: String,
) -> Result<serde_json::Value, String> {
    do_delete_primer(
        &app_handle,
        &state.pm,
        &state.agent_tabs,
        Some(webview_window.label()),
        &project_id,
        id,
    )
    .await
}

/// Check which of the given primers can bind to the current project's sequence.
/// Returns a per-primer summary (binds + best `site`, plus the full best-first
/// `sites` array and `bindingSiteCount`), reusing the same binding-site engine
/// as the editor for consistency.
#[tauri::command]
pub(crate) async fn check_primers_binding(
    state: State<'_, AppState>,
    project_id: String,
    primers: Vec<Primer>,
) -> Result<serde_json::Value, String> {
    do_check_primers_binding(&state.pm, &project_id, primers).await
}

/// Add a batch of primers to the current project (My Primers → current file).
/// Rejects exact-sequence duplicates and name conflicts; recomputes once.
#[tauri::command]
pub(crate) async fn add_primers(
    webview_window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    app_handle: AppHandle,
    project_id: String,
    primers: Vec<Primer>,
) -> Result<serde_json::Value, String> {
    // Snapshot → merge → recompute (off-lock) → write-back. The write-back
    // only lands when the primers list is unchanged since the snapshot;
    // otherwise a concurrent add slipped in and we retry onto the fresh list
    // (binding sites depend only on the template, which does not change).
    loop {
        let snapshot = {
            let pm = state.pm.read().await;
            let revision = pm.revision(&project_id);
            pm.get_project_by_id(&project_id).map(|p| {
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

        let mut merged = existing.clone();
        let mut accepted = Vec::new();
        for primer in &primers {
            let seq_conflict = merged
                .iter()
                .any(|p| p.primer_seq.to_uppercase() == primer.primer_seq.to_uppercase());
            let name_conflict = merged
                .iter()
                .any(|p| p.id != primer.id && p.name == primer.name);
            if seq_conflict || name_conflict {
                continue;
            }
            if let Some(pos) = merged.iter().position(|p| p.id == primer.id) {
                merged[pos] = primer.clone();
            } else {
                merged.push(primer.clone());
            }
            accepted.push(primer.clone());
        }

        let updated = tokio::task::spawn_blocking(move || {
            libregene_core::primer::align::recompute_all_primers(&template, &topology, &accepted)
        })
        .await
        .map_err(|e| format!("task join error: {}", e))?;

        let wrote = {
            let mut pm = state.pm.write().await;
            let revision_matches = pm.revision(&project_id) == expected_revision;
            match pm.get_project_mut_by_id(&project_id) {
                Some(p) if revision_matches && primers_equal(&p.primers, &existing) => {
                    merge_primer_updates(&mut p.primers, updated);
                    pm.mark_dirty(&project_id);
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

    crate::payload::broadcast_project_change_arcs_excluding_source(
        &app_handle,
        &state.pm,
        &state.agent_tabs,
        &project_id,
        Some(webview_window.label()),
    )
    .await;
    Ok(primer_mutation_response(&state.pm, &state.agent_tabs, &project_id).await)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn compute_primer_alignment(
    state: State<'_, AppState>,
    primer_id: Option<String>,
    seed_length: Option<usize>,
    custom_seq: Option<String>,
    custom_name: Option<String>,
    na_conc: Option<f64>,
    mg_conc: Option<f64>,
    dntp_conc: Option<f64>,
    tris_conc: Option<f64>,
    primer_conc: Option<f64>,
    tm_algorithm: Option<libregene_core::primer::thermodynamics::TmAlgorithm>,
    project_id: String,
) -> Result<serde_json::Value, String> {
    // Clone all needed data while holding the read lock, then drop it before spawn_blocking.
    let (template, topology, existing_primers) = {
        let pm = state.pm.read().await;
        let project = pm
            .get_project_by_id(&project_id)
            .ok_or_else(|| "Project not found".to_string())?;
        (
            project.sequence.clone(),
            project.topology.clone(),
            project.primers.clone(),
        )
    };

    // Resolve primer outside the lock.
    let (primer_name, primer_seq, stored_binding_sites) = match &primer_id {
        Some(pid) => {
            let existing = existing_primers
                .iter()
                .find(|p| p.id == *pid)
                .ok_or_else(|| "Primer not found".to_string())?;
            let seq = custom_seq
                .clone()
                .unwrap_or_else(|| existing.primer_seq.clone());
            let sites = custom_seq.is_none().then(|| existing.binding_sites.clone());
            (existing.name.clone(), seq, sites)
        }
        None => {
            let name = custom_name
                .clone()
                .unwrap_or_else(|| "New Primer".to_string());
            let seq = custom_seq
                .clone()
                .ok_or_else(|| "Sequence required for new primer alignment".to_string())?;
            (name, seq, None)
        }
    };

    let is_circular = topology == "circular";

    let tm_params = libregene_core::primer::thermodynamics::TmParams {
        algorithm: tm_algorithm.unwrap_or_default(),
        na_conc: na_conc.unwrap_or(0.050),
        mg_conc: mg_conc.unwrap_or(0.0),
        dntp_conc: dntp_conc.unwrap_or(0.0),
        tris_conc: tris_conc.unwrap_or(0.0),
        primer_conc: primer_conc.unwrap_or(2.5e-7),
    };

    // Move heavy computation to blocking thread pool.
    tokio::task::spawn_blocking(move || match stored_binding_sites {
        Some(sites) => compute_primer_alignment_with_sites_sync(
            &template,
            is_circular,
            &primer_name,
            &primer_seq,
            seed_length,
            &tm_params,
            Some(sites),
        ),
        None => compute_primer_alignment_sync(
            &template,
            is_circular,
            &primer_name,
            &primer_seq,
            seed_length,
            &tm_params,
        ),
    })
    .await
    .map_err(|e| format!("task join error: {}", e))?
}

pub(crate) fn compute_primer_alignment_sync(
    template: &str,
    is_circular: bool,
    primer_name: &str,
    primer_seq: &str,
    seed_length: Option<usize>,
    tm_params: &libregene_core::primer::thermodynamics::TmParams,
) -> Result<serde_json::Value, String> {
    compute_primer_alignment_with_sites_sync(
        template,
        is_circular,
        primer_name,
        primer_seq,
        seed_length,
        tm_params,
        None,
    )
}

pub(crate) fn compute_primer_alignment_with_sites_sync(
    template: &str,
    is_circular: bool,
    primer_name: &str,
    primer_seq: &str,
    seed_length: Option<usize>,
    tm_params: &libregene_core::primer::thermodynamics::TmParams,
    stored_binding_sites: Option<Vec<PrimerBindingSite>>,
) -> Result<serde_json::Value, String> {
    let tpl_bytes = template.as_bytes();
    let tlen = tpl_bytes.len();
    let active_upper = primer_seq.to_ascii_uppercase();
    let primer_bytes = active_upper.as_bytes();
    let orig_bytes = primer_seq.as_bytes();
    let plen = primer_bytes.len();

    if plen < 6 {
        return Err(format!("Primer too short ({}bp < 6bp seed)", plen));
    }
    let seed_len = seed_length.unwrap_or(10).clamp(6, plen.min(20));
    let expansion: usize = 60;

    if plen < seed_len {
        return Err(format!(
            "Primer too short ({}bp < {}bp seed)",
            plen, seed_len
        ));
    }
    if tlen < seed_len {
        return Err(format!(
            "Template too short ({}bp < {}bp seed)",
            tlen, seed_len
        ));
    }

    let rev_bytes: Vec<u8> = primer_bytes.iter().rev().copied().collect();
    let orig_rev_bytes: Vec<u8> = orig_bytes.iter().rev().copied().collect();
    let topology = if is_circular { "circular" } else { "linear" };
    let binding_sites = stored_binding_sites.unwrap_or_else(|| {
        libregene_core::primer::align::compute_binding_sites_with_limit(
            template,
            primer_seq,
            "fwd",
            "",
            topology,
            f64::NEG_INFINITY,
            seed_len,
        )
    });

    let mut candidates: Vec<BindingSiteCandidate> = binding_sites
        .into_iter()
        .filter(|site| site.match_score > 0)
        .map(|site| {
            let is_rev = site.strand == -1;
            let footprint_len = site.match_score as usize;
            let tp_3prime = if is_rev {
                site.template_start.rem_euclid(tlen as i64) as usize
            } else {
                (site.template_start + site.match_score as i64 - 1).rem_euclid(tlen as i64) as usize
            };
            let footprint_seq = &primer_seq[primer_seq.len() - footprint_len..];
            let est_tm = libregene_core::primer::thermodynamics::compute_tm_with_params(
                footprint_seq,
                tm_params,
            );
            BindingSiteCandidate {
                is_rev,
                tp_3prime,
                footprint_len,
                est_tm,
            }
        })
        .collect();

    candidates.sort_by(|a, b| {
        b.est_tm
            .partial_cmp(&a.est_tm)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    if candidates.is_empty() {
        return Err("No candidate binding sites found".to_string());
    }

    let mut results = Vec::new();
    let full_primer_tm = round_tm(
        libregene_core::primer::thermodynamics::compute_tm_with_params(primer_seq, tm_params),
    );

    for c in &candidates {
        let tp = c.tp_3prime;
        let raw_start = (tp as i64) - (expansion as i64) - (plen as i64) + seed_len as i64;
        let win_start = if is_circular {
            (raw_start.rem_euclid(tlen as i64)) as usize
        } else {
            raw_start.max(0) as usize
        };
        // Reverse primers extend to the right of tp_3prime (up to plen bases),
        // so the window must cover that side too, or the alignment display
        // runs out of template.
        let win_end = if is_circular {
            tp + expansion + plen
        } else {
            (tp + expansion + plen).min(tlen)
        };

        let template_region = if is_circular {
            (raw_start..win_end as i64)
                .map(|pos| tpl_bytes[pos.rem_euclid(tlen as i64) as usize])
                .collect()
        } else {
            tpl_bytes[win_start..win_end].to_vec()
        };
        let anchor_len = c.footprint_len;
        let seed_start = if c.is_rev {
            tp as i64
        } else {
            tp as i64 + 1 - anchor_len as i64
        };
        let seed_start = if is_circular {
            seed_start - raw_start
        } else {
            seed_start - win_start as i64
        } as usize;

        let sw_ok = if c.is_rev {
            libregene_core::primer::alignment::align_3prime_seed_constrained_rev(
                &rev_bytes,
                &template_region,
                anchor_len,
                seed_start,
            )
            .map(|result| {
                let text = libregene_core::primer::display::format_alignment_text(
                    &orig_rev_bytes,
                    &template_region,
                    &result,
                    "Template",
                    primer_name,
                    win_start,
                    true,
                    tlen,
                    is_circular,
                );
                let sw_tm = libregene_core::primer::display::compute_tm_from_alignment_with_params(
                    primer_bytes,
                    &template_region,
                    &result,
                    true,
                    tm_params,
                );
                let core_tm = libregene_core::primer::display::compute_matched_core_tm_from_alignment_with_params(
                    primer_bytes,
                    &template_region,
                    &result,
                    true,
                    tm_params,
                );
                let alignment_tm = round_tm(sw_tm.tm);
                let alignment_tm_available = matches!(
                    sw_tm.scope,
                    libregene_core::primer::display::TmScope::FullDuplex
                );
                let alignment_has_gaps = result
                    .ops
                    .iter()
                    .any(|pair| pair.primer_pos.is_none() || pair.template_pos.is_none());
                let perfect_match = result.primer_start == 0
                    && result.primer_end == plen
                    && result.ops.iter().all(|pair| {
                        matches!(pair.op, libregene_core::primer::alignment::Op::Match)
                    });
                results.push(serde_json::json!({
                    "tm": alignment_tm,
                    "tmScope": sw_tm.scope,
                    "alignmentTmAvailable": alignment_tm_available,
                    "alignmentHasGaps": alignment_has_gaps,
                    "perfectMatch": perfect_match,
                    "tmOptions": tm_options_json(alignment_tm, core_tm, full_primer_tm),
                    "strand": -1,
                    "start": (result.template_start + win_start) as i64,
                    "end": (result.template_end + win_start) as i64,
                    "alignment": text,
                }));
            })
        } else {
            libregene_core::primer::alignment::align_3prime_seed_constrained(
                primer_bytes,
                &template_region,
                anchor_len,
                seed_start,
            )
            .map(|result| {
                let text = libregene_core::primer::display::format_alignment_text(
                    orig_bytes,
                    &template_region,
                    &result,
                    "Template",
                    primer_name,
                    win_start,
                    false,
                    tlen,
                    is_circular,
                );
                let sw_tm = libregene_core::primer::display::compute_tm_from_alignment_with_params(
                    primer_bytes,
                    &template_region,
                    &result,
                    false,
                    tm_params,
                );
                let core_tm = libregene_core::primer::display::compute_matched_core_tm_from_alignment_with_params(
                    primer_bytes,
                    &template_region,
                    &result,
                    false,
                    tm_params,
                );
                let alignment_tm = round_tm(sw_tm.tm);
                let alignment_tm_available = matches!(
                    sw_tm.scope,
                    libregene_core::primer::display::TmScope::FullDuplex
                );
                let alignment_has_gaps = result
                    .ops
                    .iter()
                    .any(|pair| pair.primer_pos.is_none() || pair.template_pos.is_none());
                let perfect_match = result.primer_start == 0
                    && result.primer_end == plen
                    && result.ops.iter().all(|pair| {
                        matches!(pair.op, libregene_core::primer::alignment::Op::Match)
                    });
                results.push(serde_json::json!({
                    "tm": alignment_tm,
                    "tmScope": sw_tm.scope,
                    "alignmentTmAvailable": alignment_tm_available,
                    "alignmentHasGaps": alignment_has_gaps,
                    "perfectMatch": perfect_match,
                    "tmOptions": tm_options_json(alignment_tm, core_tm, full_primer_tm),
                    "strand": 1,
                    "start": (result.template_start + win_start) as i64,
                    "end": (result.template_end + win_start) as i64,
                    "alignment": text,
                }));
            })
        };
        if sw_ok.is_none() {
            results.push(fallback_site_json(c, tp, full_primer_tm));
        }
    }

    let current = results.remove(0);
    Ok(serde_json::json!({ "current": current, "alternatives": results }))
}

fn round_tm(tm: f64) -> f64 {
    (tm * 10.0).round() / 10.0
}

fn tm_options_json(alignment: f64, anneal_core: f64, full_primer: f64) -> serde_json::Value {
    serde_json::json!({
        "alignment": alignment,
        "annealCore": round_tm(anneal_core),
        "fullPrimer": round_tm(full_primer),
    })
}

/// Coordinates for a candidate when no SW alignment is available. Forward
/// footprints end at `tp_3prime`; reverse footprints start there.
fn fallback_site_json(
    c: &BindingSiteCandidate,
    tp: usize,
    full_primer_tm: f64,
) -> serde_json::Value {
    let (start, end) = if c.is_rev {
        (tp as i64, (tp + c.footprint_len) as i64)
    } else {
        ((tp + 1 - c.footprint_len) as i64, tp as i64 + 1)
    };
    let core_tm = round_tm(c.est_tm);
    serde_json::json!({
        "tm": core_tm,
        "tmScope": "matchedCore",
        "alignmentTmAvailable": false,
        "alignmentHasGaps": false,
        "perfectMatch": false,
        "tmOptions": tm_options_json(core_tm, core_tm, full_primer_tm),
        "strand": if c.is_rev { -1 } else { 1 },
        "start": start,
        "end": end,
        "alignment": null,
    })
}

struct BindingSiteCandidate {
    is_rev: bool,
    tp_3prime: usize,
    footprint_len: usize,
    est_tm: f64,
}

/// Generate primer design candidates for the active project's sequence.
/// `mode` is "amplify" | "oepcr" | "mutagenesis"; segments are { start, end }
/// 0-based inclusive. Tm is computed with the same TmParams defaults as the
/// `compute_tm` command.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn design_primer_candidates(
    state: State<'_, AppState>,
    project_id: String,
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
    na_conc: Option<f64>,
    mg_conc: Option<f64>,
    dntp_conc: Option<f64>,
    tris_conc: Option<f64>,
    primer_conc: Option<f64>,
    tm_algorithm: Option<libregene_core::primer::thermodynamics::TmAlgorithm>,
) -> Result<Vec<libregene_core::primer::design::PrimerGroup>, String> {
    do_design_primer_candidates(
        &state.pm,
        &project_id,
        mode,
        seg,
        seg2,
        name,
        name1,
        name2,
        site_name,
        target_tm,
        overlap_len,
        arm_len,
        mut_seq,
        None,
        None,
        na_conc,
        mg_conc,
        dntp_conc,
        tris_conc,
        primer_conc,
        tm_algorithm,
    )
    .await
}

/// Compute melting temperature using the selected nearest-neighbour model.
#[tauri::command]
pub(crate) async fn compute_tm(
    seq: String,
    na_conc: Option<f64>,
    mg_conc: Option<f64>,
    dntp_conc: Option<f64>,
    tris_conc: Option<f64>,
    primer_conc: Option<f64>,
    tm_algorithm: Option<libregene_core::primer::thermodynamics::TmAlgorithm>,
) -> Result<f64, String> {
    if seq.len() < 2 {
        return Ok(0.0);
    }
    let params = libregene_core::primer::thermodynamics::TmParams {
        algorithm: tm_algorithm.unwrap_or_default(),
        na_conc: na_conc.unwrap_or(0.050),
        mg_conc: mg_conc.unwrap_or(0.0),
        dntp_conc: dntp_conc.unwrap_or(0.0),
        tris_conc: tris_conc.unwrap_or(0.0),
        primer_conc: primer_conc.unwrap_or(2.5e-7),
    };
    let tm = libregene_core::primer::thermodynamics::compute_tm_with_params(&seq, &params);
    Ok((tm * 10.0).round() / 10.0)
}
