import { describe, expect, it } from 'vitest';
import {
  buildDigestionRows,
  formatDigestionCutPosition,
  methylationImpactText,
  sortDigestionRows,
} from '../enzymeDigestion';
import { translate } from '../i18n';

const records = [
  { name: 'BamHI', site: 'GGATCC', fst5: 1, fst3: -1, cutType: '5overhang' },
  { name: 'BbsI', site: 'GAAGAC', fst5: 8, fst3: 6, cutType: '5overhang' },
  { name: 'EcoRI', site: 'GAATTC', fst5: 1, fst3: -1, cutType: '5overhang' },
  { name: 'NotI', site: 'GCGGCCGC', fst5: 2, fst3: -2, cutType: '5overhang' },
];

const enzymes = [
  {
    name: 'EcoRI',
    recSeq: 'GAATTC',
    cutIndex: 20,
    botCutIndex: 24,
    cutType: '5overhang',
  },
  {
    name: 'EcoRI',
    recSeq: 'GAATTC',
    cutIndex: 5,
    botCutIndex: 9,
    cutType: '5overhang',
  },
  {
    name: 'BbsI',
    recSeq: 'GAAGAC',
    recStart: 30,
    recEnd: 35,
    cutIndex: 38,
    botCutIndex: 42,
    cutType: '5overhang',
  },
];

describe('digestion overview rows', () => {
  it('merges detected cuts into the complete enzyme set and retains non-cutters', () => {
    const rows = buildDigestionRows(records, enzymes, 'all');

    expect(rows.find((row) => row.name === 'EcoRI').cuts).toEqual([5, 20]);
    expect(rows.find((row) => row.name === 'BamHI').cuts).toEqual([]);
    expect(rows.find((row) => row.name === 'NotI').pairCount).toBe(0);
  });

  it('applies recognition-length and personal-set filters before cuts are considered', () => {
    expect(buildDigestionRows(records, enzymes, 'rec8p').map((row) => row.name)).toEqual(['NotI']);
    expect(
      buildDigestionRows(records, enzymes, 'myEnzymes', ['BamHI', 'NotI']).map((row) => row.name),
    ).toEqual(['BamHI', 'NotI']);
    expect(buildDigestionRows(records, enzymes, 'unique').map((row) => row.name)).toEqual(['BbsI']);
  });

  it('sorts by ascending cut count with name tie-breaking or by name', () => {
    const rows = buildDigestionRows(records, enzymes, 'all');

    expect(sortDigestionRows(rows, 'cuts').map((row) => row.name)).toEqual([
      'BamHI',
      'NotI',
      'BbsI',
      'EcoRI',
    ]);
    expect(sortDigestionRows(rows, 'name').map((row) => row.name)).toEqual([
      'BamHI',
      'BbsI',
      'EcoRI',
      'NotI',
    ]);
  });

  it('derives Type IIS styling metadata even when the enzyme has no cuts', () => {
    const rows = buildDigestionRows(records, [], 'iis');

    expect(rows.map((row) => row.name)).toEqual(['BbsI']);
    expect(rows[0].iis).toBe(true);
    expect(rows[0].cuts).toEqual([]);
  });

  it('formats cut positions using one-based flanking bases', () => {
    expect(formatDigestionCutPosition(5, 100)).toBe('5^6');
    expect(formatDigestionCutPosition(0, 100)).toBe('100^1');
  });

  it('carries per-enzyme methylation impact and affected site counts into rows', () => {
    const methylated = [
      {
        name: 'DpnI',
        recSeq: 'GATC',
        cutIndex: 10,
        botCutIndex: 10,
        cutType: 'blunt',
        methylationRequired: true,
        methylRequiredSources: ['Dam'],
      },
      {
        name: 'DpnI',
        recSeq: 'GATC',
        cutIndex: 40,
        botCutIndex: 40,
        cutType: 'blunt',
        methylationRequired: true,
        methylRequiredSources: ['Dam'],
      },
      {
        name: 'XhoI',
        recSeq: 'CTCGAG',
        cutIndex: 20,
        botCutIndex: 24,
        cutType: '5overhang',
        methylationBlocked: true,
        methylationSources: ['Dam', 'Dcm'],
      },
      {
        name: 'EcoRI',
        recSeq: 'GAATTC',
        cutIndex: 5,
        botCutIndex: 9,
        cutType: '5overhang',
      },
    ];
    const rows = buildDigestionRows([], methylated, 'all');
    const byName = new Map(rows.map((row) => [row.name, row]));

    expect(byName.get('DpnI')).toMatchObject({
      gray: true,
      methylationBlocked: false,
      methylationRequired: true,
      blockedSites: 0,
      requiredSites: 2,
      siteCount: 2,
      methylRequiredSources: ['Dam'],
      cuts: [10, 40],
    });
    expect(byName.get('XhoI')).toMatchObject({
      gray: true,
      methylationBlocked: true,
      methylationRequired: false,
      blockedSites: 1,
      requiredSites: 0,
      siteCount: 1,
      methylationSources: ['Dam', 'Dcm'],
      cuts: [20],
    });
    expect(byName.get('EcoRI')).toMatchObject({
      gray: false,
      methylationBlocked: false,
      methylationRequired: false,
      siteCount: 1,
    });

    const zh = (text, values) => translate('zh', text, values);
    expect(methylationImpactText(byName.get('XhoI'), zh)).toBe('甲基化影响：受 Dam/Dcm 甲基化阻断');
    expect(methylationImpactText(byName.get('DpnI'), zh)).toBe(
      '甲基化影响：需要 Dam 甲基化（2/2 个位点）',
    );
    expect(methylationImpactText(byName.get('EcoRI'), zh)).toBe('');
  });
});
