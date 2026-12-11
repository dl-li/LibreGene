import { describe, expect, it } from 'vitest';
import { buildCDSData } from '../editor/translation';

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
  it('starts mRNA at the first ATG without changing CDS', () => {
    const sequence = 'AAATGGTGAGC';
    expect(translate(feature('mRNA'), sequence)).toBe('MVS');
    expect(translate(feature('CDS'), sequence)).toBe('KW*');
  });

  it('returns no mRNA translation when ATG is absent', () => {
    expect(translate(feature('mRNA'), 'AACGTGAGC')).toBe('');
  });

  it('finds the first ATG in the reverse-strand coding direction', () => {
    const f = { ...feature('mRNA', '-'), segments: [{ start: 0, end: 11 }] };
    expect(translate(f, 'GCTCACCATGTT')).toBe('MVS');
  });

  it('maps translated mRNA codons to their template positions', () => {
    const data = buildCDSData(feature('mRNA'), 'AAATGGTGAGC');
    expect(data.trans[0].bases).toEqual([2, 3, 4]);
    expect(data.codonMap.get(1)).toBeUndefined();
    expect(data.codonMap.get(2)).toBe(0);
  });
});
