import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { cw, startX } from '../editorConstants';
import {
  continuousVisibleColumnWindow,
  continuousWheelDelta,
  createScrollAxisScheduler,
} from './continuousScrolling';
import { enzymeLabelIntersectsWindow } from './enzymeGeometry';
import { editorCanvasColumns } from './fontScale';

// Horizontal virtualization buffer in stream cells (each side).
const COL_BUF = 16;
const VERTICAL_SCROLL_STEP = 48;
const CONTINUOUS_SCROLL_MARGIN = 60;
const WRAP_SCROLL_MARGIN = 40;

export function computeContinuousScrollLeft({
  x0,
  x1 = null,
  scrollLeft,
  viewportWidth,
  maxScrollLeft = Infinity,
  margin = CONTINUOUS_SCROLL_MARGIN,
  center = false,
}) {
  const clamp = (val) => Math.min(maxScrollLeft, Math.max(0, val));
  if (center) {
    const spanEnd = x1 != null && x1 > x0 ? x1 : x0;
    const matchWidth = spanEnd - x0;
    if (matchWidth >= viewportWidth - 2 * margin) {
      return clamp(x0 - margin);
    }
    return clamp((x0 + spanEnd) / 2 - viewportWidth / 2);
  }
  let nl = scrollLeft;
  if (x0 < scrollLeft + margin) nl = Math.max(0, x0 - margin);
  else if (x0 > scrollLeft + viewportWidth - margin) nl = x0 - viewportWidth + margin;
  return clamp(nl);
}

export function computeWrapScrollTop({
  rowTop,
  rowBottom,
  scrollTop,
  viewportHeight,
  maxScrollTop = Infinity,
  margin = WRAP_SCROLL_MARGIN,
  center = false,
}) {
  const clamp = (val) => Math.min(maxScrollTop, Math.max(0, val));
  if (center) {
    const rowHeight = rowBottom - rowTop;
    if (rowHeight >= viewportHeight - 2 * margin) {
      return clamp(rowTop - margin);
    }
    return clamp((rowTop + rowBottom) / 2 - viewportHeight / 2);
  }
  if (rowTop >= scrollTop && rowBottom <= scrollTop + viewportHeight) return scrollTop;
  return clamp(rowTop - margin);
}

// Scroll/viewport state: rAF-throttled scroll tracking, resize measurement and
// the layoutKey re-measure. Must be called before useTrackPacking (which
// consumes scrollY/viewportH). In continuous viewMode the editor container
// itself is the horizontal scroll host: scrollX/viewportW track its
// scrollLeft and feed the visibleCols window.
export default function useEditorViewport({
  scrollContainerRef,
  containerRef,
  setBaseCpl,
  layoutKey,
  viewMode,
  scale = 1,
}) {
  const continuous = viewMode === 'continuous';
  const [scrollY, setScrollY] = useState(0);
  const [viewportH, setViewportH] = useState(900);
  const [scrollX, setScrollX] = useState(0);
  const [viewportW, setViewportW] = useState(1200);
  const verticalScheduleRef = useRef(null);
  const horizontalScheduleRef = useRef(null);
  if (!verticalScheduleRef.current) {
    verticalScheduleRef.current = createScrollAxisScheduler((cb) => requestAnimationFrame(cb));
    horizontalScheduleRef.current = createScrollAxisScheduler((cb) => requestAnimationFrame(cb));
  }
  const liveScrollTopRef = useRef(0);
  const liveScrollLeftRef = useRef(0);
  const lastVisibleStartRef = useRef(-1);
  const lastVisibleEndRef = useRef(-1);
  const lastScrollYRef = useRef(-1);
  const numRowsRef = useRef(1);
  const avgRowPitchRef = useRef(60); // average row pitch, kept in sync at svgHeight

  // clientWidth includes the container's horizontal padding; baseCpl must fit
  // the inner content box. The label gutters (startX/endX) stay fixed in
  // screen pixels at every font scale, so only the cell grid scales.
  const measureCpl = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const cs = window.getComputedStyle(el);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    setBaseCpl(editorCanvasColumns({ clientWidth: el.clientWidth, padX, scale }));
    setViewportW(el.clientWidth ? el.clientWidth / scale : 1200);
  }, [containerRef, setBaseCpl, scale]);

  useEffect(() => {
    const scroller = scrollContainerRef?.current;
    const handleResize = () => {
      measureCpl();
      if (scroller) setViewportH(scroller.clientHeight / scale || 900);
    };
    const handleScroll = () => {
      liveScrollTopRef.current = (scroller ? scroller.scrollTop : window.scrollY) / scale;
      verticalScheduleRef.current(() => {
        const sy = (scroller ? scroller.scrollTop : window.scrollY) / scale;
        if (scroller) setViewportH(scroller.clientHeight / scale || 900);
        const nr = numRowsRef.current;
        const estRowH = avgRowPitchRef.current || 60;
        const buf = 8;
        const vh = (scroller ? scroller.clientHeight || 900 : window.innerHeight || 900) / scale;
        const estStart = Math.max(0, Math.floor(sy / estRowH) - buf - 1);
        const estEnd = Math.min(nr - 1, Math.floor((sy + vh) / estRowH) + buf + 1);
        const rangeChanged =
          estStart !== lastVisibleStartRef.current || estEnd !== lastVisibleEndRef.current;
        if (rangeChanged) {
          lastVisibleStartRef.current = estStart;
          lastVisibleEndRef.current = estEnd;
        }
        const nextY = Math.floor(sy / VERTICAL_SCROLL_STEP) * VERTICAL_SCROLL_STEP;
        if (rangeChanged || nextY !== lastScrollYRef.current) {
          lastScrollYRef.current = nextY;
          setScrollY(nextY);
        }
      });
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    const scrollTarget = scroller || window;
    scrollTarget.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('resize', handleResize);
      scrollTarget.removeEventListener('scroll', handleScroll);
    };
  }, [scrollContainerRef, measureCpl, scale]);

  // Horizontal tracking on the editor container (continuous mode only).
  useEffect(() => {
    const el = containerRef.current;
    if (!continuous || !el) return undefined;
    const handleScroll = () => {
      liveScrollLeftRef.current = el.scrollLeft / scale;
      horizontalScheduleRef.current(() => {
        // flushSync: the clamped feature labels derive their x from scrollX,
        // so the state must reach the DOM before this frame paints —
        // otherwise edge-pinned labels wobble by up to one column.
        flushSync(() => {
          setViewportW(el.clientWidth ? el.clientWidth / scale : 1200);
          setScrollX(el.scrollLeft / scale);
        });
      });
    };
    handleScroll();
    el.addEventListener('scroll', handleScroll, { passive: true });
    const ro = new ResizeObserver(handleScroll);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', handleScroll);
      ro.disconnect();
    };
  }, [continuous, containerRef, scale]);

  // Wheel → horizontal first: vertical-dominant wheel deltas scroll the row
  // sideways; the event is released (to native vertical scrolling) only at
  // the horizontal edges. Trackpad horizontal gestures and Shift+wheel stay
  // native.
  useEffect(() => {
    const el = containerRef.current;
    if (!continuous || !el) return undefined;
    const onWheel = (e) => {
      const delta = continuousWheelDelta({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        shiftKey: e.shiftKey,
        scrollLeft: el.scrollLeft,
        maxScrollLeft: Math.max(0, el.scrollWidth - el.clientWidth),
      });
      if (delta === null) return;
      e.preventDefault();
      el.scrollLeft += delta;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [continuous, containerRef]);

  // Recalculate layout when parent padding changes (e.g. sidebar pin)
  useEffect(() => {
    if (layoutKey === undefined) return;
    measureCpl();
    const scroller = scrollContainerRef?.current;
    if (scroller) setViewportH(scroller.clientHeight / scale || 900);
  }, [layoutKey, measureCpl, scrollContainerRef, scale]);

  // Changing the font scale resizes the SVG without changing its base-unit
  // geometry. Preserve the same sequence position by keeping the base-unit
  // scroll offset and converting it to the new pixel scale.
  const prevScaleRef = useRef(scale);
  useLayoutEffect(() => {
    const prevScale = prevScaleRef.current;
    if (prevScale === scale) return;
    prevScaleRef.current = scale;
    const scroller = scrollContainerRef?.current;
    const nextTop = liveScrollTopRef.current * scale;
    if (scroller) scroller.scrollTop = nextTop;
    else window.scrollTo(0, nextTop);
    setScrollY(liveScrollTopRef.current);
    if (continuous) {
      const el = containerRef?.current;
      if (el) {
        // scrollX is physical-px/scale; the sequence grid starts at
        // startX/scale in those coordinates, so keep the same grid position.
        const nextLeft = Math.max(
          0,
          liveScrollLeftRef.current + startX / scale - startX / prevScale,
        );
        el.scrollLeft = nextLeft * scale;
        liveScrollLeftRef.current = nextLeft;
        setScrollX(nextLeft);
      }
    }
    measureCpl();
    if (scroller) setViewportH(scroller.clientHeight / scale || 900);
  }, [scale, continuous, containerRef, scrollContainerRef, measureCpl, setScrollX, setScrollY]);

  // Visible stream-cell window (continuous mode; null in wrap mode).
  // Hold a stable object identity while start/end are unchanged: downstream
  // memos (visibleEnzymes/visiblePrimers/visibleFeatures/GC track/...) key on
  // this object, and scrollX churns every frame — a fresh object would
  // recompute all of them even when the window didn't actually move.
  const visibleColsRef = useRef(null);
  const visibleCols = useMemo(() => {
    if (!continuous) {
      visibleColsRef.current = null;
      return null;
    }
    const { start, end } = continuousVisibleColumnWindow({
      scrollX,
      viewportWidth: viewportW,
      startX: startX / scale,
      cellWidth: cw,
      buffer: COL_BUF,
    });
    const last = visibleColsRef.current;
    if (last && last.start === start && last.end === end) return last;
    const next = { start, end };
    visibleColsRef.current = next;
    return next;
  }, [continuous, scrollX, viewportW, scale]);

  return {
    scrollY,
    setScrollY,
    viewportH,
    scrollX,
    setScrollX,
    viewportW,
    liveScrollTopRef,
    liveScrollLeftRef,
    numRowsRef,
    avgRowPitchRef,
    visibleCols,
  };
}

// Coordinate mapping + scroll anchoring over the packed row layout. Must be
// called after useTrackPacking (consumes its rowY/rowAbove/rowBelow/rowStarts/
// rowCount/rowOf/visibleRows outputs).
export function useViewportMapping({
  ROW_BUF,
  viewMode,
  scrollContainerRef,
  containerRef,
  svgRef,
  scrollToSeqIndexRef,
  liveScrollTopRef,
  liveScrollLeftRef,
  setScrollY,
  setScrollX,
  viewportH,
  viewportW,
  scale = 1,
  rowY,
  rowAbove,
  rowBelow,
  rowStarts,
  rowCounts,
  rowOf,
  numRows,
  charsPerLine,
  colVis,
  colFromVis,
  streamOf,
  absFromStream,
  cleanSeq,
  visibleRows,
  visibleCols,
  enzymes,
  enrichedPrimers,
}) {
  const continuous = viewMode === 'continuous';
  const getSeqY = useCallback((row) => rowY[Math.min(row, rowY.length - 1)], [rowY]);

  // Scroll so the row containing `seqIndex` is inside the viewport
  const scrollToSeqIndex = useCallback(
    (seqIndex, { center = false, endIndex = null } = {}) => {
      if (seqIndex == null || !rowY.length) return;
      const row = Math.min(rowY.length - 1, rowOf(seqIndex));
      const scroller = scrollContainerRef?.current;
      const rowTop = rowY[row] - (rowAbove[row] || 0);
      const rowBottom = rowY[row] + (rowBelow[row] || 0);
      if (!continuous) {
        const st = liveScrollTopRef.current;
        const vh = scroller ? scroller.clientHeight / scale || viewportH : viewportH;
        const maxTop =
          scroller && scroller.scrollHeight > 0
            ? Math.max(0, scroller.scrollHeight / scale - vh)
            : Infinity;
        const newTop = computeWrapScrollTop({
          rowTop,
          rowBottom,
          scrollTop: st,
          viewportHeight: vh,
          maxScrollTop: maxTop,
          center,
        });
        if (newTop !== st) {
          if (scroller) scroller.scrollTop = newTop * scale;
          else window.scrollTo(0, newTop * scale);
          liveScrollTopRef.current = newTop;
          setScrollY(newTop);
        }
      }
      if (continuous) {
        const el = containerRef?.current;
        if (!el) return;
        // scrollX is physical-px/scale; the sequence grid starts at
        // startX/scale in those coordinates.
        const sequenceStart = startX / scale;
        const x0 = sequenceStart + colVis(seqIndex - rowStarts[row], row) * cw;
        const validEnd = endIndex != null && endIndex >= seqIndex ? endIndex : null;
        const x1 =
          validEnd != null
            ? sequenceStart + (colVis(validEnd - rowStarts[row], row) + 1) * cw
            : center
              ? x0 + cw
              : null;
        const sl = el.scrollLeft / scale;
        const vw = el.clientWidth / scale || viewportW;
        const maxLeft =
          el.scrollWidth > 0 ? Math.max(0, (el.scrollWidth - el.clientWidth) / scale) : Infinity;
        const nl = computeContinuousScrollLeft({
          x0,
          x1,
          scrollLeft: sl,
          viewportWidth: vw,
          maxScrollLeft: maxLeft,
          center,
        });
        if (nl !== sl) {
          el.scrollLeft = nl * scale;
          liveScrollLeftRef.current = nl;
          setScrollX(nl);
        }
      }
    },
    [
      rowY,
      rowAbove,
      rowBelow,
      rowOf,
      scrollContainerRef,
      containerRef,
      viewportH,
      viewportW,
      scale,
      continuous,
      colVis,
      rowStarts,
      liveScrollLeftRef,
      liveScrollTopRef,
      setScrollY,
      setScrollX,
    ],
  );
  scrollToSeqIndexRef.current = scrollToSeqIndex;

  // Keep the same sequence position in view when the layout changes (feature/
  // primer/enzyme toggles, resize, mode switch): wrap anchors the top row's
  // first template column, continuous anchors the left-edge stream position.
  const rowAnchorRef = useRef(null);
  useLayoutEffect(() => {
    const prev = rowAnchorRef.current;
    rowAnchorRef.current = { rowY, rowAbove, rowStarts, continuous, colVis, absFromStream };
    if (!prev || !rowY.length || !prev.rowY.length) return;
    const scroller = scrollContainerRef?.current;
    const sequenceStart = startX / scale;
    if (continuous) {
      const el = containerRef?.current;
      if (!el) return;
      // Use the last scroll-event value: after a shrink the DOM scrollLeft may
      // already be clamped to the new max, which would corrupt the anchor.
      const sl = liveScrollLeftRef.current;
      let abs;
      let delta;
      if (prev.continuous) {
        const vis = Math.max(0, (sl - sequenceStart) / cw);
        abs = prev.absFromStream(vis);
        delta = sl - (sequenceStart + prev.colVis(abs - prev.rowStarts[0], 0) * cw);
      } else {
        // Switching from wrap: anchor the row that held the viewport top.
        const st = liveScrollTopRef.current;
        let r = 0;
        for (let i = 0; i < prev.rowY.length; i++) {
          if (prev.rowY[i] - (prev.rowAbove[i] || 0) <= st) r = i;
          else break;
        }
        abs = prev.rowStarts[r];
        delta = 0;
        if (scroller) scroller.scrollTop = 0;
        liveScrollTopRef.current = 0;
        setScrollY(0);
      }
      const newLeft = Math.max(0, sequenceStart + colVis(abs - rowStarts[0], 0) * cw + delta);
      if (Math.abs(newLeft - sl) < 1) return;
      el.scrollLeft = newLeft * scale;
      liveScrollLeftRef.current = newLeft;
      setScrollX(newLeft);
      return;
    }
    // Use the last scroll-event value: after a shrink the DOM scrollTop may already
    // be clamped to the new max, which would corrupt the anchor row
    let st = liveScrollTopRef.current;
    let anchorAbs = null;
    if (prev.continuous) {
      // Switching from continuous: anchor the template column at the left edge.
      const sl = liveScrollLeftRef.current;
      anchorAbs = prev.absFromStream(Math.max(0, (sl - sequenceStart) / cw));
      st = 0;
    }
    // Anchor row: the row whose block (sequence line + space above) contains the viewport top
    let r = 0;
    for (let i = 0; i < prev.rowY.length; i++) {
      if (prev.rowY[i] - (prev.rowAbove[i] || 0) <= st) r = i;
      else break;
    }
    const delta = prev.continuous ? 0 : st - (prev.rowY[r] - (prev.rowAbove[r] || 0));
    // Anchor by the row's first template column so a changed row layout
    // (resize, insertion slots) restores to the same sequence position.
    const newR = Math.min(rowY.length - 1, rowOf(anchorAbs ?? prev.rowStarts[r]));
    const newTop = Math.max(0, rowY[newR] - (rowAbove[newR] || 0) + delta);
    if (Math.abs(newTop - st) < 1) return;
    if (scroller) scroller.scrollTop = newTop * scale;
    else window.scrollTo(0, newTop * scale);
    setScrollY(newTop);
  }, [
    rowY,
    rowAbove,
    rowStarts,
    rowOf,
    scrollContainerRef,
    containerRef,
    continuous,
    colVis,
    absFromStream,
    liveScrollLeftRef,
    liveScrollTopRef,
    setScrollX,
    setScrollY,
    scale,
  ]);

  // --- selection: coordinate conversion & event handlers ---
  // Row tops (getSeqY(r) - rowAbove[r]) increase monotonically, so the row
  // containing a given y can be found by binary search.
  const rowAtSvgY = useCallback(
    (y) => {
      let lo = 0,
        hi = numRows - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const top = getSeqY(mid) - rowAbove[mid];
        if (y < top) {
          hi = mid - 1;
          continue;
        }
        const bottom = mid < numRows - 1 ? getSeqY(mid + 1) - rowAbove[mid + 1] : Infinity;
        if (y < bottom) return mid;
        lo = mid + 1;
      }
      return -1;
    },
    [numRows, getSeqY, rowAbove],
  );

  const clientToSeqIndex = useCallback(
    (clientX, clientY) => {
      if (!svgRef.current) return null;
      const pt = svgRef.current.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const ctm = svgRef.current.getScreenCTM();
      if (!ctm) return null;
      const svgPt = pt.matrixTransform(ctm.inverse());
      const xRel = svgPt.x - startX;
      if (xRel < -cw / 2 || xRel > charsPerLine * cw + cw / 2) return null;
      const xInCell = ((xRel % cw) + cw) % cw;
      const colBase = Math.floor(xRel / cw);
      const side = xInCell < cw / 2 ? 0 : 1;
      const visCol = Math.max(0, Math.min(charsPerLine, colBase + side));
      // Content-based row boundaries: top of current row → top of next row
      // Row spacing already ensures a gap between row content areas
      const row = rowAtSvgY(svgPt.y);
      if (row < 0) return null;
      const col = colFromVis(visCol, row);
      const idx = rowStarts[row] + col;
      return Math.max(0, Math.min(cleanSeq.length, idx));
    },
    [charsPerLine, rowAtSvgY, cleanSeq, colFromVis, rowStarts, svgRef],
  );

  // Returns which character the pointer is over (0-based char index), not the insertion point
  const clientToCharIndex = useCallback(
    (clientX, clientY) => {
      if (!svgRef.current) return null;
      const pt = svgRef.current.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const ctm = svgRef.current.getScreenCTM();
      if (!ctm) return null;
      const svgPt = pt.matrixTransform(ctm.inverse());
      const xRel = svgPt.x - startX;
      if (xRel < -cw / 2 || xRel > charsPerLine * cw + cw / 2) return null;
      let vis = Math.floor(xRel / cw);
      if (xRel < 0) vis = 0;
      if (vis > charsPerLine) vis = charsPerLine - 1;
      const row = rowAtSvgY(svgPt.y);
      if (row < 0) return null;
      const col = Math.max(0, Math.min(rowCounts[row] - 1, colFromVis(vis, row)));
      const idx = rowStarts[row] + col;
      return Math.max(0, Math.min(cleanSeq.length - 1, idx));
    },
    [charsPerLine, rowAtSvgY, cleanSeq, colFromVis, rowStarts, svgRef, rowCounts],
  );

  // Filter enzymes to the visible row range (wrap) or stream-cell window
  // (continuous): labels beyond it would render thousands of px off-screen.
  const visibleEnzymes = useMemo(() => {
    if (!enzymes || !enzymes.length) return [];
    return enzymes.filter((e) => {
      const pairs = e.cutPairs || [{ topCutIndex: e.cutIndex, botCutIndex: e.botCutIndex }];
      return pairs.some((cp) => {
        if (continuous) {
          return enzymeLabelIntersectsWindow(cp.topCutIndex, visibleCols, streamOf);
        }
        const r = rowOf(cp.topCutIndex);
        return r >= visibleRows.start && r <= visibleRows.end;
      });
    });
  }, [enzymes, visibleRows, visibleCols, rowOf, streamOf, continuous]);

  // Virtualize primers: only render those overlapping the visible range
  const visiblePrimers = useMemo(() => {
    if (!enrichedPrimers.length) return [];
    if (continuous) {
      if (!visibleCols) return [];
      return enrichedPrimers.filter((p) => {
        if (p.matchStart === undefined || p.matchEnd === undefined) return false;
        const ml = p.mismatchStr?.length || 0;
        return (p.matchSegs || [{ start: p.matchStart, end: p.matchEnd }]).some((m) => {
          const s0 = streamOf(Math.max(0, m.start - ml));
          const s1 = streamOf(m.end);
          return !(s1 < visibleCols.start || s0 > visibleCols.end);
        });
      });
    }
    const vs = Math.max(0, visibleRows.start - ROW_BUF);
    const ve = Math.min(numRows - 1, visibleRows.end + ROW_BUF);
    return enrichedPrimers.filter((p) => {
      if (p.matchStart === undefined || p.matchEnd === undefined) return false;
      const ml = p.mismatchStr?.length || 0;
      const pad = Math.ceil(ml / charsPerLine);
      return (p.matchSegs || [{ start: p.matchStart, end: p.matchEnd }]).some((m) => {
        const sr = rowOf(m.start);
        const er = rowOf(m.end);
        return !(er < vs - pad || sr > ve + pad);
      });
    });
  }, [
    enrichedPrimers,
    visibleRows,
    visibleCols,
    numRows,
    rowOf,
    charsPerLine,
    streamOf,
    continuous,
    ROW_BUF,
  ]);

  return {
    getSeqY,
    scrollToSeqIndex,
    rowAtSvgY,
    clientToSeqIndex,
    clientToCharIndex,
    visibleEnzymes,
    visiblePrimers,
  };
}
