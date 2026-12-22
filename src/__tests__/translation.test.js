import { describe, expect, it } from 'vitest';
import { buildCDSData, isTranslatable } from '../editor/translation';

const feature = (ftype, strand = '+') => ({
  ftype,
  strand,
  segments: [{ start: 0, end: 10 }],
});

const translate = (f, sequence) =>
  buildCDSData(f, sequence)
    .trans.map((t) => t.aa)
    .join('');

describe('feature translation', () => {
  it('translates CDS from its first base', () => {
    expect(translate(feature('CDS'), 'AAATGGTGAGC')).toBe('KW*');
  });

  it('does not translate mRNA even when it contains ATG', () => {
    expect(translate(feature('mRNA'), 'AAATGGTGAGC')).toBe('');
    expect(translate(feature('mRNA', '-'), 'GCTCACCATGTT')).toBe('');
  });

  it('marks only CDS as translatable', () => {
    expect(isTranslatable(feature('CDS'))).toBe(true);
    expect(isTranslatable(feature('mRNA'))).toBe(false);
    expect(isTranslatable(feature('gene'))).toBe(false);
  });

  it('maps translated CDS codons to their template positions', () => {
    const data = buildCDSData(feature('CDS'), 'AAATGGTGAGC');
    expect(data.trans[0].bases).toEqual([0, 1, 2]);
    expect(data.codonMap.get(0)).toBe(0);
    expect(data.codonMap.get(2)).toBe(0);
  });

  it('clamps huge feature coordinates before iterating', () => {
    const sequence = 'AAATGGTGAGC';
    for (const strand of ['+', '-']) {
      const data = buildCDSData(
        {
          ftype: 'CDS',
          strand,
          segments: [{ start: -Number.MAX_SAFE_INTEGER, end: Number.MAX_SAFE_INTEGER }],
        },
        sequence,
      );
      expect(data.codingBases).toHaveLength(sequence.length);
      expect(data.codingBases.every((pos) => pos >= 0 && pos < sequence.length)).toBe(true);
    }
  });
});
