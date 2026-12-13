import { describe, expect, it } from 'vitest';
import {
  buildAmplimer,
  findSelectedPrimer,
  getSelectedPrimerPair,
  resolveShiftClickPrimer,
} from '../editor/primerSelection';

const enrichedPrimers = [
  {
    id: 'fwd',
    renderKey: 'fwd:site-0',
    primerSeq: 'ACGT',
    isFwd: true,
    matchStart: 0,
    matchEnd: 3,
  },
  {
    id: 'fwd',
    renderKey: 'fwd:site-1',
    primerSeq: 'ACGT',
    isFwd: true,
    matchStart: 20,
    matchEnd: 23,
  },
  {
    id: 'rev',
    renderKey: 'rev:site-0',
    primerSeq: 'TGCA',
    isFwd: false,
    matchStart: 10,
    matchEnd: 13,
  },
  {
    id: 'rev',
    renderKey: 'rev:site-1',
    primerSeq: 'TGCA',
    isFwd: false,
    matchStart: 30,
    matchEnd: 33,
  },
];

describe('primer site selection', () => {
  it('resolves the exact dragged sites instead of each primer first site', () => {
    const pair = getSelectedPrimerPair(
      enrichedPrimers,
      ['fwd', 'rev'],
      ['fwd:site-1', 'rev:site-1'],
    );

    expect(pair.fwdPrimer.matchStart).toBe(20);
    expect(pair.revPrimer.matchStart).toBe(30);
    const cleanSeq = 'AAAACCCCGGGGTTTTAAAACCCCGGGGTTTTAAAA';
    const amplimer = buildAmplimer(pair.fwdPrimer, pair.revPrimer, cleanSeq);
    expect(amplimer.intervening).toBe(cleanSeq.substring(24, 30));
    expect(amplimer.sequence).toBe(`ACGT${cleanSeq.substring(24, 30)}TGCA`);
  });

  it('does not silently fall back to another site when the selected site is stale', () => {
    expect(findSelectedPrimer(enrichedPrimers, 'fwd', 'fwd:site-missing')).toBeUndefined();
    expect(
      getSelectedPrimerPair(enrichedPrimers, ['fwd', 'rev'], ['fwd:site-missing', 'rev:site-1']),
    ).toBeNull();
  });

  it('supports two opposite-strand sites belonging to the same primer', () => {
    const shared = [
      { ...enrichedPrimers[0], id: 'shared', renderKey: 'shared:fwd' },
      { ...enrichedPrimers[3], id: 'shared', renderKey: 'shared:rev' },
    ];
    const pair = getSelectedPrimerPair(shared, ['shared', 'shared'], ['shared:fwd', 'shared:rev']);
    expect(pair.fwdPrimer.renderKey).toBe('shared:fwd');
    expect(pair.revPrimer.renderKey).toBe('shared:rev');
  });

  it('keeps legacy id-only selections working', () => {
    const pair = getSelectedPrimerPair(enrichedPrimers, ['fwd', 'rev']);
    expect(pair.fwdPrimer.renderKey).toBe('fwd:site-0');
    expect(pair.revPrimer.renderKey).toBe('rev:site-0');
  });
});

describe('resolveShiftClickPrimer', () => {
  it('selects an amplimer when Shift-clicking an opposite-strand primer in either order', () => {
    const fwdThenRev = resolveShiftClickPrimer({
      clickedPrimer: enrichedPrimers[2], // rev:site-0 (10..13)
      enrichedPrimers,
      selectionMode: 'primer',
      selectedPrimerIds: ['fwd'],
      selectedPrimerSiteKeys: ['fwd:site-0'],
      topology: 'linear',
    });
    expect(fwdThenRev).toEqual({
      selectionMode: 'amplimer',
      selectedPrimerIds: ['fwd', 'rev'],
      selectedPrimerSiteKeys: ['fwd:site-0', 'rev:site-0'],
    });

    const revThenFwd = resolveShiftClickPrimer({
      clickedPrimer: enrichedPrimers[1], // fwd:site-1 (20..23)
      enrichedPrimers,
      selectionMode: 'primer',
      selectedPrimerIds: ['rev'],
      selectedPrimerSiteKeys: ['rev:site-1'],
      topology: 'linear',
    });
    expect(revThenFwd).toEqual({
      selectionMode: 'amplimer',
      selectedPrimerIds: ['fwd', 'rev'],
      selectedPrimerSiteKeys: ['fwd:site-1', 'rev:site-1'],
    });
  });

  it('falls back to single selection for divergent linear pairs, but allows wrap on circular', () => {
    const linearDivergent = resolveShiftClickPrimer({
      clickedPrimer: enrichedPrimers[2], // rev:site-0 (10..13)
      enrichedPrimers,
      selectionMode: 'primer',
      selectedPrimerIds: ['fwd'],
      selectedPrimerSiteKeys: ['fwd:site-1'], // fwd:site-1 (20..23)
      topology: 'linear',
    });
    expect(linearDivergent).toEqual({
      selectionMode: 'primer',
      selectedPrimerIds: ['rev'],
      selectedPrimerSiteKeys: ['rev:site-0'],
    });

    const circularWrap = resolveShiftClickPrimer({
      clickedPrimer: enrichedPrimers[2],
      enrichedPrimers,
      selectionMode: 'primer',
      selectedPrimerIds: ['fwd'],
      selectedPrimerSiteKeys: ['fwd:site-1'],
      topology: 'circular',
    });
    expect(circularWrap).toEqual({
      selectionMode: 'amplimer',
      selectedPrimerIds: ['fwd', 'rev'],
      selectedPrimerSiteKeys: ['fwd:site-1', 'rev:site-0'],
    });
  });

  it('replaces the same-strand primer when Shift-clicking a third primer in amplimer mode', () => {
    const replacedRev = resolveShiftClickPrimer({
      clickedPrimer: enrichedPrimers[3], // rev:site-1 (30..33)
      enrichedPrimers,
      selectionMode: 'amplimer',
      selectedPrimerIds: ['fwd', 'rev'],
      selectedPrimerSiteKeys: ['fwd:site-0', 'rev:site-0'],
      topology: 'linear',
    });
    expect(replacedRev).toEqual({
      selectionMode: 'amplimer',
      selectedPrimerIds: ['fwd', 'rev'],
      selectedPrimerSiteKeys: ['fwd:site-0', 'rev:site-1'],
    });

    const replacedFwd = resolveShiftClickPrimer({
      clickedPrimer: enrichedPrimers[1], // fwd:site-1 (20..23)
      enrichedPrimers,
      selectionMode: 'amplimer',
      selectedPrimerIds: ['fwd', 'rev'],
      selectedPrimerSiteKeys: ['fwd:site-0', 'rev:site-1'],
      topology: 'linear',
    });
    expect(replacedFwd).toEqual({
      selectionMode: 'amplimer',
      selectedPrimerIds: ['fwd', 'rev'],
      selectedPrimerSiteKeys: ['fwd:site-1', 'rev:site-1'],
    });
  });

  it('unselects the clicked primer and keeps the other when Shift-clicking an already-paired primer', () => {
    const keepRev = resolveShiftClickPrimer({
      clickedPrimer: enrichedPrimers[0], // fwd:site-0
      enrichedPrimers,
      selectionMode: 'amplimer',
      selectedPrimerIds: ['fwd', 'rev'],
      selectedPrimerSiteKeys: ['fwd:site-0', 'rev:site-0'],
      topology: 'linear',
    });
    expect(keepRev).toEqual({
      selectionMode: 'primer',
      selectedPrimerIds: ['rev'],
      selectedPrimerSiteKeys: ['rev:site-0'],
    });

    const keepFwd = resolveShiftClickPrimer({
      clickedPrimer: enrichedPrimers[2], // rev:site-0
      enrichedPrimers,
      selectionMode: 'amplimer',
      selectedPrimerIds: ['fwd', 'rev'],
      selectedPrimerSiteKeys: ['fwd:site-0', 'rev:site-0'],
      topology: 'linear',
    });
    expect(keepFwd).toEqual({
      selectionMode: 'primer',
      selectedPrimerIds: ['fwd'],
      selectedPrimerSiteKeys: ['fwd:site-0'],
    });
  });

  it('switches to single selection when Shift-clicking a same-strand primer or from no selection', () => {
    const sameStrand = resolveShiftClickPrimer({
      clickedPrimer: enrichedPrimers[1], // fwd:site-1
      enrichedPrimers,
      selectionMode: 'primer',
      selectedPrimerIds: ['fwd'],
      selectedPrimerSiteKeys: ['fwd:site-0'],
      topology: 'linear',
    });
    expect(sameStrand).toEqual({
      selectionMode: 'primer',
      selectedPrimerIds: ['fwd'],
      selectedPrimerSiteKeys: ['fwd:site-1'],
    });

    const fromNone = resolveShiftClickPrimer({
      clickedPrimer: enrichedPrimers[0],
      enrichedPrimers,
      selectionMode: 'none',
      selectedPrimerIds: [],
      selectedPrimerSiteKeys: [],
      topology: 'linear',
    });
    expect(fromNone).toEqual({
      selectionMode: 'primer',
      selectedPrimerIds: ['fwd'],
      selectedPrimerSiteKeys: ['fwd:site-0'],
    });
  });
});
