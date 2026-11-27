import { describe, expect, it } from 'vitest';
import { assignPrimerTracks, shareReversePrimerFeatureOffsets } from '../editor/primerTrackLayout';

const rowOf = (position) => Math.floor(position / 100);
const sp = (start, end) => [{ row: 0, colStart: start, colEnd: end }];
const colVis = (col) => col;

function primer(id, start, end, extra = {}) {
  return {
    id,
    name: id,
    isFwd: false,
    matchStart: start,
    matchEnd: end,
    ...extra,
  };
}

function pack(primers) {
  return assignPrimerTracks({
    enrichedPrimers: primers,
    numRows: 1,
    rowOf,
    rowCounts: [100],
    sp,
    colVis,
  });
}

describe('primer track assignment', () => {
  it.each([true, false])('separates overlapping labels when isFwd is %s', (isFwd) => {
    const tracks = pack([
      primer('first-long-label', 10, 19, { isFwd }),
      primer('second-long-label', 21, 30, { isFwd }),
    ]);
    expect(tracks['first-long-label'][0]).not.toBe(tracks['second-long-label'][0]);
  });

  it('allows separated primers with short labels to share a track', () => {
    const tracks = pack([primer('a', 10, 19), primer('b', 50, 59)]);
    expect(tracks.a[0]).toBe(tracks.b[0]);
  });

  it('ignores unmatched primers', () => {
    const tracks = pack([
      { id: 'unmatched', name: 'unmatched', isFwd: true },
      primer('matched', 10, 19, { isFwd: true }),
    ]);
    expect(tracks).toEqual({ matched: { 0: 0 } });
  });

  it('reserves three-prime tails before they overlap another primer', () => {
    const tracks = pack([
      primer('a', 10, 19, { isFwd: true, threePrimeTail: 'ACGT'.repeat(5) }),
      primer('b', 35, 44, { isFwd: true }),
    ]);
    expect(tracks.a[0]).not.toBe(tracks.b[0]);
  });

  it('reserves five-prime tails before they overlap another primer', () => {
    const tracks = pack([
      primer('a', 10, 19, { mismatchStr: 'ACGT'.repeat(5) }),
      primer('b', 35, 44),
    ]);
    expect(tracks.a[0]).not.toBe(tracks.b[0]);
  });

  it('assigns all same-row segments of a primer to one collision-free track', () => {
    const tracks = pack([
      primer('blocker-a', 10, 24),
      primer('blocker-b', 20, 34),
      primer('segmented', 12, 24, {
        matchSegs: [
          { start: 12, end: 14 },
          { start: 22, end: 24 },
        ],
      }),
    ]);
    expect(tracks.segmented[0]).toBe(2);
  });
});

describe('reverse primer feature offsets', () => {
  it('shares each row baseline with primers that have no feature collision', () => {
    const offsets = {
      a: { 0: 36, 1: 18 },
      b: {},
      c: { 0: 18 },
    };
    const primers = [
      primer('a', 0, 10, {
        matchSegs: [
          { start: 0, end: 10 },
          { start: 100, end: 110 },
        ],
      }),
      primer('b', 20, 30),
      primer('c', 40, 50),
    ];
    expect(shareReversePrimerFeatureOffsets(offsets, primers, rowOf)).toEqual({
      a: { 0: 36, 1: 18 },
      b: { 0: 36 },
      c: { 0: 36 },
    });
    expect(offsets.b).toEqual({});
  });
});
