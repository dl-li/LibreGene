import { describe, expect, it } from 'vitest';
import { enrichPrimers } from '../editor/useEnrichedPrimers';

const site = (templateStart, templateEnd, strand = 1, alignment = {}) => ({
  templateStart,
  templateEnd,
  strand,
  alignment,
});

const primer = (bindingSites) => ({
  id: 'primer-1',
  name: 'Primer 1',
  bindingSites,
});

describe('enrichPrimers', () => {
  it('renders every binding site with independent direction and coordinates', () => {
    const result = enrichPrimers(
      [primer([site(1, 5), site(8, 12, -1), site(13, 16)])],
      'AAAACCCCGGGGTTTT',
    );

    expect(result).toHaveLength(3);
    expect(result.map((p) => [p.matchStart, p.matchEnd, p.isFwd])).toEqual([
      [1, 4, true],
      [8, 11, false],
      [13, 15, true],
    ]);
    expect(new Set(result.map((p) => p.renderKey)).size).toBe(3);
    expect(result.every((p) => p.id === 'primer-1')).toBe(true);
    expect(result.every((p) => p.color === 'var(--primer-multi-site)')).toBe(true);
  });

  it('keeps direction colors for single-site primers', () => {
    const [fwd, rev] = enrichPrimers(
      [
        { ...primer([site(0, 4)]), id: 'fwd' },
        { ...primer([site(4, 8, -1)]), id: 'rev' },
      ],
      'AAAACCCCGGGGTTTT',
    );

    expect(fwd.color).toBe('var(--primer-forward)');
    expect(rev.color).toBe('var(--primer-reverse)');
    expect(fwd.renderKey).toBe('fwd:site-0');
  });

  it('builds alignment columns separately for each site', () => {
    const result = enrichPrimers(
      [
        primer([
          site(0, 4, 1, { displaySequence: 'AT-G', mismatchIndices: [2] }),
          site(8, 12, -1, { displaySequence: 'GGGG' }),
        ]),
      ],
      'AAAACCCCGGGGTTTT',
    );

    expect(result[0].renderCols.map((col) => [col.templateCol, col.kind])).toEqual([
      [0, 'match'],
      [1, 'match'],
      [2, 'gap'],
      [3, 'match'],
    ]);
    expect(result[1].renderCols.map((col) => col.templateCol)).toEqual([8, 9, 10, 11]);
    expect(result.every((p) => p.color === 'var(--primer-multi-site)')).toBe(true);
  });

  it('maps alignment spans and hanging tails to template columns', () => {
    const [withTail, leadingMismatch, mixedTail] = enrichPrimers(
      [
        primer([
          {
            templateStart: 80,
            templateEnd: 96,
            strand: 1,
            displayTail: 'AGCCAAA',
            alignment: {
              displaySequence: 'ATGGACGCTTCTAAAC',
              mismatchIndices: [],
              startOffset: 0,
            },
          },
          {
            templateStart: 20,
            templateEnd: 36,
            strand: 1,
            displayTail: '',
            alignment: {
              displaySequence: 'TTATGGACGCTTCTAAAC',
              mismatchIndices: [0, 1],
              startOffset: -2,
            },
          },
          {
            templateStart: 78,
            templateEnd: 100,
            strand: 1,
            displayTail: 'TT',
            alignment: {
              displaySequence: 'GTTTCGTTTGCATAACATTCTGCT',
              mismatchIndices: [1],
              startOffset: -2,
            },
          },
        ]),
      ],
      'A'.repeat(120),
    );

    // Hanging 5' tail characters sit immediately left of the aligned span.
    expect(withTail.matchSegs).toEqual([{ start: 80, end: 95 }]);
    expect(withTail.mismatchStr).toBe('AGCCAAA');
    expect(withTail.renderCols.map((col) => col.templateCol)).toEqual(
      Array.from({ length: 16 }, (_, i) => 80 + i),
    );

    // Aligned leading mismatches start at templateStart + startOffset.
    expect(leadingMismatch.matchSegs).toEqual([{ start: 18, end: 35 }]);
    expect(leadingMismatch.renderCols.map((col) => col.templateCol)).toEqual(
      Array.from({ length: 18 }, (_, i) => 18 + i),
    );
    expect(leadingMismatch.renderCols.slice(0, 2).map((col) => col.kind)).toEqual([
      'mismatch',
      'mismatch',
    ]);

    // A trimmed fringe shifts the aligned span left; the hanging tail sits
    // immediately before that shifted span.
    expect(mixedTail.matchSegs).toEqual([{ start: 76, end: 99 }]);
    expect(mixedTail.mismatchStr).toBe('TT');
    expect(mixedTail.renderCols.map((col) => col.templateCol)).toEqual(
      Array.from({ length: 24 }, (_, i) => 76 + i),
    );
  });

  it('omits hidden primers without removing their data', () => {
    const visible = primer([site(0, 4)]);
    const result = enrichPrimers(
      [visible, { ...primer([site(4, 8)]), id: 'hidden', hidden: true }],
      'AAAACCCC',
    );

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('primer-1');
    expect(visible.hidden).toBeUndefined();
  });

  it('supports legacy flat primer fields', () => {
    const result = enrichPrimers(
      [{ id: 'legacy', matchStart: 2, matchEnd: 6, isFwd: false, bindingSites: [] }],
      'AAAACCCCGGGGTTTT',
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ renderKey: 'legacy', color: 'var(--primer-reverse)' });
  });
});
