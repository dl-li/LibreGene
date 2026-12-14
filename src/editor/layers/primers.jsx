import { cw, bgColor, monoFont, springAnim, getX } from '../../editorConstants';
import { safePrimerColor } from '../seqUtils';
import { resolveShiftClickPrimer } from '../primerSelection';

export function renderPrimers({
  visiblePrimers,
  hoveredPrimer,
  alwaysExpandPrimers,
  sp,
  rowStarts,
  rowCounts,
  openPrimerMenu,
  getSeqY,
  revPrimerFeatOffsets,
  alignLaneInfo,
  ALIGN_FEAT_GAP,
  lp,
  primerTracks,
  pp,
  colVis,
  selectedPrimerIds,
  selectedPrimerSiteKeys,
  selectionMode,
  isPrimerDragging,
  primerDimActive,
  primerDragRef,
  setSelStart,
  setSelEnd,
  setCursorIndex,
  setIsEnzymeSelection,
  setSelectedEnzymeIds,
  lastEnzymeSelRef,
  setTranslationSel,
  translationDragRef,
  setIsTranslationDragging,
  setSelectionMode,
  setSelectedPrimerIds,
  setSelectedPrimerSiteKeys,
  setIsPrimerDragging,
  isPrimerDraggingRef,
  setHoveredPrimer,
  primerDimTimerRef,
  clearCursorTimer,
  setPrimerDimActive,
  setCreatePrimerSeq,
  setPrimerAlignmentPrimer,
  enrichedPrimers,
  isDraggingRef,
  topology,
}) {
  if (!visiblePrimers.length) return null;
  return visiblePrimers.map((p) => {
    const isFwd = p.isFwd;
    const isHovered = hoveredPrimer === p.id;
    const misLen = p.mismatchStr?.length || 0;
    const hasMis = misLen > 0;
    const pColor = safePrimerColor(p.color);
    const segs = (p.matchSegs || [{ start: p.matchStart, end: p.matchEnd }]).flatMap((m) =>
      sp(m.start, m.end),
    );
    if (p.renderCols) {
      for (const seg of segs) {
        const lo = rowStarts[seg.row] + seg.colStart;
        const hi = rowStarts[seg.row] + seg.colEnd;
        seg.renderCols = p.renderCols.filter((rc) => rc.templateCol >= lo && rc.templateCol <= hi);
      }
    }
    const tailSeg = isFwd ? segs[0] : segs[segs.length - 1];
    const arrowSeg = isFwd ? segs[segs.length - 1] : segs[0];
    // Same defence as the alignment lane: overlapping match segments in a
    // stored model must not repeat a React key.
    let segIdx = -1;

    let drawMisLen = misLen,
      showMisDots = false;
    if (hasMis) {
      if (isFwd) {
        const max = tailSeg.colStart + 5;
        if (misLen > max) {
          drawMisLen = max;
          showMisDots = true;
        }
      } else {
        const max = rowCounts[tailSeg.row] - 1 - tailSeg.colEnd + 5;
        if (misLen > max) {
          drawMisLen = max;
          showMisDots = true;
        }
      }
    }

    return (
      <g key={p.renderKey || p.id} onContextMenu={(e) => openPrimerMenu(e, p)}>
        {segs.map((seg) => {
          const isTail = seg === tailSeg,
            isArrow = seg === arrowSeg;
          const sy = getSeqY(seg.row);
          const renderKey = p.renderKey || p.id;
          const featOff =
            (isFwd ? 0 : (revPrimerFeatOffsets[renderKey] || {})[seg.row] || 0) +
            (isFwd
              ? 0
              : alignLaneInfo.chromBelow[seg.row] +
                (alignLaneInfo.counts[seg.row] > 0
                  ? alignLaneInfo.counts[seg.row] * lp.featTrackHeight + ALIGN_FEAT_GAP
                  : 0));
          const trackOff = ((primerTracks[renderKey] || {})[seg.row] || 0) * pp.trackGap + featOff;
          const matchY =
            (isFwd ? sy - pp.fwdMatchY : sy + pp.revMatchY) + (isFwd ? -trackOff : trackOff);
          const misY = matchY + (isFwd ? -pp.misYDelta : pp.misYDelta);
          const x1 = getX(colVis(seg.colStart, seg.row)),
            x2 = getX(colVis(seg.colEnd, seg.row));

          // Build per-column path points from renderCols
          let pts = [];
          let edge3x,
            edge5x,
            arrowTipY = matchY;
          // Connection points sit at the left/right quarter of each character
          // cell; the segment between a cell's two quarters is always flat.
          const Q1 = cw / 4,
            Q3 = (3 * cw) / 4;
          const hasRenderCols = seg.renderCols && seg.renderCols.length > 0;
          if (hasRenderCols) {
            // Per-column zigzag path
            const cols = isFwd ? seg.renderCols : [...seg.renderCols].reverse();
            const firstCol = cols[0],
              lastCol = cols[cols.length - 1];
            edge5x = isFwd
              ? getX(colVis(firstCol.templateCol - rowStarts[seg.row], seg.row)) // fwd: left edge of leftmost
              : getX(colVis(firstCol.templateCol - rowStarts[seg.row], seg.row)) + cw; // rev: right edge
            edge3x = isFwd
              ? getX(colVis(lastCol.templateCol - rowStarts[seg.row], seg.row)) + cw // fwd: right edge
              : getX(colVis(lastCol.templateCol - rowStarts[seg.row], seg.row)); // rev: left edge
            // 5' tail
            if (isTail && hasMis && drawMisLen > 0) {
              if (isFwd) pts.push([x1 - drawMisLen * cw, misY], [x1 - Q1, misY]);
              else pts.push([x2 + (drawMisLen + 1) * cw, misY], [x2 + cw + Q1, misY]);
            } else {
              pts.push([edge5x, firstCol.kind === 'match' ? matchY : misY]);
            }
            for (const rc of cols) {
              const cx = getX(colVis(rc.templateCol - rowStarts[seg.row], seg.row));
              const cy = rc.kind === 'match' ? matchY : misY;
              if (isFwd) pts.push([cx + Q1, cy], [cx + Q3, cy]);
              else pts.push([cx + Q3, cy], [cx + Q1, cy]);
            }
            pts.push([edge3x, lastCol.kind === 'match' ? matchY : misY]);
            arrowTipY = lastCol.kind === 'match' ? matchY : misY;
          } else {
            // Fallback: straight line
            if (isTail && hasMis && drawMisLen > 0) {
              if (isFwd) pts.push([x1 - drawMisLen * cw, misY], [x1 - Q1, misY]);
              else pts.push([x2 + (drawMisLen + 1) * cw, misY], [x2 + cw + Q1, misY]);
            }
            if (isFwd) pts.push([x1 + Q1, matchY], [x2 + cw, matchY]);
            else pts.push([x2 + cw, matchY], [x1, matchY]);
          }
          if (pts.length < 2) return null;

          const selectionIndex = selectedPrimerIds.findIndex(
            (id, index) =>
              id === p.id &&
              (!selectedPrimerSiteKeys[index] || selectedPrimerSiteKeys[index] === renderKey),
          );
          const isSelectedPrimer =
            selectionIndex >= 0 && (selectionMode === 'primer' || selectionMode === 'amplimer');
          const isExpanded = alwaysExpandPrimers || isHovered || isSelectedPrimer;
          const isDimDuringDrag =
            isPrimerDragging &&
            primerDimActive &&
            !isSelectedPrimer &&
            p.isFwd === primerDragRef.current?.startFwd;

          const pathStr = `M ${pts.map((p) => `${p[0]} ${p[1]}`).join(' L ')}`;
          const expD = isFwd ? -1 : 1;
          const curExp = isExpanded ? pp.hoverExpand : 0;
          const last = pts[pts.length - 1];
          const hoverPath =
            pathStr +
            ` L ${last[0]} ${last[1] + expD * curExp} ` +
            [...pts]
              .reverse()
              .map((p) => `L ${p[0]} ${p[1] + expD * curExp}`)
              .join(' ') +
            ' Z';

          // Hit area tracks the visible band (hoverPath), not just the line.
          const hitMinX = Math.min(...pts.map((p) => p[0]));
          const hitMaxX = Math.max(...pts.map((p) => p[0]));
          const lineMinY = Math.min(...pts.map((p) => p[1]));
          const lineMaxY = Math.max(...pts.map((p) => p[1]));
          const bandTop = lineMinY + Math.min(0, expD * curExp);
          const bandBottom = lineMaxY + Math.max(0, expD * curExp);
          const hitH = Math.max(bandBottom - bandTop + 4, 10);
          const hitY = (bandTop + bandBottom) / 2 - hitH / 2;

          const arrowBaseX = hasRenderCols ? edge3x : isFwd ? x2 + cw : x1;
          const arrowPath = isArrow
            ? `M ${arrowBaseX} ${arrowTipY} L ${isFwd ? arrowBaseX - pp.arrowHeadLen : arrowBaseX + pp.arrowHeadLen} ${arrowTipY + expD * pp.arrowHeadHeight}`
            : '';

          const visMis = hasMis && drawMisLen > 0 ? p.mismatchStr.slice(misLen - drawMisLen) : '';
          // Always-expand: the label rides at the (raised) selected position so
          // it clears the permanently expanded band.
          const labelOff =
            isSelectedPrimer || alwaysExpandPrimers
              ? isFwd
                ? -pp.fwdSelLabelLift
                : pp.revSelLabelLift
              : 0;

          return (
            <g
              key={`${seg.row}-${seg.colStart}-${++segIdx}`}
              opacity={isDimDuringDrag ? 0.2 : undefined}
              style={isDimDuringDrag ? { pointerEvents: 'none' } : undefined}
            >
              <path
                d={hoverPath}
                fill={isSelectedPrimer ? pColor : bgColor}
                style={{ transition: springAnim }}
              />
              {!isSelectedPrimer && (
                <path
                  d={hoverPath}
                  fill={pColor}
                  fillOpacity={0.1}
                  style={{ transition: springAnim }}
                />
              )}
              {/* Always-expand: hover cue is a thin outline around the already
                  expanded band instead of the expansion itself. */}
              {alwaysExpandPrimers && isHovered && !isSelectedPrimer && (
                <path
                  d={hoverPath}
                  fill="none"
                  stroke={pColor}
                  strokeWidth={1.5}
                  style={{ pointerEvents: 'none' }}
                />
              )}

              <text
                fill={isSelectedPrimer ? bgColor : pColor}
                fontSize="14px"
                fontFamily={monoFont}
                fontWeight="bold"
                style={{
                  opacity: isExpanded ? 1 : 0,
                  transition: 'opacity 0.2s ease-in-out',
                  pointerEvents: 'none',
                }}
              >
                {/* 5' tail */}
                {isTail && hasMis && drawMisLen > 0 && (
                  <>
                    {showMisDots && (
                      <tspan
                        x={isFwd ? x1 - (drawMisLen + 1.5) * cw : x2 + (drawMisLen + 2.5) * cw}
                        y={misY + (isFwd ? -pp.fwdBaseTextY : pp.revBaseTextY)}
                        textAnchor="middle"
                      >
                        ···
                      </tspan>
                    )}
                    {visMis.split('').map((c, k) => (
                      <tspan
                        key={`mis-${k}`}
                        x={
                          (isFwd ? x1 - (drawMisLen - k) * cw : x2 + (drawMisLen - k) * cw) + cw / 2
                        }
                        y={misY + (isFwd ? -pp.fwdBaseTextY : pp.revBaseTextY)}
                        textAnchor="middle"
                      >
                        {c}
                      </tspan>
                    ))}
                  </>
                )}
                {/* Per-column alignment rendering */}
                {seg.renderCols &&
                  seg.renderCols.map((rc) => {
                    const isOffset = rc.kind !== 'match';
                    const y =
                      (isOffset ? misY : matchY) + (isFwd ? -pp.fwdBaseTextY : pp.revBaseTextY);
                    const x = getX(colVis(rc.templateCol - rowStarts[seg.row], seg.row)) + cw / 2;
                    const isGap = rc.kind === 'gap';
                    const isInsDot = rc.kind === 'insDot';
                    return (
                      <tspan
                        key={`aln-${rc.templateCol}`}
                        x={x}
                        y={y}
                        textAnchor="middle"
                        fill={isGap || isInsDot ? 'var(--editor-faint)' : undefined}
                        fontWeight={isGap ? '200' : undefined}
                      >
                        {rc.primerBase}
                      </tspan>
                    );
                  })}
                {/* 3' tail */}
                {isArrow &&
                  p.threePrimeTail &&
                  (() => {
                    const tail3 = p.threePrimeTail;
                    const tailLen = tail3.length;
                    return tail3.split('').map((c, k) => (
                      <tspan
                        key={`3t-${k}`}
                        x={(isFwd ? x2 + (k + 1) * cw : x1 - (tailLen - k) * cw) + cw / 2}
                        y={misY + (isFwd ? -pp.fwdBaseTextY : pp.revBaseTextY)}
                        textAnchor="middle"
                      >
                        {c}
                      </tspan>
                    ));
                  })()}
              </text>

              <path
                d={pathStr}
                fill="none"
                stroke={bgColor}
                strokeWidth="6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {isArrow && (
                <path
                  d={arrowPath}
                  fill="none"
                  stroke={bgColor}
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              <path d={pathStr} fill="none" stroke={pColor} strokeWidth="2.5" />
              {isArrow && (
                <path
                  d={arrowPath}
                  fill="none"
                  stroke={pColor}
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              )}

              <text
                x={pts[0][0]}
                y={pts[0][1] + (isFwd ? -pp.fwdLabelY : pp.revLabelY) + labelOff}
                fontSize="12px"
                fontFamily="TeX Gyre Heros"
                fontWeight="600"
                fontStyle="italic"
                textAnchor={isFwd ? 'start' : 'end'}
                fill="none"
                stroke={bgColor}
                strokeWidth="5"
                strokeLinejoin="round"
                strokeLinecap="round"
                style={{
                  opacity: !alwaysExpandPrimers && isHovered && !isSelectedPrimer ? 0 : 1,
                  transition: springAnim,
                  pointerEvents: 'none',
                }}
              >
                {p.name}
              </text>
              <text
                x={pts[0][0]}
                y={pts[0][1] + (isFwd ? -pp.fwdLabelY : pp.revLabelY) + labelOff}
                fontSize="12px"
                fontFamily="TeX Gyre Heros"
                fontWeight="600"
                fontStyle="italic"
                textAnchor={isFwd ? 'start' : 'end'}
                fill={pColor}
                stroke="none"
                style={{
                  opacity: !alwaysExpandPrimers && isHovered && !isSelectedPrimer ? 0 : 1,
                  transition: springAnim,
                  pointerEvents: 'none',
                }}
              >
                {p.name}
              </text>

              <rect
                x={hitMinX - 2}
                y={hitY}
                width={hitMaxX - hitMinX + 4}
                height={hitH}
                fill="transparent"
                onMouseDown={(e) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  e.preventDefault();
                  // Clear all other selections
                  setSelStart(null);
                  setSelEnd(null);
                  setCursorIndex(null);
                  setIsEnzymeSelection(false);
                  setSelectedEnzymeIds([]);
                  lastEnzymeSelRef.current = null;
                  setTranslationSel(null);
                  translationDragRef.current = null;
                  setIsTranslationDragging(false);
                  clearCursorTimer();
                  if (e.shiftKey) {
                    if (primerDimTimerRef.current) {
                      clearTimeout(primerDimTimerRef.current);
                      primerDimTimerRef.current = null;
                    }
                    setPrimerDimActive(false);
                    setIsPrimerDragging(false);
                    isPrimerDraggingRef.current = false;
                    primerDragRef.current = null;
                    const next = resolveShiftClickPrimer({
                      clickedPrimer: p,
                      enrichedPrimers,
                      selectionMode,
                      selectedPrimerIds,
                      selectedPrimerSiteKeys,
                      topology,
                    });
                    setSelectionMode(next.selectionMode);
                    setSelectedPrimerIds(next.selectedPrimerIds);
                    setSelectedPrimerSiteKeys(next.selectedPrimerSiteKeys);
                    setHoveredPrimer(p.id);
                    return;
                  }
                  // Start primer drag
                  setSelectionMode('primer');
                  setSelectedPrimerIds([p.id]);
                  setSelectedPrimerSiteKeys([renderKey]);
                  setIsPrimerDragging(true);
                  isPrimerDraggingRef.current = true;
                  setHoveredPrimer(p.id);
                  primerDragRef.current = {
                    startPrimerId: p.id,
                    startPrimerSiteKey: renderKey,
                    startFwd: p.isFwd,
                    didDrag: false,
                    hoveredPrimerId: p.id,
                    hoveredPrimerSiteKey: renderKey,
                  };
                  // Delay dimming other primers by 500ms to prevent flash on click
                  if (primerDimTimerRef.current) clearTimeout(primerDimTimerRef.current);
                  primerDimTimerRef.current = setTimeout(() => setPrimerDimActive(true), 500);
                }}
                onMouseEnter={() => {
                  if (isPrimerDraggingRef.current) {
                    if (primerDragRef.current) {
                      primerDragRef.current.hoveredPrimerId = p.id;
                      primerDragRef.current.hoveredPrimerSiteKey = p.renderKey || p.id;
                    }
                    setHoveredPrimer(p.id);
                    return;
                  }
                  if (isDraggingRef.current) return;
                  setHoveredPrimer(p.id);
                }}
                onMouseLeave={() => setHoveredPrimer(null)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  // Prevent drag activation on double-click
                  setPrimerDimActive(false);
                  if (primerDimTimerRef.current) clearTimeout(primerDimTimerRef.current);
                  setCreatePrimerSeq(null); // clear create mode
                  setPrimerAlignmentPrimer(enrichedPrimers.find((ep) => ep.id === p.id) || null);
                }}
                className="cursor-pointer"
              />
            </g>
          );
        })}
      </g>
    );
  });
}
