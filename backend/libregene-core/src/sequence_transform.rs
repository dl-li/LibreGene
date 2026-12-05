use crate::file_io::strand_colors;
use crate::models::{Feature, ProjectData, Segment, TextColorRange};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SequenceTransform {
    ResetOrigin(usize),
    ReverseComplement,
}

fn reverse_span(start: i64, end: i64, len: i64) -> (i64, i64) {
    (len - 1 - end, len - 1 - start)
}

fn rotate_span(start: i64, end: i64, origin: i64, len: i64) -> Vec<(i64, i64)> {
    let map = |pos| (pos + len - origin) % len;
    if start >= origin || end < origin {
        vec![(map(start), map(end))]
    } else {
        vec![(map(start), len - 1), (0, map(end))]
    }
}

fn circular_spans(start: i64, end: i64, len: i64) -> Vec<(i64, i64)> {
    if start <= end {
        vec![(start, end)]
    } else {
        vec![(start, len - 1), (0, end)]
    }
}

fn merge_adjacent(spans: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    let mut merged: Vec<(i64, i64)> = Vec::with_capacity(spans.len());
    for (start, end) in spans {
        if let Some(last) = merged.last_mut() {
            if start == last.1 + 1 {
                last.1 = end;
                continue;
            }
        }
        merged.push((start, end));
    }
    merged
}

fn rotate_feature(feature: &mut Feature, origin: i64, len: i64) {
    if feature.segments.is_empty() {
        let spans = merge_adjacent(
            circular_spans(feature.start, feature.end, len)
                .into_iter()
                .flat_map(|(start, end)| rotate_span(start, end, origin, len))
                .collect(),
        );
        if spans.len() == 1 {
            feature.start = spans[0].0;
            feature.end = spans[0].1;
        } else {
            feature.start = spans[0].0;
            feature.end = spans[spans.len() - 1].1;
        }
        return;
    }

    let mut segments = Vec::with_capacity(feature.segments.len() * 2);
    for segment in &feature.segments {
        for (start, end) in rotate_span(segment.start, segment.end, origin, len) {
            segments.push(Segment {
                start,
                end,
                color: segment.color.clone(),
            });
        }
    }
    feature.segments = segments;
    feature.start = feature.segments.iter().map(|s| s.start).min().unwrap_or(0);
    feature.end = feature.segments.iter().map(|s| s.end).max().unwrap_or(0);
}

fn reverse_feature(feature: &mut Feature, len: i64) {
    if feature.segments.is_empty() && feature.start <= feature.end {
        (feature.start, feature.end) = reverse_span(feature.start, feature.end, len);
    } else {
        let spans = if feature.segments.is_empty() {
            circular_spans(feature.start, feature.end, len)
        } else {
            feature
                .segments
                .iter()
                .map(|segment| (segment.start, segment.end))
                .collect()
        };
        let colors: Vec<Option<String>> = if feature.segments.is_empty() {
            vec![None; spans.len()]
        } else {
            feature
                .segments
                .iter()
                .map(|segment| segment.color.clone())
                .collect()
        };
        feature.segments = spans
            .into_iter()
            .zip(colors)
            .rev()
            .map(|((start, end), color)| {
                let (start, end) = reverse_span(start, end, len);
                Segment { start, end, color }
            })
            .collect();
        feature.start = feature.segments.iter().map(|s| s.start).min().unwrap_or(0);
        feature.end = feature.segments.iter().map(|s| s.end).max().unwrap_or(0);
    }
    feature.strand = match feature.strand.as_str() {
        "+" => "-".to_string(),
        "-" => "+".to_string(),
        _ => feature.strand.clone(),
    };
}

fn rotate_colors(ranges: &[TextColorRange], origin: i64, len: i64) -> Vec<TextColorRange> {
    let rotated = ranges
        .iter()
        .flat_map(|range| {
            rotate_span(range.start, range.end, origin, len)
                .into_iter()
                .map(|(start, end)| TextColorRange {
                    start,
                    end,
                    color: range.color.clone(),
                })
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    strand_colors::canonicalize(&rotated, len)
}

fn reverse_colors(ranges: &[TextColorRange], len: i64) -> Vec<TextColorRange> {
    let reversed = ranges
        .iter()
        .map(|range| {
            let (start, end) = reverse_span(range.start, range.end, len);
            TextColorRange {
                start,
                end,
                color: range.color.clone(),
            }
        })
        .collect::<Vec<_>>();
    strand_colors::canonicalize(&reversed, len)
}

pub fn transform_sequence(
    project: &mut ProjectData,
    transform: SequenceTransform,
) -> Result<(), String> {
    if !project.is_dna() {
        return Err("sequence transforms are DNA-only".to_string());
    }
    let len = project.sequence.len();
    if len == 0 {
        return Err("cannot transform an empty sequence".to_string());
    }
    let len_i64 = len as i64;

    match transform {
        SequenceTransform::ResetOrigin(origin) => {
            if project.topology != "circular" {
                return Err("resetting the origin requires a circular sequence".to_string());
            }
            if origin >= len {
                return Err(format!(
                    "origin {} is out of range for a {} bp sequence",
                    origin + 1,
                    len
                ));
            }
            if origin == 0 {
                return Err("the origin is already at position 1".to_string());
            }
            project.sequence = format!(
                "{}{}",
                &project.sequence[origin..],
                &project.sequence[..origin]
            );
            let origin = origin as i64;
            for feature in &mut project.features {
                rotate_feature(feature, origin, len_i64);
            }
            project.text_colors_top = rotate_colors(&project.text_colors_top, origin, len_i64);
            project.text_colors_bottom =
                rotate_colors(&project.text_colors_bottom, origin, len_i64);
            project.roi = project.roi.map(|(start, end)| {
                let spans = merge_adjacent(
                    circular_spans(start, end, len_i64)
                        .into_iter()
                        .flat_map(|(s, e)| rotate_span(s, e, origin, len_i64))
                        .collect(),
                );
                (spans[0].0, spans[spans.len() - 1].1)
            });
            if let Some(quality) = &mut project.read_quality {
                quality.rotate_left(origin as usize);
            }
        }
        SequenceTransform::ReverseComplement => {
            project.sequence = crate::utils::reverse_complement(&project.sequence);
            for feature in &mut project.features {
                reverse_feature(feature, len_i64);
            }
            let top = reverse_colors(&project.text_colors_top, len_i64);
            let bottom = reverse_colors(&project.text_colors_bottom, len_i64);
            project.text_colors_top = bottom;
            project.text_colors_bottom = top;
            project.roi = project
                .roi
                .map(|(start, end)| reverse_span(start, end, len_i64));
            if let Some(quality) = &mut project.read_quality {
                quality.reverse();
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feature(start: i64, end: i64, strand: &str) -> Feature {
        Feature {
            id: format!("{start}-{end}"),
            name: "test".to_string(),
            start,
            end,
            color: "#60A5FA".to_string(),
            ftype: "misc_feature".to_string(),
            segments: Vec::new(),
            strand: strand.to_string(),
            notes: String::new(),
            translation: String::new(),
            qualifiers: Vec::new(),
        }
    }

    fn project() -> ProjectData {
        ProjectData {
            sequence: "ACGTACGTAA".to_string(),
            length: 10,
            topology: "circular".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn reset_origin_rotates_sequence_and_cross_origin_features() {
        let mut project = project();
        project.features = vec![feature(1, 4, "+"), feature(8, 2, "-")];
        project.text_colors_top = vec![TextColorRange {
            start: 1,
            end: 4,
            color: "#ff0000".to_string(),
        }];
        project.roi = Some((8, 2));

        transform_sequence(&mut project, SequenceTransform::ResetOrigin(3)).unwrap();

        assert_eq!(project.sequence, "TACGTAAACG");
        assert_eq!((project.features[0].start, project.features[0].end), (8, 1));
        assert!(project.features[0].segments.is_empty());
        assert_eq!((project.features[1].start, project.features[1].end), (5, 9));
        assert!(project.features[1].segments.is_empty());
        assert_eq!(project.roi, Some((5, 9)));
        assert_eq!(
            project
                .text_colors_top
                .iter()
                .map(|range| (range.start, range.end))
                .collect::<Vec<_>>(),
            vec![(0, 1), (8, 9)]
        );
    }

    #[test]
    fn reset_origin_splits_segments_only_when_needed() {
        let mut project = project();
        let mut segmented = feature(0, 9, "+");
        segmented.segments = vec![
            Segment {
                start: 0,
                end: 1,
                color: Some("#111111".to_string()),
            },
            Segment {
                start: 8,
                end: 9,
                color: Some("#222222".to_string()),
            },
        ];
        project.features = vec![segmented];

        transform_sequence(&mut project, SequenceTransform::ResetOrigin(3)).unwrap();

        assert_eq!(
            project.features[0]
                .segments
                .iter()
                .map(|segment| (segment.start, segment.end))
                .collect::<Vec<_>>(),
            vec![(7, 8), (5, 6)]
        );
        assert_eq!((project.features[0].start, project.features[0].end), (5, 8));
    }

    #[test]
    fn reverse_complement_flips_strands_and_segment_order() {
        let mut project = project();
        let mut segmented = feature(0, 7, "+");
        segmented.segments = vec![
            Segment {
                start: 0,
                end: 2,
                color: None,
            },
            Segment {
                start: 5,
                end: 7,
                color: None,
            },
        ];
        project.features = vec![feature(1, 4, "+"), segmented, feature(8, 2, "-")];
        project.text_colors_top = vec![TextColorRange {
            start: 1,
            end: 4,
            color: "#ff0000".to_string(),
        }];
        project.text_colors_bottom = vec![TextColorRange {
            start: 2,
            end: 3,
            color: "#00ff00".to_string(),
        }];
        project.roi = Some((1, 4));

        transform_sequence(&mut project, SequenceTransform::ReverseComplement).unwrap();

        assert_eq!(project.sequence, "TTACGTACGT");
        assert_eq!((project.features[0].start, project.features[0].end), (5, 8));
        assert_eq!(project.features[0].strand, "-");
        assert_eq!(
            project.features[1]
                .segments
                .iter()
                .map(|segment| (segment.start, segment.end))
                .collect::<Vec<_>>(),
            vec![(2, 4), (7, 9)]
        );
        assert_eq!(project.features[1].strand, "-");
        assert_eq!(
            project.features[2]
                .segments
                .iter()
                .map(|segment| (segment.start, segment.end))
                .collect::<Vec<_>>(),
            vec![(7, 9), (0, 1)]
        );
        assert_eq!(project.features[2].strand, "+");
        assert_eq!(project.roi, Some((5, 8)));
        assert_eq!(project.text_colors_top[0].color, "#00ff00");
        assert_eq!(
            (
                project.text_colors_top[0].start,
                project.text_colors_top[0].end
            ),
            (6, 7)
        );
        assert_eq!(project.text_colors_bottom[0].color, "#ff0000");
        assert_eq!(
            (
                project.text_colors_bottom[0].start,
                project.text_colors_bottom[0].end
            ),
            (5, 8)
        );
    }

    #[test]
    fn transforms_validate_topology_and_origin() {
        let mut linear = project();
        linear.topology = "linear".to_string();
        assert!(transform_sequence(&mut linear, SequenceTransform::ResetOrigin(2)).is_err());
        let mut circular = project();
        assert!(transform_sequence(&mut circular, SequenceTransform::ResetOrigin(0)).is_err());
        assert!(transform_sequence(&mut circular, SequenceTransform::ResetOrigin(10)).is_err());
        let mut protein = project();
        protein.molecule_type = "protein".to_string();
        assert!(transform_sequence(&mut protein, SequenceTransform::ReverseComplement).is_err());
    }
}
