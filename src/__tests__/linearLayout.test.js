import { describe, expect, it } from 'vitest';
import { layoutLinearFeatures } from '../MapView';

function feature(id, start, end, name = id) {
  return { id, name, start, end, strand: '+', segments: [] };
}

function lanesById(layout) {
  return Object.fromEntries(layout.map((item) => [item.f.id, item.lane]));
}

describe('linear map feature layout', () => {
  it('places longer overlapping features on upper lanes', () => {
    const layout = layoutLinearFeatures(
      [feature('small', 20, 30), feature('large', 0, 80), feature('medium', 10, 50)],
      100,
    );

    expect(lanesById(layout)).toEqual({ large: 0, medium: 1, small: 2 });
  });

  it('reuses a lane for separated features', () => {
    const layout = layoutLinearFeatures(
      [feature('left', 0, 10, 'A'), feature('right', 80, 90, 'B')],
      100,
    );

    expect(lanesById(layout)).toEqual({ left: 0, right: 0 });
  });

  it('separates features when their labels would collide', () => {
    const longName = 'A very long feature name that needs room';
    const layout = layoutLinearFeatures(
      [feature('left', 0, 1, longName), feature('right', 10, 11, longName)],
      100,
    );

    expect(lanesById(layout)).toEqual({ left: 0, right: 1 });
    for (const item of layout) {
      expect(item.width).toBeLessThanOrEqual(200);
      expect(item.label).toContain('…');
    }
  });

  it('ignores label width when labels are hidden', () => {
    const longName = 'A very long feature name that needs room';
    const layout = layoutLinearFeatures(
      [feature('left', 0, 1, longName), feature('right', 10, 11, longName)],
      100,
      false,
    );

    expect(lanesById(layout)).toEqual({ left: 0, right: 0 });
  });

  it('reserves the minimum display width of short arrows', () => {
    const layout = layoutLinearFeatures(
      [feature('left', 100, 100), feature('right', 180, 180)],
      5920,
      false,
    );

    expect(lanesById(layout)).toEqual({ left: 0, right: 1 });
  });

  it('reserves both ends of an origin-crossing feature', () => {
    const layout = layoutLinearFeatures(
      [feature('left', 0, 5), feature('wrap', 90, 9), feature('right', 95, 99)],
      100,
    );

    expect(lanesById(layout)).toEqual({ wrap: 0, left: 1, right: 1 });
  });
});
