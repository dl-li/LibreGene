import React, { useMemo, useState } from 'react';
import { cw, bgColor, featLabelW, getX, LABEL_LOOP_GAP } from '../../editorConstants';
import {
  BASE_HILITE_BG,
  alignmentGapSegments,
  alignmentLaneVisible,
  insertionBases,
} from '../alignmentLayout';
import { EyeOff } from 'lucide-react';
import MonoRun from './MonoRun';

export function buildAlignmentRenderTracks(alignmentTracks, templateLength, sp) {
  return alignmentTracks.map((al) => ({
    pieces: [...(al.segments || []), ...alignmentGapSegments(al, templateLength)].flatMap((seg) =>
      sp(seg.start, seg.end).map((piece) => ({ ...piece, chars: seg.chars || '' })),
    ),
    insertions: insertionBases(al),
  }));
}

// Read text lanes of the stored alignments (mismatch plates + italic read
// bases + insertion slot bases). Read-only — no handlers.
const AlignmentTextLanes = React.memo(function AlignmentTextLanes({
  alignmentTracks,
  visibleRows,
  rowBuf,
  numRows,
  getSeqY,
  lp,
  rowStarts,
  visCpl,
  streamOf,
  colRuns,
  colFromVis,
  insReserve,
  alignLaneInfo,
  sequence,
  renderTracks,
  // Continuous mode: the visible stream-cell window; the single row's read
  // text is cropped to it instead of emitting every base.
  visibleCols,
  scrollY,
  viewportH,
  verticalOffset,
}) {
  if (!alignmentTracks.length) return null;
  const vs = Math.max(0, visibleRows.start - rowBuf);
  const ve = Math.min(numRows - 1, visibleRows.end + rowBuf);
  return alignmentTracks.map((al, ti) => {
    const laneY = (row) =>
      getSeqY(row) +
      lp.featBaseOffset +
      alignLaneInfo.trackH +
      alignLaneInfo.mainChromH +
      (alignLaneInfo.perRow[row]?.get(ti) ?? 0) * lp.featTrackHeight +
      8;
    const rows = [];
    // Segment pieces are keyed by position plus a running index: a model
    // whose segments overlap (older engine output) would otherwise repeat a
    // key, and React would drop or duplicate the lane content.
    let piece = 0;
    for (const v0 of renderTracks[ti].pieces) {
      if (v0.row < vs || v0.row > ve) continue;
      let v = v0;
      if (visibleCols) {
        const t0 = colFromVis(Math.max(0, visibleCols.start), v0.row);
        const t1 = colFromVis(visibleCols.end, v0.row);
        const nc0 = Math.max(v0.colStart, t0);
        const nc1 = Math.min(v0.colEnd, t1);
        if (nc1 < nc0) continue;
        v = {
          ...v0,
          colStart: nc0,
          colEnd: nc1,
          strOffset: v0.strOffset + nc0 - v0.colStart,
          len: nc1 - nc0 + 1,
        };
      }
      const pieceKey = `${v.row}-${v.colStart}-${piece++}`;
      const y = laneY(v.row);
      if (!alignmentLaneVisible(y, scrollY, viewportH, verticalOffset)) continue;
      const chars = v0.chars.slice(v.strOffset, v.strOffset + v.len);
      // Visually contiguous runs (split at insertion slots): each run renders
      // as ONE tspan pinned to len*cw by textLength, so a lane row costs a
      // handful of nodes instead of one per base. Mismatch/gap plates merge
      // the same way. Insertion-adjacent columns are not flagged: inserted
      // cells mark themselves, and a red wash behind the flanking matches
      // just muddies the lane.
      const plates = [];
      const tspans = [];
      let cc = v.colStart;
      for (const [visStart, runLen] of colRuns(v.colStart, v.colEnd, v.row)) {
        const runChars = chars.slice(cc - v.colStart, cc - v.colStart + runLen);
        let mStart = -1;
        for (let i = 0; i < runLen; i++) {
          const c = runChars[i];
          const bad =
            c === '-' ||
            c.toUpperCase() !== (sequence[rowStarts[v.row] + cc + i] || '').toUpperCase();
          if (bad) {
            if (mStart < 0) mStart = i;
          } else if (mStart >= 0) {
            plates.push([visStart + mStart, i - mStart]);
            mStart = -1;
          }
        }
        if (mStart >= 0) plates.push([visStart + mStart, runLen - mStart]);
        tspans.push(
          <MonoRun
            key={visStart}
            visStart={visStart}
            text={runChars}
            fill="var(--editor-foreground)"
            fillOpacity={0.55}
          />,
        );
        cc += runLen;
      }
      rows.push(
        <g key={pieceKey}>
          {plates.map(([vis, n]) => (
            <rect
              key={vis}
              x={getX(vis)}
              y={y - 11}
              width={n * cw}
              height={14}
              fill={BASE_HILITE_BG}
              fillOpacity={0.6}
              style={{ pointerEvents: 'none' }}
            />
          ))}
          <text
            y={y}
            fontFamily="Cascadia Code"
            fontSize="13px"
            fontStyle="italic"
            fontWeight="350"
            style={{ userSelect: 'none' }}
          >
            {tspans}
          </text>
        </g>,
      );
    }
    // Inserted read bases (internal junctions and unalignable flank junk
    // alike) expand into their block's reserved cells: a merged block of
    // width w anchored at `a` occupies stream [S(a)-w, S(a)-1] left of the
    // anchor column, and each insertion renders in its own sub-slot at
    // `offset`. A wide block spans rows, so every base lands on its own row.
    // Each base sits on a pink plate — the template row shows '-' there, so
    // the plate marks the read bases that have no template column.
    const insByRow = new Map();
    for (const [pos, insBases] of renderTracks[ti].insertions) {
      const slotN = insReserve.get(pos) || 0;
      const cell0 = streamOf(pos) - slotN;
      for (let k = 0; k < Math.min(slotN, insBases.length); k++) {
        const si = cell0 + k;
        const row = Math.floor(si / visCpl);
        if (row < vs || row > ve) continue;
        const vis = si % visCpl;
        if (visibleCols && (vis < visibleCols.start || vis > visibleCols.end)) continue;
        if (!insByRow.has(row)) insByRow.set(row, []);
        insByRow.get(row).push({ vis, char: insBases[k] });
      }
    }
    for (const [row, cells] of insByRow) {
      const y = laneY(row);
      if (!alignmentLaneVisible(y, scrollY, viewportH, verticalOffset)) continue;
      // Merge adjacent slot cells into runs (one plate + one tspan each);
      // cells of different anchors stay separate unless truly adjacent.
      cells.sort((a, b) => a.vis - b.vis);
      const runs = [];
      for (const cell of cells) {
        const last = runs[runs.length - 1];
        if (last && cell.vis === last.visStart + last.text.length) last.text += cell.char;
        else runs.push({ visStart: cell.vis, text: cell.char });
      }
      rows.push(
        <g key={`ins-${row}`}>
          {runs.map((g) => (
            <rect
              key={g.visStart}
              x={getX(g.visStart)}
              y={y - 11}
              width={g.text.length * cw}
              height={14}
              fill={BASE_HILITE_BG}
              fillOpacity={0.6}
              style={{ pointerEvents: 'none' }}
            />
          ))}
          <text
            y={y}
            fontFamily="Cascadia Code"
            fontSize="13px"
            fontStyle="italic"
            fontWeight="350"
            style={{ userSelect: 'none' }}
          >
            {runs.map((g) => (
              <MonoRun
                key={g.visStart}
                visStart={g.visStart}
                text={g.text}
                className="ins-base"
                fill="var(--editor-foreground)"
                fillOpacity={0.55}
                style={{ userSelect: 'none', pointerEvents: 'none' }}
              />
            ))}
          </text>
        </g>,
      );
    }
    return <g key={al.id}>{rows}</g>;
  });
});

export function prioritizeHoveredAlignment(alignmentTracks, hoverAlignLabel) {
  return alignmentTracks
    .map((al, ti) => ({ al, ti }))
    .sort(
      (a, b) =>
        Number(a.al.id === hoverAlignLabel?.alignmentId) -
        Number(b.al.id === hoverAlignLabel?.alignmentId),
    );
}

export function AlignmentHideButton({ x, y, expanded, onHide }) {
  return (
    <g
      style={{ cursor: 'pointer' }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onHide();
      }}
    >
      <rect x={x + 1} y={y - 16} width={30} height={28} fill="transparent" pointerEvents="all" />
      <rect
        x={x + 3}
        y={y - 12}
        width={19}
        height={16}
        rx={3}
        fill={expanded ? 'var(--editor-secondary)' : bgColor}
        style={{ pointerEvents: 'none' }}
      />
      <EyeOff
        x={x + 6}
        y={y - 11}
        width={13}
        height={13}
        color={expanded ? bgColor : 'var(--editor-secondary)'}
        style={{ pointerEvents: 'none' }}
      />
    </g>
  );
}

// Right-aligned per-row alignment labels: marquee on hover for truncated
// names, eye-off hide button, and a clickable underline for alignments whose
// trace .ab1 resolved (toggles the chromatogram band).
const AlignmentLabels = React.memo(function AlignmentLabels({
  alignmentTracks,
  visibleRows,
  rowBuf,
  numRows,
  getSeqY,
  lp,
  alignLaneInfo,
  renderTracks,
  colVis,
  insReserve,
  visCpl,
  streamOf,
  alignmentTraceAvailable,
  expandedChromAlnId,
  onToggleAlignmentChrom,
  onHideAlignment,
  // Continuous mode: the label hugs the read's right edge, clamping into the
  // viewport (SVG-x window) like feature labels; a pinned label floats over
  // the lane on an opaque, edge-fading background.
  continuous,
  labelViewport,
  scrollY,
  viewportH,
  verticalOffset,
}) {
  const [hoverAlignLabel, setHoverAlignLabel] = useState(null);
  if (!alignmentTracks.length) return null;
  const vs = Math.max(0, visibleRows.start - rowBuf);
  const ve = Math.min(numRows - 1, visibleRows.end + rowBuf);
  const textProps = {
    fontSize: '12px',
    fontFamily: 'TeX Gyre Heros',
    fontWeight: '600',
    fontStyle: 'italic',
    fill: 'var(--editor-secondary)',
  };
  // Long names are middle-truncated to LABEL_MAX_W; hovering loops two copies
  // of the full name in one direction via a CSS marquee.
  // Canvas base units, matched to featLabelW so truncation scales with the
  // label text instead of changing with the font size.
  const LABEL_MAX_W = 140;
  const middleTruncate = (name) => {
    if (featLabelW(name) <= LABEL_MAX_W) return name;
    let keep = name.length - 1;
    let s = name;
    while (keep > 4) {
      const l = Math.ceil(keep / 2);
      const r = Math.floor(keep / 2);
      s = `${name.slice(0, l)}…${name.slice(name.length - r)}`;
      if (featLabelW(s) <= LABEL_MAX_W) return s;
      keep--;
    }
    return s;
  };
  return prioritizeHoveredAlignment(alignmentTracks, hoverAlignLabel).map(({ al, ti }) => {
    const rowLabels = {};
    const rowLeft = {};
    // Real segments and gap-dash placeholder runs both mark a row as part
    // of this track, so gap-only rows get the right-margin label too.
    for (const v of renderTracks[ti].pieces) {
      if (v.row < vs || v.row > ve) continue;
      if (!rowLabels[v.row] || v.colEnd > rowLabels[v.row].colEnd) rowLabels[v.row] = v;
      if (!rowLeft[v.row] || v.colStart < rowLeft[v.row].colStart) rowLeft[v.row] = v;
    }
    const short = middleTruncate(al.name);
    const truncated = short !== al.name;
    // Right edge (exclusive visual column) of this read's content per row:
    // the last aligned column plus every insertion cell rendered in that
    // row — including the cells of an insertion anchored at the first
    // column of the NEXT row, which occupy the tail of this one.
    const rowRight = {};
    for (const v of Object.values(rowLabels)) {
      rowRight[v.row] = colVis(v.colEnd, v.row) + 1;
    }
    for (const [pos, insBases] of renderTracks[ti].insertions) {
      const slotN = insReserve.get(pos) || 0;
      const cell0 = streamOf(pos) - slotN;
      for (let k = 0; k < Math.min(slotN, insBases.length); k++) {
        const si = cell0 + k;
        const row = Math.floor(si / visCpl);
        if (rowRight[row] === undefined) continue;
        rowRight[row] = Math.max(rowRight[row], (si % visCpl) + 1);
      }
    }
    return (
      <g key={al.id}>
        {Object.values(rowLabels).map((v) => {
          const sy = getSeqY(v.row);
          const lane = alignLaneInfo.perRow[v.row]?.get(ti) ?? 0;
          // Labels sit a few px above the lane baseline to visually align
          // with the alignment text track.
          const y =
            sy +
            lp.featBaseOffset +
            alignLaneInfo.trackH +
            alignLaneInfo.mainChromH +
            lane * lp.featTrackHeight +
            6.5;
          if (!alignmentLaneVisible(y, scrollY, viewportH, verticalOffset)) return null;
          const labelHover =
            hoverAlignLabel?.alignmentId === al.id && hoverAlignLabel.row === v.row;
          const hovered = truncated && labelHover;
          const clipId = `align-label-clip-${al.id}-${v.row}`;
          const scrollW = hovered ? featLabelW(al.name) + LABEL_LOOP_GAP : 0;
          // Trace toggle: labels of alignments whose .ab1 resolved are
          // underlined and clickable; the expanded track's label is inverted
          // (rect in label color, text in bgColor).
          const traceable = !!alignmentTraceAvailable?.has(al.id);
          const expanded = al.id === expandedChromAlnId;
          const labelText = hovered ? al.name : short;
          const labelW = Math.min(featLabelW(labelText), LABEL_MAX_W);
          // Hug the right edge of THIS row's read content — rows with fewer
          // slots have nearer labels; they don't share a common column. In
          // continuous mode pin the label to the viewport's right edge when
          // the read runs off-screen (like feature labels), unless the read
          // starts beyond the screen entirely. Reserve room on the right so
          // the hover hide button stays on-screen next to a pinned label.
          let labelX = getX(rowRight[v.row]) + 8;
          if (continuous && labelViewport) {
            const leftX = getX(colVis(rowLeft[v.row].colStart, v.row));
            const reserve = onHideAlignment ? 26 : 8;
            if (leftX < labelViewport.right && labelX + labelW + reserve > labelViewport.right) {
              labelX = labelViewport.right - labelW - reserve;
            }
          }
          const renderText = (x) => (
            <text
              x={x}
              y={y}
              textAnchor="start"
              {...textProps}
              fill={expanded ? bgColor : textProps.fill}
              style={{
                userSelect: 'none',
                pointerEvents: 'auto',
                textDecoration: traceable ? 'underline' : undefined,
                ...(hovered
                  ? {
                      '--align-label-scroll': `-${scrollW}px`,
                      animation: `alignLabelScroll ${Math.max(2.5, scrollW / 40)}s linear infinite`,
                    }
                  : {}),
              }}
              onClick={
                traceable && onToggleAlignmentChrom
                  ? () => onToggleAlignmentChrom(al.id)
                  : undefined
              }
            >
              {labelText}
            </text>
          );
          const textEl = (
            <>
              {renderText(labelX)}
              {hovered && renderText(labelX + scrollW)}
            </>
          );
          return (
            <g
              key={v.row}
              style={{ cursor: traceable ? 'pointer' : 'default' }}
              onMouseEnter={() => setHoverAlignLabel({ alignmentId: al.id, row: v.row })}
              onMouseLeave={() => setHoverAlignLabel(null)}
            >
              {truncated && (
                <defs>
                  <clipPath id={clipId}>
                    <rect x={labelX} y={y - 12} width={LABEL_MAX_W} height={16} />
                  </clipPath>
                </defs>
              )}
              {expanded && (
                <rect
                  x={labelX - 4}
                  y={y - 12}
                  width={labelW + 16}
                  height={16}
                  fill={textProps.fill}
                />
              )}
              {/* Continuous mode: opaque background fading to transparent at
                  the outer edges, so a pinned label floats over the lane
                  without a hard edge. Extends past the label to underlay the
                  hover hide button. */}
              {!expanded && continuous && labelViewport && (
                <rect
                  x={labelX - 22}
                  y={y - 12}
                  width={labelW + 51}
                  height={16}
                  fill="url(#align-label-fade)"
                  style={{ pointerEvents: 'none' }}
                />
              )}
              {/* Invisible hit area bridging label and eye-off icon, so the
                  icon stays reachable while the pointer moves toward it. */}
              <rect
                x={labelX - 8}
                y={y - 16}
                width={labelW + 16}
                height={28}
                fill="transparent"
                pointerEvents="all"
                onClick={
                  traceable && onToggleAlignmentChrom
                    ? () => onToggleAlignmentChrom(al.id)
                    : undefined
                }
              />
              {truncated ? <g clipPath={`url(#${clipId})`}>{textEl}</g> : textEl}
              {labelHover && onHideAlignment && (
                <AlignmentHideButton
                  x={labelX + labelW}
                  y={y}
                  expanded={expanded}
                  onHide={() => onHideAlignment(al.id)}
                />
              )}
            </g>
          );
        })}
      </g>
    );
  });
});

// Both former alignment render memos, adjacent in the SVG just as before.
function AlignmentLayers(props) {
  const {
    alignmentTracks,
    visibleRows,
    rowBuf,
    numRows,
    sp,
    getSeqY,
    lp,
    rowStarts,
    visCpl,
    streamOf,
    colVis,
    colRuns,
    colFromVis,
    insReserve,
    alignLaneInfo,
    sequence,
    cleanSeq,
    alignmentTraceAvailable,
    expandedChromAlnId,
    onToggleAlignmentChrom,
    onHideAlignment,
    continuous,
    visibleCols,
    labelViewport,
    scrollY,
    viewportH,
    verticalOffset,
  } = props;
  const renderTracks = useMemo(
    () => buildAlignmentRenderTracks(alignmentTracks, cleanSeq.length, sp),
    [alignmentTracks, cleanSeq.length, sp],
  );
  const laneProps = {
    alignmentTracks,
    visibleRows,
    rowBuf,
    numRows,
    sp,
    getSeqY,
    lp,
    rowStarts,
    visCpl,
    streamOf,
    colRuns,
    colFromVis,
    insReserve,
    alignLaneInfo,
    sequence,
    renderTracks,
    visibleCols,
    scrollY,
    viewportH,
    verticalOffset,
  };
  const labelProps = {
    alignmentTracks,
    visibleRows,
    rowBuf,
    numRows,
    sp,
    getSeqY,
    lp,
    alignLaneInfo,
    renderTracks,
    colVis,
    insReserve,
    visCpl,
    streamOf,
    alignmentTraceAvailable,
    expandedChromAlnId,
    onToggleAlignmentChrom,
    onHideAlignment,
    continuous,
    labelViewport,
    scrollY,
    viewportH,
    verticalOffset,
  };
  return (
    <>
      <AlignmentTextLanes {...laneProps} />
      {continuous && labelViewport && (
        <defs>
          <linearGradient id="align-label-fade">
            <stop offset="0" stopColor={bgColor} stopOpacity="0" />
            <stop offset="0.12" stopColor={bgColor} stopOpacity="1" />
            <stop offset="0.96" stopColor={bgColor} stopOpacity="1" />
            <stop offset="1" stopColor={bgColor} stopOpacity="0" />
          </linearGradient>
        </defs>
      )}
      <AlignmentLabels {...labelProps} />
    </>
  );
}

export default AlignmentLayers;
