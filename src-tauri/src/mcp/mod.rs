//! Embedded MCP (Model Context Protocol) server for LibreGene.
//!
//! Exposes tools over Streamable HTTP on `127.0.0.1:8766` so an external LLM
//! agent can operate the app like a real user. Mutations go through the same
//! shared cores as the Tauri commands (`crate::do_*`), so recompute, dirty
//! marking and `broadcast_project()` behave identically and the UI updates
//! live.
//!
//! ## Response envelope
//!
//! Every tool answers with one shape — see `support.rs` for the serializers:
//! `{ok, message, projectId?, unit?, text?, sequenceHash?, revCompHash?, ...}`
//! - `ok` — true on success, false when the domain rejected the request
//!   (bad range, unknown enzyme, failed guard, ...). A domain failure keeps
//!   the same keys plus diagnostics, so callers parse one shape either way.
//! - `message` — one-line human summary.
//! - `projectId` — the addressed project (omitted by `list_workspace`;
//!   per item in `convert_sequence`).
//! - `unit` — `bp` | `nt` | `aa`, present whenever lengths of a project
//!   molecule are reported.
//! - Structured arrays/objects are the primary result. `text` is an optional
//!   human-readable supplement (`includeText` on overview/region/update_features);
//!   `read_sequence` retains its coordinate-ruled window and `textBefore` is the
//!   pre-edit digest.
//! - `warnings` / `notes` — arrays of strings flagging something possibly
//!   wrong / informing, present only when non-empty.
//! - Only "the request cannot be executed at all" failures (unknown project,
//!   project not bound as an agent tab, DNA-only tool on another molecule
//!   type, internal errors) are MCP protocol errors instead.
//! - `convert_sequence` is a batch tool: its top-level `ok` means at least one
//!   item succeeded, and each item in `results[]` is its own mini-envelope
//!   whose `sequenceHash`/`revCompHash` hash the item's OUTPUT sequence
//!   (project mode with `apply: true` hashes the whole project after the
//!   edit, matching the change-detection semantics of the other tools).
//!
//! Naming: camelCase everywhere (inputs and outputs), 1-based inclusive
//! coordinates; spans are `start`/`end`, single coordinates `position`,
//! feature-relative offsets `offset`, lengths `...Length`, counts `...Count`,
//! detail lists `...Details`. Fractions (`identity`, `cai*`) are 0–1;
//! percentages (`gcPercent`) 0–100 with one decimal; `tm` is °C rounded to
//! 0.1.
//!
//! ## Sequence-change detection
//!
//! Every project-targeting tool response carries `sequenceHash`/`revCompHash`
//! — 7-hex hashes of the current biological sequence and its reverse
//! complement (case-insensitive, annotations/primers/whitespace ignored;
//! `revCompHash` is null for proteins). Comparing them across calls detects
//! any sequence edit; a project and its reverse-complemented file share one
//! (sequenceHash, revCompHash) pair. Text digests carry the same values as a
//! `SEQHASH:` header line.
//!
//! ## Coordinates
//!
//! This MCP layer is agent-facing, so all coordinates in tool inputs and
//! outputs are **1-based inclusive** (the GenBank convention); the internal
//! model and the shared `crate::do_*` cores stay **0-based inclusive**, and
//! this module converts at the boundary (`to1`/`from1`):
//! - internal inclusive [s, e] ↔ interface [s+1, e+1]
//! - a primer site's internal 0-based-EXCLUSIVE `template_end` equals the
//!   1-based inclusive end of the site, so its value crosses the boundary
//!   unchanged (only `template_start` shifts by one)
//! - an enzyme cut at internal 0-based index C (severing between bases C-1
//!   and C) is described as "between the 1-based bases C and C+1" and rendered
//!   `C^C+1` (`cut_notation`; a cut at the origin of a circular molecule is
//!   `len^1`)
//! - a pure insertion into `edit_sequence` before base N is `start=N,
//!   end=N-1`; ranges must not wrap
//! - circular sequences allow `start > end` to wrap the origin for reads
//!   (values are 1-based)

mod auth;
mod server;
mod support;
mod tools;
mod types;
pub(crate) mod workspace;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use rmcp::{
    handler::server::wrapper::{Json, Parameters},
    tool, tool_handler, tool_router, ErrorData, ServerHandler,
};
use tauri::{AppHandle, Emitter, Runtime};
use tokio::sync::RwLock;

use libregene_core::digest::{project_digest, DigestOptions};
use libregene_core::models::ProjectData;
use libregene_core::project::ProjectManager;

// Names mcp/tests.rs reaches through `use super::*;` (the test module globs
// this module's scope); some are not used by mod.rs itself.
#[allow(unused_imports)]
use libregene_core::digest::read_sequence;
#[allow(unused_imports)]
use libregene_core::models::{Enzyme, Feature, Primer, PrimerBindingSite};
#[allow(unused_imports)]
use rmcp::schemars;

pub(crate) use support::*;
#[allow(unused_imports)]
pub(crate) use tools::*;
pub(crate) use types::*;
pub(crate) use workspace::*;

// Public surface parity with the pre-split module: lib.rs names
// `mcp::McpServer`; `McpConfig` stays reachable at `crate::mcp::McpConfig`.
#[allow(unused_imports)]
pub use server::{McpConfig, McpServer, MAX_MCP_CONNECTIONS};

/// Loopback port for the embedded MCP server (settings toggle comes later).
pub const MCP_PORT: u16 = 8766;

// ---------------------------------------------------------------------------
// Server handler
// ---------------------------------------------------------------------------

pub struct LibreGeneMcp<R: Runtime> {
    app_handle: AppHandle<R>,
    pm: Arc<RwLock<ProjectManager>>,
    agent_tabs: crate::AgentTabs,
    workspace: Workspace,
}

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

fn next_id(prefix: &str) -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    let n = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}_{}_{}", prefix, millis, n)
}

impl<R: Runtime> LibreGeneMcp<R> {
    pub fn new(
        app_handle: AppHandle<R>,
        pm: Arc<RwLock<ProjectManager>>,
        agent_tabs: crate::AgentTabs,
        workspace: Workspace,
    ) -> Self {
        Self {
            app_handle,
            pm,
            agent_tabs,
            workspace,
        }
    }

    /// Resolving a project also re-locks any agent tab bound to it — the user
    /// may unlock the tab, but the next tool call on the project locks it
    /// again.
    async fn resolve_project_id(&self, project_id: String) -> Result<String, ErrorData> {
        crate::lock_agent_tab_for_project(&self.app_handle, &self.agent_tabs, &project_id).await;
        Ok(project_id)
    }

    /// Clone the project's data out of the lock (and re-lock its agent tab).
    async fn resolve_project(
        &self,
        project_id: String,
    ) -> Result<(String, ProjectData), ErrorData> {
        self.resolve_project_impl(project_id, false).await
    }

    /// Same as resolve_project but strips the enzyme list — the single
    /// heaviest field on large plasmids — from the clone. Only for tools
    /// that never render a digest or consult restriction sites.
    async fn resolve_project_light(
        &self,
        project_id: String,
    ) -> Result<(String, ProjectData), ErrorData> {
        self.resolve_project_impl(project_id, true).await
    }

    async fn resolve_project_impl(
        &self,
        project_id: String,
        strip_enzymes: bool,
    ) -> Result<(String, ProjectData), ErrorData> {
        let project = {
            let pm = self.pm.read().await;
            let p = pm.get_project_by_id(&project_id).cloned().ok_or_else(|| {
                ErrorData::invalid_params(format!("Project not found: {}", project_id), None)
            })?;
            if strip_enzymes {
                ProjectData {
                    derived: Default::default(),
                    ..p
                }
            } else {
                p
            }
        };
        crate::lock_agent_tab_for_project(&self.app_handle, &self.agent_tabs, &project_id).await;
        Ok((project_id, project))
    }

    /// Mutating tools may only operate on projects bound as MCP agent tabs,
    /// so the user's own projects stay untouched. Read-only tools are
    /// unrestricted; `open_project` performs the binding.
    async fn require_agent_tab(&self, project_id: &str) -> Result<(), ErrorData> {
        let at = self.agent_tabs.read().await;
        if at.contains_key(project_id) {
            return Ok(());
        }
        Err(ErrorData::invalid_params(
            format!(
                "Project '{}' is not bound as an MCP agent tab (it was opened by the user, not via MCP open_project). Mutating tools refuse to operate on projects the user opened — copy the file (e.g. bash `cp`) to a new path and open_project the copy.",
                project_id
            ),
            None,
        ))
    }

    /// Reuse the agent tab binding of an already-loaded project (re-locking
    /// it), or reject when the project is loaded but NOT bound — that means
    /// the user opened it, and their projects stay under user control.
    /// Shared by open_project's fast path and the lost-race path after its
    /// atomic check-and-load.
    async fn reuse_agent_tab_or_reject(
        &self,
        id: &str,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        // Emit agent-tab-lock only on an unlocked → locked transition
        // (same semantics as lock_agent_tab_for_project).
        enum Reuse {
            Relocked,
            AlreadyLocked,
            NotBound,
        }
        let reuse = {
            let mut at = self.agent_tabs.write().await;
            match at.get_mut(id) {
                Some(meta) if meta.locked => Reuse::AlreadyLocked,
                Some(meta) => {
                    meta.locked = true;
                    Reuse::Relocked
                }
                None => Reuse::NotBound,
            }
        };
        match reuse {
            Reuse::Relocked | Reuse::AlreadyLocked => {
                if matches!(reuse, Reuse::Relocked) {
                    let _ = self.app_handle.emit(
                        "agent-tab-lock",
                        serde_json::json!({ "projectId": id, "locked": true }),
                    );
                }
                let mut v = serde_json::json!({
                    "ok": true,
                    "message": format!("Project '{}' is already open and bound as your agent tab (re-locked)", id),
                    "projectId": id,
                    "locked": true,
                    "reused": true,
                });
                let unit = {
                    let pm = self.pm.read().await;
                    pm.get_project_by_id(id)
                        .map(|p| support::unit_for(&p.molecule_type))
                };
                if let Some(u) = unit {
                    v["unit"] = serde_json::json!(u);
                }
                if let Some(h) = self.project_seq_hashes(id).await {
                    insert_seq_hashes(&mut v, &h);
                }
                Ok(Json(v))
            }
            Reuse::NotBound => Err(ErrorData::invalid_params(
                format!(
                    "Project '{}' is already open and was NOT opened via MCP open_project (it was opened by the user). To work on a copy, copy the file with bash `cp` to a new path and open_project the copy.",
                    id
                ),
                None,
            )),
        }
    }

    async fn project_summary(&self, project_id: &str) -> Option<String> {
        let pm = self.pm.read().await;
        let p = pm.get_project_by_id(project_id)?;
        let unit = support::unit_for(&p.molecule_type);
        let desc = format!("{} {} {}", p.length, unit, p.topology);
        let label = if !p.name.is_empty() {
            p.name.clone()
        } else {
            std::path::Path::new(project_id)
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default()
        };
        Some(if label.is_empty() {
            desc
        } else {
            format!("{}: {}", label, desc)
        })
    }

    /// (sequenceHash, revCompHash) of the project's CURRENT in-memory
    /// sequence, re-read from pm — call after a mutation so the hash reflects
    /// the edit. Never call while holding a pm guard (lock recursion).
    async fn project_seq_hashes(&self, project_id: &str) -> Option<(String, Option<String>)> {
        let pm = self.pm.read().await;
        pm.get_project_by_id(project_id)
            .map(|p| libregene_core::utils::orientation_hashes(&p.sequence, &p.molecule_type))
    }

    /// Resolve the project and reject non-DNA projects for DNA-only tools.
    async fn require_dna_project(&self, project_id: String) -> Result<String, ErrorData> {
        let (id, project) = self.resolve_project_light(project_id).await?;
        if !project.is_dna() {
            return Err(ErrorData::invalid_params(
                format!(
                    "This tool only supports DNA projects; project '{}' is a {} project",
                    id, project.molecule_type
                ),
                None,
            ));
        }
        Ok(id)
    }

    /// Text digest of `region` (internal 0-based inclusive, may wrap on
    /// circular) or the whole project when `None`. `compact` collapses the
    /// enzyme cut list into a count line (mutation tools use it to keep
    /// the response `text` small). `alignment_columns` additionally emits the
    /// per-read ALIGNMENT VIEW column block (add_alignment's deliverable);
    /// other callers get the structured ALIGNMENT DIFFS lines only.
    /// Rendered coordinates are 1-based inclusive.
    /// The project is cloned out of the lock and rendered on a blocking
    /// thread — rendering the enzyme list needs the full project, and
    /// holding the pm read lock across it would starve UI edits (writers).
    async fn digest_region(
        &self,
        project_id: &str,
        region: Option<(i64, i64)>,
        compact: bool,
        alignment_columns: bool,
    ) -> Option<String> {
        let project = {
            let pm = self.pm.read().await;
            pm.get_project_by_id(project_id).cloned()?
        };
        let opts = DigestOptions {
            compact_enzymes: compact,
            include_alignment_view: alignment_columns,
            ..DigestOptions::default()
        };
        tokio::task::spawn_blocking(move || project_digest(&project, &opts, region).ok())
            .await
            .ok()
            .flatten()
    }

    /// Text digest of the region around a feature (looked up by id); compact
    /// enzyme rendering (only mutation tools call this).
    async fn digest_feature_region(&self, project_id: &str, feature_id: &str) -> Option<String> {
        let (project, s, e) = {
            let pm = self.pm.read().await;
            let project = pm.get_project_by_id(project_id)?;
            let f = project.features.iter().find(|f| f.id == feature_id)?;
            // Clamp the +/-5 context window with saturating arithmetic so a
            // feature near an end (or a maliciously huge coordinate that slipped
            // past validation) can't underflow/overflow and panic the process.
            // A wrapping feature (start > end) yields s > e, which
            // project_digest interprets as an origin-wrapping region window
            // on circular projects — the intended span.
            let last = project.length.saturating_sub(1);
            let s = f.start.saturating_sub(5).min(last);
            let e = (f.end.saturating_add(5)).min(last);
            (project.clone(), s, e)
        };
        let opts = DigestOptions {
            compact_enzymes: true,
            ..DigestOptions::default()
        };
        tokio::task::spawn_blocking(move || project_digest(&project, &opts, Some((s, e))).ok())
            .await
            .ok()
            .flatten()
    }

    /// A `{"error": ...}` payload from a shared core means a tool-level failure.
    fn payload_error(payload: &serde_json::Value) -> Option<String> {
        payload
            .get("error")
            .and_then(|v| v.as_str())
            .map(String::from)
    }
}

#[tool_router]
impl<R: Runtime> LibreGeneMcp<R> {
    /// List the workspace: the open projects (implicit workspace members) plus
    /// the staged fragments added with add_to_workspace.
    ///
    /// Returns {ok, message, projects: [{id, name, length, topology, moleculeType,
    /// unit, dirty, sequenceHash, revCompHash}], activeId, workspace: [{id, name,
    /// length, moleculeType, unit, featureCount, source, temporary, sequenceHash,
    /// revCompHash}]}. The id of a file-backed project is its path; every other
    /// tool addresses a project by that id. `activeId` is the project the USER is
    /// viewing — informational only; avoid mutating it while other agents work in
    /// parallel. Workspace entries are session-scoped and agent-only (the user
    /// never sees them); the sequenceHash/revCompHash pair of any entry or open
    /// project can be passed as the `hash` input of sequence-taking tools — a
    /// swapped "revCompHash/sequenceHash" pair means the entry's reverse
    /// complement (annotations flip with it).
    #[tool]
    async fn list_workspace(&self) -> Result<Json<serde_json::Value>, ErrorData> {
        self.list_workspace_impl().await
    }

    /// Stage a fragment of a project in the session workspace (read-only on the
    /// project — it does NOT need to be your agent tab), keeping the annotations
    /// that overlap the fragment (features/primers rebased to the fragment
    /// coordinates). Returns {ok, message, projectId, unit, added: [entry],
    /// workspaceCount, sequenceHash, revCompHash}; each `added` entry has the
    /// list_workspace workspace shape, and its hash pair is the handle every
    /// sequence-taking tool accepts as `hash`.
    ///
    /// Exactly one selector:
    /// - `featureId`: the feature's sequence, segments joined 5'->3'
    ///   (reverse-complemented for a minus-strand DNA feature).
    /// - `start` + `end`: 1-based inclusive; start > end wraps the origin on
    ///   circular sequences.
    /// - `enzymes` (DNA projects only): one enzyme name that cuts EXACTLY twice
    ///   (linear → the middle fragment; circular → BOTH fragments), or two names
    ///   that each cut EXACTLY once → the fragment between the two cuts. Every
    ///   enzyme-selected fragment is ALWAYS the (+)-strand sequence between the
    ///   cut points — never reverse-complemented, no matter which enzyme is
    ///   named first (a cut at N severs the DNA between 1-based bases N and N+1,
    ///   so the fragment starts right after the upstream cut and ends at the
    ///   downstream cut). On circular templates the two cuts bound two (+)-strand
    ///   arcs and the name order picks one: first enzyme's cut → second's.
    ///   Unknown names and wrong site counts fail with ok:false and diagnostics.
    ///
    /// `name` overrides the default fragment name (single-fragment calls only).
    /// Workspace items are temporary: they live in memory and are removed when
    /// their source project closes (closing the main window removes them all).
    #[tool]
    async fn add_to_workspace(
        &self,
        Parameters(request): Parameters<AddToWorkspaceRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.add_to_workspace_impl(request).await
    }

    /// STRUCTURED whole-project overview; no text dump by default. Returns {ok,
    /// message, projectId, unit, project: {name, length, topology, moleculeType,
    /// roi?}, featureCount, features: [feature], primerCount, primers: [primer],
    /// enzymeCount, enzymes?: [{name, siteCount}], alignmentCount,
    /// alignments: [alignmentSummary], methylation?, sequenceHash, revCompHash,
    /// text?}. Features and all coordinates are 1-based inclusive. In every
    /// feature, `translation` is LibreGene's authoritative DNA-derived sequence;
    /// optional `sourceTranslation` is the imported qualifier for REFERENCE ONLY
    /// and is never used. GenBank output omits translation qualifiers. `featureFilter`
    /// keeps features by name (case-insensitive substring) or exact ftype;
    /// `maxFeatures` caps the returned array while featureCount reports all matches.
    /// Primers include sequence and binding sites; alignment summaries include
    /// the saved algorithm, coverage and whole-read difference counts, not read
    /// sequences. Indel counts are base counts, not numbers of indel runs. `includeEnzymes`
    /// defaults to false and controls both the enzymes array and the optional text's
    /// enzyme section. enzymeCount always counts all cutters; featureFilter never
    /// filters enzymes. Use find_restriction_sites for selected enzymes/full geometry.
    ///
    /// `includeText: true` adds the human-readable digest, including translation
    /// warnings, shared read mismatches and auto-annotated common features. The
    /// optional text is a supplement, not the machine-readable result.
    #[tool]
    async fn get_project_overview(
        &self,
        Parameters(request): Parameters<OverviewRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.get_project_overview_impl(request).await
    }

    /// STRUCTURED view of one region; no text dump by default. Coordinates are
    /// 1-based inclusive; on circular sequences `start > end` wraps the origin.
    /// Returns {ok, message, projectId, unit, region, featureCount, features,
    /// primerCount, primers, restrictionSiteCount, restrictionSites?, alignmentCount,
    /// alignments, sequenceHash, revCompHash, text?}. `featureFilter`/`maxFeatures`
    /// filter the feature array. `enzymes` filters restriction sites by name.
    /// `includeEnzymes` defaults to false; restrictionSiteCount is always present.
    /// When enabled, each site groups isoschizomers. `compact: true` (default)
    /// returns only enzymes/enzymeCount/recStart/recEnd; false adds recSeq, strand,
    /// cuts and the other cut-geometry fields.
    ///
    /// Each overlapping alignment has structured mismatch/deletion/insertion
    /// details filtered to the window plus whole-read counts and in-window counts.
    /// `includeText: true` adds the human-readable digest. Its enzyme section is
    /// present only with `includeEnzymes: true`; then `compact` selects one count
    /// line (true) or detailed grouped sites (false).
    /// `showAlignmentColumns: true` implies includeText and adds the ALIGNMENT VIEW
    /// block (template, match mask and read rows, capped at 500 covered bp).
    #[tool]
    async fn get_region_view(
        &self,
        Parameters(request): Parameters<RegionRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.get_region_view_impl(request).await
    }

    /// Render the project's plasmid/feature map using the desktop Map view's
    /// circular/linear geometry, arrows, colors and labels. READ-ONLY; no agent-tab
    /// binding is required. `view` optionally overrides topology; `includeLabels`
    /// defaults to true. Output is ALWAYS JPG; optional `format` accepts "jpg"
    /// (default) or "jpeg". SVG output is not supported.
    ///
    /// Prefer `outputPath` (.jpg/.jpeg): the file is written atomically and its
    /// content is not echoed. Existing files require `overwrite: true`. Without
    /// outputPath, JPG is Base64 in `jpg`. Returns {ok, message, projectId, unit,
    /// view, width, height, featureCount, format, mimeType, path?, bytesWritten?,
    /// jpg?, sequenceHash, revCompHash}.
    #[tool]
    async fn render_map(
        &self,
        Parameters(request): Parameters<RenderMapRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.render_map_impl(request).await
    }

    /// Read bases or resolve a coordinate — INSPECTION only: to move a sequence
    /// between tools, export it to a file with save_file's `region` or stage it
    /// with add_to_workspace and pass its `hash` — never retype bases.
    ///
    /// WINDOW MODE — `start` + `end` (1-based inclusive; start > end wraps the
    /// origin on circular sequences; at most 10000 bp). Returns {ok, message,
    /// projectId, unit, mode: "window", start, end, length, sequence, text,
    /// startContext, endContext, sequenceHash, revCompHash}: `sequence` is the
    /// uppercase bases, `text` the same window with a coordinate ruler, and each
    /// context describes the window's first/last base (containing features with
    /// their feature-relative offset, plus codon and amino-acid hits inside
    /// CDS/mRNA features).
    ///
    /// COORDINATE MODE — exactly one of `position` (absolute template position),
    /// `featureId` + `featureOffset` (1-based along the feature's own 5'->3'
    /// direction), or `featureId` + `aaPosition` (1-based inside a CDS/mRNA,
    /// counting the initiator Met as 1 — literature numbering that skips the Met is
    /// this value minus 1, and the response echoes it as `codonIndex`). Returns
    /// {ok, message, projectId, unit, mode, input, position, base,
    /// codonPositions?, features, translations, start, end, length, sequence,
    /// text, sequenceHash, revCompHash}; `sequence`/`text` cover `flank` bases on
    /// each side of the resolved position (default 30, clamped).
    #[tool]
    async fn read_sequence(
        &self,
        Parameters(request): Parameters<SequenceRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.read_sequence_impl(request).await
    }

    /// List restriction-enzyme sites on a DNA project. `enzymes` = names to report
    /// (case-insensitive); omit it for every enzyme with a site. Requested names may
    /// be cutting (normal entry), known but site-less (empty `sites` + a `note`), or
    /// unknown — unknown names never fail the call: they appear under
    /// `unknownEnzymes` with `similar` suggestions while the known names still
    /// answer. For grouped sites in a window use get_region_view with
    /// `includeEnzymes: true` and `compact: false`; add `includeText: true` only
    /// when the human-readable list is also needed.
    ///
    /// Returns {ok, message, projectId, unit, enzymeCount, enzymes: [{name,
    /// siteCount, sites: [site], note?}], unknownEnzymes?, sequenceHash,
    /// revCompHash}, with site = {recStart, recEnd, recSeq, strand, cuts:
    /// [{topCutIndex, botCutIndex}], unique, methylationBlocked,
    /// hasCutsOutsideRecognitionSite, note?}.
    /// recStart/recEnd are 1-based inclusive (recStart > recEnd when the
    /// recognition sequence spans the circular origin). A cut at topCutIndex N
    /// severs the DNA between the 1-based bases N and N+1, so the upstream fragment
    /// ends at N and the downstream fragment starts at N+1 — use this to model
    /// ligation junctions. For type IIS enzymes the cut lies outside the
    /// recognition sequence (`hasCutsOutsideRecognitionSite`), so the site survives
    /// on the upstream fragment.
    #[tool]
    async fn find_restriction_sites(
        &self,
        Parameters(request): Parameters<FindRestrictionSitesRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.find_restriction_sites_impl(request).await
    }

    /// Test primers against a DNA project's template WITHOUT persisting them
    /// (read-only). `primers` = [{name, type ("fwd"|"rev"), seq|hash}]: sequences
    /// are short, so plain text `seq`; each primer may instead pass a workspace
    /// `hash` — exactly one of seq/hash. `binds: true` means the 3' anneal core
    /// matched; a 5' tail may still mismatch. Tm/annealLength describe the ACTUAL
    /// contiguous 3' match, so a tailed primer can report a higher value than
    /// design_primers did. (The project's STORED primers are listed in
    /// get_project_overview's PRIMERS section.)
    ///
    /// Returns {ok, message, projectId, unit, primerCount, primers: [primer],
    /// amplicon?, sequenceHash, revCompHash} with primer = {name, type, length,
    /// binds, bindingSiteCount, site, sites}. Sites are best-first (Tm
    /// descending), empty when the primer does not bind, in the shape shared
    /// with add_primer: {strand, templateStart, templateEnd, tm, annealLength,
    /// tailLength, alignedTemplate, matchMask} — templateStart/templateEnd
    /// 1-based inclusive; read `alignedTemplate`/`matchMask` to see exactly
    /// which primer bases pair. When exactly one fwd and one rev primer are
    /// tested and both bind, the response carries `amplicon` {forwardStart,
    /// reverseEnd, length, templateSpanLength, forwardTailLength,
    /// reverseTailLength, note}. `length` is the full physical PCR product,
    /// including unannealed 5' tails; templateSpanLength excludes them.
    #[tool]
    async fn test_primers(
        &self,
        Parameters(request): Parameters<TestPrimersRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.test_primers_impl(request).await
    }

    // -----------------------------------------------------------------------
    // Mutations
    // -----------------------------------------------------------------------

    /// Open a sequence file, load it as a project AND bind it as your agent tab in
    /// one step (the project id IS the file path). This is the entry point for every
    /// sequence that already exists as a file — do not paste file contents into
    /// other tools. The bound project stays in the sidebar marked as an agent tab
    /// and LOCKED against user input; every later tool call on it re-locks it.
    ///
    /// A fresh open returns {ok, message, projectId, unit, locked, text,
    /// sequenceHash, revCompHash} with `text` = the compact overview digest. A path
    /// already bound to you is re-locked and returns {..., locked: true, reused:
    /// true} without `text`. A path the USER opened is refused: copy the file with
    /// bash `cp` and open the copy. Mutating tools refuse every project that is not
    /// bound as an agent tab.
    #[tool]
    async fn open_project(
        &self,
        Parameters(request): Parameters<OpenProjectRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.open_project_impl(request).await
    }

    /// Write a project to disk — the reverse of open_project. Whole-project
    /// paths must use the native LibreGene suffix: .libregene.gbk (DNA/RNA) or
    /// .libregene.gpt (protein), matching the molecule type; legacy paths are
    /// rejected rather than silently rewritten. Region exports accept plain
    /// .gbk/.gb/.genbank (DNA/RNA) or .gpt (protein), as does convert_sequence.
    /// Output is deliberately limited to OPEN, PLAINTEXT formats: proprietary
    /// SnapGene .dna/.rna/.prot files are read-only and are never written.
    /// FASTA or bare-text output is not offered here (use convert_sequence's
    /// `outputPath` for that instead).
    ///
    /// Whole project (no `region`): sequence + features go through the normal
    /// serializer. Saving over the project's own source marks it clean; writing
    /// to another path is an export and preserves its dirty state. Returns {ok, message,
    /// projectId, unit, path, length, bytesWritten, text, sequenceHash,
    /// revCompHash}.
    ///
    /// `region`: export one subsequence — the recommended way to create a new file
    /// from a known region of an open project (never retype a sequence into another
    /// tool). Exactly one selector:
    /// - `start` + `end`: 1-based inclusive; wraps the origin on circular sequences.
    /// - `featureId`: the feature's sequence, segments joined 5'->3' (reverse-
    /// complemented for a minus-strand DNA feature), overlapping annotations
    /// carried along.
    /// - `cut1` + `cut2`: the fragment between two cuts; a cut at N severs the DNA
    /// between the 1-based bases N and N+1. The export is ALWAYS the (+)-strand
    /// sequence between the cuts — on circular templates the arc runs from cut1
    /// to cut2 along the (+) strand (swap them for the other arc). Take the
    /// positions from find_restriction_sites (`topCutIndex`) or test_primers'
    /// `amplicon` instead of deriving them by hand.
    /// Exports are always linear, include every overlapping feature (clipped) and
    /// primer, do NOT mark the project clean, and return {ok, message, projectId,
    /// unit, path, length, bytesWritten, primerCount, primers?, text,
    /// sequenceHash, revCompHash}; the exported sequence itself is not echoed.
    /// Invalid selectors (conflicting/missing fields, unknown feature, cut
    /// outside the sequence) answer with ok:false and diagnostics.
    ///
    /// `overwrite: true` is required when `path` already exists, unless it is the
    /// project's own source path for a whole-project save (a region export over the
    /// source path needs it too).
    #[tool]
    async fn save_file(
        &self,
        Parameters(request): Parameters<SaveFileRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.save_file_impl(request).await
    }

    /// Replace sequence [start..end] (1-based inclusive) with a replacement; an
    /// empty replacement deletes. A pure insertion before base N is `start: N,
    /// end: N-1`; ranges must not wrap.
    ///
    /// Give the replacement as `replacementPath` (PREFERRED — a file cannot be
    /// mistyped, and its features/primers travel with the sequence: clipped to the
    /// inserted span, rebased, strand-flipped when `strand` is "-"), as
    /// `replacementHash` (a workspace hash "fwd7" or "fwd7/rev7" from
    /// list_workspace — a swapped pair inserts the entry's reverse complement with
    /// its annotations flipped, and combines with `strand: "-"` as an XOR), or as
    /// short plain text in `replacement`. `strand: "-"` reverse-complements the
    /// replacement (DNA projects only). `expectedOld` guards the edit: on mismatch
    /// the failure carries the authoritative `currentContent` (copy it as
    /// `expectedOld` and retry; there are no other diagnostics).
    ///
    /// Enzymes, primer sites, translations AND stored read alignments are
    /// recomputed, so alignment data read earlier may be superseded.
    /// Returns {ok, message, projectId, unit, oldLength, newLength,
    /// contextBefore?, contextAfter?, removedFeatures, clippedFeatures,
    /// transferredFeatures?, transferredPrimers?, notes?, textBefore?, text,
    /// sequenceHash, revCompHash}: contexts are {start, end, sequence} 1-based
    /// spans; each removedFeature is {name, ftype, start, end, segments?} and
    /// each clippedFeature {name, ftype, before, after, beforeSegments?,
    /// afterSegments?} with 1-based inclusive coordinates; equal-length
    /// replacements keep every feature at its coordinates (safe for point
    /// mutations and case normalization), unless the replacement itself
    /// carries annotations (replacementPath/replacementHash) — then features
    /// fully covered by the replaced span are superseded by the transferred
    /// ones and reported in removedFeatures; U<->T normalization is reported
    /// in `notes`.
    #[tool]
    async fn edit_sequence(
        &self,
        Parameters(request): Parameters<EditSequenceRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.edit_sequence_impl(request).await
    }

    /// Create, update and delete features in ONE ATOMIC BATCH (coordinates 1-based
    /// inclusive). `operations` contains 1-256 entries, applied in array order:
    /// - {action: "create", name, ftype, start+end|segments, strand?, color?, notes?}
    /// - {action: "update", featureId, ...one or more editable fields}
    /// - {action: "delete", featureId}
    /// Create requires non-empty name/ftype and a span. Update accepts name, ftype,
    /// color, strand, start+end, segments and notes (empty notes clears them); span
    /// replacement leaves strand unchanged unless explicitly supplied. `segments`
    /// is [{start, end}] in 5'->3' encoding order, ascending starts, with a
    /// cross-origin feature leading with its tail, and is mutually exclusive with
    /// start/end. Strand is ".", "+" or "-" (create default "+"). Delete takes no
    /// other fields.
    ///
    /// ALL operations are validated against the live project before one commit:
    /// any failure returns ok:false with failedOperation {index, action, featureId}
    /// and leaves the project completely unchanged. The response contains only the
    /// affected features, not the full project feature list:
    /// {ok, message, projectId, unit, operationCount, createdCount, updatedCount,
    /// deletedCount, results: [{index, action, featureId, feature}], text?,
    /// sequenceHash, revCompHash}. Feature objects have 1-based coordinates.
    /// `includeText: true` adds a digest around the first affected feature; text is
    /// omitted by default. Feature ids persist across GenBank save/reopen.
    #[tool]
    async fn update_features(
        &self,
        Parameters(request): Parameters<UpdateFeaturesRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.update_features_impl(request).await
    }

    /// Add a primer to a DNA project and recompute its binding sites. Sequences are
    /// short (~20-60 nt), so `seq` is plain text; alternatively pass `hash` (a
    /// workspace hash, see list_workspace). Exactly one of `seq`/`hash`.
    /// `name` must be unique across the
    /// project's primers AND features (rename with a "-F"/"-R" suffix if taken).
    ///
    /// Returns {ok, message, projectId, unit, primerId, name, type, seq, length,
    /// bindingSiteCount, sites: [site], text, sequenceHash, revCompHash}; the site
    /// shape is the shared one (see test_primers) — sites best-first, empty when
    /// the primer does not bind.
    #[tool]
    async fn add_primer(
        &self,
        Parameters(request): Parameters<AddPrimerRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.add_primer_impl(request).await
    }

    /// Align a read against the project template and APPEND it as a new alignment
    /// (ids aln-1, aln-2, ...; existing alignments are never touched).
    ///
    /// Give exactly one of `path` (PREFERRED: .gbk/.gb/.genbank, .dna/.rna/.prot,
    /// .gpt, .fa/.fasta, .ab1 — for .ab1 the basecalled sequence is used), `seq`
    /// (short hand-authored reads only) or `hash` (a workspace hash, sequence only
    /// — see list_workspace). `algorithm`: "snapgene" (default; fast seed-chain
    /// plus local SW refinement for large indels and circular reads), "blast",
    /// or "smith-waterman" (single local block plus at most one flank).
    ///
    /// `region` or `featureId` (+`flank`) focus the response on a window: the detail
    /// lists are filtered to it, `window` reports the in-window counts, and
    /// `orientedSequence` is omitted. `compact: true` drops `orientedSequence` and
    /// `text` entirely.
    ///
    /// Returns {ok, message, projectId, unit, significant, alignmentId, name,
    /// identity, strand, algorithm, segmentCount, alignedLength, readLength,
    /// mismatchCount, insertionCount, deletionCount, mismatchDetails, deletionDetails,
    /// insertionDetails, coverage, orientedSequence?, window?,
    /// notes?, alignments, text, sequenceHash, revCompHash}.
    /// `identity` is a 0-1 fraction; `alignedLength` is the covered template span
    /// while `readLength` is the read's own length; the mismatch/insertion/deletion
    /// counts describe the WHOLE read and are BASE counts (each indel run
    /// contributes its length, not 1). An insertion sits between bases `position`
    /// and `position+1`; `orientedSequence` is the full read oriented to the
    /// template (rev-comp'd when strand is "-"); every `alignments` entry has the
    /// same shape, older reads stats-only. No significant hit returns {ok: false,
    /// significant: false} with the reason (identity < 0.60 or span < 50 bp).
    #[tool]
    async fn add_alignment(
        &self,
        Parameters(request): Parameters<AddAlignmentRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.add_alignment_impl(request).await
    }

    // -----------------------------------------------------------------------
    // Analysis
    // -----------------------------------------------------------------------

    /// Find open reading frames (ATG->stop, both strands, all frames) on a DNA
    /// project. `minAa` defaults to 75.
    ///
    /// READ-ONLY: returns {ok, message, projectId, unit, minAa, orfCount,
    /// orfs: [feature], sequenceHash, revCompHash} with 1-based inclusive
    /// coordinates (feature shape as in get_project_overview/update_features).
    /// To annotate selected ORFs, pass their name/ftype/coordinates/strand as
    /// create operations to update_features; this tool never writes features.
    #[tool]
    async fn find_orfs(
        &self,
        Parameters(request): Parameters<FindOrfsRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.find_orfs_impl(request).await
    }

    /// Design primer candidates against a DNA project. `mode`:
    /// - "amplify": primes across `seg`; the product's top strand IS seg's template
    /// top strand, so Fwd/Rev follow the TEMPLATE, not any feature's coding
    /// strand (`cdsOverlaps` maps them onto overlapping CDS features — for a
    /// minus-strand CDS, Fwd sits at its 3' end). `fwdEnzyme`/`revEnzyme` append a
    /// 5' tail of `protectBases` (default 3) GC bases + the recognition site;
    /// `internalSites` warns when that site also occurs inside the product.
    /// - "oepcr": two fragments (`seg`, `seg2`) joined through `overlapLen`
    /// (default 20).
    /// - "mutagenesis": `mutSeq` is the desired PLUS-strand content of `seg` (same
    /// length, at most 3 differing bases) — for a minus-strand CDS, reverse-
    /// complement the intended coding-strand edit yourself, then confirm
    /// `mutation.cds.aaAfter` is the residue you intended. Primer length is
    /// roughly seg length + 2 × `armLen` (default 20), so keep `seg` tight around
    /// the edited codon(s). Amino-acid positions count the initiator Met as 1
    /// (literature numbering that skips it = minus 1).
    ///
    /// Returns {ok, message, projectId, unit, mode, groups: [{name, type,
    /// recommendedIndex, candidates: [{id (unique within its group), recommended,
    /// seq, tail, tailLength, annealLength, tm, gcPercent, designedAnnealLength?,
    /// designedTm?}]}],
    /// mutation?, internalSites?, internalSiteCount?, product?, cdsOverlaps?,
    /// warnings?, notes?, sequenceHash, revCompHash} (parameters that only apply
    /// to another mode are reported in `notes` instead of being silently
    /// dropped). Use the candidate with `recommended: true` (or
    /// `recommendedIndex`) — `annealLength`/`tm` describe the ACTUAL contiguous
    /// 3' match, `designedAnnealLength`/`designedTm` the designed core before
    /// 3'-end unification. In amplify mode `product` = {start, end, length,
    /// templateSpanLength, forwardTailLength, reverseTailLength} (coordinates
    /// 1-based inclusive): `length` is the full physical product including the
    /// requested 5' tails, while templateSpanLength is seg alone. The product's
    /// top strand is the template top strand over seg; `cdsOverlaps[].strand`
    /// maps overlapping CDS features onto it.
    #[tool]
    async fn design_primers(
        &self,
        Parameters(request): Parameters<DesignPrimersRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.design_primers_impl(request).await
    }

    /// Convert sequences between molecule types, with codon optimization.
    /// BATCH: `items` holds 1-64 independent conversions; failures stay in their
    /// slots. A single conversion may use top-level item fields.
    ///
    /// Matrix (`from`/`to` = "dna" | "rna" | "protein"):
    /// - dna<->rna: T<->U conversion (optional `revComp`).
    /// - dna/rna -> protein: translation, frame 0 (a trailing partial codon is
    /// dropped).
    /// - protein -> dna/rna: reverse translation with codon optimization
    ///   (`species` required — one of the built-in keys {species}; `method` =
    ///   use_best_codon | match_codon_usage | harmonize_rca).
    /// A protein without a trailing '*' yields DNA without a stop codon — see the
    /// item's `notes`.
    /// - dna -> dna: codon optimization when `species`/optimizer parameters are
    /// given, else passthrough; `revComp` reverse-complements.
    /// - protein -> protein and `revComp` with a protein side: rejected.
    /// Defaults: `from` = file molecule type (`inputPath`) or dna; `to` = dna for
    /// protein input, else `from`.
    ///
    /// Exactly one input per item:
    /// - `projectId` + `featureId` (DNA projects, dna->dna optimization ONLY):
    /// optimize a CDS/mRNA feature; `apply: true` writes it back through the same
    /// recompute path as edit_sequence, `false` (default) previews.
    /// - `inputPath` (PREFERRED for real sequences): .gbk/.gb/.genbank/.dna/.rna/
    /// .fasta/.fa/.ab1 nucleotide, .gpt/.prot/.faa protein. A `.prot` that is not
    /// a binary SnapGene document and a `.fa/.fasta` with an explicit
    /// `from: "protein"` are read as plain-text protein (raw sequence or FASTA);
    /// `featureId` selects a DNA file's CDS/mRNA for dna→dna in-place optimization
    /// (`species` required) or dna→protein translation; other conversion directions
    /// use the whole file and reject `featureId`.
    /// - `hash`: a workspace entry hash ("fwd7" or "fwd7/rev7" — swapped order =
    ///   reverse complement); `from` defaults to the entry's molecule type.
    /// - `sequence`: short hand-authored text only.
    ///
    /// `outputPath` (sequence/inputPath modes) writes .gbk/.gb/.genbank, .gpt, or
    /// headerless .fa/.fasta/.txt (`overwrite: true` if existing). Only OPEN
    /// PLAINTEXT outputs are supported: .dna/.rna/.prot are read-only; write protein
    /// sequences as .fa, not .faa. Prefer files over the echoed `sequence`.
    ///
    /// Returns {ok, message, resultCount, okCount, failedCount, results: [{index,
    /// ok, from, to, unit, message, sequence?, length?, path?, projectId?, text?,
    /// notes?, aa?, codonCount?, newCodons?, caiBefore?, caiAfter?,
    /// gcPercentBefore?, gcPercentAfter?, repairs?, repairCount?, unresolved?,
    /// method?, species?, sequenceHash?, revCompHash?}]}. Top-level `ok` means at
    /// least one item succeeded; failed items carry only {index, ok: false,
    /// message}. Per item, `unit` and `length` describe the OUTPUT sequence, and
    /// `sequenceHash`/`revCompHash` hash that output — except project mode with
    /// `apply: true`, where they hash the whole project sequence after the edit
    /// (the same change-detection semantics as every other tool).
    /// `repairs[].codonIndex` is 1-based and `unresolved` entries are
    /// "<reason> <start>..<end>" with 1-based inclusive base offsets.
    #[tool]
    async fn convert_sequence(
        &self,
        Parameters(request): Parameters<ConvertSequenceRequest>,
    ) -> Result<Json<serde_json::Value>, ErrorData> {
        self.convert_sequence_impl(request).await
    }
}

/// Splice the core's built-in codon-usage species keys into every tool
/// description carrying the `{species}` placeholder, so the authoritative list
/// (and only it) reaches the client — no dedicated list_species tool, and no
/// hand-maintained copy that can go stale.
pub(crate) fn splice_species_keys(tools: &mut [rmcp::model::Tool]) {
    let species = libregene_core::codon::list_species().join(", ");
    for tool in tools.iter_mut() {
        if let Some(desc) = &mut tool.description {
            if desc.contains("{species}") {
                *desc = std::borrow::Cow::Owned(desc.replace("{species}", &species));
            }
        }
    }
}

#[tool_handler(
    name = "LibreGene",
    instructions = "LibreGene is a plasmid editor; you drive the open project like a user. AGENT TABS: open_project loads a sequence file AND binds it as your agent tab in one step (locked against user input; every call on it re-locks it). Mutating tools refuse any project you did not open — if a path is already open but not bound, it belongs to the user: copy the file with bash `cp` to a new path and open the copy. A path already bound to you is reused (locked, reused: true). RESPONSES: every tool returns {ok, message, projectId?, unit?, text?, sequenceHash?, revCompHash?, ...}; ok:false is a domain rejection with the same keys plus diagnostics, while unknown-project / not-an-agent-tab / wrong-molecule-type / internal failures come back as MCP errors. Coordinates are 1-based inclusive everywhere; compare sequenceHash/revCompHash across calls to detect sequence changes. STRUCTURED RESULTS: get_project_overview/get_region_view return arrays/objects by default (features, primers, restriction sites and alignments), and update_features returns only affected features; pass includeText:true only when a human-readable digest is also needed. Feature create/update/delete operations all use update_features as one atomic batch. FEATURE TRANSLATIONS: feature.translation is always computed by LibreGene from current DNA and is authoritative; sourceTranslation is only the imported annotation qualifier for reference, and translation qualifiers are not written to GenBank. OUTPUT FORMATS: writes are intentionally limited to open plaintext formats; SnapGene .dna/.rna/.prot are read-only. NATIVE SAVES: whole-project save_file paths must end in .libregene.gbk (DNA/RNA) or .libregene.gpt (protein); plain .gbk/.gb/.genbank/.gpt remain available for region exports and convert_sequence. FILE-FIRST I/O: whenever a sequence exists as a file (or can be written to one), pass the path — open_project, edit_sequence's replacementPath, add_alignment's path, convert_sequence's inputPath/outputPath, render_map's outputPath, save_file's `region` export — instead of pasting sequence text; plain-text sequence parameters are only for short hand-authored input (primers ~20-60 nt, point mutations, short inserts). read_sequence is for inspecting bases, not for moving sequences between tools. list_workspace's activeId is the project the user is viewing (informational) — avoid it when several agents work in parallel, and prefer one working copy per agent. WORKSPACE: add_to_workspace stages a project fragment (feature / start+end region / enzyme-digest fragment, annotations kept) in an in-memory workspace (fragments are removed when their source project closes; closing the main window removes them all); open projects are implicit members. Sequence-taking tools accept a workspace hash — `hash` (edit_sequence: `replacementHash`) as '<sequenceHash>' or '<sequenceHash>/<revCompHash>' from list_workspace; a swapped pair means the entry's reverse complement (annotations flip with it)."
)]
impl<R: Runtime> ServerHandler for LibreGeneMcp<R> {
    // Tools return Json<serde_json::Value>, so the generated outputSchema has
    // no top-level "type". The MCP spec requires outputSchema.type == "object";
    // strict clients (e.g. kimi-code) reject the list otherwise.
    async fn list_tools(
        &self,
        _request: Option<rmcp::model::PaginatedRequestParams>,
        context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<rmcp::model::ListToolsResult, rmcp::ErrorData> {
        let cache_metadata = context.protocol_version().is_some_and(|version| {
            version.as_str() >= rmcp::model::ProtocolVersion::V_2026_07_28.as_str()
        });
        let mut tools = Self::tool_router().list_all();
        splice_species_keys(&mut tools);
        for tool in &mut tools {
            if let Some(schema) = &mut tool.output_schema {
                let patched = Arc::make_mut(schema);
                patched
                    .entry("type")
                    .or_insert_with(|| serde_json::Value::String("object".into()));
            }
        }
        Ok(rmcp::model::ListToolsResult {
            result_type: Some(rmcp::model::ResultType::COMPLETE),
            tools,
            meta: None,
            next_cursor: None,
            ttl_ms: cache_metadata.then_some(0),
            cache_scope: cache_metadata.then_some(rmcp::model::CacheScope::Private),
        })
    }
}

#[cfg(test)]
mod tests;
