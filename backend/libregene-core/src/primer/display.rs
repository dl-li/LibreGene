//! Compact flanked-layout alignment display for primers.
//!
//! Formats into a 5-line block with template flanks extending past the whole
//! primer (aligned block plus any hanging tails) by 10 bp on each side, and
//! position markers at the aligned region boundaries. The dialog reorders the
//! block for forward primers (primer on top) so the markers sit next to the
//! template line and point at it:
//!
//! ```text
//!           ↑120             ↑136
//! NNNNNNNNNNCTACTAGGGCGAATTGNNNNNNNNNN
//!           ||||||||||||||||
//!      5' > CTACTAGGGCGAATTG > 3'
//!                 V20-Fs
//! ```
//!
//! Forward primers use ↑ markers, reverse primers use ↓.

use super::alignment::{AlignmentResult, Op};
use super::thermodynamics;
use super::thermodynamics::TmParams;

/// Format an [`AlignmentResult`] into a compact 5-line block.
///
/// Line 1 carries ↑/↓ position markers at the boundaries of the aligned
/// region (↓ for reverse primers). Line 2 shows the template extending to the
/// primer's unaligned boundaries plus up to 10 bp of flanking sequence on
/// each side. Line 3 has match chars, line 4 the primer with arrow
/// indicators, line 5 the primer name centred over the aligned region. The
/// frontend applies colours per line index.
///
/// `template_len` is the full template length: position numbers wrap modulo
/// it when `circular`, and it bounds the ellipsis detection at fragment ends.
#[allow(clippy::too_many_arguments)]
pub fn format_alignment_text(
    primer_seq: &[u8],
    template_region: &[u8],
    result: &AlignmentResult,
    _template_name: &str,
    primer_name: &str,
    window_offset: usize,
    is_rev: bool,
    template_len: usize,
    circular: bool,
) -> String {
    let primer_upper: Vec<u8> = primer_seq.to_vec(); // preserve original case

    // Unaligned primer ends (free end-gaps: 5' tails / overhangs) are outside
    // `result.ops`; show them as overhangs flanking the aligned block.
    let left_tail: String = primer_upper[..result.primer_start]
        .iter()
        .map(|&b| b as char)
        .collect();
    let right_tail: String = primer_upper[result.primer_end..]
        .iter()
        .map(|&b| b as char)
        .collect();

    let tpl_b = |p: usize| template_region[p].to_ascii_uppercase() as char;

    // Templates flanks extend to cover any unaligned 5'/3' primer tails plus
    // 10 bp beyond the primer boundaries, so a hanging tail never overhangs
    // the displayed template.
    const FLANK: usize = 10;
    let lf = (FLANK + left_tail.len()).min(result.template_start);
    let rf =
        (FLANK + right_tail.len()).min(template_region.len().saturating_sub(result.template_end));

    // Aligned block columns.
    let mut tpl_block = String::new();
    let mut match_block = String::new();
    let mut primer_block = String::new();
    for pair in &result.ops {
        let tb = pair
            .template_pos
            .map(|p| template_region[p].to_ascii_uppercase() as char);
        let pb = pair.primer_pos.map(|p| primer_upper[p] as char);

        match pair.op {
            Op::Match => {
                tpl_block.push(tb.unwrap());
                match_block.push('|');
                primer_block.push(pb.unwrap());
            }
            Op::Mismatch => {
                tpl_block.push(tb.unwrap());
                match_block.push(' ');
                primer_block.push(pb.unwrap());
            }
            Op::Del => {
                tpl_block.push(tb.unwrap());
                match_block.push(' ');
                primer_block.push('-');
            }
            Op::Ins => {
                tpl_block.push('-');
                match_block.push(' ');
                primer_block.push(pb.unwrap());
            }
        }
    }
    let block_len = match_block.len();

    // Leading column where the aligned block starts: wide enough for the left
    // flank, the 5' tail plus its arrow prefix.
    let arrow_left_str = if is_rev { "3' < " } else { "5' > " };
    let arrow_right_str = if is_rev { "< 5'" } else { "> 3'" };
    let lead = lf
        .max(left_tail.len() + arrow_left_str.len())
        .max(arrow_left_str.len());
    let trail = rf.max(right_tail.len());

    // ----- Line 1: position markers at the aligned region boundaries -----
    let wrap_pos = |p: usize| {
        if circular {
            (p - 1) % template_len + 1
        } else {
            p
        }
    };
    let tstart = wrap_pos(window_offset + result.template_start + 1);
    let tend = wrap_pos(window_offset + result.template_end);
    let marker = if is_rev { '↓' } else { '↑' };
    let s1: Vec<char> = format!("{}{}", marker, tstart).chars().collect();
    let s2: Vec<char> = format!("{}{}", marker, tend).chars().collect();
    // Arrow chars sit exactly over the first / last aligned template base;
    // the position digits extend rightward from each arrow.
    let mut s2_start = lead + block_len.saturating_sub(1);
    if s2_start < lead + s1.len() + 1 {
        s2_start = lead + s1.len() + 1;
    }
    let mut line1_chars = vec![' '; s2_start + s2.len()];
    for (i, &c) in s1.iter().enumerate() {
        line1_chars[lead + i] = c;
    }
    for (i, &c) in s2.iter().enumerate() {
        line1_chars[s2_start + i] = c;
    }
    let line1: String = line1_chars
        .iter()
        .collect::<String>()
        .trim_end()
        .to_string();

    // ----- Line 2: template sequence with 10 bp flanks -----
    let mut line2 = String::new();
    line2.push_str(&" ".repeat(lead - lf));
    for k in (0..lf).rev() {
        line2.push(tpl_b(result.template_start - 1 - k));
    }
    line2.push_str(&tpl_block);
    for k in 0..rf {
        line2.push(tpl_b(result.template_end + k));
    }

    // ----- Line 3: match / mismatch indicators -----
    let mut m = vec![' '; lead + block_len + trail];
    for (i, c) in match_block.chars().enumerate() {
        m[lead + i] = c;
    }
    let line3: String = m.iter().collect::<String>().trim_end().to_string();

    // ----- Line 4: primer sequence with arrow indicators -----
    let mut line4 = String::new();
    line4.push_str(&" ".repeat(lead - left_tail.len() - arrow_left_str.len()));
    line4.push_str(arrow_left_str);
    line4.push_str(&left_tail);
    line4.push_str(&primer_block);
    line4.push_str(&right_tail);
    line4.push(' ');
    line4.push_str(arrow_right_str);

    // ----- Line 5: primer name centred over the aligned region -----
    let line5 = format!("{}{}", " ".repeat(lead), centre(primer_name, block_len))
        .trim_end()
        .to_string();

    // Ellipses mark template bases hidden beyond the displayed flanks. On
    // circular templates both sides continue (unless the whole template fits
    // in view); on linear ones each side stops at the fragment end.
    let shown_span = lf + (result.template_end - result.template_start) + rf;
    let (left_more, right_more) = if circular {
        let more = shown_span < template_len;
        (more, more)
    } else {
        (
            window_offset + result.template_start > lf,
            window_offset + result.template_end + rf < template_len,
        )
    };
    let pre = if left_more { "··· " } else { "    " };
    let right_dots = if right_more { " ···" } else { "" };

    format!(
        "    {}\n{}{}{}\n    {}\n    {}\n    {}",
        line1, pre, line2, right_dots, line3, line4, line5
    )
}

/// Pad `text` with spaces so it appears centred within `width`.
fn centre(text: &str, width: usize) -> String {
    if text.len() >= width {
        return text.to_string();
    }
    let left = (width - text.len()) / 2;
    let right = width - text.len() - left;
    format!("{:>l$}{}{:<r$}", "", text, "", l = left, r = right)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TmScope {
    FullDuplex,
    MatchedCore,
}

#[derive(Debug, Clone, Copy)]
pub struct AlignmentTm {
    pub tm: f64,
    pub scope: TmScope,
}

struct DuplexColumn {
    op: Op,
    primer: Option<u8>,
    template: Option<u8>,
    template_pos: Option<usize>,
}

fn duplex_columns(
    primer_seq: &[u8],
    template_region: &[u8],
    result: &AlignmentResult,
    reverse_alignment: bool,
) -> Vec<DuplexColumn> {
    let ops: Vec<_> = if reverse_alignment {
        result.ops.iter().rev().collect()
    } else {
        result.ops.iter().collect()
    };
    ops.into_iter()
        .map(|pair| {
            let primer = pair.primer_pos.map(|i| {
                let original_i = if reverse_alignment {
                    primer_seq.len() - 1 - i
                } else {
                    i
                };
                primer_seq[original_i].to_ascii_uppercase()
            });
            let template = pair.template_pos.map(|p| {
                let base = template_region[p].to_ascii_uppercase();
                if reverse_alignment {
                    base
                } else {
                    crate::utils::complement_char(base as char) as u8
                }
            });
            DuplexColumn {
                op: pair.op,
                primer,
                template,
                template_pos: pair.template_pos,
            }
        })
        .collect()
}

fn continuous_core_columns(columns: &[DuplexColumn]) -> &[DuplexColumn] {
    let core_len = columns
        .iter()
        .rev()
        .take_while(|column| column.op == Op::Match && column.primer.is_some())
        .count();
    &columns[columns.len() - core_len..]
}

fn continuous_core_tm(columns: &[DuplexColumn], params: &TmParams) -> f64 {
    let core: Vec<u8> = continuous_core_columns(columns)
        .iter()
        .filter_map(|column| column.primer)
        .collect();
    if core.len() < 2 {
        return 0.0;
    }
    thermodynamics::compute_tm_with_params(std::str::from_utf8(&core).unwrap_or_default(), params)
}

fn flanked_duplex(
    columns: &[DuplexColumn],
    template_region: &[u8],
    reverse_alignment: bool,
) -> Option<(Vec<u8>, Vec<u8>)> {
    if columns.is_empty()
        || !columns
            .iter()
            .all(|column| column.primer.is_some() && column.template.is_some())
    {
        return None;
    }
    let mut seq: Vec<u8> = columns.iter().filter_map(|column| column.primer).collect();
    let mut cseq: Vec<u8> = columns
        .iter()
        .filter_map(|column| column.template)
        .collect();
    if let Some(pos) = columns.first().and_then(|column| column.template_pos) {
        let dangling = if reverse_alignment {
            pos.checked_add(1).filter(|&p| p < template_region.len())
        } else {
            pos.checked_sub(1)
        };
        if let Some(p) = dangling {
            let base = template_region[p].to_ascii_uppercase();
            seq.insert(0, b'.');
            cseq.insert(
                0,
                if reverse_alignment {
                    base
                } else {
                    crate::utils::complement_char(base as char) as u8
                },
            );
        }
    }
    if let Some(pos) = columns.last().and_then(|column| column.template_pos) {
        let dangling = if reverse_alignment {
            pos.checked_sub(1)
        } else {
            pos.checked_add(1).filter(|&p| p < template_region.len())
        };
        if let Some(p) = dangling {
            let base = template_region[p].to_ascii_uppercase();
            seq.push(b'.');
            cseq.push(if reverse_alignment {
                base
            } else {
                crate::utils::complement_char(base as char) as u8
            });
        }
    }
    Some((seq, cseq))
}

fn continuous_core_tm_from_alignment(
    columns: &[DuplexColumn],
    template_region: &[u8],
    reverse_alignment: bool,
    params: &TmParams,
) -> f64 {
    if super::snapgene::supports_params(params) {
        if let Some((seq, cseq)) = flanked_duplex(
            continuous_core_columns(columns),
            template_region,
            reverse_alignment,
        ) {
            if let Some(tm) = super::snapgene::compute_duplex_tm(&seq, &cseq, params) {
                return tm;
            }
        }
    }
    continuous_core_tm(columns, params)
}

pub fn compute_matched_core_tm_from_alignment_with_params(
    primer_seq: &[u8],
    template_region: &[u8],
    result: &AlignmentResult,
    reverse_alignment: bool,
    params: &TmParams,
) -> f64 {
    let columns = duplex_columns(primer_seq, template_region, result, reverse_alignment);
    continuous_core_tm_from_alignment(&columns, template_region, reverse_alignment, params)
}

pub fn compute_tm_from_alignment_with_params(
    primer_seq: &[u8],
    template_region: &[u8],
    result: &AlignmentResult,
    reverse_alignment: bool,
    params: &TmParams,
) -> AlignmentTm {
    let columns = duplex_columns(primer_seq, template_region, result, reverse_alignment);
    if let Some((seq, cseq)) = flanked_duplex(&columns, template_region, reverse_alignment) {
        if let Some(tm) = super::duplex::compute_duplex_tm(&seq, &cseq, params) {
            return AlignmentTm {
                tm,
                scope: TmScope::FullDuplex,
            };
        }
    }
    AlignmentTm {
        tm: continuous_core_tm_from_alignment(&columns, template_region, reverse_alignment, params),
        scope: TmScope::MatchedCore,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::primer::alignment::{
        align, align_3prime_constrained, align_first_base_constrained_rev,
    };

    #[test]
    fn test_reverse_alignment_uses_primer_orientation_for_tm() {
        let primer = b"CGTACGTACGTACGTACGTA";
        let fwd_result = align_3prime_constrained(primer, primer).unwrap();
        let expected = compute_tm_from_alignment_with_params(
            primer,
            primer,
            &fwd_result,
            false,
            &TmParams::default(),
        );

        let reversed: Vec<u8> = primer.iter().rev().copied().collect();
        let template = crate::utils::reverse_complement(std::str::from_utf8(primer).unwrap());
        let rev_result = align_first_base_constrained_rev(&reversed, template.as_bytes()).unwrap();
        let actual = compute_tm_from_alignment_with_params(
            primer,
            template.as_bytes(),
            &rev_result,
            true,
            &TmParams::default(),
        );

        assert!(
            (actual.tm - expected.tm).abs() < 1e-9,
            "{actual:?} != {expected:?}"
        );
    }

    #[test]
    fn test_matched_core_ignores_unaligned_five_prime_tail() {
        let core = b"GGATCCTTACTTGTACAGCTCGTCCA";
        let primer = b"GTCACTGGATCCTTACTTGTACAGCTCGTCCA";
        let result = align_3prime_constrained(primer, core).unwrap();
        let actual = compute_matched_core_tm_from_alignment_with_params(
            primer,
            core,
            &result,
            false,
            &TmParams::default(),
        );
        let expected = thermodynamics::compute_tm_with_params(
            std::str::from_utf8(core).unwrap(),
            &TmParams::default(),
        );

        assert!((actual - expected).abs() < 1e-9, "{actual} != {expected}");
    }

    #[test]
    fn test_alignment_mismatch_uses_duplex_thermodynamics() {
        let primer = b"CGTTCCAAAGATGTGGGCATGAGCTTAC";
        let mut template = primer.to_vec();
        template[6] = b'G';
        let result = align_3prime_constrained(primer, &template).unwrap();
        let actual = compute_tm_from_alignment_with_params(
            primer,
            &template,
            &result,
            false,
            &TmParams::default(),
        );

        assert_eq!(actual.scope, TmScope::FullDuplex);
        assert!((actual.tm - 58.620).abs() < 0.001, "Tm={}", actual.tm);
    }

    #[test]
    fn test_snapgene_mismatch_falls_back_to_standard_duplex() {
        let primer = b"CGTTCCAAAGATGTGGGCATGAGCTTAC";
        let mut template = primer.to_vec();
        template[6] = b'G';
        let result = align_3prime_constrained(primer, &template).unwrap();
        let params = TmParams {
            algorithm: thermodynamics::TmAlgorithm::SnapGeneCompatible,
            ..TmParams::default()
        };
        let actual =
            compute_tm_from_alignment_with_params(primer, &template, &result, false, &params);

        assert_eq!(actual.scope, TmScope::FullDuplex);
        assert!((actual.tm - 58.620).abs() < 0.001, "Tm={}", actual.tm);
    }

    #[test]
    fn test_alignment_gap_falls_back_to_continuous_core() {
        let primer = b"CGTACGTACGTACGTACGTA";
        let mut template = primer[..10].to_vec();
        template.push(b'A');
        template.extend_from_slice(&primer[10..]);
        let result = align_3prime_constrained(primer, &template).unwrap();
        let actual = compute_tm_from_alignment_with_params(
            primer,
            &template,
            &result,
            false,
            &TmParams::default(),
        );
        let expected = thermodynamics::compute_tm_with_params(
            std::str::from_utf8(&primer[10..]).unwrap(),
            &TmParams::default(),
        );

        assert_eq!(actual.scope, TmScope::MatchedCore);
        assert!((actual.tm - expected).abs() < 1e-9);
    }

    #[test]
    fn test_format_exact_match() {
        let primer = b"AGTTGTGTTCAAGCATATTTGCTGAGCGA";
        let template = b"NNNNNAGTTGTGTTCAAGCATATTTGCTGAGCGANNNNN";
        let result = align(primer, template).unwrap();
        let text = format_alignment_text(
            primer,
            template,
            &result,
            "Template",
            "Primer",
            0,
            false,
            template.len(),
            false,
        );

        assert!(text.contains("AGTTGTGTTCAAGCATATTTGCTGAGCGA"));
        assert!(text.contains("|||||||||||||||||||||||||||"));
        assert!(text.contains("Primer"));
        assert!(text.contains("5'"));
        let marker_line = text.lines().next().unwrap();
        assert!(marker_line.contains("↑6"), "start marker:\n{}", text);
        assert!(marker_line.contains("↑34"), "end marker:\n{}", text);
        println!("\n=== Exact match ===\n{}", text);
    }

    #[test]
    fn test_format_with_mismatch() {
        let primer = b"ATGCATGCAAAA";
        let template = b"NNNNATGCATTCAAAANNNN";
        let result = align(primer, template).unwrap();
        let text = format_alignment_text(
            primer,
            template,
            &result,
            "Template",
            "Primer",
            0,
            false,
            template.len(),
            false,
        );

        assert!(text.contains("ATGCAT"));
        assert!(
            text.lines().nth(2).unwrap().contains(" "),
            "expected a space in match line for mismatch"
        );
        println!("\n=== With mismatch ===\n{}", text);
    }

    #[test]
    fn test_format_window_offset() {
        let primer = b"ATGCATGC";
        let template = b"NNNNNNNNATGCATGCNNNNNNNN";
        let result = align(primer, template).unwrap();
        let text = format_alignment_text(
            primer,
            template,
            &result,
            "Tpl",
            "Fwd",
            8,
            false,
            8 + template.len(),
            false,
        );

        assert!(text.contains("↑17"), "start marker:\n{}", text);
        assert!(text.contains("Fwd"));
        println!("\n=== Window offset 8 ===\n{}", text);
    }

    #[test]
    fn test_format_rev_direction() {
        let primer = b"ATGCATGC";
        let template = b"NNNNNNNNATGCATGCNNNNNNNN";
        let result = align(primer, template).unwrap();
        let text = format_alignment_text(
            primer,
            template,
            &result,
            "Tpl",
            "Rev",
            8,
            true,
            8 + template.len(),
            false,
        );

        // Line 4 (index 3) is the primer arrow line.
        let primer_line = text.lines().nth(3).unwrap();
        assert!(
            primer_line.contains("3' <"),
            "expected 3' < in rev primer line"
        );
        assert!(
            primer_line.contains("< 5'"),
            "expected < 5' in rev primer line"
        );
        let arrow_pos = primer_line.find("3'").unwrap();
        let end_arrow_pos = primer_line.rfind("5'").unwrap();
        let first_base = primer_line.find('A').unwrap();
        assert!(arrow_pos < first_base, "3' should be before the sequence");
        assert!(
            end_arrow_pos > primer_line.rfind('C').unwrap_or(0),
            "5' should be after the sequence"
        );
        // Line 5 (index 4) is the primer name.
        let name_line = text.lines().nth(4).unwrap();
        assert!(name_line.contains("Rev"), "expected Rev on the name line");
        println!("\n=== Rev direction ===\n{}", text);
    }

    #[test]
    fn test_format_rev_tail_overhang() {
        // Reverse primer with a non-matching 5' tail: the tail must still be
        // visible as an overhang at the right (5') end of the primer line,
        // with template flank bases opposite it and 10 bp beyond the primer.
        let query = b"CCTCGTTAGTGTCCACTCGTTTTTTGAGCTCGCC";
        let template = b"NNNNGGAGCAATCACAGGTGAGCAAAAAAGCCACCATGGNNNN";
        let result =
            crate::primer::alignment::align_first_base_constrained_rev(query, template).unwrap();

        for circular in [true, false] {
            let text = format_alignment_text(
                query,
                template,
                &result,
                "Tpl",
                "Rev",
                0,
                true,
                template.len(),
                circular,
            );
            let primer_line = text.lines().nth(3).unwrap();
            assert!(
                primer_line.contains("GAGCTCGCC"),
                "tail overhang must appear in primer line:\n{}",
                text
            );
            let template_line = text.lines().nth(1).unwrap();
            assert!(
                template_line.contains("GCCACCATG"),
                "template line must show flank under the tail:\n{}",
                text
            );
        }
        println!("\n=== Rev tail overhang ===");
    }

    #[test]
    fn test_format_fwd_tail_overhang() {
        // Forward primer with a 5' tail; template has upstream N bases.
        let primer = b"GGGGGGATGCATGC";
        let template = b"NNNNNNATGCATGC";
        let result = crate::primer::alignment::align_3prime_constrained(primer, template).unwrap();
        let text = format_alignment_text(
            primer,
            template,
            &result,
            "Tpl",
            "Fwd",
            0,
            false,
            template.len(),
            true,
        );
        let template_line = text.lines().nth(1).unwrap();
        assert!(
            template_line.contains("NNNNNNATGCATGC"),
            "template line must extend under the tail:\n{}",
            text
        );

        // Linear: flanks are still shown (they are template sequence, not
        // circular wrap-around), the tail faces the right flank.
        let text = format_alignment_text(
            primer,
            template,
            &result,
            "Tpl",
            "Fwd",
            0,
            false,
            template.len(),
            false,
        );
        let primer_line = text.lines().nth(3).unwrap();
        assert!(
            primer_line.contains("GGGGGGATGCATGC"),
            "5' tail must appear in primer line:\n{}",
            text
        );
        println!("\n=== Fwd tail overhang ===\n{}", text);
    }

    #[test]
    fn test_format_unaligned_tail_does_not_add_match_indicators() {
        let primer = b"CCCCAAAAGGGG";
        let template = b"CCCCAAAAAAAAAAAAAAAAAAAAGGGG";
        let result = AlignmentResult {
            ops: (0..4)
                .map(|k| crate::primer::alignment::AlignedPair {
                    op: Op::Match,
                    primer_pos: Some(8 + k),
                    template_pos: Some(24 + k),
                })
                .collect(),
            primer_start: 8,
            primer_end: 12,
            template_start: 24,
            template_end: 28,
            score: 8,
            last_3prime_aligned_pos: None,
        };
        let text = format_alignment_text(
            primer,
            template,
            &result,
            "Tpl",
            "Fwd",
            0,
            false,
            template.len(),
            false,
        );
        assert_eq!(text.lines().nth(2).unwrap().trim(), "||||");
    }

    fn find_chars(haystack: &[char], needle: &str) -> Option<usize> {
        let needle: Vec<char> = needle.chars().collect();
        haystack.windows(needle.len()).position(|w| w == needle)
    }

    #[test]
    fn test_format_hanging_fwd_tail_extends_template_flanks() {
        let core = b"CTCGAGCTCCAGC";
        let tail = b"gcactagtgatgacgag";
        let mut primer = tail.to_vec();
        primer.extend_from_slice(core);
        let upstream = b"ATCGATCGATCGATCGATCGATCGATCGATCGATCGATCG";
        let downstream = b"TTTTGTTCCCGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG";
        let mut template = upstream.to_vec();
        template.extend_from_slice(b"GAGCAAAAAA");
        template.extend_from_slice(core);
        template.extend_from_slice(downstream);
        let core_start = upstream.len() + 10;
        let sites = crate::primer::align::compute_binding_sites(
            std::str::from_utf8(&template).unwrap(),
            std::str::from_utf8(&primer).unwrap(),
            "fwd",
            "P1",
            "linear",
            0.0,
        );
        let site = sites
            .iter()
            .find(|s| s.strand == 1 && s.template_start as usize == core_start)
            .expect("fwd site");
        assert_eq!(site.match_score as usize, core.len());
        assert_eq!(site.five_prime_tail.len(), tail.len());
        let window = crate::primer::alignment::primer_display_window(
            &template,
            site.template_start as usize,
            site.match_score as usize,
            primer.len(),
            false,
        )
        .expect("window");
        let result = crate::primer::alignment::align_3prime_seed_constrained(
            &primer,
            &window.template_region,
            site.match_score as usize,
            window.seed_start,
        )
        .expect("alignment");
        let text = format_alignment_text(
            &primer,
            &window.template_region,
            &result,
            "Tpl",
            "P",
            window.window_offset,
            false,
            template.len(),
            false,
        );
        let lines: Vec<&str> = text.lines().collect();
        let template_line: Vec<char> = lines[1].chars().collect();
        let primer_line: Vec<char> = lines[3].chars().collect();
        let core_str = std::str::from_utf8(core).unwrap();
        let core_col = find_chars(&primer_line, core_str).expect("core in primer line");
        assert_eq!(
            find_chars(&template_line, core_str),
            Some(core_col),
            "{text}"
        );
        let primer_start = find_chars(&primer_line, "gcactagtgatgacgag").expect("tail");
        let tail_start_col = core_start - tail.len();
        let under_tail: String = template_line[primer_start..primer_start + tail.len()]
            .iter()
            .collect();
        assert_eq!(
            under_tail,
            std::str::from_utf8(&template[tail_start_col..core_start]).unwrap()
        );
        let ten_before: String = template_line[primer_start - 10..primer_start]
            .iter()
            .collect();
        assert_eq!(
            ten_before,
            std::str::from_utf8(&template[tail_start_col - 10..tail_start_col]).unwrap()
        );
        let ten_after: String = template_line[core_col + core.len()..core_col + core.len() + 10]
            .iter()
            .collect();
        assert_eq!(ten_after, std::str::from_utf8(&downstream[..10]).unwrap());
    }

    #[test]
    fn test_format_hanging_rev_tail_extends_template_flanks() {
        let core = b"CTCGAGCTCCAGC";
        let tail = b"TCAGTG";
        let mut primer = tail.to_vec();
        primer.extend_from_slice(core);
        let rc_core =
            crate::utils::reverse_complement(std::str::from_utf8(core).unwrap()).into_bytes();
        let upstream = b"ATCGATCGATCGATCGATCGATCGATCGATCGATCGATCG";
        let downstream = b"TTTTGTTCCCGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG";
        let mut template = upstream.to_vec();
        template.extend_from_slice(b"GAGCAAAAAA");
        let core_start = template.len();
        template.extend_from_slice(&rc_core);
        template.extend_from_slice(b"GAGCAAAAAA");
        template.extend_from_slice(downstream);
        let reverse_primer: Vec<u8> = primer.iter().rev().copied().collect();
        let sites = crate::primer::align::compute_binding_sites(
            std::str::from_utf8(&template).unwrap(),
            std::str::from_utf8(&primer).unwrap(),
            "rev",
            "P1",
            "linear",
            0.0,
        );
        let site = sites
            .iter()
            .find(|s| s.strand == -1 && s.template_start as usize == core_start)
            .expect("rev site");
        assert_eq!(site.match_score as usize, core.len());
        assert_eq!(site.five_prime_tail, "TCAGTG");
        let window = crate::primer::alignment::primer_display_window(
            &template,
            site.template_start as usize,
            site.match_score as usize,
            primer.len(),
            false,
        )
        .expect("window");
        let result = crate::primer::alignment::align_3prime_seed_constrained_rev(
            &reverse_primer,
            &window.template_region,
            site.match_score as usize,
            window.seed_start,
        )
        .expect("alignment");
        let text = format_alignment_text(
            &reverse_primer,
            &window.template_region,
            &result,
            "Tpl",
            "P",
            window.window_offset,
            true,
            template.len(),
            false,
        );
        let lines: Vec<&str> = text.lines().collect();
        let template_line: Vec<char> = lines[1].chars().collect();
        let primer_line: Vec<char> = lines[3].chars().collect();
        let rev_core: String = std::str::from_utf8(core).unwrap().chars().rev().collect();
        let core_col = find_chars(&primer_line, &rev_core).expect("core in primer line");
        let rev_tail: String = "TCAGTG".chars().rev().collect();
        let tail_col = find_chars(&primer_line, &rev_tail).expect("tail in primer line");
        assert_eq!(tail_col, core_col + core.len());
        let aligned_end = core_start + core.len();
        let under_tail: String = template_line[tail_col..tail_col + tail.len()]
            .iter()
            .collect();
        assert_eq!(
            under_tail,
            std::str::from_utf8(&template[aligned_end..aligned_end + tail.len()]).unwrap()
        );
        let ten_after: String = template_line[tail_col + tail.len()..tail_col + tail.len() + 10]
            .iter()
            .collect();
        assert_eq!(
            ten_after,
            std::str::from_utf8(&template[aligned_end + tail.len()..aligned_end + tail.len() + 10])
                .unwrap()
        );
        let ten_before: String = template_line[core_col - 10..core_col].iter().collect();
        assert_eq!(
            ten_before,
            std::str::from_utf8(&template[core_start - 10..core_start]).unwrap()
        );
    }

    #[test]
    fn test_format_circular_position_wrap() {
        // Circular template: the displayed end position wraps modulo the
        // template length instead of running past it.
        let primer = b"ATGCATGC";
        let template = b"ATGCATGCNNNN";
        let result = align(primer, template).unwrap();
        // Window starts at 3120 (0-based) of a 3125-bp circular template; raw
        // end would be 3120 + 8 = 3128 > 3125, wrapping to 3.
        let text = format_alignment_text(
            primer, template, &result, "Tpl", "Rev", 3120, true, 3125, true,
        );
        let marker_line = text.lines().next().unwrap();
        assert!(marker_line.contains("↓3121"), "start marker:\n{}", text);
        assert!(
            marker_line.contains("↓3"),
            "end marker must wrap to 3:\n{}",
            text
        );
        assert!(
            !text.contains("3128"),
            "unwrapped position leaked:\n{}",
            text
        );
        println!("\n=== Circular wrap ===\n{}", text);
    }

    #[test]
    fn test_format_ellipsis() {
        // Linear fragment, primer covers the very start: no left ellipsis,
        // right ellipsis because the fragment continues past the right flank.
        let primer = b"ATGCATGC";
        let template = b"ATGCATGCNNNNNNNNNNNNNNNN";
        let result = align(primer, template).unwrap();
        let text = format_alignment_text(
            primer,
            template,
            &result,
            "Tpl",
            "Fwd",
            0,
            false,
            template.len(),
            false,
        );
        let template_line = text.lines().nth(1).unwrap();
        assert!(
            !template_line.trim_start().starts_with('·'),
            "no left ellipsis:\n{}",
            text
        );
        assert!(
            template_line.trim_end().ends_with('·'),
            "right ellipsis:\n{}",
            text
        );

        // Same fragment fully covered by block + flanks: no ellipses at all.
        let template = b"ATGCATGCNNNN";
        let result = align(primer, template).unwrap();
        let text = format_alignment_text(
            primer,
            template,
            &result,
            "Tpl",
            "Fwd",
            0,
            false,
            template.len(),
            false,
        );
        assert!(
            !text.contains('·'),
            "no ellipses when fully shown:\n{}",
            text
        );

        // Circular template always continues on both sides.
        let text = format_alignment_text(
            primer, template, &result, "Tpl", "Fwd", 0, false, 3125, true,
        );
        let template_line = text.lines().nth(1).unwrap();
        assert!(
            template_line.starts_with('·'),
            "circular left ellipsis:\n{}",
            text
        );
        assert!(
            template_line.trim_end().ends_with('·'),
            "circular right ellipsis:\n{}",
            text
        );
    }
}
