//! Project lifecycle MCP tools: open/save/close/reload/copy + the save_file
//! region export engine.

use rmcp::{handler::server::wrapper::Json, ErrorData};
use tauri::Runtime;

use libregene_core::digest::cut_notation;
use libregene_core::models::{Feature, Primer, ProjectData, Segment};

use super::convert::output_project_name;
use crate::mcp::support::{fail_envelope, from1, insert_seq_hashes, ok_envelope, unit_for};
use crate::mcp::types::{
    CloseProjectRequest, CopyProjectRequest, OpenProjectRequest, RegionSpec, ReloadProjectRequest,
    SaveFileRequest,
};
use crate::mcp::LibreGeneMcp;

// ---------------------------------------------------------------------------
// save_file region mode: region resolution + export data building
// ---------------------------------------------------------------------------

/// Linear template pieces for an internal 0-based inclusive region; on
/// circular sequences a wrap (start > end) becomes two pieces.
fn region_pieces(project: &ProjectData, s: i64, e: i64) -> Vec<(i64, i64)> {
    if project.topology == "circular" && s > e {
        vec![(s, project.length - 1), (0, e)]
    } else {
        vec![(s, e)]
    }
}

/// The fragment between two cuts (internal 0-based; a cut at index C severs
/// the DNA between bases C-1 and C). Linear: the span between the smaller and
/// the larger cut ([lo, hi-1]). Circular: the forward arc from cut1 to cut2,
/// wrapping over the origin when cut1 > cut2, the whole molecule when they
/// coincide.
pub(crate) fn fragment_pieces(
    project: &ProjectData,
    c1: i64,
    c2: i64,
) -> Result<Vec<(i64, i64)>, String> {
    let len = project.length;
    if project.topology == "circular" {
        if c1 < c2 {
            Ok(vec![(c1, c2 - 1)])
        } else if c1 > c2 {
            let mut v = vec![(c1, len - 1)];
            if c2 > 0 {
                v.push((0, c2 - 1));
            }
            Ok(v)
        } else {
            Ok(vec![(0, len - 1)])
        }
    } else {
        let (lo, hi) = (c1.min(c2), c1.max(c2));
        if lo == hi {
            return Err("cut1 and cut2 are equal — the fragment between them is empty".to_string());
        }
        Ok(vec![(lo, hi - 1)])
    }
}

/// Bounding box for the export `text` digest. min/max over all pieces:
/// first/last is wrong for multi-segment minus-strand features, whose pieces
/// come back from `resolve_export_region` in descending order. On circular
/// templates, pieces that straddle the origin ((s, len-1) + (0, e)) collapse
/// to the wrap window (s, e) — tighter than a full-length min/max span and
/// meaningful to `project_digest`.
fn region_bbox(pieces: &[(i64, i64)], len: i64, circular: bool) -> (i64, i64) {
    if circular {
        let wrap_start = pieces.iter().filter(|p| p.1 == len - 1).map(|p| p.0).max();
        let wrap_end = pieces.iter().filter(|p| p.0 == 0).map(|p| p.1).min();
        if let (Some(s), Some(e)) = (wrap_start, wrap_end) {
            if s > e {
                return (s, e);
            }
        }
    }
    (
        pieces.iter().map(|p| p.0).min().unwrap_or(0),
        pieces.iter().map(|p| p.1).max().unwrap_or(0),
    )
}

type ExportRegion = (Vec<(i64, i64)>, bool, String);

/// Resolve a save_file `region` selector to the template pieces it exports:
/// linear internal 0-based inclusive spans in EXPORT order, `flip` (each
/// piece's sequence is reverse-complemented when exporting a minus-strand
/// feature) and a human-readable description of the selected region (1-based,
/// like every agent-facing string). The selector's region `start`/`end` are
/// already converted to internal 0-based by the caller; `cut1`/`cut2` are
/// still the raw 1-based flanking-base numbers and are converted here.
/// Exactly one selector must be given; mixing selectors is rejected.
pub(crate) fn resolve_export_region(
    project: &ProjectData,
    req: &RegionSpec,
) -> Result<ExportRegion, String> {
    let region_active = req.start.is_some() || req.end.is_some();
    let feature_active = req.feature_id.is_some();
    let cuts_active = req.cut1.is_some() || req.cut2.is_some();
    let active = [region_active, feature_active, cuts_active]
        .into_iter()
        .filter(|a| *a)
        .count();
    if active != 1 {
        return Err(
            "exactly one region selector required: (start+end), (featureId), or (cut1+cut2)"
                .to_string(),
        );
    }
    if project.length <= 0 || project.sequence.is_empty() {
        return Err("Sequence is empty".to_string());
    }
    let len = project.length;
    let circular = project.topology == "circular";

    if region_active {
        let (s, e) = match (req.start, req.end) {
            (Some(s), Some(e)) => (s, e),
            _ => return Err("start and end are both required (1-based inclusive)".to_string()),
        };
        if s > e && !circular {
            return Err(
                "start > end is only allowed on circular sequences (wraps the origin)".to_string(),
            );
        }
        if s < 0 || e < 0 || s >= len || e >= len {
            return Err(format!(
                "range {}..{} out of bounds for sequence of length {} (1-based inclusive)",
                s + 1,
                e + 1,
                len
            ));
        }
        return Ok((
            region_pieces(project, s, e),
            false,
            format!("region {}..{}", s + 1, e + 1),
        ));
    }

    if feature_active {
        let fid = req.feature_id.as_deref().unwrap_or("");
        let f = project
            .features
            .iter()
            .find(|f| f.id == fid)
            .ok_or_else(|| format!("Feature not found: {}", fid))?;
        let segs: Vec<(i64, i64)> = if f.segments.is_empty() {
            vec![(f.start, f.end)]
        } else {
            f.segments.iter().map(|s| (s.start, s.end)).collect()
        };
        let mut pieces: Vec<(i64, i64)> = Vec::new();
        for &(s, e) in &segs {
            if s <= e {
                pieces.push((s, e));
            } else if circular {
                pieces.push((s, len - 1));
                pieces.push((0, e));
            } else {
                return Err(format!(
                    "feature {} spans the origin but the project is linear",
                    f.id
                ));
            }
        }
        for &(s, e) in &pieces {
            // Same shape as the region-selector check above; feature
            // coordinates come from parsed files, so every bound (including
            // e < 0 from a crafted range and s >= len from a wrap split of an
            // out-of-range start) must be rejected before the pieces are
            // sliced. saturating_add: a rejected piece may hold the i64 seeds.
            if s < 0 || e < 0 || s >= len || e >= len {
                return Err(format!(
                    "feature {} coordinate {}..{} out of range for sequence of length {} (1-based inclusive)",
                    f.id,
                    s.saturating_add(1),
                    e.saturating_add(1),
                    len
                ));
            }
        }
        // Keep join order: for origin-wrapping (or otherwise non-ascending)
        // segments the biological 5'→3' order is the stored join order —
        // reversed for the minus strand — NOT coordinate-ascending order.
        let minus = f.strand == "-";
        if minus && !project.is_dna() {
            // Minus-strand export reverse-complements each piece, which is
            // only meaningful for DNA — on RNA/protein projects (single-
            // strand sequences) it would corrupt the exported sequence.
            return Err(format!(
                "feature '{}' is on the minus strand, but minus-strand export (reverse complement) is only supported for DNA projects; this is a {} project",
                f.id, project.molecule_type
            ));
        }
        if minus {
            pieces.reverse();
        }
        return Ok((pieces, minus, format!("feature '{}' ({})", f.name, f.id)));
    }

    if cuts_active {
        let (a, b) = match (req.cut1, req.cut2) {
            (Some(a), Some(b)) => (a, b),
            _ => return Err("cut1 and cut2 must be given together".to_string()),
        };
        // 1-based input: a cut at N severs the DNA between the 1-based bases N
        // and N+1. An internal cut index C severs between the 0-based bases C-1
        // and C, so the numeric value of N carries over unchanged; on circular
        // sequences N = len is the origin cut (0).
        if a < 1 || b < 1 || a > len || b > len {
            return Err(format!(
                "cut positions {} and {} out of range (1..={} for a {} bp {}; a cut at N severs the DNA between 1-based bases N and N+1)",
                a, b, len, len, project.topology
            ));
        }
        let (a, b) = if circular { (a % len, b % len) } else { (a, b) };
        let desc = format!(
            "fragment between cuts {} and {}",
            cut_notation(a, len, circular),
            cut_notation(b, len, circular)
        );
        return Ok((fragment_pieces(project, a, b)?, false, desc));
    }

    Err(
        "exactly one region selector required: (start+end), (featureId), or (cut1+cut2)"
            .to_string(),
    )
}

/// Build the exported sequence (template bases of the pieces, uppercase,
/// reverse-complemented per piece when `flip`) and the features overlapping
/// the pieces with coordinates translated to the new linear coordinate
/// system (strand flipped when `flip`). A feature-mode export's own feature
/// naturally lands on the full [0, len-1] span. Primers come along when
/// their primary binding site (binding_sites[0]) overlaps the pieces at all;
/// the site is clipped/translated like a feature span and reopening the
/// exported file recomputes exact sites anyway.
pub(crate) fn build_export_data(
    project: &ProjectData,
    pieces: &[(i64, i64)],
    flip: bool,
) -> (String, Vec<Feature>, Vec<Primer>) {
    let mut sequence = String::new();
    let mut windows: Vec<(i64, i64)> = Vec::with_capacity(pieces.len());
    let mut off: i64 = 0;
    for &(s, e) in pieces {
        let span = &project.sequence[s as usize..=e as usize];
        if flip {
            sequence.push_str(&libregene_core::utils::reverse_complement(span));
        } else {
            sequence.push_str(span);
        }
        windows.push((off, off + (e - s + 1)));
        off += e - s + 1;
    }
    let mut features: Vec<Feature> = Vec::new();
    for f in &project.features {
        let segs: Vec<(i64, i64)> = if f.segments.is_empty() {
            vec![(f.start, f.end)]
        } else {
            f.segments.iter().map(|s| (s.start, s.end)).collect()
        };
        let mut mapped: Vec<(i64, i64)> = Vec::new();
        for (pi, &(ps, pe)) in pieces.iter().enumerate() {
            let (wo, _) = windows[pi];
            for &(s, e) in &segs {
                let os = s.max(ps);
                let oe = e.min(pe);
                if os <= oe {
                    let (ns, ne) = if flip {
                        (wo + (pe - oe), wo + (pe - os))
                    } else {
                        (wo + (os - ps), wo + (oe - ps))
                    };
                    mapped.push((ns, ne));
                }
            }
        }
        if mapped.is_empty() {
            continue;
        }
        let merged = merge_sorted_segments(mapped);
        let nstart = merged[0].0;
        let nend = merged[merged.len() - 1].1;
        let nstrand = if flip {
            match f.strand.as_str() {
                "+" => "-".to_string(),
                "-" => "+".to_string(),
                s => s.to_string(),
            }
        } else {
            f.strand.clone()
        };
        features.push(Feature {
            id: f.id.clone(),
            name: f.name.clone(),
            start: nstart,
            end: nend,
            color: f.color.clone(),
            ftype: f.ftype.clone(),
            segments: merged
                .iter()
                .map(|&(s, e)| Segment {
                    start: s,
                    end: e,
                    color: None,
                })
                .collect(),
            strand: nstrand,
            notes: f.notes.clone(),
            translation: f.translation.clone(),
            qualifiers: f.qualifiers.clone(),
        });
    }
    let mut primers: Vec<Primer> = Vec::new();
    for p in &project.primers {
        let Some(site) = p.binding_sites.first() else {
            continue;
        };
        let ss = site.template_start;
        let se = site.template_end - 1;
        // Circular origin-wrapping sites are stored with template_end =
        // (start + footprint) % len, i.e. se < ss; split the span into its
        // two arcs so the overlap test below sees both (otherwise the
        // inverted span matches nothing and the primer is silently dropped).
        let spans: Vec<(i64, i64)> = if se < ss && project.topology == "circular" {
            vec![(ss, project.length - 1), (0, se)]
        } else {
            vec![(ss, se)]
        };
        let mut mapped: Vec<(i64, i64)> = Vec::new();
        for (pi, &(ps, pe)) in pieces.iter().enumerate() {
            let (wo, _) = windows[pi];
            for &(s, e) in &spans {
                let os = s.max(ps);
                let oe = e.min(pe);
                if os > oe {
                    continue;
                }
                let (ns, ne) = if flip {
                    (wo + (pe - oe), wo + (pe - os))
                } else {
                    (wo + (os - ps), wo + (oe - ps))
                };
                mapped.push((ns, ne));
            }
        }
        let merged = merge_sorted_segments(mapped);
        let (ns, ne) = match merged.len() {
            0 => continue,
            1 => merged[0],
            // Both arcs of an origin-wrapping site were exported but stay
            // disjoint in the linear export (e.g. a full-circle export):
            // keep the wrapped form (template_end < template_start) so every
            // bound base survives — gbk.rs writes it as a join.
            _ => (merged[merged.len() - 1].0, merged[0].1),
        };
        let mut site = site.clone();
        site.template_start = ns;
        site.template_end = ne + 1;
        if flip {
            site.strand = -site.strand;
        }
        let mut np = p.clone();
        np.binding_sites = vec![site];
        primers.push(np);
    }
    (sequence.to_ascii_uppercase(), features, primers)
}

/// Sort spans ascending and merge overlapping/touching ones.
fn merge_sorted_segments(mut segs: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    segs.sort_unstable();
    let mut out: Vec<(i64, i64)> = Vec::new();
    for (s, e) in segs {
        if let Some(last) = out.last_mut() {
            if s <= last.1 + 1 {
                last.1 = last.1.max(e);
                continue;
            }
        }
        out.push((s, e));
    }
    out
}

impl<R: Runtime> LibreGeneMcp<R> {
    pub(crate) async fn open_project_impl(
        &self,
        request: OpenProjectRequest,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        let include_text = request.include_text.unwrap_or(false);
        if self
            .pm
            .read()
            .await
            .get_project_by_id(&request.path)
            .is_some()
        {
            return self.reuse_open_project(&request.path).await;
        }
        crate::validate_user_path(&request.path, crate::SEQ_EXTS)
            .map_err(|e| ErrorData::invalid_params(format!("invalid path: {}", e), None))?;
        let id = crate::normalize_project_path(&request.path)
            .map_err(|e| ErrorData::invalid_params(format!("invalid path: {}", e), None))?;
        // Fast path: already loaded → reuse and lock it. No load happens on
        // this path, so there is nothing to race with.
        let already_loaded = {
            let pm = self.pm.read().await;
            pm.get_project_by_id(&id).is_some()
        };
        if already_loaded {
            return self.reuse_open_project(&id).await;
        }
        // Agent reads expect derived data immediately; the desktop open_file
        // path defers the enzyme list until after its lightweight first paint.
        let path_buf = std::path::PathBuf::from(&id);
        let parsed = tokio::task::spawn_blocking(move || -> Result<ProjectData, String> {
            let mut project =
                libregene_core::file_io::parse_file(&path_buf).map_err(|e| e.to_string())?;
            libregene_core::enzyme::recompute(&mut project);
            libregene_core::primer::recompute(&mut project);
            Ok(project)
        })
        .await
        .map_err(|e| ErrorData::internal_error(format!("task join error: {}", e), None))?;
        let project = match parsed {
            Ok(p) => p,
            Err(e) => return Ok(Json(fail_envelope(&id, e))),
        };
        if project.project_kind == "msa" {
            return Ok(Json(fail_envelope(
                &id,
                "MSA projects are not supported by MCP sequence tools",
            )));
        }
        // Atomic check-and-load under the pm write lock: the frontend's
        // open_file loads under the same write lock, so whoever takes it
        // first wins — if the user opened this file while we were parsing,
        // we see "already loaded" here and reuse it instead of clobbering the
        // user's in-memory project.
        let loaded = {
            let mut pm = self.pm.write().await;
            if pm.get_project_by_id(&id).is_some() {
                false
            } else {
                match pm.load(&id, project) {
                    Ok(()) => {
                        // A fresh load reflects the file on disk — clear any
                        // stale dirty marker from a previous incarnation.
                        pm.mark_clean(&id);
                        true
                    }
                    Err(e) => return Ok(Json(fail_envelope(&id, e))),
                }
            }
        };
        if !loaded {
            return self.reuse_open_project(&id).await;
        }
        // The load may have evicted another project; drop its bindings.
        crate::prune_orphan_bindings(&self.pm, &self.agent_tabs, &self.workspace).await;
        crate::lock_agent_tab_for_project(&self.app_handle, &self.agent_tabs, &id).await;
        // A concurrent load between our load and the lock above could have
        // evicted this project; never leave a lock to a ghost behind.
        let still_loaded = {
            let pm = self.pm.read().await;
            pm.get_project_by_id(&id).is_some()
        };
        if !still_loaded {
            self.agent_tabs.write().await.remove(&id);
            return Err(ErrorData::internal_error(
                format!(
                    "Project '{}' was evicted before it could be locked for agent access; retry open_project",
                    id
                ),
                None,
            ));
        }
        // The open_file command does not broadcast (frontend applies the
        // response) — the MCP server must notify the UI itself.
        crate::broadcast_project_arcs(&self.app_handle, &self.pm, &self.agent_tabs, None).await;
        let summary = self
            .project_summary(&id)
            .await
            .unwrap_or_else(|| format!("Opened {}", id));
        let region = if include_text {
            self.digest_region(&id, None, true, false).await
        } else {
            None
        };
        let unit = self
            .pm
            .read()
            .await
            .get_project_by_id(&id)
            .map(|p| crate::mcp::support::unit_for(&p.molecule_type))
            .unwrap_or("bp");
        let mut v = ok_envelope(&id, summary, region);
        v["unit"] = serde_json::json!(unit);
        v["locked"] = serde_json::json!(true);
        if let Some(h) = self.project_seq_hashes(&id).await {
            insert_seq_hashes(&mut v, &h);
        }
        Ok(Json(v))
    }

    pub(crate) async fn save_file_impl(
        &self,
        request: SaveFileRequest,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        let include_text = request.include_text.unwrap_or(false);
        let (id, project) = self.resolve_project(request.project_id).await?;
        let seq_hashes =
            libregene_core::utils::orientation_hashes(&project.sequence, &project.molecule_type);
        let fail = |msg: String| -> Json<serde_json::Value> {
            let mut v = fail_envelope(&id, msg);
            insert_seq_hashes(&mut v, &seq_hashes);
            Json(v)
        };
        if request.region.is_none() {
            let native_suffix = if project.molecule_type == "protein" {
                ".libregene.gpt"
            } else {
                ".libregene.gbk"
            };
            if !request.path.to_ascii_lowercase().ends_with(native_suffix) {
                return Ok(fail(format!(
                    "Whole-project {} saves must use the native suffix '{}'; use convert_sequence or a region export for plain GenBank/GenPept output",
                    project.molecule_type, native_suffix
                )));
            }
        }
        let path = crate::normalize_project_path(&request.path)
            .map_err(|e| ErrorData::invalid_params(format!("invalid path: {}", e), None))?;
        // Overwrite rule: a pre-existing target that is not the project's own
        // source file needs an explicit overwrite flag.
        if path != id && !request.overwrite.unwrap_or(false) && std::path::Path::new(&path).exists()
        {
            return Ok(fail(
                format!(
                    "{} already exists — pass overwrite: true to replace it, or choose a different path",
                    path
                ),
            ));
        }

        let Some(spec) = request.region else {
            // Whole-project save.
            let payload = crate::do_save_file(&self.pm, id.clone(), path.clone(), false)
                .await
                .map_err(|e| ErrorData::internal_error(e, None))?;
            if let Some(err) = Self::payload_error(&payload) {
                return Ok(fail(err));
            }
            let bytes_written = payload.get("bytesWritten").and_then(|v| v.as_u64());
            let (current_hashes, current_unit, current_length) = {
                let pm = self.pm.read().await;
                let current = pm.get_project_by_id(&id).ok_or_else(|| {
                    ErrorData::internal_error("Project disappeared after saving", None)
                })?;
                (
                    libregene_core::utils::orientation_hashes(
                        &current.sequence,
                        &current.molecule_type,
                    ),
                    unit_for(&current.molecule_type),
                    current.length,
                )
            };
            crate::session_log::mark_project_saved(&self.app_handle, &self.pm, &id).await;
            crate::payload::broadcast_project_change_arcs(
                &self.app_handle,
                &self.pm,
                &self.agent_tabs,
                &id,
                None,
            )
            .await;
            let region = if include_text {
                self.digest_region(&id, None, true, false).await
            } else {
                None
            };
            let mut env = ok_envelope(&id, format!("Saved {}", path), region);
            insert_seq_hashes(&mut env, &current_hashes);
            env["unit"] = serde_json::json!(current_unit);
            env["path"] = serde_json::json!(path);
            env["length"] = serde_json::json!(current_length);
            if let Some(b) = bytes_written {
                env["bytesWritten"] = serde_json::json!(b);
            }
            return Ok(Json(env));
        };

        // Region mode: subsequence export.
        if path == id && !request.overwrite.unwrap_or(false) {
            return Ok(fail(
                format!(
                    "{} is the project's own source file — a region export would replace the full file with just the fragment; pass overwrite: true if that is really intended, or choose a different path",
                    path
                ),
            ));
        }
        let ext = crate::validate_user_path(&path, crate::CODON_OUTPUT_EXTS)
            .map_err(|e| ErrorData::invalid_params(e, None))?;
        let is_protein = project.molecule_type == "protein";
        let wants_gpt = ext == "gpt";
        if wants_gpt != is_protein {
            return Ok(fail(format!(
                "molecule type '{}' exports as {} (DNA/RNA → .gbk/.gb/.genbank, protein → .gpt)",
                project.molecule_type,
                if is_protein {
                    ".gpt"
                } else {
                    ".gbk/.gb/.genbank"
                }
            )));
        }
        let unit = unit_for(&project.molecule_type);

        // Region start/end arrive 1-based inclusive; convert to the internal
        // 0-based model. cut1/cut2 stay raw — resolve_export_region validates
        // and converts them (a cut at 1-based N = internal cut index N).
        let mut spec = spec;
        spec.start = spec.start.map(from1);
        spec.end = spec.end.map(from1);

        // An invalid region selector is a domain rejection (ok:false with
        // diagnostics), like the overwrite refusal above.
        let (pieces, flip, desc) = match resolve_export_region(&project, &spec) {
            Ok(r) => r,
            Err(e) => return Ok(fail(e)),
        };
        let bbox = region_bbox(&pieces, project.length, project.topology == "circular");
        let out_name = output_project_name(&path);
        let message_path = path.clone();
        let (out_project, primer_names) = tokio::task::spawn_blocking(move || {
            let (sequence, features, primers) = build_export_data(&project, &pieces, flip);
            let primer_names: Vec<String> = primers.iter().map(|p| p.name.clone()).collect();
            let length = sequence.len() as i64;
            (
                ProjectData {
                    name: out_name,
                    sequence,
                    length,
                    topology: "linear".to_string(),
                    molecule_type: project.molecule_type.clone(),
                    features,
                    primers,
                    ..Default::default()
                },
                primer_names,
            )
        })
        .await
        .map_err(|e| ErrorData::internal_error(format!("task join error: {}", e), None))?;
        let length = out_project.length;

        let write_path = message_path.clone();
        let written = tokio::task::spawn_blocking(move || {
            let res = if wants_gpt {
                libregene_core::file_io::gpt::write_gpt(
                    &out_project,
                    std::path::Path::new(&write_path),
                )
            } else {
                libregene_core::file_io::gbk::write_gbk(
                    &out_project,
                    std::path::Path::new(&write_path),
                )
            };
            res.map_err(|e| format!("failed to write {}: {}", write_path, e))
        })
        .await
        .map_err(|e| ErrorData::internal_error(format!("task join error: {}", e), None))?;
        if let Err(e) = written {
            return Err(ErrorData::invalid_params(e, None));
        }

        let region = if include_text {
            self.digest_region(&id, Some(bbox), true, false).await
        } else {
            None
        };
        let mut v = ok_envelope(
            &id,
            format!(
                "Exported {} ({} {}) to {}",
                desc, length, unit, message_path
            ),
            region,
        );
        v["unit"] = serde_json::json!(unit);
        v["path"] = serde_json::json!(message_path);
        v["length"] = serde_json::json!(length);
        v["primerCount"] = serde_json::json!(primer_names.len());
        if let Some(bytes) = std::fs::metadata(&message_path).ok().map(|m| m.len()) {
            v["bytesWritten"] = serde_json::json!(bytes);
        }
        if !primer_names.is_empty() {
            v["primers"] = serde_json::json!(primer_names);
        }
        insert_seq_hashes(&mut v, &seq_hashes);
        Ok(Json(v))
    }

    pub(crate) async fn close_project_impl(
        &self,
        request: CloseProjectRequest,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        let id = self.resolve_project_any(request.project_id).await?;
        let out = crate::do_delete_project(
            &self.app_handle,
            &self.pm,
            &self.agent_tabs,
            &self.workspace,
            None,
            id.clone(),
            request.force.unwrap_or(false),
        )
        .await
        .map_err(|e| ErrorData::internal_error(e, None))?;
        if let Some(err) = Self::payload_error(&out) {
            return Ok(Json(fail_envelope(&id, err)));
        }
        Ok(Json(serde_json::json!({
            "ok": true,
            "message": format!("Closed project {}", id),
            "projectId": id,
            "closedId": id,
        })))
    }

    pub(crate) async fn reload_project_impl(
        &self,
        request: ReloadProjectRequest,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        let id = self.resolve_project_any(request.project_id).await?;
        if id.starts_with("untitled-") || id.starts_with("snapshot-") || id.contains("#record-") {
            return Ok(Json(fail_envelope(
                &id,
                "reload_project only reloads a whole file-backed project; in-memory, snapshot or split-record projects have no single source file to reload",
            )));
        }
        let (current, revision, active_before) = {
            let pm = self.pm.read().await;
            let project = pm
                .get_project_by_id(&id)
                .cloned()
                .ok_or_else(|| ErrorData::invalid_params("Project not found", None))?;
            (
                project,
                pm.revision(&id),
                pm.active_id().map(str::to_string),
            )
        };
        // The dirty check happens against a live revision snapshot and is
        // re-validated under the write lock below.
        let dirty = {
            let pm = self.pm.read().await;
            pm.is_dirty(&id)
        };
        if dirty && !request.force.unwrap_or(false) {
            return Ok(Json(fail_envelope(
                &id,
                "Project has unsaved changes — save_file first, or pass force: true to discard them and reload from disk",
            )));
        }
        let path_for_parse = id.clone();
        let force = request.force.unwrap_or(false);
        let parsed = tokio::task::spawn_blocking(move || -> Result<ProjectData, String> {
            let mut project =
                libregene_core::file_io::parse_file(std::path::Path::new(&path_for_parse))
                    .map_err(|e| e.to_string())?;
            if project.project_kind != "msa" {
                libregene_core::enzyme::recompute(&mut project);
                libregene_core::primer::recompute(&mut project);
                libregene_core::translate::refresh_feature_translations(&mut project);
            }
            Ok(project)
        })
        .await
        .map_err(|e| ErrorData::internal_error(format!("task join error: {}", e), None))?;
        let mut fresh = match parsed {
            Ok(p) => p,
            Err(e) => return Ok(Json(fail_envelope(&id, format!("Reload failed: {}", e)))),
        };
        // Methylation settings are user-level runtime state, not file data.
        fresh.methylation_systems = current.methylation_systems.clone();
        fresh.methylation_overlap = current.methylation_overlap;
        let live = {
            let mut pm = self.pm.write().await;
            let still_dirty = pm.is_dirty(&id);
            if pm.revision(&id) != revision {
                return Ok(Json(fail_envelope(
                    &id,
                    "Project changed while it was being reloaded; retry",
                )));
            }
            if still_dirty && !force {
                return Ok(Json(fail_envelope(
                    &id,
                    "Project has unsaved changes — save_file first, or pass force: true to discard them and reload from disk",
                )));
            }
            if let Err(e) = pm.load(&id, fresh.clone()) {
                return Ok(Json(fail_envelope(&id, e)));
            }
            if let Some(active) = active_before.as_deref() {
                pm.activate_project(active);
            }
            pm.mark_clean(&id);
            (
                fresh.length,
                unit_for(&fresh.molecule_type),
                libregene_core::utils::orientation_hashes(&fresh.sequence, &fresh.molecule_type),
            )
        };
        crate::session_log::remove_project(&self.app_handle, &id).await;
        // Full sync: reload is not an edit, so never record it in the session
        // edit log (broadcast_project_change_arcs would add a history entry).
        crate::broadcast_project_arcs(&self.app_handle, &self.pm, &self.agent_tabs, None).await;
        let mut v = ok_envelope(
            &id,
            format!("Reloaded {} from disk ({} {})", id, live.0, live.1),
            None,
        );
        v["reloaded"] = serde_json::json!(true);
        v["length"] = serde_json::json!(live.0);
        v["unit"] = serde_json::json!(live.1);
        v["locked"] = serde_json::json!(true);
        insert_seq_hashes(&mut v, &live.2);
        Ok(Json(v))
    }

    pub(crate) async fn copy_project_impl(
        &self,
        request: CopyProjectRequest,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        let id = self.resolve_project_any(request.project_id).await?;
        let path = crate::normalize_project_path(&request.path)
            .map_err(|e| ErrorData::invalid_params(format!("invalid path: {}", e), None))?;
        let (molecule_type, project_kind) = {
            let pm = self.pm.read().await;
            let p = pm
                .get_project_by_id(&id)
                .ok_or_else(|| ErrorData::invalid_params("Project not found", None))?;
            (p.molecule_type.clone(), p.project_kind.clone())
        };
        let lower = path.to_ascii_lowercase();
        let native_ok = if project_kind == "msa" {
            lower.ends_with(".msa.fa") || lower.ends_with(".msa.fasta")
        } else if molecule_type == "protein" {
            lower.ends_with(".libregene.gpt")
        } else {
            lower.ends_with(".libregene.gbk")
        };
        if !native_ok {
            return Ok(Json(fail_envelope(
                &id,
                format!(
                    "copy_project requires a matching native suffix ({}); use save_file or convert_sequence for plain formats",
                    if project_kind == "msa" {
                        ".msa.fa/.msa.fasta"
                    } else if molecule_type == "protein" {
                        ".libregene.gpt"
                    } else {
                        ".libregene.gbk"
                    }
                ),
            )));
        }
        if path == id {
            return Ok(Json(fail_envelope(
                &id,
                "copy_project needs a new destination path; use save_file to save in place",
            )));
        }
        {
            let pm = self.pm.read().await;
            if pm.get_project_by_id(&path).is_some() {
                return Ok(Json(fail_envelope(
                    &id,
                    format!(
                        "{} is already open as a project; close it or choose another path",
                        path
                    ),
                )));
            }
        }
        if std::path::Path::new(&path).exists() && !request.overwrite.unwrap_or(false) {
            return Ok(Json(fail_envelope(
                &id,
                format!("{} already exists — pass overwrite: true to replace it, or choose a different path", path),
            )));
        }
        let saved = crate::do_save_file(&self.pm, id.clone(), path.clone(), false)
            .await
            .map_err(|e| ErrorData::internal_error(e, None))?;
        if let Some(err) = Self::payload_error(&saved) {
            return Ok(Json(fail_envelope(&id, err)));
        }
        let path_for_parse = path.clone();
        let parsed = tokio::task::spawn_blocking(move || -> Result<ProjectData, String> {
            let mut project =
                libregene_core::file_io::parse_file(std::path::Path::new(&path_for_parse))
                    .map_err(|e| e.to_string())?;
            if project.project_kind != "msa" {
                libregene_core::enzyme::recompute(&mut project);
                libregene_core::primer::recompute(&mut project);
                libregene_core::translate::refresh_feature_translations(&mut project);
            }
            Ok(project)
        })
        .await
        .map_err(|e| ErrorData::internal_error(format!("task join error: {}", e), None))?;
        let fresh = match parsed {
            Ok(p) => p,
            Err(e) => {
                return Ok(Json(fail_envelope(
                    &id,
                    format!("Copy written but reload failed: {}", e),
                )))
            }
        };
        let loaded = {
            let mut pm = self.pm.write().await;
            match pm.load(&path, fresh.clone()) {
                Ok(()) => {
                    pm.mark_clean(&path);
                    Ok(())
                }
                Err(e) => Err(e),
            }
        };
        if let Err(e) = loaded {
            return Ok(Json(fail_envelope(
                &id,
                format!(
                    "{} was written but could not be opened as a project: {}",
                    path, e
                ),
            )));
        }
        crate::prune_orphan_bindings(&self.pm, &self.agent_tabs, &self.workspace).await;
        crate::lock_agent_tab_for_project(&self.app_handle, &self.agent_tabs, &path).await;
        crate::broadcast_project_arcs(&self.app_handle, &self.pm, &self.agent_tabs, None).await;
        let hashes =
            libregene_core::utils::orientation_hashes(&fresh.sequence, &fresh.molecule_type);
        let mut v = ok_envelope(
            &path,
            format!("Copied {} to {} and opened it as a new project", id, path),
            None,
        );
        v["copiedFrom"] = serde_json::json!(id);
        v["path"] = serde_json::json!(path);
        v["length"] = serde_json::json!(fresh.length);
        v["unit"] = serde_json::json!(unit_for(&fresh.molecule_type));
        v["locked"] = serde_json::json!(true);
        insert_seq_hashes(&mut v, &hashes);
        Ok(Json(v))
    }
}
