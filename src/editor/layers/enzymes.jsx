import React from 'react';
import { cw, bgColor, monoFont, complement, enzymeActiveBlue } from '../../editorConstants';
import { DS_RULER_Y, DS_TICK_HALF } from './DsLayers';
import { isIISEnzyme, splitEnzName } from '../seqUtils';

export function renderEnzymeLines({ enzymeLayout, enzymeLinesPath, lp }) {
  if (!enzymeLayout.length) return null;
  return (
    <g>
      <path
        d={enzymeLinesPath}
        fill="none"
        stroke="var(--editor-foreground)"
        strokeWidth="1"
        shapeRendering="crispEdges"
        style={{ pointerEvents: 'none' }}
      />
      {enzymeLayout
        .filter((l) => l.isUnique)
        .map((l) => (
          <line
            key={`u-${l.id}`}
            x1={l.cutX}
            x2={l.cutX}
            y1={l.yTop}
            y2={l.sy - lp.enzLineGap}
            stroke="var(--editor-foreground)"
            strokeWidth="1"
            shapeRendering="crispEdges"
            style={{ pointerEvents: 'none' }}
          />
        ))}
    </g>
  );
}

export function renderEnzymeLabels({
  hoveredEnzyme,
  enzymeLayout,
  enzymes,
  selectedEnzymeIds,
  totalNameCounts,
  openEnzymeMenu,
  openEnzymeDetail,
  enzymeDragRef,
  isDraggingRef,
  setHoveredEnzyme,
  setSelStart,
  setSelEnd,
  setCursorIndex,
  setSelectedEnzymeIds,
  prepareEnzymeSelection,
  lastEnzymeSelRef,
  clearCursorTimer,
  setIsEnzymeSelection,
  cleanSeq,
  topology,
  setIsDragging,
  setIsEnzymeDragging,
}) {
  const hoveredName = hoveredEnzyme ? enzymeLayout.find((l) => l.id === hoveredEnzyme)?.name : null;
  return enzymeLayout.map((l) => {
    if (l.labelHidden) return null;
    const e = enzymes.find((x) => x.id === l.groupId);
    const isGray =
      e && (e.methylationBlocked || (e.methylationRequired && e.methylRequiredSources?.length));
    const isHoveredGroup = hoveredName != null && l.name === hoveredName;
    const isSelected = selectedEnzymeIds.includes(l.id);
    const isBlunt = e && e.cutType === 'blunt';
    const isIIS = isIISEnzyme(e);
    const showTwo = totalNameCounts.get(l.name) === 2;

    // Color: selected (dark blue) > hovered (blue) > type-specific > default
    let labelColor = 'var(--editor-foreground)';
    if (isGray) labelColor = 'var(--editor-faint)';
    else if (isSelected) labelColor = enzymeActiveBlue;
    else if (isHoveredGroup) labelColor = 'var(--enzyme-hover)';
    else if (isBlunt) labelColor = 'var(--enzyme-blunt)';
    else if (isIIS) labelColor = 'var(--enzyme-iis)';

    return (
      <g
        key={l.id}
        onContextMenu={(e) => openEnzymeMenu(e, l)}
        onDoubleClick={(e) => openEnzymeDetail(e, l)}
        onMouseEnter={() => {
          if (enzymeDragRef.current?.active) {
            // Regular enzyme can't drag to cut-twice enzyme
            const srcEnz = enzymes.find((x) => x.id === enzymeDragRef.current.startEnzymeId);
            if (srcEnz && !(srcEnz.cutPairs?.length > 1) && e?.cutPairs?.length > 1) return;
            // During drag: update selection between start and target
            enzymeDragRef.current.hoveredId = l.id;
            enzymeDragRef.current.didDrag = true;
            setHoveredEnzyme(l.id);
            const startIdx = enzymeDragRef.current.startCutIdx;
            const targetIdx = l.topCutIndex;
            if (targetIdx !== startIdx) {
              const s = Math.min(startIdx, targetIdx);
              const e = Math.max(startIdx, targetIdx) - 1;
              if (s <= e) {
                setSelStart(s);
                setSelEnd(e);
                setCursorIndex(null);
              }
              setSelectedEnzymeIds([enzymeDragRef.current.entryId, l.id]);
              enzymeDragRef.current.backToStart = false;
            } else {
              const rs = enzymeDragRef.current.recStart;
              const re = enzymeDragRef.current.recEnd;
              if (rs != null && re != null) {
                setSelStart(rs);
                setSelEnd(re);
              }
              setSelectedEnzymeIds([l.id]);
              enzymeDragRef.current.backToStart = true;
            }
          } else if (!isDraggingRef.current) {
            setHoveredEnzyme(l.id);
          }
        }}
        onMouseLeave={() => {
          if (enzymeDragRef.current?.active && enzymeDragRef.current.hoveredId === l.id) {
            enzymeDragRef.current.hoveredId = null;
          }
          setHoveredEnzyme(null);
        }}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          e.preventDefault();
          prepareEnzymeSelection();
          const enzyme = enzymes.find((x) => x.id === l.groupId);
          if (!enzyme) return;
          const pairs = enzyme.cutPairs || [
            { topCutIndex: enzyme.cutIndex, botCutIndex: enzyme.botCutIndex },
          ];
          const isCutTwice = pairs.length > 1;
          const cutIdx = l.topCutIndex;

          // Shift+click: extend from previous enzyme selection
          if (
            e.shiftKey &&
            lastEnzymeSelRef.current &&
            lastEnzymeSelRef.current.cutIdx !== cutIdx
          ) {
            const prevCutIdx = lastEnzymeSelRef.current.cutIdx;
            const prevEntryId = lastEnzymeSelRef.current.entryId;
            const s = Math.min(prevCutIdx, cutIdx);
            const ed = Math.max(prevCutIdx, cutIdx) - 1;
            if (s <= ed) {
              setSelStart(s);
              setSelEnd(ed);
              setCursorIndex(null);
              setIsEnzymeSelection(true);
              setSelectedEnzymeIds(prevEntryId ? [prevEntryId, l.id] : [l.id]);
              setHoveredEnzyme(null);
              clearCursorTimer();
              lastEnzymeSelRef.current = {
                enzymeId: l.groupId,
                cutIdx,
                name: l.name,
                entryId: l.id,
              };
            }
            return;
          }

          // Cut-twice enzyme: directly select between two cut positions, close tooltip
          if (isCutTwice) {
            const otherPair = pairs[l.pairIndex === 0 ? 1 : 0];
            const cut1 = cutIdx;
            const cut2 = otherPair.topCutIndex;
            const s = Math.min(cut1, cut2);
            const ed = Math.max(cut1, cut2) - 1;
            const otherEntryId = `${l.groupId}_p${l.pairIndex === 0 ? 1 : 0}`;
            setSelStart(s);
            setSelEnd(ed);
            setCursorIndex(null);
            setIsEnzymeSelection(true);
            setSelectedEnzymeIds([l.id, otherEntryId]);
            setHoveredEnzyme(null);
            clearCursorTimer();
            lastEnzymeSelRef.current = {
              enzymeId: l.groupId,
              cutIdx,
              name: l.name,
              entryId: l.id,
            };
            return;
          }

          // Start enzyme drag — immediately select the recognition site.
          // Sites wrapping the origin of a circular sequence (recEnd beyond
          // the sequence length) fall back to the display window. For
          // circular molecules wrap the coords into [0, tlen) so
          // selStart > selEnd expresses the cross-origin selection
          // (mirrors the tooltip path).
          const tlen = cleanSeq.length;
          const recWraps = enzyme.recStart == null || enzyme.recEnd >= tlen;
          let recSelStart = recWraps ? enzyme.displayStart : enzyme.recStart;
          let recSelEnd = recWraps ? enzyme.displayEnd : enzyme.recEnd;
          if (recWraps && topology === 'circular' && tlen > 0) {
            recSelStart = ((recSelStart % tlen) + tlen) % tlen;
            recSelEnd = ((recSelEnd % tlen) + tlen) % tlen;
          }
          setSelStart(recSelStart);
          setSelEnd(recSelEnd);
          setCursorIndex(null);
          enzymeDragRef.current = {
            active: true,
            startEnzymeId: l.groupId,
            startName: l.name,
            startCutIdx: cutIdx,
            recStart: recSelStart,
            recEnd: recSelEnd,
            didDrag: false,
            backToStart: false,
            hoveredId: l.id,
            entryId: l.id,
          };
          isDraggingRef.current = true;
          setIsDragging(true);
          setIsEnzymeDragging(true);
          setIsEnzymeSelection(true);
          setSelectedEnzymeIds([l.id]);
          setHoveredEnzyme(l.id);
          clearCursorTimer();
        }}
        style={{ cursor: 'pointer' }}
      >
        <rect
          x={l.cutX + 3}
          y={l.yTop - 10}
          width={l.enzW + (showTwo ? 10 : 2)}
          height={18}
          fill="transparent"
        />
        {(() => {
          const enzText = {
            x: l.cutX + 6,
            y: l.yTop + 5,
            fontSize: '14px',
            fontFamily: monoFont,
            fontWeight: l.isUnique ? '700' : '350',
            style: { pointerEvents: 'none', fontFeatureSettings: l.fontFeatureSettings },
          };
          const nameContent = (() => {
            const s = splitEnzName(l.name);
            return s.normal
              ? [
                  <tspan key="i" fontStyle="italic">
                    {s.italic}
                  </tspan>,
                  <tspan key="n">{s.normal}</tspan>,
                ]
              : l.name;
          })();
          const content = showTwo
            ? [
                ...(Array.isArray(nameContent) ? nameContent : [nameContent]),
                <tspan key="two" fontSize="12" dy="-2">
                  ²
                </tspan>,
              ]
            : nameContent;
          return (
            <>
              <text
                {...enzText}
                fill="none"
                stroke={bgColor}
                strokeWidth="5"
                strokeLinejoin="round"
                strokeLinecap="round"
              >
                {content}
              </text>
              <text {...enzText} fill={labelColor} stroke="none">
                {content}
              </text>
            </>
          );
        })()}
      </g>
    );
  });
}

export function renderEnzymeOverlay({
  hoveredEnzyme,
  enzymeLayout,
  selectedEnzymeIds,
  enzymes,
  totalNameCounts,
  isEnzymeSelection,
}) {
  // Collect enzyme names to render lines for (from hover or selected ids)
  const namesToRender = new Set();
  if (hoveredEnzyme) {
    const entry = enzymeLayout.find((l) => l.id === hoveredEnzyme);
    if (entry) namesToRender.add(entry.name);
  }
  for (const id of selectedEnzymeIds) {
    const entry = enzymeLayout.find((l) => l.id === id);
    if (entry) namesToRender.add(entry.name);
  }
  if (namesToRender.size === 0) return null;

  // Compute hover text content (only for hovered enzyme)
  let hoverTextContent = null;
  if (hoveredEnzyme) {
    const hoveredEntry = enzymeLayout.find((l) => l.id === hoveredEnzyme);
    if (hoveredEntry) {
      // Methylation state is per-site: look up the hovered site by id, not
      // the first entry sharing the enzyme name.
      const e = enzymes.find((x) => x.id === hoveredEntry.groupId);
      if (e) {
        const isGray =
          e.methylationBlocked || (e.methylationRequired && e.methylRequiredSources?.length);
        const isSelOv = selectedEnzymeIds.includes(hoveredEntry.id);
        const ovColor = isGray
          ? 'var(--editor-faint)'
          : isSelOv
            ? enzymeActiveBlue
            : 'var(--enzyme-hover)';
        const showTwoOv = totalNameCounts.get(hoveredEntry.name) === 2;
        const ovNameContent = (() => {
          const s = splitEnzName(e.name);
          const parts = s.normal
            ? [
                <tspan key="i" fontStyle="italic">
                  {s.italic}
                </tspan>,
                <tspan key="n">{s.normal}</tspan>,
              ]
            : [e.name];
          if (showTwoOv)
            parts.push(
              <tspan key="two" fontSize="12" dy="-2">
                ²
              </tspan>,
            );
          return parts;
        })();
        const methParts = [];
        if (e.methylationBlocked && e.methylationSources?.length) {
          methParts.push('[' + e.methylationSources.join('/') + ' Blocked]');
        }
        if (e.methylationRequired && e.methylRequiredSources?.length) {
          methParts.push('[' + e.methylRequiredSources.join('/') + ' Required]');
        }
        const methText = methParts.length ? '  ' + methParts.join(' ') : '';
        hoverTextContent = { hoveredEntry, ovColor, ovNameContent, methText };
      }
    }
  }

  return (
    <g style={{ pointerEvents: 'none' }}>
      {/* Render lines for each enzyme name */}
      {[...namesToRender].map((name) => {
        const hoveredName = hoveredEnzyme
          ? enzymeLayout.find((l) => l.id === hoveredEnzyme)?.name
          : null;
        let nameEntries = enzymeLayout.filter((l) => l.name === name);
        // In selection mode, only filter non-hovered entries (selected + hovered lines both show)
        if (isEnzymeSelection && name !== hoveredName) {
          nameEntries = nameEntries.filter((l) => selectedEnzymeIds.includes(l.id));
        }
        return nameEntries.map((l) => {
          // Methylation state is per-site: each line takes its own entry's state.
          const e = enzymes.find((x) => x.id === l.groupId);
          if (!e) return null;
          const isGray =
            e.methylationBlocked || (e.methylationRequired && e.methylRequiredSources?.length);
          const isSel = selectedEnzymeIds.includes(l.id);
          const lineColor = isGray
            ? 'var(--editor-faint)'
            : isSel
              ? enzymeActiveBlue
              : 'var(--enzyme-hover)';
          return (
            <React.Fragment key={`ov-${l.id}`}>
              <line
                x1={l.cutX}
                x2={l.cutX}
                y1={l.yTop}
                y2={l.sy + 5}
                stroke={bgColor}
                strokeWidth="4"
                strokeLinecap="square"
              />
              <line
                x1={l.cutX}
                x2={l.cutX}
                y1={l.yTop}
                y2={l.sy + 5}
                stroke={lineColor}
                strokeWidth={e.isUnique ? '2' : '1'}
                shapeRendering="crispEdges"
              />
            </React.Fragment>
          );
        });
      })}
      {/* Hover text */}
      {hoverTextContent && (
        <React.Fragment>
          <text
            x={hoverTextContent.hoveredEntry.cutX + 6}
            y={hoverTextContent.hoveredEntry.yTop + 5}
            fill="none"
            stroke={bgColor}
            strokeWidth="5"
            strokeLinejoin="round"
            strokeLinecap="round"
            fontSize="14px"
            fontFamily={monoFont}
            fontWeight={hoverTextContent.hoveredEntry.isUnique ? '700' : '350'}
            style={{
              fontFeatureSettings: hoverTextContent.hoveredEntry.fontFeatureSettings,
            }}
          >
            {hoverTextContent.ovNameContent}
            {hoverTextContent.methText}
          </text>
          <text
            x={hoverTextContent.hoveredEntry.cutX + 6}
            y={hoverTextContent.hoveredEntry.yTop + 5}
            fill={hoverTextContent.ovColor}
            stroke="none"
            fontSize="14px"
            fontFamily={monoFont}
            fontWeight={hoverTextContent.hoveredEntry.isUnique ? '700' : '350'}
            style={{
              fontFeatureSettings: hoverTextContent.hoveredEntry.fontFeatureSettings,
            }}
          >
            {hoverTextContent.ovNameContent}
            {hoverTextContent.methText}
          </text>
        </React.Fragment>
      )}
    </g>
  );
}

export function renderTooltips({
  hoveredEnzyme,
  isEnzymeDragging,
  enzymeLayout,
  enzymes,
  cleanSeq,
  // Double-strand view: bottom baseline of the editor's complement row; the
  // tooltip's complement text drops to it (default 16 keeps the packed look).
  dsBottomY = 0,
}) {
  if (!hoveredEnzyme || isEnzymeDragging) return null;
  const hoveredEntry = enzymeLayout.find((l) => l.id === hoveredEnzyme);
  if (!hoveredEntry) return null;
  const e = enzymes.find((x) => x.id === hoveredEntry.groupId);
  if (!e || e.displayStart === undefined) return null;
  const isGray = e.methylationBlocked || (e.methylationRequired && e.methylRequiredSources?.length);
  const ttColor = isGray
    ? 'var(--editor-faint)'
    : isEnzymeDragging
      ? enzymeActiveBlue
      : 'var(--enzyme-hover)';

  const tlen = cleanSeq.length;
  const dispLen = e.displayEnd - e.displayStart + 1;
  const sw = e.isUnique ? '2' : '1';
  const pad = 6;
  // Box height from glyph geometry: tooltip text is uppercase bases (no
  // descender), so glyph top = cap height ≈ 0.7fs above the baseline and glyph
  // bottom sits on the baseline. Top margin = 19 - 0.7*14 (box top sy-19 to
  // the top row's cap top); the bottom edge sits the same margin below the
  // complement row's baseline.
  const ttH = dsBottomY ? 19 + dsBottomY + (19 - 14 * 0.7) : 44;
  const cutPairs = e.cutPairs || [{ topCutIndex: e.cutIndex, botCutIndex: e.botCutIndex }];
  // Circular display window may wrap the origin (displayEnd >= tlen).
  const sub =
    e.displayEnd < tlen
      ? cleanSeq.substring(e.displayStart, e.displayEnd + 1)
      : Array.from({ length: dispLen }, (_, i) => cleanSeq[(e.displayStart + i) % tlen]).join('');
  const comp = sub.split('').map(complement).join('');
  const pattern = e.recSeqPattern || '';
  const recOffset = e.recStart - e.displayStart;
  const recLen = e.recEnd - e.recStart + 1;
  // Position relative to displayStart, in window coordinates (handles wrap).
  const relPos = (idx) => (((idx - e.displayStart) % tlen) + tlen) % tlen;
  const isRecBold = (i) => {
    if (i < recOffset || i >= recOffset + recLen) return false;
    const pi = i - recOffset;
    return pi < pattern.length && pattern[pi] !== 'N' && pattern[pi] !== 'n';
  };

  const groupEntries = enzymeLayout.filter((l) => l.groupId === hoveredEntry.groupId);

  return (
    <g style={{ pointerEvents: 'none' }}>
      {groupEntries.map((entry) => {
        const sy = entry.sy;
        const ttY = sy - 19;
        const hp = cutPairs[entry.pairIndex] || cutPairs[0];
        const charsBeforeCut = relPos(hp.topCutIndex);
        const baseX = entry.cutX - charsBeforeCut * cw;
        const leftX = baseX - pad;
        const ttW = dispLen * cw + pad * 2;

        // Double-strand view: run the horizontal segment on the ruler line
        // itself and extend the drop past the complement row's baseline.
        const hY = dsBottomY > 0 ? sy + DS_RULER_Y : sy + 3;
        const endY = dsBottomY > 0 ? sy + dsBottomY + 4 : sy + 19;
        const polyEntries = cutPairs.map((cp, i) => {
          const tGapX = baseX + relPos(cp.topCutIndex) * cw;
          const bGapX = baseX + relPos(cp.botCutIndex) * cw;
          const isLocal = i === entry.pairIndex;
          // In-box portion, re-stroked with the tooltip background color as a
          // casing so the connector cuts cleanly through text and ticks. The
          // round cap's radius must stay inside the box — starting the casing
          // half a width below the top edge keeps the cap from whiting out
          // the border and the line segment above it.
          const caseW = Number(sw) + 5;
          return {
            tGapX,
            bGapX,
            isLocal,
            caseW,
            path: [
              `M ${tGapX} ${ttY - 2}`,
              `L ${tGapX} ${hY}`,
              `L ${bGapX} ${hY}`,
              `L ${bGapX} ${endY}`,
            ].join(' '),
            casingPath: [
              `M ${tGapX} ${ttY + caseW / 2}`,
              `L ${tGapX} ${hY}`,
              `L ${bGapX} ${hY}`,
              `L ${bGapX} ${endY}`,
            ].join(' '),
          };
        });

        const uniqueGapXs = [...new Set(polyEntries.map((pe) => pe.tGapX))].sort((a, b) => a - b);
        const gapHalfW = 4;
        const r = 8;
        let borderD = `M ${leftX + r} ${ttY}`;
        let curX = leftX + r;
        for (const gx of uniqueGapXs) {
          if (gx - gapHalfW > curX) {
            borderD += ` L ${gx - gapHalfW} ${ttY}`;
          }
          borderD += ` M ${gx + gapHalfW} ${ttY}`;
          curX = gx + gapHalfW;
        }
        if (curX < leftX + ttW - r) {
          borderD += ` L ${leftX + ttW - r} ${ttY}`;
        }
        borderD += ` A ${r} ${r} 0 0 1 ${leftX + ttW} ${ttY + r}`;
        borderD += ` L ${leftX + ttW} ${ttY + ttH - r}`;
        borderD += ` A ${r} ${r} 0 0 1 ${leftX + ttW - r} ${ttY + ttH}`;
        borderD += ` L ${leftX + r} ${ttY + ttH}`;
        borderD += ` A ${r} ${r} 0 0 1 ${leftX} ${ttY + ttH - r}`;
        borderD += ` L ${leftX} ${ttY + r}`;
        borderD += ` A ${r} ${r} 0 0 1 ${leftX + r} ${ttY}`;

        return (
          <g key={`tt-${entry.id}`}>
            <rect
              x={leftX}
              y={ttY}
              width={ttW}
              height={ttH}
              rx={8}
              fill="var(--editor-tooltip)"
              stroke="none"
            />
            <path
              d={borderD}
              fill="none"
              stroke={ttColor}
              strokeWidth={sw}
              strokeLinejoin="round"
            />
            {/* Double-strand view: the white box would otherwise hide the
                row's ruler; re-draw it inside the box so the tooltip reads
                like the editor row it covers. Drawn before the connector
                polylines so their horizontal run (on the ruler line) paints
                over it. */}
            {dsBottomY > 0 && (
              <g stroke="var(--editor-line)" strokeWidth="1.5" fill="none">
                <line x1={leftX} x2={leftX + ttW} y1={sy + DS_RULER_Y} y2={sy + DS_RULER_Y} />
                <path
                  d={Array.from({ length: dispLen }, (_, i) => {
                    const tx = baseX + i * cw + cw / 2;
                    return `M ${tx} ${sy + DS_RULER_Y - DS_TICK_HALF} v ${DS_TICK_HALF * 2}`;
                  }).join(' ')}
                />
              </g>
            )}
            {polyEntries.map((pe, i) => (
              <path
                key={`case-${i}`}
                d={pe.casingPath}
                fill="none"
                stroke="var(--editor-tooltip)"
                strokeWidth={pe.caseW}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ))}
            {polyEntries.map((pe, i) => (
              <path
                key={`poly-${i}`}
                d={pe.path}
                fill="none"
                stroke={ttColor}
                strokeWidth={sw}
                strokeLinejoin="round"
                strokeLinecap="round"
                shapeRendering="crispEdges"
              />
            ))}
            <text y={sy} fontFamily={monoFont} fontSize="14px">
              {sub.split('').map((c, i) => {
                const bold = isRecBold(i);
                return (
                  <tspan
                    key={i}
                    x={baseX + i * cw + cw / 2}
                    textAnchor="middle"
                    fontWeight={bold ? '700' : '200'}
                    fill={bold ? 'var(--editor-foreground)' : 'var(--editor-faint)'}
                  >
                    {c}
                  </tspan>
                );
              })}
            </text>
            <text y={sy + (dsBottomY || 16)} fontFamily={monoFont} fontSize="14px">
              {comp.split('').map((c, i) => {
                const bold = isRecBold(i);
                return (
                  <tspan
                    key={i}
                    x={baseX + i * cw + cw / 2}
                    textAnchor="middle"
                    fontWeight={bold ? '700' : '200'}
                    fill={bold ? 'var(--editor-foreground)' : 'var(--editor-faint)'}
                  >
                    {c}
                  </tspan>
                );
              })}
            </text>
          </g>
        );
      })}
    </g>
  );
}
