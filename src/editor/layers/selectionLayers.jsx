import React from 'react';
import {
  cw,
  bgColor,
  monoFont,
  getX,
  measureWidth,
  amplimerGreen,
  complement,
  rangeLen,
  rangeLocString1based,
} from '../../editorConstants';
import { amplimerSelectionRanges, translationSelectionBases } from '../rulerSelection';
import {
  SEARCH_HIGHLIGHT_COLOR,
  SEARCH_STRAND_BAR_HEIGHT,
  strandHighlightBoxes,
} from './SearchHighlightLayer';
import { DS_RULER_Y } from './DsLayers';

// Read-only selection-state render layers. Each is React.memo'd and takes
// only the state/derived values its body reads.

export const CursorLayer = React.memo(function CursorLayer({
  cursorIndex,
  visible = true,
  hasSelection,
  isDragging,
  selectionMode,
  currentSelColor,
  rowOf,
  colOfAbs,
  numRows,
  getSeqY,
  rowAbove,
  rowBelow,
}) {
  if (cursorIndex === null || !visible) return null;
  if (hasSelection && !isDragging) return null;
  if (selectionMode !== 'text' && selectionMode !== 'none') return null;
  const row = rowOf(cursorIndex);
  const x = getX(colOfAbs(cursorIndex));
  const sy = getSeqY(row);
  const topY = sy - rowAbove[row];
  const botY = row === numRows - 1 ? sy + rowBelow[row] + 24 : getSeqY(row + 1) - rowAbove[row + 1];
  return (
    <g style={{ pointerEvents: 'none' }}>
      <line x1={x} x2={x} y1={topY} y2={botY} stroke={bgColor} strokeWidth="3" />
      <line x1={x} x2={x} y1={topY} y2={botY} stroke={currentSelColor} strokeWidth="1.5" />
    </g>
  );
});

export const DesignPickedLayer = React.memo(function DesignPickedLayer({
  designPick,
  getSeqY,
  sp,
  colRuns,
}) {
  if (!designPick || designPick.segments.length === 0) return null;
  return (
    <g style={{ pointerEvents: 'none' }}>
      {designPick.segments.flatMap((picked, i) =>
        sp(picked.start, picked.end).flatMap((seg) =>
          colRuns(seg.colStart, seg.colEnd, seg.row).map(([visStart, len]) => (
            <rect
              key={`pickedbg-${i}-${seg.row}-${seg.colStart}-${visStart}`}
              x={getX(visStart)}
              y={getSeqY(seg.row) - 19}
              width={len * cw}
              height={28}
              fill="var(--primary)"
              fillOpacity={0.25}
              rx="1"
            />
          )),
        ),
      )}
    </g>
  );
});

export const SelectionLayer = React.memo(function SelectionLayer({
  hasSelection,
  selectionMode,
  isEnzymeSelection,
  selStart,
  selEnd,
  selectionSegments,
  getSeqY,
  sp,
  currentSelColor,
  colRuns,
  // Bottom baseline of the complement row in double-strand mode (0 = off).
  // The highlight then ends one top-margin (19 - cap height 0.7fs, uppercase
  // bases have no descender) below it, matching the enzyme tooltip's padding.
  dsBottomY = 0,
  selectionStrand = null,
  negativeStrandLine = false,
  bottomSelectionRange = null,
}) {
  if (!hasSelection || (selectionMode !== 'text' && !isEnzymeSelection)) return null;
  const ranges = selectionSegments || [{ start: selStart, end: selEnd }];
  const bottomRanges = bottomSelectionRange ? [bottomSelectionRange] : ranges;
  const splitStrands = dsBottomY > 0 && !!bottomSelectionRange;
  const strand = selectionStrand;
  const connectStrands = splitStrands && strand !== '+' && strand !== '-';
  const renderSegments = (segments, boxStrand) =>
    segments
      .flatMap(({ start, end }) => sp(start, end))
      .flatMap((seg) => {
        const sy = getSeqY(seg.row);
        let boxes;
        if (connectStrands) {
          const fullBox = strandHighlightBoxes(sy, dsBottomY, null)[0];
          const joinY = sy + DS_RULER_Y;
          const topHeight = joinY - fullBox.y;
          const bottomHeight = Number((fullBox.height - topHeight).toFixed(3));
          boxes =
            boxStrand === '+'
              ? [{ y: fullBox.y, height: topHeight }]
              : [{ y: joinY, height: bottomHeight }];
        } else {
          boxes = strandHighlightBoxes(sy, dsBottomY, splitStrands ? boxStrand : strand);
        }
        return colRuns(seg.colStart, seg.colEnd, seg.row).flatMap(([visStart, len]) => {
          const x = getX(visStart);
          const width = len * cw;
          const items = boxes.map((box, bi) => (
            <rect
              key={`selbg-${boxStrand}-${seg.row}-${seg.colStart}-${visStart}-${bi}`}
              x={x}
              y={box.y}
              width={width}
              height={box.height}
              fill={currentSelColor}
              rx="1"
            />
          ));
          if (!dsBottomY && strand === '-') {
            if (negativeStrandLine) {
              const lineProps = {
                x1: x,
                x2: x + width,
                y1: sy - 19,
                y2: sy - 19,
                fill: 'none',
                strokeLinecap: 'butt',
              };
              items.push(
                <line
                  key={`selbar-case-${seg.row}-${seg.colStart}-${visStart}`}
                  {...lineProps}
                  stroke={bgColor}
                  strokeWidth="6"
                />,
                <line
                  key={`selbar-top-${seg.row}-${seg.colStart}-${visStart}`}
                  {...lineProps}
                  stroke={currentSelColor}
                  strokeWidth="2.5"
                />,
              );
            } else {
              items.push(
                <rect
                  key={`selbar-top-${seg.row}-${seg.colStart}-${visStart}`}
                  x={x}
                  y={sy - 19}
                  width={width}
                  height={SEARCH_STRAND_BAR_HEIGHT}
                  fill={SEARCH_HIGHLIGHT_COLOR}
                  rx="1"
                />,
              );
            }
          }
          return items;
        });
      });
  return (
    <g style={{ pointerEvents: 'none' }}>
      {renderSegments(splitStrands && strand === '-' ? [] : ranges, '+')}
      {splitStrands && strand !== '+' && renderSegments(bottomRanges, '-')}
    </g>
  );
});

// Selection overlay: only renders selected characters in white (grouped by row)
export const SeqSelLayer = React.memo(function SeqSelLayer({
  hasSelection,
  selectionMode,
  isEnzymeSelection,
  selStart,
  selEnd,
  selectionSegments,
  cleanSeq,
  getSeqY,
  sp,
  rowStarts,
  colVis,
  colRuns,
  currentSelColor,
  // Bottom-strand baseline offset (0 = double-strand block off): selected
  // bottom-strand characters get the same white overlay.
  bottomY = 0,
  selectionStrand = null,
  complementNegativeStrand = false,
  bottomSelectionRange = null,
}) {
  if (!hasSelection || (selectionMode !== 'text' && !isEnzymeSelection)) return null;
  const ranges = selectionSegments || [{ start: selStart, end: selEnd }];
  const bottomRanges = bottomSelectionRange ? [bottomSelectionRange] : ranges;
  const groupByRow = (items) => {
    const byRow = {};
    for (const { start, end } of items) {
      for (const seg of sp(start, end)) {
        (byRow[seg.row] || (byRow[seg.row] = [])).push(seg);
      }
    }
    return byRow;
  };
  const byRow = groupByRow(ranges);
  const bottomByRow = bottomSelectionRange ? groupByRow(bottomRanges) : byRow;
  const rows = new Set([...Object.keys(byRow), ...Object.keys(bottomByRow)]);
  return [...rows].map((rowStr) => {
    const row = parseInt(rowStr, 10);
    const sy = getSeqY(row);
    const rowStart = rowStarts[row];
    const selText = (y, comp, rowSegs) => {
      const masks = [];
      for (const seg of rowSegs) {
        for (const [visStart, len] of colRuns(seg.colStart, seg.colEnd, row)) {
          masks.push(
            <rect
              key={`selmask-${row}-${seg.colStart}-${visStart}`}
              x={getX(visStart)}
              y={y - 13}
              width={len * cw}
              height={17}
              fill={currentSelColor}
            />,
          );
        }
      }
      return [
        ...masks,
        <text
          key={`seltxt-${row}-${comp ? 'comp' : 'plain'}`}
          y={y}
          fontFamily={monoFont}
          fontSize="14px"
          fontWeight="bold"
          style={{ userSelect: 'none', pointerEvents: 'none' }}
        >
          {rowSegs
            .map((seg) => {
              const chars = cleanSeq
                .substring(rowStart + seg.colStart, rowStart + seg.colEnd + 1)
                .split('');
              return chars.map((c, i) => (
                <tspan
                  key={`${seg.colStart + i}`}
                  x={getX(colVis(seg.colStart + i, row)) + cw / 2}
                  textAnchor="middle"
                  fill={bgColor}
                >
                  {comp ? complement(c) : c}
                </tspan>
              ));
            })
            .flat()}
        </text>,
      ];
    };
    const strand = bottomY > 0 ? selectionStrand : null;
    const topComplement = bottomY === 0 && complementNegativeStrand && selectionStrand === '-';
    const showTop = strand !== '-' && byRow[rowStr];
    const showBottom = bottomY > 0 && strand !== '+' && bottomByRow[rowStr];
    return (
      <g key={`sel-${row}`}>
        {showTop && selText(sy, topComplement, byRow[rowStr])}
        {showBottom && selText(sy + bottomY, true, bottomByRow[rowStr])}
      </g>
    );
  });
});

// --- translation (codon) selection render ---
export const TranslationSelectionLayer = React.memo(function TranslationSelectionLayer({
  selectionMode,
  translationSel,
  cdsFeatureData,
  cleanSeq,
  currentSelColor,
  rowOf,
  rowStarts,
  getSeqY,
  colRuns,
  colVis,
  dsBottomY = 0,
  selectionStrand = null,
  complementNegativeStrand = false,
}) {
  if (
    selectionMode !== 'translation' ||
    !translationSel ||
    !cdsFeatureData[translationSel.featureId]
  ) {
    return null;
  }
  const selectedBases = translationSelectionBases(translationSel, cdsFeatureData);
  if (!selectedBases.size) return null;

  const byRow = {};
  for (const pos of selectedBases) {
    const row = rowOf(pos);
    const col = pos - rowStarts[row];
    (byRow[row] || (byRow[row] = [])).push(col);
  }

  const narrowStrand =
    dsBottomY > 0 && (selectionStrand === '+' || selectionStrand === '-') ? selectionStrand : null;
  const topComplement = dsBottomY === 0 && complementNegativeStrand && selectionStrand === '-';
  const height = dsBottomY ? 19 + dsBottomY + (19 - 14 * 0.7) : 28;
  const rects = [];
  const texts = [];
  for (const [rowStr, cols] of Object.entries(byRow)) {
    const row = parseInt(rowStr, 10);
    const sy = getSeqY(row);
    const rowStart = rowStarts[row];
    cols.sort((a, b) => a - b);

    const flush = (cs, ce) => {
      const boxes = narrowStrand
        ? strandHighlightBoxes(sy, dsBottomY, narrowStrand)
        : [{ y: sy - 19, height }];
      for (const [visStart, len] of colRuns(cs, ce, row)) {
        for (const [bi, box] of boxes.entries()) {
          rects.push(
            <rect
              key={`trselbg-${row}-${cs}-${visStart}-${bi}`}
              x={getX(visStart)}
              y={box.y}
              width={len * cw}
              height={box.height}
              fill={currentSelColor}
              rx="1"
            />,
          );
        }
        if (!dsBottomY && selectionStrand === '-') {
          const lineProps = {
            x1: getX(visStart),
            x2: getX(visStart) + len * cw,
            y1: sy - 19,
            y2: sy - 19,
            strokeLinecap: 'butt',
          };
          rects.push(
            <line
              key={`trselbar-case-${row}-${cs}-${visStart}`}
              {...lineProps}
              stroke={bgColor}
              strokeWidth="6"
            />,
            <line
              key={`trselbar-top-${row}-${cs}-${visStart}`}
              {...lineProps}
              stroke={currentSelColor}
              strokeWidth="2.5"
            />,
          );
        }
      }
      const chars = cleanSeq.substring(rowStart + cs, rowStart + ce + 1).split('');
      const renderText = (y, comp) => (
        <text
          key={`trseltxt-${row}-${cs}-${comp ? 'bottom' : 'top'}`}
          y={y}
          fontFamily={monoFont}
          fontSize="14px"
          fontWeight="bold"
          style={{ userSelect: 'none', pointerEvents: 'none' }}
        >
          {chars.map((c, i) => (
            <tspan
              key={i}
              x={getX(colVis(cs + i, row)) + cw / 2}
              textAnchor="middle"
              fill={bgColor}
            >
              {comp ? complement(c) : c}
            </tspan>
          ))}
        </text>
      );
      if (narrowStrand !== '-') texts.push(renderText(sy, topComplement));
      if (dsBottomY > 0 && narrowStrand !== '+') texts.push(renderText(sy + dsBottomY, true));
    };

    let segStart = cols[0];
    let prev = cols[0];
    for (let i = 1; i < cols.length; i++) {
      if (cols[i] === prev + 1) {
        prev = cols[i];
      } else {
        flush(segStart, prev);
        segStart = prev = cols[i];
      }
    }
    flush(segStart, prev);
  }

  return (
    <g style={{ pointerEvents: 'none' }}>
      {rects}
      {texts}
    </g>
  );
});

// --- amplimer intervening region (deep green) ---
// Rendered after SeqBg + SeqSel so white text overrides dark text
export const AmplimerRegionLayer = React.memo(function AmplimerRegionLayer({
  selectionMode,
  selectedPrimerIds,
  selectedPrimerSiteKeys,
  enrichedPrimers,
  cleanSeq,
  topology,
  getSeqY,
  sp,
  rowStarts,
  colVis,
  colRuns,
  dsBottomY = 0,
}) {
  if (selectionMode !== 'amplimer' || selectedPrimerIds.length !== 2) return null;
  const ranges = amplimerSelectionRanges({
    selectedPrimerIds,
    selectedPrimerSiteKeys,
    enrichedPrimers,
    cleanSeq,
    topology,
  });
  const allSegs = ranges.flatMap(({ start, end }) => sp(start, end));
  if (!allSegs.length) return null;
  const height = dsBottomY ? 19 + dsBottomY + (19 - 14 * 0.7) : 28;

  return (
    <g style={{ pointerEvents: 'none' }}>
      {allSegs.map((seg) =>
        colRuns(seg.colStart, seg.colEnd, seg.row).map(([visStart, len]) => (
          <rect
            key={`amp-${seg.row}-${seg.colStart}-${visStart}`}
            x={getX(visStart)}
            y={getSeqY(seg.row) - 19}
            width={len * cw}
            height={height}
            fill={amplimerGreen}
            rx="1"
          />
        )),
      )}
      {allSegs.map((seg) => {
        const sy = getSeqY(seg.row);
        const rowStart = rowStarts[seg.row];
        const chars = cleanSeq
          .substring(rowStart + seg.colStart, rowStart + seg.colEnd + 1)
          .split('');
        const renderText = (y, comp) => (
          <text
            y={y}
            fontFamily={monoFont}
            fontSize="14px"
            fontWeight="bold"
            style={{ userSelect: 'none', pointerEvents: 'none' }}
          >
            {chars.map((c, i) => (
              <tspan
                key={i}
                x={getX(colVis(seg.colStart + i, seg.row)) + cw / 2}
                textAnchor="middle"
                fill={bgColor}
              >
                {comp ? complement(c) : c}
              </tspan>
            ))}
          </text>
        );
        return (
          <g key={`amp-txt-${seg.row}-${seg.colStart}`}>
            {renderText(sy, false)}
            {dsBottomY > 0 && renderText(sy + dsBottomY, true)}
          </g>
        );
      })}
    </g>
  );
});

// Selection location and length (+ Tm while dragging) following the cursor column
export const SelectionInfoLayer = React.memo(function SelectionInfoLayer({
  isDragging,
  hasSelection,
  cursorIndex,
  selectionMode,
  selStart,
  selEnd,
  currentSelColor,
  selectionTm,
  seqUnit,
  seqLength,
  isDna,
  rowOf,
  colOfAbs,
  numRows,
  getSeqY,
  rowAbove,
  rowBelow,
}) {
  if (!isDragging || !hasSelection || cursorIndex === null) return null;
  if (selectionMode !== 'text') return null;
  const len = rangeLen(selStart, selEnd, seqLength);
  const locationLabel = rangeLocString1based(selStart, selEnd, seqLength);
  const tm = selectionTm;
  const showTm = tm !== null && tm >= 40 && tm <= 75;
  const row = rowOf(cursorIndex);
  const sy = getSeqY(row);
  const botY = row === numRows - 1 ? sy + rowBelow[row] + 24 : getSeqY(row + 1) - rowAbove[row + 1];
  const x = getX(colOfAbs(cursorIndex));
  const fontSize = '11px';
  const fontStr = `600 ${fontSize} ${monoFont}`;
  let label = `${len} ${seqUnit}`;
  if (isDna && showTm) label += `, ${Math.round(tm)}°C`;
  const tw = measureWidth(label, fontStr);
  const locationWidth = measureWidth(locationLabel, fontStr);
  return (
    <g style={{ pointerEvents: 'none' }}>
      <text
        dominantBaseline="text-after-edge"
        x={x - 8 - locationWidth}
        y={botY - 14}
        fontFamily={monoFont}
        fontSize={fontSize}
        fontWeight="600"
        fill={currentSelColor}
        stroke={bgColor}
        strokeWidth="2.5"
        strokeLinejoin="round"
        paintOrder="stroke"
        style={{ userSelect: 'none', whiteSpace: 'nowrap' }}
      >
        {locationLabel}
      </text>
      <text
        dominantBaseline="text-after-edge"
        x={x - 8 - tw}
        y={botY}
        fontFamily={monoFont}
        fontSize={fontSize}
        fontWeight="600"
        fill={currentSelColor}
        stroke={bgColor}
        strokeWidth="2.5"
        strokeLinejoin="round"
        paintOrder="stroke"
        style={{ userSelect: 'none', whiteSpace: 'nowrap' }}
      >
        {label}
      </text>
    </g>
  );
});

export const HoverIndexLayer = React.memo(function HoverIndexLayer({
  hoveredIndex,
  hoveredPrimer,
  isDragging,
  isTranslationDragging,
  rowOf,
  colOfAbs,
  getSeqY,
}) {
  if (hoveredIndex === null || hoveredPrimer != null || isDragging || isTranslationDragging)
    return null;
  const row = rowOf(hoveredIndex);
  const sy = getSeqY(row);
  return (
    <g style={{ pointerEvents: 'none' }}>
      <text
        x={getX(colOfAbs(hoveredIndex)) + cw / 2}
        y={sy - 22}
        fontFamily={monoFont}
        fontSize="9px"
        fontWeight="600"
        fill="var(--editor-faint)"
        stroke={bgColor}
        strokeWidth="2"
        strokeLinejoin="round"
        paintOrder="stroke"
        textAnchor="middle"
        style={{ pointerEvents: 'none', userSelect: 'none' }}
      >
        {hoveredIndex + 1}
      </text>
    </g>
  );
});
