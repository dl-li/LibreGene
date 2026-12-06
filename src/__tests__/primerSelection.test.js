import { describe, expect, it } from 'vitest';
import {
  buildAmplimer,
  findSelectedPrimer,
  getSelectedPrimerPair,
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
