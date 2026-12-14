import React from 'react';
import { cw, getX } from '../../editorConstants';

export const SEARCH_HIGHLIGHT_COLOR = 'var(--editor-search)';
export const SEARCH_STRAND_BAR_COLOR = 'var(--editor-search-strand)';
export const SEARCH_STRAND_BAR_HEIGHT = 2.5;
export const DS_STRAND_BOX_HEIGHT = 18;

// Vertical highlight box(es) for a sequence row. In double-strand mode
// (dsBottomY > 0), strand-specific matches hug their own strand and leave the
// middle ruler (sy + 10, ticks sy + 7..13) untouched; untyped matches fall
// back to a full double-strand block.
export function strandHighlightBoxes(sy, dsBottomY, strand) {
  if (!dsBottomY) return [{ y: sy - 19, height: 28 }];
  if (strand === '+') return [{ y: sy - 14, height: DS_STRAND_BOX_HEIGHT }];
  if (strand === '-') return [{ y: sy + dsBottomY - 13, height: DS_STRAND_BOX_HEIGHT }];
  if (strand === 'both') {
    return [
      { y: sy - 14, height: DS_STRAND_BOX_HEIGHT },
      { y: sy + dsBottomY - 13, height: DS_STRAND_BOX_HEIGHT },
    ];
  }
  return [{ y: sy - 19, height: 19 + dsBottomY + (19 - 14 * 0.7) }];
}

const SearchHighlightLayer = React.memo(function SearchHighlightLayer({
  matches,
  visibleRows,
  rowBuf,
  numRows,
  getSeqY,
  sp,
  colRuns,
  colFromVis,
  visibleCols,
  dsBottomY = 0,
}) {
  if (!matches.length) return null;
  const vs = Math.max(0, visibleRows.start - rowBuf);
  const ve = Math.min(numRows - 1, visibleRows.end + rowBuf);
  const vStart = visibleCols ? Math.max(0, visibleCols.start) : -1;
  const vEnd = visibleCols ? visibleCols.end : Infinity;
  const rects = [];

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const strand = match.strand || null;
    for (const seg of sp(match.start, match.end)) {
      if (seg.row < vs || seg.row > ve) continue;
      let c0 = seg.colStart;
      let c1 = seg.colEnd;
      if (visibleCols && colFromVis) {
        c0 = Math.max(c0, colFromVis(vStart, seg.row));
        c1 = Math.min(c1, colFromVis(vEnd, seg.row));
      }
      if (c1 < c0) continue;
      const sy = getSeqY(seg.row);
      const boxes = strandHighlightBoxes(sy, dsBottomY, strand);
      for (const [visStart, len] of colRuns(c0, c1, seg.row)) {
        const x = getX(visStart);
        const width = len * cw;
        for (let bi = 0; bi < boxes.length; bi++) {
          rects.push(
            <rect
              key={`search-${i}-${seg.row}-${c0}-${visStart}-${bi}`}
              x={x}
              y={boxes[bi].y}
              width={width}
              height={boxes[bi].height}
              fill={SEARCH_HIGHLIGHT_COLOR}
              rx="1"
            />,
          );
        }
        if (!dsBottomY && strand) {
          if (strand === '+' || strand === 'both') {
            rects.push(
              <rect
                key={`search-bar-top-${i}-${seg.row}-${c0}-${visStart}`}
                x={x}
                y={sy - 19}
                width={width}
                height={SEARCH_STRAND_BAR_HEIGHT}
                fill={SEARCH_STRAND_BAR_COLOR}
                rx="1"
              />,
            );
          }
          if (strand === '-' || strand === 'both') {
            rects.push(
              <rect
                key={`search-bar-bot-${i}-${seg.row}-${c0}-${visStart}`}
                x={x}
                y={sy + 9 - SEARCH_STRAND_BAR_HEIGHT}
                width={width}
                height={SEARCH_STRAND_BAR_HEIGHT}
                fill={SEARCH_STRAND_BAR_COLOR}
                rx="1"
              />,
            );
          }
        }
      }
    }
  }

  return <g style={{ pointerEvents: 'none' }}>{rects}</g>;
});

export default SearchHighlightLayer;
