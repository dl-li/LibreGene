import { describe, expect, it, vi } from 'vitest';
import { buildAlignmentRenderTracks } from '../editor/layers/AlignmentLayers';

const piece = (start, end) => [
  { row: 0, colStart: start, colEnd: end, strOffset: 0, len: end - start + 1 },
];

describe('alignment render tracks', () => {
  it('expands each real segment once and preserves its characters', () => {
    const sp = vi.fn(piece);
    const tracks = buildAlignmentRenderTracks(
      [
        {
          segments: [{ start: 10, end: 19, chars: 'ACGTACGTAA' }],
          insertions: [{ pos: 12, bases: 'GG' }],
        },
      ],
      100,
      sp,
    );
    expect(sp).toHaveBeenCalledTimes(1);
    expect(sp).toHaveBeenCalledWith(10, 19);
    expect(tracks[0].pieces).toHaveLength(1);
    expect(tracks[0].pieces[0].chars).toBe('ACGTACGTAA');
    expect([...tracks[0].insertions]).toEqual([[12, 'GG']]);
  });

  it('includes template gaps without rebuilding them in each layer', () => {
    const sp = vi.fn(piece);
    const tracks = buildAlignmentRenderTracks(
      [
        {
          segments: [
            { start: 0, end: 1, chars: 'AC' },
            { start: 4, end: 5, chars: 'GT' },
          ],
          insertions: [],
        },
      ],
      100,
      sp,
    );
    expect(sp).toHaveBeenCalledTimes(3);
    expect(tracks[0].pieces.map((p) => p.chars)).toEqual(['AC', 'GT', '--']);
  });
});
