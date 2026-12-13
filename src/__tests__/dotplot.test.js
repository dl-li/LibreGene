import { describe, expect, it } from 'vitest';
import {
  clampView,
  DEFAULT_WINDOW,
  MAX_ZOOM,
  MIN_WINDOW,
  panView,
  zoomView,
} from '../plugins/example-plugin-dotplot/dotplot';

describe('dotplot viewport', () => {
  it('uses the configured k-mer window defaults', () => {
    expect(MIN_WINDOW).toBe(5);
    expect(DEFAULT_WINDOW).toBe(8);
  });

  it('keeps the wheel anchor at the same sequence position when zooming', () => {
    const view = { zoom: 2, panX: 0.25, panY: 0.5 };
    const anchor = { x: 0.2, y: 0.75 };
    const before = {
      x: view.panX + anchor.x / view.zoom,
      y: view.panY + anchor.y / view.zoom,
    };

    const zoomed = zoomView(view, 4, anchor);

    expect(zoomed.panX + anchor.x / zoomed.zoom).toBeCloseTo(before.x);
    expect(zoomed.panY + anchor.y / zoomed.zoom).toBeCloseTo(before.y);
  });

  it('clamps panning to the visible sequence range', () => {
    const view = { zoom: 4, panX: 0.5, panY: 0.5 };

    expect(panView(view, -2, 2)).toEqual({ zoom: 4, panX: 0, panY: 0.75 });
    expect(panView(view, 2, -2)).toEqual({ zoom: 4, panX: 0.75, panY: 0 });
  });

  it('resets panning at 1x and limits maximum zoom', () => {
    expect(clampView({ zoom: 1, panX: 0.5, panY: -1 })).toEqual({
      zoom: 1,
      panX: 0,
      panY: 0,
    });
    expect(clampView({ zoom: MAX_ZOOM * 2, panX: 1, panY: 1 }).zoom).toBe(MAX_ZOOM);
    expect(zoomView({ zoom: 4, panX: 0.5, panY: 0.5 }, 1)).toEqual({
      zoom: 1,
      panX: 0,
      panY: 0,
    });
  });
});
