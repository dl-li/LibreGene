//! Embedded MCP (Model Context Protocol) server for LibreGene.
//!
//! Exposes tools over Streamable HTTP on `127.0.0.1:8766` so an external AI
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
//!   the same keys plus diagnostics and is returned as an MCP tool-execution
//!   error (`isError: true`), so callers parse one shape either way and
//!   clients can still surface it as an error.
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
//!   DNA-only tool on another molecule type, invalid file paths, internal
//!   errors) are MCP protocol errors instead. Validation of project content
//!   (coordinates, selectors, modes, unknown features/primers/enzymes, failed
//!   guards) always returns `ok:false`.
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
mod schemas;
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
use tauri::{AppHandle, Runtime};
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
    fn ensure_single_sequence_project(
        project_id: &str,
        project: &ProjectData,
    ) -> Result<(), ErrorData> {
        if project.project_kind == "msa" {
            return Err(ErrorData::invalid_params(
                format!(
                    "MSA projects are not supported by MCP sequence tools; project '{}' is an MSA project",
                    project_id
                ),
                None,
            ));
        }
        Ok(())
    }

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

    /// Resolving any existing project locks it for agent access, including a
    /// project originally opened by the user.
    async fn resolve_project_id(&self, project_id: String) -> Result<String, ErrorData> {
        {
            let pm = self.pm.read().await;
            let project = pm.get_project_by_id(&project_id).ok_or_else(|| {
                ErrorData::invalid_params(format!("Project not found: {}", project_id), None)
            })?;
            Self::ensure_single_sequence_project(&project_id, project)?;
        }
        crate::lock_agent_tab_for_project(&self.app_handle, &self.agent_tabs, &project_id).await;
        Ok(project_id)
    }

    /// Resolve + lock any open project, including MSA projects (lifecycle
    /// tools must be able to close/reload/copy what list_workspace lists).
    async fn resolve_project_any(&self, project_id: String) -> Result<String, ErrorData> {
        {
            let pm = self.pm.read().await;
            if pm.get_project_by_id(&project_id).is_none() {
                return Err(ErrorData::invalid_params(
                    format!("Project not found: {}", project_id),
                    None,
                ));
            }
        }
        crate::lock_agent_tab_for_project(&self.app_handle, &self.agent_tabs, &project_id).await;
        Ok(project_id)
    }

    /// Clone the project's data out of the lock and lock it for agent access.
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
            Self::ensure_single_sequence_project(&project_id, &p)?;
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

    /// Reuse and lock any already-loaded project, regardless of whether it was
    /// opened by the user or through MCP.
    async fn reuse_open_project(&self, id: &str) -> Result<Json<serde_json::Value>, ErrorData> {
        {
            let pm = self.pm.read().await;
            let project = pm.get_project_by_id(id).ok_or_else(|| {
                ErrorData::invalid_params(format!("Project not found: {}", id), None)
            })?;
            Self::ensure_single_sequence_project(id, project)?;
        }
        crate::lock_agent_tab_for_project(&self.app_handle, &self.agent_tabs, id).await;
        let mut v = serde_json::json!({
            "ok": true,
            "message": format!("Project '{}' is already open and locked for agent access", id),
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
    /// per-alignment ALIGNMENT VIEW column block (add_alignment's deliverable);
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
    /// List open projects and temporary workspace fragments with their sequence
    /// hashes. Project ids address every other project tool; workspace hashes
    /// can be passed as `hash` inputs (`"<sequenceHash>"` or
    /// `"<sequenceHash>/<revCompHash>"`, swapped = reverse complement with
    /// annotations flipped), and a temporary fragment's `id` (`"ws_..."`) is an
    /// unambiguous handle for it. `activeId` is only what the user is viewing —
    /// never select it implicitly. `agentLocked` reports MCP locks and
    /// `revision` changes on every project mutation.
    #[tool(output_schema = crate::mcp::schemas::output_schema("list_workspace"), annotations(read_only_hint = true, destructive_hint = false, idempotent_hint = true, open_world_hint = false))]
    async fn list_workspace(&self) -> Result<ToolReply, ErrorData> {
        reply(self.list_workspace_impl().await)
    }

    /// Stage a temporary linear fragment in the workspace without modifying the
    /// project; overlapping features/primers are rebased and kept. Give exactly
    /// one selector: `featureId` (5'→3', reverse-complemented for a minus-strand
    /// DNA feature), `start`+`end` (1-based inclusive; start > end wraps on
    /// circular), or `enzymes` (DNA only): one enzyme cutting exactly twice
    /// (circular → both fragments; linear → the fragment between the cuts), or
    /// two enzymes each cutting once (the +strand arc from the first enzyme's
    /// cut to the second's; linear always min→max). A cut at N severs between
    /// bases N and N+1. `name` is allowed only when one fragment is produced.
    /// Fragments disappear when their source project closes; the workspace cap
    /// is 64 temporary fragments.
    #[tool(output_schema = crate::mcp::schemas::output_schema("add_to_workspace"), annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false, open_world_hint = false))]
    async fn add_to_workspace(
        &self,
        Parameters(request): Parameters<AddToWorkspaceRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.add_to_workspace_impl(request).await)
    }

    /// Structured whole-project overview: metadata, features, stored primers,
    /// alignment summaries, methylation settings and sequence hashes. All
    /// coordinates are 1-based inclusive. `featureFilter` keeps features by
    /// case-insensitive name substring or exact ftype; `maxFeatures` caps the
    /// array while `featureCount` reports the filtered total. `includeEnzymes`
    /// (default false) adds per-enzyme site counts; `enzymeCount` is always
    /// present and `featureFilter` never filters enzymes. Alignment summaries
    /// carry full-query difference counts (base counts, not runs), coverage and
    /// algorithm — use add_alignment/get_region_view for per-base details.
    /// `includeDetails:true` returns full feature fields (translation,
    /// qualifiers, notes, translation markers); the default false returns
    /// compact feature summaries (id/name/ftype/start/end/strand/color/
    /// segments) to bound context size. `includeText:true` adds the optional
    /// human digest (never the primary result). Feature translations are
    /// computed from current DNA; `sourceTranslation` is import-only reference.
    #[tool(output_schema = crate::mcp::schemas::output_schema("get_project_overview"), annotations(read_only_hint = true, destructive_hint = false, idempotent_hint = true, open_world_hint = false))]
    async fn get_project_overview(
        &self,
        Parameters(request): Parameters<OverviewRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.get_project_overview_impl(request).await)
    }

    /// Structured view of one region (1-based inclusive; start > end wraps on
    /// circular sequences): overlapping features, primers, grouped restriction
    /// sites and alignments with window-filtered difference details plus
    /// in-window counts (top-level counts stay full-query). `featureFilter`/
    /// `maxFeatures` apply to features; `enzymes` filters sites by name.
    /// `restrictionSiteCount` (always present) counts grouped sites;
    /// `includeEnzymes:true` adds `restrictionSites`, compact (default true)
    /// giving enzyme names/count and recognition bounds, false adding sequence,
    /// strand and cut geometry. `includeDetails:true` returns full feature
    /// fields; the default false returns compact feature summaries.
    /// `showAlignmentColumns:true` implies `includeText` and adds the aligned
    /// column block (capped at 500 covered bp); `includeText` alone adds the
    /// human digest.
    #[tool(output_schema = crate::mcp::schemas::output_schema("get_region_view"), annotations(read_only_hint = true, destructive_hint = false, idempotent_hint = true, open_world_hint = false))]
    async fn get_region_view(
        &self,
        Parameters(request): Parameters<RegionRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.get_region_view_impl(request).await)
    }

    /// Render the project map with the desktop Map geometry as JPEG; READ-ONLY.
    /// `view` optionally overrides topology ("circular"|"linear");
    /// `includeLabels` defaults true. Output is always JPEG (SVG unsupported).
    /// Prefer `outputPath` (.jpg/.jpeg, atomic; `overwrite:true` required if it
    /// exists). Without it the JPEG is returned as an MCP image content block
    /// (the structured JSON carries metadata only, no base64).
    #[tool(output_schema = crate::mcp::schemas::output_schema("render_map"), annotations(read_only_hint = false, destructive_hint = true, idempotent_hint = true, open_world_hint = false))]
    async fn render_map(
        &self,
        Parameters(request): Parameters<RenderMapRequest>,
    ) -> Result<ToolReply, ErrorData> {
        self.render_map_impl(request).await
    }

    /// Inspect bases or resolve a coordinate. INSPECTION only — move sequences
    /// between tools via files or workspace hashes, never retype bases. Exactly
    /// one mode: WINDOW `start`+`end` (1-based inclusive; start > end wraps on
    /// circular; at most 10000 positions) returns uppercase `sequence`, ruled
    /// `text`, and `startContext`/`endContext` for the first/last base; or
    /// COORDINATE `position` (absolute), `featureId`+`featureOffset` (1-based
    /// along the feature's 5'→3' direction), or `featureId`+`aaPosition` (CDS
    /// codon; initiator Met = 1, so literature numbering is this minus 1;
    /// `codonPositions` are 1-based and `input.mode` is "aminoAcid"). Coordinate
    /// mode returns the base, containing features/translations and a context
    /// window of `flank` bases each side (default 30, max 10000).
    #[tool(output_schema = crate::mcp::schemas::output_schema("read_sequence"), annotations(read_only_hint = true, destructive_hint = false, idempotent_hint = true, open_world_hint = false))]
    async fn read_sequence(
        &self,
        Parameters(request): Parameters<SequenceRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.read_sequence_impl(request).await)
    }

    /// List restriction-enzyme sites on a DNA project. `enzymes` = case-
    /// insensitive names; omit (or empty) for every enzyme with a site. A known
    /// enzyme with no site reports empty `sites` + `note`; an unknown name never
    /// fails the call — it is listed under `unknownEnzymes` with near-match
    /// `similar` names while known names still answer. Sites are 1-based
    /// inclusive (recStart > recEnd when the recognition site wraps the origin).
    /// A cut at `topCutIndex` N severs between bases N and N+1 — use directly
    /// for save_file `cut1`/`cut2`. Type IIS cuts may lie outside the
    /// recognition sequence (`hasCutsOutsideRecognitionSite`). For grouped sites
    /// in a window use get_region_view `includeEnzymes:true`.
    #[tool(output_schema = crate::mcp::schemas::output_schema("find_restriction_sites"), annotations(read_only_hint = true, destructive_hint = false, idempotent_hint = true, open_world_hint = false))]
    async fn find_restriction_sites(
        &self,
        Parameters(request): Parameters<FindRestrictionSitesRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.find_restriction_sites_impl(request).await)
    }

    /// Test ad-hoc primers against a DNA project's template without saving them.
    /// Each primer needs `name`, `type` ("fwd"|"rev") and exactly one of `seq`
    /// (short text; non-letters stripped, uppercased) or `hash` (workspace).
    /// `binds:true` means the 3' anneal core matched; `sites` are best-first
    /// (Tm descending), with `tm`/`annealLength` describing the actual
    /// contiguous match (a 5' tail may still mismatch — inspect
    /// `alignedTemplate`/`matchMask`). Stored primers are in get_project_overview
    /// `primers`. Exactly one fwd + one rev primer, both binding, additionally
    /// report `amplicon`: forwardStart/reverseEnd are the best sites' 1-based
    /// inclusive template bounds; `length` includes unannealed 5' tails,
    /// `templateSpanLength` excludes them.
    #[tool(output_schema = crate::mcp::schemas::output_schema("test_primers"), annotations(read_only_hint = true, destructive_hint = false, idempotent_hint = true, open_world_hint = false))]
    async fn test_primers(
        &self,
        Parameters(request): Parameters<TestPrimersRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.test_primers_impl(request).await)
    }

    // -----------------------------------------------------------------------
    // Mutations
    // -----------------------------------------------------------------------

    /// Open a sequence file as a project, or reuse the already-open project for
    /// that path (`reused:true`; project id is the canonical path). This is the
    /// entry point for existing files — pass paths rather than pasting sequence
    /// text. Always locks the project against user edits; every later
    /// project-addressed call re-locks it. It never re-reads an already-open
    /// path: use reload_project for disk changes. A fresh open returns the
    /// compact overview `text` only with `includeText:true`; reuse omits it.
    /// MSA projects can be listed, closed, reloaded and copied, but sequence
    /// tools reject them.
    #[tool(output_schema = crate::mcp::schemas::output_schema("open_project"), annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false, open_world_hint = false))]
    async fn open_project(
        &self,
        Parameters(request): Parameters<OpenProjectRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.open_project_impl(request).await)
    }

    /// Close (unload) a project without touching its file. If it has unsaved
    /// changes the answer is ok:false unless `force:true` discards them. Drops
    /// its workspace fragments, edit history and agent lock.
    #[tool(output_schema = crate::mcp::schemas::output_schema("close_project"), annotations(read_only_hint = false, destructive_hint = true, idempotent_hint = true, open_world_hint = false))]
    async fn close_project(
        &self,
        Parameters(request): Parameters<CloseProjectRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.close_project_impl(request).await)
    }

    /// Re-read an open, whole-file-backed project from disk, replacing the
    /// in-memory copy and recomputing enzymes, primers, translations and
    /// alignments. Refuses with ok:false when dirty unless `force:true`
    /// (discard unsaved changes), and when the project changed concurrently.
    /// Preserves user-level methylation settings; not for untitled, snapshot or
    /// split-record projects. The project stays open, locked and clean.
    #[tool(output_schema = crate::mcp::schemas::output_schema("reload_project"), annotations(read_only_hint = false, destructive_hint = true, idempotent_hint = true, open_world_hint = false))]
    async fn reload_project(
        &self,
        Parameters(request): Parameters<ReloadProjectRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.reload_project_impl(request).await)
    }

    /// Copy a project to a new native file path and open the copy as an
    /// independent, clean, locked project; the source is untouched (including
    /// its dirty state). Paths must use the molecule's native suffix
    /// (.libregene.gbk DNA/RNA, .libregene.gpt protein, .msa.fa/.msa.fasta for
    /// MSA) and must not already be open. Existing files need `overwrite:true`.
    /// The new project id is the destination path.
    #[tool(output_schema = crate::mcp::schemas::output_schema("copy_project"), annotations(read_only_hint = false, destructive_hint = true, idempotent_hint = false, open_world_hint = false))]
    async fn copy_project(
        &self,
        Parameters(request): Parameters<CopyProjectRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.copy_project_impl(request).await)
    }

    /// Write a project to disk. Whole-project save (no `region`) requires the matching native suffix: .libregene.gbk (DNA/RNA), .libregene.gpt (protein), or .msa.fa/.msa.fasta for MSA. Saving to the project's own path marks it clean; writing elsewhere exports a copy without changing the source project (dirty state preserved; use copy_project to also open it). SnapGene .dna/.rna/.prot are read-only and never written; use convert_sequence for headerless FASTA/text.
    ///
    /// `region` exports a linear subsequence with overlapping features (clipped) and primers whose primary binding site overlaps (other binding sites are dropped). Give exactly one selector: `start`+`end` (1-based inclusive; wraps on circular), `featureId` (segments joined 5'→3', reverse-complemented for minus-strand DNA), or `cut1`+`cut2` (a cut at N severs between bases N and N+1; always the +strand arc; circular equal cuts give the whole molecule, circular order picks the arc, linear uses min/max). Prefer find_restriction_sites `topCutIndex` for cuts. To export a test_primers amplicon's template span on a linear template use cut1=forwardStart-1 (requires forwardStart>1) and cut2=reverseEnd; cut/region selectors cannot include primer 5' tails. Region exports never mark the project clean and return the SOURCE project's hashes (not a hash of the exported sequence). `overwrite:true` is required when `path` exists, except saving a whole project over its own source.
    /// `includeText:true` adds the human-readable digest as `text` (default
    /// false); the structured result is always primary.
    #[tool(output_schema = crate::mcp::schemas::output_schema("save_file"), annotations(read_only_hint = false, destructive_hint = true, idempotent_hint = true, open_world_hint = false))]
    async fn save_file(
        &self,
        Parameters(request): Parameters<SaveFileRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.save_file_impl(request).await)
    }

    /// Replace [start..end] (1-based inclusive) with exactly one of `replacement` (empty deletes; short text only), `replacementPath` (PREFERRED; parsed sequence plus its features/primers travel with it) or `replacementHash` (workspace hash; swapped pair inserts the reverse complement with flipped annotations; XOR with `strand:"-"`). A pure insertion before base N uses start=N, end=N-1; ranges must not wrap. `strand` is "+" (default) or "-" (reverse-complement the replacement; DNA only). `expectedOld` guards concurrent edits: mismatch returns `currentContent` to retry as `expectedOld`. Replacement inputs must match the project molecule type; a replacement carrying annotations supersedes fully covered features and fully covered primers (all binding sites inside the range) and appends the transferred annotations with unique names. Enzymes, primer sites, translations and alignments are recomputed. `primerImpacts` reports added, lost, gained, shifted or superseded primers with before/after binding-site counts. `primerPolicy`: "keep" (default) or "removeUnbound" (also delete every primer left without a binding site). U↔T normalization is reported in `notes`.
    #[tool(output_schema = crate::mcp::schemas::output_schema("edit_sequence"), annotations(read_only_hint = false, destructive_hint = true, idempotent_hint = false, open_world_hint = false))]
    async fn edit_sequence(
        &self,
        Parameters(request): Parameters<EditSequenceRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.edit_sequence_impl(request).await)
    }

    /// Create, update or delete features in one atomic batch (1–256 operations applied in order; any failure changes nothing and returns `failedOperation`). Create needs name, ftype and a span; update accepts any editable fields; delete takes only action+featureId. `segments` (mutually exclusive with start/end) are {start,end} 1-based inclusive in template-coordinate order with ascending starts; a cross-origin feature is one descent where the first segment starts near the end and the last ends near the start. Strand "."|"+"|"-" (create default "+"). `color` is a hex color; omitting it on create assigns a deterministic automatic color derived from the name. `notes:""` clears notes. Feature ids persist across GenBank save/reopen. `includeText:true` adds a digest around the first affected feature.
    #[tool(output_schema = crate::mcp::schemas::output_schema("update_features"), annotations(read_only_hint = false, destructive_hint = true, idempotent_hint = false, open_world_hint = false))]
    async fn update_features(
        &self,
        Parameters(request): Parameters<UpdateFeaturesRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.update_features_impl(request).await)
    }

    /// Create, update or delete primers in one atomic batch (1–256 operations
    /// applied in order; any failure changes nothing and returns
    /// `failedOperation`). Create requires name, type and exactly one of
    /// `seq`/`hash`; update requires primerId and at least one of
    /// name/type/seq/hash/hidden (at most one of seq/hash); delete accepts only
    /// action+primerId. `seq` is short plain text (non-letters stripped,
    /// uppercased); `hash` is a workspace hash. Names must be unique across
    /// primers and features; ids and hidden flags are preserved on update.
    /// Binding sites are recomputed once after the batch. `includeText:true`
    /// adds a digest around the first affected primer. DNA projects only.
    #[tool(output_schema = crate::mcp::schemas::output_schema("update_primers"), annotations(read_only_hint = false, destructive_hint = true, idempotent_hint = false, open_world_hint = false))]
    async fn update_primers(
        &self,
        Parameters(request): Parameters<UpdatePrimersRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.update_primers_impl(request).await)
    }

    /// Align a query against the project template and append it as a new alignment; existing alignments are untouched. Exactly one of `path` (PREFERRED: .gbk/.gb/.genbank, .dna/.rna/.prot, .gpt, .fa/.fasta, .ab1 — .ab1 uses the basecalled sequence), `seq` (short hand-authored only; legacy alias `bases`) or `hash` (workspace sequence only). Uses seed-chain plus local SW refinement (saved algorithm "snapgene"); `algorithm` is accepted only for backward compatibility. Optional focus: `region` (1-based inclusive, wrap allowed) or `featureId` (+`flank` template bp, default 0) filters detail lists to a window and adds in-window counts in `window`, while top-level counts stay whole-query and the focus's oriented sequence is omitted. `compact:true` drops `orientedSequence` and `text`; otherwise `text` is a region digest with alignment view columns. No significant hit (identity < 0.60 or span < 50 bp) returns ok:false with `significant:false`. `alignments` lists all project alignments: the new one with diff details, existing ones stats-only.
    #[tool(output_schema = crate::mcp::schemas::output_schema("add_alignment"), annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false, open_world_hint = false))]
    async fn add_alignment(
        &self,
        Parameters(request): Parameters<AddAlignmentRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.add_alignment_impl(request).await)
    }

    // -----------------------------------------------------------------------
    // Analysis
    // -----------------------------------------------------------------------

    /// Find ATG→stop ORFs on both strands, all reading frames, of a DNA project; `minAa` defaults 75. READ-ONLY: returns ORF features (1-based inclusive) for inspection; pass selected entries to update_features to annotate them.
    #[tool(output_schema = crate::mcp::schemas::output_schema("find_orfs"), annotations(read_only_hint = true, destructive_hint = false, idempotent_hint = true, open_world_hint = false))]
    async fn find_orfs(
        &self,
        Parameters(request): Parameters<FindOrfsRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.find_orfs_impl(request).await)
    }

    /// Design primer candidates on a DNA project. `mode`: "amplify" primes across `seg`; the product top strand is the template top strand, so Fwd/Rev follow the template (not a CDS coding strand — see `cdsOverlaps`); optional `fwdEnzyme`/`revEnzyme` add a 5' tail of `protectBases` GC bases (default 3) + recognition site and `internalSites` warns when that site is also inside the product. "oepcr" joins `seg` and `seg2` with `overlapLen` (default 20, min 8). "mutagenesis": `mutSeq` is the desired PLUS-strand content of `seg` (same length, ≤3 differences; reverse-complement a minus-strand CDS edit yourself); primers are ~seg + 2×`armLen` (default 20, min 8). `seg` is required in all modes; `seg2` only oepcr; `mutSeq` only mutagenesis. Amino-acid positions count the initiator Met as 1. Use candidates with `recommended:true`: `annealLength`/`tm` describe the actual contiguous 3' match, `designedAnnealLength`/`designedTm` the designed core before 3'-end unification. Amplify `product` start/end are 1-based inclusive; `length` includes 5' tails, `templateSpanLength` is seg alone. Inapplicable mode parameters are reported in `notes`.
    #[tool(output_schema = crate::mcp::schemas::output_schema("design_primers"), annotations(read_only_hint = true, destructive_hint = false, idempotent_hint = true, open_world_hint = false))]
    async fn design_primers(
        &self,
        Parameters(request): Parameters<DesignPrimersRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.design_primers_impl(request).await)
    }

    /// Convert sequences between "dna"|"rna"|"protein", optionally codon-optimizing. BATCH: `items` holds 1–64 independent conversions (failures stay in their slot; top-level ok = at least one succeeded); a single conversion may instead use top-level item fields (do not mix `items` with top-level fields). Matrix: dna↔rna T↔U (optional `revComp`); dna/rna→protein translation, frame 0 (trailing partial codon dropped); protein→dna/rna reverse translation (requires `species`; `method` = use_best_codon default | match_codon_usage | harmonize_rca); dna→dna optimization when any optimizer parameter is given, else passthrough. protein→protein and revComp with a protein side are rejected, as is revComp + optimization. Defaults: `from` = project→dna, inputPath→file type, hash→entry type, sequence→dna; `to` = dna for protein input else `from`. A protein without a trailing '*' yields no stop codon (noted). Exactly one input per item: `projectId`+`featureId` (DNA project, dna→dna optimization only; `apply:true` writes back, default preview; outputPath rejected), `inputPath` (PREFERRED: .gbk/.gb/.genbank/.dna/.rna/.fa/.fasta/.ab1 nucleotide; .gpt/.prot/.faa protein; non-SnapGene .prot or FASTA with from="protein" is plain protein; featureId selects a CDS/mRNA for dna→dna optimization or CDS for dna→protein, other directions reject it), `hash` (workspace; swapped pair = reverse complement), or `sequence` (short text; whitespace/digits ignored). Standalone modes (sequence/inputPath/hash) accept `outputPath` (.gbk/.gb/.genbank, .gpt, or headerless .fa/.fasta/.txt; existing file needs `overwrite:true`); prefer files over echoed sequence. Only open plaintext outputs: .dna/.rna/.prot are read-only; write protein as .fa not .faa. Per-item `unit`/`length` describe the output sequence; item hashes hash the output, except project `apply:true` hashes the whole project afterward. `repairs[].codonIndex` is 1-based; `unresolved` entries are "<reason> <start>..<end>" 1-based inclusive. Multiple project apply:true items run sequentially: a later item's failure does not roll back earlier applied items. Inline `sequence` output is capped at 10,000 characters per item and 25,000 per call; larger results must use `outputPath` (with `outputPath` the `sequence` field is omitted from the result). Multiple project apply:true items run sequentially: a later item's failure does not roll back earlier applied items. Built-in species keys: {species}.
    #[tool(output_schema = crate::mcp::schemas::output_schema("convert_sequence"), annotations(read_only_hint = false, destructive_hint = true, idempotent_hint = false, open_world_hint = false))]
    async fn convert_sequence(
        &self,
        Parameters(request): Parameters<ConvertSequenceRequest>,
    ) -> Result<ToolReply, ErrorData> {
        reply(self.convert_sequence_impl(request).await)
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
    instructions = "LibreGene is a plasmid editor; you drive open projects through structured tools.\nCOORDINATES: all inputs/outputs are 1-based inclusive; start>end wraps only where a tool says so. A pure insertion before base N uses start:N,end:N-1.\nPROJECTS & LOCKING: open_project loads/reuses a file and locks it; every project-addressed call (reads included) locks it. list_workspace shows agentLocked and revision. close_project, reload_project (re-read from disk; force discards unsaved edits) and copy_project (copy to a new native file and open it) manage lifecycle. open_project does not re-read an already-open path. includeText is opt-in on open_project/save_file/get_project_overview/get_region_view/update_features/update_primers.\nERRORS: every tool returns {ok,message,...}. ok:false is a domain/validation rejection returned as an MCP tool-execution error (isError:true) with the same structured envelope plus diagnostics; unknown project, wrong molecule type for DNA-only tools, invalid file paths and internal failures are MCP protocol errors. convert_sequence is a batch: top-level ok means at least one item succeeded; project apply edits happen sequentially, not atomically.\nFILES & WORKSPACE: prefer files/hashes over retyping sequences (open_project, save_file, edit_sequence replacementPath, add_alignment path, convert_sequence inputPath/outputPath, render_map outputPath). add_to_workspace stages linear fragments; any sequence input accepting hash takes \"<sequenceHash>\", \"<sequenceHash>/<revCompHash>\" from list_workspace (swapped pair = reverse complement; annotations flip), or a staged workspace item id (\"ws_...\"; direct orientation, unambiguous). Fragments die when their source project closes; temporary cap 64.\nCOMPUTE: always use the tools for coordinates, reverse complement, translation, Tm, enzyme sites, ORFs and alignments; never compute these yourself.\nHASHES: sequenceHash/revCompHash are 7-hex sequence-only, case-insensitive hashes (annotations/primers/topology/dirty ignored; revCompHash null for proteins). save_file region exports return the SOURCE project's hashes. Project lists include revision for change detection.\nRESULTS & FORMATS: output schemas document structured fields. Overview/region return compact feature summaries unless includeDetails:true. get_project_overview/get_region_view are structured by default; includeText:true adds a human digest only when asked. read_sequence and convert_sequence are inline-size bounded (outputPath for large conversions); render_map returns an MCP image content block when inline. Feature translation is computed from current DNA; sourceTranslation is import-only reference and translation qualifiers are not written. SnapGene .dna/.rna/.prot are read-only; whole-project save_file uses native .libregene.gbk/.libregene.gpt (MSA .msa.fa/.msa.fasta); other writes are open plaintext formats."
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
