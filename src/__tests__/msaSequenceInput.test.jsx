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
  it('exposes MSA as a top-level navigation action', () => {
    const html = renderToString(
      React.createElement(EditorNavMenu, {
        onCreateMsa: () => {},
      }),
    );
    expect(html).toContain('>MSA</span>');
  });
});
