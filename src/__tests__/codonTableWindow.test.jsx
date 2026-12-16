import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import CodonTableWindow, { CodonRow } from '../plugins/example-plugin-codon-table/CodonTableWindow';
import { SPECIES, getCodonTable } from '../plugins/example-plugin-codon-table/codonUsage';

const identity = (value) => value;

describe('codon table window', () => {
  it('renders all organism choices and the complete 64-codon matrix', () => {
    const html = renderToString(<CodonTableWindow />);

    for (const species of SPECIES) expect(html).toContain(species.name);
    expect((html.match(/aria-label="[ACGT]{3},/g) || []).length).toBe(64);
    expect(html).toContain('TTT, Phenylalanine, 0.57');
    expect(html).toContain('CTG, Leucine, 0.50');
    expect(html).toContain('bg-emerald-600 text-white');
    expect(html).toContain('Green = preferred codon');
  });

  it('highlights every member of a split synonymous group', () => {
    const leucineCodons = getCodonTable('e_coli').rows.filter((row) => row.aa === 'L');
    const html = renderToString(
      <div>
        {leucineCodons.map((row) => (
          <CodonRow
            key={row.codon}
            row={row}
            alphabet="dna"
            hoveredAa="L"
            onHover={() => {}}
            t={identity}
          />
        ))}
      </div>,
    );

    expect(leucineCodons).toHaveLength(6);
    expect((html.match(/bg-emerald-100\/80/g) || []).length).toBe(6);
    expect(html).toContain('TTA, Leucine, 0.13');
  });

  it('uses fixed codon columns and aligns the stop block with the amino-acid label', () => {
    const table = getCodonTable('e_coli');
    const stopHtml = renderToString(
      <CodonRow
        row={table.byCodon.TAA}
        alphabet="dna"
        hoveredAa={null}
        onHover={() => {}}
        t={identity}
      />,
    );
    const aminoAcidHtml = renderToString(
      <CodonRow
        row={table.byCodon.TTT}
        alphabet="dna"
        hoveredAa={null}
        onHover={() => {}}
        t={identity}
      />,
    );

    for (const html of [stopHtml, aminoAcidHtml]) {
      expect(html).toContain('grid-cols-[3.5rem_1.25rem_minmax(4.5rem,1fr)_2.75rem]');
      expect(html).toContain('inline-flex w-[4.5rem] items-center justify-between');
    }
    expect(stopHtml).toContain('h-6 w-full items-center justify-center bg-red-600');
  });

  it('renders RNA codons when the RNA display mode is selected', () => {
    const row = getCodonTable('e_coli').byCodon.TCT;
    const html = renderToString(
      <CodonRow row={row} alphabet="rna" hoveredAa={null} onHover={() => {}} t={identity} />,
    );

    expect(html).toContain('UCU');
    expect(html).toContain('UCU, Serine, 0.15');
  });
});
