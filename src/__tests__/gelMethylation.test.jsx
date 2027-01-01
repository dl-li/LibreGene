import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import GelDialog from '../plugins/example-plugin-gel/GelDialog';

const blockedSite = {
  id: 'XxxI_0_0',
  name: 'XxxI',
  recSeq: 'GAATTC',
  recStart: 0,
  recEnd: 5,
  cutIndex: 1,
  botCutIndex: 5,
  cutType: '5overhang',
  methylationBlocked: true,
  methylationSources: ['Dam'],
};

const requiredSite = {
  id: 'DpnI_8_0',
  name: 'DpnI',
  recSeq: 'GATC',
  recStart: 8,
  recEnd: 11,
  cutIndex: 10,
  botCutIndex: 10,
  cutType: 'blunt',
  methylationRequired: true,
  methylRequiredSources: ['Dam'],
};

const cleanSite = {
  id: 'EcoRI_12_0',
  name: 'EcoRI',
  recSeq: 'GAATTC',
  recStart: 12,
  recEnd: 17,
  cutIndex: 13,
  botCutIndex: 17,
  cutType: '5overhang',
};

function renderPicker(enzymes) {
  return renderToStaticMarkup(
    React.createElement(GelDialog, {
      open: true,
      sequence: 'GAATTCGATCGATCGAATTC',
      topology: 'circular',
      enzymeFilter: 'all',
      enzymes,
    }),
  );
}

describe('gel enzyme picker methylation display', () => {
  it('grays inactive enzymes and explains their methylation impact on hover', () => {
    const html = renderPicker([blockedSite, requiredSite, cleanSite]);

    expect(html.match(/class="text-gray-400 dark:text-gray-500"/g)).toHaveLength(2);
    expect(html).toContain(
      'title="GAATTC — 1 cut(s) · Methylation impact: blocked by Dam methylation"',
    );
    expect(html).toContain(
      'title="GATC — 1 cut(s) · Methylation impact: requires Dam methylation"',
    );
  });

  it('keeps inactive enzymes selectable instead of disabling their badges', () => {
    const html = renderPicker([blockedSite, requiredSite, cleanSite]);

    expect(html).not.toContain('disabled');
  });
});
