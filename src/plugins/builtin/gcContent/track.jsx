import { useMemo } from 'react';
import { cw, getX } from '../../../editorConstants';

// GC-content track: a full-width per-base gradient band in the first lane
// below the sequence (everything else shifts down by GC_TRACK_H + GC_GAP).
const GC_TRACK_H = 10;
const GC_GAP = 4;

// GC-content track color: 0% → blue, 50% → white, 100% → red. Mildly
// non-linear cubic keeps the 40–60% range flat and near-white, while GC
// below 30% / above 70% shifts color faster.
export const gcContentColor = (frac, darkMode = false) => {
  const f = Math.min(1, Math.max(0, frac));
  const x = f - 0.5;
  const t = Math.min(1, Math.max(0, 0.5 + 0.636 * x + 1.458 * x * x * x));
  const lerp = (a, b, u) => Math.round(a + (b - a) * u);
  const low = darkMode ? [96, 165, 250] : [37, 99, 235];
  const mid = darkMode ? [87, 83, 78] : [255, 255, 255];
  const high = darkMode ? [248, 113, 113] : [220, 38, 38];
  const [from, to, u] = t <= 0.5 ? [low, mid, t * 2] : [mid, high, (t - 0.5) * 2];
  return `rgb(${lerp(from[0], to[0], u)},${lerp(from[1], to[1], u)},${lerp(from[2], to[2], u)})`;
};

// Per-base local GC fractions for the GC-content track. Window = the base
// plus `half` flanks on each side; circular sequences wrap across the origin,
// linear ones truncate the window at the ends.
export function useGcLane({ cleanSeq, topology, enabled, settingValue = 11 }) {
  return useMemo(() => {
    if (!enabled || !cleanSeq.length) return null;
    const n = cleanSeq.length;
    const half = Math.max(0, Math.floor((settingValue - 1) / 2));
    const pre = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const c = cleanSeq[i];
      pre[i + 1] = pre[i] + (c === 'G' || c === 'g' || c === 'C' || c === 'c' ? 1 : 0);
    }
    const fracs = new Float64Array(n);
    if (topology === 'circular') {
      const w = Math.min(2 * half + 1, n);
      for (let i = 0; i < n; i++) {
        const start = (((i - half) % n) + n) % n;
        const gc =
          start + w <= n ? pre[start + w] - pre[start] : pre[n] - pre[start] + pre[start + w - n];
        fracs[i] = gc / w;
      }
    } else {
      for (let i = 0; i < n; i++) {
        const lo = Math.max(0, i - half);
        const hi = Math.min(n - 1, i + half);
        fracs[i] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
      }
    }
    return { height: GC_TRACK_H + GC_GAP, fracs };
  }, [enabled, cleanSeq, settingValue, topology]);
}

// One gradient per row spanning the row's full visual width, filled into one
// rect per contiguous run: per-base stops at drifted column centers make the
// track a continuous blue→white→red ramp that breaks at insertion-slot
// columns instead of shifting. The band is nudged up toward the sequence
// text; the reserved lane height (alignLaneInfo.trackH) is unchanged so
// nothing else moves.
// Wide rows (continuous mode = one row spanning the whole sequence) are split
// into GC_CHUNK-cell blocks, one gradient each: renderers degrade to solid
// blocks when a single gradient carries thousands of stops.
const GC_CHUNK = 256;

export function renderGcTrack(ctx, lane) {
  const fracs = lane?.fracs;
  if (!fracs) return null;
  const {
    visibleRows,
    rowBuf,
    numRows,
    rowStarts,
    rowCounts,
    getSeqY,
    lp,
    idPrefix,
    colVis,
    colRuns,
    colFromVis,
    visibleCols,
    trackYOffset = 0,
    darkMode = false,
  } = ctx;
  const vs = Math.max(0, visibleRows.start - rowBuf);
  const ve = Math.min(numRows - 1, visibleRows.end + rowBuf);
  const rows = [];
  for (let r = vs; r <= ve; r++) {
    const count = rowCounts[r];
    if (count <= 0) continue;
    const rowStart = rowStarts[r];
    const y = getSeqY(r) + lp.featBaseOffset - 6 + trackYOffset;
    const rowVisW = colVis(count - 1, r) + 1;
    // Bucket columns into fixed-width visual blocks; narrow rows stay a
    // single block exactly as before.
    const nBlocks = rowVisW > GC_CHUNK * 2 ? Math.ceil(rowVisW / GC_CHUNK) : 1;
    const firstBlock = visibleCols ? Math.max(0, Math.floor(visibleCols.start / GC_CHUNK)) : 0;
    const lastBlock = visibleCols
      ? Math.min(nBlocks - 1, Math.floor(visibleCols.end / GC_CHUNK))
      : nBlocks - 1;
    for (let b = firstBlock; b <= lastBlock; b++) {
      const bvs = b * GC_CHUNK;
      const bve = Math.min(bvs + GC_CHUNK, rowVisW);
      const cols = [];
      const iStart = Math.min(count, colFromVis(bvs, r));
      const iEnd = Math.min(count - 1, colFromVis(bve, r));
      for (let i = iStart; i <= iEnd; i++) {
        const vis = colVis(i, r);
        if (vis >= bvs && vis < bve) cols.push(i);
      }
      if (!cols.length) continue;
      const gid = `${idPrefix}-gc-${r}-${b}`;
      const x0 = getX(bvs);
      const x1 = getX(bve);
      const stops = cols.map((i) => (
        <stop
          key={i}
          offset={(colVis(i, r) + 0.5 - bvs) / (bve - bvs)}
          stopColor={gcContentColor(fracs[rowStart + i], darkMode)}
        />
      ));
      rows.push(
        <g key={`${r}-${b}`}>
          <defs>
            <linearGradient id={gid} gradientUnits="userSpaceOnUse" x1={x0} y1={0} x2={x1} y2={0}>
              {stops}
            </linearGradient>
          </defs>
          {colRuns(cols[0], cols[cols.length - 1], r).map(([visStart, len]) => (
            <rect
              key={visStart}
              x={getX(visStart)}
              y={y}
              width={len * cw}
              height={GC_TRACK_H}
              fill={`url(#${gid})`}
            />
          ))}
        </g>,
      );
    }
    // Border once per row (not per block) so chunked gradients show no seams.
    const borderC0 = visibleCols ? Math.min(count, colFromVis(visibleCols.start, r)) : 0;
    const borderC1 = visibleCols ? Math.min(count - 1, colFromVis(visibleCols.end, r)) : count - 1;
    rows.push(
      <g key={`${r}-border`}>
        {colRuns(borderC0, borderC1, r).map(([visStart, len]) => (
          <rect
            key={visStart}
            x={getX(visStart)}
            y={y}
            width={len * cw}
            height={GC_TRACK_H}
            fill="none"
            stroke="var(--track-border)"
            strokeWidth="1"
          />
        ))}
      </g>,
    );
  }
  return rows;
}
