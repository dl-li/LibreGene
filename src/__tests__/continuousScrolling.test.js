import { describe, expect, it, vi } from 'vitest';
import {
  continuousVisibleColumnWindow,
  continuousWheelDelta,
  createScrollAxisScheduler,
} from '../editor/continuousScrolling';
import {
  allowsNativeVerticalScroll,
  continuousEnzymeLiftCap,
  continuousTopPadding,
} from '../editor/continuousLayout';
import { continuousVerticalDrag } from '../components/ContinuousVerticalScrollbar';
import { applyNavigationWheel } from '../hooks/useNavigationWheel';
import { computeContinuousScrollLeft, computeWrapScrollTop } from '../editor/useEditorViewport';

const wheel = (overrides = {}) => ({
  deltaX: 0,
  deltaY: 40,
  scrollLeft: 100,
  maxScrollLeft: 500,
  ...overrides,
});

describe('continuous wheel routing', () => {
  it('maps vertical-dominant wheel to horizontal regardless of outer vertical scrollability', () => {
    expect(continuousWheelDelta(wheel())).toBe(40);
  });

  it('releases wheel at both horizontal endpoints', () => {
    expect(continuousWheelDelta(wheel({ deltaY: -20, scrollLeft: 0 }))).toBeNull();
    expect(continuousWheelDelta(wheel({ deltaY: 20, scrollLeft: 500 }))).toBeNull();
    expect(continuousWheelDelta(wheel({ deltaY: 20, scrollLeft: 499 }))).toBe(20);
  });

  it('uses a diagonal deadzone and preserves native horizontal and Shift gestures', () => {
    expect(continuousWheelDelta(wheel({ deltaX: 30, deltaY: 30 }))).toBeNull();
    expect(continuousWheelDelta(wheel({ deltaX: 30, deltaY: 60 }))).toBe(90);
    expect(continuousWheelDelta(wheel({ deltaX: 30, deltaY: 0 }))).toBeNull();
    expect(continuousWheelDelta(wheel({ shiftKey: true }))).toBeNull();
  });
});

describe('navigation control wheel routing', () => {
  const scroller = () => ({
    scrollTop: 100,
    scrollLeft: 100,
    scrollHeight: 600,
    clientHeight: 100,
    scrollWidth: 600,
    clientWidth: 100,
  });
  const wheelEvent = (overrides = {}) => ({
    deltaX: 0,
    deltaY: 40,
    shiftKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides,
  });

  it('scrolls wrap and continuous vertical content without leaking to the page', () => {
    for (const start of [100, 500]) {
      const target = { ...scroller(), scrollTop: start };
      const event = wheelEvent();
      applyNavigationWheel(event, target, 'vertical');
      expect(target.scrollTop).toBe(start === 500 ? 500 : 140);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(event.stopPropagation).toHaveBeenCalledOnce();
    }
  });

  it('maps overview vertical-dominant wheel to horizontal editor scrolling', () => {
    const target = scroller();
    const event = wheelEvent();
    applyNavigationWheel(event, target, 'horizontal');
    expect(target.scrollLeft).toBe(140);
    expect(target.scrollTop).toBe(100);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  });

  it('contains overview wheel at the horizontal edge without page bounce', () => {
    const target = { ...scroller(), scrollLeft: 500 };
    const event = wheelEvent();
    applyNavigationWheel(event, target, 'horizontal');
    expect(target.scrollLeft).toBe(500);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  });

  it('preserves native horizontal and Shift gestures on the overview', () => {
    const diagonal = scroller();
    applyNavigationWheel(wheelEvent({ deltaX: 30, deltaY: 30 }), diagonal, 'horizontal');
    expect(diagonal.scrollLeft).toBe(130);

    applyNavigationWheel(wheelEvent({ shiftKey: true }), diagonal, 'horizontal');
    expect(diagonal.scrollLeft).toBe(170);
  });
});

describe('continuous virtual column window', () => {
  const metrics = { viewportWidth: 600, startX: 220, cellWidth: 12, buffer: 16 };

  it('keeps the same window while scrolling within an eight-column step', () => {
    expect(continuousVisibleColumnWindow({ ...metrics, scrollX: 240 })).toEqual(
      continuousVisibleColumnWindow({ ...metrics, scrollX: 260 }),
    );
  });

  it('covers the real viewport while quantizing updates', () => {
    const scrollX = 1000;
    const window = continuousVisibleColumnWindow({ ...metrics, scrollX });
    const viewportStart = Math.floor((scrollX - metrics.startX) / metrics.cellWidth);
    const viewportEnd = Math.ceil(
      (scrollX + metrics.viewportWidth - metrics.startX) / metrics.cellWidth,
    );
    expect(window.start).toBeLessThanOrEqual(viewportStart);
    expect(window.end).toBeGreaterThanOrEqual(viewportEnd);
    expect(window).not.toEqual(continuousVisibleColumnWindow({ ...metrics, scrollX: 240 }));
  });
});

describe('continuous vertical layout', () => {
  it('keeps the existing centered layout with few alignments', () => {
    expect(
      continuousTopPadding({
        viewportHeight: 1000,
        contentHeight: 400,
        sequenceY: 100,
        alignmentCount: 5,
      }),
    ).toBe(300);
  });

  it('keeps the sequence in the upper viewport with many alignments', () => {
    expect(
      continuousTopPadding({
        viewportHeight: 1000,
        contentHeight: 400,
        sequenceY: 100,
        alignmentCount: 6,
      }),
    ).toBe(120);
  });

  it('uses no centering pad when content overflows or the sequence is already low', () => {
    expect(
      continuousTopPadding({
        viewportHeight: 1000,
        contentHeight: 1200,
        sequenceY: 100,
        alignmentCount: 20,
      }),
    ).toBe(0);
    expect(
      continuousTopPadding({
        viewportHeight: 1000,
        contentHeight: 400,
        sequenceY: 300,
        alignmentCount: 20,
      }),
    ).toBe(0);
  });

  it('preserves the default centering below an ordinary enzyme track', () => {
    expect(
      continuousTopPadding({
        viewportHeight: 1000,
        contentHeight: 500,
        sequenceY: 300,
        alignmentCount: 0,
      }),
    ).toBe(250);
  });

  it('does not add centering below an extremely tall enzyme track', () => {
    expect(
      continuousTopPadding({
        viewportHeight: 1000,
        contentHeight: 500,
        sequenceY: 500,
        alignmentCount: 0,
      }),
    ).toBe(0);
  });

  it('caps enzyme labels within the upper viewport while keeping a minimum track', () => {
    expect(
      continuousEnzymeLiftCap({
        viewportHeight: 1000,
        trackHeight: 10,
        labelBase: 51,
        abovePad: 10,
      }),
    ).toBe(389);
    expect(
      continuousEnzymeLiftCap({
        viewportHeight: 200,
        trackHeight: 10,
        labelBase: 51,
        abovePad: 10,
      }),
    ).toBe(29);
  });

  it('starts the drag handle in the middle', () => {
    const result = continuousVerticalDrag({
      startScrollTop: 0,
      scrollRange: 1000,
      trackHeight: 500,
      handleHeight: 44,
      delta: 0,
    });
    expect(result.handleTop).toBe(228);
  });

  it('moves content twice as far as the handle without expanding its range', () => {
    const result = continuousVerticalDrag({
      startScrollTop: 200,
      scrollRange: 1000,
      trackHeight: 500,
      handleHeight: 44,
      delta: 80,
    });
    expect(result.appliedDelta).toBe(80);
    expect(result.scrollTop).toBe(360);
    expect(result.handleTop).toBe(308);
  });

  it('allows upward dragging from the centered initial scroll position', () => {
    const result = continuousVerticalDrag({
      startScrollTop: 500,
      scrollRange: 1000,
      trackHeight: 500,
      handleHeight: 44,
      delta: -80,
    });
    expect(result.appliedDelta).toBe(-80);
    expect(result.scrollTop).toBe(340);
    expect(result.handleTop).toBe(148);
  });

  it('clamps the shared drag delta at the content and handle boundaries', () => {
    expect(
      continuousVerticalDrag({
        startScrollTop: 0,
        scrollRange: 1000,
        trackHeight: 500,
        handleHeight: 44,
        delta: -50,
      }).appliedDelta,
    ).toBe(0);
    expect(
      continuousVerticalDrag({
        startScrollTop: 900,
        scrollRange: 1000,
        trackHeight: 500,
        handleHeight: 44,
        delta: 200,
      }).appliedDelta,
    ).toBe(50);
  });

  it('disables native vertical scrolling only in continuous mode', () => {
    expect(allowsNativeVerticalScroll('continuous')).toBe(false);
    expect(allowsNativeVerticalScroll('wrap')).toBe(true);
  });
});

describe('independent scroll axis schedulers', () => {
  it('throttles each axis without dropping the other axis update', () => {
    const frames = [];
    const vertical = createScrollAxisScheduler((cb) => frames.push(cb));
    const horizontal = createScrollAxisScheduler((cb) => frames.push(cb));
    const verticalUpdate = vi.fn();
    const horizontalUpdate = vi.fn();

    vertical(verticalUpdate);
    vertical(verticalUpdate);
    horizontal(horizontalUpdate);
    expect(frames).toHaveLength(2);
    expect(verticalUpdate).not.toHaveBeenCalled();
    expect(horizontalUpdate).not.toHaveBeenCalled();

    frames.forEach((cb) => cb());
    expect(verticalUpdate).toHaveBeenCalledTimes(1);
    expect(horizontalUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('search scroll centering helpers', () => {
  it('keeps default edge scrolling in continuous mode when center is false', () => {
    expect(
      computeContinuousScrollLeft({
        x0: 300,
        scrollLeft: 100,
        viewportWidth: 500,
      }),
    ).toBe(100);
    expect(
      computeContinuousScrollLeft({
        x0: 580,
        scrollLeft: 100,
        viewportWidth: 500,
      }),
    ).toBe(140);
    expect(
      computeContinuousScrollLeft({
        x0: 120,
        scrollLeft: 100,
        viewportWidth: 500,
      }),
    ).toBe(60);
  });

  it('centers matches by visual midpoint in continuous mode and clamps to bounds', () => {
    expect(
      computeContinuousScrollLeft({
        x0: 1000,
        x1: 1120,
        scrollLeft: 0,
        viewportWidth: 600,
        maxScrollLeft: 2000,
        center: true,
      }),
    ).toBe(760);
    expect(
      computeContinuousScrollLeft({
        x0: 100,
        x1: 160,
        scrollLeft: 500,
        viewportWidth: 600,
        maxScrollLeft: 2000,
        center: true,
      }),
    ).toBe(0);
    expect(
      computeContinuousScrollLeft({
        x0: 2400,
        x1: 2460,
        scrollLeft: 0,
        viewportWidth: 600,
        maxScrollLeft: 2000,
        center: true,
      }),
    ).toBe(2000);
    expect(
      computeContinuousScrollLeft({
        x0: 450,
        x1: 510,
        scrollLeft: 0,
        viewportWidth: 600,
        maxScrollLeft: 0,
        center: true,
      }),
    ).toBe(0);
  });

  it('left-aligns matches wider than the continuous viewport with margin', () => {
    expect(
      computeContinuousScrollLeft({
        x0: 1000,
        x1: 1700,
        scrollLeft: 0,
        viewportWidth: 600,
        maxScrollLeft: 3000,
        center: true,
      }),
    ).toBe(940);
  });

  it('centers rows vertically in wrap mode when center is true and preserves edge scroll otherwise', () => {
    expect(
      computeWrapScrollTop({
        rowTop: 400,
        rowBottom: 480,
        scrollTop: 300,
        viewportHeight: 600,
        center: false,
      }),
    ).toBe(300);
    expect(
      computeWrapScrollTop({
        rowTop: 1000,
        rowBottom: 1080,
        scrollTop: 300,
        viewportHeight: 600,
        maxScrollTop: 2000,
        center: false,
      }),
    ).toBe(960);
    expect(
      computeWrapScrollTop({
        rowTop: 1000,
        rowBottom: 1080,
        scrollTop: 300,
        viewportHeight: 600,
        maxScrollTop: 2000,
        center: true,
      }),
    ).toBe(740);
    expect(
      computeWrapScrollTop({
        rowTop: 20,
        rowBottom: 100,
        scrollTop: 300,
        viewportHeight: 600,
        maxScrollTop: 2000,
        center: true,
      }),
    ).toBe(0);
    expect(
      computeWrapScrollTop({
        rowTop: 2400,
        rowBottom: 2480,
        scrollTop: 0,
        viewportHeight: 600,
        maxScrollTop: 2000,
        center: true,
      }),
    ).toBe(2000);
    expect(
      computeWrapScrollTop({
        rowTop: 450,
        rowBottom: 510,
        scrollTop: 0,
        viewportHeight: 600,
        maxScrollTop: 0,
        center: true,
      }),
    ).toBe(0);
    expect(
      computeWrapScrollTop({
        rowTop: 1000,
        rowBottom: 1700,
        scrollTop: 0,
        viewportHeight: 600,
        maxScrollTop: 2000,
        center: true,
      }),
    ).toBe(960);
  });
});
