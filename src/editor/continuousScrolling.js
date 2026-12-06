const DIAGONAL_DEADZONE = 1.2;
const VIRTUAL_WINDOW_STEP_COLUMNS = 8;

export function continuousVisibleColumnWindow({
  scrollX,
  viewportWidth,
  startX,
  cellWidth,
  buffer,
}) {
  const step = cellWidth * VIRTUAL_WINDOW_STEP_COLUMNS;
  const left = Math.floor(scrollX / step) * step;
  const right = Math.ceil((scrollX + viewportWidth) / step) * step;
  return {
    start: Math.max(0, Math.floor((left - startX) / cellWidth) - buffer),
    end: Math.ceil((right - startX) / cellWidth) + buffer,
  };
}

export function continuousWheelDelta({
  deltaX,
  deltaY,
  shiftKey = false,
  scrollLeft,
  maxScrollLeft,
}) {
  if (shiftKey || Math.abs(deltaY) <= Math.abs(deltaX) * DIAGONAL_DEADZONE) {
    return null;
  }
  const delta = deltaY + deltaX;
  if (delta === 0 || (delta < 0 && scrollLeft <= 0) || (delta > 0 && scrollLeft >= maxScrollLeft)) {
    return null;
  }
  return delta;
}

export function createScrollAxisScheduler(requestFrame) {
  let ticking = false;
  return (callback) => {
    if (ticking) return;
    ticking = true;
    requestFrame(() => {
      ticking = false;
      callback();
    });
  };
}
