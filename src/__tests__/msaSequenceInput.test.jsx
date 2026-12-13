import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import MsaSequenceInput from '../msa/MsaSequenceInput';
import EditorNavMenu from '../EditorNavMenu';
import { translate } from '../i18n';

vi.mock('@/components/ui/dropdown-menu', async () => {
  const { createElement } = await import('react');
  const passthrough = ({ children }) => children;
  const element =
    (type) =>
    ({ children }) =>
      createElement(type, null, children);
  return {
    DropdownMenu: passthrough,
    DropdownMenuTrigger: passthrough,
    DropdownMenuContent: passthrough,
    DropdownMenuItem: element('div'),
    DropdownMenuCheckboxItem: element('div'),
    DropdownMenuRadioGroup: passthrough,
    DropdownMenuRadioItem: element('div'),
    DropdownMenuSeparator: element('hr'),
    DropdownMenuSub: passthrough,
    DropdownMenuSubTrigger: element('div'),
    DropdownMenuSubContent: passthrough,
    DropdownMenuShortcut: element('span'),
  };
});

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
  it('puts current-sequence MSA creation first in the Align menu', () => {
    const html = renderToString(React.createElement(EditorNavMenu, { onCreateMsa: () => {} }));
    const label = 'Create MSA Project from Current Sequence';
    expect(html).toContain(label);
    expect(html.indexOf(label)).toBeLessThan(html.indexOf('Show Alignments'));
    expect(translate('zh', label)).toBe('使用当前序列创建MSA项目');
  });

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
