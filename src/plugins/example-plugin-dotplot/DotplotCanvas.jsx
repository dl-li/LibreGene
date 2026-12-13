import { useEffect, useRef, useState } from 'react';
import useDotplot from './useDotplot';
import { T, useTranslation } from './ui';
import { tickStep, MAX_DOTS, DEFAULT_VIEW, panView, zoomView } from './dotplot';

const MARGIN = { top: 64, right: 32, bottom: 32, left: 68 };
const TRACK_SIZE = 16;
const TRACK_GAP = 8;
const DIRECT_COLOR = 'rgba(22, 163, 74, 0.6)';
const REVCOMP_COLOR = 'rgba(147, 51, 234, 0.6)';

function geometry(canvas) {
  const cssW = canvas.clientWidth;
  const cssH = canvas.clientHeight;
  const availW = cssW - MARGIN.left - MARGIN.right;
  const availH = cssH - MARGIN.top - MARGIN.bottom;
  const side = Math.max(Math.min(availW, availH), 0);
  return {
    cssW,
    cssH,
    side,
    x0: MARGIN.left + (availW - side) / 2,
    y0: MARGIN.top + (availH - side) / 2,
  };
}

function resizeCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const width = Math.round(canvas.clientWidth * dpr);
  const height = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function featureColor(canvas, color) {
  if (!color) return '#60A5FA';
  if (!color.startsWith('var(')) return color;
  const name = color.slice(4, -1).split(',')[0].trim();
  return window.getComputedStyle(canvas).getPropertyValue(name).trim() || '#60A5FA';
}

function drawFeatureTracks(ctx, canvas, features, sequenceLength, plot, view) {
  const { x0, y0, side } = plot;
  const rightX = x0 + side + TRACK_GAP;
  const bottomY = y0 + side + TRACK_GAP;
  const style = window.getComputedStyle(canvas);
  ctx.globalAlpha = 1;
  ctx.fillStyle = style.getPropertyValue('--muted').trim() || '#e5e7eb';
  ctx.fillRect(rightX, y0, TRACK_SIZE, side);
  ctx.fillRect(x0, bottomY, side, TRACK_SIZE);

  const visibleLength = sequenceLength / view.zoom;
  const startX = view.panX * sequenceLength;
  const startY = view.panY * sequenceLength;
  const endX = startX + visibleLength;
  const endY = startY + visibleLength;

  for (const feature of features || []) {
    const segments = feature.segments?.length
      ? feature.segments
      : [{ start: feature.start, end: feature.end }];
    for (const segment of segments) {
      const ranges =
        segment.end >= segment.start
          ? [segment]
          : [
              { start: segment.start, end: sequenceLength - 1 },
              { start: 0, end: segment.end },
            ];
      ctx.fillStyle = featureColor(canvas, segment.color || feature.color);
      for (const range of ranges) {
        const start = Math.max(0, range.start);
        const end = Math.min(sequenceLength, range.end + 1);
        const x1 = Math.max(start, startX);
        const x2 = Math.min(end, endX);
        if (x2 > x1) {
          const px1 = x0 + ((x1 - startX) / visibleLength) * side;
          const px2 = x0 + ((x2 - startX) / visibleLength) * side;
          ctx.fillRect(
            px1,
            bottomY,
            Math.min(x0 + side - px1, Math.max(1.5, px2 - px1)),
            TRACK_SIZE,
          );
        }
        const y1 = Math.max(start, startY);
        const y2 = Math.min(end, endY);
        if (y2 > y1) {
          const py1 = y0 + ((y1 - startY) / visibleLength) * side;
          const py2 = y0 + ((y2 - startY) / visibleLength) * side;
          ctx.fillRect(
            rightX,
            py1,
            TRACK_SIZE,
            Math.min(y0 + side - py1, Math.max(1.5, py2 - py1)),
          );
        }
      }
    }
  }
}

function drawStatic(canvas, seq, axisLabel, features, result, view) {
  if (!canvas.clientWidth || !canvas.clientHeight) return;
  const ctx = resizeCanvas(canvas);
  const { cssW, cssH, side, x0, y0 } = geometry(canvas);
  const { direct, revcomp } = result;
  ctx.clearRect(0, 0, cssW, cssH);
  if (!side) return;

  const fg = window.getComputedStyle(canvas).color;
  const visibleLength = seq.length / view.zoom;
  const startX = view.panX * seq.length;
  const startY = view.panY * seq.length;
  const cw = Math.max(side / visibleLength, 1.5);
  const ch = cw;
  const drawDots = (points, color) => {
    ctx.fillStyle = color;
    for (let k = 0; k < points.length / 2; k++) {
      const x = x0 + ((points[k * 2] - startX) / visibleLength) * side;
      const y = y0 + ((points[k * 2 + 1] - startY) / visibleLength) * side;
      if (x + cw < x0 || x > x0 + side || y + ch < y0 || y > y0 + side) continue;
      ctx.fillRect(x, y, cw, ch);
    }
  };
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, side, side);
  ctx.clip();
  drawDots(direct, DIRECT_COLOR);
  drawDots(revcomp, REVCOMP_COLOR);
  ctx.restore();

  ctx.font = '11px system-ui, sans-serif';
  ctx.strokeStyle = fg;
  ctx.lineWidth = 1;
  ctx.strokeRect(x0 + 0.5, y0 + 0.5, side - 1, side - 1);
  const step = Math.max(1, tickStep(visibleLength));
  const firstTick = Math.max(step, Math.ceil(startX / step) * step);
  const endX = startX + visibleLength;
  const endY = startY + visibleLength;
  ctx.beginPath();
  for (let v = firstTick; v <= endX + 1e-9; v += step) {
    const x = x0 + ((v - startX) / visibleLength) * side;
    ctx.moveTo(x, y0);
    ctx.lineTo(x, y0 - 4);
  }
  for (let v = Math.max(step, Math.ceil(startY / step) * step); v <= endY + 1e-9; v += step) {
    const y = y0 + ((v - startY) / visibleLength) * side;
    ctx.moveTo(x0, y);
    ctx.lineTo(x0 - 4, y);
  }
  ctx.stroke();

  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  for (let v = firstTick; v <= endX + 1e-9; v += step) {
    ctx.fillText(v.toLocaleString(), x0 + ((v - startX) / visibleLength) * side, y0 - 8);
  }
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let v = Math.max(step, Math.ceil(startY / step) * step); v <= endY + 1e-9; v += step) {
    ctx.fillText(v.toLocaleString(), x0 - 8, y0 + ((v - startY) / visibleLength) * side);
  }
  ctx.textAlign = 'center';
  ctx.font = '12px system-ui, sans-serif';
  ctx.fillText(axisLabel, x0 + side / 2, y0 - 38);
  ctx.save();
  ctx.translate(20, y0 + side / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(axisLabel, 0, 0);
  ctx.restore();

  drawFeatureTracks(ctx, canvas, features, seq.length, { side, x0, y0 }, view);
}

export default function DotplotCanvas({ seq, features, windowSize, view, setView }) {
  const { t } = useTranslation();
  const axisLabel = t('Position (nt)');
  const staticRef = useRef(null);
  const overlayRef = useRef(null);
  const viewportRef = useRef(null);
  const hoverRef = useRef(null);
  const dragRef = useRef(null);
  const staticFrameRef = useRef(null);
  const overlayFrameRef = useRef(null);
  const staticScheduleRef = useRef(null);
  const overlayScheduleRef = useRef(null);
  const viewRef = useRef(DEFAULT_VIEW);
  const [dragging, setDragging] = useState(false);
  viewRef.current = view;
  const { result, pending } = useDotplot(seq, windowSize);
  const { direct, revcomp, truncated } = result;
  const directCount = direct.length / 2;
  const revcompCount = revcomp.length / 2;
  const dotCount = directCount + revcompCount;

  useEffect(() => {
    dragRef.current = null;
    setDragging(false);
  }, [seq]);

  useEffect(() => {
    const canvas = staticRef.current;
    if (!canvas) return undefined;
    const draw = () => {
      staticFrameRef.current = null;
      drawStatic(canvas, seq, axisLabel, features, result, viewRef.current);
    };
    const schedule = () => {
      if (staticFrameRef.current === null) staticFrameRef.current = requestAnimationFrame(draw);
    };
    staticScheduleRef.current = schedule;
    draw();
    const ro = new ResizeObserver(schedule);
    ro.observe(canvas);
    const mo = new MutationObserver(schedule);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => {
      staticScheduleRef.current = null;
      ro.disconnect();
      mo.disconnect();
      if (staticFrameRef.current !== null) cancelAnimationFrame(staticFrameRef.current);
      staticFrameRef.current = null;
    };
  }, [seq, axisLabel, features, result]);

  useEffect(() => {
    staticScheduleRef.current?.();
    overlayScheduleRef.current?.();
  }, [view]);

  useEffect(() => {
    const canvas = overlayRef.current;
    if (!canvas) return undefined;
    const draw = () => {
      overlayFrameRef.current = null;
      const ctx = resizeCanvas(canvas);
      const { cssW, cssH, side, x0, y0 } = geometry(canvas);
      const currentView = viewRef.current;
      ctx.clearRect(0, 0, cssW, cssH);
      const hover = hoverRef.current;
      if (
        !side ||
        !hover ||
        hover.x < x0 ||
        hover.x > x0 + side ||
        hover.y < y0 ||
        hover.y > y0 + side
      )
        return;
      const fractionX = (hover.x - x0) / side;
      const fractionY = (hover.y - y0) / side;
      const posX = Math.min(
        Math.floor((currentView.panX + fractionX / currentView.zoom) * seq.length),
        seq.length - 1,
      );
      const posY = Math.min(
        Math.floor((currentView.panY + fractionY / currentView.zoom) * seq.length),
        seq.length - 1,
      );
      const fg = window.getComputedStyle(canvas).color;
      ctx.strokeStyle = fg;
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(hover.x, y0);
      ctx.lineTo(hover.x, y0 + side);
      ctx.moveTo(x0, hover.y);
      ctx.lineTo(x0 + side, hover.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      ctx.fillStyle = fg;
      ctx.font = '11px system-ui, sans-serif';
      const label = `(${posX + 1}, ${posY + 1})`;
      const alignLeft = hover.x + 90 > x0 + side;
      ctx.textAlign = alignLeft ? 'right' : 'left';
      ctx.textBaseline = hover.y - 18 < y0 ? 'top' : 'bottom';
      ctx.fillText(label, hover.x + (alignLeft ? -8 : 8), hover.y + (hover.y - 18 < y0 ? 6 : -4));
    };
    const schedule = () => {
      if (overlayFrameRef.current === null) overlayFrameRef.current = requestAnimationFrame(draw);
    };
    overlayScheduleRef.current = schedule;
    const pointInside = (event) => {
      const rect = canvas.getBoundingClientRect();
      const { side, x0, y0 } = geometry(canvas);
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      return {
        point,
        side,
        inside:
          side > 0 &&
          point.x >= x0 &&
          point.x <= x0 + side &&
          point.y >= y0 &&
          point.y <= y0 + side,
        fractionX: (point.x - x0) / side,
        fractionY: (point.y - y0) / side,
      };
    };
    const onPointerMove = (event) => {
      const drag = dragRef.current;
      if (drag) {
        const { side } = geometry(canvas);
        if (!side) return;
        setView(
          panView(drag.view, -(event.clientX - drag.x) / side, -(event.clientY - drag.y) / side),
        );
        return;
      }
      const rect = canvas.getBoundingClientRect();
      hoverRef.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      schedule();
    };
    const onPointerDown = (event) => {
      viewportRef.current?.focus();
      const location = pointInside(event);
      if (event.button !== 0 || !location.inside || viewRef.current.zoom <= 1) return;
      event.preventDefault();
      dragRef.current = {
        x: event.clientX,
        y: event.clientY,
        view: viewRef.current,
      };
      hoverRef.current = null;
      canvas.setPointerCapture(event.pointerId);
      setDragging(true);
      schedule();
    };
    const endDrag = (event) => {
      if (!dragRef.current) return;
      dragRef.current = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      setDragging(false);
    };
    const onPointerLeave = () => {
      if (dragRef.current) return;
      hoverRef.current = null;
      schedule();
    };
    const onWheel = (event) => {
      const location = pointInside(event);
      if (!location.inside) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
      const delta = event.deltaY * unit;
      if (!delta) return;
      const current = viewRef.current;
      setView(
        zoomView(current, current.zoom * Math.exp(-delta * 0.0015), {
          x: location.fractionX,
          y: location.fractionY,
        }),
      );
    };
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('lostpointercapture', endDrag);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    const ro = new ResizeObserver(schedule);
    ro.observe(canvas);
    return () => {
      overlayScheduleRef.current = null;
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', endDrag);
      canvas.removeEventListener('pointercancel', endDrag);
      canvas.removeEventListener('lostpointercapture', endDrag);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('wheel', onWheel);
      ro.disconnect();
      if (overlayFrameRef.current !== null) cancelAnimationFrame(overlayFrameRef.current);
      overlayFrameRef.current = null;
    };
  }, [seq, setView]);

  const onKeyDown = (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    if (key === '+' || key === '=') setView((current) => zoomView(current, current.zoom * 1.5));
    else if (key === '-' || key === '_')
      setView((current) => zoomView(current, current.zoom / 1.5));
    else if (key === '0') setView(DEFAULT_VIEW);
    else if (key === 'arrowleft') setView((current) => panView(current, -0.1, 0));
    else if (key === 'arrowright') setView((current) => panView(current, 0.1, 0));
    else if (key === 'arrowup') setView((current) => panView(current, 0, -0.1));
    else if (key === 'arrowdown') setView((current) => panView(current, 0, 0.1));
    else return;
    event.preventDefault();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" onKeyDown={onKeyDown}>
      <div
        ref={viewportRef}
        className="relative min-h-0 flex-1 rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        tabIndex={0}
        autoFocus
        role="group"
        aria-label={t('Interactive dotplot view')}
        aria-keyshortcuts="+ - 0 ArrowLeft ArrowRight ArrowUp ArrowDown"
        title={t('Wheel or +/− to zoom; drag or arrow keys to pan; 0 to reset')}
      >
        <canvas ref={staticRef} className="absolute inset-0 size-full text-muted-foreground" />
        <canvas
          ref={overlayRef}
          className="absolute inset-0 size-full touch-none select-none text-muted-foreground"
          style={{ cursor: dragging ? 'grabbing' : view.zoom > 1 ? 'grab' : 'crosshair' }}
        />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-t border-border/60 pt-3 text-[11px] text-muted-foreground">
        <span>
          {pending
            ? t('Computing…')
            : dotCount === 0
              ? t('No matches at this window size')
              : t('{count} matching {size}-mers ({direct} direct, {revcomp} rev-comp)', {
                  count: dotCount.toLocaleString(),
                  size: windowSize,
                  direct: directCount.toLocaleString(),
                  revcomp: revcompCount.toLocaleString(),
                })}
        </span>
        <span className="ml-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="size-1.5 rounded-full" style={{ backgroundColor: DIRECT_COLOR }} />
            <T>{'direct match'}</T>
          </span>
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="size-1.5 rounded-full" style={{ backgroundColor: REVCOMP_COLOR }} />
            <T>{'rev-comp'}</T>
          </span>
        </span>
        {truncated && (
          <span className="basis-full text-right">
            {t('Showing the first {count} dots', { count: MAX_DOTS.toLocaleString() })}
          </span>
        )}
      </div>
    </div>
  );
}
