import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import MsaSequenceInput from '../msa/MsaSequenceInput';
import EditorNavMenu from '../EditorNavMenu';

describe('MSA sequence import', () => {
  it('offers file import ahead of manual FASTA input', () => {
    const html = renderToString(
      React.createElement(MsaSequenceInput, {
        open: true,
        onRecordsChange: () => {},
        idPrefix: 'test',
      }),
    );
    expect(html).toContain('Import Sequence Files…');
    expect(html).toContain('Or paste FASTA or a plain sequence');
    expect(html.indexOf('Import Sequence Files…')).toBeLessThan(html.indexOf('Or paste FASTA'));
    expect(html).toContain('0 sequence(s)');
  });
});

describe('sequence editor MSA navigation', () => {
  it.each(['dna', 'rna', 'protein'])(
    'keeps MSA creation within Align navigation for %s',
    (type) => {
      const html = renderToString(
        React.createElement(EditorNavMenu, {
          moleculeType: type,
          onCreateMsa: () => {},
        }),
      );
      expect(html).toContain('>Align</span>');
      expect(html).not.toContain('>MSA</span>');
    },
  );
});
