import { describe, expect, it } from 'vitest';
import {
  CODONS,
  GENETIC_CODE,
  SPECIES,
  displayCodon,
  getCodonTable,
} from '../plugins/example-plugin-codon-table/codonUsage';

describe('codon usage tables', () => {
  it('defines the complete standard genetic code', () => {
    expect(CODONS).toHaveLength(64);
    expect(new Set(CODONS).size).toBe(64);
    expect(Object.keys(GENETIC_CODE)).toHaveLength(64);
  });

  it.each(SPECIES.map((species) => [species.id]))(
    'normalizes all 64 codons and marks only maxima as preferred for %s',
    (speciesId) => {
      const table = getCodonTable(speciesId);
      expect(table.rows).toHaveLength(64);
      expect(table.byCodon.ATG.frequency).toBe(1);
      expect(table.byCodon.TGG.frequency).toBe(1);
      const groups = {};
      for (const row of table.rows) {
        expect(row.frequency).toBeGreaterThan(0);
        expect(Number.isFinite(row.frequency)).toBe(true);
        (groups[row.aa] ||= []).push(row);
      }
      for (const [aa, rows] of Object.entries(groups)) {
        expect(rows.reduce((sum, row) => sum + row.frequency, 0)).toBeCloseTo(1, 10);
        const maximum = Math.max(...rows.map((row) => row.frequency));
        for (const row of rows) {
          expect(row.preferred).toBe(aa !== '*' && row.frequency === maximum);
        }
      }
    },
  );

  it('keeps split synonymous groups together and normalizes Kazusa per-thousand values', () => {
    const ecoli = getCodonTable('e_coli');
    expect(ecoli.byCodon.CTG.preferred).toBe(true);
    expect(ecoli.byCodon.CTG.frequency).toBeCloseTo(0.5);
    expect(ecoli.rows.filter((row) => row.aa === 'L')).toHaveLength(6);
    expect(ecoli.rows.filter((row) => row.aa === 'S')).toHaveLength(6);

    const arabidopsis = getCodonTable('a_thaliana');
    const phenylalanineTotal = 21.8 + 20.7;
    expect(arabidopsis.byCodon.TTT.frequency).toBeCloseTo(21.8 / phenylalanineTotal);
    expect(arabidopsis.byCodon.TTC.frequency).toBeCloseTo(20.7 / phenylalanineTotal);
    expect(arabidopsis.byCodon.TTT.preferred).toBe(true);
  });

  it('switches codon display between DNA and RNA without changing table data', () => {
    expect(displayCodon('ATG', 'dna')).toBe('ATG');
    expect(displayCodon('ATG', 'rna')).toBe('AUG');
    expect(displayCodon('TCT', 'rna')).toBe('UCU');
  });

  it('returns null for an unknown species', () => {
    expect(getCodonTable('unknown')).toBeNull();
  });
});
