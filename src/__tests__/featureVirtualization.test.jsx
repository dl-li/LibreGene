import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { renderFeatures, renderFeatureLabels } from '../editor/layers/features';

const feature = {
  id: 'cds',
  name: 'PIF1',
  ftype: 'CDS',
  start: 0,
  end: 10,
  strand: '+',
  color: '#60A5FA',
  segments: [
    { start: 0, end: 0 },
    { start: 5, end: 5 },
    { start: 10, end: 10 },
  ],
};

const geometry = {
  visibleFeatures: [feature],
  featureRowRange: { start: 4, end: 6 },
  hoveredFeature: null,
  alwaysExpandFeatures: false,
  featureLabelsBelow: false,
  labelViewport: null,
  sp: (start, end) =>
    Array.from({ length: end - start + 1 }, (_, index) => ({
      row: start + index,
      colStart: 0,
      colEnd: 0,
    })),
  abutColors: { feat: {}, seg: {} },
  rowStarts: Array.from({ length: 11 }, (_, index) => index),
  rowCounts: Array(11).fill(1),
  alignLaneInfo: { chromBelow: Array(11).fill(0), counts: Array(11).fill(0) },
  featureRowTracks: {},
  lp: { featTrackHeight: 10, featBaseOffset: 20 },
  ALIGN_FEAT_GAP: 10,
  colRuns: (start, end) => [[start, end - start + 1]],
  colFromVis: (col) => col,
  colVis: (col) => col,
  solidLineCols: new Map(),
  isDraggingRef: { current: false },
  featureLeaveRef: { current: null },
  setHoveredFeature: vi.fn(),
  openFeatureMenu: vi.fn(),
  featureSelRef: { current: null },
  setCreateFeatureLoc: vi.fn(),
  setFeatureInfoFeature: vi.fn(),
  selectTextRange: vi.fn(),
  translationDragRef: { current: null },
  cdsFeatureData: {
    cds: {
      codonMap: new Map(),
      trans: [
        { templatePos2: 0, codonIndex: 0, aa: 'A' },
        { templatePos2: 5, codonIndex: 1, aa: 'M' },
        { templatePos2: 10, codonIndex: 2, aa: 'G' },
      ],
    },
  },
  svgRef: { current: null },
  setHoveredCodon: vi.fn(),
  rowOf: (position) => position,
  hoveredCodon: null,
  startTranslationSelection: vi.fn(),
};

describe('feature virtualization', () => {
  it('omits off-screen feature segments and translations', () => {
    const getSeqY = vi.fn((row) => row * 100);
    const tree = renderFeatures({ ...geometry, getSeqY });
    const html = renderToString(<>{tree}</>);
    const rows = getSeqY.mock.calls.map(([row]) => row);

    expect(rows).toContain(5);
    expect(rows.every((row) => row >= 4 && row <= 6)).toBe(true);
    expect(html.match(/<text/g)).toHaveLength(1);
    expect(html).toContain('>M<');
    expect(html).not.toContain('>A<');
    expect(html).not.toContain('>G<');
  });

  it('omits off-screen feature labels', () => {
    const getSeqY = vi.fn((row) => row * 100);
    const tree = renderFeatureLabels({ ...geometry, getSeqY });
    renderToString(<>{tree}</>);
    const rows = getSeqY.mock.calls.map(([row]) => row);

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row >= 4 && row <= 6)).toBe(true);
  });
});
