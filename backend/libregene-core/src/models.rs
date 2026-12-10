use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// Helper structs
// ---------------------------------------------------------------------------

/// A simple start/end segment, used for feature segments and enzyme spacers.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub start: i64,
    pub end: i64,
    #[serde(default)]
    pub color: Option<String>,
}

/// One run of colored sequence text on one strand, 0-based inclusive.
/// Positions not covered by any range render in the default color.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TextColorRange {
    pub start: i64,
    pub end: i64,
    pub color: String,
}

// ---------------------------------------------------------------------------
// Primer types
// ---------------------------------------------------------------------------

/// Per-template-column alignment status for a primer binding site.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlignedColumn {
    /// Absolute template column (0-based).
    pub template_col: i64,
    /// "match" | "mismatch" | "gap"
    pub kind: String,
    /// Primer base at this position, or "-" for gap.
    pub primer_base: String,
    /// Template base at this position.
    pub template_base: String,
    /// Primer insertion bases after this template column (5'→3'), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub insertion_after: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindingSite {
    /// inclusive
    pub match_start: i64,
    /// inclusive
    pub match_end: i64,
    /// annealing temperature (Celsius)
    #[serde(default)]
    pub tm: f64,
    /// 5' tail bases in primer (primer 5'→3').
    #[serde(default)]
    pub five_prime_tail: String,
    /// 3' tail bases in primer (primer 5'→3').
    #[serde(default)]
    pub three_prime_tail: String,
    /// Per-template-column alignment.
    #[serde(default)]
    pub alignment: Vec<AlignedColumn>,
}

// ---------------------------------------------------------------------------
// New primer binding site types (v2 — compact render-oriented format)
// ---------------------------------------------------------------------------

/// Detail for a single insertion event within an alignment.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertionDetail {
    /// Template base at this position.
    pub base_char: String,
    /// Inserted primer bases (5'→3').
    pub inserted_bases: String,
    /// Full display string, e.g. "A[TGA]".
    pub full_string: String,
}

/// Compact alignment data for frontend per-column rendering.
///
/// `display_sequence` has one character per template column of the displayed
/// span: matched/mismatched primer bases, `-` for gaps in the primer, and `·`
/// placeholder pairs marking insertion runs (inserted bases plus one flanking
/// column on each side collapse into two dots, display-only).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlignmentRenderData {
    pub display_sequence: String,
    #[serde(default)]
    pub insertion_map: HashMap<String, InsertionDetail>,
    /// Indices within `display_sequence` where primer base ≠ template base.
    #[serde(default)]
    pub mismatch_indices: Vec<usize>,
    /// Template column of `display_sequence[0]` relative to the site's
    /// `template_start` (≤ 0 when the aligned 5' region extends left of the
    /// anchor footprint; 0 for reverse primers whose tail extends right).
    #[serde(default)]
    pub start_offset: i64,
}

/// A single primer binding site with compact render data.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrimerBindingSite {
    pub primer_id: String,
    /// 1 = forward (top) strand, -1 = reverse (bottom) strand.
    pub strand: i8,
    /// 0-based start on template.
    pub template_start: i64,
    /// 0-based end on template (exclusive).
    pub template_end: i64,
    /// Melting temperature in °C.
    pub tm: f64,
    /// GC content ratio (0–1).
    pub gc_content: f64,
    /// Raw alignment score.
    pub match_score: i32,
    /// Whether the 3'-most 5 bases contain a mismatch or gap.
    #[serde(default)]
    pub has_3_prime_mismatch: bool,
    /// Unaligned primer bases at the 5' end (primer 5'→3').
    #[serde(default)]
    pub five_prime_tail: String,
    /// Unaligned primer bases at the 3' end (primer 5'→3').
    #[serde(default)]
    pub three_prime_tail: String,
    /// Unaligned 5' primer bases that hang off the display span (primer
    /// 5'→3'). Unlike `five_prime_tail` (everything before the perfect-match
    /// anchor), this is the remainder the display alignment leaves unaligned.
    #[serde(default)]
    pub display_tail: String,
    /// Compact render data for the frontend.
    pub alignment: AlignmentRenderData,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Primer {
    pub id: String,
    pub name: String,
    /// "fwd" | "rev"
    #[serde(rename = "type")]
    pub r#type: String,
    /// Full primer sequence 5'→3'.
    #[serde(default)]
    pub primer_seq: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    /// Computed binding sites, sorted by Tm descending (best first).
    #[serde(default)]
    pub binding_sites: Vec<PrimerBindingSite>,
}

// ---------------------------------------------------------------------------
// Feature
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Feature {
    pub id: String,
    pub name: String,
    /// overall min (inclusive)
    #[serde(default)]
    pub start: i64,
    /// overall max (inclusive)
    #[serde(default)]
    pub end: i64,
    #[serde(default = "default_feature_color")]
    pub color: String,
    /// CDS, promoter, terminator, etc.
    #[serde(default)]
    pub ftype: String,
    #[serde(default)]
    pub segments: Vec<Segment>,
    /// "+" forward, "-" reverse, "." unknown
    #[serde(default = "default_strand")]
    pub strand: String,
    #[serde(default)]
    pub notes: String,
    /// AA sequence (CDS only)
    #[serde(default)]
    pub translation: String,
    /// Raw GenBank qualifier key-value pairs
    #[serde(default)]
    pub qualifiers: Vec<(String, String)>,
}

pub fn ensure_unique_feature_ids(features: &mut [Feature]) {
    let mut used = HashSet::with_capacity(features.len());
    for feature in features {
        let base = if feature.id.is_empty() {
            format!("{}_{}", feature.name, feature.start)
        } else {
            feature.id.clone()
        };
        let mut candidate = base.clone();
        let mut suffix = 2;
        while used.contains(&candidate) {
            candidate = format!("{}_{}", base, suffix);
            suffix += 1;
        }
        used.insert(candidate.clone());
        feature.id = candidate;
    }
}

fn default_feature_color() -> String {
    "#60A5FA".to_string()
}

fn default_strand() -> String {
    ".".to_string()
}

// ---------------------------------------------------------------------------
// Enzyme
// ---------------------------------------------------------------------------

/// A pair of top/bottom strand cut positions (absolute template coordinates).
/// For standard enzymes, one pair per recognition site.
/// For cut-twice enzymes, two pairs per recognition site.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CutPair {
    /// absolute top-strand cut on template (cut between cut_index-1 and cut_index, 0-based)
    pub top_cut_index: i64,
    /// absolute bottom-strand cut on template (cut between bot_cut_index-1 and bot_cut_index, 0-based)
    pub bot_cut_index: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Enzyme {
    pub id: String,
    pub name: String,
    /// recognition sequence (actual template)
    pub rec_seq: String,
    /// absolute start of recognition (inclusive, 0-based)
    pub rec_start: i64,
    /// absolute end of recognition (inclusive, 0-based)
    pub rec_end: i64,
    /// absolute start of tooltip display window
    pub display_start: i64,
    /// absolute end of tooltip display window
    pub display_end: i64,
    /// absolute top-strand cut position of first cut pair (backwards compat)
    pub cut_index: i64,
    /// absolute bottom-strand cut position of first cut pair (backwards compat)
    pub bot_cut_index: i64,
    /// all cut pairs for this recognition site (1 for standard, 2 for cut-twice)
    #[serde(default)]
    pub cut_pairs: Vec<CutPair>,
    /// "top" if recognition is on the template strand, "bottom" if on complement
    #[serde(default = "default_recognition_strand")]
    pub recognition_strand: String,
    #[serde(default)]
    pub comp_seq: String,
    /// enzyme recognition pattern (may include IUPAC codes)
    #[serde(default)]
    pub rec_seq_pattern: String,
    /// non-recognition regions in display window (relative); None or list of segments
    #[serde(default)]
    pub spacers: Option<Vec<Segment>>,
    #[serde(default = "default_true")]
    pub is_unique: bool,
    /// the site list was truncated to the first 200 hits (enzyme has more sites)
    #[serde(default)]
    pub truncated: bool,
    /// Whether this enzyme is methylation-sensitive (true) or methylation-unaffected (false).
    #[serde(default)]
    pub is_methylation_sensitive: bool,
    #[serde(default)]
    pub methylation_blocked: bool,
    /// relative positions within rec (0-indexed)
    #[serde(default)]
    pub methylated_offsets: Vec<i64>,
    /// ["Dam","Dcm","EcoKI"]
    #[serde(default)]
    pub methylation_sources: Vec<String>,
    #[serde(default)]
    pub methylation_required: bool,
    /// positions needing methylation (0-indexed within rec)
    #[serde(default)]
    pub methyl_required_offsets: Vec<i64>,
    /// ["Dam"]
    #[serde(default)]
    pub methyl_required_sources: Vec<String>,
    /// "blunt" | "5overhang" | "3overhang"
    #[serde(default)]
    pub cut_type: String,
    /// this recognition site has two cut pairs (cut-twice enzyme)
    #[serde(default)]
    pub cut_twice: bool,
    /// the enzyme definition is palindromic (site equals its reverse complement)
    #[serde(default = "default_true")]
    pub is_palindromic: bool,
}

fn default_true() -> bool {
    true
}

fn default_recognition_strand() -> String {
    "top".to_string()
}

// ---------------------------------------------------------------------------
// Chromatogram (AB1 trace data) — model ported from GenePad
// (https://github.com/GenePad), provided by the GenePad team /
// https://github.com/Masterchiefm.
// ---------------------------------------------------------------------------

/// Raw Sanger trace channels plus the peak position (trace sample index) of
/// each called base. Traces are sampled per channel; `peak_locations[i]`
/// points at the peak of base `i` of the called sequence.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Chromatogram {
    pub trace_a: Vec<i16>,
    pub trace_c: Vec<i16>,
    pub trace_g: Vec<i16>,
    pub trace_t: Vec<i16>,
    pub peak_locations: Vec<i32>,
}

// ---------------------------------------------------------------------------
// Alignment (read aligned against the project's main sequence)
// ---------------------------------------------------------------------------

/// A non-wrapping aligned range on the template, 0-based inclusive.
/// `chars.len() == end - start + 1`; '-' where the read has a gap.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AlignSegment {
    pub start: usize,
    pub end: usize,
    pub chars: String,
}

/// Extra read bases inserted before template column `pos` (0-based).
/// Insertions never add columns to the template.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AlignInsertion {
    pub pos: usize,
    pub bases: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Alignment {
    pub id: String,
    pub name: String,
    /// Original read length.
    pub length: usize,
    /// "+" or "-" ("-" = reverse complement matched).
    pub strand: String,
    /// Fraction of matched columns over aligned columns.
    pub identity: f64,
    #[serde(default)]
    pub segments: Vec<AlignSegment>,
    #[serde(default)]
    pub insertions: Vec<AlignInsertion>,
    /// Read sequence as oriented for display (rev-comp when strand is "-").
    pub seq: String,
    /// Per-base Phred scores in the same orientation as `seq`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<Vec<u8>>,
    #[serde(default = "default_alignment_algorithm")]
    pub algorithm: String,
    /// Source .ab1 path when the read carries trace data; the frontend loads
    /// the chromatogram lazily from this file (traces stay out of every
    /// project serialization).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trace_path: Option<String>,
}

fn default_alignment_algorithm() -> String {
    "blast".to_string()
}

impl Default for Alignment {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            length: 0,
            strand: String::new(),
            identity: 0.0,
            segments: Vec::new(),
            insertions: Vec::new(),
            seq: String::new(),
            quality: None,
            algorithm: default_alignment_algorithm(),
            trace_path: None,
        }
    }
}

/// A single mismatched column: template position (0-based inclusive) and the
/// template/read bases. `read_base` is oriented to the template strand
/// (already rev-comp'd when the alignment strand is "-").
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AlignMismatch {
    pub pos: usize,
    pub template_base: String,
    pub read_base: String,
}

/// Consecutive deleted template columns grouped into one event.
/// `pos` is the 0-based inclusive position of the first deleted base.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AlignDeletion {
    pub pos: usize,
    pub length: usize,
    pub bases: String,
}

/// Extra read bases inserted before template column `pos` (0-based inclusive;
/// the insertion sits between `pos - 1` and `pos`).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AlignInsertionDetail {
    pub pos: usize,
    pub bases: String,
    pub length: usize,
}

/// Machine-readable difference details derived from an [`Alignment`] model.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AlignmentDiff {
    pub mismatches: Vec<AlignMismatch>,
    pub deletions: Vec<AlignDeletion>,
    pub insertions: Vec<AlignInsertionDetail>,
    /// Template positions covered by the alignment (sum of segment spans).
    pub aligned_length: usize,
}

// ---------------------------------------------------------------------------
// Multiple sequence alignment
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MsaRow {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub sequence: String,
    #[serde(default)]
    pub aligned_sequence: String,
}

// ---------------------------------------------------------------------------
// Project document and derived data
// ---------------------------------------------------------------------------

/// User-owned project content without recomputed enzymes, primer binding sites,
/// feature translations, runtime caches, or user-level analysis settings.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDocument {
    pub name: String,
    #[serde(default)]
    pub definition: String,
    #[serde(default)]
    pub keywords: String,
    #[serde(default)]
    pub lab_host: String,
    pub sequence: String,
    pub length: i64,
    #[serde(default = "default_topology")]
    pub topology: String,
    #[serde(default = "default_molecule_type")]
    pub molecule_type: String,
    #[serde(default = "default_project_kind")]
    pub project_kind: String,
    #[serde(default)]
    pub msa_rows: Vec<MsaRow>,
    #[serde(default)]
    pub msa_aligned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_row_id: Option<String>,
    #[serde(default)]
    pub features: Vec<Feature>,
    #[serde(default)]
    pub primers: Vec<Primer>,
    #[serde(default)]
    pub alignments: Vec<Alignment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roi: Option<(i64, i64)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trace_path: Option<String>,
    #[serde(default)]
    pub text_colors_top: Vec<TextColorRange>,
    #[serde(default)]
    pub text_colors_bottom: Vec<TextColorRange>,
}

impl ProjectDocument {
    pub fn into_project(self) -> ProjectData {
        ProjectData {
            name: self.name,
            definition: self.definition,
            keywords: self.keywords,
            lab_host: self.lab_host,
            sequence: self.sequence,
            length: self.length,
            topology: self.topology,
            molecule_type: self.molecule_type,
            project_kind: self.project_kind,
            msa_rows: self.msa_rows,
            msa_aligned: self.msa_aligned,
            reference_row_id: self.reference_row_id,
            features: self.features,
            primers: self.primers,
            alignments: self.alignments,
            roi: self.roi,
            trace_path: self.trace_path,
            text_colors_top: self.text_colors_top,
            text_colors_bottom: self.text_colors_bottom,
            ..Default::default()
        }
    }
}

/// Recomputed values cached independently of the user document revision.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DerivedProjectData {
    #[serde(default)]
    pub enzymes: Vec<Enzyme>,
    #[serde(skip)]
    pub template_revision: u64,
}

// ---------------------------------------------------------------------------
// ProjectData
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectData {
    /// LOCUS name (GenBank header)
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub definition: String,
    #[serde(default)]
    pub keywords: String,
    #[serde(default)]
    pub lab_host: String,
    pub sequence: String,
    pub length: i64,
    /// "circular" | "linear"
    #[serde(default = "default_topology")]
    pub topology: String,
    /// "dna" | "rna" | "protein"
    #[serde(default = "default_molecule_type")]
    pub molecule_type: String,
    #[serde(default = "default_project_kind")]
    pub project_kind: String,
    #[serde(default)]
    pub msa_rows: Vec<MsaRow>,
    #[serde(default)]
    pub msa_aligned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_row_id: Option<String>,
    #[serde(default)]
    pub features: Vec<Feature>,
    #[serde(default)]
    pub primers: Vec<Primer>,
    #[serde(default)]
    pub alignments: Vec<Alignment>,
    #[serde(flatten)]
    pub derived: DerivedProjectData,
    /// Effective user-level settings used for enzyme computation; never persisted.
    /// ["dam","dcm","ecoki"]
    #[serde(default)]
    pub methylation_systems: Vec<String>,
    /// +/- bp extension beyond recognition site
    #[serde(default = "default_methylation_overlap")]
    pub methylation_overlap: i64,
    /// current region-of-interest; serialized as [start, end] array or omitted when None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roi: Option<(i64, i64)>,
    /// Source .ab1 path when the project was opened from a trace file; the
    /// frontend loads the chromatogram lazily from this file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trace_path: Option<String>,
    /// Base qualities of a read imported for alignment; never sent over IPC.
    #[serde(skip)]
    pub read_quality: Option<Vec<u8>>,
    /// SnapGene history subtree carried by a project opened from a history
    /// snapshot (see `file_io::snapgene_history`): root = the snapshot the
    /// project was opened at, children = its inputs with their own snapshot
    /// sequences. `#[serde(skip)]` keeps it out of every IPC/JSON payload —
    /// the Snapshots dialog reads it through a dedicated command — and it
    /// lives and dies with the in-memory project.
    #[serde(skip)]
    pub snapgene_history: Option<SnapGeneHistoryData>,
    /// Per-strand sequence text colors, 0-based inclusive. `bottom` is
    /// meaningful only for DNA; both default to empty (all default color).
    #[serde(default)]
    pub text_colors_top: Vec<TextColorRange>,
    #[serde(default)]
    pub text_colors_bottom: Vec<TextColorRange>,
}

// ---------------------------------------------------------------------------
// SnapGene history (decoded Block 7 tree + resolved Block 11 snapshots)
// ---------------------------------------------------------------------------

/// How a parent edit consumed one input (`<InputSummary>` edge label;
/// val1/val2 are 0-based inclusive coordinates).
#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryInputSummary {
    pub manipulation: String,
    pub val1: i64,
    pub val2: i64,
}

/// One node of the SnapGene history tree. The root is the current state;
/// children are the inputs that produced it (the tree grows to the past).
#[derive(Debug, Clone, Serialize, Default)]
pub struct HistoryNode {
    pub id: u32,
    pub name: String,
    pub seq_len: i64,
    pub circular: bool,
    pub operation: String,
    pub input_summaries: Vec<HistoryInputSummary>,
    pub children: Vec<HistoryNode>,
}

/// One row of the flattened history list (pre-order, root first).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: u32,
    pub depth: usize,
    pub name: String,
    pub seq_len: i64,
    pub circular: bool,
    pub operation: String,
    /// How the parent edit consumed this input; `None` for the root.
    pub edge: Option<HistoryInputSummary>,
    /// A sequence could be resolved for this node (openable as a snapshot).
    pub has_snapshot: bool,
}

/// Resolved SnapGene history for one project. Also the carrier for snapshot
/// projects: a project opened from a snapshot keeps the subtree (root = that
/// snapshot) so its own history dialog and nested snapshot opening work.
#[derive(Debug, Clone, Default)]
pub struct SnapGeneHistoryData {
    pub root: HistoryNode,
    /// Flattened tree rows (root first) for the history dialog.
    pub entries: Vec<HistoryEntry>,
    /// node id -> resolved sequence; excludes the root (whose state is
    /// [`SnapGeneHistoryData::root_sequence`]).
    pub sequences: std::collections::BTreeMap<u32, String>,
    /// The root node's state: the file's current sequence, or — for a
    /// subtree — the sequence of the snapshot the subtree was cut at.
    pub root_sequence: String,
    /// node id -> nested TLV bytes (snapshot-time annotations payload,
    /// decoded on demand when a snapshot is opened as a project).
    pub nested: std::collections::BTreeMap<u32, Vec<u8>>,
}

fn default_topology() -> String {
    "circular".to_string()
}

fn default_molecule_type() -> String {
    "dna".to_string()
}

fn default_project_kind() -> String {
    "sequence".to_string()
}

impl ProjectData {
    /// True unless the project is explicitly RNA or protein. Empty/unknown
    /// molecule_type (hand-built structs skip the serde default) counts as DNA.
    pub fn is_dna(&self) -> bool {
        self.molecule_type != "rna" && self.molecule_type != "protein"
    }

    pub fn document(&self) -> ProjectDocument {
        ProjectDocument {
            name: self.name.clone(),
            definition: self.definition.clone(),
            keywords: self.keywords.clone(),
            lab_host: self.lab_host.clone(),
            sequence: self.sequence.clone(),
            length: self.length,
            topology: self.topology.clone(),
            molecule_type: self.molecule_type.clone(),
            project_kind: self.project_kind.clone(),
            msa_rows: self.msa_rows.clone(),
            msa_aligned: self.msa_aligned,
            reference_row_id: self.reference_row_id.clone(),
            features: self
                .features
                .iter()
                .cloned()
                .map(|mut feature| {
                    feature.translation.clear();
                    feature
                })
                .collect(),
            primers: self
                .primers
                .iter()
                .cloned()
                .map(|mut primer| {
                    primer.binding_sites.clear();
                    primer
                })
                .collect(),
            alignments: self.alignments.clone(),
            roi: self.roi,
            trace_path: self.trace_path.clone(),
            text_colors_top: self.text_colors_top.clone(),
            text_colors_bottom: self.text_colors_bottom.clone(),
        }
    }

    pub fn restore_document(&mut self, document: ProjectDocument) {
        let methylation_systems = std::mem::take(&mut self.methylation_systems);
        let methylation_overlap = self.methylation_overlap;
        let snapgene_history = self.snapgene_history.take();
        *self = document.into_project();
        self.methylation_systems = methylation_systems;
        self.methylation_overlap = methylation_overlap;
        self.snapgene_history = snapgene_history;
    }

    pub fn derived(&self, template_revision: u64) -> DerivedProjectData {
        DerivedProjectData {
            enzymes: self.derived.enzymes.clone(),
            template_revision,
        }
    }
}

fn default_methylation_overlap() -> i64 {
    2
}

// ---------------------------------------------------------------------------
// Edit impact (MCP edit_sequence side-effect reporting)
// ---------------------------------------------------------------------------

/// A feature removed entirely by a sequence edit (fully inside the deleted or
/// replaced span). `location` is the pre-edit 0-based inclusive "start..end".
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovedFeatureImpact {
    pub name: String,
    pub ftype: String,
    pub location: String,
}

/// A feature whose coordinates changed other than a pure translation (a
/// segment boundary was clipped by the edit or a segment was lost). Detection
/// is per segment: a feature whose every segment merely shifted (e.g. a
/// cross-origin feature downstream of a deletion) is NOT clipped.
/// `before`/`after` are the bounding spans (min start, max end over the
/// respective segments, so both share the same basis); `before_segments`/
/// `after_segments` carry the individual 0-based inclusive ranges in join
/// order.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClippedFeatureImpact {
    pub name: String,
    pub ftype: String,
    pub before: EditSpan,
    pub after: EditSpan,
    #[serde(default)]
    pub before_segments: Vec<EditSpan>,
    #[serde(default)]
    pub after_segments: Vec<EditSpan>,
}

/// 0-based inclusive coordinate span.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditSpan {
    pub start: i64,
    pub end: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FeaturesEditImpact {
    pub removed_features: Vec<RemovedFeatureImpact>,
    pub clipped_features: Vec<ClippedFeatureImpact>,
}

#[cfg(test)]
mod document_model_tests {
    use super::*;

    #[test]
    fn document_excludes_derived_values_and_restore_preserves_runtime_settings() {
        let mut project = ProjectData {
            sequence: "GAATTC".to_string(),
            length: 6,
            methylation_systems: vec!["dam".to_string()],
            methylation_overlap: 4,
            derived: DerivedProjectData {
                enzymes: vec![Enzyme::default()],
                template_revision: 7,
            },
            features: vec![Feature {
                id: "f".to_string(),
                name: "f".to_string(),
                start: 0,
                end: 5,
                color: "#60A5FA".to_string(),
                ftype: "CDS".to_string(),
                segments: Vec::new(),
                strand: "+".to_string(),
                notes: String::new(),
                translation: "M".to_string(),
                qualifiers: Vec::new(),
            }],
            primers: vec![Primer {
                id: "p".to_string(),
                name: "p".to_string(),
                r#type: "fwd".to_string(),
                primer_seq: "GAATTC".to_string(),
                hidden: true,
                binding_sites: vec![PrimerBindingSite {
                    primer_id: "p".to_string(),
                    strand: 1,
                    template_start: 0,
                    template_end: 6,
                    tm: 50.0,
                    gc_content: 0.5,
                    match_score: 6,
                    has_3_prime_mismatch: false,
                    five_prime_tail: String::new(),
                    three_prime_tail: String::new(),
                    display_tail: String::new(),
                    alignment: Default::default(),
                }],
            }],
            ..Default::default()
        };
        let document = project.document();
        assert!(document.features[0].translation.is_empty());
        assert!(document.primers[0].binding_sites.is_empty());
        assert!(document.primers[0].hidden);

        let serialized = serde_json::to_value(&project).unwrap();
        assert!(serialized.get("enzymes").is_some());
        assert!(serialized.get("templateRevision").is_none());
        project.restore_document(document);
        assert!(project.derived.enzymes.is_empty());
        assert_eq!(project.derived.template_revision, 0);
        assert_eq!(project.methylation_systems, ["dam"]);
        assert_eq!(project.methylation_overlap, 4);
    }
}
