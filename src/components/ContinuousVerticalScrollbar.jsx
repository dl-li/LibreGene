import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../i18n';
import useNavigationWheel from '../hooks/useNavigationWheel';

const HANDLE_HEIGHT = 44;
const SCROLL_FACTOR = 2;

export function continuousVerticalDrag({
  startScrollTop,
  scrollRange,
  trackHeight,
  handleHeight = HANDLE_HEIGHT,
  delta,
}) {
  const center = Math.max(0, (trackHeight - handleHeight) / 2);
  const minDelta = Math.max(-startScrollTop / SCROLL_FACTOR, -center);
  const maxDelta = Math.min((scrollRange - startScrollTop) / SCROLL_FACTOR, center);
  const appliedDelta = Math.max(minDelta, Math.min(maxDelta, delta)) || 0;
  return {
    scrollTop: startScrollTop + appliedDelta * SCROLL_FACTOR,
    handleTop: center + appliedDelta,
    appliedDelta,
  };
}

export default function ContinuousVerticalScrollbar({ scrollContainerRef }) {
  const { t } = useTranslation();
  const trackRef = useRef(null);
  const handleRef = useRef(null);
  const dragStartRef = useRef(null);
  const initializedRef = useRef(false);
  const metricsRef = useRef({ pos: 0, vp: 0, sz: 0 });
  const tickRef = useRef(false);
  const [metrics, setMetrics] = useState(metricsRef.current);
  const [trackHeight, setTrackHeight] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [dragOffset, setDragOffset] = useState(0);
  metricsRef.current = metrics;
  useNavigationWheel(trackRef, scrollContainerRef, 'vertical');

  useEffect(() => {
    const el = scrollContainerRef?.current;
    if (!el) return undefined;
    const sync = () => setMetrics({ pos: el.scrollTop, vp: el.clientHeight, sz: el.scrollHeight });
    const onScroll = () => {
      if (tickRef.current) return;
      tickRef.current = true;
      requestAnimationFrame(() => {
        sync();
        tickRef.current = false;
      });
    };
    sync();
    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro.disconnect();
    };
  }, [scrollContainerRef]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([entry]) => setTrackHeight(entry.contentRect.height));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scrollRange = metrics.sz - metrics.vp;

  useEffect(() => {
    const el = scrollContainerRef?.current;
    if (!el) return;
    if (scrollRange <= 1) {
      initializedRef.current = false;
      return;
    }
    if (initializedRef.current) return;
    initializedRef.current = true;
    el.scrollTop = Math.round(scrollRange / 2);
  }, [scrollRange, scrollContainerRef]);

  const top = Math.max(0, (trackHeight - HANDLE_HEIGHT) / 2 + dragOffset);

  const onPointerDown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const el = scrollContainerRef?.current;
    if (!el) return;
    dragStartRef.current = { clientY: event.clientY, scrollTop: el.scrollTop };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragOffset(0);
    setDragging(true);
  };

  const onPointerMove = (event) => {
    const start = dragStartRef.current;
    if (!start) return;
    event.preventDefault();
    const el = scrollContainerRef?.current;
    const track = trackRef.current;
    if (!el || !track) return;
    const { sz, vp } = metricsRef.current;
    const result = continuousVerticalDrag({
      startScrollTop: start.scrollTop,
      scrollRange: sz - vp,
      trackHeight: track.clientHeight,
      delta: event.clientY - start.clientY,
    });
    setDragOffset(result.appliedDelta);
    el.scrollTop = result.scrollTop;
  };

  const endDrag = (event) => {
    dragStartRef.current = null;
    setDragOffset(0);
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div ref={trackRef} className="pointer-events-none absolute bottom-20 right-3 top-24 z-30 w-8">
      {scrollRange > 1 && trackHeight > HANDLE_HEIGHT && (
        <button
          ref={handleRef}
          type="button"
          aria-label={t('Drag to scroll vertically')}
          title={t('Drag to scroll vertically')}
          className={`pointer-events-auto absolute left-0 flex w-8 touch-none select-none flex-col items-center justify-center gap-1.5 rounded-xl border border-border/70 bg-background/85 shadow-md backdrop-blur-md ${
            dragging ? 'cursor-grabbing shadow-lg' : 'cursor-grab'
          }`}
          style={{
            top,
            height: HANDLE_HEIGHT,
            transition: dragging ? 'none' : 'top 120ms ease-out',
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={() => {
            dragStartRef.current = null;
            setDragOffset(0);
            setDragging(false);
          }}
        >
          <span className="h-px w-3.5 bg-muted-foreground/45" />
          <span className="h-px w-3.5 bg-muted-foreground/45" />
          <span className="h-px w-3.5 bg-muted-foreground/45" />
        </button>
      )}
    </div>
  );
}
