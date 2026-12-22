use libregene_core::align::{
    align_queries_with_quality, align_query_checked_with, align_query_checked_with_quality,
    alignment_diff, AlignAlgorithm,
};
use libregene_core::models::{Alignment, ProjectData};

fn make_template(len: usize, seed: u64) -> String {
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

fn rebuild_read(aln: &Alignment) -> String {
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
    for (i, ins) in aln.insertions.iter().enumerate() {
        if !used[i] {
            out.push_str(&ins.bases);
        }
    }
    out
}

fn hybrid(template: &str, read: &str, circular: bool) -> Alignment {
    let aln = align_query_checked_with(template, read, circular, AlignAlgorithm::SnapGene)
        .expect("hybrid alignment");
    assert_eq!(aln.algorithm, "snapgene");
    assert_eq!(rebuild_read(&aln), aln.seq);
    aln
}

#[test]
fn circular_full_length_read_preserves_unaligned_tail() {
    let template = make_template(100, 5);
    let tail = "N".repeat(5);
    let read = format!("{template}{tail}");
    let aln = hybrid(&template, &read, true);
    let terminal = aln
        .insertions
        .iter()
        .find(|insertion| insertion.pos == template.len());
    assert_eq!(
        terminal.map(|insertion| insertion.bases.as_str()),
        Some(tail.as_str())
    );
}

#[test]
fn exact_and_reverse_complement_reads() {
    let t = make_template(20_000, 7);
    let aln = hybrid(&t, &t[12_345..17_891], false);
    assert_eq!(aln.strand, "+");
    assert_eq!(aln.identity, 1.0);
    assert_eq!(aln.segments.len(), 1);
    assert_eq!(
        (aln.segments[0].start, aln.segments[0].end),
        (12_345, 17_890)
    );

    let raw = libregene_core::utils::reverse_complement(&t[12_345..17_891]);
    let aln = hybrid(&t, &raw, false);
    assert_eq!(aln.strand, "-");
    assert_eq!(aln.seq, t[12_345..17_891]);
    assert_eq!(aln.identity, 1.0);
}

#[test]
fn chains_across_multiple_large_indels() {
    let t = make_template(12_000, 11);
    let insert_a = make_template(160, 101);
    let insert_b = make_template(90, 103);
    let read = format!(
        "{}{}{}{}{}{}{}",
        &t[1000..1800],
        insert_a,
        &t[1800..3000],
        &t[3800..4700],
        insert_b,
        &t[4700..5500],
        &t[5600..6500]
    );
    let aln = hybrid(&t, &read, false);
    assert_eq!(aln.segments.len(), 1, "{:?}", aln.segments);
    assert_eq!((aln.segments[0].start, aln.segments[0].end), (1000, 6499));
    let diff = alignment_diff(&aln, &t);
    assert!(diff.mismatches.is_empty(), "{:?}", diff.mismatches);
    assert_eq!(diff.insertions.iter().map(|i| i.length).sum::<usize>(), 250);
    assert_eq!(diff.deletions.iter().map(|d| d.length).sum::<usize>(), 900);
    assert!(diff
        .deletions
        .iter()
        .any(|d| d.pos.abs_diff(3000) <= 1 && d.length == 800));
    assert!(diff
        .deletions
        .iter()
        .any(|d| d.pos.abs_diff(5500) <= 1 && d.length == 100));
}

#[test]
fn circular_origin_and_indels_share_one_colinear_chain() {
    let t = make_template(10_000, 13);
    let insert = make_template(120, 107);
    let read = format!(
        "{}{}{}{}{}",
        &t[8500..9500],
        insert,
        &t[9500..],
        &t[..700],
        &t[1000..1500]
    );
    let aln = hybrid(&t, &read, true);
    assert_eq!(aln.segments.len(), 2, "{:?}", aln.segments);
    assert_eq!((aln.segments[0].start, aln.segments[0].end), (8500, 9999));
    assert_eq!((aln.segments[1].start, aln.segments[1].end), (0, 1499));
    let diff = alignment_diff(&aln, &t);
    assert!(diff.mismatches.is_empty(), "{:?}", diff.mismatches);
    assert_eq!(diff.insertions.iter().map(|i| i.length).sum::<usize>(), 120);
    assert_eq!(diff.deletions.iter().map(|d| d.length).sum::<usize>(), 300);
    assert_eq!(diff.deletions[0].pos, 700);
}

#[test]
fn mismatches_ambiguous_bases_and_junk_ends_are_preserved() {
    let t = make_template(30_000, 17);
    let mut read = t.as_bytes()[10_000..15_000].to_vec();
    for (i, b) in [(50, b'A'), (500, b'C'), (2500, b'G'), (4000, b'N')] {
        read[i] = if read[i] == b { b'T' } else { b };
    }
    let read = format!(
        "{}{}{}",
        "NNNNN",
        String::from_utf8(read).unwrap(),
        "A".repeat(120)
    );
    let aln = hybrid(&t, &read, false);
    assert!(aln.segments[0].start >= 9_990 && aln.segments[0].start <= 10_000);
    assert!(aln.segments.last().unwrap().end <= 15_010);
    assert!(aln.insertions.iter().any(|i| i.bases.contains("NNNNN")));
    assert!(aln.insertions.iter().map(|i| i.bases.len()).sum::<usize>() >= 120);
    assert!(aln.identity > 0.95, "identity {}", aln.identity);
}

#[test]
fn insertion_and_deletion_can_straddle_the_origin() {
    let t = make_template(8_000, 29);
    let inserted = make_template(140, 31);
    let read = format!("{}{}{}", &t[7500..], inserted, &t[..1200]);
    let aln = hybrid(&t, &read, true);
    let diff = alignment_diff(&aln, &t);
    assert_eq!(diff.insertions.iter().map(|i| i.length).sum::<usize>(), 140);
    assert!(diff.mismatches.is_empty());

    let read = format!("{}{}", &t[7500..7800], &t[200..1200]);
    let aln = hybrid(&t, &read, true);
    let diff = alignment_diff(&aln, &t);
    assert_eq!(diff.deletions.iter().map(|d| d.length).sum::<usize>(), 400);
    assert!(diff.mismatches.is_empty(), "{:?}", diff.mismatches);
}

#[test]
fn divergent_read_with_about_seventy_percent_identity() {
    let t = make_template(30_000, 37);
    let mut read = t.as_bytes()[10_000..15_000].to_vec();
    let mut x = 41u64;
    for base in &mut read {
        x = x.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = x;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^= z >> 31;
        if z % 10 < 3 {
            *base = b"ACGT"[(z >> 8) as usize & 3];
        }
    }
    let read = String::from_utf8(read).unwrap();
    let aln = hybrid(&t, &read, false);
    assert!(aln.identity > 0.65, "identity {}", aln.identity);
    assert!(
        aln.segments[0].start.abs_diff(10_000) <= 100,
        "start {}",
        aln.segments[0].start
    );
    assert!(
        aln.segments.last().unwrap().end.abs_diff(14_999) <= 40,
        "end {}",
        aln.segments.last().unwrap().end
    );
}

#[test]
fn real_sanger_read_aligns_with_the_hybrid_engine() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("test_data");
    let template = libregene_core::file_io::dna::parse_dna(&root.join("pVA-MCS.dna")).unwrap();
    let read = libregene_core::file_io::ab1::parse_ab1(&root.join("pVA-read-1.ab1")).unwrap();
    assert!(
        read.read_quality.is_some(),
        "the Sanger fixture must carry PCON scores"
    );
    let aln = align_query_checked_with_quality(
        &template.sequence,
        &read.sequence,
        read.read_quality.as_deref(),
        template.topology == "circular",
        AlignAlgorithm::SnapGene,
    )
    .expect("quality-aware Sanger alignment");
    assert_eq!(rebuild_read(&aln), aln.seq);
    assert_eq!(aln.quality, read.read_quality);
    assert!(aln.identity > 0.85, "identity {}", aln.identity);
    assert!(aln.segments[0].chars.len() >= 500);
}

#[test]
fn low_quality_chimeric_ends_cannot_drive_the_seed_chain() {
    let t = make_template(20_000, 43);
    let read = format!("{}{}{}", &t[1000..1500], &t[5000..5800], &t[7000..7400]);
    let quality = [vec![5; 500], vec![40; 800], vec![5; 400]].concat();
    let aln = align_query_checked_with_quality(
        &t,
        &read,
        Some(&quality),
        false,
        AlignAlgorithm::SnapGene,
    )
    .expect("quality-aware alignment");
    assert_eq!(rebuild_read(&aln), aln.seq);
    assert_eq!(aln.segments.len(), 1, "{:?}", aln.segments);
    assert!(aln.segments[0].start.abs_diff(5000) <= 2);
    assert!(aln.segments[0].end.abs_diff(5799) <= 2);
    assert_eq!(aln.quality.as_deref(), Some(quality.as_slice()));

    let mut edited = t.clone();
    edited.replace_range(4000..4100, "");
    let mut project = ProjectData {
        sequence: edited.clone(),
        length: edited.len() as i64,
        alignments: vec![aln.clone()],
        ..Default::default()
    };
    libregene_core::align::realign_project_with(&mut project, AlignAlgorithm::SnapGene);
    let realigned = &project.alignments[0];
    assert!(realigned.segments[0].start.abs_diff(4900) <= 2);
    assert_eq!(realigned.quality.as_deref(), Some(quality.as_slice()));

    let raw = libregene_core::utils::reverse_complement(&read);
    let mut raw_quality = quality.clone();
    raw_quality.reverse();
    let reverse = align_query_checked_with_quality(
        &t,
        &raw,
        Some(&raw_quality),
        false,
        AlignAlgorithm::SnapGene,
    )
    .expect("reverse quality-aware alignment");
    assert_eq!(reverse.strand, "-");
    assert_eq!(reverse.seq, read);
    assert_eq!(reverse.quality.as_deref(), Some(quality.as_slice()));
    assert!(reverse.segments[0].start.abs_diff(5000) <= 2);
}

#[test]
fn uniform_quality_profiles_do_not_trim_non_sanger_reads() {
    let t = make_template(20_000, 47);
    let read = &t[2000..5000];
    for phred in [40, 10] {
        let quality = vec![phred; read.len()];
        let aln = align_query_checked_with_quality(
            &t,
            read,
            Some(&quality),
            false,
            AlignAlgorithm::SnapGene,
        )
        .expect("uniform-quality alignment");
        assert_eq!(rebuild_read(&aln), aln.seq);
        assert_eq!((aln.segments[0].start, aln.segments[0].end), (2000, 4999));
        assert_eq!(aln.identity, 1.0);
    }
}

#[test]
fn unrelated_read_is_rejected() {
    let t = make_template(100_000, 19);
    let read = make_template(2_000, 23);
    assert!(align_query_checked_with(&t, &read, false, AlignAlgorithm::SnapGene).is_err());
}

#[test]
fn batch_alignment_matches_single_alignment_and_preserves_order() {
    let t = make_template(20_000, 53);
    let forward = t[1000..2400].to_string();
    let reverse = libregene_core::utils::reverse_complement(&t[5000..6400]);
    let unrelated = make_template(1400, 59);
    let reads = vec![
        (forward, Some(vec![40; 1400])),
        (reverse, Some(vec![35; 1400])),
        (unrelated, None),
    ];
    let batch = align_queries_with_quality(&t, &reads, false, AlignAlgorithm::SnapGene);
    assert_eq!(batch.len(), reads.len());
    for (result, (read, quality)) in batch.into_iter().zip(&reads) {
        let single = align_query_checked_with_quality(
            &t,
            read,
            quality.as_deref(),
            false,
            AlignAlgorithm::SnapGene,
        );
        match (result, single) {
            (Ok(batch), Ok(single)) => assert_eq!(
                serde_json::to_value(batch).unwrap(),
                serde_json::to_value(single).unwrap()
            ),
            (Err(batch), Err(single)) => assert_eq!(batch, single),
            (batch, single) => panic!("batch and single alignment disagree: {batch:?} {single:?}"),
        }
    }
}
