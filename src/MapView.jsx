import { useMemo, useRef, useState, useCallback, useEffect } from 'react';
import { bgColor, featLabelW, featureSelRange, measureWidth, rangeLen } from './editorConstants';
import {
  advanceCircularDrag,
  circularDragSelection,
  createCircularDrag,
} from './circularSelection';
import { T, useTranslation } from '@/i18n';
import { useDarkMode } from './theme';
import { editorCanvasHex, ensureReadableColor } from './editor/colors';

// Keep both ends of a long name, replace the middle with an ellipsis so the
// text never exceeds maxWidth.
function middleEllipsize(text, maxWidth, font) {
  if (!text || measureWidth(text, font) <= maxWidth) return text;
  const ell = '…';
  let lo = 2;
  let hi = text.length - 2;
  let best = ell;
  while (lo <= hi) {
    const keep = (lo + hi) >> 1;
    const head = Math.ceil(keep / 2);
    const tail = keep - head;
    const cand = text.slice(0, head) + ell + text.slice(text.length - tail);
    if (measureWidth(cand, font) <= maxWidth) {
      best = cand;
      lo = keep + 1;
    } else {
      hi = keep - 1;
    }
  }
  return best;
}

const TWO_PI = Math.PI * 2;
// Full-turn arcs are split at ~π: nudge the split off the antipodal endpoints
// so large-arc-flag is well-defined per the SVG spec.
const ARC_EPS = 1e-4;

// --- circular geometry helpers ---
// angle θ: 0 = top, clockwise, one full turn = sequence length
const pol = (cx, cy, r, th) => [cx + r * Math.sin(th), cy - r * Math.cos(th)];

// arrowhead base flares this many px beyond the band on each side
export const HEAD_FLARE = 4;

function arcArrowPath(cx, cy, rOut, rIn, th0, th1, strand) {
  const rMid = (rOut + rIn) / 2;
  const head = Math.min(((rOut - rIn + HEAD_FLARE * 2) * 1.1) / rMid, (th1 - th0) * 0.6);
  if (th1 - th0 < 1e-4) return '';
  const large = th1 - th0 - head > Math.PI ? 1 : 0;
  if (strand === '-') {
    const [x0o, y0o] = pol(cx, cy, rOut, th0 + head);
    const [x1o, y1o] = pol(cx, cy, rOut, th1);
    const [x1i, y1i] = pol(cx, cy, rIn, th1);
    const [x0i, y0i] = pol(cx, cy, rIn, th0 + head);
    const [x0of, y0of] = pol(cx, cy, rOut + HEAD_FLARE, th0 + head);
    const [x0if, y0if] = pol(cx, cy, rIn - HEAD_FLARE, th0 + head);
    const [tx, ty] = pol(cx, cy, rMid, th0);
    return `M ${x0o} ${y0o} A ${rOut} ${rOut} 0 ${large} 1 ${x1o} ${y1o} L ${x1i} ${y1i} A ${rIn} ${rIn} 0 ${large} 0 ${x0i} ${y0i} L ${x0if} ${y0if} L ${tx} ${ty} L ${x0of} ${y0of} Z`;
  }
  const [x0o, y0o] = pol(cx, cy, rOut, th0);
  const [x1o, y1o] = pol(cx, cy, rOut, th1 - head);
  const [x1i, y1i] = pol(cx, cy, rIn, th1 - head);
  const [x0i, y0i] = pol(cx, cy, rIn, th0);
  const [x1of, y1of] = pol(cx, cy, rOut + HEAD_FLARE, th1 - head);
  const [x1if, y1if] = pol(cx, cy, rIn - HEAD_FLARE, th1 - head);
  const [tx, ty] = pol(cx, cy, rMid, th1);
  return `M ${x0o} ${y0o} A ${rOut} ${rOut} 0 ${large} 1 ${x1o} ${y1o} L ${x1of} ${y1of} L ${tx} ${ty} L ${x1if} ${y1if} L ${x1i} ${y1i} A ${rIn} ${rIn} 0 ${large} 0 ${x0i} ${y0i} Z`;
}

function arcSectorPath(cx, cy, rOut, rIn, th0, th1) {
  // A full-turn arc has identical start/end points and renders as nothing.
  // Draw the outer and inner circles as one path with opposite winding
  // (nonzero fill-rule fills the annulus) — no radial seam lines.
  if (th1 - th0 >= TWO_PI - 1e-6) {
    const a1 = th0 + Math.PI + ARC_EPS;
    const [x0o, y0o] = pol(cx, cy, rOut, th0);
    const [x1o, y1o] = pol(cx, cy, rOut, a1);
    const [x0i, y0i] = pol(cx, cy, rIn, th0);
    const [x1i, y1i] = pol(cx, cy, rIn, a1);
    return (
      `M ${x0o} ${y0o} A ${rOut} ${rOut} 0 1 1 ${x1o} ${y1o} A ${rOut} ${rOut} 0 0 1 ${x0o} ${y0o} Z ` +
      `M ${x0i} ${y0i} A ${rIn} ${rIn} 0 0 0 ${x1i} ${y1i} A ${rIn} ${rIn} 0 1 0 ${x0i} ${y0i} Z`
    );
  }
  const [x0o, y0o] = pol(cx, cy, rOut, th0);
  const [x1o, y1o] = pol(cx, cy, rOut, th1);
  const [x1i, y1i] = pol(cx, cy, rIn, th1);
  const [x0i, y0i] = pol(cx, cy, rIn, th0);
  const large = th1 - th0 > Math.PI ? 1 : 0;
  return `M ${x0o} ${y0o} A ${rOut} ${rOut} 0 ${large} 1 ${x1o} ${y1o} L ${x1i} ${y1i} A ${rIn} ${rIn} 0 ${large} 0 ${x0i} ${y0i} Z`;
}

function arcPath(cx, cy, r, th0, th1) {
  // Full-turn arc: split into two arcs (same degenerate-endpoint issue),
  // nudged off the antipodal endpoints to keep large-arc-flag well-defined.
  if (th1 - th0 >= TWO_PI - 1e-6) {
    const mid = (th0 + th1) / 2 + ARC_EPS;
    return arcPath(cx, cy, r, th0, mid) + ' ' + arcPath(cx, cy, r, mid, th1);
  }
  const [x0, y0] = pol(cx, cy, r, th0);
  const [x1, y1] = pol(cx, cy, r, th1);
  const large = th1 - th0 > Math.PI ? 1 : 0;
  return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}

function featureSegments(f) {
  return f.segments?.length ? f.segments : [{ start: f.start, end: f.end }];
}

const SEL_BROWN = 'var(--editor-selection)';

export function useThemedFeatures(features) {
  const darkMode = useDarkMode();
  return useMemo(
    () =>
      features.map((feature) => ({
        ...feature,
        color: feature.color?.startsWith('var(')
          ? feature.color
          : ensureReadableColor(feature.color || '#9e9e9e', editorCanvasHex(darkMode)),
      })),
    [features, darkMode],
  );
}

// Selection pieces in sequence coords: a selection with start > end wraps the
// origin of a circular sequence.
function selPieces(sel, len) {
  if (!sel || sel.start == null || sel.end == null) return [];
  return sel.start <= sel.end
    ? [[sel.start, sel.end]]
    : [
        [sel.start, len - 1],
        [0, sel.end],
      ];
}

const segInSel = (s, sel, len) => selPieces(sel, len).some(([a, b]) => s.start <= b && a <= s.end);

// normalize segments: split wrap-around (end < start) at the origin
function normSegments(f, len) {
  const out = [];
  for (const s of featureSegments(f)) {
    if (s.end >= s.start) {
      out.push(s);
    } else {
      out.push({ start: s.start, end: len - 1 });
      out.push({ start: 0, end: s.end });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

// Unwrap origin-crossing segments onto a monotone coordinate line (values may
// exceed len-1), preserving join order, then merge touching pieces into runs.
// A feature crossing the origin becomes one continuous run.
export function unwrapRuns(f, len) {
  const runs = [];
  let off = 0;
  let prevStart = -Infinity;
  for (const s of featureSegments(f)) {
    let a = s.start + off;
    let b = s.end + off;
    if (b < a) b += len; // the segment itself crosses the origin
    if (a < prevStart) {
      off += len;
      a += len;
      b += len;
    }
    prevStart = a;
    const last = runs[runs.length - 1];
    if (last && a <= last.end + 1) last.end = Math.max(last.end, b);
    else runs.push({ start: a, end: b });
  }
  return runs;
}

const featTotalLen = (f, len) => normSegments(f, len).reduce((a, s) => a + s.end - s.start + 1, 0);

// suppress the arrowhead when the tip end is covered by a longer feature
export function tipBuried(f, features, len) {
  // Tip in join order: for '-' the first segment's start, for '+' the last
  // segment's end (origin-wrapping features keep their biological direction).
  const raw = featureSegments(f);
  const tip = f.strand === '-' ? raw[0].start : raw[raw.length - 1].end;
  const fl = featTotalLen(f, len);
  return features.some(
    (g) =>
      g.id !== f.id &&
      featTotalLen(g, len) > fl &&
      normSegments(g, len).some((s) => tip >= s.start && tip <= s.end),
  );
}

// Layout space is centered at (0,0); the viewBox is sized to fit everything.
export function layoutCircularLabels(features, length, R, half) {
  const labelR = R + 40;
  const GAP = 17;
  const items = features.map((f) => {
    const runs = unwrapRuns(f, length);
    const mid = ((runs[0].start + runs[runs.length - 1].end + 1) / 2) % length;
    const th = (mid / length) * TWO_PI;
    return { f, th, w: featLabelW(f.name), ny: -labelR * Math.cos(th) };
  });
  for (const sign of [1, -1]) {
    const arr = items
      .filter((it) => (Math.sin(it.th) >= 0 ? 1 : -1) === sign)
      .sort((a, b) => a.ny - b.ny);
    const firstBottom = arr.findIndex((it) => it.ny >= 0);
    const split = firstBottom < 0 ? arr.length : firstBottom;
    if (split > 0) {
      arr[split - 1].ly = arr[split - 1].ny;
      for (let i = split - 2; i >= 0; i--) {
        arr[i].ly = Math.min(arr[i].ny, arr[i + 1].ly - GAP);
      }
    }
    if (split < arr.length) {
      arr[split].ly = arr[split].ny;
      for (let i = split + 1; i < arr.length; i++) {
        arr[i].ly = Math.max(arr[i].ny, arr[i - 1].ly + GAP);
      }
    }
    if (split > 0 && split < arr.length) {
      const deficit = GAP - (arr[split].ly - arr[split - 1].ly);
      if (deficit > 0) {
        for (let i = 0; i < split; i++) arr[i].ly -= deficit / 2;
        for (let i = split; i < arr.length; i++) arr[i].ly += deficit / 2;
      }
    }
    const crowded = arr.some((it) => Math.abs(it.ly) > labelR + 1e-6);
    for (const it of arr) {
      it.lx = crowded
        ? sign * labelR * (0.25 + 0.75 * Math.abs(Math.sin(it.th)) ** 1.5)
        : sign * Math.sqrt(Math.max(0, labelR * labelR - it.ly * it.ly));
      it.side = sign;
    }
  }
  let minX = -(R + half);
  let maxX = R + half;
  let minY = -(R + half);
  let maxY = R + half;
  for (const it of items) {
    const tx0 = it.side > 0 ? it.lx + 6 : it.lx - 6 - it.w;
    minX = Math.min(minX, tx0);
    maxX = Math.max(maxX, tx0 + it.w);
    minY = Math.min(minY, it.ly - 9);
    maxY = Math.max(maxY, it.ly + 9);
  }
  const pad = 14;
  return {
    labels: items,
    labelR,
    viewBox: { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 },
  };
}

export function CircularMap({
  length,
  features: rawFeatures,
  name,
  selection,
  onSelect,
  onClear,
  onFeatureOpen,
  bg = bgColor,
  hideLabels = false,
}) {
  const features = useThemedFeatures(rawFeatures);
  const R = 150;
  const half = 9;
  const svgRef = useRef(null);
  const dragRef = useRef(null); // { anchor, moved } in sequence coords
  const suppressClickRef = useRef(false);
  const [dragSel, setDragSel] = useState(null); // { start, end } while dragging
  const [hoverId, setHoverId] = useState(null);

  const { labels, labelR, viewBox } = useMemo(
    () => layoutCircularLabels(hideLabels ? [] : features, length, R, half),
    [features, length, hideLabels],
  );
  const cx = 0;
  const cy = 0;

  const toLocal = useCallback(
    (e) => {
      const rect = svgRef.current.getBoundingClientRect();
      return [
        viewBox.x + ((e.clientX - rect.left) / rect.width) * viewBox.w - cx,
        viewBox.y + ((e.clientY - rect.top) / rect.height) * viewBox.h - cy,
      ];
    },
    [viewBox, cx, cy],
  );
  const toPos = useCallback(
    (e) => {
      const [dx, dy] = toLocal(e);
      let th = Math.atan2(dx, -dy);
      if (th < 0) th += TWO_PI;
      return Math.min(length - 1, Math.floor((th / TWO_PI) * length));
    },
    [toLocal, length],
  );

  const handlePointerDown = (e) => {
    if (e.button !== 0) return;
    const [dx, dy] = toLocal(e);
    const dist = Math.hypot(dx, dy);
    if (dist < R - 30 || dist > R + 30) return;
    dragRef.current = createCircularDrag(toPos(e));
    svgRef.current.setPointerCapture(e.pointerId);
  };
  const handlePointerMove = (e) => {
    const d = dragRef.current;
    if (!d) return;
    const next = advanceCircularDrag(d, toPos(e), length);
    dragRef.current = next;
    setDragSel(circularDragSelection(next, length));
  };
  const handlePointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    const finalSelection = circularDragSelection(d, length);
    if (finalSelection) {
      onSelect(finalSelection.start, finalSelection.end);
      suppressClickRef.current = true;
    }
    setDragSel(null);
  };

  const sel = dragSel || selection;
  const selTh =
    sel && sel.start != null && sel.end != null
      ? [
          (sel.start / length) * TWO_PI,
          ((sel.end + 1) / length) * TWO_PI + (sel.end < sel.start ? TWO_PI : 0),
        ]
      : null;

  return (
    <svg
      ref={svgRef}
      viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
      className="w-full select-none touch-none"
      style={{ background: bg }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onClick={() => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        onClear?.();
      }}
    >
      <circle cx={cx} cy={cy} r={R} fill="none" stroke="var(--map-backbone)" strokeWidth="1.5" />
      {selTh && (
        <path
          d={arcPath(cx, cy, R, selTh[0], selTh[1])}
          fill="none"
          stroke={SEL_BROWN}
          strokeWidth={half * 2 + 8}
          pointerEvents="none"
        />
      )}
      {features.map((f) => {
        const runs = unwrapRuns(f, length);
        const hasDir = f.strand === '+' || f.strand === '-';
        const buried = hasDir && tipBuried(f, features, length);
        const hovered = hoverId === f.id;
        const runPath = (r, i) => {
          const th0 = (r.start / length) * TWO_PI;
          const th1 = ((r.end + 1) / length) * TWO_PI;
          const isTip = hasDir && !buried && (f.strand === '-' ? i === 0 : i === runs.length - 1);
          return isTip
            ? arcArrowPath(cx, cy, R + half, R - half, th0, th1, f.strand)
            : arcSectorPath(cx, cy, R + half, R - half, th0, th1);
        };
        return (
          <g
            key={f.id}
            pointerEvents="visiblePainted"
            style={{ cursor: 'pointer' }}
            onPointerDown={(e) => {
              e.stopPropagation();
              dragRef.current = null;
            }}
            onClick={(e) => {
              e.stopPropagation();
              const [fs, fe] = featureSelRange(f);
              onSelect(fs, fe);
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onFeatureOpen(f);
            }}
            onMouseEnter={() => setHoverId(f.id)}
            onMouseLeave={() => setHoverId(null)}
          >
            {runs.map((r, i) => (
              <path
                key={i}
                d={runPath(r, i)}
                fill={f.color || '#9e9e9e'}
                fillOpacity={hovered ? 1 : 0.85}
                stroke="var(--map-feature-stroke)"
                strokeWidth={hovered ? 1.8 : 1.2}
              />
            ))}
            {sel &&
              runs.map((r, i) => {
                const fd = runPath(r, i);
                // Overlap in unwrapped space: selection pieces are compared at
                // the base offset and one turn up, so origin-crossing runs and
                // origin-crossing selections both match.
                const pieces = selPieces(sel, length).flatMap(([a, b]) => [
                  [a, b],
                  [a + length, b + length],
                ]);
                return pieces.map(([ps, pe], pi) => {
                  const o0 = Math.max(r.start, ps);
                  const o1 = Math.min(r.end, pe);
                  if (o0 > o1) return null;
                  const clipId = `mapov-${f.id}-${i}-${pi}`;
                  return (
                    <g key={`ov-${i}-${pi}`} pointerEvents="none">
                      <clipPath id={clipId}>
                        <path
                          d={arcSectorPath(
                            cx,
                            cy,
                            R + half + HEAD_FLARE,
                            R - half - HEAD_FLARE,
                            (o0 / length) * TWO_PI,
                            ((o1 + 1) / length) * TWO_PI,
                          )}
                        />
                      </clipPath>
                      <path
                        d={fd}
                        fill={SEL_BROWN}
                        stroke={bgColor}
                        strokeWidth="1.2"
                        clipPath={`url(#${clipId})`}
                      />
                    </g>
                  );
                });
              })}
          </g>
        );
      })}
      {labels.map(({ f, th, lx, ly, side }) => {
        const [ex, ey] = pol(cx, cy, labelR - 12, th);
        return (
          <polyline
            key={`lead-${f.id}`}
            points={`${pol(cx, cy, R + half + 2, th)[0]},${pol(cx, cy, R + half + 2, th)[1]} ${ex},${ey} ${lx + side * 3},${ly}`}
            fill="none"
            stroke="var(--map-leader)"
            strokeWidth="0.7"
            pointerEvents="none"
          />
        );
      })}
      {labels.map(({ f, lx, ly, side }) => {
        const hovered = hoverId === f.id;
        const fSel = featureSegments(f).some((s) => segInSel(s, sel, length));
        return (
          <g
            key={f.id}
            style={{ cursor: 'pointer' }}
            onPointerDown={(e) => {
              e.stopPropagation();
              dragRef.current = null;
            }}
            onClick={(e) => {
              e.stopPropagation();
              const [fs, fe] = featureSelRange(f);
              onSelect(fs, fe);
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onFeatureOpen(f);
            }}
            onMouseEnter={() => setHoverId(f.id)}
            onMouseLeave={() => setHoverId(null)}
          >
            <text
              x={lx + side * 6}
              y={ly}
              textAnchor={side > 0 ? 'start' : 'end'}
              dominantBaseline="middle"
              fontSize="12"
              fontWeight={hovered || fSel ? '700' : '600'}
              fontFamily="TeX Gyre Heros"
              fill={fSel ? SEL_BROWN : 'var(--map-label)'}
              stroke={bgColor}
              strokeWidth="3"
              strokeLinejoin="round"
              paintOrder="stroke"
            >
              {f.name}
            </text>
          </g>
        );
      })}
      <text
        x={cx}
        y={cy - 11}
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="17"
        fontWeight="bold"
        fontFamily="TeX Gyre Heros"
        fill="var(--editor-foreground)"
        pointerEvents="none"
      >
        {middleEllipsize(name, 2 * (R - half) - 50, 'bold 17px TeX Gyre Heros')}
      </text>
      <text
        x={cx}
        y={cy + 11}
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="12"
        fontFamily="TeX Gyre Heros"
        fill="var(--editor-secondary)"
        pointerEvents="none"
      >
        {length} <T>{'bp'}</T>
      </text>
    </svg>
  );
}

const LINEAR_W = 640;
const LINEAR_X0 = 24;
const LINEAR_X1 = LINEAR_W - 24;
const LINEAR_AXIS_Y = 26;
const LINEAR_LABEL_FONT = '11px TeX Gyre Heros';
const LINEAR_LABEL_MAX_W = 200;
const LINEAR_MIN_ARROW_W = 12;

function splitLinearRange(start, end, length) {
  const pieces = [];
  if (start < length) pieces.push({ s: start, e: Math.min(end, length - 1) });
  if (end >= length) pieces.push({ s: Math.max(0, start - length), e: end - length });
  return pieces;
}

function linearFeaturePieces(f, length) {
  return unwrapRuns(f, length).flatMap((run) => splitLinearRange(run.start, run.end, length));
}

function linearConnectorPieces(f, length) {
  const runs = unwrapRuns(f, length);
  return runs.slice(1).flatMap((run, index) => {
    const start = runs[index].end + 1;
    const end = run.start - 1;
    return start <= end ? splitLinearRange(start, end, length) : [];
  });
}

function linearPieceBounds(start, end, tip, minX, maxX) {
  if (!tip || end - start >= LINEAR_MIN_ARROW_W) return { start, end };
  const width = Math.min(LINEAR_MIN_ARROW_W, maxX - minX);
  const center = (start + end) / 2;
  const fittedStart = Math.max(minX, Math.min(maxX - width, center - width / 2));
  return { start: fittedStart, end: fittedStart + width };
}

export function linearPiecePoints(
  start,
  end,
  lineY,
  tip,
  strand,
  half = 8,
  minX = -Infinity,
  maxX = Infinity,
) {
  ({ start, end } = linearPieceBounds(start, end, tip, minX, maxX));
  const head = Math.min(10, (end - start) / 2);
  const flare = half + HEAD_FLARE;
  if (!tip) {
    return `${start},${lineY - half} ${end},${lineY - half} ${end},${lineY + half} ${start},${lineY + half}`;
  }
  return strand !== '-'
    ? `${start},${lineY - half} ${end - head},${lineY - half} ${end - head},${lineY - flare} ${end},${lineY} ${end - head},${lineY + flare} ${end - head},${lineY + half} ${start},${lineY + half}`
    : `${end},${lineY - half} ${start + head},${lineY - half} ${start + head},${lineY - flare} ${start},${lineY} ${start + head},${lineY + flare} ${start + head},${lineY + half} ${end},${lineY + half}`;
}

export function layoutLinearFeatures(features, length, includeLabels = true) {
  const px = (pos) => LINEAR_X0 + (pos / length) * (LINEAR_X1 - LINEAR_X0);
  const items = features
    .map((f, index) => {
      const runs = unwrapRuns(f, length);
      const mid = ((runs[0].start + runs[runs.length - 1].end + 1) / 2) % length;
      const label = includeLabels
        ? middleEllipsize(f.name, LINEAR_LABEL_MAX_W, LINEAR_LABEL_FONT)
        : '';
      const width = includeLabels ? measureWidth(label, LINEAR_LABEL_FONT) : 0;
      const cxp = Math.max(LINEAR_X0 + width / 2 + 4, Math.min(LINEAR_X1 - width / 2 - 4, px(mid)));
      const pieces = linearFeaturePieces(f, length);
      const directed = f.strand === '+' || f.strand === '-';
      const hoverBands = pieces.reduce((bands, piece, index) => {
        const tip = directed && (f.strand === '-' ? index === 0 : index === pieces.length - 1);
        const band = linearPieceBounds(px(piece.s), px(piece.e + 1), tip, LINEAR_X0, LINEAR_X1);
        const last = bands[bands.length - 1];
        if (index > 0 && piece.s >= pieces[index - 1].s) {
          last.start = Math.min(last.start, band.start);
          last.end = Math.max(last.end, band.end);
        } else {
          bands.push(band);
        }
        return bands;
      }, []);
      const intervals = [
        ...hoverBands.map((band) => ({
          ...band,
          gap: 3,
        })),
        ...linearConnectorPieces(f, length).map((piece) => ({
          start: px(piece.s),
          end: px(piece.e + 1),
          gap: 3,
        })),
      ];
      if (includeLabels) {
        intervals.push({ start: cxp - width / 2, end: cxp + width / 2, gap: 6 });
      }
      return {
        f,
        index,
        featureLength: featTotalLen(f, length),
        label,
        width,
        cxp,
        intervals,
        hoverBands,
      };
    })
    .sort((a, b) => b.featureLength - a.featureLength || a.index - b.index);

  const lanes = [];
  return items.map((item) => {
    let lane = lanes.findIndex((occupied) =>
      item.intervals.every((a) =>
        occupied.every((b) => {
          const gap = Math.max(a.gap, b.gap);
          return a.start >= b.end + gap || b.start >= a.end + gap;
        }),
      ),
    );
    if (lane < 0) lane = lanes.length;
    if (!lanes[lane]) lanes[lane] = [];
    lanes[lane].push(...item.intervals);
    return { ...item, lane };
  });
}

export function linearFeatureSelectionId(featureSelection, selection) {
  return selection &&
    featureSelection &&
    selection.start === featureSelection.start &&
    selection.end === featureSelection.end
    ? featureSelection.id
    : null;
}

export function LinearMap({
  length,
  features: rawFeatures,
  selection,
  onSelect,
  onClear,
  onFeatureOpen,
  bg = bgColor,
  hideLabels = false,
  name,
  viewport = null,
}) {
  const features = useThemedFeatures(rawFeatures);
  const svgRef = useRef(null);
  const dragRef = useRef(null);
  const suppressClickRef = useRef(false);
  const [dragSel, setDragSel] = useState(null);
  const [hoverId, setHoverId] = useState(null);
  const [featureSelection, setFeatureSelection] = useState(null);

  const px = useCallback((pos) => LINEAR_X0 + (pos / length) * (LINEAR_X1 - LINEAR_X0), [length]);
  const featureLayout = useMemo(
    () => layoutLinearFeatures(features, length, !hideLabels),
    [features, length, hideLabels],
  );
  const laneCount = featureLayout.reduce((count, item) => Math.max(count, item.lane + 1), 0);
  const hoveredLayout = featureLayout.find((item) => item.f.id === hoverId);
  const lanePitch = hideLabels ? 30 : 42;
  const lastFeatureY = laneCount ? LINEAR_AXIS_Y + (laneCount - 1) * lanePitch : LINEAR_AXIS_Y;
  const contentBottom = laneCount ? lastFeatureY + (hideLabels ? 16 : 27) : LINEAR_AXIS_Y;
  const contentH = contentBottom + (name ? 42 : 20);
  const viewportH =
    viewport?.width > 0 && viewport?.height > 0 ? (viewport.height * LINEAR_W) / viewport.width : 0;
  const H = Math.max(contentH, viewportH);
  const contentY = (H - contentH) / 2;
  const featureY = (lane) => LINEAR_AXIS_Y + lane * lanePitch;
  const toPos = useCallback(
    (e) => {
      const rect = svgRef.current.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * LINEAR_W;
      const t = Math.max(0, Math.min(1, (x - LINEAR_X0) / (LINEAR_X1 - LINEAR_X0)));
      return Math.min(length - 1, Math.floor(t * length));
    },
    [length],
  );

  const handlePointerDown = (e) => {
    if (e.button !== 0) return;
    setFeatureSelection(null);
    dragRef.current = { anchor: toPos(e), moved: false };
    svgRef.current.setPointerCapture(e.pointerId);
  };
  const handlePointerMove = (e) => {
    const d = dragRef.current;
    if (!d) return;
    const pos = toPos(e);
    if (pos !== d.anchor) d.moved = true;
    if (d.moved) {
      const a = d.anchor;
      setDragSel(a <= pos ? { start: a, end: pos } : { start: pos, end: a });
    }
  };
  const handlePointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d?.moved && dragSel) {
      onSelect(dragSel.start, dragSel.end);
      suppressClickRef.current = true;
    }
    setDragSel(null);
  };

  const sel = dragSel || selection;
  const selectedFeatureId = linearFeatureSelectionId(featureSelection, sel);
  const selectFeature = (f) => {
    const [start, end] = featureSelRange(f);
    setFeatureSelection({ id: f.id, start, end });
    onSelect(start, end);
  };

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${LINEAR_W} ${H}`}
      className="w-full select-none touch-none"
      style={{ background: bg }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onClick={() => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        setFeatureSelection(null);
        onClear?.();
      }}
    >
      {hoveredLayout?.hoverBands.map((band, index) => (
        <rect
          key={`hover-${hoveredLayout.f.id}-${index}`}
          x={band.start}
          y={0}
          width={Math.max(1, band.end - band.start)}
          height={H}
          fill="var(--map-feature-hover)"
          fillOpacity={0.12}
          pointerEvents="none"
        />
      ))}
      <g transform={`translate(0 ${contentY})`}>
        {selPieces(sel, length).map(([ps, pe]) => (
          <rect
            key={`sel-${ps}`}
            x={px(ps)}
            y={LINEAR_AXIS_Y - 7}
            width={Math.max(1, px(pe + 1) - px(ps))}
            height={14}
            fill={SEL_BROWN}
            pointerEvents="none"
          />
        ))}
        <g stroke="#000" strokeWidth="3" pointerEvents="none">
          <line x1={LINEAR_X0} y1={LINEAR_AXIS_Y} x2={LINEAR_X1} y2={LINEAR_AXIS_Y} />
          <line x1={LINEAR_X0} y1={LINEAR_AXIS_Y - 7} x2={LINEAR_X0} y2={LINEAR_AXIS_Y + 7} />
          <line x1={LINEAR_X1} y1={LINEAR_AXIS_Y - 7} x2={LINEAR_X1} y2={LINEAR_AXIS_Y + 7} />
        </g>
        {featureLayout.map(({ f, lane }) => {
          const hovered = hoverId === f.id;
          const hasDir = f.strand === '+' || f.strand === '-';
          const pieces = linearFeaturePieces(f, length);
          const connectors = linearConnectorPieces(f, length);
          const lineY = featureY(lane);
          const featureSelected = selectedFeatureId === f.id;
          const piecePts = (p, i) => {
            const isTip = hasDir && (f.strand === '-' ? i === 0 : i === pieces.length - 1);
            return linearPiecePoints(
              px(p.s),
              px(p.e + 1),
              lineY,
              isTip,
              f.strand,
              8,
              LINEAR_X0,
              LINEAR_X1,
            );
          };
          return (
            <g
              key={f.id}
              style={{ cursor: 'pointer' }}
              onPointerDown={(e) => {
                e.stopPropagation();
                dragRef.current = null;
              }}
              onClick={(e) => {
                e.stopPropagation();
                selectFeature(f);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onFeatureOpen(f);
              }}
              onMouseEnter={() => setHoverId(f.id)}
              onMouseLeave={() => setHoverId(null)}
            >
              <title>{f.name}</title>
              {connectors.map((piece, i) => (
                <line
                  key={`connector-${i}`}
                  x1={px(piece.s)}
                  y1={lineY}
                  x2={px(piece.e + 1)}
                  y2={lineY}
                  stroke={featureSelected ? SEL_BROWN : f.color || '#9e9e9e'}
                  strokeOpacity={hovered || featureSelected ? 1 : 0.65}
                  strokeWidth="2"
                  strokeDasharray="4 4"
                />
              ))}
              {pieces.map((p, i) => (
                <polygon
                  key={i}
                  points={piecePts(p, i)}
                  fill={f.color || '#9e9e9e'}
                  stroke="var(--map-feature-stroke)"
                  strokeWidth={hovered ? 1.8 : 1.2}
                />
              ))}
              {featureSelected &&
                pieces.map((p, i) =>
                  selPieces(sel, length).map(([ps, pe], pi) => {
                    const o0 = Math.max(p.s, ps);
                    const o1 = Math.min(p.e, pe);
                    if (o0 > o1) return null;
                    const clipId = `mapovl-${f.id}-${i}-${pi}`;
                    const isTip = hasDir && (f.strand === '-' ? i === 0 : i === pieces.length - 1);
                    const clip = linearPieceBounds(px(o0), px(o1 + 1), isTip, LINEAR_X0, LINEAR_X1);
                    return (
                      <g key={`ov-${i}-${pi}`} pointerEvents="none">
                        <clipPath id={clipId}>
                          <rect
                            x={clip.start}
                            y={lineY - 8 - HEAD_FLARE}
                            width={Math.max(1, clip.end - clip.start)}
                            height={16 + HEAD_FLARE * 2}
                          />
                        </clipPath>
                        <polygon
                          points={piecePts(p, i)}
                          fill={SEL_BROWN}
                          stroke={bgColor}
                          strokeWidth="1.2"
                          clipPath={`url(#${clipId})`}
                        />
                      </g>
                    );
                  }),
                )}
            </g>
          );
        })}
        {!hideLabels &&
          featureLayout.map(({ f, lane, cxp, label }) => {
            const hovered = hoverId === f.id;
            const fSel = selectedFeatureId === f.id;
            return (
              <g
                key={f.id}
                style={{ cursor: 'pointer' }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  dragRef.current = null;
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  selectFeature(f);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onFeatureOpen(f);
                }}
                onMouseEnter={() => setHoverId(f.id)}
                onMouseLeave={() => setHoverId(null)}
              >
                <title>{f.name}</title>
                <text
                  x={cxp}
                  y={featureY(lane) + 21}
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight={hovered || fSel ? '700' : '400'}
                  fontFamily="TeX Gyre Heros"
                  fill={fSel ? SEL_BROWN : 'var(--map-label)'}
                  stroke={bgColor}
                  strokeWidth="3"
                  strokeLinejoin="round"
                  paintOrder="stroke"
                >
                  {label}
                </text>
              </g>
            );
          })}
        {name && (
          <text
            x={(LINEAR_X0 + LINEAR_X1) / 2}
            y={contentBottom + 24}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="13"
            fontWeight="bold"
            fontFamily="TeX Gyre Heros"
            fill="var(--editor-foreground)"
            pointerEvents="none"
          >
            {middleEllipsize(
              `${name} · ${length} bp`,
              LINEAR_X1 - LINEAR_X0 - 20,
              'bold 13px TeX Gyre Heros',
            )}
          </text>
        )}
      </g>
    </svg>
  );
}

export function MapViewContent({
  sequenceLength,
  features,
  topology,
  name,
  selection,
  onSelect,
  onClear,
  onFeatureOpen,
  moleculeType = 'dna',
  watermark = false,
  onToggleWatermark,
}) {
  const { t } = useTranslation();
  const [forceView, setForceView] = useState(null); // null = follow topology
  const view = forceView ?? topology;
  const viewportRef = useRef(null);
  const [linearViewport, setLinearViewport] = useState(null);
  useEffect(() => {
    if (view !== 'linear' || !viewportRef.current) return;
    const element = viewportRef.current;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setLinearViewport({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [view]);
  const unit = moleculeType === 'dna' ? 'bp' : moleculeType === 'protein' ? 'aa' : 'nt';
  const sel =
    selection && selection.selStart != null && selection.selEnd != null
      ? { start: selection.selStart, end: selection.selEnd }
      : null;
  return (
    <>
      <div
        ref={viewportRef}
        className="flex flex-1 overflow-y-auto p-3"
        style={{ background: bgColor }}
      >
        <div className={view === 'linear' ? 'my-auto w-full' : 'w-full'}>
          {view === 'circular' ? (
            <CircularMap
              length={sequenceLength}
              features={features}
              name={name}
              selection={sel}
              onSelect={onSelect}
              onClear={onClear}
              onFeatureOpen={onFeatureOpen}
            />
          ) : (
            <LinearMap
              length={sequenceLength}
              features={features}
              selection={sel}
              onSelect={onSelect}
              onClear={onClear}
              onFeatureOpen={onFeatureOpen}
              viewport={linearViewport}
            />
          )}
        </div>
      </div>
      <div className="flex items-center justify-between border-t border-border px-4 py-2 text-xs text-muted-foreground">
        <span>
          {sel ? (
            `${sel.start + 1} .. ${sel.end + 1} = ${rangeLen(sel.start, sel.end, sequenceLength)} ${unit}`
          ) : view === 'circular' ? (
            <T>{'Circular'}</T>
          ) : (
            <T>{'Linear'}</T>
          )}
        </span>
        <div className="flex items-center gap-4">
          <button
            role="switch"
            aria-checked={watermark}
            onClick={() => onToggleWatermark?.()}
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
            title={t('Show the map as a watermark behind the sequence editor')}
          >
            <span
              className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                watermark ? 'bg-primary' : 'bg-input'
              }`}
            >
              <span
                className={`inline-block size-3 rounded-full bg-background shadow transition-transform ${
                  watermark ? 'translate-x-3.5' : 'translate-x-0.5'
                }`}
              />
            </span>
            <span>
              <T>{'Show as Background'}</T>
            </span>
          </button>
          <button
            role="switch"
            aria-checked={view === 'linear'}
            onClick={() => setForceView(view === 'circular' ? 'linear' : 'circular')}
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
            title={view === 'circular' ? t('Switch to linear view') : t('Switch to circular view')}
          >
            <span>
              <T>{'Circular'}</T>
            </span>
            <span
              className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                view === 'linear' ? 'bg-primary' : 'bg-input'
              }`}
            >
              <span
                className={`inline-block size-3 rounded-full bg-background shadow transition-transform ${
                  view === 'linear' ? 'translate-x-3.5' : 'translate-x-0.5'
                }`}
              />
            </span>
            <span>
              <T>{'Linear'}</T>
            </span>
          </button>
        </div>
      </div>
    </>
  );
}
