import React from 'react';
import { cw, monoFont, getX } from '../../editorConstants';
import { DEFAULT_TEXT_FILL, resolveTextColor, splitByTextColor } from '../textColors';
import MonoRun from './MonoRun';

// Stable background: all sequence text in dark color — doesn't depend on selection
const SeqBgLayer = React.memo(function SeqBgLayer({
  darkMode = false,
  visibleRows,
  rowBuf,
  numRows,
  insReserve,
  streamOf,
  visCpl,
  rowCounts,
  rowStarts,
  cleanSeq,
  getSeqY,
  colRuns,
  colFromVis,
  // Continuous mode: the visible stream-cell window; the single row's text is
  // cropped to it (chunked MonoRuns) instead of emitting every base.
  visibleCols,
  // Per-strand text colors (canonical 0-based inclusive runs); empty = default.
  textColors,
  highContrastTextColors = false,
}) {
  const vs = Math.max(0, visibleRows.start - rowBuf);
  const ve = Math.min(numRows - 1, visibleRows.end + rowBuf);
  const vStart = visibleCols ? Math.max(0, visibleCols.start) : -1;
  const vEnd = visibleCols ? visibleCols.end : Infinity;
  // '-' placeholders in the template row keep it column-aligned with the
  // read lane's inserted bases (GenePad renders the same dashes in the
  // reference row). Each slot cell belongs to its own stream row, so a wide
  // insertion block scatters its dashes across rows just like its bases.
  const dashByRow = new Map();
  if (insReserve.size > 0) {
    for (const [pos, n] of insReserve) {
      const cell0 = streamOf(pos) - n;
      for (let k = 0; k < n; k++) {
        const si = cell0 + k;
        const row = Math.floor(si / visCpl);
        if (row < vs || row > ve) continue;
        if (!dashByRow.has(row)) dashByRow.set(row, []);
        const vis = si % visCpl;
        if (vis < vStart || vis > vEnd) continue;
        dashByRow.get(row).push(vis);
      }
    }
  }
  const rows = [];
  for (let r = vs; r <= ve; r++) {
    const count = rowCounts[r];
    const rowStart = rowStarts[r];
    let c0 = 0;
    let c1 = count - 1;
    if (visibleCols && colFromVis && count > 0) {
      c0 = Math.min(colFromVis(vStart, r), count);
      c1 = Math.min(colFromVis(vEnd, r), count - 1);
    }
    const chunk = c1 >= c0 && count > 0 ? cleanSeq.substring(rowStart + c0, rowStart + c1 + 1) : '';
    const dashes = dashByRow.get(r) || [];
    if (!chunk && !dashes.length) continue;
    const sy = getSeqY(r);
    // Contiguous visual runs (split at insertion slots), one tspan per run —
    // the per-character x list keeps every glyph centred on its cell. Long
    // runs (continuous mode) are chunked so no tspan carries tens of
    // thousands of coordinates.
    let cc = 0;
    const tspans = [];
    const hasColors = textColors && textColors.length > 0;
    for (const [visStart, runLen] of colRuns(c0, c1, r)) {
      for (let off = 0; off < runLen; off += 200) {
        const n = Math.min(200, runLen - off);
        if (hasColors) {
          // Split the block at color boundaries; each piece is its own run.
          for (const piece of splitByTextColor(rowStart + c0 + cc, n, textColors)) {
            const text = chunk.slice(cc + piece.off, cc + piece.off + piece.len);
            tspans.push(
              <MonoRun
                key={visStart + off + piece.off}
                visStart={visStart + off + piece.off}
                text={text}
                fill={resolveTextColor(piece.color, darkMode, highContrastTextColors)}
              />,
            );
          }
        } else {
          const text = chunk.slice(cc, cc + n);
          tspans.push(
            <MonoRun
              key={visStart + off}
              visStart={visStart + off}
              text={text}
              fill={DEFAULT_TEXT_FILL}
            />,
          );
        }
        cc += n;
      }
    }
    rows.push(
      <text
        key={r}
        y={sy}
        fontFamily={monoFont}
        fontSize="14px"
        fontWeight="bold"
        style={{ userSelect: 'none', cursor: 'text' }}
      >
        {tspans}
        {dashes.map((vis) => (
          <tspan
            key={`ins-${vis}`}
            className="ins-dash"
            x={getX(vis) + cw / 2}
            textAnchor="middle"
            fill="var(--editor-faint)"
            fillOpacity={0.7}
          >
            -
          </tspan>
        ))}
      </text>,
    );
  }
  return rows;
});

export default SeqBgLayer;
