import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { enzymeFontFeatureSettings } from '../editorConstants';
import { renderEnzymeLabels } from '../editor/layers/enzymes';
import GelDialog from '../plugins/example-plugin-gel/GelDialog';
import EnzymeLigaturePreview from '../components/EnzymeLigaturePreview';

const renderLabel = (enabled) => {
  const labels = renderEnzymeLabels({
    hoveredEnzyme: null,
    enzymeLayout: [
      {
        id: 'eco_p0',
        groupId: 'eco',
        pairIndex: 0,
        name: 'EcoRI',
        cutX: 0,
        sy: 20,
        yTop: 0,
        isUnique: true,
        enzW: 50,
        exactW: 46,
        fontFeatureSettings: enzymeFontFeatureSettings(enabled),
        labelHidden: false,
      },
    ],
    enzymes: [{ id: 'eco', name: 'EcoRI' }],
    selectedEnzymeIds: [],
    totalNameCounts: new Map(),
    enzymeDragRef: { current: null },
    isDraggingRef: { current: false },
    cleanSeq: 'GAATTC',
    topology: 'linear',
  });
  return renderToStaticMarkup(React.createElement('svg', null, labels));
};

describe('enzyme label ligatures', () => {
  it('defaults handwritten ligatures off', () => {
    expect(enzymeFontFeatureSettings()).toBe('"calt" off, "ss01" off');
  });

  it('enables handwritten ligatures when switched on', () => {
    expect(enzymeFontFeatureSettings(true)).toBe('"calt" on, "ss01" on');
    expect(renderLabel(true)).toContain('font-feature-settings:&quot;calt&quot; on');
  });

  it('can disable contextual and handwritten ligatures', () => {
    expect(enzymeFontFeatureSettings(false)).toBe('"calt" off, "ss01" off');
    const html = renderLabel(false);
    expect(html).toContain('font-feature-settings:&quot;calt&quot; off');
    expect(html).toContain('&quot;ss01&quot; off');
  });

  it('previews f, l, r and s with the current setting', () => {
    const off = renderToStaticMarkup(React.createElement(EnzymeLigaturePreview));
    const on = renderToStaticMarkup(React.createElement(EnzymeLigaturePreview, { enabled: true }));
    for (const html of [off, on]) {
      expect(html).toContain('>Afl</span>III');
      expect(html).toContain('>Bsr</span>I');
    }
    expect(off).toContain('font-feature-settings:&quot;calt&quot; off');
    expect(on).toContain('font-feature-settings:&quot;calt&quot; on');
  });

  it('applies the setting to enzyme badges in the gel plugin', () => {
    const html = renderToStaticMarkup(
      React.createElement(GelDialog, {
        open: true,
        sequence: 'GAATTC',
        topology: 'linear',
        enzymeFilter: 'all',
        enzymeLabelLigatures: false,
        enzymes: [
          {
            id: 'eco',
            name: 'EcoRI',
            recSeq: 'GAATTC',
            recStart: 0,
            recEnd: 5,
            cutIndex: 1,
            botCutIndex: 5,
            cutType: '5overhang',
          },
        ],
      }),
    );
    expect(html).toContain('<span class="italic">Eco</span>RI');
    expect(html).toContain('font-feature-settings:&quot;calt&quot; off');
    expect(html).toContain('&quot;ss01&quot; off');
  });
});
