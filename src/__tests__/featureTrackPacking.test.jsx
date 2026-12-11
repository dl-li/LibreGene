import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import useTrackPacking from '../editor/useTrackPacking';

const features = [
  {
    id: 'x2',
    name: 'PIF1 transcript variant X2',
    ftype: 'mRNA',
    start: 0,
    end: 59,
    strand: '+',
    color: '#60A5FA',
    segments: [
      { start: 0, end: 0 },
      { start: 59, end: 59 },
    ],
  },
  {
    id: 'x3',
    name: 'PIF1 transcript variant X3',
    ftype: 'mRNA',
    start: 10,
    end: 49,
    strand: '+',
    color: '#F472B6',
    segments: [
      { start: 10, end: 10 },
      { start: 49, end: 49 },
    ],
  },
];

const baseProps = {
  features,
  enrichedPrimers: [],
  enzymes: [],
  numRows: 6,
  rowStarts: [0, 10, 20, 30, 40, 50],
  rowCounts: Array(6).fill(10),
  rowOf: (position) => Math.floor(position / 10),
  sp: (start, end) => {
    const pieces = [];
    for (let row = Math.floor(start / 10); row <= Math.floor(end / 10); row++) {
      pieces.push({
        row,
        colStart: Math.max(start, row * 10) - row * 10,
        colEnd: Math.min(end, row * 10 + 9) - row * 10,
      });
    }
    return pieces;
  },
  colVis: (column) => column,
  pp: { trackGap: 10, arrowHeadLen: 0 },
  lp: {
    featTrackHeight: 10,
    featBaseOffset: 20,
    featLabelPad: 10,
    featLabelBelowExtra: 20,
    minAboveSpace: 0,
    minBelowSpace: 0,
    minRowGap: 60,
    rowContentGap: 0,
    enzTrackHeight: 10,
    enzLabelBase: 0,
    enzAbovePad: 0,
  },
  featureLabelsBelow: false,
  alignLaneInfo: { chromBelow: Array(6).fill(0), counts: Array(6).fill(0) },
  scrollY: 0,
  viewportH: 1000,
  continuous: false,
  ALIGN_FEAT_GAP: 0,
  ROW_BUF: 0,
  visibleCols: null,
  absFromStream: (position) => position,
};

function pack(overrides = {}) {
  let result;
  function Probe() {
    result = useTrackPacking({ ...baseProps, ...overrides });
    return null;
  }
  renderToString(<Probe />);
  return result;
}

describe('segmented feature track packing', () => {
  it('keeps long-range features visible on gap-only rows', () => {
    const initial = pack();
    const result = pack({ scrollY: initial.rowY[2] - 1, viewportH: 1 });

    expect(result.featureRowRange.start).toBe(2);
    expect(result.featureRowRange.end).toBeGreaterThanOrEqual(2);
    expect(result.visibleFeatures.map((feature) => feature.id)).toEqual(['x2', 'x3']);
  });

  it('keeps gap-only features visible in continuous mode', () => {
    const result = pack({ continuous: true, visibleCols: { start: 20, end: 29 } });

    expect(result.visibleFeatures.map((feature) => feature.id)).toEqual(['x2', 'x3']);
  });

  it('assigns distinct tracks and reserves row height on gap-only rows', () => {
    const result = pack();
    const x2Track = result.featureRowTracks.x2[2];
    const x3Track = result.featureRowTracks.x3[2];

    expect(x2Track).toBeDefined();
    expect(x3Track).toBeDefined();
    expect(x2Track).not.toBe(x3Track);
    expect(result.rowBelow[2]).toBeGreaterThanOrEqual(20 + Math.max(x2Track, x3Track) * 10 + 10);
  });
});
