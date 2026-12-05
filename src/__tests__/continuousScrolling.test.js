import { describe, expect, it, vi } from 'vitest';
import { continuousWheelDelta, createScrollAxisScheduler } from '../editor/continuousScrolling';
import { continuousEnzymeLiftCap, continuousTopPadding } from '../editor/continuousLayout';
import { continuousVerticalThumbTop } from '../components/ContinuousVerticalScrollbar';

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

  it('does not add centering below an already tall enzyme track', () => {
    expect(
      continuousTopPadding({
        viewportHeight: 1000,
        contentHeight: 500,
        sequenceY: 300,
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
    ).toBe(159);
    expect(
      continuousEnzymeLiftCap({
        viewportHeight: 200,
        trackHeight: 10,
        labelBase: 51,
        abovePad: 10,
      }),
    ).toBe(20);
  });

  it('maps the drag handle across the vertical scroll range', () => {
    const metrics = {
      scrollHeight: 2000,
      viewportHeight: 1000,
      trackHeight: 500,
      handleHeight: 44,
    };
    expect(continuousVerticalThumbTop({ ...metrics, scrollTop: 0 })).toBe(0);
    expect(continuousVerticalThumbTop({ ...metrics, scrollTop: 500 })).toBe(228);
    expect(continuousVerticalThumbTop({ ...metrics, scrollTop: 1000 })).toBe(456);
    expect(continuousVerticalThumbTop({ ...metrics, scrollTop: 2000 })).toBe(456);
  });

  it('parks the handle when vertical scrolling is unnecessary', () => {
    expect(
      continuousVerticalThumbTop({
        scrollTop: 0,
        scrollHeight: 900,
        viewportHeight: 1000,
        trackHeight: 500,
        handleHeight: 44,
      }),
    ).toBe(0);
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
