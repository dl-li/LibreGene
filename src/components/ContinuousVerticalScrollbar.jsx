import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../i18n';

const HANDLE_HEIGHT = 44;

export function continuousVerticalThumbTop({
  scrollTop,
  scrollHeight,
  viewportHeight,
  trackHeight,
  handleHeight = HANDLE_HEIGHT,
}) {
  const scrollRange = Math.max(0, scrollHeight - viewportHeight);
  const trackRange = Math.max(0, trackHeight - handleHeight);
  if (scrollRange <= 0 || trackRange <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, scrollTop / scrollRange));
  return ratio * trackRange;
}

export default function ContinuousVerticalScrollbar({ scrollContainerRef }) {
  const { t } = useTranslation();
  const trackRef = useRef(null);
  const handleRef = useRef(null);
  const dragOffsetRef = useRef(null);
  const metricsRef = useRef({ pos: 0, vp: 0, sz: 0 });
  const tickRef = useRef(false);
  const [metrics, setMetrics] = useState(metricsRef.current);
  const [trackHeight, setTrackHeight] = useState(0);
  const [dragging, setDragging] = useState(false);
  metricsRef.current = metrics;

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
  const top = continuousVerticalThumbTop({
    scrollTop: metrics.pos,
    scrollHeight: metrics.sz,
    viewportHeight: metrics.vp,
    trackHeight,
  });

  const onPointerDown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = handleRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragOffsetRef.current = event.clientY - rect.top;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const onPointerMove = (event) => {
    if (dragOffsetRef.current === null) return;
    event.preventDefault();
    const el = scrollContainerRef?.current;
    const track = trackRef.current;
    if (!el || !track) return;
    const { sz, vp } = metricsRef.current;
    const range = sz - vp;
    const trackRange = track.clientHeight - HANDLE_HEIGHT;
    if (range <= 0 || trackRange <= 0) return;
    const trackTop = track.getBoundingClientRect().top;
    const relativeY = event.clientY - trackTop - dragOffsetRef.current;
    const ratio = Math.max(0, Math.min(1, relativeY / trackRange));
    el.scrollTop = Math.round(ratio * range);
  };

  const endDrag = (event) => {
    dragOffsetRef.current = null;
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
          style={{ top, height: HANDLE_HEIGHT }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={() => {
            dragOffsetRef.current = null;
            setDragging(false);
          }}
          onWheel={(event) => event.stopPropagation()}
        >
          <span className="h-px w-3.5 bg-muted-foreground/45" />
          <span className="h-px w-3.5 bg-muted-foreground/45" />
          <span className="h-px w-3.5 bg-muted-foreground/45" />
        </button>
      )}
    </div>
  );
}
