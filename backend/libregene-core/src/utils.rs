pub fn complement_char(c: char) -> char {
    match c {
        'A' => 'T',
        'T' | 'U' => 'A',
        'G' => 'C',
        'C' => 'G',
        'R' => 'Y',
        'Y' => 'R',
        'S' => 'S',
        'W' => 'W',
        'K' => 'M',
        'M' => 'K',
        'B' => 'V',
        'V' => 'B',
        'D' => 'H',
        'H' => 'D',
        'N' => 'N',
        'a' => 't',
        't' | 'u' => 'a',
        'g' => 'c',
        'c' => 'g',
        'r' => 'y',
        'y' => 'r',
        's' => 's',
        'w' => 'w',
        'k' => 'm',
        'm' => 'k',
        'b' => 'v',
        'v' => 'b',
        'd' => 'h',
        'h' => 'd',
        'n' => 'n',
        _ => c,
    }
}

pub fn complement(seq: &str) -> String {
    seq.chars().map(complement_char).collect()
}

pub fn reverse_complement(seq: &str) -> String {
    seq.chars().rev().map(complement_char).collect()
}

pub fn to_rna(seq: &str) -> String {
    seq.chars()
        .map(|c| match c {
            'T' => 'U',
            't' => 'u',
            _ => c,
        })
        .collect()
}

pub fn to_dna(seq: &str) -> String {
    seq.chars()
        .map(|c| match c {
            'U' => 'T',
            'u' => 't',
            _ => c,
        })
        .collect()
}

/// 7-hex-char sequence hash (git-commit-style), FNV-1a 64-bit over the
/// uppercased ASCII-alphabetic characters of the sequence only —
/// case-insensitive, independent of annotations/primers/whitespace.
pub fn sequence_hash(seq: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in seq.bytes() {
        if b.is_ascii_alphabetic() {
            h ^= b.to_ascii_uppercase() as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
    }
    format!("{:016x}", h)[..7].to_string()
}

/// (hash(seq), hash(rev-comp)) — rev-comp hash 仅对核苷酸（dna/rna）有定义；
/// protein 返回 None。RNA 的 rev-comp 必须仍在 RNA 字母表里：
/// to_rna(reverse_complement(to_dna(seq)))，否则反向保存的 RNA 文件哈希对不上。
pub fn orientation_hashes(sequence: &str, molecule_type: &str) -> (String, Option<String>) {
    let h = sequence_hash(sequence);
    let rh = match molecule_type {
        "protein" => None,
        "rna" => Some(sequence_hash(&to_rna(&reverse_complement(&to_dna(
            sequence,
        ))))),
        _ => Some(sequence_hash(&reverse_complement(sequence))),
    };
    (h, rh)
}

/// Map one 0-based inclusive span after replacing `[edit_start, edit_end]`
/// with `new_len` bases; `None` when the span collapses to nothing. Shared by
/// `adjust_features_for_edit` and `features_edit_impact` so both stay in sync.
fn adjust_span(s: i64, e: i64, edit_start: i64, edit_end: i64, new_len: i64) -> Option<(i64, i64)> {
    let delta = new_len - (edit_end - edit_start + 1);
    if e < edit_start {
        return Some((s, e));
    }
    if s > edit_end {
        return Some((s + delta, e + delta));
    }
    let ns = if s < edit_start {
        s
    } else {
        edit_start + new_len
    };
    let ne = if e > edit_end {
        e + delta
    } else {
        edit_start + new_len - 1
    };
    if ns > ne {
        None
    } else {
        Some((ns, ne))
    }
}

/// Shift/clip feature coordinates after replacing `[edit_start, edit_end]`
/// (0-based inclusive) with `new_len` bases. A pure insertion is
/// `edit_end = edit_start - 1`. An equal-length replacement
/// (`new_len == edit_end - edit_start + 1`) leaves every feature untouched —
/// all coordinates stay valid, including features fully inside the replaced
/// span (e.g. case normalization or point mutations must not delete them).
/// Mirrors the frontend `adjustAnnotations` for length-changing edits.
pub fn adjust_features_for_edit(
    features: &mut Vec<crate::models::Feature>,
    edit_start: i64,
    edit_end: i64,
    new_len: i64,
) {
    let old_len = edit_end - edit_start + 1;
    let delta = new_len - old_len;
    if delta == 0 {
        return;
    }

    features.retain_mut(|f| {
        if f.segments.is_empty() {
            match adjust_span(f.start, f.end, edit_start, edit_end, new_len) {
                Some((s, e)) => {
                    f.start = s;
                    f.end = e;
                    true
                }
                None => false,
            }
        } else {
            f.segments.retain_mut(|seg| {
                match adjust_span(seg.start, seg.end, edit_start, edit_end, new_len) {
                    Some((s, e)) => {
                        seg.start = s;
                        seg.end = e;
                        true
                    }
                    None => false,
                }
            });
            if f.segments.is_empty() {
                return false;
            }
            f.start = f.segments.iter().map(|s| s.start).min().unwrap();
            f.end = f.segments.iter().map(|s| s.end).max().unwrap();
            true
        }
    });
}

/// Shift/clip per-strand text color runs after replacing
/// `[edit_start, edit_end]` (0-based inclusive) with `new_len` bases — same
/// span math as [`adjust_features_for_edit`]. Runs fully inside the replaced
/// span are dropped; the result is re-canonicalized so adjacent same-color
/// runs merge back together. `seq_len` is the post-edit sequence length.
pub fn adjust_text_colors_for_edit(
    ranges: &[crate::models::TextColorRange],
    edit_start: i64,
    edit_end: i64,
    new_len: i64,
    seq_len: i64,
) -> Vec<crate::models::TextColorRange> {
    let old_len = edit_end - edit_start + 1;
    if new_len == old_len {
        return ranges.to_vec();
    }
    let adjusted: Vec<_> = ranges
        .iter()
        .filter_map(|r| {
            adjust_span(r.start, r.end, edit_start, edit_end, new_len).map(|(s, e)| {
                crate::models::TextColorRange {
                    start: s,
                    end: e,
                    color: r.color.clone(),
                }
            })
        })
        .collect();
    crate::file_io::strand_colors::canonicalize(&adjusted, seq_len)
}

/// True when every segment of `f` lies inside `[edit_start, edit_end]`
/// (0-based inclusive). A replacement that carries its own annotations
/// supersedes such features — `adjust_features_for_edit` keeps them on
/// equal-length edits (point mutations must not drop annotations), so the
/// caller removes them before transferring the incoming ones, or the edit
/// duplicates the feature (original + pasted copy).
pub fn feature_fully_within(f: &crate::models::Feature, edit_start: i64, edit_end: i64) -> bool {
    if f.segments.is_empty() {
        f.start >= edit_start && f.end <= edit_end
    } else {
        f.segments
            .iter()
            .all(|s| s.start >= edit_start && s.end <= edit_end)
    }
}

/// Side effects of an edit on feature coordinates, derived with the same span
/// math as [`adjust_features_for_edit`]: features whose every segment fell
/// inside the deleted or replaced span are `removed`, and features with at
/// least one segment that actually lost (or gained) bases — a boundary
/// clipped, a segment dropped — are `clipped`. Detection is per segment, so a
/// feature whose segments all merely translated (e.g. a cross-origin feature
/// downstream of a deletion, or an edit falling in a segment gap) is neither.
/// `before`/`after` are bounding spans computed the same way (min start, max
/// end over the segment list) so both share one basis even when the feature's
/// own start/end are stored in first/last join form; the per-segment ranges
/// ride along in `before_segments`/`after_segments` (join order).
/// Equal-length replacements keep every feature (coordinates unchanged), so
/// both lists are empty there.
pub fn features_edit_impact(
    features: &[crate::models::Feature],
    edit_start: i64,
    edit_end: i64,
    new_len: i64,
) -> crate::models::FeaturesEditImpact {
    let mut impact = crate::models::FeaturesEditImpact::default();
    let delta = new_len - (edit_end - edit_start + 1);
    if delta == 0 {
        return impact;
    }
    let bounding = |spans: &[(i64, i64)]| crate::models::EditSpan {
        start: spans.iter().map(|s| s.0).min().unwrap(),
        end: spans.iter().map(|s| s.1).max().unwrap(),
    };
    for f in features {
        let old_spans: Vec<(i64, i64)> = if f.segments.is_empty() {
            vec![(f.start, f.end)]
        } else {
            f.segments.iter().map(|s| (s.start, s.end)).collect()
        };
        let mut new_spans: Vec<(i64, i64)> = Vec::new();
        let mut clipped = false;
        for &(s, e) in &old_spans {
            match adjust_span(s, e, edit_start, edit_end, new_len) {
                Some((ns, ne)) => {
                    // A pure translation moves both boundaries by the same
                    // delta (length preserved); anything else means this
                    // segment's base content changed.
                    if (ns - s) != (ne - e) {
                        clipped = true;
                    }
                    new_spans.push((ns, ne));
                }
                None => clipped = true,
            }
        }
        if new_spans.is_empty() {
            impact
                .removed_features
                .push(crate::models::RemovedFeatureImpact {
                    name: f.name.clone(),
                    ftype: f.ftype.clone(),
                    location: format!("{}..{}", f.start, f.end),
                });
            continue;
        }
        if clipped {
            impact
                .clipped_features
                .push(crate::models::ClippedFeatureImpact {
                    name: f.name.clone(),
                    ftype: f.ftype.clone(),
                    before: bounding(&old_spans),
                    after: bounding(&new_spans),
                    before_segments: old_spans
                        .iter()
                        .map(|&(start, end)| crate::models::EditSpan { start, end })
                        .collect(),
                    after_segments: new_spans
                        .iter()
                        .map(|&(start, end)| crate::models::EditSpan { start, end })
                        .collect(),
                });
        }
    }
    impact
}

/// Rebase features parsed from a replacement file onto the region they were
/// inserted at: local coordinates `[0, insert_len)` become
/// `[offset, offset + insert_len)` (0-based inclusive), clipped to the
/// inserted span. With `reverse` (the replacement was reverse-complemented
/// before insertion) coordinates are mirrored, strands flipped and segments
/// reversed. Translations are dropped (recomputed downstream); ids are
/// regenerated in the `name_start` convention to avoid collisions.
pub fn transfer_features_for_insert(
    features: &[crate::models::Feature],
    insert_len: i64,
    offset: i64,
    reverse: bool,
) -> Vec<crate::models::Feature> {
    let map_span = |s: i64, e: i64| -> Option<(i64, i64)> {
        let s = s.max(0);
        let e = e.min(insert_len - 1);
        if s > e {
            return None;
        }
        let (s, e) = if reverse {
            (insert_len - 1 - e, insert_len - 1 - s)
        } else {
            (s, e)
        };
        Some((s + offset, e + offset))
    };
    let flip_strand = |strand: &str| -> String {
        match strand {
            "+" => "-".to_string(),
            "-" => "+".to_string(),
            other => other.to_string(),
        }
    };

    let mut out = Vec::new();
    for f in features {
        // (source color, mapped span) pairs, so per-segment colors survive
        // clipping and reversal without fragile index math.
        let mut mapped: Vec<(Option<String>, (i64, i64))> = if f.segments.is_empty() {
            map_span(f.start, f.end)
                .map(|span| (None, span))
                .into_iter()
                .collect()
        } else {
            f.segments
                .iter()
                .filter_map(|s| map_span(s.start, s.end).map(|span| (s.color.clone(), span)))
                .collect()
        };
        if mapped.is_empty() {
            continue;
        }
        if reverse {
            mapped.reverse();
        }
        let mut nf = f.clone();
        if f.segments.is_empty() {
            nf.start = mapped[0].1 .0;
            nf.end = mapped[0].1 .1;
        } else {
            nf.segments = mapped
                .into_iter()
                .map(|(color, (start, end))| crate::models::Segment { start, end, color })
                .collect();
            nf.start = nf.segments.iter().map(|s| s.start).min().unwrap();
            nf.end = nf.segments.iter().map(|s| s.end).max().unwrap();
        }
        if reverse {
            nf.strand = flip_strand(&f.strand);
        }
        nf.translation = String::new();
        nf.id = format!("{}_{}", nf.name, nf.start);
        out.push(nf);
    }
    crate::file_io::color::ensure_automatic_feature_colors(&mut out);
    crate::models::ensure_unique_feature_ids(&mut out);
    out
}

/// Pick `desired`, or `desired (2)`, `desired (3)`, … when taken.
pub fn unique_name(desired: &str, taken: &std::collections::HashSet<String>) -> String {
    if !taken.contains(desired) {
        return desired.to_string();
    }
    let mut n = 2;
    loop {
        let candidate = format!("{} ({})", desired, n);
        if !taken.contains(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::TextColorRange;

    fn tc(start: i64, end: i64, color: &str) -> TextColorRange {
        TextColorRange {
            start,
            end,
            color: color.to_string(),
        }
    }

    #[test]
    fn adjust_text_colors_shift_clip_drop() {
        let ranges = vec![tc(0, 9, "#ff0000"), tc(20, 29, "#00ff00")];
        // Equal-length replace: untouched.
        assert_eq!(adjust_text_colors_for_edit(&ranges, 5, 7, 3, 100), ranges);
        // Delete 4..13 (10 bases): first run clips to 0..3, second shifts left.
        assert_eq!(
            adjust_text_colors_for_edit(&ranges, 4, 13, 0, 90),
            vec![tc(0, 3, "#ff0000"), tc(10, 19, "#00ff00")]
        );
        // Delete covering a whole run: it drops.
        assert_eq!(
            adjust_text_colors_for_edit(&ranges, 18, 32, 0, 85),
            vec![tc(0, 9, "#ff0000")]
        );
        // Insert 5 bases inside a run: the run stretches over the new bases.
        assert_eq!(
            adjust_text_colors_for_edit(&ranges, 5, 4, 5, 105),
            vec![tc(0, 14, "#ff0000"), tc(25, 34, "#00ff00")]
        );
        // Insert at a run's boundary: the run shifts, new bases uncolored.
        assert_eq!(
            adjust_text_colors_for_edit(&ranges, 20, 19, 3, 103),
            vec![tc(0, 9, "#ff0000"), tc(23, 32, "#00ff00")]
        );
        // Clipped neighbors with the same color merge back.
        let ranges = vec![tc(0, 9, "#ff0000"), tc(10, 19, "#ff0000")];
        assert_eq!(
            adjust_text_colors_for_edit(&ranges, 5, 14, 0, 90),
            vec![tc(0, 9, "#ff0000")]
        );
    }

    #[test]
    fn test_reverse_complement() {
        assert_eq!(reverse_complement("ATGC"), "GCAT");
        assert_eq!(reverse_complement("AATT"), "AATT");
    }

    #[test]
    fn test_reverse_complement_iupac() {
        assert_eq!(reverse_complement("ACGT"), "ACGT");
        assert_eq!(reverse_complement("ACGU"), "ACGT");
        assert_eq!(
            reverse_complement("ACGURYSWKMBDHVNacgu"),
            "acgtNBDHVKMWSRYACGT"
        );
    }

    #[test]
    fn test_complement() {
        assert_eq!(complement("ATGC"), "TACG");
        assert_eq!(complement("ACGURYSWKMBDHVNacgu"), "TGCAYRSWMKVHDBNtgca");
    }

    #[test]
    fn test_complement_char() {
        assert_eq!(complement_char('A'), 'T');
        assert_eq!(complement_char('G'), 'C');
        assert_eq!(complement_char('U'), 'A');
        assert_eq!(complement_char('u'), 'a');
        assert_eq!(complement_char('R'), 'Y');
        assert_eq!(complement_char('y'), 'r');
        assert_eq!(complement_char('S'), 'S');
        assert_eq!(complement_char('W'), 'W');
        assert_eq!(complement_char('K'), 'M');
        assert_eq!(complement_char('m'), 'k');
        assert_eq!(complement_char('B'), 'V');
        assert_eq!(complement_char('v'), 'b');
        assert_eq!(complement_char('D'), 'H');
        assert_eq!(complement_char('h'), 'd');
        assert_eq!(complement_char('N'), 'N');
        assert_eq!(complement_char('n'), 'n');
    }

    #[test]
    fn test_to_rna_to_dna() {
        assert_eq!(to_rna("ATGCt"), "AUGCu");
        assert_eq!(to_dna("AUGCu"), "ATGCt");
        assert_eq!(to_rna("AAA"), "AAA");
        assert_eq!(to_dna("UUU"), "TTT");
    }

    #[test]
    fn sequence_hash_is_stable_7_hex() {
        let h = sequence_hash("ACGTACGT");
        assert_eq!(h.len(), 7);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(h, sequence_hash("ACGTACGT"));
        assert_ne!(h, sequence_hash("ACGTACGA"));
    }

    #[test]
    fn sequence_hash_ignores_case_whitespace_and_digits() {
        assert_eq!(sequence_hash("acgtacgt"), sequence_hash("ACGTACGT"));
        assert_eq!(
            sequence_hash("acgt ACGT 12\nacgt"),
            sequence_hash("ACGTACGTACGT")
        );
        // Multi-byte UTF-8 must not panic and contributes nothing.
        assert_eq!(sequence_hash("AC\u{FFFD}GT"), sequence_hash("ACGT"));
    }

    #[test]
    fn orientation_hashes_revcomp_duality() {
        let seq = "ACGTGGCCATTA";
        let (h, rh) = orientation_hashes(seq, "dna");
        assert_eq!(h, sequence_hash(seq));
        assert_eq!(
            rh.as_deref(),
            Some(sequence_hash(&reverse_complement(seq)).as_str())
        );
        // A reverse-complemented file swaps the pair.
        let rc = reverse_complement(seq);
        let (h2, rh2) = orientation_hashes(&rc, "dna");
        assert_eq!(h2, rh.clone().unwrap());
        assert_eq!(rh2.unwrap(), h);
        // Empty molecule type behaves as dna.
        assert_eq!(orientation_hashes(seq, ""), orientation_hashes(seq, "dna"));
    }

    #[test]
    fn orientation_hashes_rna_revcomp_stays_in_rna_alphabet() {
        let (h, rh) = orientation_hashes("AUGC", "rna");
        assert_eq!(h, sequence_hash("AUGC"));
        // rev-comp must be GCAU (U alphabet), not GCAT — a reverse-saved RNA
        // file hashes identically.
        assert_eq!(rh.as_deref(), Some(sequence_hash("GCAU").as_str()));
        let rc_rna = to_rna(&reverse_complement(&to_dna("AUGC")));
        assert_eq!(orientation_hashes(&rc_rna, "rna"), (rh.unwrap(), Some(h)));
    }

    #[test]
    fn orientation_hashes_protein_has_no_revcomp() {
        let (h, rh) = orientation_hashes("MVSKGEEDNM", "protein");
        assert_eq!(h, sequence_hash("MVSKGEEDNM"));
        assert_eq!(rh, None);
    }

    fn feat(id: &str, start: i64, end: i64, segments: Vec<(i64, i64)>) -> crate::models::Feature {
        crate::models::Feature {
            id: id.to_string(),
            name: id.to_string(),
            start,
            end,
            color: "#000000".to_string(),
            ftype: "CDS".to_string(),
            segments: segments
                .into_iter()
                .map(|(start, end)| crate::models::Segment {
                    start,
                    end,
                    color: None,
                })
                .collect(),
            strand: "+".to_string(),
            notes: String::new(),
            translation: String::new(),
            qualifiers: Vec::new(),
        }
    }

    #[test]
    fn adjust_pure_insertion() {
        // Insert 10 bp at position 100 (edit_end = start - 1).
        let mut feats = vec![
            feat("before", 0, 50, vec![]),
            feat("at", 100, 120, vec![]),
            feat("after", 200, 300, vec![]),
        ];
        adjust_features_for_edit(&mut feats, 100, 99, 10);
        assert_eq!((feats[0].start, feats[0].end), (0, 50));
        assert_eq!((feats[1].start, feats[1].end), (110, 130));
        assert_eq!((feats[2].start, feats[2].end), (210, 310));
    }

    #[test]
    fn adjust_pure_deletion_removes_inner_feature() {
        // Delete [100..199]; feature fully inside is dropped, downstream shifts.
        let mut feats = vec![
            feat("before", 0, 50, vec![]),
            feat("inside", 110, 150, vec![]),
            feat("after", 200, 300, vec![]),
        ];
        adjust_features_for_edit(&mut feats, 100, 199, 0);
        assert_eq!(feats.len(), 2);
        assert_eq!(feats[0].id, "before");
        assert_eq!((feats[1].start, feats[1].end), (100, 200));
    }

    #[test]
    fn feature_fully_within_checks_every_segment() {
        // span-less feature uses start/end
        assert!(feature_fully_within(
            &feat("in", 110, 150, vec![]),
            100,
            199
        ));
        assert!(feature_fully_within(
            &feat("exact", 100, 199, vec![]),
            100,
            199
        ));
        assert!(!feature_fully_within(
            &feat("left", 50, 150, vec![]),
            100,
            199
        ));
        assert!(!feature_fully_within(
            &feat("right", 150, 250, vec![]),
            100,
            199
        ));
        // multi-segment: all segments inside → within; one outside → not
        assert!(feature_fully_within(
            &feat("allIn", 110, 180, vec![(110, 130), (160, 180)]),
            100,
            199
        ));
        assert!(!feature_fully_within(
            &feat("oneOut", 110, 300, vec![(110, 130), (250, 300)]),
            100,
            199
        ));
        // pure insertion span (end = start - 1) covers nothing
        assert!(!feature_fully_within(
            &feat("at", 100, 100, vec![]),
            100,
            99
        ));
    }

    #[test]
    fn adjust_replace_clips_boundary_features() {
        // Replace [100..199] (100 bp) with 10 bp; delta = -90.
        let mut feats = vec![
            feat("left_overlap", 50, 150, vec![]),
            feat("right_overlap", 150, 250, vec![]),
            feat("spanning", 50, 250, vec![]),
        ];
        adjust_features_for_edit(&mut feats, 100, 199, 10);
        assert_eq!((feats[0].start, feats[0].end), (50, 109));
        assert_eq!((feats[1].start, feats[1].end), (110, 160));
        assert_eq!((feats[2].start, feats[2].end), (50, 160));
    }

    #[test]
    fn adjust_segmented_feature() {
        // Delete [100..199]; seg1 clipped, seg2 (inside) removed, seg3 shifted.
        let mut feats = vec![feat(
            "seg",
            50,
            300,
            vec![(50, 120), (130, 150), (200, 300)],
        )];
        adjust_features_for_edit(&mut feats, 100, 199, 0);
        let f = &feats[0];
        let spans: Vec<(i64, i64)> = f.segments.iter().map(|s| (s.start, s.end)).collect();
        assert_eq!(spans, vec![(50, 99), (100, 200)]);
        assert_eq!((f.start, f.end), (50, 200));
    }

    #[test]
    fn adjust_all_segments_removed_drops_feature() {
        let mut feats = vec![
            feat("gone", 100, 200, vec![(100, 150), (160, 200)]),
            feat("kept", 300, 400, vec![(300, 400)]),
        ];
        adjust_features_for_edit(&mut feats, 100, 200, 0);
        assert_eq!(feats.len(), 1);
        assert_eq!(feats[0].id, "kept");
        assert_eq!((feats[0].start, feats[0].end), (199, 299));
    }

    #[test]
    fn impact_pure_deletion_removes_inner_feature() {
        let feats = vec![
            feat("before", 0, 50, vec![]),
            feat("inside", 110, 150, vec![]),
            feat("after", 200, 300, vec![]),
        ];
        let impact = features_edit_impact(&feats, 100, 199, 0);
        assert_eq!(impact.removed_features.len(), 1);
        assert_eq!(impact.removed_features[0].name, "inside");
        assert_eq!(impact.removed_features[0].ftype, "CDS");
        assert_eq!(impact.removed_features[0].location, "110..150");
        assert!(impact.clipped_features.is_empty());
    }

    #[test]
    fn impact_replace_clips_boundary_features() {
        let feats = vec![
            feat("left_overlap", 50, 150, vec![]),
            feat("right_overlap", 150, 250, vec![]),
            feat("after", 300, 400, vec![]),
        ];
        let impact = features_edit_impact(&feats, 100, 199, 10);
        assert!(impact.removed_features.is_empty());
        assert_eq!(impact.clipped_features.len(), 2);
        let l = impact
            .clipped_features
            .iter()
            .find(|c| c.name == "left_overlap")
            .unwrap();
        assert_eq!((l.before.start, l.before.end), (50, 150));
        assert_eq!((l.after.start, l.after.end), (50, 109));
        let r = impact
            .clipped_features
            .iter()
            .find(|c| c.name == "right_overlap")
            .unwrap();
        assert_eq!((r.before.start, r.before.end), (150, 250));
        assert_eq!((r.after.start, r.after.end), (110, 160));
    }

    #[test]
    fn impact_pure_insertion_shift_is_not_clipped() {
        let feats = vec![
            feat("at", 100, 120, vec![]),
            feat("after", 200, 300, vec![]),
        ];
        let impact = features_edit_impact(&feats, 100, 99, 10);
        assert!(impact.removed_features.is_empty());
        assert!(impact.clipped_features.is_empty());
    }

    #[test]
    fn impact_segmented_feature_clip_and_remove() {
        let feats = vec![feat(
            "seg",
            50,
            300,
            vec![(50, 120), (130, 150), (200, 300)],
        )];
        let impact = features_edit_impact(&feats, 100, 199, 0);
        assert!(impact.removed_features.is_empty());
        assert_eq!(impact.clipped_features.len(), 1);
        let c = &impact.clipped_features[0];
        assert_eq!((c.before.start, c.before.end), (50, 300));
        assert_eq!((c.after.start, c.after.end), (50, 200));
    }

    #[test]
    fn impact_cross_origin_feature_pure_shift_is_not_clipped() {
        // Cross-origin CDS on a 9326 bp circle: segments (8885,9325)+(0,218)
        // with start/end stored in first/last join form (start > end). A 10 bp
        // deletion at 4000..4009 merely shifts the first segment — the feature
        // must NOT be reported as clipped.
        let feats = vec![feat("CmR", 8885, 218, vec![(8885, 9325), (0, 218)])];
        let impact = features_edit_impact(&feats, 4000, 4009, 0);
        assert!(impact.removed_features.is_empty());
        assert!(impact.clipped_features.is_empty());
    }

    #[test]
    fn impact_edit_in_segment_gap_is_not_clipped() {
        // A deletion falling strictly between two segments touches neither:
        // both segments keep their base content (one translates), so the
        // feature is not clipped even though its bounding span shrank.
        let feats = vec![feat("seg", 50, 300, vec![(50, 120), (200, 300)])];
        let impact = features_edit_impact(&feats, 130, 150, 0);
        assert!(impact.removed_features.is_empty());
        assert!(impact.clipped_features.is_empty());
    }

    #[test]
    fn impact_cross_origin_feature_clipped_reports_consistent_segments() {
        // Delete 16 bp at 9310..9325, clipping the tail of the first segment.
        let feats = vec![feat("CmR", 8885, 218, vec![(8885, 9325), (0, 218)])];
        let impact = features_edit_impact(&feats, 9310, 9325, 0);
        assert!(impact.removed_features.is_empty());
        assert_eq!(impact.clipped_features.len(), 1);
        let c = &impact.clipped_features[0];
        // before/after share the same bounding-span basis (min start, max end).
        assert_eq!((c.before.start, c.before.end), (0, 9325));
        assert_eq!((c.after.start, c.after.end), (0, 9309));
        let before: Vec<(i64, i64)> = c.before_segments.iter().map(|s| (s.start, s.end)).collect();
        let after: Vec<(i64, i64)> = c.after_segments.iter().map(|s| (s.start, s.end)).collect();
        assert_eq!(before, vec![(8885, 9325), (0, 218)]);
        assert_eq!(after, vec![(8885, 9309), (0, 218)]);
    }

    #[test]
    fn impact_all_segments_removed_drops_feature() {
        let feats = vec![
            feat("gone", 100, 200, vec![(100, 150), (160, 200)]),
            feat("kept", 300, 400, vec![(300, 400)]),
        ];
        let impact = features_edit_impact(&feats, 100, 200, 0);
        assert_eq!(impact.removed_features.len(), 1);
        assert_eq!(impact.removed_features[0].name, "gone");
        assert_eq!(impact.removed_features[0].location, "100..200");
        assert!(impact.clipped_features.is_empty());
    }

    #[test]
    fn impact_noop_edit_is_empty() {
        let feats = vec![feat("a", 0, 50, vec![])];
        let impact = features_edit_impact(&feats, 100, 99, 0);
        assert!(impact.removed_features.is_empty());
        assert!(impact.clipped_features.is_empty());
    }

    #[test]
    fn adjust_equal_length_replacement_keeps_all_features() {
        // Replace [100..199] with 100 new bases (e.g. case normalization or
        // point mutations): coordinates stay valid, nothing is removed or
        // clipped — including features fully inside the replaced span.
        let mut feats = vec![
            feat("before", 0, 50, vec![]),
            feat("inside", 110, 150, vec![]),
            feat("spanning", 50, 250, vec![]),
            feat("seg", 60, 300, vec![(60, 120), (180, 300)]),
            feat("after", 200, 300, vec![]),
        ];
        adjust_features_for_edit(&mut feats, 100, 199, 100);
        assert_eq!(feats.len(), 5);
        assert_eq!((feats[1].start, feats[1].end), (110, 150));
        assert_eq!((feats[2].start, feats[2].end), (50, 250));
        let spans: Vec<(i64, i64)> = feats[3].segments.iter().map(|s| (s.start, s.end)).collect();
        assert_eq!(spans, vec![(60, 120), (180, 300)]);
        assert_eq!((feats[4].start, feats[4].end), (200, 300));
    }

    #[test]
    fn impact_equal_length_replacement_is_empty() {
        let feats = vec![
            feat("inside", 110, 150, vec![]),
            feat("spanning", 50, 250, vec![]),
        ];
        let impact = features_edit_impact(&feats, 100, 199, 100);
        assert!(impact.removed_features.is_empty());
        assert!(impact.clipped_features.is_empty());
    }

    #[test]
    fn transfer_plain_offset() {
        let feats = vec![
            feat("gene", 10, 90, vec![]),
            feat("outside", 500, 600, vec![]),
        ];
        let out = transfer_features_for_insert(&feats, 100, 1000, false);
        assert_eq!(out.len(), 1);
        assert_eq!((out[0].start, out[0].end), (1010, 1090));
        assert_eq!(out[0].id, "gene_1010");
    }

    #[test]
    fn transfer_clips_to_insert_span() {
        let feats = vec![feat("overhang", 90, 150, vec![])];
        let out = transfer_features_for_insert(&feats, 100, 0, false);
        assert_eq!((out[0].start, out[0].end), (90, 99));
    }

    #[test]
    fn transfer_reverse_mirrors_and_flips() {
        // 100 bp insert; feature [10..19] on "+" becomes [80..89] on "-".
        let mut f = feat("gene", 10, 19, vec![]);
        f.translation = "MKT".to_string();
        let out = transfer_features_for_insert(&[f], 100, 1000, true);
        assert_eq!((out[0].start, out[0].end), (1080, 1089));
        assert_eq!(out[0].strand, "-");
        assert!(out[0].translation.is_empty());
    }

    #[test]
    fn transfer_reverse_reverses_segments() {
        // seg colors must follow their segment through the reversal.
        let mut f = feat("seg", 0, 99, vec![(0, 29), (70, 99)]);
        f.segments[0].color = Some("#111111".to_string());
        f.segments[1].color = Some("#222222".to_string());
        let out = transfer_features_for_insert(&[f], 100, 0, true);
        let spans: Vec<(i64, i64)> = out[0].segments.iter().map(|s| (s.start, s.end)).collect();
        assert_eq!(spans, vec![(0, 29), (70, 99)]);
        assert_eq!(out[0].segments[0].color.as_deref(), Some("#222222"));
        assert_eq!(out[0].segments[1].color.as_deref(), Some("#111111"));
    }

    #[test]
    fn unique_name_appends_counter() {
        let taken: std::collections::HashSet<String> = ["gfp".to_string(), "gfp (2)".to_string()]
            .into_iter()
            .collect();
        assert_eq!(unique_name("gfp", &taken), "gfp (3)");
        assert_eq!(unique_name("rfp", &taken), "rfp");
    }
}
