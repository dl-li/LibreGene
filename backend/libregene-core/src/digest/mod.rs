//! Text digest renderers — compact, AI-agent-friendly project summaries for the MCP server.
//!
//! The digest is a user/agent-facing layer: every RENDERED coordinate is
//! **1-based inclusive** (GenBank convention), while all INPUTS (the project
//! model fields and the `region`/`start`/`end` parameters) stay in the
//! internal **0-based inclusive** convention. Conversion happens at the render
//! points: an internal inclusive [s, e] prints as [s+1, e+1]; a primer site's
//! 0-based-exclusive `template_end` prints as-is (the 1-based inclusive end of
//! the site); an enzyme cut at 0-based index C (severing between bases C-1 and
//! C) prints as `N^N+1` — between the 1-based bases N=C and N+1. Circular
//! sequences allow `start > end` to wrap the origin.

/// Cap for `read_sequence` windows — protects AI agent context from accidental dumps.
pub const MAX_READ_BASES: usize = 10_000;

/// Column-view line width (bp per template/query row) and per-alignment cap:
/// wider covered windows get an omission note instead of rows.
const ALIGNMENT_VIEW_LINE: usize = 60;
const ALIGNMENT_VIEW_MAX_COLS: usize = 500;

#[derive(Debug, Clone, Default)]
pub struct DigestOptions {
    pub max_features: Option<usize>,
    /// Substring match on feature name (case-insensitive) or exact ftype match.
    pub feature_filter: Option<String>,
    /// Case-insensitive enzyme names to keep; omitted/empty = every enzyme.
    pub enzyme_filter: Option<Vec<String>>,
    /// Collapse the enzyme cut list into a single count line. The detailed list
    /// groups isoschizomers sharing recognition and cut geometry; mutation tools
    /// default this to true.
    pub compact_enzymes: bool,
    /// Omit the enzyme section from the optional human-readable digest.
    pub omit_enzymes: bool,
    /// Whole-project digests only: append a brief auto-annotation section
    /// (`DETECTED COMMON FEATURES (auto)`) listing non-fragment features the
    /// annotate engine found against the embedded SnapGene database, one line
    /// each with identity and an `(already annotated)` marker. Fragments are
    /// omitted to avoid misleading partial hits. Never affects region views.
    /// The section itself is already compact, so it is independent of
    /// `compact_enzymes`.
    pub include_auto_annotation: bool,
    /// Region views only: emit the per-alignment ALIGNMENT VIEW column block
    /// (template / match mask / query rows). Off by default — the structured
    /// ALIGNMENT DIFFS lines carry the coordinates, and the column block is
    /// capped at `ALIGNMENT_VIEW_MAX_COLS` (an over-cap window only gets an
    /// omission note). Callers that want the bases opt in explicitly.
    pub include_alignment_view: bool,
}

mod annotate_section;
mod lines;
mod overview;
mod range;
mod read;
#[cfg(test)]
mod tests;

pub use lines::{alignment_in_region, feature_matches_filter};
pub use overview::project_digest;
pub use range::{cut_flanks, cut_notation, enzyme_in_region, feature_in_region, seg_in_range};
pub use read::{read_sequence, read_sequence_bases};
