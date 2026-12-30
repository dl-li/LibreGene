//! GenBank (.gbk) parser and writer using the `gb-io` crate.
//!
//! # Coordinate conventions
//!
//! - **gb-io `Location::Range`**: 0-based, end-exclusive.
//! - **`ProjectData` models**: 0-based, inclusive start **and** end.
//!
//! Conversion:
//!   model_start = range.start.0
//!   model_end   = range.end.0   - 1

use std::borrow::Cow;
use std::fs::File;
use std::io::{self, BufReader};
use std::path::{Component, Path, PathBuf};

use chrono::Datelike;

use gb_io::reader::SeqReader;
use gb_io::seq::{After, Before, Feature as GbFeature, Location, Seq, Topology};
use gb_io::writer::SeqWriter;

use crate::file_io::color::{adjust_color_readability, normalize_color};
use crate::file_io::strand_colors;
use crate::models::{Feature, Primer, ProjectData, Segment, TextColorRange};

// ---------------------------------------------------------------------------
// Shared helper: build a Primer from individual qualifier values
// ---------------------------------------------------------------------------

/// Create a [`Primer`] from individual qualifier values.
///
/// Shared with `crate::primer::gbk::parse_gbk_feature` to avoid duplicating
/// the Primer construction logic.
pub(crate) fn primer_from_qualifier_values(
    label: &str,
    primer_id: &str,
    ptype: &str,
    primer_seq: &str,
) -> Primer {
    Primer {
        id: primer_id.to_string(),
        name: label.to_string(),
        r#type: ptype.to_string(),
        primer_seq: primer_seq.to_string(),
        hidden: false,
        binding_sites: Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// Trace file paths
//
// `/libregene_trace_file` is stored relative to the .gbk file whenever the
// .ab1 is reachable from the .gbk's directory, so a folder holding both
// survives being moved/renamed. Absolute values from older files still parse.
// ---------------------------------------------------------------------------

/// Lexically resolve `.`/`..` components (no filesystem access, no symlink
/// resolution). The frontend-side path validation rejects `..`, so parsed
//  relative paths must be normalized before they reach the model.
fn normalize_path(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Resolve a stored trace path (possibly relative) against the .gbk's dir.
fn resolve_trace_path(value: &str, gbk_path: &Path) -> String {
    let p = Path::new(value);
    if p.is_absolute() {
        return value.to_string();
    }
    let base = gbk_path.parent().unwrap_or_else(|| Path::new("."));
    normalize_path(&base.join(p)).to_string_lossy().into_owned()
}

/// Express `trace` relative to the .gbk's directory when both can be
/// canonicalized; otherwise keep the original (absolute) value.
fn relativize_trace_path(trace: &str, gbk_path: &Path) -> String {
    let Some(dir) = gbk_path.parent() else {
        return trace.to_string();
    };
    let (Ok(t), Ok(d)) = (Path::new(trace).canonicalize(), dir.canonicalize()) else {
        return trace.to_string();
    };
    relativize_canonical_trace_path(&t, &d)
}

fn relativize_canonical_trace_path(trace: &Path, dir: &Path) -> String {
    let tc: Vec<_> = trace.components().collect();
    let dc: Vec<_> = dir.components().collect();
    let common = tc.iter().zip(dc.iter()).take_while(|(a, b)| a == b).count();
    if common == 0 {
        return trace.to_string_lossy().into_owned();
    }
    let mut rel = PathBuf::new();
    for _ in common..dc.len() {
        rel.push("..");
    }
    for comp in &tc[common..] {
        rel.push(comp.as_os_str());
    }
    rel.to_string_lossy().into_owned()
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

/// Parse a GenBank file and return a [`ProjectData`].
type AlignmentRead = (
    String,
    String,
    Option<String>,
    String,
    String,
    Option<Vec<u8>>,
);

pub fn parse_gbk(path: &Path) -> io::Result<ProjectData> {
    let file = File::open(path)?;
    let reader = BufReader::new(file);
    let mut seq_reader = SeqReader::new(reader);

    // Take the first sequence record.
    let seq = seq_reader
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "empty GenBank file"))?
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;

    let sequence: String = std::str::from_utf8(&seq.seq)
        .map_err(|e| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                format!("sequence is not valid UTF-8: {e}"),
            )
        })?
        .to_string();

    let name = seq.name.clone().unwrap_or_default();
    let definition = seq.definition.clone().unwrap_or_default();
    let keywords = seq.keywords.clone().unwrap_or_default();
    let strip_dot = |s: String| if s == "." { String::new() } else { s };
    let definition = strip_dot(definition);
    let keywords = strip_dot(keywords);

    let topology = match seq.topology {
        Topology::Circular => "circular".to_string(),
        Topology::Linear => "linear".to_string(),
    };

    // Molecule type from the LOCUS molecule-type field (e.g. "ss-RNA").
    let molecule_type = if seq
        .molecule_type
        .as_deref()
        .map(|mt| {
            let mt = mt.to_ascii_uppercase();
            mt.contains("RNA") || mt.contains("RRNA")
        })
        .unwrap_or(false)
    {
        "rna".to_string()
    } else {
        "dna".to_string()
    };

    let mut features: Vec<Feature> = Vec::new();
    let mut primers: Vec<Primer> = Vec::new();
    // (name, oriented read, trace path, strand, algorithm)
    let mut alignment_reads: Vec<AlignmentRead> = Vec::new();
    let mut lab_host = String::new();
    let mut text_colors_top: Vec<TextColorRange> = Vec::new();
    let mut text_colors_bottom: Vec<TextColorRange> = Vec::new();

    for f in &seq.features {
        let kind = f.kind.as_ref();

        if kind == "primer_bind" {
            // LibreGene writes every normal feature with libregene_feature_id.
            // A primer_bind carrying that qualifier is a *feature* (e.g. one
            // imported from SnapGene .dna) and must stay a feature on reload;
            // only SnapGene-style primer records / foreign primer_bind entries
            // become Primer entries.
            if f.qualifier_values("libregene_feature_id").next().is_none() {
                if let Some(p) = parse_snapgene_primer(f, &sequence) {
                    primers.push(p);
                }
                continue;
            }
        }

        // Alignments are persisted as misc_features carrying libregene_align_seq;
        // they are NOT features and are re-aligned below.
        if kind == "misc_feature" {
            // Per-strand text colors travel on a dedicated carrier
            // misc_feature; it is NOT a feature (see file_io::strand_colors).
            let top = f.qualifier_values("libregene_textcolor_top").next();
            let bottom = f.qualifier_values("libregene_textcolor_bottom").next();
            if top.is_some() || bottom.is_some() {
                if let Some(v) = top {
                    text_colors_top.extend(strand_colors::decode_gbk_value(v));
                }
                if let Some(v) = bottom {
                    text_colors_bottom.extend(strand_colors::decode_gbk_value(v));
                }
                continue;
            }
            if let Some(aseq) = f.qualifier_values("libregene_align_seq").next() {
                let name = f
                    .qualifier_values("label")
                    .next()
                    .unwrap_or("alignment")
                    .to_string();
                // GenBank writer line-wraps qualifier values; rejoin.
                let cleaned: String = aseq.chars().filter(|c| c.is_ascii_alphabetic()).collect();
                // The writer line-wraps qualifier values; rejoin wrapped lines
                // before trimming so paths split mid-way still resolve.
                let trace_path = f
                    .qualifier_values("libregene_trace_file")
                    .next()
                    .map(|s| s.lines().map(|l| l.trim()).collect::<String>())
                    .filter(|s| !s.is_empty())
                    .map(|s| resolve_trace_path(&s, path));
                let strand = f
                    .qualifier_values("libregene_align_strand")
                    .next()
                    .unwrap_or("+")
                    .to_string();
                let algorithm = f
                    .qualifier_values("libregene_align_algorithm")
                    .next()
                    .unwrap_or("blast")
                    .to_string();
                let quality = f
                    .qualifier_values("libregene_align_quality")
                    .next()
                    .map(|q| q.lines().map(|l| l.trim()).collect::<String>())
                    .map(|q| q.bytes().map(|b| b.saturating_sub(33)).collect::<Vec<_>>())
                    .filter(|q| q.len() == cleaned.len());
                alignment_reads.push((name, cleaned, trace_path, strand, algorithm, quality));
                continue;
            }
        }

        if kind == "source" {
            if let Some(host) = f.qualifier_values("lab_host").next() {
                lab_host = host.to_string();
            }
            continue;
        }

        // Resolve label
        let label = f
            .qualifier_values("label")
            .next()
            .or_else(|| {
                matches!(kind, "mRNA" | "CDS")
                    .then(|| f.qualifier_values("product").next())
                    .flatten()
            })
            .or_else(|| f.qualifier_values("gene").next())
            .unwrap_or(kind)
            .to_string();

        // Collect all notes (SnapGene stores color/direction in notes).
        // gb-io keeps raw newlines from line-wrapped qualifier values; collapse
        // them to a single space for ordinary notes (segments notes are parsed
        // separately and keep their structure).
        let note_values: Vec<String> = f
            .qualifier_values("note")
            .map(|n| {
                if n.contains("segments:") {
                    n.to_string()
                } else {
                    n.split_whitespace().collect::<Vec<_>>().join(" ")
                }
            })
            .collect();
        let note_values: Vec<&str> = note_values.iter().map(|s| s.as_str()).collect();

        // Resolve colour: try ApE/libregene qualifiers first, then SnapGene note format
        let mut color = normalize_color(
            f.qualifier_values("ApEinfo_fwdcolor")
                .next()
                .or_else(|| f.qualifier_values("libregene_color").next())
                .unwrap_or(""),
        );
        if color.is_empty() {
            // Try SnapGene-style: /note="color: #XXXXXX" or /note="color: #XXXXXX; direction: RIGHT"
            color = parse_snapgene_color_from_notes(&note_values);
        }
        let color = if color.is_empty() {
            String::new()
        } else {
            adjust_color_readability(&color)
        };

        // Resolve strand: Complement location, or SnapGene /direction=LEFT/RIGHT, or note direction
        let mut strand = strand_from_gb_location(&f.location);
        if strand == "." {
            // Check /direction qualifier
            let dir_qual = f.qualifier_values("direction").next().unwrap_or("");
            if dir_qual == "LEFT" {
                strand = "-".to_string();
            } else if dir_qual == "RIGHT" {
                strand = "+".to_string();
            }
        }
        if strand == "." {
            // Check SnapGene note: "direction: RIGHT" or "direction: LEFT"
            strand = parse_snapgene_direction_from_notes(&note_values);
        }
        if strand == "." {
            strand = "+".to_string();
        }
        if let Some(lib_strand) = f.qualifier_values("libregene_strand").next() {
            match lib_strand {
                "both" | "." => strand = ".".to_string(),
                "+" => strand = "+".to_string(),
                "-" => strand = "-".to_string(),
                _ => {}
            }
        }

        // Extract coordinates; a SnapGene "This feature has N segments" note
        // takes precedence over the location for segment info.
        let (loc_segments, loc_start, loc_end) = extract_location_bounds(&f.location);
        let seg_note = note_values.iter().find_map(|n| parse_segments_note(n));
        let (segments, start, end) = match &seg_note {
            Some((segs, _)) if !segs.is_empty() => {
                let s = segs.iter().map(|g| g.start).min().unwrap_or(loc_start);
                let e = segs.iter().map(|g| g.end).max().unwrap_or(loc_end);
                (segs.clone(), s, e)
            }
            _ => (loc_segments, loc_start, loc_end),
        };

        // Build notes string, filtering out SnapGene color/direction notes and
        // the segments note (kept only in `segments`); leftover text from the
        // segments note (e.g. "Cleavage site after base 2417") is preserved.
        let mut note_parts: Vec<&str> = note_values
            .iter()
            .filter(|n| {
                !is_snapgene_color_note(n)
                    && !is_snapgene_direction_note(n)
                    && parse_segments_note(n).is_none()
            })
            .copied()
            .collect();
        let seg_note_rest;
        if let Some((_, rest)) = &seg_note {
            seg_note_rest = rest.clone();
            if !seg_note_rest.is_empty() {
                note_parts.push(&seg_note_rest);
            }
        }
        let notes = note_parts.join("; ");

        // Collect remaining qualifiers (filter out ones we store separately or add synthetically)
        let skip_keys: std::collections::HashSet<&str> = [
            "label",
            "ApEinfo_fwdcolor",
            "ApEinfo_revcolor",
            "libregene_color",
            "libregene_automatic_color",
            "libregene_feature_id",
            "libregene_strand",
            "direction",
            "libregene_primer_id",
            "libregene_primer_seq",
            "libregene_primer_type",
            "libregene_primer_hidden",
        ]
        .into_iter()
        .collect();
        // Keep "note" in qualifiers — the notes field is a ";"-joined copy that can't
        // round-trip note values whose content contains "; ".  The dialog uses qualifiers
        // when available and falls back to the notes field for backward compat.
        let mut feature_note_seen = false;
        let qualifiers: Vec<(String, String)> = f
            .qualifiers
            .iter()
            .filter_map(|(k, v)| {
                if skip_keys.contains(k.as_ref()) {
                    return None;
                }
                let value = v.as_deref().unwrap_or("");
                if k.as_ref() == crate::file_io::feature_note::FEATURE_NOTE_KEY {
                    if feature_note_seen {
                        return None;
                    }
                    feature_note_seen = true;
                    return Some((k.to_string(), crate::file_io::feature_note::decode(value)));
                }
                v.as_ref().map(|value| (k.to_string(), value.to_string()))
            })
            .collect();

        let feature_id = f
            .qualifier_values("libregene_feature_id")
            .next()
            .filter(|id| !id.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("{}_{}", label, start));
        features.push(Feature {
            id: feature_id,
            name: label,
            start,
            end,
            color,
            ftype: kind.to_string(),
            segments,
            strand,
            notes,
            translation: String::new(),
            qualifiers,
        });
    }

    let length = sequence.len() as i64;

    // Re-run with the saved engine and the read in its original orientation.
    let mut alignments = Vec::new();
    for (name, read, trace_path, strand, algorithm, quality) in &alignment_reads {
        let raw = if strand == "-" {
            crate::utils::reverse_complement(read)
        } else {
            read.clone()
        };
        let raw_quality = quality.as_deref().map(|q| {
            if strand == "-" {
                q.iter().rev().copied().collect::<Vec<_>>()
            } else {
                q.to_vec()
            }
        });
        let algorithm = crate::align::AlignAlgorithm::parse(algorithm)
            .unwrap_or(crate::align::AlignAlgorithm::BlastN);
        if let Some(mut aln) = crate::align::align_query_with_quality(
            &sequence,
            &raw,
            raw_quality.as_deref(),
            topology == "circular",
            algorithm,
        ) {
            aln.name = name.clone();
            aln.id = crate::align::next_alignment_id(&alignments);
            aln.trace_path = trace_path.clone();
            alignments.push(aln);
        }
    }

    let mut project = ProjectData {
        name,
        definition,
        keywords,
        lab_host,
        sequence,
        length,
        topology,
        molecule_type,
        features,
        primers,
        alignments,
        text_colors_top: strand_colors::canonicalize(&text_colors_top, length),
        text_colors_bottom: strand_colors::canonicalize(&text_colors_bottom, length),
        ..Default::default()
    };
    crate::file_io::color::ensure_automatic_feature_colors(&mut project.features);
    crate::models::ensure_unique_feature_ids(&mut project.features);
    Ok(project)
}

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

fn keywords_without_methylation(keywords: &str) -> String {
    keywords
        .split(';')
        .map(str::trim)
        .filter(|part| !part.is_empty() && !part.to_ascii_lowercase().starts_with("methylation:"))
        .collect::<Vec<_>>()
        .join("; ")
}

/// Write a [`ProjectData`] as a SnapGene-flavoured GenBank file.
pub fn write_gbk(project: &ProjectData, path: &Path) -> io::Result<()> {
    let mut record = Seq::empty();

    let name = if project.name.is_empty() {
        path.file_stem()
            .map(|s| s.to_string_lossy().replace(' ', "_"))
            .unwrap_or_else(|| "libregene".to_string())
    } else {
        project.name.replace(' ', "_")
    };
    record.name = Some(name);
    record.topology = if project.topology == "circular" {
        Topology::Circular
    } else {
        Topology::Linear
    };
    record.molecule_type = Some(match project.molecule_type.as_str() {
        "rna" => "ss-RNA".to_string(),
        _ => "DNA".to_string(),
    });
    record.division = "SYN".to_string();
    record.seq = project.sequence.as_bytes().to_vec();
    record.len = Some(project.sequence.len());
    let now = chrono::Local::now();
    record.date = Some(gb_io::seq::Date::from_ymd(now.year(), now.month(), now.day()).unwrap());
    record.definition = Some(if project.definition.is_empty() {
        ".".to_string()
    } else {
        project.definition.clone()
    });
    record.accession = Some(".".to_string());
    record.version = Some(".".to_string());
    let keywords = keywords_without_methylation(&project.keywords);
    record.keywords = Some(if keywords.is_empty() {
        ".".to_string()
    } else {
        keywords
    });
    record.source = Some(gb_io::seq::Source {
        source: "synthetic DNA construct".to_string(),
        organism: Some("synthetic DNA construct".to_string()),
    });

    // Add source feature — SnapGene style with /lab_host
    let source_loc = Location::Range(
        (0, Before(false)),
        (project.sequence.len() as i64, After(false)),
    );
    record.features.push(GbFeature {
        kind: Cow::Borrowed("source"),
        location: source_loc,
        qualifiers: vec![
            (
                Cow::Borrowed("lab_host"),
                Some(if project.lab_host.is_empty() {
                    "Escherichia coli".to_string()
                } else {
                    project.lab_host.clone()
                }),
            ),
            (
                Cow::Borrowed("mol_type"),
                Some(match project.molecule_type.as_str() {
                    "rna" => "other RNA".to_string(),
                    _ => "other DNA".to_string(),
                }),
            ),
            (
                Cow::Borrowed("organism"),
                Some("synthetic DNA construct".to_string()),
            ),
        ],
    });

    // Add features — SnapGene-style with color and direction in /note
    for f in &project.features {
        let loc = model_range_to_gb_location(f, project.sequence.len() as i64);

        let mut qualifiers: Vec<(Cow<'static, str>, Option<String>)> = Vec::new();

        // Original qualifiers first (gene, product, codon_start, bound_moiety…)
        let skip_keys: std::collections::HashSet<&str> =
            ["label", "note", "translation", "direction"]
                .into_iter()
                .collect();
        for (k, v) in &f.qualifiers {
            if skip_keys.contains(k.as_str())
                || k.starts_with("ApEinfo_")
                || k.starts_with("libregene_")
            {
                continue;
            }
            qualifiers.push((Cow::Owned(k.clone()), Some(v.clone())));
        }

        qualifiers.push((Cow::Borrowed("label"), Some(f.name.clone())));
        qualifiers.push((Cow::Borrowed("libregene_feature_id"), Some(f.id.clone())));
        if f.strand == "." {
            qualifiers.push((Cow::Borrowed("libregene_strand"), Some("both".to_string())));
        }
        if let Some((_, note)) = f
            .qualifiers
            .iter()
            .find(|(key, _)| key == crate::file_io::feature_note::FEATURE_NOTE_KEY)
        {
            qualifiers.push((
                Cow::Borrowed(crate::file_io::feature_note::FEATURE_NOTE_KEY),
                Some(crate::file_io::feature_note::encode(note)),
            ));
        }

        // Descriptive notes
        if !f.notes.is_empty() {
            for note_line in f.notes.split("; ") {
                if !note_line.is_empty() {
                    qualifiers.push((Cow::Borrowed("note"), Some(note_line.to_string())));
                }
            }
        }

        // Segments note (SnapGene multi-segment convention)
        if f.segments.len() > 1 {
            let mut seg_note = format!("This feature has {} segments:", f.segments.len());
            for (i, seg) in f.segments.iter().enumerate() {
                seg_note.push_str(&format!(
                    "\n  {}: {} .. {}",
                    i + 1,
                    seg.start + 1,
                    seg.end + 1
                ));
                if let Some(c) = &seg.color {
                    seg_note.push_str(&format!(" / {}", c));
                }
            }
            qualifiers.push((Cow::Borrowed("note"), Some(seg_note)));
        }

        // Color note; reverse strand merges "direction: LEFT" (SnapGene style)
        let automatic = crate::file_io::color::has_automatic_color(f);
        let color_note = if automatic {
            (f.strand == "-").then(|| "direction: LEFT".to_string())
        } else if f.strand == "-" {
            Some(format!("color: {}; direction: LEFT", f.color))
        } else {
            Some(format!("color: {}", f.color))
        };
        if let Some(note) = color_note {
            qualifiers.push((Cow::Borrowed("note"), Some(note)));
        }

        record.features.push(GbFeature {
            kind: Cow::Owned(if f.ftype.is_empty() {
                "misc_feature".to_string()
            } else {
                f.ftype.clone()
            }),
            location: loc,
            qualifiers,
        });
    }

    // Serialize primers — SnapGene-style with color + sequence in /note
    serialize_primers_snapgene(project, &mut record);

    // Serialize alignments as misc_features with libregene_align_* qualifiers
    serialize_alignments_gbk(project, &mut record, path);

    // Serialize per-strand text colors on a dedicated carrier misc_feature
    serialize_text_colors_gbk(project, &mut record);

    super::write_atomic(path, |file| {
        let mut writer = SeqWriter::new(file);
        writer.write(&record)
    })
}

/// Serialize alignments as `misc_feature`s spanning the first segment
/// (full length when there are no segments). The read sequence, optional Phred
/// scores, strand and algorithm travel in custom qualifiers; position is recomputed on parse.
fn serialize_alignments_gbk(project: &ProjectData, record: &mut Seq, gbk_path: &Path) {
    for a in &project.alignments {
        let (start, end) = match a.segments.first() {
            Some(seg) => (seg.start as i64, seg.end as i64),
            None => (0, project.sequence.len().saturating_sub(1) as i64),
        };
        let loc = Location::Range((start, Before(false)), (end + 1, After(false)));

        let mut qualifiers = vec![
            (Cow::Borrowed("label"), Some(a.name.clone())),
            (
                Cow::Borrowed("libregene_align_strand"),
                Some(a.strand.clone()),
            ),
            (
                Cow::Borrowed("libregene_align_algorithm"),
                Some(a.algorithm.clone()),
            ),
            (Cow::Borrowed("libregene_align_seq"), Some(a.seq.clone())),
        ];
        if let Some(quality) = a.quality.as_ref().filter(|q| q.len() == a.seq.len()) {
            let encoded = quality
                .iter()
                .map(|&q| (q.min(93) + 33) as char)
                .collect::<String>();
            qualifiers.push((Cow::Borrowed("libregene_align_quality"), Some(encoded)));
        }
        if let Some(path) = &a.trace_path {
            qualifiers.push((
                Cow::Borrowed("libregene_trace_file"),
                Some(relativize_trace_path(path, gbk_path)),
            ));
        }
        record.features.push(GbFeature {
            kind: Cow::Borrowed("misc_feature"),
            location: loc,
            qualifiers,
        });
    }
}

/// Serialize per-strand text colors as one `misc_feature` spanning the whole
/// sequence, carrying `libregene_textcolor_top` / `_bottom` qualifiers
/// (see `file_io::strand_colors`). The bottom strand is DNA-only. Nothing is
/// written when both strands are entirely default-colored.
fn serialize_text_colors_gbk(project: &ProjectData, record: &mut Seq) {
    let seq_len = project.sequence.len() as i64;
    if seq_len == 0 {
        return;
    }
    let top = strand_colors::canonicalize(&project.text_colors_top, seq_len);
    let bottom = if project.is_dna() {
        strand_colors::canonicalize(&project.text_colors_bottom, seq_len)
    } else {
        Vec::new()
    };
    if top.is_empty() && bottom.is_empty() {
        return;
    }
    let loc = Location::Range((0, Before(false)), (seq_len, After(false)));
    let mut qualifiers = vec![(
        Cow::Borrowed("label"),
        Some("libregene_text_colors".to_string()),
    )];
    if !top.is_empty() {
        qualifiers.push((
            Cow::Borrowed("libregene_textcolor_top"),
            Some(strand_colors::encode_gbk_value(&top)),
        ));
    }
    if !bottom.is_empty() {
        qualifiers.push((
            Cow::Borrowed("libregene_textcolor_bottom"),
            Some(strand_colors::encode_gbk_value(&bottom)),
        ));
    }
    record.features.push(GbFeature {
        kind: Cow::Borrowed("misc_feature"),
        location: loc,
        qualifiers,
    });
}

/// Serialize primers in SnapGene format.
fn serialize_primers_snapgene(project: &ProjectData, record: &mut Seq) {
    for p in &project.primers {
        let best = match p.binding_sites.first() {
            Some(bs) => bs,
            // No binding site: persist via libregene qualifiers so the
            // primer still survives a save→reload.
            None => {
                push_fallback_primer(record, p);
                continue;
            }
        };
        let ms = best.template_start;
        let me = best.template_end;

        // SnapGene primer sequence: 5' tail lowercase + binding region uppercase
        let seq = if best.five_prime_tail.is_empty() {
            p.primer_seq.to_uppercase()
        } else {
            let tail_len = best.five_prime_tail.len().min(p.primer_seq.len());
            format!(
                "{}{}",
                p.primer_seq[..tail_len].to_lowercase(),
                p.primer_seq[tail_len..].to_uppercase()
            )
        };
        let direction = if p.r#type == "rev" { "LEFT" } else { "RIGHT" };
        let note = format!("direction: {}; sequence: {}", direction, seq);

        let loc = if me <= ms {
            // Binding site wraps the origin of a circular template.
            let tlen = project.sequence.len() as i64;
            Location::Join(vec![
                Location::Range((ms, Before(false)), (tlen, After(false))),
                Location::Range((0, Before(false)), (me, After(false))),
            ])
        } else {
            Location::Range((ms, Before(false)), (me, After(false)))
        };
        let loc = if p.r#type == "rev" {
            Location::Complement(Box::new(loc))
        } else {
            loc
        };

        // Keep the authoritative primer identity/sequence in libregene
        // qualifiers: the SnapGene note only stores a case-normalized
        // sequence, and without these the primer id/type would be re-derived
        // on reload.
        let mut qualifiers = vec![
            (Cow::Borrowed("label"), Some(p.name.clone())),
            (Cow::Borrowed("note"), Some(note)),
            (Cow::Borrowed("libregene_primer_id"), Some(p.id.clone())),
            (
                Cow::Borrowed("libregene_primer_type"),
                Some(p.r#type.clone()),
            ),
            (
                Cow::Borrowed("libregene_primer_seq"),
                Some(p.primer_seq.clone()),
            ),
        ];
        if p.hidden {
            qualifiers.push((
                Cow::Borrowed("libregene_primer_hidden"),
                Some("true".to_string()),
            ));
        }
        record.features.push(GbFeature {
            kind: Cow::Borrowed("primer_bind"),
            location: loc,
            qualifiers,
        });
    }
}

// ---------------------------------------------------------------------------
// Coordinate helpers
// ---------------------------------------------------------------------------

/// Extract (segments, overall_start, overall_end) from a [`Location`].
///
/// All returned coordinates are 0-based inclusive.
fn extract_location_bounds(loc: &Location) -> (Vec<Segment>, i64, i64) {
    match loc {
        Location::Join(parts) | Location::Order(parts) => {
            let mut segs = Vec::with_capacity(parts.len());
            let mut start = i64::MAX;
            let mut end = i64::MIN;
            for p in parts {
                let range = match p {
                    Location::Range((s, _), (e, _)) => Some((*s, *e)),
                    Location::Complement(inner) => {
                        if let Location::Range((s, _), (e, _)) = inner.as_ref() {
                            // Complement's coordinates are the same — only the
                            // strand is affected, which is handled by strand_from_gb_location.
                            Some((*s, *e))
                        } else {
                            None
                        }
                    }
                    _ => None,
                };
                if let Some((seg_start, seg_end_raw)) = range {
                    let seg_end = seg_end_raw - 1; // 0-based inclusive
                    segs.push(Segment {
                        start: seg_start,
                        end: seg_end,
                        color: None,
                    });
                    start = start.min(seg_start);
                    end = end.max(seg_end);
                }
            }
            (segs, start, end)
        }
        Location::Complement(inner) => {
            let (segs, s, e) = extract_location_bounds(inner);
            (segs, s, e)
        }
        Location::Range((s, _), (e, _)) => {
            let seg_end = e - 1;
            let seg = Segment {
                start: *s,
                end: seg_end,
                color: None,
            };
            (vec![seg], *s, seg_end)
        }
        Location::Between(s, _) => {
            let seg = Segment {
                start: *s,
                end: *s,
                color: None,
            };
            (vec![seg], *s, *s)
        }
        _ => (vec![], 0, 0),
    }
}

/// Determine strand from a GenBank location.
fn strand_from_gb_location(loc: &Location) -> String {
    match loc {
        Location::Complement(_) => "-".to_string(),
        _ => ".".to_string(),
    }
}

/// Convert a model feature location to a `gb-io` [`Location`].
///
/// Multi-segment features are written as a join() over their segments in
/// stored order. A single-range feature whose start > end wraps the origin of
/// a circular molecule and is written as join(start..len, 1..end). Model
/// coordinates are 0-based inclusive; gb-io Range is 0-based end-exclusive.
fn model_range_to_gb_location(f: &Feature, len: i64) -> Location {
    let range = |s: i64, e: i64| Location::Range((s, Before(false)), (e + 1, After(false)));
    let loc = if f.segments.len() > 1 {
        Location::Join(
            f.segments
                .iter()
                .map(|seg| range(seg.start, seg.end))
                .collect(),
        )
    } else if f.start > f.end {
        Location::Join(vec![range(f.start, len - 1), range(0, f.end)])
    } else {
        range(f.start, f.end)
    };
    if f.strand == "-" {
        Location::Complement(Box::new(loc))
    } else {
        loc
    }
}

/// Parse a GenBank location string (e.g. "complement(1..100)", "join(1..50,60..100)")
/// and return (segments, overall_start, overall_end, strand).
/// GenBank locations are 1-based inclusive; the returned coordinates are
/// shifted to the model's 0-based inclusive convention.
/// This is the FILE-FORMAT parser — use it only where GenBank spec semantics
/// are required (.gbk/.gpt file parsing). App-internal APIs use
/// [`parse_location_string_0based`].
/// Returns None on parse failure.
pub fn parse_location_string(s: &str) -> Option<(Vec<Segment>, i64, i64, String)> {
    parse_location_string_impl(s, true)
}

/// Parse a 0-based inclusive location string (e.g. "99..199",
/// "complement(49..79)", "join(0..99,199..299)") — the App-internal coordinate
/// convention shared by the model, digests and all MCP/Tauri APIs. Same
/// grammar as [`parse_location_string`] but without the GenBank 1-based shift.
/// Returns None on parse failure.
pub fn parse_location_string_0based(s: &str) -> Option<(Vec<Segment>, i64, i64, String)> {
    parse_location_string_impl(s, false)
}

fn parse_location_string_impl(
    s: &str,
    one_based: bool,
) -> Option<(Vec<Segment>, i64, i64, String)> {
    let s = s.trim();
    let (inner, strand) = if let Some(rest) = s.strip_prefix("complement(") {
        rest.strip_suffix(')').map(|r| (r, "-"))
    } else if let Some(rest) = s.strip_prefix("Complement(") {
        rest.strip_suffix(')').map(|r| (r, "-"))
    } else {
        Some((s, "+"))
    }?;

    let inner = inner.trim();

    let parts: Vec<&str> = if let Some(rest) = inner.strip_prefix("join(") {
        rest.strip_suffix(')')?
            .split(',')
            .map(|p| p.trim())
            .collect()
    } else if let Some(rest) = inner.strip_prefix("order(") {
        rest.strip_suffix(')')?
            .split(',')
            .map(|p| p.trim())
            .collect()
    } else {
        vec![inner]
    };

    if parts.is_empty() {
        return None;
    }

    let shift = if one_based { 1 } else { 0 };
    let mut segments = Vec::new();
    for part in &parts {
        if let Some(dotdot) = part.find("..") {
            let start_str = part[..dotdot].trim();
            let end_str = part[dotdot + 2..].trim();
            let start: i64 = start_str.parse().ok()?;
            let end: i64 = end_str.parse().ok()?;
            if start < shift || end < shift || start > end {
                return None;
            }
            segments.push(Segment {
                start: start - shift,
                end: end - shift,
                color: None,
            });
        } else {
            // Single position
            let pos: i64 = part.trim().parse().ok()?;
            if pos < shift {
                return None;
            }
            segments.push(Segment {
                start: pos - shift,
                end: pos - shift,
                color: None,
            });
        }
    }

    let overall_start = segments.iter().map(|s| s.start).min().unwrap_or(0);
    let overall_end = segments.iter().map(|s| s.end).max().unwrap_or(0);

    Some((segments, overall_start, overall_end, strand.to_string()))
}

// ---------------------------------------------------------------------------
//  Fallback primer parser / serializer
// ---------------------------------------------------------------------------

/// Build the core qualifier pairs for a primer (libregene format).
///
/// Shared between [`serialize_primers_fallback`] and
/// `crate::primer::gbk::serialize_primers_gbk` to avoid duplicating
/// the qualifier-building logic.
///
/// Returns `(match_start, match_end, qualifier_pairs)`.
pub(crate) fn build_primer_qualifier_pairs(p: &Primer) -> (i64, i64, Vec<(String, String)>) {
    let best = p.binding_sites.first();
    let match_start = best.map(|b| b.template_start).unwrap_or(0);
    let match_end = best.map(|b| b.template_end).unwrap_or(0);

    let mut qualifiers: Vec<(String, String)> = vec![
        ("label".to_string(), p.name.clone()),
        ("libregene_primer_id".to_string(), p.id.clone()),
        ("libregene_primer_type".to_string(), p.r#type.clone()),
        ("libregene_primer_seq".to_string(), p.primer_seq.clone()),
    ];
    if p.hidden {
        qualifiers.push(("libregene_primer_hidden".to_string(), "true".to_string()));
    }

    if !p.binding_sites.is_empty() {
        let parts: Vec<String> = p
            .binding_sites
            .iter()
            .map(|bs| format!("{},{},{:.1}", bs.template_start, bs.template_end, bs.tm))
            .collect();
        qualifiers.push(("libregene_bindings".to_string(), parts.join(";")));
    }

    (match_start, match_end, qualifiers)
}

/// Fallback `.gbk` primer serializer.
#[allow(dead_code)]
fn serialize_primers_fallback(project: &ProjectData, record: &mut Seq) {
    for p in &project.primers {
        push_fallback_primer(record, p);
    }
}

/// Write one primer as a `primer_bind` feature carrying libregene qualifiers
/// (label/id/type/seq). Used for primers without a binding site, where the
/// SnapGene representation has no valid template position.
fn push_fallback_primer(record: &mut Seq, p: &Primer) {
    let (ms, me, qualifier_pairs) = build_primer_qualifier_pairs(p);
    let qualifiers: Vec<(Cow<'static, str>, Option<String>)> = qualifier_pairs
        .into_iter()
        .map(|(k, v)| (Cow::Owned(k), Some(v)))
        .collect();

    let loc = Location::Range((ms, Before(false)), (me + 1, After(false)));
    let loc = if p.r#type == "rev" {
        Location::Complement(Box::new(loc))
    } else {
        loc
    };

    record.features.push(GbFeature {
        kind: Cow::Borrowed("primer_bind"),
        location: loc,
        qualifiers,
    });
}

// ---------------------------------------------------------------------------
// SnapGene note format helpers
// ---------------------------------------------------------------------------

/// Check if a note string looks like a SnapGene color note: `color: #XXXXXX`
fn is_snapgene_color_note(note: &str) -> bool {
    note.starts_with("color:") || note.starts_with("color：")
}

/// Check if a note string looks like a SnapGene direction note.
fn is_snapgene_direction_note(note: &str) -> bool {
    note.contains("direction:") || note.contains("direction：")
}

/// Parse color from SnapGene note format: `color: #XXXXXX` or `color: 黑色`
fn parse_snapgene_color_from_notes(notes: &[&str]) -> String {
    for note in notes {
        if let Some(rest) = note
            .strip_prefix("color:")
            .or_else(|| note.strip_prefix("color："))
        {
            let color_part = rest.split(';').next().unwrap_or("").trim();
            // Handle Chinese color names
            if let Some(hex) = chinese_color_to_hex(color_part) {
                return hex.to_string();
            }
            // Handle hex colors
            let normalized = normalize_color(color_part);
            if !normalized.is_empty() {
                return normalized;
            }
        }
    }
    String::new()
}

/// Parse direction from SnapGene note: `direction: RIGHT` or `direction: LEFT`
fn parse_snapgene_direction_from_notes(notes: &[&str]) -> String {
    for note in notes {
        if note.contains("direction: RIGHT") || note.contains("direction： RIGHT") {
            return "+".to_string();
        }
        if note.contains("direction: LEFT") || note.contains("direction： LEFT") {
            return "-".to_string();
        }
    }
    ".".to_string()
}

/// Parse primer info from SnapGene note: `color: COLOR; sequence: ACTG...; added: DATE`
fn parse_snapgene_primer_note(note: &str) -> Option<(String, String)> {
    // Expected format: "color: COLOR; sequence: SEQUENCE; added: DATE"
    let note = note.trim_matches('"').trim();
    let mut color = String::new();
    let mut sequence = String::new();

    for part in note.split(';') {
        let part = part.trim();
        if let Some(val) = part
            .strip_prefix("color:")
            .or_else(|| part.strip_prefix("color："))
        {
            let c = val.trim();
            if let Some(hex) = chinese_color_to_hex(c) {
                color = hex.to_string();
            } else {
                let normalized = normalize_color(c);
                if !normalized.is_empty() {
                    color = normalized;
                }
            }
        } else if let Some(val) = part
            .strip_prefix("sequence:")
            .or_else(|| part.strip_prefix("sequence："))
        {
            // Wrapped GenBank notes may embed newlines/spaces mid-sequence.
            sequence = val.chars().filter(|c| !c.is_whitespace()).collect();
        }
    }

    if sequence.is_empty() {
        None
    } else {
        Some((color, sequence))
    }
}

/// Parse a SnapGene multi-segment note:
/// `This feature has N segments:\n  1: start .. end / #color / name\n  ...`
///
/// Coordinates in the note are 1-based; returned segments are 0-based inclusive.
/// Returns the segments plus any leftover descriptive text after the segment
/// list (e.g. "Cleavage site after base 2417"). Returns None for ordinary notes.
fn parse_segments_note(note: &str) -> Option<(Vec<Segment>, String)> {
    let idx = note.find("segments:")?;
    if !note[..idx].contains("has") {
        return None;
    }
    let body = &note[idx + "segments:".len()..];
    static SEGMENTS_RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = SEGMENTS_RE.get_or_init(|| {
        regex::Regex::new(r"(\d+)\s*:\s*(\d+)\s*\.\.\s*(\d+)(?:\s*/\s*(#[0-9A-Fa-f]+))?").unwrap()
    });
    let mut segs = Vec::new();
    let mut last_end = 0;
    for cap in re.captures_iter(body) {
        let m = cap.get(0).unwrap();
        let start: i64 = cap[2].parse().ok()?;
        let end: i64 = cap[3].parse().ok()?;
        segs.push(Segment {
            start: start - 1,
            end: end - 1,
            color: cap.get(4).map(|c| c.as_str().to_string()),
        });
        last_end = m.end();
    }
    if segs.is_empty() {
        return None;
    }
    let mut rest = body[last_end..]
        .trim()
        .trim_matches(|c| c == '"' || c == ';')
        .trim()
        .to_string();
    // A leading "/ name" is the last segment's name — drop it, keep any
    // following descriptive text (e.g. "Cleavage site after base 2417").
    if rest.starts_with('/') {
        rest = match rest.find('\n') {
            Some(nl) => rest[nl + 1..].trim().to_string(),
            None => String::new(),
        };
    }
    Some((segs, rest))
}

/// Map Chinese color names to hex values (common in SnapGene exports).
fn chinese_color_to_hex(name: &str) -> Option<&'static str> {
    match name {
        "黑色" => Some("#000000"),
        "白色" => Some("#FFFFFF"),
        "红色" => Some("#FF0000"),
        "绿色" => Some("#00FF00"),
        "蓝色" => Some("#0000FF"),
        "黄色" => Some("#FFFF00"),
        "橙色" => Some("#FFA500"),
        _ => None,
    }
}

/// Extract the binding (match) portion and 5' tail from a SnapGene primer sequence.
///
/// SnapGene uses lowercase for 5' tail (and internal non-binding regions) and
/// UPPERCASE for the binding region. The last contiguous uppercase block is the
/// binding region; everything before it is the 5' tail.
///
/// Returns `(mismatch_str, match_str)`.
fn split_snapgene_primer_seq(seq: &str) -> (String, String) {
    // Find the LAST contiguous uppercase block
    let chars: Vec<char> = seq.chars().collect();
    let mut upper_end = chars.len();
    let mut upper_start = chars.len();

    // Scan backwards to find the last uppercase block
    let mut in_upper = false;
    for i in (0..chars.len()).rev() {
        let is_upper = chars[i].is_ascii_uppercase();
        if is_upper && !in_upper {
            upper_end = i + 1;
            in_upper = true;
        } else if !is_upper && in_upper {
            upper_start = i + 1;
            break;
        }
    }
    if in_upper && upper_start == chars.len() {
        // The uppercase block extends to the beginning
        upper_start = 0;
    }

    let mismatch = seq[..upper_start].to_string();
    let match_str = seq[upper_start..upper_end].to_string();
    (mismatch, match_str)
}

/// Parse a primer_bind feature into a [`Primer`].
///
/// Tries these sources for the primer sequence (in order):
/// 1. `libregene_primer_seq` qualifier
/// 2. SnapGene note format (`sequence: ...`)
/// 3. Infer from template DNA at the feature's location
///
/// Binding sites are recomputed later by the alignment engine.
fn parse_snapgene_primer(f: &GbFeature, seq: &str) -> Option<Primer> {
    let label = f.qualifier_values("label").next().unwrap_or("unknown");
    let ptype = f
        .qualifier_values("libregene_primer_type")
        .next()
        .filter(|t| matches!(*t, "fwd" | "rev"))
        .map(str::to_string)
        .unwrap_or_else(|| match &f.location {
            Location::Complement(_) => "rev".to_string(),
            _ => "fwd".to_string(),
        });

    let primer_seq = f
        .qualifier_values("libregene_primer_seq")
        .next()
        .map(|s| s.chars().filter(|c| !c.is_whitespace()).collect())
        .or_else(|| {
            f.qualifier_values("note")
                .filter_map(parse_snapgene_primer_note)
                .map(|(_, seq)| {
                    let (mism, mstr) = split_snapgene_primer_seq(&seq);
                    format!("{}{}", mism.to_lowercase(), mstr.to_uppercase())
                })
                .next()
        })
        .or_else(|| {
            let (segs, _, _) = extract_location_bounds(&f.location);
            let seg = segs.first()?;
            if seg.start < 0 || (seg.end as usize) >= seq.len() {
                return None;
            }
            let sub = &seq[seg.start as usize..=seg.end as usize];
            Some(if ptype == "rev" {
                crate::utils::reverse_complement(sub)
            } else {
                sub.to_string()
            })
        })?;

    if primer_seq.is_empty() {
        return None;
    }

    let primer_id = f
        .qualifier_values("libregene_primer_id")
        .next()
        .unwrap_or(label);

    Some(Primer {
        id: primer_id.to_string(),
        name: label.to_string(),
        r#type: ptype,
        primer_seq,
        hidden: f
            .qualifier_values("libregene_primer_hidden")
            .next()
            .is_some_and(|value| value.eq_ignore_ascii_case("true")),
        binding_sites: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn canonical_trace_paths_use_relative_paths_on_the_same_root() {
        let trace = Path::new("/work/traces/read.ab1");
        let dir = Path::new("/work/project");
        assert_eq!(
            relativize_canonical_trace_path(trace, dir),
            "../traces/read.ab1"
        );
    }

    #[cfg(windows)]
    #[test]
    fn trace_paths_on_another_windows_drive_stay_absolute() {
        let trace = Path::new(r"C:\traces\read.ab1");
        let dir = Path::new(r"D:\project");
        assert_eq!(
            relativize_canonical_trace_path(trace, dir),
            r"C:\traces\read.ab1"
        );
    }

    #[test]
    fn test_parse_location_string_1based() {
        // GenBank file-format semantics: 1-based inclusive input → 0-based model.
        let (segs, start, end, strand) = parse_location_string("100..200").unwrap();
        assert_eq!((start, end, strand.as_str()), (99, 199, "+"));
        assert_eq!(segs.len(), 1);
        assert_eq!((segs[0].start, segs[0].end), (99, 199));

        let (segs, start, end, strand) = parse_location_string("complement(50..80)").unwrap();
        assert_eq!((start, end, strand.as_str()), (49, 79, "-"));
        assert_eq!(segs.len(), 1);

        let (segs, start, end, strand) = parse_location_string("join(1..100,200..300)").unwrap();
        assert_eq!((start, end, strand.as_str()), (0, 299, "+"));
        assert_eq!(segs.len(), 2);
        assert_eq!((segs[0].start, segs[0].end), (0, 99));
        assert_eq!((segs[1].start, segs[1].end), (199, 299));

        let (segs, start, end, _) = parse_location_string("order(10..20,5..8)").unwrap();
        assert_eq!((start, end), (4, 19));
        assert_eq!(segs.len(), 2);

        // Single position
        let (segs, start, end, _) = parse_location_string("42").unwrap();
        assert_eq!((start, end), (41, 41));
        assert_eq!(segs.len(), 1);

        // 1-based rejects 0 and reversed ranges
        assert!(parse_location_string("0..10").is_none());
        assert!(parse_location_string("0").is_none());
        assert!(parse_location_string("200..100").is_none());
        assert!(parse_location_string("abc").is_none());
        assert!(parse_location_string("join()").is_none());
    }

    #[test]
    fn test_parse_location_string_0based() {
        // App-internal semantics: coordinates are already 0-based inclusive.
        let (segs, start, end, strand) = parse_location_string_0based("99..199").unwrap();
        assert_eq!((start, end, strand.as_str()), (99, 199, "+"));
        assert_eq!((segs[0].start, segs[0].end), (99, 199));

        // 0 is a valid coordinate here
        let (segs, start, end, _) = parse_location_string_0based("0..99").unwrap();
        assert_eq!((start, end), (0, 99));
        assert_eq!((segs[0].start, segs[0].end), (0, 99));

        let (_, start, end, strand) = parse_location_string_0based("complement(49..79)").unwrap();
        assert_eq!((start, end, strand.as_str()), (49, 79, "-"));

        let (segs, start, end, _) = parse_location_string_0based("join(0..99,199..299)").unwrap();
        assert_eq!((start, end), (0, 299));
        assert_eq!(segs.len(), 2);
        assert_eq!((segs[1].start, segs[1].end), (199, 299));

        let (_, start, end, _) = parse_location_string_0based("order(9..19,4..7)").unwrap();
        assert_eq!((start, end), (4, 19));

        // Single position
        let (_, start, end, _) = parse_location_string_0based("41").unwrap();
        assert_eq!((start, end), (41, 41));
        let (_, start, end, _) = parse_location_string_0based("0").unwrap();
        assert_eq!((start, end), (0, 0));

        // Negative and reversed ranges are rejected
        assert!(parse_location_string_0based("-1..10").is_none());
        assert!(parse_location_string_0based("199..99").is_none());
        assert!(parse_location_string_0based("abc").is_none());
        assert!(parse_location_string_0based("join()").is_none());
    }

    #[test]
    fn test_mrna_name_prefers_product_over_gene() {
        let path = std::env::temp_dir().join(format!(
            "libregene_mrna_product_name_{}.gbk",
            std::process::id()
        ));
        std::fs::write(
            &path,
            r#"LOCUS       TEST                      12 bp    DNA     linear   UNA 10-DEC-2026
DEFINITION  test.
ACCESSION   TEST
VERSION     TEST
FEATURES             Location/Qualifiers
     mRNA            1..12
                     /gene="GENE"
                     /product="Example product"
ORIGIN
        1 acgtacgtacgt
//
"#,
        )
        .unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert_eq!(parsed.features.len(), 1);
        assert_eq!(parsed.features[0].name, "Example product");
    }

    #[test]
    fn test_cds_name_prefers_product_over_gene() {
        let path = std::env::temp_dir().join(format!(
            "libregene_cds_product_name_{}.gbk",
            std::process::id()
        ));
        std::fs::write(
            &path,
            r#"LOCUS       TEST                      12 bp    DNA     linear   UNA 10-DEC-2026
DEFINITION  test.
ACCESSION   TEST
VERSION     TEST
FEATURES             Location/Qualifiers
     CDS             1..12
                     /gene="GENE"
                     /product="Example product"
ORIGIN
        1 acgtacgtacgt
//
"#,
        )
        .unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert_eq!(parsed.features.len(), 1);
        assert_eq!(parsed.features[0].name, "Example product");
    }

    #[test]
    fn duplicate_feature_names_and_locations_get_distinct_ids() {
        let path = std::env::temp_dir().join(format!(
            "libregene_duplicate_feature_ids_{}.gbk",
            std::process::id()
        ));
        std::fs::write(
            &path,
            r#"LOCUS       TEST                      12 bp    DNA     linear   UNA 10-DEC-2026
DEFINITION  test.
ACCESSION   TEST
VERSION     TEST
FEATURES             Location/Qualifiers
     CDS             1..12
                     /gene="PIF1"
                     /product="same product"
     CDS             1..12
                     /gene="PIF1"
                     /product="same product"
ORIGIN
        1 acgtacgtacgt
//
"#,
        )
        .unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert_eq!(parsed.features.len(), 2);
        assert_eq!(parsed.features[0].name, "same product");
        assert_eq!(parsed.features[1].name, "same product");
        assert_eq!(parsed.features[0].id, "same product_0");
        assert_eq!(parsed.features[1].id, "same product_0_2");
    }

    #[test]
    fn automatic_feature_color_is_deterministic_and_not_saved() {
        let source = std::env::temp_dir().join(format!(
            "libregene_auto_color_source_{}.gbk",
            std::process::id()
        ));
        let saved = std::env::temp_dir().join(format!(
            "libregene_auto_color_saved_{}.gbk",
            std::process::id()
        ));
        std::fs::write(
            &source,
            r#"LOCUS       TEST                      12 bp    DNA     linear   UNA 10-DEC-2026
DEFINITION  test.
ACCESSION   TEST
VERSION     TEST
FEATURES             Location/Qualifiers
     CDS             complement(1..12)
                     /product="PIF1"
ORIGIN
        1 acgtacgtacgt
//
"#,
        )
        .unwrap();
        let parsed = parse_gbk(&source).unwrap();
        let expected = crate::file_io::color::automatic_color("PIF1");
        assert_eq!(parsed.features[0].color, expected);
        assert!(crate::file_io::color::has_automatic_color(
            &parsed.features[0]
        ));

        write_gbk(&parsed, &saved).unwrap();
        let text = std::fs::read_to_string(&saved).unwrap();
        assert!(!text.contains("color:"), "{text}");
        assert!(text.contains("direction: LEFT"), "{text}");
        assert!(!text.contains("libregene_automatic_color"), "{text}");
        let reparsed = parse_gbk(&saved).unwrap();
        assert_eq!(reparsed.features[0].color, expected);

        let _ = std::fs::remove_file(&source);
        let _ = std::fs::remove_file(&saved);
    }

    #[test]
    fn test_reverse_complement() {
        assert_eq!(crate::utils::reverse_complement("ATGC"), "GCAT");
        assert_eq!(crate::utils::reverse_complement("AATT"), "AATT");
    }

    #[test]
    fn test_split_snapgene_primer_seq() {
        let (mism, mstr) = split_snapgene_primer_seq("ggACTAGTgccaccATGGTGAGCAAGGGCGAG");
        assert_eq!(mism, "ggACTAGTgccacc");
        assert_eq!(mstr, "ATGGTGAGCAAGGGCGAG");
    }

    #[test]
    fn test_split_snapgene_no_tail() {
        let (mism, mstr) = split_snapgene_primer_seq("ATGGTGAGCAAGGGCGAG");
        assert_eq!(mism, "");
        assert_eq!(mstr, "ATGGTGAGCAAGGGCGAG");
    }

    #[test]
    fn test_chinese_color() {
        assert_eq!(chinese_color_to_hex("黑色"), Some("#000000"));
        assert_eq!(chinese_color_to_hex("蓝色"), Some("#0000FF"));
    }

    #[test]
    fn test_parse_snapgene_color() {
        let notes = vec!["color: #ccffcc"];
        assert_eq!(parse_snapgene_color_from_notes(&notes), "#ccffcc");
    }

    #[test]
    fn test_parse_snapgene_direction() {
        let notes = vec!["color: #ffffff; direction: RIGHT"];
        assert_eq!(parse_snapgene_direction_from_notes(&notes), "+");
    }

    #[test]
    fn test_parse_snapgene_primer_note() {
        let note = "color: 黑色; sequence: ggACTAGTgccaccATGGTGAGCAAGGGCGAG; added: 2026-02-26";
        let (color, seq) = parse_snapgene_primer_note(note).unwrap();
        assert_eq!(color, "#000000");
        assert_eq!(seq, "ggACTAGTgccaccATGGTGAGCAAGGGCGAG");
    }

    #[test]
    fn test_parse_snapgene_primer_note_wrapped_sequence() {
        // Regression: GenBank wraps long qualifier values across lines; the
        // embedded newline must not survive into the primer sequence.
        let note = "direction: LEFT; sequence:\nAAGCTGCTTTGACCAGAGCATTCGCATATCTACACTTAGTAGAAATTGAGCGCAACTG\nCGCTGCTGCGGT";
        let (_, seq) = parse_snapgene_primer_note(note).unwrap();
        assert_eq!(
            seq,
            "AAGCTGCTTTGACCAGAGCATTCGCATATCTACACTTAGTAGAAATTGAGCGCAACTGCGCTGCTGCGGT"
        );
    }

    #[cfg(not(feature = "legacy-aligners"))]
    #[test]
    fn test_legacy_alignment_algorithm_migrates_on_read() {
        let mut x = 42u64;
        let sequence: String = (0..300)
            .map(|_| {
                x = x
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                b"ACGT"[(x >> 33) as usize & 3] as char
            })
            .collect();
        let read = sequence[100..180].to_string();
        let mut aln = crate::align::align_query_checked_with(
            &sequence,
            &read,
            false,
            crate::align::AlignAlgorithm::SnapGene,
        )
        .unwrap();
        aln.algorithm = "blast".to_string();
        aln.quality = Some(vec![40; read.len()]);
        let project = ProjectData {
            sequence: sequence.clone(),
            length: sequence.len() as i64,
            alignments: vec![aln],
            ..Default::default()
        };
        let path = std::env::temp_dir().join(format!(
            "libregene_aln_legacy_migration_{}.gbk",
            std::process::id()
        ));
        write_gbk(&project, &path).unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        let actual = &parsed.alignments[0];
        assert_eq!(actual.algorithm, "snapgene");
        assert_eq!(actual.quality, Some(vec![40; read.len()]));
        assert_eq!(actual.segments[0].start, 100);
        assert_eq!(actual.segments[0].end, 179);
    }

    #[cfg(feature = "legacy-aligners")]
    #[test]
    fn test_alignment_roundtrip() {
        let mut x = 42u64;
        let sequence: String = (0..300)
            .map(|_| {
                x = x
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                b"ACGT"[(x >> 33) as usize & 3] as char
            })
            .collect();
        let read = sequence[100..180].to_string();

        let mut project = ProjectData {
            sequence: sequence.clone(),
            length: sequence.len() as i64,
            topology: "circular".to_string(),
            ..Default::default()
        };
        let mut aln = crate::align::align_query(&sequence, &read, true).unwrap();
        aln.quality = Some(vec![40; read.len()]);
        aln.id = "aln-1".to_string();
        aln.name = "read1".to_string();
        project.alignments.push(aln);

        let path = std::env::temp_dir().join(format!(
            "libregene_aln_roundtrip_{}.gbk",
            std::process::id()
        ));
        write_gbk(&project, &path).unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert_eq!(parsed.alignments.len(), 1);
        let a = &parsed.alignments[0];
        assert_eq!(a.name, "read1");
        assert_eq!(a.strand, "+");
        assert_eq!(a.algorithm, "smith-waterman");
        assert_eq!(a.seq, read);
        assert_eq!(a.quality, Some(vec![40; read.len()]));
        assert_eq!(a.segments.len(), 1);
        assert_eq!(a.segments[0].start, 100);
        assert_eq!(a.segments[0].end, 179);
        // Alignment misc_features must not leak into the features list.
        assert!(parsed
            .features
            .iter()
            .all(|f| !f.qualifiers.iter().any(|(k, _)| k == "libregene_align_seq")));
    }

    #[cfg(feature = "legacy-aligners")]
    #[test]
    fn test_reverse_alignment_roundtrip_preserves_engine_and_stats() {
        let mut x = 43u64;
        let sequence: String = (0..600)
            .map(|_| {
                x = x
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                b"ACGT"[(x >> 33) as usize & 3] as char
            })
            .collect();
        let mut read = sequence[100..500].to_string();
        read.replace_range(200..201, "A");
        read.replace_range(250..253, "");
        let raw = crate::utils::reverse_complement(&read);

        for algorithm in [
            crate::align::AlignAlgorithm::SnapGene,
            crate::align::AlignAlgorithm::BlastN,
            crate::align::AlignAlgorithm::SmithWaterman,
        ] {
            let mut aln =
                crate::align::align_query_checked_with(&sequence, &raw, false, algorithm).unwrap();
            aln.quality = Some(vec![40; aln.seq.len()]);
            aln.id = "aln-1".to_string();
            aln.name = "reverse-read".to_string();
            let expected = crate::align::alignment_diff(&aln, &sequence);
            let project = ProjectData {
                sequence: sequence.clone(),
                length: sequence.len() as i64,
                topology: "linear".to_string(),
                alignments: vec![aln.clone()],
                ..Default::default()
            };
            let path = std::env::temp_dir().join(format!(
                "libregene_aln_reverse_roundtrip_{}_{}.gbk",
                std::process::id(),
                algorithm.as_str()
            ));
            write_gbk(&project, &path).unwrap();
            let parsed = parse_gbk(&path).unwrap();
            let _ = std::fs::remove_file(&path);

            let actual = &parsed.alignments[0];
            let diff = crate::align::alignment_diff(actual, &sequence);
            assert_eq!(actual.strand, "-", "{}", algorithm.as_str());
            assert_eq!(actual.algorithm, algorithm.as_str());
            assert_eq!(actual.seq, aln.seq, "{}", algorithm.as_str());
            assert_eq!(actual.quality, aln.quality, "{}", algorithm.as_str());
            assert_eq!(actual.identity, aln.identity, "{}", algorithm.as_str());
            assert_eq!(diff.aligned_length, expected.aligned_length);
            assert_eq!(diff.mismatches.len(), expected.mismatches.len());
            assert_eq!(diff.deletions.len(), expected.deletions.len());
            assert_eq!(diff.insertions.len(), expected.insertions.len());
        }
    }

    #[test]
    fn test_genbank_translation_is_reference_only_and_not_written() {
        let feature = Feature {
            id: "cds".to_string(),
            name: "CAR".to_string(),
            start: 0,
            end: 11,
            color: "#60A5FA".to_string(),
            ftype: "CDS".to_string(),
            segments: Vec::new(),
            strand: "+".to_string(),
            notes: String::new(),
            translation: "STALE".to_string(),
            qualifiers: vec![("translation".to_string(), "STALE".to_string())],
        };
        let project = ProjectData {
            name: "translation_test".to_string(),
            sequence: "ATGGTGAGCTAA".to_string(),
            length: 12,
            topology: "linear".to_string(),
            features: vec![feature],
            ..Default::default()
        };
        let path = std::env::temp_dir().join(format!(
            "libregene_translation_reference_{}.gbk",
            std::process::id()
        ));
        write_gbk(&project, &path).unwrap();
        let written = std::fs::read_to_string(&path).unwrap();
        assert!(!written.contains("/translation="), "{written}");

        let with_imported = written.replacen(
            "/note=",
            "/translation=\"STALE\"\n                     /note=",
            1,
        );
        std::fs::write(&path, with_imported).unwrap();
        let parsed = crate::file_io::parse_file(&path).unwrap();
        assert_eq!(parsed.features[0].translation, "MVS*");
        assert_eq!(
            crate::translate::source_translation(&parsed.features[0]).as_deref(),
            Some("STALE")
        );

        write_gbk(&parsed, &path).unwrap();
        let rewritten = std::fs::read_to_string(&path).unwrap();
        assert!(!rewritten.contains("/translation="), "{rewritten}");
        let reparsed = crate::file_io::parse_file(&path).unwrap();
        assert_eq!(reparsed.features[0].translation, "MVS*");
        assert_eq!(
            crate::translate::source_translation(&reparsed.features[0]),
            None
        );
        let _ = std::fs::remove_file(&path);
    }

    fn tiny_project(topology: &str) -> ProjectData {
        ProjectData {
            sequence: "ACGTACGTACGT".to_string(),
            length: 12,
            topology: topology.to_string(),
            molecule_type: "dna".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn feature_id_survives_name_location_and_save_roundtrip() {
        let mut project = tiny_project("linear");
        project.features = vec![Feature {
            id: "feature_persistent_42".to_string(),
            name: "renamed".to_string(),
            start: 2,
            end: 8,
            color: "#60A5FA".to_string(),
            ftype: "CDS".to_string(),
            segments: Vec::new(),
            strand: "+".to_string(),
            notes: String::new(),
            translation: String::new(),
            qualifiers: Vec::new(),
        }];
        let path = std::env::temp_dir().join(format!(
            "libregene_feature_id_roundtrip_{}.gbk",
            std::process::id()
        ));
        write_gbk(&project, &path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert!(
            text.contains("/libregene_feature_id=\"feature_persistent_42\""),
            "{text}"
        );
        assert_eq!(parsed.features[0].id, "feature_persistent_42");
        assert_eq!(parsed.features[0].name, "renamed");
        assert_eq!((parsed.features[0].start, parsed.features[0].end), (2, 8));
        assert!(!parsed.features[0]
            .qualifiers
            .iter()
            .any(|(k, _)| k == "libregene_feature_id"));
    }

    #[test]
    fn both_strand_feature_round_trips_as_both() {
        let mut project = tiny_project("circular");
        project.features = vec![Feature {
            id: "term_both".to_string(),
            name: "tonB terminator".to_string(),
            start: 2,
            end: 8,
            color: "#ff2600".to_string(),
            ftype: "terminator".to_string(),
            segments: Vec::new(),
            strand: ".".to_string(),
            notes: String::new(),
            translation: String::new(),
            qualifiers: Vec::new(),
        }];
        let path = std::env::temp_dir().join(format!(
            "libregene_both_strand_roundtrip_{}.gbk",
            std::process::id()
        ));
        write_gbk(&project, &path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert!(text.contains("/libregene_strand=\"both\""), "{text}");
        assert_eq!(parsed.features[0].strand, ".");
        assert!(!parsed.features[0]
            .qualifiers
            .iter()
            .any(|(k, _)| k == "libregene_strand"));
    }

    #[test]
    fn libregene_note_is_single_encoded_and_round_trips_multiline_text() {
        let note = "First \"quoted\" line\nsecond /note=\"bad\" 100% \\ 中文\nthird";
        let mut project = tiny_project("linear");
        project.features = vec![Feature {
            id: "feature_note".to_string(),
            name: "noted".to_string(),
            start: 2,
            end: 8,
            color: "#60A5FA".to_string(),
            ftype: "misc_feature".to_string(),
            segments: Vec::new(),
            strand: "+".to_string(),
            notes: String::new(),
            translation: String::new(),
            qualifiers: vec![
                ("libregene_note".to_string(), note.to_string()),
                (
                    "libregene_note".to_string(),
                    "ignored duplicate".to_string(),
                ),
            ],
        }];
        let path = std::env::temp_dir().join(format!(
            "libregene_feature_note_roundtrip_{}.gbk",
            std::process::id()
        ));
        write_gbk(&project, &path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert_eq!(text.matches("/libregene_note=").count(), 1, "{text}");
        assert!(text.contains("%22quoted%22"), "{text}");
        assert!(text.contains("%0A"), "{text}");
        assert!(!text.contains("ignored duplicate"), "{text}");
        let notes = parsed.features[0]
            .qualifiers
            .iter()
            .filter(|(key, _)| key == "libregene_note")
            .collect::<Vec<_>>();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].1, note);
    }

    #[test]
    fn methylation_settings_are_not_persisted() {
        let mut project = tiny_project("circular");
        project.keywords = "cloning vector; methylation: Dam,Dcm".to_string();
        project.methylation_systems = vec!["dam".to_string(), "dcm".to_string()];
        let path = std::env::temp_dir().join(format!(
            "libregene_methyl_user_settings_{}.gbk",
            std::process::id()
        ));
        write_gbk(&project, &path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert!(!text.to_ascii_lowercase().contains("methylation"), "{text}");
        assert!(text.contains("cloning vector"), "{text}");
        assert_eq!(parsed.keywords, "cloning vector");
        assert!(parsed.methylation_systems.is_empty());
    }

    #[test]
    fn test_text_colors_roundtrip() {
        let mut project = tiny_project("circular");
        project.text_colors_top = vec![
            TextColorRange {
                start: 0,
                end: 3,
                color: "#00b050".to_string(),
            },
            TextColorRange {
                start: 4,
                end: 7,
                color: "#0070c0".to_string(),
            },
        ];
        project.text_colors_bottom = vec![TextColorRange {
            start: 2,
            end: 9,
            color: "#ffa500".to_string(),
        }];

        let path = std::env::temp_dir().join(format!("lg_tc_rt_{}.gbk", std::process::id()));
        write_gbk(&project, &path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert!(text.contains("/libregene_textcolor_top="), "{}", text);
        assert!(text.contains("/libregene_textcolor_bottom="), "{}", text);
        assert_eq!(parsed.text_colors_top, project.text_colors_top);
        assert_eq!(parsed.text_colors_bottom, project.text_colors_bottom);
        // The carrier must not leak into the features list.
        assert!(parsed.features.iter().all(|f| !f
            .qualifiers
            .iter()
            .any(|(k, _)| k.starts_with("libregene_textcolor"))));
    }

    #[test]
    fn test_text_colors_canonicalized_on_write() {
        // Overlapping, unsorted, out-of-range input serializes in canonical
        // form: last write wins, sorted, merged, clamped.
        let mut project = tiny_project("linear");
        project.text_colors_top = vec![
            TextColorRange {
                start: 0,
                end: 100,
                color: "#ff0000".to_string(),
            },
            TextColorRange {
                start: 2,
                end: 5,
                color: "#00ff00".to_string(),
            },
        ];

        let path = std::env::temp_dir().join(format!("lg_tc_canon_{}.gbk", std::process::id()));
        write_gbk(&project, &path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert!(text.contains("/libregene_textcolor_top="), "{}", text);
        assert_eq!(
            parsed.text_colors_top,
            vec![
                TextColorRange {
                    start: 0,
                    end: 1,
                    color: "#ff0000".to_string()
                },
                TextColorRange {
                    start: 2,
                    end: 5,
                    color: "#00ff00".to_string()
                },
                TextColorRange {
                    start: 6,
                    end: 11,
                    color: "#ff0000".to_string()
                },
            ]
        );
        // No bottom colors → no bottom qualifier.
        assert!(!text.contains("/libregene_textcolor_bottom"), "{}", text);
    }

    #[test]
    fn test_text_colors_omitted_when_empty() {
        let project = tiny_project("circular");
        let path = std::env::temp_dir().join(format!("lg_tc_empty_{}.gbk", std::process::id()));
        write_gbk(&project, &path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert!(!text.contains("/libregene_textcolor"), "{}", text);
    }

    #[test]
    fn test_text_colors_bottom_strand_is_dna_only() {
        let mut project = tiny_project("linear");
        project.molecule_type = "rna".to_string();
        project.text_colors_top = vec![TextColorRange {
            start: 0,
            end: 3,
            color: "#00b050".to_string(),
        }];
        project.text_colors_bottom = vec![TextColorRange {
            start: 0,
            end: 3,
            color: "#ffa500".to_string(),
        }];

        let path = std::env::temp_dir().join(format!("lg_tc_rna_{}.gbk", std::process::id()));
        write_gbk(&project, &path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert!(text.contains("/libregene_textcolor_top"), "{}", text);
        assert!(!text.contains("/libregene_textcolor_bottom"), "{}", text);
        assert_eq!(parsed.text_colors_top.len(), 1);
    }

    #[test]
    fn primer_bind_feature_stays_a_feature_on_roundtrip() {
        let mut project = tiny_project("linear");
        project.features = vec![Feature {
            id: "f_primer_bind".to_string(),
            name: "legacy_primer_bind".to_string(),
            start: 1,
            end: 6,
            color: "#60A5FA".to_string(),
            ftype: "primer_bind".to_string(),
            segments: Vec::new(),
            strand: "+".to_string(),
            notes: String::new(),
            translation: String::new(),
            qualifiers: Vec::new(),
        }];
        project.primers = vec![Primer {
            id: "real_primer".to_string(),
            name: "real_primer".to_string(),
            r#type: "rev".to_string(),
            primer_seq: "ACGTACGT".to_string(),
            hidden: false,
            binding_sites: Vec::new(),
        }];
        let path = std::env::temp_dir().join(format!(
            "libregene_primer_bind_feature_roundtrip_{}.gbk",
            std::process::id()
        ));
        write_gbk(&project, &path).unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert_eq!(parsed.features.len(), 1, "primer_bind feature must survive");
        assert_eq!(parsed.features[0].ftype, "primer_bind");
        assert_eq!(parsed.features[0].id, "f_primer_bind");
        assert_eq!(parsed.primers.len(), 1);
        assert_eq!(parsed.primers[0].id, "real_primer");
        assert_eq!(parsed.primers[0].r#type, "rev");
        assert_eq!(parsed.primers[0].primer_seq, "ACGTACGT");
    }

    #[test]
    fn snapgene_primer_roundtrip_preserves_case_and_identity() {
        let seq = "TTTTACGTACGTACGTACGTACGT".to_string();
        let mut project = ProjectData {
            sequence: seq.clone(),
            length: seq.len() as i64,
            topology: "linear".to_string(),
            molecule_type: "dna".to_string(),
            primers: vec![Primer {
                id: "p_keep_id".to_string(),
                name: "tail_primer".to_string(),
                r#type: "fwd".to_string(),
                primer_seq: "AAAAACGTACGTACGTACGTACGT".to_string(),
                hidden: false,
                binding_sites: Vec::new(),
            }],
            ..Default::default()
        };
        crate::primer::recompute(&mut project);
        assert!(!project.primers[0].binding_sites.is_empty());

        let path = std::env::temp_dir().join(format!(
            "libregene_primer_case_roundtrip_{}.gbk",
            std::process::id()
        ));
        write_gbk(&project, &path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let parsed = parse_gbk(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert!(
            text.contains("sequence:") && text.contains("aaaaACGTACGTACGTACGTACGT"),
            "SnapGene note keeps the case-normalized form: {text}"
        );
        assert_eq!(parsed.primers.len(), 1);
        assert_eq!(parsed.primers[0].id, "p_keep_id");
        assert_eq!(parsed.primers[0].r#type, "fwd");
        assert_eq!(
            parsed.primers[0].primer_seq, "AAAAACGTACGTACGTACGTACGT",
            "libregene qualifier must preserve the exact primer sequence"
        );
    }
}
