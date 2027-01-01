import { describe, expect, it } from 'vitest';
import {
  categorizeEnzymes,
  digest,
  enzymeMatchesGroup,
  groupEnzymeSites,
  methylationImpactText,
  toggleEnzymeSelection,
} from '../plugins/example-plugin-gel/gel';
import { translate } from '../i18n';

const cutTwiceSite = {
  name: 'BaeI',
  recSeq: 'ACNNNNGTAYC',
  cutIndex: 10,
  botCutIndex: 12,
  cutPairs: [
    { topCutIndex: 10, botCutIndex: 12 },
    { topCutIndex: 30, botCutIndex: 32 },
  ],
};

describe('gel cut-pair handling', () => {
  it('uses every top-strand cut when computing digest fragments', () => {
    const [group] = groupEnzymeSites([cutTwiceSite]);

    expect(group.cuts).toEqual([10, 30]);
    expect(group.pairCount).toBe(2);
    expect(digest({ length: 100, circular: false, cuts: group.cuts, efficiency: 1 })).toEqual([
      { length: 20, moles: 1, topo: 'linear' },
      { length: 70, moles: 1, topo: 'linear' },
      { length: 10, moles: 1, topo: 'linear' },
    ]);
  });

  it('linearizes a circular molecule when the cut is at the origin', () => {
    expect(digest({ length: 100, circular: true, cuts: [0], efficiency: 1 })).toEqual([
      { length: 100, moles: 1, topo: 'linear' },
    ]);
  });

  it('matches editor unique and twice-cutter semantics by cut-pair count', () => {
    const [group] = groupEnzymeSites([cutTwiceSite]);

    expect(enzymeMatchesGroup(group, 'unique')).toBe(false);
    expect(enzymeMatchesGroup(group, 'twice')).toBe(true);
    expect(categorizeEnzymes([group]).double).toEqual([group]);
  });
});

describe('gel methylation state', () => {
  it('aggregates blocked and required methylation state per enzyme', () => {
    const groups = groupEnzymeSites([
      {
        name: 'XxxI',
        recSeq: 'GAATTC',
        cutIndex: 10,
        botCutIndex: 10,
        cutType: 'blunt',
        methylationBlocked: true,
        methylationSources: ['Dam'],
      },
      {
        name: 'XxxI',
        recSeq: 'GAATTC',
        cutIndex: 30,
        botCutIndex: 30,
        cutType: 'blunt',
        methylationBlocked: true,
        methylationSources: ['Dcm'],
      },
      {
        name: 'DpnI',
        recSeq: 'GATC',
        cutIndex: 12,
        botCutIndex: 12,
        cutType: 'blunt',
        methylationRequired: true,
        methylRequiredSources: ['Dam'],
      },
      {
        name: 'DpnI',
        recSeq: 'GATC',
        cutIndex: 42,
        botCutIndex: 42,
        cutType: 'blunt',
        methylationRequired: true,
        methylRequiredSources: ['Dam'],
      },
      {
        name: 'EcoRI',
        recSeq: 'GAATTC',
        cutIndex: 20,
        botCutIndex: 24,
        cutType: '5overhang',
      },
    ]);
    const byName = new Map(groups.map((group) => [group.name, group]));

    expect(byName.get('XxxI')).toMatchObject({
      gray: true,
      blocked: true,
      methylationBlocked: true,
      methylationRequired: false,
      siteCount: 2,
      blockedSites: 2,
      requiredSites: 0,
      methylationSources: ['Dam', 'Dcm'],
      cuts: [10, 30],
    });
    expect(byName.get('DpnI')).toMatchObject({
      gray: true,
      methylationBlocked: false,
      methylationRequired: true,
      siteCount: 2,
      blockedSites: 0,
      requiredSites: 2,
      methylRequiredSources: ['Dam'],
      cuts: [12, 42],
    });
    expect(byName.get('EcoRI')).toMatchObject({
      gray: false,
      methylationBlocked: false,
      methylationRequired: false,
      siteCount: 1,
    });

    const zh = (text, values) => translate('zh', text, values);
    expect(methylationImpactText(byName.get('XxxI'), zh)).toBe(
      '甲基化影响：受 Dam/Dcm 甲基化阻断（2/2 个位点）',
    );
    expect(methylationImpactText(byName.get('DpnI'), zh)).toBe(
      '甲基化影响：需要 Dam 甲基化（2/2 个位点）',
    );
    expect(methylationImpactText(byName.get('EcoRI'), zh)).toBe('');
  });

  it('keeps inactive enzymes selectable and removable', () => {
    const [group] = groupEnzymeSites([
      {
        name: 'XxxI',
        recSeq: 'GAATTC',
        cutIndex: 10,
        botCutIndex: 10,
        methylationBlocked: true,
        methylationSources: ['Dam'],
      },
    ]);

    expect(group.gray).toBe(true);
    expect(toggleEnzymeSelection([], group.name, 5)).toEqual(['XxxI']);
    expect(toggleEnzymeSelection(['XxxI'], group.name, 5)).toEqual([]);
  });
});
