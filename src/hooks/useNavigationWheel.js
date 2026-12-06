import { useEffect } from 'react';
import { continuousWheelDelta } from '../editor/continuousScrolling';

export function navigationWheelDelta({ axis, deltaX, deltaY, shiftKey, position, max }) {
  if (axis === 'vertical') return deltaY;
  if (shiftKey || Math.abs(deltaX) >= Math.abs(deltaY)) {
    return shiftKey && deltaX === 0 ? deltaY : deltaX;
  }
  return continuousWheelDelta({
    deltaX,
    deltaY,
    shiftKey,
    scrollLeft: position,
    maxScrollLeft: max,
  });
}

export function applyNavigationWheel(event, scroller, axis) {
  const horizontal = axis === 'horizontal';
  const position = horizontal ? scroller.scrollLeft : scroller.scrollTop;
  const max = Math.max(
    0,
    horizontal
      ? scroller.scrollWidth - scroller.clientWidth
      : scroller.scrollHeight - scroller.clientHeight,
  );
  const delta = navigationWheelDelta({
    axis,
    deltaX: event.deltaX,
    deltaY: event.deltaY,
    shiftKey: event.shiftKey,
    position,
    max,
  });
  event.preventDefault();
  event.stopPropagation();
  if (delta === null) return null;
  const next = Math.max(0, Math.min(max, position + delta));
  if (horizontal) scroller.scrollLeft = next;
  else scroller.scrollTop = next;
  return next;
}

export default function useNavigationWheel(rootRef, scrollContainerRef, axis) {
  useEffect(() => {
    const root = rootRef.current;
    const scroller = scrollContainerRef?.current;
    if (!root || !scroller) return undefined;
    const onWheel = (event) => applyNavigationWheel(event, scroller, axis);
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, [axis, rootRef, scrollContainerRef]);
}
