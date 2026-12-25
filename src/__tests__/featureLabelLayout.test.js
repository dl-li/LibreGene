import { describe, expect, it } from 'vitest';
import { featureLabelLayout } from '../editor/featureLabelLayout';

const geometry = {
  scrollX: 0,
  viewportW: 1000,
  leftViewportInset: 0,
  onHideAlignment: false,
  padL: 16,
  padR: 16,
  svgWidth: 1080,
};

describe('feature label layout', () => {
  it('clears the continuous viewport when returning to wrap mode', () => {
    const continuous = featureLabelLayout({ ...geometry, continuous: true });
    const wrap = featureLabelLayout({ ...geometry, continuous: false, svgWidth: 500 });

    expect(continuous.labelViewport).toBe(continuous.labelBounds);
    expect(continuous.labelBounds.right).toBe(952);
    expect(wrap.labelViewport).toBeNull();
    expect(wrap.labelBounds.left).toBe(-250);
    expect(wrap.labelBounds.right).toBe(734);
  });

  it('ignores stale continuous scroll positions in wrap mode', () => {
    const result = featureLabelLayout({
      ...geometry,
      continuous: false,
      scrollX: 500,
      svgWidth: 1080,
    });

    expect(result.labelBounds.left).toBe(-16);
    expect(result.labelBounds.right).toBe(968);
  });

  it('keeps screen-pixel margins fixed when the canvas font scale changes', () => {
    const scale = 1.2;
    const base = featureLabelLayout({
      ...geometry,
      continuous: true,
      leftViewportInset: 48,
      padL: 16,
      padR: 16,
    });
    const scaled = featureLabelLayout({
      ...geometry,
      continuous: true,
      viewportW: geometry.viewportW / scale,
      svgWidth: geometry.svgWidth / scale,
      leftViewportInset: 48,
      padL: 16,
      padR: 16,
      scale,
    });

    expect(scaled.labelBounds.left).toBeCloseTo(base.labelBounds.left / scale);
    expect(scaled.labelBounds.right).toBeCloseTo(base.labelBounds.right / scale);
    expect(scaled.labelBounds.rightFeat).toBeCloseTo(base.labelBounds.rightFeat / scale);
  });
});
