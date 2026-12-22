//! Distribution builds contain only the SnapGene-style seed-chain/local-SW
//! hybrid. The NCBI blastn engine and original Smith–Waterman aligner remain
//! available for regression comparison under `legacy-aligners`; they are not
//! compiled into the default application.
//!
//! SW scoring: match +2, mismatch −1, affine gaps (Gotoh): open −5, extend
//! −1. An extra gap run costs more than the +3 swing of one spurious match,
//! so inserted sequence consolidates into a single block instead of
//! fragmenting around chance matches. Non-ACGT bases never match. Circular
//! templates are aligned as template concatenated with itself, then
//! coordinates are mapped back via `% tlen` and the aligned range is split
//! into non-wrapping segments at the origin.

#[cfg(feature = "legacy-aligners")]
pub mod blastn;
mod snapgene;

use crate::models::{
    AlignDeletion, AlignInsertion, AlignInsertionDetail, AlignMismatch, AlignSegment, Alignment,
    AlignmentDiff,
};

#[cfg(feature = "legacy-aligners")]
const MATCH: i32 = 2;
#[cfg(feature = "legacy-aligners")]
const MISMATCH: i32 = -1;
#[cfg(feature = "legacy-aligners")]
const GAP_OPEN: i32 = -5;
#[cfg(feature = "legacy-aligners")]
const GAP_EXT: i32 = -1;
#[cfg(feature = "legacy-aligners")]
const NEG_INF: i32 = i32::MIN / 2;

/// Minimum identity (fraction) for an alignment to be kept.
pub const MIN_IDENTITY: f64 = 0.6;
/// Minimum base-paired columns for an alignment to be kept.
pub const MIN_ALIGNED_LEN: usize = 50;
/// Per-indel-run penalty used only for significance, not reported identity.
const GAP_RUN_SIGNIFICANCE_COST: usize = 20;
/// Minimum aligned span for a secondary flank of a split-query alignment.
#[cfg(feature = "legacy-aligners")]
const MIN_FLANK_LEN: usize = 20;
/// Minimum identity for a secondary flank (it extends an already-accepted
/// primary alignment, so the bar is higher than [`MIN_IDENTITY`]).
#[cfg(feature = "legacy-aligners")]
const MIN_FLANK_IDENTITY: f64 = 0.75;
/// A run of this many non-match columns within [`GARBAGE_WINDOW`] marks a
/// garbage stretch: SW bridged a template region that is absent from the
/// query (split query) with mismatches and gaps.
#[cfg(feature = "legacy-aligners")]
const GARBAGE_CLUSTER: usize = 6;
#[cfg(feature = "legacy-aligners")]
const GARBAGE_WINDOW: usize = 50;

/// Why `align_query_checked` rejected an alignment candidate.
#[derive(Debug, Clone, PartialEq)]
pub enum AlignReject {
    /// No local alignment with a positive score.
    NoSignificantAlignment,
    /// Base-paired columns below [`MIN_ALIGNED_LEN`].
    TooShort { span: usize },
    /// Identity below [`MIN_IDENTITY`].
    LowIdentity { identity: f64, span: usize },
}

/// Traceback-matrix cell budget for a full-template Smith–Waterman run.
/// Above this, alignment goes through seed-and-extend instead. 16M cells
/// keeps debug builds responsive (~0.5 s) while small plasmid × Sanger-read
/// cases stay on the exact full-matrix path.
#[cfg(feature = "legacy-aligners")]
const FULL_SW_CELL_CAP: u64 = 16_000_000;
/// Cell budget for the banded SW around a seeded diagonal. Caps the band
/// width for long queries so the banded pass stays fast in debug builds.
#[cfg(feature = "legacy-aligners")]
const MAX_BANDED_CELLS: usize = 8_000_000;
/// Exact-match anchor length for seed-and-extend.
#[cfg(feature = "legacy-aligners")]
const SEED_K: usize = 15;
/// Seeds more frequent than this are treated as repetitive and ignored.
#[cfg(feature = "legacy-aligners")]
const MAX_SEED_HITS: usize = 100;

/// Append query bases to an alignment's insertion model, merging into an
/// existing anchor at the same template column. Two entries at one column
/// would render on top of each other and, worse, the display walk (and the
/// chromatogram peak numbering that rides on it) keeps only one of them, so
/// the later bases would vanish and every peak after them would shift.
fn push_insertion(insertions: &mut Vec<AlignInsertion>, pos: usize, bases: String) {
    if bases.is_empty() {
        return;
    }
    match insertions.iter_mut().find(|i| i.pos == pos) {
        Some(existing) => existing.bases.push_str(&bases),
        None => insertions.push(AlignInsertion { pos, bases }),
    }
}

fn matches_base(a: u8, b: u8) -> bool {
    a == b && matches!(a, b'A' | b'C' | b'G' | b'T')
}

/// 2-bit encode a k-mer; `None` if any base is not ACGT.
#[cfg(feature = "legacy-aligners")]
fn encode_kmer(s: &[u8]) -> Option<u64> {
    let mut v = 0u64;
    for &b in s {
        let bits = match b {
            b'A' => 0,
            b'C' => 1,
            b'G' => 2,
            b'T' => 3,
            _ => return None,
        };
        v = (v << 2) | bits;
    }
    Some(v)
}

#[cfg_attr(not(feature = "legacy-aligners"), allow(dead_code))]
struct SwResult {
    /// Best local score (from the DP).
    score: i32,
    /// Aligned template chars ('-' = gap in template), 5'→3'.
    t_aln: Vec<u8>,
    /// Aligned query chars ('-' = gap in query), 5'→3'.
    r_aln: Vec<u8>,
    /// Template coordinates (in the possibly doubled template) of the
    /// first and last template-consuming column, inclusive.
    t_start: usize,
    t_end: usize,
    /// Query coordinates of the first and last query base consumed by the
    /// traceback, inclusive.
    r_start: usize,
    r_end: usize,
}

#[cfg(feature = "legacy-aligners")]
fn smith_waterman(t: &[u8], r: &[u8]) -> Option<SwResult> {
    let n = t.len();
    let m = r.len();
    if n == 0 || m == 0 {
        return None;
    }

    // Gotoh affine-gap local alignment. h floors at 0 (local); ix = gap in
    // template (consumes a query base), iy = gap in query (consumes a template
    // base). Per-cell trace byte packs the winning h source (bits 0-1:
    // 0 = stop, 1 = diag, 2 = ix, 3 = iy) plus how each gap state was
    // reached (bit 2: ix extended, bit 3: iy extended) so the traceback can
    // follow a gap run without keeping the gap matrices around.
    let width = n + 1;
    let mut trace = vec![0u8; width * (m + 1)];
    let mut prev = vec![0i32; width];
    let mut cur = vec![0i32; width];
    let mut prev_ix = vec![0i32; width];
    let mut cur_ix = vec![0i32; width];
    let mut best = 0i32;
    let (mut bi, mut bj) = (0usize, 0usize);

    for i in 1..=m {
        cur[0] = 0;
        cur_ix[0] = 0;
        let mut iy = NEG_INF;
        for j in 1..=n {
            let s = if matches_base(r[i - 1], t[j - 1]) {
                MATCH
            } else {
                MISMATCH
            };
            let diag = prev[j - 1] + s;
            let ix_open = prev[j] + GAP_OPEN + GAP_EXT;
            let ix_ext = prev_ix[j] + GAP_EXT;
            let ix = ix_open.max(ix_ext);
            let iy_open = cur[j - 1] + GAP_OPEN + GAP_EXT;
            let iy_ext = iy + GAP_EXT;
            iy = iy_open.max(iy_ext);
            let mut v = 0i32;
            let mut dir = 0u8;
            if diag > v {
                v = diag;
                dir = 1;
            }
            if ix > v {
                v = ix;
                dir = 2;
            }
            if iy > v {
                v = iy;
                dir = 3;
            }
            cur[j] = v;
            cur_ix[j] = ix;
            trace[i * width + j] = dir
                | if ix_ext >= ix_open { 0b100 } else { 0 }
                | if iy_ext >= iy_open { 0b1000 } else { 0 };
            if v > best {
                best = v;
                bi = i;
                bj = j;
            }
        }
        std::mem::swap(&mut prev, &mut cur);
        std::mem::swap(&mut prev_ix, &mut cur_ix);
    }

    if best <= 0 {
        return None;
    }

    let mut t_aln = Vec::new();
    let mut r_aln = Vec::new();
    let (mut i, mut j) = (bi, bj);
    let mut state = trace[i * width + j] & 0b11;
    while i > 0 && j > 0 && state != 0 {
        let code = trace[i * width + j];
        let from = state;
        match from {
            1 => {
                t_aln.push(t[j - 1]);
                r_aln.push(r[i - 1]);
                i -= 1;
                j -= 1;
            }
            2 => {
                t_aln.push(b'-');
                r_aln.push(r[i - 1]);
                i -= 1;
            }
            3 => {
                t_aln.push(t[j - 1]);
                r_aln.push(b'-');
                j -= 1;
            }
            _ => break,
        }
        state = match from {
            2 if code & 0b100 != 0 => 2,
            3 if code & 0b1000 != 0 => 3,
            _ => trace[i * width + j] & 0b11,
        };
    }
    t_aln.reverse();
    r_aln.reverse();

    Some(SwResult {
        score: best,
        t_aln,
        r_aln,
        t_start: j,
        t_end: bj - 1,
        r_start: i,
        r_end: bi - 1,
    })
}

/// Dispatch: full-matrix SW when the traceback matrix fits the cell budget,
/// otherwise seed-and-extend (exact k-mer anchors → windowed SW).
#[cfg(feature = "legacy-aligners")]
fn sw_dispatch(t: &[u8], r: &[u8]) -> Option<SwResult> {
    let cells = (t.len() as u64 + 1) * (r.len() as u64 + 1);
    if cells <= FULL_SW_CELL_CAP {
        smith_waterman(t, r)
    } else {
        smith_waterman_seeded(t, r)
    }
}

/// Banded Smith–Waterman around diagonal `diag` (template_pos − read_pos):
/// only cells with |j − (i + diag)| ≤ band are computed, everything else
/// floors to 0. Returns the best in-band alignment plus an `edge` flag;
/// `edge = true` means the best cell or its traceback runs along the band
/// boundary, so the true optimum may lie outside the band and the caller
/// should widen (windowed full SW) instead of trusting this result.
#[cfg(feature = "legacy-aligners")]
fn smith_waterman_banded(t: &[u8], r: &[u8], diag: i64, band: usize) -> (Option<SwResult>, bool) {
    let n = t.len();
    let m = r.len();
    let width = 2 * band + 1;
    let lo_of = |i: usize| ((diag + i as i64 - band as i64).max(1)) as usize;
    let hi_of = |i: usize| ((diag + i as i64 + band as i64).clamp(0, n as i64)) as usize;

    // prev/cur are indexed by absolute template column; only the band
    // window [lo, hi] is written per row and the left fringe is zeroed, so
    // out-of-band queries always see 0 (the window shifts right by ≤ 1/row).
    // Same packed-trace Gotoh scheme as `smith_waterman`.
    let mut trace = vec![0u8; width * (m + 1)];
    let mut prev = vec![0i32; n + 1];
    let mut cur = vec![0i32; n + 1];
    let mut prev_ix = vec![0i32; n + 1];
    let mut cur_ix = vec![0i32; n + 1];
    let mut best = 0i32;
    let (mut bi, mut bj) = (0usize, 0usize);
    let mut edge = false;

    for i in 1..=m {
        let lo = lo_of(i);
        let hi = hi_of(i);
        if lo > hi {
            continue;
        }
        cur[lo - 1] = 0;
        cur_ix[lo - 1] = 0;
        let mut iy = NEG_INF;
        for j in lo..=hi {
            let s = if matches_base(r[i - 1], t[j - 1]) {
                MATCH
            } else {
                MISMATCH
            };
            let diag_s = prev[j - 1] + s;
            let ix_open = prev[j] + GAP_OPEN + GAP_EXT;
            let ix_ext = prev_ix[j] + GAP_EXT;
            let ix = ix_open.max(ix_ext);
            let iy_open = cur[j - 1] + GAP_OPEN + GAP_EXT;
            let iy_ext = iy + GAP_EXT;
            iy = iy_open.max(iy_ext);
            let mut v = 0i32;
            let mut dir = 0u8;
            if diag_s > v {
                v = diag_s;
                dir = 1;
            }
            if ix > v {
                v = ix;
                dir = 2;
            }
            if iy > v {
                v = iy;
                dir = 3;
            }
            cur[j] = v;
            cur_ix[j] = ix;
            trace[i * width + (j - lo)] = dir
                | if ix_ext >= ix_open { 0b100 } else { 0 }
                | if iy_ext >= iy_open { 0b1000 } else { 0 };
            if v > best {
                best = v;
                bi = i;
                bj = j;
            }
        }
        std::mem::swap(&mut prev, &mut cur);
        std::mem::swap(&mut prev_ix, &mut cur_ix);
    }

    if best <= 0 {
        return (None, true);
    }

    let mut t_aln = Vec::new();
    let mut r_aln = Vec::new();
    let (mut i, mut j) = (bi, bj);
    let mut state = {
        let lo = lo_of(i);
        let c = j.wrapping_sub(lo);
        if c >= width {
            0
        } else {
            trace[i * width + c] & 0b11
        }
    };
    while i > 0 && j > 0 && state != 0 {
        let lo = lo_of(i);
        let c = j.wrapping_sub(lo);
        if c >= width {
            edge = true;
            break;
        }
        if c == 0 || c == width - 1 {
            edge = true;
        }
        let code = trace[i * width + c];
        let from = state;
        match from {
            1 => {
                t_aln.push(t[j - 1]);
                r_aln.push(r[i - 1]);
                i -= 1;
                j -= 1;
            }
            2 => {
                t_aln.push(b'-');
                r_aln.push(r[i - 1]);
                i -= 1;
            }
            3 => {
                t_aln.push(t[j - 1]);
                r_aln.push(b'-');
                j -= 1;
            }
            _ => break,
        }
        state = match from {
            2 if code & 0b100 != 0 => 2,
            3 if code & 0b1000 != 0 => 3,
            _ => {
                let lo = lo_of(i);
                let c = j.wrapping_sub(lo);
                if i == 0 || j == 0 || c >= width {
                    0
                } else {
                    trace[i * width + c] & 0b11
                }
            }
        };
    }
    // Best cell sitting on the band boundary is also untrusted.
    if (bj as i64 - (diag + bi as i64)).unsigned_abs() as usize >= band {
        edge = true;
    }
    t_aln.reverse();
    r_aln.reverse();

    (
        Some(SwResult {
            score: best,
            t_aln,
            r_aln,
            t_start: j,
            t_end: bj - 1,
            r_start: i,
            r_end: bi - 1,
        }),
        edge,
    )
}

/// Seed-and-extend for matrices too large for a full traceback: index
/// template k-mers, vote on the implied diagonal (template_pos − read_pos),
/// then run banded SW around the top diagonals, widening to a query-length
/// windowed full SW when the band is too narrow (indels shift the diagonal
/// mid-query). Returns `None` when no anchor exists (divergent query).
#[cfg(feature = "legacy-aligners")]
fn smith_waterman_seeded(t: &[u8], r: &[u8]) -> Option<SwResult> {
    use std::collections::HashMap;
    let n = t.len();
    let m = r.len();
    if n < SEED_K || m < SEED_K {
        return None;
    }

    let mut index: HashMap<u64, Vec<u32>> = HashMap::with_capacity(n / 2);
    for j in 0..=(n - SEED_K) {
        if let Some(k) = encode_kmer(&t[j..j + SEED_K]) {
            index.entry(k).or_default().push(j as u32);
        }
    }

    let mut votes: HashMap<i64, u32> = HashMap::new();
    for i in 0..=(m - SEED_K) {
        if let Some(kmer) = encode_kmer(&r[i..i + SEED_K]) {
            if let Some(positions) = index.get(&kmer) {
                if positions.len() > MAX_SEED_HITS {
                    continue;
                }
                for &p in positions {
                    *votes.entry(p as i64 - i as i64).or_default() += 1;
                }
            }
        }
    }

    // Deterministic order: vote count desc, then diagonal asc (ties are
    // common on repetitive templates; HashMap iteration order is not stable).
    let mut diagonals: Vec<(i64, u32)> = votes.into_iter().collect();
    diagonals.sort_unstable_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));

    let band = ((m / 8) + 64).min((MAX_BANDED_CELLS / (2 * m + 1)).max(64));
    // Good enough that no other diagonal is worth trying (≈ ≥90% identity).
    let good_enough = MATCH * m as i32 * 9 / 10;
    let mut best: Option<SwResult> = None;
    let mut tried: Vec<i64> = Vec::new();
    let mut edged: Vec<i64> = Vec::new();
    for (diag, _) in diagonals.iter().take(8) {
        // Diagonals within one band of a tried one cover the same cells.
        if tried.iter().any(|d| (d - diag).abs() <= band as i64) {
            continue;
        }
        tried.push(*diag);
        let (res, edge) = smith_waterman_banded(t, r, *diag, band);
        match (res, edge) {
            (Some(sw), false) => {
                if sw.score >= good_enough {
                    return Some(sw);
                }
                if best.as_ref().is_none_or(|b| sw.score > b.score) {
                    best = Some(sw);
                }
            }
            (Some(_), true) | (None, true) => edged.push(*diag),
            (None, false) => {}
        }
    }
    if let Some(sw) = best {
        return Some(sw);
    }

    // Every anchored diagonal hit the band edge (or none scored): widen to a
    // windowed full SW. The margin must absorb the indel-driven diagonal shift.
    let margin = (m / 4 + 32) as i64;
    for diag in edged.into_iter().take(3) {
        let start = (diag - margin).max(0) as usize;
        let end = ((diag + m as i64 + margin).min(n as i64)).max(start as i64) as usize;
        if let Some(mut sw) = smith_waterman(&t[start..end], r) {
            sw.t_start += start;
            sw.t_end += start;
            return Some(sw);
        }
    }
    None
}

/// A [`SwResult`] clipped and rendered into an [`Alignment`], keeping the
/// counts needed to merge several blocks (split-query flanks) afterwards.
#[cfg_attr(not(feature = "legacy-aligners"), allow(dead_code))]
struct BuiltAln {
    aln: Alignment,
    matched: usize,
    /// Base-paired columns (matches + mismatches), excluding both gap types.
    compared: usize,
    /// Clipped template span in the possibly doubled template, inclusive.
    t_start: usize,
    t_end: usize,
    /// Query interval consumed by the traceback, inclusive.
    r_start: usize,
    r_end: usize,
}

/// Build the render-oriented [`Alignment`] from a traceback, or the reason
/// the alignment is too weak to be meaningful.
#[allow(clippy::too_many_arguments)]
fn build_alignment(
    sw: &SwResult,
    oriented_query: String,
    strand: &str,
    query_len: usize,
    tlen: usize,
    min_identity: f64,
    min_span: usize,
) -> Result<BuiltAln, AlignReject> {
    // Clip query-only overhang: leading/trailing columns that don't consume template.
    let lead = sw.t_aln.iter().take_while(|&&c| c == b'-').count();
    let trail = sw.t_aln.iter().rev().take_while(|&&c| c == b'-').count();
    let cols = &sw.t_aln[lead..sw.t_aln.len() - trail];
    let rcols = &sw.r_aln[lead..sw.r_aln.len() - trail];
    if cols.is_empty() {
        return Err(AlignReject::NoSignificantAlignment);
    }

    let t_start = sw.t_start + lead;
    let t_end = sw.t_end - trail;

    let matched = cols
        .iter()
        .zip(rcols)
        .filter(|(&t, &r)| t != b'-' && r != b'-' && matches_base(t, r))
        .count();
    let compared = cols
        .iter()
        .zip(rcols)
        .filter(|(&t, &r)| t != b'-' && r != b'-')
        .count();
    let identity = if compared > 0 {
        matched as f64 / compared as f64
    } else {
        0.0
    };
    let mut gap_runs = 0usize;
    let mut in_gap = false;
    for (&t, &r) in cols.iter().zip(rcols) {
        let gap = t == b'-' || r == b'-';
        if gap && !in_gap {
            gap_runs += 1;
        }
        in_gap = gap;
    }
    let significance_identity =
        matched as f64 / (compared + GAP_RUN_SIGNIFICANCE_COST * gap_runs).max(1) as f64;

    if significance_identity < min_identity {
        return Err(AlignReject::LowIdentity {
            identity: significance_identity,
            span: compared,
        });
    }
    if compared < min_span {
        return Err(AlignReject::TooShort { span: compared });
    }

    let mut segments: Vec<AlignSegment> = Vec::new();
    let mut insertions: Vec<AlignInsertion> = Vec::new();
    let mut consumed = 0usize; // template columns consumed so far within the span
    let mut pending_ins = String::new();

    for (&t, &r) in cols.iter().zip(rcols) {
        if t == b'-' {
            // Gap in template: extra query bases, attached to the next template column.
            pending_ins.push(r as char);
            continue;
        }
        let mapped = (t_start + consumed) % tlen;
        if !pending_ins.is_empty() {
            push_insertion(&mut insertions, mapped, std::mem::take(&mut pending_ins));
        }
        let split = segments
            .last()
            .is_some_and(|s: &AlignSegment| mapped <= s.end);
        if split || segments.is_empty() {
            segments.push(AlignSegment {
                start: mapped,
                end: mapped,
                chars: String::new(),
            });
        }
        let seg = segments.last_mut().unwrap();
        seg.end = mapped;
        seg.chars.push(r as char);
        consumed += 1;
    }
    // Trailing query-only columns were clipped; any leftover pending insertion is dropped.

    Ok(BuiltAln {
        aln: Alignment {
            id: String::new(),
            name: String::new(),
            length: query_len,
            strand: strand.to_string(),
            identity,
            segments,
            insertions,
            seq: oriented_query,
            algorithm: "blast".to_string(),
            quality: None,
            trace_path: None,
        },
        matched,
        compared,
        t_start,
        t_end,
        r_start: sw.r_start,
        r_end: sw.r_end,
    })
}

#[cfg(feature = "legacy-aligners")]
struct FlankHit {
    flank: BuiltAln,
    downstream: bool,
    /// Query bases between the two aligned blocks (oriented coords).
    junction: String,
    /// Template column the second block (in query order) resumes at.
    junction_pos: usize,
}

/// Try to align a leftover query piece (the part the primary block did not
/// consume) as a second flank against the template arc the primary block
/// left unused.
#[allow(clippy::too_many_arguments)]
#[cfg(feature = "legacy-aligners")]
fn find_flank(
    t2: &[u8],
    piece: &[u8],
    piece_offset: usize,
    downstream: bool,
    primary: &BuiltAln,
    oriented: &str,
    strand: &str,
    query_len: usize,
    tlen: usize,
) -> Option<FlankHit> {
    if piece.len() < MIN_FLANK_LEN {
        return None;
    }
    let sw = sw_dispatch(t2, piece)?;
    let flank = build_alignment(
        &sw,
        oriented.to_string(),
        strand,
        query_len,
        tlen,
        MIN_FLANK_IDENTITY,
        MIN_FLANK_LEN,
    )
    .ok()?;
    // The flank must sit on the template arc the primary block did not cover.
    // On a circular template SW may report the flank in either copy of the
    // doubled template, so shift it by whole template lengths onto the copy
    // that lies on the expected side of the primary block.
    if downstream {
        let k = (primary.t_end + 1)
            .saturating_sub(flank.t_start)
            .div_ceil(tlen);
        if flank.t_start + k * tlen <= primary.t_end
            || flank.t_end + k * tlen >= primary.t_start + tlen
        {
            return None;
        }
    } else {
        let k = primary.t_start.saturating_sub(flank.t_end + 1) / tlen;
        if flank.t_end + k * tlen >= primary.t_start
            || flank.t_start + (k + 1) * tlen <= primary.t_end
        {
            return None;
        }
    }

    // Query bases between the two blocks (insert, plus any unalignable
    // low-quality bases) become an insertion at the junction.
    let junction = if downstream {
        &oriented[primary.r_end + 1..piece_offset + flank.r_start]
    } else {
        &oriented[piece_offset + flank.r_end + 1..primary.r_start]
    };
    Some(FlankHit {
        junction_pos: if downstream {
            flank.t_start % tlen
        } else {
            primary.t_start % tlen
        },
        flank,
        downstream,
        junction: junction.to_string(),
    })
}

#[cfg(feature = "legacy-aligners")]
fn merge_flank(primary: BuiltAln, hit: FlankHit) -> Alignment {
    let (first, second) = if hit.downstream {
        (primary, hit.flank)
    } else {
        (hit.flank, primary)
    };
    let matched = first.matched + second.matched;
    let compared = first.compared + second.compared;

    let BuiltAln {
        aln: mut merged, ..
    } = first;
    let second = second.aln;
    merged.identity = matched as f64 / compared as f64;
    if !hit.junction.is_empty() {
        push_insertion(&mut merged.insertions, hit.junction_pos, hit.junction);
    }
    merged.segments.extend(second.segments);
    merged.insertions.extend(second.insertions);
    merged
}

/// Confident core of a clipped alignment: trim end stretches where
/// mismatches/gaps cluster (≥ [`GARBAGE_CLUSTER`] non-match columns within
/// [`GARBAGE_WINDOW`]), which is how SW renders a template region that is
/// absent from the query. Returns `(left, right)` column bounds into the
/// clipped columns; `(0, cols.len())` when the whole block is confident.
#[cfg(feature = "legacy-aligners")]
fn confident_core(cols: &[u8], rcols: &[u8]) -> (usize, usize) {
    let bads: Vec<usize> = cols
        .iter()
        .zip(rcols)
        .enumerate()
        .filter(|(_, (&t, &r))| !(t != b'-' && r != b'-' && matches_base(t, r)))
        .map(|(i, _)| i)
        .collect();
    let mut left = 0;
    let mut right = cols.len();
    if bads.len() >= GARBAGE_CLUSTER {
        let is_cluster = |w: &[usize]| w[GARBAGE_CLUSTER - 1] - w[0] < GARBAGE_WINDOW;
        if let Some(w) = bads.windows(GARBAGE_CLUSTER).find(|w| is_cluster(w)) {
            right = w[0];
        }
        if let Some(w) = bads
            .windows(GARBAGE_CLUSTER)
            .rev()
            .find(|w| is_cluster(w) && w[GARBAGE_CLUSTER - 1] < right)
        {
            left = w[GARBAGE_CLUSTER - 1] + 1;
        }
        if left >= right {
            // A single cluster: keep the longer confident side.
            let w0 = bads
                .windows(GARBAGE_CLUSTER)
                .find(|w| is_cluster(w))
                .unwrap()[0];
            let w1 = bads
                .windows(GARBAGE_CLUSTER)
                .rev()
                .find(|w| is_cluster(w))
                .unwrap()[GARBAGE_CLUSTER - 1]
                + 1;
            if w0 >= cols.len() - w1 {
                left = 0;
                right = w0;
            } else {
                left = w1;
                right = cols.len();
            }
        }
    }
    (left, right)
}

/// Split-query path for a primary traceback that bridged a large absent
/// template region: trim the block back to its confident core, then re-align
/// the remaining query piece against the template arc the core left unused.
#[cfg(feature = "legacy-aligners")]
fn split_at_garbage(
    sw: &SwResult,
    t2: &[u8],
    oriented: &str,
    strand: &str,
    query_len: usize,
    tlen: usize,
) -> Option<Alignment> {
    let lead = sw.t_aln.iter().take_while(|&&c| c == b'-').count();
    let trail = sw.t_aln.iter().rev().take_while(|&&c| c == b'-').count();
    let cols = &sw.t_aln[lead..sw.t_aln.len() - trail];
    let rcols = &sw.r_aln[lead..sw.r_aln.len() - trail];
    let (l, r) = confident_core(cols, rcols);
    if l == 0 && r == cols.len() {
        return None;
    }
    // Confident core bounded by template-consuming columns on both sides.
    let sub = &cols[l..r];
    let c0 = l + sub.iter().position(|&c| c != b'-')?;
    let c1 = l + sub.iter().rposition(|&c| c != b'-')? + 1;
    let t_base = sw.t_start + lead;
    let r_base = sw.r_start + lead;
    let t_skip: usize = cols[..c0].iter().filter(|&&c| c != b'-').count();
    let t_take: usize = cols[c0..c1].iter().filter(|&&c| c != b'-').count();
    let r_skip: usize = rcols[..c0].iter().filter(|&&c| c != b'-').count();
    let r_take: usize = rcols[c0..c1].iter().filter(|&&c| c != b'-').count();
    let trimmed = SwResult {
        score: sw.score,
        t_aln: cols[c0..c1].to_vec(),
        r_aln: rcols[c0..c1].to_vec(),
        t_start: t_base + t_skip,
        t_end: t_base + t_skip + t_take - 1,
        r_start: r_base + r_skip,
        r_end: r_base + r_skip + r_take - 1,
    };
    let core = build_alignment(
        &trimmed,
        oriented.to_string(),
        strand,
        query_len,
        tlen,
        MIN_IDENTITY,
        MIN_ALIGNED_LEN,
    )
    .ok()?;
    let query = oriented.as_bytes();
    let hit = find_flank(
        t2,
        &query[core.r_end + 1..],
        core.r_end + 1,
        true,
        &core,
        oriented,
        strand,
        query_len,
        tlen,
    )
    .or_else(|| {
        find_flank(
            t2,
            &query[..core.r_start],
            0,
            false,
            &core,
            oriented,
            strand,
            query_len,
            tlen,
        )
    })?;
    Some(merge_flank(core, hit))
}

/// Align one query orientation, then look for a second flank in the query
/// bases the primary block left unaligned (split query: two template flanks
/// with a large internal template region absent from the query).
#[cfg(feature = "legacy-aligners")]
fn align_oriented(
    t2: &[u8],
    oriented: &str,
    strand: &str,
    query_len: usize,
    tlen: usize,
) -> Result<Alignment, AlignReject> {
    let sw = sw_dispatch(t2, oriented.as_bytes()).ok_or(AlignReject::NoSignificantAlignment)?;
    if let Some(aln) = split_at_garbage(&sw, t2, oriented, strand, query_len, tlen) {
        return Ok(aln);
    }
    let primary = build_alignment(
        &sw,
        oriented.to_string(),
        strand,
        query_len,
        tlen,
        MIN_IDENTITY,
        MIN_ALIGNED_LEN,
    )?;
    let r = oriented.as_bytes();
    let hit = find_flank(
        t2,
        &r[primary.r_end + 1..],
        primary.r_end + 1,
        true,
        &primary,
        oriented,
        strand,
        query_len,
        tlen,
    )
    .or_else(|| {
        find_flank(
            t2,
            &r[..primary.r_start],
            0,
            false,
            &primary,
            oriented,
            strand,
            query_len,
            tlen,
        )
    });
    Ok(match hit {
        Some(h) => merge_flank(primary, h),
        None => primary.aln,
    })
}

/// Machine-readable difference details derived from an [`Alignment`] model
/// (no re-alignment): per-position mismatches, grouped deletions and
/// insertions. All coordinates are 0-based template coordinates; a deletion
/// that straddles the circular origin is merged into a single entry.
pub fn alignment_diff(a: &Alignment, template: &str) -> AlignmentDiff {
    let tbytes = template.as_bytes();
    let tlen = tbytes.len();
    let mut mismatches: Vec<AlignMismatch> = Vec::new();
    let mut deletions: Vec<AlignDeletion> = Vec::new();

    for seg in &a.segments {
        let mut run_start: Option<usize> = None;
        for (i, ch) in seg.chars.bytes().enumerate() {
            let pos = seg.start + i;
            if ch == b'-' {
                if run_start.is_none() {
                    run_start = Some(pos);
                }
                continue;
            }
            if let Some(rs) = run_start.take() {
                deletions.push(deletion_at(tbytes, rs, pos - 1));
            }
            let tb = tbytes.get(pos).copied();
            if tb.is_none_or(|t| t.to_ascii_uppercase() != ch) {
                mismatches.push(AlignMismatch {
                    pos,
                    template_base: tb.map_or_else(String::new, |b| (b as char).to_string()),
                    read_base: (ch as char).to_string(),
                });
            }
        }
        if let Some(rs) = run_start.take() {
            deletions.push(deletion_at(tbytes, rs, seg.end));
        }
    }

    // Template gap between consecutive segments (split-query flanks): the
    // region absent from the query between two blocks, reported as a deletion.
    if tlen > 0 {
        for w in a.segments.windows(2) {
            let gap = (w[1].start + tlen - w[0].end - 1) % tlen;
            if gap == 0 {
                continue;
            }
            let start = (w[0].end + 1) % tlen;
            deletions.push(AlignDeletion {
                pos: start,
                length: gap,
                bases: (0..gap)
                    .map(|k| tbytes[(start + k) % tlen] as char)
                    .collect(),
            });
        }
    }

    if tlen > 0 {
        for k in 0..deletions.len().saturating_sub(1) {
            if deletions[k].pos + deletions[k].length == tlen && deletions[k + 1].pos == 0 {
                let tail = deletions.swap_remove(k + 1);
                deletions[k].length += tail.length;
                deletions[k].bases.push_str(&tail.bases);
                break;
            }
        }
    }

    AlignmentDiff {
        mismatches,
        deletions,
        insertions: a
            .insertions
            .iter()
            .map(|i| AlignInsertionDetail {
                pos: i.pos,
                bases: i.bases.clone(),
                length: i.bases.len(),
            })
            .collect(),
        aligned_length: a.segments.iter().map(|s| s.end - s.start + 1).sum(),
    }
}

fn deletion_at(tbytes: &[u8], start: usize, end: usize) -> AlignDeletion {
    AlignDeletion {
        pos: start,
        length: end - start + 1,
        bases: (start..=end)
            .filter_map(|p| tbytes.get(p).map(|b| *b as char))
            .collect(),
    }
}

/// Align `query` against `template`, returning the better orientation, or the
/// reason no alignment is significant. A strong forward match (identity
/// ≥ 0.9) is returned immediately; otherwise the reverse complement is
/// aligned too and the better orientation wins.
#[cfg(feature = "legacy-aligners")]
pub fn align_query_checked(
    template: &str,
    query: &str,
    circular: bool,
) -> Result<Alignment, AlignReject> {
    let mut aln = align_query_checked_raw(template, query, circular)?;
    left_align_indels(
        &mut aln,
        &template.to_ascii_uppercase(),
        template.len(),
        circular,
    );
    anchor_loose_ends(&mut aln, template.len(), circular);
    aln.algorithm = AlignAlgorithm::SmithWaterman.as_str().to_string();
    Ok(aln)
}

#[cfg(feature = "legacy-aligners")]
fn align_query_checked_raw(
    template: &str,
    query: &str,
    circular: bool,
) -> Result<Alignment, AlignReject> {
    let t = template.to_ascii_uppercase();
    let r = query.to_ascii_uppercase();
    let tlen = t.len();
    if tlen == 0 || r.is_empty() {
        return Err(AlignReject::NoSignificantAlignment);
    }

    let t2 = if circular { format!("{}{}", t, t) } else { t };
    let fwd = align_oriented(t2.as_bytes(), &r, "+", query.len(), tlen);
    if let Ok(ref a) = fwd {
        if a.identity >= 0.9 {
            return fwd;
        }
    }

    let rc = crate::utils::reverse_complement(&r);
    let rev = align_oriented(t2.as_bytes(), &rc, "-", query.len(), tlen);

    match (fwd, rev) {
        (Ok(f), Ok(v)) => {
            let fq = f.identity
                * f.segments
                    .iter()
                    .map(|s| s.end - s.start + 1)
                    .sum::<usize>() as f64;
            let vq = v.identity
                * v.segments
                    .iter()
                    .map(|s| s.end - s.start + 1)
                    .sum::<usize>() as f64;
            if vq > fq {
                Ok(v)
            } else {
                Ok(f)
            }
        }
        (Ok(f), Err(_)) => Ok(f),
        (Err(_), Ok(v)) => Ok(v),
        (Err(fe), Err(ve)) => Err(better_reject(fe, ve)),
    }
}

fn better_reject(a: AlignReject, b: AlignReject) -> AlignReject {
    let rank = |r: &AlignReject| match r {
        AlignReject::LowIdentity { .. } => 2,
        AlignReject::TooShort { .. } => 1,
        AlignReject::NoSignificantAlignment => 0,
    };
    if rank(&b) > rank(&a) {
        b
    } else {
        a
    }
}

/// Align `query` against `template`. A strong forward match (identity ≥ 0.9)
/// is returned immediately; otherwise the reverse complement is aligned too
/// and the better orientation wins. Returns `None` when neither works.
#[cfg(feature = "legacy-aligners")]
pub fn align_query(template: &str, query: &str, circular: bool) -> Option<Alignment> {
    align_query_checked(template, query, circular).ok()
}

/// Alignment algorithm selectable by the user. `SnapGene` chains exact seeds
/// and applies local Smith–Waterman refinement; `BlastN` is the BLAST engine
/// ported from GenePad; `SmithWaterman` is the original local aligner.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AlignAlgorithm {
    #[default]
    SnapGene,
    SmithWaterman,
    BlastN,
}

impl AlignAlgorithm {
    /// Parse the wire/UI spelling; accepts "hybrid", "sw" and "blastn" aliases.
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "snapgene" | "hybrid" | "seed-and-extend" => Some(Self::SnapGene),
            "smith-waterman" | "sw" => Some(Self::SmithWaterman),
            "blast" | "blastn" => Some(Self::BlastN),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::SnapGene => "snapgene",
            Self::SmithWaterman => "smith-waterman",
            Self::BlastN => "blast",
        }
    }
}

/// `align_query_checked` with an explicit algorithm.
pub fn align_query_checked_with(
    template: &str,
    query: &str,
    circular: bool,
    algorithm: AlignAlgorithm,
) -> Result<Alignment, AlignReject> {
    align_query_checked_with_quality(template, query, None, circular, algorithm)
}

pub fn align_query_checked_with_quality(
    template: &str,
    query: &str,
    quality: Option<&[u8]>,
    circular: bool,
    algorithm: AlignAlgorithm,
) -> Result<Alignment, AlignReject> {
    align_query_with_shared_index(template, query, quality, circular, algorithm, None)
}

fn align_query_with_shared_index(
    template: &str,
    query: &str,
    quality: Option<&[u8]>,
    circular: bool,
    _algorithm: AlignAlgorithm,
    shared: Option<&snapgene::SnapGeneAligner>,
) -> Result<Alignment, AlignReject> {
    let quality = quality.filter(|q| q.len() == query.len());
    #[cfg(feature = "legacy-aligners")]
    let algorithm = _algorithm;
    #[cfg(not(feature = "legacy-aligners"))]
    let algorithm = AlignAlgorithm::SnapGene;
    let local = (algorithm == AlignAlgorithm::SnapGene && shared.is_none())
        .then(|| snapgene::SnapGeneAligner::new(template, circular));
    let hybrid = shared.or(local.as_ref());
    let mut alignment = match algorithm {
        AlignAlgorithm::SnapGene => hybrid
            .expect("SnapGene aligner initialized")
            .align_with_quality(query, quality),
        #[cfg(feature = "legacy-aligners")]
        AlignAlgorithm::SmithWaterman => align_query_checked(template, query, circular),
        #[cfg(feature = "legacy-aligners")]
        AlignAlgorithm::BlastN => blast_align_query(template, query, circular),
        #[cfg(not(feature = "legacy-aligners"))]
        _ => unreachable!("the algorithm is unified before dispatch"),
    }?;
    alignment.quality = quality.map(|q| {
        if alignment.strand == "-" {
            q.iter().rev().copied().collect()
        } else {
            q.to_vec()
        }
    });
    alignment.algorithm = algorithm.as_str().to_string();
    Ok(alignment)
}

pub fn align_queries_with_quality(
    template: &str,
    queries: &[(String, Option<Vec<u8>>)],
    circular: bool,
    algorithm: AlignAlgorithm,
) -> Vec<Result<Alignment, AlignReject>> {
    use rayon::prelude::*;

    queries
        .par_iter()
        .map_init(
            || snapgene::SnapGeneAligner::new(template, circular),
            |aligner, (query, quality)| {
                align_query_with_shared_index(
                    template,
                    query,
                    quality.as_deref(),
                    circular,
                    algorithm,
                    Some(aligner),
                )
            },
        )
        .collect()
}

/// Slide every indel run to its 5'-most equivalent position. A gap can sit
/// anywhere inside a repeat or homopolymer without changing the alignment
/// score, and the DP's tie-breaking picks one of those positions arbitrarily —
/// which is how two stretches that match each other end up drawn a few bases
/// out of step. Sliding each run upstream while the swap stays score-neutral
/// (the base before the run equals the run's last base) is the standard
/// canonicalisation: it never changes the query's base order.
fn left_align_indels(aln: &mut Alignment, template: &str, tlen: usize, circular: bool) {
    let t = template.as_bytes();
    if tlen == 0 {
        return;
    }
    // Insertions: the run sits before template column `pos`; shift it upstream
    // while the template base there equals the run's last base.
    for ins in aln.insertions.iter_mut() {
        if ins.bases.is_empty() {
            continue;
        }
        let mut pos = if !circular && ins.pos == tlen {
            tlen
        } else {
            ins.pos % tlen
        };
        let mut bases: Vec<u8> = ins.bases.bytes().collect();
        let mut shifts = 0usize;
        while shifts < tlen {
            let prev = (pos + tlen - 1) % tlen;
            if t.get(prev) != bases.last() {
                break;
            }
            let last = bases.pop().unwrap();
            bases.insert(0, last);
            pos = prev;
            shifts += 1;
        }
        ins.pos = pos;
        ins.bases = String::from_utf8_lossy(&bases).into_owned();
    }
    // Deletions: a '-' run covers template columns; shift it upstream while
    // the base before the run equals the run's last base (a rotation of the
    // template letters the run spans, so the query's bases are untouched).
    for seg in aln.segments.iter_mut() {
        let chars: Vec<u8> = seg.chars.bytes().collect();
        if chars.is_empty() {
            continue;
        }
        let mut out = chars.clone();
        let mut i = 0usize;
        while i < out.len() {
            if out[i] != b'-' {
                i += 1;
                continue;
            }
            let start = i;
            while i < out.len() && out[i] == b'-' {
                i += 1;
            }
            let end = i; // exclusive
            let mut vs = start;
            let mut ve = end;
            let mut guard = 0usize;
            while vs > 0 && guard < tlen {
                let before = (seg.start + vs - 1) % tlen;
                let last = (seg.start + ve - 1) % tlen;
                if t.get(before) != t.get(last) {
                    break;
                }
                vs -= 1;
                ve -= 1;
                guard += 1;
            }
            if vs != start {
                let moved = out[start..end].to_vec();
                for k in (vs..start).rev() {
                    out[k + (end - start)] = out[k];
                }
                for (k, b) in moved.iter().enumerate() {
                    out[vs + k] = *b;
                }
            }
        }
        seg.chars = String::from_utf8_lossy(&out).into_owned();
    }
}

/// The query bases the display walk emits, in walk order: per segment column,
/// insertions anchored there first, then the char unless it is a query gap,
/// then any insertions the walk never reached. Mirrors the frontend's
/// `buildColumnAnchors`.
fn walked_query(aln: &Alignment) -> String {
    let mut out = String::new();
    let mut used = vec![false; aln.insertions.len()];
    for seg in &aln.segments {
        for (k, ch) in seg.chars.chars().enumerate() {
            let col = seg.start + k;
            for (i, ins) in aln.insertions.iter().enumerate() {
                if !used[i] && ins.pos == col {
                    used[i] = true;
                    out.push_str(&ins.bases);
                }
            }
            if ch != '-' {
                out.push(ch);
            }
        }
    }
    let terminal = aln.segments.last().map(|seg| seg.end + 1);
    for (i, ins) in aln.insertions.iter().enumerate() {
        if !used[i] && Some(ins.pos) == terminal {
            used[i] = true;
            out.push_str(&ins.bases);
        }
    }
    for (i, ins) in aln.insertions.iter().enumerate() {
        if !used[i] {
            out.push_str(&ins.bases);
        }
    }
    out
}

/// Anchor query bases the traceback left out at the ends of the model (short
/// unalignable stretches the flank search rejects). The display numbers query
/// bases by walking the model and indexes the chromatogram peaks with that
/// number, so a dropped *leading* stretch would shift every peak of that query.
fn anchor_loose_ends(aln: &mut Alignment, tlen: usize, circular: bool) {
    if tlen == 0 || aln.seq.is_empty() || aln.segments.is_empty() {
        return;
    }
    let walked = walked_query(aln);
    if walked == aln.seq {
        return;
    }
    let Some(start) = aln.seq.find(&walked) else {
        return;
    };
    let lead = aln.seq[..start].to_string();
    let trail = aln.seq[start + walked.len()..].to_string();
    if !lead.is_empty() {
        let pos = aln.segments[0].start % tlen;
        push_insertion(&mut aln.insertions, pos, lead);
    }
    if !trail.is_empty() {
        let end = aln.segments.last().unwrap().end + 1;
        let pos = if circular && end % tlen != 0 {
            end % tlen
        } else {
            end
        };
        let collides = aln.segments.iter().any(|s| pos >= s.start && pos <= s.end);
        if !collides {
            push_insertion(&mut aln.insertions, pos, trail);
        }
    }
}

/// `align_query` with an explicit algorithm.
pub fn align_query_with(
    template: &str,
    query: &str,
    circular: bool,
    algorithm: AlignAlgorithm,
) -> Option<Alignment> {
    align_query_checked_with(template, query, circular, algorithm).ok()
}

pub fn align_query_with_quality(
    template: &str,
    query: &str,
    quality: Option<&[u8]>,
    circular: bool,
    algorithm: AlignAlgorithm,
) -> Option<Alignment> {
    align_query_checked_with_quality(template, query, quality, circular, algorithm).ok()
}

/// blastn path: full-length fast paths against the linear template first
/// (they include a rotation search for circular references), then the local
/// engine against the doubled template when circular — a query spanning the
/// circular origin must stay colinear on the doubled subject, which the
/// linear subject cannot offer. The colinear hit chain of the dominant
/// strand becomes the multi-segment [`Alignment`].
#[cfg(feature = "legacy-aligners")]
fn blast_align_query(
    template: &str,
    query: &str,
    circular: bool,
) -> Result<Alignment, AlignReject> {
    let mut aln = blast_align_query_raw(template, query, circular)?;
    left_align_indels(
        &mut aln,
        &template.to_ascii_uppercase(),
        template.len(),
        circular,
    );
    anchor_loose_ends(&mut aln, template.len(), circular);
    Ok(aln)
}

#[cfg(feature = "legacy-aligners")]
fn blast_align_query_raw(
    template: &str,
    query: &str,
    circular: bool,
) -> Result<Alignment, AlignReject> {
    let t = template.to_ascii_uppercase();
    let r = query.to_ascii_uppercase();
    let tlen = t.len();
    if tlen == 0 || r.is_empty() {
        return Err(AlignReject::NoSignificantAlignment);
    }

    let hits = blastn::full_length_hits(t.as_bytes(), r.as_bytes())
        .map(|hit| vec![hit])
        .or_else(|| {
            let subject: Vec<u8> = if circular {
                let mut s = Vec::with_capacity(2 * tlen);
                s.extend_from_slice(t.as_bytes());
                s.extend_from_slice(t.as_bytes());
                s
            } else {
                t.as_bytes().to_vec()
            };
            let hits = blastn::local_hits(&subject, r.as_bytes());
            (!hits.is_empty()).then_some(hits)
        })
        .ok_or(AlignReject::NoSignificantAlignment)?;

    let minus = hits
        .first()
        .is_some_and(|h| h.strand == blastn::Strand::Minus);
    let oriented = if minus {
        crate::utils::reverse_complement(&r)
    } else {
        r.clone()
    };

    let mut segments: Vec<AlignSegment> = Vec::new();
    let mut insertions: Vec<AlignInsertion> = Vec::new();
    let mut pending_ins = String::new();
    let mut matched = 0usize;
    let mut compared = 0usize;
    let mut prev_q_last: Option<u64> = None;

    // Leading query bases before the first hit (adapter/junk tail): stored as
    // an insertion anchored at the first hit's first template column, exactly
    // like GenePad's leading gapSegment — every query base must be either in a
    // hit column or an insertion, or the chromatogram mapping would shift.
    if hits[0].columns.iter().any(|c| c.query_base != b'-') {
        let first_q = hits[0]
            .columns
            .iter()
            .filter(|c| c.query_base != b'-')
            .map(|c| c.query_position)
            .min()
            .unwrap_or(1);
        if first_q > 1 {
            pending_ins.push_str(&oriented[..(first_q - 1) as usize]);
        }
    }

    fn push_template_col(
        segments: &mut Vec<AlignSegment>,
        insertions: &mut Vec<AlignInsertion>,
        pending_ins: &mut String,
        ref_position: u64,
        base: u8,
        tlen: usize,
    ) {
        let mapped = (ref_position as usize - 1) % tlen;
        if !pending_ins.is_empty() {
            push_insertion(insertions, mapped, std::mem::take(pending_ins));
        }
        // New segment on a circular wrap (mapped <= last end) or on a
        // forward template gap between two colinear hits (last end + 1 <
        // mapped); within one hit consecutive template columns are
        // contiguous, so anything else extends the current segment.
        let split = segments
            .last()
            .is_some_and(|s| mapped <= s.end || mapped > s.end + 1);
        if split || segments.is_empty() {
            segments.push(AlignSegment {
                start: mapped,
                end: mapped,
                chars: String::new(),
            });
        }
        let seg = segments.last_mut().unwrap();
        seg.end = mapped;
        seg.chars.push(base as char);
    }

    for hit in &hits {
        // Query bases between the previous hit's last consumed base and this
        // hit's first: the junction insertion (real inserted sequence plus
        // any unalignable low-quality bases), anchored at the template
        // column this hit resumes at.
        if let Some(prev) = prev_q_last {
            let q_first = hit
                .columns
                .iter()
                .filter(|c| c.query_base != b'-')
                .map(|c| c.query_position)
                .min();
            if let Some(first) = q_first {
                if first > prev {
                    pending_ins.push_str(&oriented[prev as usize..(first - 1) as usize]);
                }
            }
        }
        for col in &hit.columns {
            match col.col_type {
                blastn::ColType::Match => {
                    matched += 1;
                    compared += 1;
                    push_template_col(
                        &mut segments,
                        &mut insertions,
                        &mut pending_ins,
                        col.ref_position,
                        col.query_base,
                        tlen,
                    );
                }
                blastn::ColType::Mismatch => {
                    compared += 1;
                    push_template_col(
                        &mut segments,
                        &mut insertions,
                        &mut pending_ins,
                        col.ref_position,
                        col.query_base,
                        tlen,
                    );
                }
                blastn::ColType::Deletion => push_template_col(
                    &mut segments,
                    &mut insertions,
                    &mut pending_ins,
                    col.ref_position,
                    b'-',
                    tlen,
                ),
                blastn::ColType::Insertion => pending_ins.push(col.query_base as char),
            }
        }
        prev_q_last = hit
            .columns
            .iter()
            .filter(|c| c.query_base != b'-')
            .map(|c| c.query_position)
            .max()
            .or(prev_q_last);
    }
    // Keep the terminal anchor after a full circular walk; other circular
    // positions map back into the template.
    if let Some(last_q) = prev_q_last {
        let tail = &oriented[(last_q as usize).min(oriented.len())..];
        if !tail.is_empty() {
            if let Some(last_seg) = segments.last() {
                let end = last_seg.end + 1;
                let pos = if circular && end % tlen != 0 {
                    end % tlen
                } else {
                    end
                };
                let collides = segments.iter().any(|s| pos >= s.start && pos <= s.end);
                if !collides {
                    push_insertion(&mut insertions, pos, tail.to_string());
                }
            }
        }
    }

    let identity = if compared > 0 {
        matched as f64 / compared as f64
    } else {
        0.0
    };

    if identity < MIN_IDENTITY {
        return Err(AlignReject::LowIdentity {
            identity,
            span: compared,
        });
    }
    if compared < MIN_ALIGNED_LEN {
        return Err(AlignReject::TooShort { span: compared });
    }

    Ok(Alignment {
        id: String::new(),
        name: String::new(),
        length: r.len(),
        strand: if minus {
            "-".to_string()
        } else {
            "+".to_string()
        },
        identity,
        segments,
        insertions,
        seq: oriented,
        algorithm: "blast".to_string(),
        quality: None,
        trace_path: None,
    })
}

/// Next free incrementing alignment id (`aln-1`, `aln-2`, ...).
pub fn next_alignment_id(existing: &[Alignment]) -> String {
    let mut n = existing.len() + 1;
    while existing.iter().any(|a| a.id == format!("aln-{}", n)) {
        n += 1;
    }
    format!("aln-{}", n)
}

/// Re-run every stored alignment against the current template after a
/// sequence edit. Each alignment keeps its id/name/trace_path (and its
/// stored oriented query `seq`, which is the alignment input); an alignment
/// that no longer aligns keeps its previous blocks so the display stays an
/// honest stale snapshot rather than vanishing.
pub fn realign_project(p: &mut crate::models::ProjectData) {
    realign_project_with(p, AlignAlgorithm::default());
}

/// `realign_project` with an explicit algorithm (the UI's alignment-engine
/// setting), for the on-demand "re-align" action.
pub fn realign_project_with(p: &mut crate::models::ProjectData, algorithm: AlignAlgorithm) {
    if !p.is_dna() || p.sequence.is_empty() || p.alignments.is_empty() {
        return;
    }
    let circular = p.topology == "circular";
    let template = p.sequence.clone();
    let hybrid = (algorithm == AlignAlgorithm::SnapGene)
        .then(|| snapgene::SnapGeneAligner::new(&template, circular));
    for aln in &mut p.alignments {
        if aln.seq.is_empty() {
            continue;
        }
        // Realign the query in its original orientation: the stored `seq` is
        // already oriented for display, so feeding it straight back would make
        // the engine report it on the plus strand — flipping `strand`, which
        // is what the frontend orients the chromatogram by, and mirroring
        // every peak of a minus-strand query. Rebuild the raw query from the
        // stored strand and let the engine decide the orientation again.
        let raw = if aln.strand == "-" {
            crate::utils::reverse_complement(&aln.seq)
        } else {
            aln.seq.clone()
        };
        let raw_quality = aln.quality.as_deref().map(|q| {
            if aln.strand == "-" {
                q.iter().rev().copied().collect::<Vec<_>>()
            } else {
                q.to_vec()
            }
        });
        let result = if let Some(aligner) = &hybrid {
            aligner.align_with_quality(&raw, raw_quality.as_deref())
        } else {
            align_query_checked_with_quality(
                &template,
                &raw,
                raw_quality.as_deref(),
                circular,
                algorithm,
            )
        };
        let Ok(mut fresh) = result else {
            continue;
        };
        fresh.id = aln.id.clone();
        fresh.name = aln.name.clone();
        fresh.trace_path = aln.trace_path.clone();
        *aln = fresh;
    }
}

#[cfg(all(test, feature = "legacy-aligners"))]
mod tests {
    use super::*;

    /// Non-repetitive pseudo-random template (LCG over ACGT).
    fn make_template(len: usize, seed: u64) -> String {
        let mut x = seed;
        (0..len)
            .map(|_| {
                x = x
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                b"ACGT"[(x >> 33) as usize & 3] as char
            })
            .collect()
    }

    /// Higher-quality random template (splitmix64): the LCG above correlates
    /// with itself at kilobase offsets, which lets SW bridge large deletions
    /// and defeats the split-query tests.
    fn make_template_smx(len: usize, seed: u64) -> String {
        let mut x = seed;
        (0..len)
            .map(|_| {
                x = x.wrapping_add(0x9E3779B97F4A7C15);
                let mut z = x;
                z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
                z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
                z ^= z >> 31;
                b"ACGT"[(z & 3) as usize] as char
            })
            .collect()
    }

    #[test]
    fn test_perfect_match() {
        let t = make_template(200, 7);
        let query = &t[50..120];
        let aln = align_query(&t, query, false).unwrap();
        assert_eq!(aln.strand, "+");
        assert_eq!(aln.length, 70);
        assert!((aln.identity - 1.0).abs() < 1e-9);
        assert_eq!(aln.segments.len(), 1);
        assert_eq!(aln.segments[0].start, 50);
        assert_eq!(aln.segments[0].end, 119);
        assert_eq!(aln.segments[0].chars, t[50..120]);
        assert!(aln.insertions.is_empty());
    }

    #[test]
    fn test_read_with_deletion() {
        let t = make_template(200, 11);
        // 5 bp deleted from the middle of the query
        let query = format!("{}{}", &t[50..100], &t[105..120]);
        let aln = align_query(&t, &query, false).unwrap();
        assert_eq!(aln.segments.len(), 1);
        assert_eq!(aln.segments[0].start, 50);
        assert_eq!(aln.segments[0].end, 119);
        assert_eq!(aln.segments[0].chars.len(), 70);
        assert!(aln.segments[0].chars.contains("-----"));
        assert!(aln.insertions.is_empty());
        assert!(aln.identity >= 0.6);
    }

    #[test]
    fn test_read_with_insertion() {
        let mut t = make_template(200, 13);
        // Keep G out of the flanking columns so the 5xG insertion cannot
        // slide into an equally-scored position.
        for i in [98, 99, 100] {
            if t.as_bytes()[i] == b'G' {
                t.replace_range(i..i + 1, "A");
            }
        }
        let query = format!("{}GGGGG{}", &t[50..100], &t[100..120]);
        let aln = align_query(&t, &query, false).unwrap();
        assert_eq!(aln.segments.len(), 1);
        assert_eq!(aln.segments[0].start, 50);
        assert_eq!(aln.segments[0].end, 119);
        assert!(!aln.segments[0].chars.contains('-'));
        assert_eq!(aln.insertions.len(), 1);
        assert_eq!(aln.insertions[0].pos, 100);
        assert_eq!(aln.insertions[0].bases, "GGGGG");
        assert!(aln.identity >= 0.6);
    }

    /// A long pure insertion must surface as ONE insertion block: with the
    /// old linear gap penalty the aligner anchored scattered chance matches
    /// inside the inserted chunk and shattered it into many 1-10 bp runs.
    #[test]
    fn test_long_insertion_consolidates() {
        let t = make_template_smx(3000, 99);
        let insert = make_template_smx(55, 12345);
        let query = format!("{}{}{}", &t[500..1000], insert, &t[1000..2500]);
        let aln = align_query(&t, &query, false).unwrap();
        assert_eq!(aln.segments.len(), 1);
        assert_eq!(aln.insertions.len(), 1, "{:?}", aln.insertions);
        assert_eq!(aln.insertions[0].bases.len(), insert.len());
        assert!(aln.insertions[0].pos.abs_diff(1000) <= 2);
    }

    /// Seeded path (matrix above FULL_SW_CELL_CAP): same consolidation.
    #[test]
    fn test_long_insertion_consolidates_seeded() {
        let t = make_template_smx(9000, 7);
        let insert = make_template_smx(120, 999);
        let query = format!("{}{}{}", &t[2000..4000], insert, &t[4000..7000]);
        let aln = align_query(&t, &query, false).unwrap();
        assert_eq!(aln.insertions.len(), 1, "{:?}", aln.insertions);
        assert_eq!(aln.insertions[0].bases.len(), insert.len());
        assert!(aln.insertions[0].pos.abs_diff(4000) <= 2);
    }

    #[test]
    fn test_reverse_complement_match() {
        let t = make_template(200, 17);
        let query = crate::utils::reverse_complement(&t[50..120]);
        let aln = align_query(&t, &query, false).unwrap();
        assert_eq!(aln.strand, "-");
        // seq is stored as oriented for display: rev-comp of the raw query.
        assert_eq!(aln.seq, t[50..120]);
        assert_eq!(aln.segments.len(), 1);
        assert_eq!(aln.segments[0].start, 50);
        assert_eq!(aln.segments[0].end, 119);
        assert!((aln.identity - 1.0).abs() < 1e-9);
    }

    #[test]
    fn test_realign_project_after_template_deletion() {
        let t = make_template_smx(1200, 42);
        let query = t[300..1000].to_string();
        let aln = align_query_checked_with(&t, &query, false, AlignAlgorithm::BlastN).unwrap();
        assert!(aln.insertions.is_empty());

        // Delete 150 bp from the template; the query's now-unalignable middle
        // must come back as one insertion at the junction.
        let mut edited = t.clone();
        edited.replace_range(600..750, "");
        let mut p = crate::models::ProjectData {
            sequence: edited.clone(),
            length: edited.len() as i64,
            alignments: vec![aln],
            ..Default::default()
        };
        realign_project(&mut p);
        let aln = &p.alignments[0];
        let diff = alignment_diff(aln, &edited);
        assert_eq!(diff.mismatches.len(), 0);
        let ins_total: usize = aln.insertions.iter().map(|i| i.bases.len()).sum();
        assert_eq!(ins_total, 150);
    }

    #[test]
    fn test_realign_project_with_explicit_algorithm() {
        let t = make_template_smx(1200, 42);
        let query = t[300..1000].to_string();
        let aln = align_query_checked_with(&t, &query, false, AlignAlgorithm::BlastN).unwrap();
        // A stored alignment from an older engine: stale blocks, no name/id
        // beyond what the user sees.
        let mut stale = aln.clone();
        stale.id = "aln-7".to_string();
        stale.name = "query-7".to_string();
        stale.insertions = vec![AlignInsertion {
            pos: 5,
            bases: "GGGGGG".to_string(),
        }];
        stale.segments[0].chars = "-".repeat(stale.segments[0].chars.len());

        let db = t.clone();
        let mut p = crate::models::ProjectData {
            sequence: db.clone(),
            length: db.len() as i64,
            alignments: vec![stale],
            ..Default::default()
        };
        realign_project_with(&mut p, AlignAlgorithm::BlastN);
        let aln = &p.alignments[0];
        assert_eq!(aln.id, "aln-7");
        assert_eq!(aln.name, "query-7");
        assert!(aln.insertions.is_empty(), "{:?}", aln.insertions);
        assert_eq!(alignment_diff(aln, &db).mismatches.len(), 0);
        assert!(!aln.segments[0].chars.contains('-'));
    }

    /// A minus-strand alignment must survive a re-align pointing the same way:
    /// `strand` tells the frontend whether the chromatogram needs rev-comping,
    /// so flipping it mirrors every peak of the query.
    #[test]
    fn test_realign_keeps_the_read_orientation() {
        let t = make_template_smx(1_200, 42);
        let raw = crate::utils::reverse_complement(&t[300..1000]);
        for algo in [AlignAlgorithm::BlastN, AlignAlgorithm::SmithWaterman] {
            let aln = align_query_checked_with(&t, &raw, false, algo).unwrap();
            assert_eq!(aln.strand, "-", "[{}] setup", algo.as_str());
            let stored_seq = aln.seq.clone();
            let mut p = crate::models::ProjectData {
                sequence: t.clone(),
                length: t.len() as i64,
                alignments: vec![aln],
                ..Default::default()
            };
            realign_project_with(&mut p, algo);
            assert_eq!(
                p.alignments[0].strand,
                "-",
                "[{}] the orientation must survive a re-align",
                algo.as_str()
            );
            assert_eq!(p.alignments[0].seq, stored_seq, "[{}]", algo.as_str());
        }
    }

    #[test]
    fn test_realign_project_keeps_unalignable_read() {
        let t = make_template_smx(400, 43);
        let query = t[100..200].to_string();
        let aln = align_query_checked_with(&t, &query, false, AlignAlgorithm::BlastN).unwrap();
        let old_segments = aln.segments.len();
        // A template the query has no hit against: the stale snapshot stays.
        let other = make_template_smx(400, 99);
        let mut p = crate::models::ProjectData {
            sequence: other.to_string(),
            length: other.len() as i64,
            alignments: vec![aln],
            ..Default::default()
        };
        realign_project(&mut p);
        assert_eq!(p.alignments[0].segments.len(), old_segments);
    }

    #[test]
    fn test_circular_spanning_origin() {
        let t = make_template(80, 23);
        // Query wraps the origin: last 30 bp + first 30 bp
        let query = format!("{}{}", &t[50..80], &t[0..30]);
        let aln = align_query(&t, &query, true).unwrap();
        assert_eq!(aln.segments.len(), 2);
        assert_eq!(aln.segments[0].start, 50);
        assert_eq!(aln.segments[0].end, 79);
        assert_eq!(aln.segments[0].chars, t[50..80]);
        assert_eq!(aln.segments[1].start, 0);
        assert_eq!(aln.segments[1].end, 29);
        assert_eq!(aln.segments[1].chars, t[0..30]);
        assert!((aln.identity - 1.0).abs() < 1e-9);
    }

    #[test]
    fn test_no_significant_alignment() {
        let t = make_template(200, 29);
        // Homopolymer query has no significant local alignment against random template.
        assert!(align_query(&t, &"A".repeat(70), false).is_none());
        // Too short
        assert!(align_query(&t, &t[10..40], false).is_none());
    }

    #[test]
    fn test_short_read_reject_reason() {
        let t = make_template(200, 47);
        assert_eq!(
            align_query_checked(&t, &t[10..40], false).unwrap_err(),
            AlignReject::TooShort { span: 30 }
        );
        assert!(align_query_checked(&t, &"A".repeat(70), false).is_err());
    }

    #[test]
    fn test_alignment_diff_details() {
        let mut t = make_template(200, 41);
        // Keep G out of the columns around the insertion point so the 2xG
        // insertion cannot slide into an equally-scored position.
        for i in 88..=93 {
            if t.as_bytes()[i] == b'G' {
                t.replace_range(i..i + 1, "A");
            }
        }
        let sub_base = if t.as_bytes()[60] == b'A' { 'C' } else { 'A' };
        // Query: substitution at template 60, t[80..83] deleted from the query,
        // "GG" inserted before template column 90.
        let query = format!(
            "{}{}{}{}{}{}",
            &t[50..60],
            sub_base,
            &t[61..80],
            &t[83..90],
            "GG",
            &t[90..120]
        );
        let aln = align_query(&t, &query, false).unwrap();
        assert_eq!(aln.strand, "+");
        let diff = alignment_diff(&aln, &t);

        assert_eq!(
            diff.aligned_length,
            aln.segments
                .iter()
                .map(|s| s.end - s.start + 1)
                .sum::<usize>()
        );
        assert_eq!(diff.mismatches.len(), 1);
        assert_eq!(diff.mismatches[0].pos, 60);
        assert_eq!(diff.mismatches[0].template_base, t[60..61]);
        assert_eq!(diff.mismatches[0].read_base, sub_base.to_string());

        assert_eq!(diff.deletions.len(), 1);
        assert_eq!(diff.deletions[0].pos, 80);
        assert_eq!(diff.deletions[0].length, 3);
        assert_eq!(diff.deletions[0].bases, t[80..83]);

        assert_eq!(diff.insertions.len(), 1);
        assert_eq!(diff.insertions[0].pos, 90);
        assert_eq!(diff.insertions[0].bases, "GG");
        assert_eq!(diff.insertions[0].length, 2);

        // Totals match the legacy per-column counters.
        assert_eq!(diff.deletions.iter().map(|d| d.length).sum::<usize>(), 3);
        assert_eq!(diff.insertions.iter().map(|i| i.length).sum::<usize>(), 2);
    }

    #[test]
    fn test_alignment_diff_circular_deletion_merge() {
        let t = make_template(80, 43);
        // Delete template bases 78, 79, 0, 1 from the query: one 4 bp deletion
        // straddling the circular origin.
        let query = format!("{}{}", &t[50..78], &t[2..30]);
        let aln = align_query(&t, &query, true).unwrap();
        assert_eq!(aln.segments.len(), 2);
        let diff = alignment_diff(&aln, &t);

        assert_eq!(diff.deletions.len(), 1);
        assert_eq!(diff.deletions[0].pos, 78);
        assert_eq!(diff.deletions[0].length, 4);
        assert_eq!(
            diff.deletions[0].bases,
            format!("{}{}", &t[78..80], &t[0..2])
        );
        assert!(diff.mismatches.is_empty());
        assert!(diff.insertions.is_empty());
        assert_eq!(
            diff.aligned_length,
            aln.segments
                .iter()
                .map(|s| s.end - s.start + 1)
                .sum::<usize>()
        );
    }

    // Long-template tests force the seed-and-extend path (matrix over the
    // full-SW cell cap) and must stay fast.

    #[test]
    fn test_long_template_anchored() {
        let t = make_template(100_000, 101);
        // 3 kb query from mid-template with 3 substitutions, a 4 bp deletion
        // and a 3 bp insertion.
        let mut query: Vec<u8> = t[40_000..43_000].bytes().collect();
        for (i, b) in [(100, b'C'), (1_500, b'A'), (2_900, b'G')] {
            if query[i] == b {
                query[i] = b'T';
            } else {
                query[i] = b;
            }
        }
        query.drain(2_000..2_004); // 4 bp deletion
        query.splice(500..500, b"TTT".iter().copied()); // 3 bp insertion
        let query = String::from_utf8(query).unwrap();

        let aln = align_query(&t, &query, false).unwrap();
        assert_eq!(aln.strand, "+");
        assert_eq!(aln.segments.len(), 1);
        assert_eq!(aln.segments[0].start, 40_000);
        assert_eq!(aln.segments[0].end, 42_999);
        assert!(aln.identity >= 0.99, "identity {}", aln.identity);
        let diff = alignment_diff(&aln, &t);
        assert_eq!(diff.mismatches.len(), 3);
        // The 4 bp deletion sits in an A run and may be split by tie-breaking;
        // assert the total rather than the grouping.
        assert_eq!(diff.deletions.iter().map(|d| d.length).sum::<usize>(), 4);
        assert_eq!(diff.insertions.len(), 1);
        assert_eq!(diff.insertions[0].bases, "TTT");
    }

    #[test]
    fn test_long_template_reverse_complement() {
        let t = make_template(100_000, 103);
        let query = crate::utils::reverse_complement(&t[50_000..53_000]);
        let aln = align_query(&t, &query, false).unwrap();
        assert_eq!(aln.strand, "-");
        assert_eq!(aln.seq, t[50_000..53_000]);
        assert_eq!(aln.segments.len(), 1);
        assert_eq!(aln.segments[0].start, 50_000);
        assert_eq!(aln.segments[0].end, 52_999);
        assert!((aln.identity - 1.0).abs() < 1e-9);
    }

    #[test]
    fn test_long_template_circular_wrap() {
        let t = make_template(60_000, 107);
        // 3 kb query straddling the origin: last 1500 bp + first 1500 bp.
        let query = format!("{}{}", &t[58_500..60_000], &t[0..1_500]);
        let aln = align_query(&t, &query, true).unwrap();
        assert_eq!(aln.segments.len(), 2);
        assert_eq!(aln.segments[0].start, 58_500);
        assert_eq!(aln.segments[0].end, 59_999);
        assert_eq!(aln.segments[0].chars, t[58_500..60_000]);
        assert_eq!(aln.segments[1].start, 0);
        assert_eq!(aln.segments[1].end, 1_499);
        assert_eq!(aln.segments[1].chars, t[0..1_500]);
        assert!((aln.identity - 1.0).abs() < 1e-9);
    }

    #[test]
    fn test_long_template_divergent_read() {
        let t = make_template(100_000, 109);
        let query = make_template(3_000, 113);
        assert!(align_query(&t, &query, false).is_none());
        assert!(align_query_checked(&t, &query, false).is_err());
    }

    /// Random template restricted to a subset alphabet: regions with
    /// disjoint composition cannot be bridged by a gapped SW extension,
    /// which forces a clean split at the junction in split-query tests.
    fn make_biased(len: usize, seed: u64, alphabet: &[u8]) -> String {
        let mut x = seed;
        (0..len)
            .map(|_| {
                x = x.wrapping_add(0x9E3779B97F4A7C15);
                let mut z = x;
                z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
                z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
                z ^= z >> 31;
                alphabet[z as usize % alphabet.len()] as char
            })
            .collect()
    }

    /// Template: left flank (AC-only), 1 kb middle (GT-only, absent from the
    /// query), right flank (AC-only). Query = left + insert + right.
    fn split_query_fixture() -> (String, String, String) {
        let left = make_biased(500, 61, b"AC");
        let middle = make_biased(1_000, 63, b"GT");
        let right = make_biased(500, 67, b"AC");
        let insert = "AACCCAAACACCAACCCAC".to_string();
        let t = format!("{}{}{}", left, middle, right);
        let query = format!("{}{}{}", left, insert, right);
        (t, query, insert)
    }

    #[test]
    fn test_split_query_internal_deletion_with_insert() {
        let (t, query, insert) = split_query_fixture();
        let aln = align_query(&t, &query, false).unwrap();

        assert_eq!(aln.segments.len(), 2, "segments {:?}", aln.segments);
        let (a, b) = (&aln.segments[0], &aln.segments[1]);
        assert!((a.start as i64).abs() <= 2, "seg0 start {}", a.start);
        assert!((a.end as i64 - 499).abs() <= 2, "seg0 end {}", a.end);
        assert!((b.start as i64 - 1500).abs() <= 4, "seg1 start {}", b.start);
        assert!((b.end as i64 - 1999).abs() <= 2, "seg1 end {}", b.end);
        let gap = b.start - a.end - 1;
        assert!((gap as i64 - 1000).abs() <= 6, "template gap {}", gap);

        assert_eq!(aln.insertions.len(), 1, "insertions {:?}", aln.insertions);
        assert_eq!(aln.insertions[0].pos, b.start);
        assert!(
            aln.insertions[0]
                .bases
                .contains(&insert[2..insert.len() - 2]),
            "bases {}",
            aln.insertions[0].bases
        );
        assert!(aln.identity >= 0.95, "identity {}", aln.identity);

        let diff = alignment_diff(&aln, &t);
        assert_eq!(diff.deletions.len(), 1, "deletions {:?}", diff.deletions);
        assert!((diff.deletions[0].length as i64 - 1000).abs() <= 6);
    }

    #[test]
    fn test_split_query_full_match_unchanged() {
        let t = make_template_smx(3_000, 63);
        let query = &t[500..1500];
        let aln = align_query(&t, query, false).unwrap();
        assert_eq!(aln.segments.len(), 1);
        assert_eq!(aln.segments[0].start, 500);
        assert_eq!(aln.segments[0].end, 1499);
        assert!(aln.insertions.is_empty());
        assert!((aln.identity - 1.0).abs() < 1e-9);
    }

    #[test]
    fn test_split_query_junk_tail_anchored() {
        let t = make_template_smx(3_000, 67);
        // Matching body + a poly-A tail that aligns nowhere.
        let query = format!("{}{}", &t[1000..1500], "A".repeat(200));
        let aln = align_query(&t, &query, false).unwrap();
        assert_eq!(aln.segments.len(), 1, "segments {:?}", aln.segments);
        assert_eq!(aln.segments[0].start, 1000);
        assert!(aln.segments[0].end <= 1_510, "end {}", aln.segments[0].end);
        assert!(aln.identity >= 0.9, "identity {}", aln.identity);
        // The unalignable tail belongs to the query: it is anchored at the
        // junction so the walk still emits every base in query order (the
        // display numbers bases by that walk and indexes the chromatogram
        // peaks with the number).
        assert_eq!(walked_query(&aln), aln.seq);
        let inserted: usize = aln.insertions.iter().map(|i| i.bases.len()).sum();
        assert!(inserted >= 150, "inserted {inserted}: {:?}", aln.insertions);
    }

    #[test]
    fn test_linear_template_end_tail_is_reconstructable() {
        let t = make_template_smx(200, 70);
        let tail = "N".repeat(20);
        let query = format!("{}{}", &t[100..], tail);
        for algo in [AlignAlgorithm::BlastN, AlignAlgorithm::SmithWaterman] {
            let aln = align_query_checked_with(&t, &query, false, algo).unwrap();
            assert_eq!(walked_query(&aln), aln.seq, "[{}]", algo.as_str());
            let terminal = aln.insertions.iter().find(|ins| ins.pos == t.len());
            assert!(
                terminal.is_some_and(|ins| ins.bases == tail),
                "[{}] {:?}",
                algo.as_str(),
                aln.insertions
            );
        }
    }

    #[test]
    fn test_circular_full_length_tail_is_reconstructable() {
        let t = make_template_smx(100, 71);
        let tail = "N".repeat(5);
        let query = format!("{}{}", t, tail);
        for algo in [AlignAlgorithm::BlastN, AlignAlgorithm::SmithWaterman] {
            let aln = align_query_checked_with(&t, &query, true, algo).unwrap();
            assert_eq!(walked_query(&aln), aln.seq, "[{}]", algo.as_str());
            let terminal = aln.insertions.iter().find(|ins| ins.pos == t.len());
            assert!(
                terminal.is_some_and(|ins| ins.bases == tail),
                "[{}] {:?}",
                algo.as_str(),
                aln.insertions
            );
        }
    }

    #[test]
    fn test_indels_are_left_aligned_in_repeats() {
        let mut t = make_template_smx(3_000, 91);
        // A clean homopolymer run; keep its flanks from being A so the run is
        // the only ambiguous window.
        t.replace_range(1000..1006, "AAAAAA");
        for i in [999, 1006] {
            if t.as_bytes()[i] == b'A' {
                t.replace_range(i..i + 1, "C");
            }
        }
        // One extra A beside the run: the gap can sit anywhere inside it.
        let query = format!("{}A{}", &t[900..1000], &t[1000..1200]);
        for algo in [AlignAlgorithm::BlastN, AlignAlgorithm::SmithWaterman] {
            let aln = align_query_checked_with(&t, &query, false, algo).unwrap();
            assert_eq!(walked_query(&aln), aln.seq, "[{}]", algo.as_str());
            let anchors: Vec<usize> = aln.insertions.iter().map(|i| i.pos).collect();
            assert!(
                !anchors.is_empty(),
                "[{}] expected the extra base as an insertion: {:?}",
                algo.as_str(),
                aln.insertions
            );
            // Canonical (leftmost equivalent) placement: the run's left edge,
            // so the unique stretch right of it stays aligned 1:1.
            assert!(
                anchors.iter().all(|p| *p == 1000),
                "[{}] anchors {:?}",
                algo.as_str(),
                anchors
            );
        }
    }

    #[test]
    fn test_left_align_overlapping_deletion_preserves_read() {
        let mut aln = Alignment {
            segments: vec![AlignSegment {
                start: 0,
                end: 4,
                chars: "ABC-D".into(),
            }],
            seq: "ABCD".into(),
            ..Default::default()
        };
        left_align_indels(&mut aln, "AAAAT", 5, false);
        assert_eq!(aln.segments[0].chars, "-ABCD");
        assert_eq!(walked_query(&aln), aln.seq);
    }

    #[test]
    fn test_left_align_moves_the_gap_without_changing_the_score() {
        let mut t = make_template_smx(3_000, 91);
        let run = "ACGT".repeat(6);
        t.replace_range(1000..1000 + run.len(), &run);
        // An extra repeat unit inside/next to the run: the gap is equivalent
        // anywhere in the ambiguity window.
        let query = format!("{}{}{}", &t[900..1012], "ACGT", &t[1012..1200]);

        for algo in [AlignAlgorithm::BlastN, AlignAlgorithm::SmithWaterman] {
            let raw = match algo {
                AlignAlgorithm::SnapGene => {
                    snapgene::align_query_with_quality(&t, &query, None, false)
                }
                AlignAlgorithm::BlastN => blast_align_query_raw(&t, &query, false),
                AlignAlgorithm::SmithWaterman => align_query_checked_raw(&t, &query, false),
            }
            .unwrap();
            let mut norm = raw.clone();
            left_align_indels(&mut norm, &t, t.len(), false);

            let diff_raw = alignment_diff(&raw, &t);
            let diff_norm = alignment_diff(&norm, &t);
            // Score-neutral: same mismatch count and same inserted bases.
            assert_eq!(
                diff_raw.mismatches.len(),
                diff_norm.mismatches.len(),
                "[{}] mismatches changed",
                algo.as_str()
            );
            let ins_len = |a: &Alignment| a.insertions.iter().map(|i| i.bases.len()).sum::<usize>();
            assert_eq!(
                ins_len(&raw),
                ins_len(&norm),
                "[{}] inserted bases changed",
                algo.as_str()
            );
            // The walk still rebuilds the query, in order.
            assert_eq!(walked_query(&norm), norm.seq, "[{}]", algo.as_str());
            // And no insertion can slide any further upstream.
            for ins in &norm.insertions {
                let prev = (ins.pos + t.len() - 1) % t.len();
                assert_ne!(
                    t.as_bytes()[prev],
                    *ins.bases.as_bytes().last().unwrap(),
                    "[{}] anchor {} is still slidable",
                    algo.as_str(),
                    ins.pos
                );
            }
        }
    }

    #[test]
    fn test_short_leading_junk_does_not_shift_the_walk() {
        let t = make_template_smx(3_000, 68);
        // 7 unalignable bases in front of a matching body — shorter than the
        // split-query flank minimum, so they used to be dropped and every base
        // after them shifted by 7 (the chromatogram rode on that numbering).
        let query = format!("TTTTAAA{}", &t[800..1600]);
        let aln = align_query(&t, &query, false).unwrap();
        assert_eq!(walked_query(&aln), aln.seq);
        let first = aln.segments[0].start % t.len();
        assert!(
            aln.insertions
                .iter()
                .any(|i| i.pos == first && i.bases.len() >= 7),
            "{:?}",
            aln.insertions
        );
    }

    #[test]
    fn test_split_query_minus_strand() {
        let (t, fwd, insert) = split_query_fixture();
        let query = crate::utils::reverse_complement(&fwd);
        let aln = align_query(&t, &query, false).unwrap();
        assert_eq!(aln.strand, "-");
        assert_eq!(aln.segments.len(), 2, "segments {:?}", aln.segments);
        assert_eq!(aln.insertions.len(), 1);
        assert!(
            aln.insertions[0]
                .bases
                .contains(&insert[2..insert.len() - 2]),
            "bases {}",
            aln.insertions[0].bases
        );
    }
}
