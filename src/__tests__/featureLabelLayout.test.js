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
    expect(wrap.labelViewport).toBeNull();
    expect(wrap.labelBounds.left).toBe(-202);
    expect(wrap.labelBounds.right).toBe(718);
  });

  it('preserves a measured viewport edge when one is available', () => {
    const result = featureLabelLayout({
      ...geometry,
      continuous: false,
      measuredViewportLeft: -40,
    });

    expect(result.labelBounds.left).toBe(8);
    expect(result.labelBounds.right).toBe(928);
  });
});
