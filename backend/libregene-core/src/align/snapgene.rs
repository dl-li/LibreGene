use super::{build_alignment, AlignReject, BuiltAln, SwResult, MIN_ALIGNED_LEN, MIN_IDENTITY};
use crate::models::Alignment;
use std::cell::RefCell;
use std::collections::HashMap;

const MATCH_SCORE: i32 = 1;
const AMBIGUOUS_SCORE: i32 = -1;
const MISMATCH_SCORE: i32 = -2;
const OPEN_GAP_SCORE: i32 = -3;
const EXTEND_GAP_SCORE: i32 = -1;
const MAX_DROP: i32 = 40;
const SEED_SIZES: [usize; 3] = [15, 11, 9];
const MAX_SEED_HITS: usize = 64;
const MAX_SEEDS: usize = 50_000;
const CHAIN_BREAK_COST: i32 = 4;
const END_BAND: usize = 64;
const MAX_GAP_CELLS: usize = 16_000_000;
const NEG_INF: i32 = -1_000_000_000;
const QUALITY_WINDOW: usize = 20;
const MIN_CORE_QUALITY: u32 = 20;
const CONFIDENT_QUERY_COVERAGE: f64 = 0.8;

fn compared_columns(alignment: &Alignment) -> usize {
    alignment
        .segments
        .iter()
        .map(|segment| segment.chars.bytes().filter(|&base| base != b'-').count())
        .sum()
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Seed {
    t_start: usize,
    t_end: usize,
    r_start: usize,
    r_end: usize,
}

impl Seed {
    fn len(&self) -> usize {
        self.r_end - self.r_start + 1
    }
}

struct KmerIndex {
    positions: HashMap<u64, Vec<u32>>,
}

pub struct SnapGeneAligner {
    template: Vec<u8>,
    subject: Vec<u8>,
    circular: bool,
    indices: RefCell<HashMap<usize, KmerIndex>>,
}

impl SnapGeneAligner {
    pub fn new(template: &str, circular: bool) -> Self {
        let template = template.as_bytes().to_ascii_uppercase();
        let mut subject = Vec::with_capacity(template.len() * if circular { 3 } else { 1 });
        subject.extend_from_slice(&template);
        if circular {
            subject.extend_from_slice(&template);
            subject.extend_from_slice(&template);
        }
        Self {
            template,
            subject,
            circular,
            indices: RefCell::new(HashMap::new()),
        }
    }

    pub fn align_with_quality(
        &self,
        query: &str,
        quality: Option<&[u8]>,
    ) -> Result<Alignment, AlignReject> {
        let query = query.as_bytes().to_ascii_uppercase();
        if self.template.is_empty() || query.is_empty() {
            return Err(AlignReject::NoSignificantAlignment);
        }
        let quality = quality.filter(|q| q.len() == query.len());
        let forward = self.align_oriented(&query, "+", quality);
        let confident = forward.as_ref().is_ok_and(|aln| {
            aln.identity >= 0.9
                && compared_columns(aln) as f64 / query.len() as f64 >= CONFIDENT_QUERY_COVERAGE
        });
        let reverse = if confident {
            None
        } else {
            let reverse = crate::utils::reverse_complement(
                std::str::from_utf8(&query).expect("ASCII sequence"),
            );
            let reverse_quality = quality.map(|q| q.iter().rev().copied().collect::<Vec<_>>());
            Some(self.align_oriented(reverse.as_bytes(), "-", reverse_quality.as_deref()))
        };
        let mut alignment = match (forward, reverse) {
            (Ok(f), Some(Ok(r))) => {
                let quality = |a: &Alignment| a.identity * compared_columns(a) as f64;
                if quality(&r) > quality(&f) {
                    r
                } else {
                    f
                }
            }
            (Ok(f), _) => f,
            (Err(_), Some(Ok(r))) => r,
            (Err(f), Some(Err(r))) => return Err(super::better_reject(f, r)),
            (Err(f), None) => return Err(f),
        };
        super::left_align_indels(
            &mut alignment,
            std::str::from_utf8(&self.template).expect("ASCII template"),
            self.template.len(),
            self.circular,
        );
        super::anchor_loose_ends(&mut alignment, self.template.len(), self.circular);
        alignment.algorithm = super::AlignAlgorithm::SnapGene.as_str().to_string();
        Ok(alignment)
    }

    fn align_oriented(
        &self,
        query: &[u8],
        strand: &str,
        quality: Option<&[u8]>,
    ) -> Result<Alignment, AlignReject> {
        let chain = self
            .best_chain(query, quality)
            .ok_or(AlignReject::NoSignificantAlignment)?;
        let sw = refine_chain(&self.subject, query, &chain);
        let sw = trim_query_overhang(sw);
        let BuiltAln { mut aln, .. } = build_alignment(
            &sw,
            std::str::from_utf8(query)
                .expect("ASCII sequence")
                .to_string(),
            strand,
            query.len(),
            self.template.len(),
            MIN_IDENTITY,
            MIN_ALIGNED_LEN,
        )?;
        aln.quality = quality.map(|q| q.to_vec());
        Ok(aln)
    }

    fn best_chain(&self, query: &[u8], quality: Option<&[u8]>) -> Option<Vec<Seed>> {
        let target = (query.len() / 2).clamp(20, 100);
        let trusted = quality.map_or((0, query.len()), trusted_query_range);
        let mut best: Option<(i32, Vec<Seed>)> = None;
        for &k in &SEED_SIZES {
            if query.len() < k || self.template.len() < k {
                continue;
            }
            self.ensure_index(k);
            let indices = self.indices.borrow();
            let index = indices.get(&k).expect("index inserted");
            let seeds = find_seeds(query, index, self.template.len(), self.circular, k, trusted);
            drop(indices);
            if let Some((score, chain)) = chain_seeds(seeds) {
                let matched = chain.iter().map(Seed::len).sum::<usize>();
                if best.as_ref().is_none_or(|(s, _)| score > *s) {
                    best = Some((score, chain));
                }
                if matched >= target {
                    break;
                }
            }
        }
        let (_, chain) = best?;
        normalize_chain(
            chain,
            self.template.len(),
            self.subject.len(),
            self.circular,
        )
    }

    fn ensure_index(&self, k: usize) {
        if self.indices.borrow().contains_key(&k) {
            return;
        }
        let n = self.template.len();
        let count = if self.circular { n } else { n - k + 1 };
        let codes = kmer_codes(&self.subject[..count + k - 1], k);
        let mut positions: HashMap<u64, Vec<u32>> = HashMap::with_capacity(count / 2);
        for (pos, code) in codes.into_iter().enumerate().take(count) {
            if let Some(code) = code {
                positions.entry(code).or_default().push(pos as u32);
            }
        }
        self.indices.borrow_mut().insert(k, KmerIndex { positions });
    }
}

fn base_bits(base: u8) -> Option<u64> {
    match base {
        b'A' => Some(0),
        b'C' => Some(1),
        b'G' => Some(2),
        b'T' => Some(3),
        _ => None,
    }
}

fn kmer_codes(sequence: &[u8], k: usize) -> Vec<Option<u64>> {
    if sequence.len() < k {
        return Vec::new();
    }
    let mask = (1u64 << (2 * k)) - 1;
    let mut codes = vec![None; sequence.len() - k + 1];
    let mut code = 0u64;
    let mut valid = 0usize;
    for (i, &base) in sequence.iter().enumerate() {
        if let Some(bits) = base_bits(base) {
            code = ((code << 2) | bits) & mask;
            valid += 1;
        } else {
            code = 0;
            valid = 0;
        }
        if i + 1 >= k && valid >= k {
            codes[i + 1 - k] = Some(code);
        }
    }
    codes
}

fn exact_base(a: u8, b: u8) -> bool {
    a == b && matches!(a, b'A' | b'C' | b'G' | b'T')
}

fn trusted_query_range(quality: &[u8]) -> (usize, usize) {
    if quality.len() < QUALITY_WINDOW {
        return (0, quality.len());
    }
    let mut sum = quality[..QUALITY_WINDOW]
        .iter()
        .map(|&q| q as u32)
        .sum::<u32>();
    let mut first = (sum / QUALITY_WINDOW as u32 >= MIN_CORE_QUALITY).then_some(0);
    let mut last = first;
    for start in 1..=quality.len() - QUALITY_WINDOW {
        sum = sum + quality[start + QUALITY_WINDOW - 1] as u32 - quality[start - 1] as u32;
        if sum / QUALITY_WINDOW as u32 >= MIN_CORE_QUALITY {
            first.get_or_insert(start);
            last = Some(start);
        }
    }
    match (first, last) {
        (Some(start), Some(end)) => {
            let mut start = start;
            let mut end = end + QUALITY_WINDOW;
            while start < end && (quality[start] as u32) < MIN_CORE_QUALITY {
                start += 1;
            }
            while end > start && (quality[end - 1] as u32) < MIN_CORE_QUALITY {
                end -= 1;
            }
            (start, end)
        }
        _ => (0, quality.len()),
    }
}

fn find_seeds(
    query: &[u8],
    index: &KmerIndex,
    template_len: usize,
    circular: bool,
    k: usize,
    trusted: (usize, usize),
) -> Vec<Seed> {
    let codes = kmer_codes(query, k);
    let mut seeds = Vec::new();
    let copies = if circular { 2 } else { 1 };
    let step = (k / 2).max(1);
    'query: for (r_pos, code) in codes.into_iter().enumerate().step_by(step) {
        if r_pos < trusted.0 || r_pos + k > trusted.1 {
            continue;
        }
        let Some(code) = code else { continue };
        let Some(positions) = index.positions.get(&code) else {
            continue;
        };
        if positions.len() > MAX_SEED_HITS {
            continue;
        }
        for &pos in positions {
            for copy in 0..copies {
                let t_start = pos as usize
                    + if circular {
                        (copy + 1) * template_len
                    } else {
                        0
                    };
                seeds.push(Seed {
                    t_start,
                    t_end: t_start + k - 1,
                    r_start: r_pos,
                    r_end: r_pos + k - 1,
                });
                if seeds.len() >= MAX_SEEDS {
                    break 'query;
                }
            }
        }
    }
    seeds.sort_unstable_by_key(|s| (s.r_start, s.t_start, s.r_end, s.t_end));
    seeds.dedup();
    seeds
}

fn normalize_chain(
    mut chain: Vec<Seed>,
    template_len: usize,
    subject_len: usize,
    circular: bool,
) -> Option<Vec<Seed>> {
    if circular {
        let n = template_len as i64;
        let mut normalized = Vec::with_capacity(chain.len());
        normalized.push(chain[0].clone());
        for mut seed in chain.into_iter().skip(1) {
            let previous = normalized.last().expect("first seed");
            let previous_end = previous.t_end as i64;
            let target = previous.t_start as i64 + (seed.r_start - previous.r_start) as i64;
            let start = seed.t_start as i64;
            let end = seed.t_end as i64;
            let center = (target - start).div_euclid(n);
            let mut best = None;
            for copy in center - 1..=center + 1 {
                let shifted = (start + copy * n, end + copy * n);
                if shifted.0 >= 0
                    && shifted.1 < subject_len as i64
                    && best.is_none_or(|(old_start, _, old_distance)| {
                        let distance = shifted.0.abs_diff(target);
                        distance < old_distance
                            || (distance == old_distance && shifted.0 < old_start)
                    })
                {
                    best = Some((shifted.0, shifted.1, shifted.0.abs_diff(target)));
                }
            }
            let (start, end, _) = best?;
            if start > previous_end {
                seed.t_start = start as usize;
                seed.t_end = end as usize;
                normalized.push(seed);
            }
        }
        chain = normalized;
        let shift = -((chain[0].t_start as i64 - n).div_euclid(n));
        for seed in &mut chain {
            seed.t_start = (seed.t_start as i64 + shift * n) as usize;
            seed.t_end = (seed.t_end as i64 + shift * n) as usize;
        }
    }
    if chain.iter().any(|s| s.t_end >= subject_len) {
        return None;
    }
    let mut merged: Vec<Seed> = Vec::with_capacity(chain.len());
    for seed in chain {
        if let Some(last) = merged.last_mut() {
            if last.t_end + 1 == seed.t_start && last.r_end + 1 == seed.r_start {
                last.t_end = seed.t_end;
                last.r_end = seed.r_end;
                continue;
            }
        }
        merged.push(seed);
    }
    Some(merged)
}

#[derive(Clone, Copy)]
struct ChainNode {
    score: i32,
    index: usize,
}

struct MaxTree {
    values: Vec<Option<ChainNode>>,
}

impl MaxTree {
    fn new(len: usize) -> Self {
        Self {
            values: vec![None; len + 1],
        }
    }

    fn update(&mut self, index: usize, node: ChainNode) {
        let mut i = index + 1;
        while i < self.values.len() {
            if self.values[i].is_none_or(|old| node.score > old.score) {
                self.values[i] = Some(node);
            }
            i += i & (!i + 1);
        }
    }

    fn query(&self, count: usize) -> Option<ChainNode> {
        let mut best = None;
        let mut i = count;
        while i > 0 {
            let value = self.values[i];
            if value.is_some_and(|node| best.is_none_or(|old: ChainNode| node.score > old.score)) {
                best = value;
            }
            i &= i - 1;
        }
        best
    }
}

fn chain_seeds(mut seeds: Vec<Seed>) -> Option<(i32, Vec<Seed>)> {
    if seeds.is_empty() {
        return None;
    }
    seeds.sort_unstable_by_key(|s| (s.r_start, s.t_start, s.r_end, s.t_end));
    let mut coordinates: Vec<usize> = seeds.iter().map(|s| s.t_end).collect();
    coordinates.sort_unstable();
    coordinates.dedup();
    let mut end_order: Vec<usize> = (0..seeds.len()).collect();
    end_order.sort_unstable_by_key(|&i| (seeds[i].r_end, seeds[i].t_end));

    let mut dp = vec![0i32; seeds.len()];
    let mut previous = vec![None; seeds.len()];
    let mut tree = MaxTree::new(coordinates.len());
    let mut end_pos = 0usize;
    let mut start = 0usize;
    while start < seeds.len() {
        let r_start = seeds[start].r_start;
        let mut end = start + 1;
        while end < seeds.len() && seeds[end].r_start == r_start {
            end += 1;
        }
        while end_pos < end_order.len() && seeds[end_order[end_pos]].r_end < r_start {
            let i = end_order[end_pos];
            let coordinate = coordinates.partition_point(|&p| p < seeds[i].t_end);
            tree.update(
                coordinate,
                ChainNode {
                    score: dp[i],
                    index: i,
                },
            );
            end_pos += 1;
        }
        for i in start..end {
            let allowed = coordinates.partition_point(|&p| p < seeds[i].t_start);
            let predecessor = tree.query(allowed);
            dp[i] =
                seeds[i].len() as i32 + predecessor.map_or(0, |node| node.score - CHAIN_BREAK_COST);
            previous[i] = predecessor.map(|node| node.index);
        }
        start = end;
    }
    let best = (0..seeds.len()).max_by_key(|&i| dp[i])?;
    let score = dp[best];
    let mut chain = Vec::new();
    let mut current = Some(best);
    while let Some(i) = current {
        chain.push(seeds[i].clone());
        current = previous[i];
    }
    chain.reverse();
    Some((score, chain))
}

fn substitution_score(a: u8, b: u8) -> i32 {
    if exact_base(a, b) {
        MATCH_SCORE
    } else if !matches!(a, b'A' | b'C' | b'G' | b'T') || !matches!(b, b'A' | b'C' | b'G' | b'T') {
        AMBIGUOUS_SCORE
    } else {
        MISMATCH_SCORE
    }
}

fn gap_score(len: usize) -> i32 {
    if len == 0 {
        0
    } else {
        OPEN_GAP_SCORE + len as i32 * EXTEND_GAP_SCORE
    }
}

fn refine_chain(subject: &[u8], query: &[u8], chain: &[Seed]) -> SwResult {
    let first = &chain[0];
    let last = &chain[chain.len() - 1];
    let left_t_start = first
        .t_start
        .saturating_sub(first.r_start + 2 * END_BAND + 1);
    let left_t: Vec<u8> = subject[left_t_start..first.t_start]
        .iter()
        .rev()
        .copied()
        .collect();
    let left_r: Vec<u8> = query[..first.r_start].iter().rev().copied().collect();
    let left = extend_end(&left_t, &left_r, true);
    let right = extend_end(&subject[last.t_end + 1..], &query[last.r_end + 1..], false);

    let mut t_aln = Vec::new();
    let mut r_aln = Vec::new();
    let mut score = 0;
    if let Some(ext) = &left {
        t_aln.extend_from_slice(&ext.t_aln);
        r_aln.extend_from_slice(&ext.r_aln);
        score += ext.score;
    }
    for (i, seed) in chain.iter().enumerate() {
        if i > 0 {
            let prev = &chain[i - 1];
            let (t_gap, r_gap, gap_score) = refine_gap(
                &subject[prev.t_end + 1..seed.t_start],
                &query[prev.r_end + 1..seed.r_start],
            );
            t_aln.extend_from_slice(&t_gap);
            r_aln.extend_from_slice(&r_gap);
            score += gap_score;
        }
        t_aln.extend_from_slice(&subject[seed.t_start..=seed.t_end]);
        r_aln.extend_from_slice(&query[seed.r_start..=seed.r_end]);
        score += seed.len() as i32 * MATCH_SCORE;
    }
    if let Some(ext) = &right {
        t_aln.extend_from_slice(&ext.t_aln);
        r_aln.extend_from_slice(&ext.r_aln);
        score += ext.score;
    }
    let left_t = left.as_ref().map_or(0, |e| e.t_consumed);
    let left_r = left.as_ref().map_or(0, |e| e.r_consumed);
    let right_t = right.as_ref().map_or(0, |e| e.t_consumed);
    let right_r = right.as_ref().map_or(0, |e| e.r_consumed);
    SwResult {
        score,
        t_aln,
        r_aln,
        t_start: first.t_start - left_t,
        t_end: last.t_end + right_t,
        r_start: first.r_start - left_r,
        r_end: last.r_end + right_r,
    }
}

struct EndExtension {
    t_aln: Vec<u8>,
    r_aln: Vec<u8>,
    t_consumed: usize,
    r_consumed: usize,
    score: i32,
}

fn extend_end(template: &[u8], query: &[u8], left: bool) -> Option<EndExtension> {
    if template.is_empty() || query.is_empty() {
        return None;
    }
    let m = query.len();
    let n = template.len().min(m + 2 * END_BAND + 1);
    let width = 2 * END_BAND + 1;
    let bounds = |i: usize| (i.saturating_sub(END_BAND), (i + END_BAND).min(n));
    let trace_index = |i: usize, j: usize, lower: usize| i * width + j - lower;
    let mut trace = Vec::with_capacity(width * (m.min(4096) + 1));
    trace.resize(width, 0);
    let mut prev_m = vec![NEG_INF; n + 1];
    let mut cur_m = vec![NEG_INF; n + 1];
    let mut prev_ix = vec![NEG_INF; n + 1];
    let mut cur_ix = vec![NEG_INF; n + 1];
    let mut prev_iy = vec![NEG_INF; n + 1];
    let mut cur_iy = vec![NEG_INF; n + 1];
    prev_m[0] = 0;
    let (_, upper) = bounds(0);
    for j in 1..=upper {
        prev_iy[j] = gap_score(j);
        trace[trace_index(0, j, 0)] = if j == 1 { 4 } else { 5 };
    }

    let mut best = 0i32;
    let (mut best_i, mut best_j) = (0usize, 0usize);
    for i in 1..=m {
        trace.resize((i + 1) * width, 0);
        let (lower, upper) = bounds(i);
        if lower > upper {
            break;
        }
        if lower > 0 {
            cur_m[lower - 1] = NEG_INF;
            cur_ix[lower - 1] = NEG_INF;
            cur_iy[lower - 1] = NEG_INF;
        }
        if upper < n {
            cur_m[upper + 1] = NEG_INF;
            cur_ix[upper + 1] = NEG_INF;
            cur_iy[upper + 1] = NEG_INF;
        }
        if lower == 0 {
            cur_ix[0] = gap_score(i);
            trace[trace_index(i, 0, 0)] = if i == 1 { 2 } else { 3 };
        }
        let mut row_best = NEG_INF;
        for j in lower.max(1)..=upper {
            let score = substitution_score(query[i - 1], template[j - 1]);
            cur_m[j] = prev_m[j - 1].max(prev_ix[j - 1]).max(prev_iy[j - 1]) + score;
            let ix_open = prev_m[j] + OPEN_GAP_SCORE + EXTEND_GAP_SCORE;
            let ix_ext = prev_ix[j] + EXTEND_GAP_SCORE;
            cur_ix[j] = ix_open.max(ix_ext);
            let iy_open = cur_m[j - 1] + OPEN_GAP_SCORE + EXTEND_GAP_SCORE;
            let iy_ext = cur_iy[j - 1] + EXTEND_GAP_SCORE;
            cur_iy[j] = iy_open.max(iy_ext);
            let mut code = if cur_ix[j] > cur_m[j] && cur_ix[j] >= cur_iy[j] {
                2
            } else if cur_iy[j] > cur_m[j] && cur_iy[j] > cur_ix[j] {
                3
            } else {
                1
            };
            if ix_ext >= ix_open {
                code |= 0b100;
            }
            if iy_ext >= iy_open {
                code |= 0b1000;
            }
            trace[trace_index(i, j, lower)] = code;
            let cell_best = cur_m[j].max(cur_ix[j]).max(cur_iy[j]);
            row_best = row_best.max(cell_best);
            if cell_best > best || (cell_best == best && i + j > best_i + best_j) {
                best = cell_best;
                best_i = i;
                best_j = j;
            }
        }
        std::mem::swap(&mut prev_m, &mut cur_m);
        std::mem::swap(&mut prev_ix, &mut cur_ix);
        std::mem::swap(&mut prev_iy, &mut cur_iy);
        if best > 0 && row_best < best - MAX_DROP {
            break;
        }
    }
    if best <= 0 {
        return None;
    }

    let code_at = |i: usize, j: usize| -> u8 {
        let (lower, upper) = bounds(i);
        if j < lower || j > upper {
            0
        } else {
            trace[trace_index(i, j, lower)]
        }
    };
    let (mut i, mut j) = (best_i, best_j);
    let mut state = code_at(i, j) & 0b11;
    let mut t_aln = Vec::with_capacity(i + j);
    let mut r_aln = Vec::with_capacity(i + j);
    while i > 0 || j > 0 {
        if i == 0 {
            t_aln.push(template[j - 1]);
            r_aln.push(b'-');
            j -= 1;
            state = 0;
            continue;
        }
        if j == 0 {
            t_aln.push(b'-');
            r_aln.push(query[i - 1]);
            i -= 1;
            state = 0;
            continue;
        }
        let code = code_at(i, j);
        match state {
            2 => {
                t_aln.push(b'-');
                r_aln.push(query[i - 1]);
                i -= 1;
                state = if code & 0b100 != 0 {
                    2
                } else {
                    code_at(i, j) & 0b11
                };
            }
            3 => {
                t_aln.push(template[j - 1]);
                r_aln.push(b'-');
                j -= 1;
                state = if code & 0b1000 != 0 {
                    3
                } else {
                    code_at(i, j) & 0b11
                };
            }
            _ => {
                t_aln.push(template[j - 1]);
                r_aln.push(query[i - 1]);
                i -= 1;
                j -= 1;
                state = code_at(i, j) & 0b11;
            }
        }
    }
    if !left {
        t_aln.reverse();
        r_aln.reverse();
    }
    Some(EndExtension {
        t_aln,
        r_aln,
        t_consumed: best_j,
        r_consumed: best_i,
        score: best,
    })
}

fn refine_gap(template: &[u8], query: &[u8]) -> (Vec<u8>, Vec<u8>, i32) {
    if template.len() == query.len() && template.iter().zip(query).all(|(&t, &r)| exact_base(t, r))
    {
        return (
            template.to_vec(),
            query.to_vec(),
            template.len() as i32 * MATCH_SCORE,
        );
    }
    if template.is_empty() || query.is_empty() {
        return (
            if template.is_empty() {
                vec![b'-'; query.len()]
            } else {
                template.to_vec()
            },
            if query.is_empty() {
                vec![b'-'; template.len()]
            } else {
                query.to_vec()
            },
            gap_score(template.len().max(query.len())),
        );
    }
    if (template.len() + 1).saturating_mul(query.len() + 1) > MAX_GAP_CELLS {
        let mut t = Vec::with_capacity(template.len() + query.len());
        let mut r = Vec::with_capacity(template.len() + query.len());
        t.extend_from_slice(template);
        r.extend(std::iter::repeat_n(b'-', template.len()));
        t.extend(std::iter::repeat_n(b'-', query.len()));
        r.extend_from_slice(query);
        return (t, r, gap_score(template.len()) + gap_score(query.len()));
    }
    global_gap(template, query)
}

fn global_gap(template: &[u8], query: &[u8]) -> (Vec<u8>, Vec<u8>, i32) {
    let n = template.len();
    let m = query.len();
    let width = n + 1;
    let index = |i: usize, j: usize| i * width + j;
    let mut trace = vec![0u8; width * (m + 1)];
    let mut prev_m = vec![NEG_INF; width];
    let mut cur_m = vec![NEG_INF; width];
    let mut prev_ix = vec![NEG_INF; width];
    let mut cur_ix = vec![NEG_INF; width];
    let mut prev_iy = vec![NEG_INF; width];
    let mut cur_iy = vec![NEG_INF; width];
    prev_m[0] = 0;
    for j in 1..=n {
        prev_iy[j] = gap_score(j);
        trace[index(0, j)] = if j == 1 { 4 } else { 5 };
    }
    for i in 1..=m {
        cur_m.fill(NEG_INF);
        cur_ix.fill(NEG_INF);
        cur_iy.fill(NEG_INF);
        cur_ix[0] = gap_score(i);
        trace[index(i, 0)] = if i == 1 { 2 } else { 3 };
        for j in 1..=n {
            cur_m[j] = prev_m[j - 1].max(prev_ix[j - 1]).max(prev_iy[j - 1])
                + substitution_score(query[i - 1], template[j - 1]);
            let ix_open = prev_m[j] + OPEN_GAP_SCORE + EXTEND_GAP_SCORE;
            let ix_ext = prev_ix[j] + EXTEND_GAP_SCORE;
            cur_ix[j] = ix_open.max(ix_ext);
            let iy_open = cur_m[j - 1] + OPEN_GAP_SCORE + EXTEND_GAP_SCORE;
            let iy_ext = cur_iy[j - 1] + EXTEND_GAP_SCORE;
            cur_iy[j] = iy_open.max(iy_ext);
            let mut code = if cur_ix[j] > cur_m[j] && cur_ix[j] >= cur_iy[j] {
                2
            } else if cur_iy[j] > cur_m[j] && cur_iy[j] > cur_ix[j] {
                3
            } else {
                1
            };
            if ix_ext >= ix_open {
                code |= 0b100;
            }
            if iy_ext >= iy_open {
                code |= 0b1000;
            }
            trace[index(i, j)] = code;
        }
        std::mem::swap(&mut prev_m, &mut cur_m);
        std::mem::swap(&mut prev_ix, &mut cur_ix);
        std::mem::swap(&mut prev_iy, &mut cur_iy);
    }
    let score = prev_m[n].max(prev_ix[n]).max(prev_iy[n]);
    let (mut i, mut j) = (m, n);
    let mut state = if prev_ix[n] > prev_m[n] && prev_ix[n] >= prev_iy[n] {
        2
    } else if prev_iy[n] > prev_m[n] && prev_iy[n] > prev_ix[n] {
        3
    } else {
        1
    };
    let mut t = Vec::with_capacity(n + m);
    let mut r = Vec::with_capacity(n + m);
    while i > 0 || j > 0 {
        if i == 0 {
            t.push(template[j - 1]);
            r.push(b'-');
            j -= 1;
            continue;
        }
        if j == 0 {
            t.push(b'-');
            r.push(query[i - 1]);
            i -= 1;
            continue;
        }
        let code = trace[index(i, j)];
        match state {
            2 => {
                t.push(b'-');
                r.push(query[i - 1]);
                i -= 1;
                state = if code & 0b100 != 0 {
                    2
                } else {
                    trace[index(i, j)] & 0b11
                };
            }
            3 => {
                t.push(template[j - 1]);
                r.push(b'-');
                j -= 1;
                state = if code & 0b1000 != 0 {
                    3
                } else {
                    trace[index(i, j)] & 0b11
                };
            }
            _ => {
                t.push(template[j - 1]);
                r.push(query[i - 1]);
                i -= 1;
                j -= 1;
                state = trace[index(i, j)] & 0b11;
            }
        }
    }
    t.reverse();
    r.reverse();
    (t, r, score)
}

fn trim_query_overhang(mut sw: SwResult) -> SwResult {
    let lead = sw.t_aln.iter().take_while(|&&c| c == b'-').count();
    let trail = sw.t_aln.iter().rev().take_while(|&&c| c == b'-').count();
    if lead > 0 {
        let consumed = sw.r_aln[..lead].iter().filter(|&&c| c != b'-').count();
        sw.r_start += consumed;
        sw.t_aln.drain(..lead);
        sw.r_aln.drain(..lead);
    }
    if trail > 0 {
        let len = sw.t_aln.len();
        let consumed = sw.r_aln[len - trail..]
            .iter()
            .filter(|&&c| c != b'-')
            .count();
        sw.r_end -= consumed;
        sw.t_aln.truncate(len - trail);
        sw.r_aln.truncate(len - trail);
    }
    sw
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trusted_range_only_excludes_low_quality_ends() {
        let mut quality = vec![5; 40];
        quality.extend(vec![40; 200]);
        quality.extend(vec![7; 30]);
        assert_eq!(trusted_query_range(&quality), (40, 240));

        quality[120..140].fill(0);
        assert_eq!(trusted_query_range(&quality), (40, 240));
        assert_eq!(trusted_query_range(&vec![40; 270]), (0, 270));
        assert_eq!(trusted_query_range(&vec![10; 270]), (0, 270));
        assert_eq!(trusted_query_range(&[5; 10]), (0, 10));
    }

    #[test]
    fn seeds_cannot_overlap_masked_end_bases() {
        let query = b"ACGTACGTACGTACGTACGTACGTACGTACGTACGTACGT";
        let k = 5;
        let positions = kmer_codes(query, k)
            .into_iter()
            .enumerate()
            .filter_map(|(i, code)| code.map(|code| (code, vec![i as u32])))
            .collect();
        let index = KmerIndex { positions };
        let seeds = find_seeds(query, &index, query.len(), false, k, (10, 30));
        assert!(!seeds.is_empty());
        assert!(seeds.iter().all(|s| s.r_start >= 10 && s.r_end < 30));
    }

    #[test]
    fn circular_normalization_discards_cross_copy_outliers() {
        let seed = |t_start, r_start| Seed {
            t_start,
            t_end: t_start + 14,
            r_start,
            r_end: r_start + 14,
        };
        let chain = vec![seed(110, 0), seed(131, 21), seed(240, 42), seed(173, 63)];
        let normalized = normalize_chain(chain, 100, 300, true).unwrap();
        assert_eq!(normalized, vec![seed(110, 0), seed(131, 21), seed(173, 63)]);
    }

    fn dna(len: usize, seed: u64) -> String {
        let mut state = seed;
        (0..len)
            .map(|_| {
                state = state
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                b"ACGT"[(state >> 33) as usize & 3] as char
            })
            .collect()
    }

    #[test]
    fn spliced_read_identity_excludes_introns() {
        let exons = [dna(120, 1), dna(110, 2), dna(90, 3)];
        let template = format!(
            "{}{}{}{}{}",
            exons[0],
            dna(700, 4),
            exons[1],
            dna(900, 5),
            exons[2]
        );
        let query = exons.concat();
        let aln = SnapGeneAligner::new(&template, false)
            .align_with_quality(&query, None)
            .unwrap();
        assert!(aln.identity > 0.999, "identity {}", aln.identity);
        let reconstructed = aln
            .segments
            .iter()
            .flat_map(|segment| segment.chars.chars())
            .filter(|&base| base != '-')
            .collect::<String>();
        assert_eq!(reconstructed, query);
    }

    #[test]
    fn large_deletion_does_not_satisfy_minimum_aligned_length() {
        let left = dna(20, 6);
        let intron = dna(500, 7);
        let right = dna(20, 8);
        let query = format!("{}{}", left, right);
        let sw = SwResult {
            score: 40,
            t_aln: format!("{}{}{}", left, intron, right).into_bytes(),
            r_aln: format!("{}{}{}", left, "-".repeat(intron.len()), right).into_bytes(),
            t_start: 0,
            t_end: 539,
            r_start: 0,
            r_end: 39,
        };
        let error = match build_alignment(&sw, query, "+", 40, 540, 0.6, 50) {
            Err(error) => error,
            Ok(_) => panic!("short base-paired alignment was accepted"),
        };
        assert_eq!(error, AlignReject::TooShort { span: 40 });
    }

    #[test]
    fn fragmented_matches_fail_significance_despite_gap_excluded_identity() {
        let t_aln = "ACGT".repeat(19) + "ACG";
        let r_aln = "ACG-".repeat(19) + "ACG";
        let query = "ACG".repeat(20);
        let sw = SwResult {
            score: 60,
            t_aln: t_aln.into_bytes(),
            r_aln: r_aln.into_bytes(),
            t_start: 0,
            t_end: 79,
            r_start: 0,
            r_end: 59,
        };
        let error = match build_alignment(&sw, query, "+", 60, 80, 0.6, 50) {
            Err(error) => error,
            Ok(_) => panic!("fragmented alignment was accepted"),
        };
        assert!(matches!(error, AlignReject::LowIdentity { .. }));
    }
}
