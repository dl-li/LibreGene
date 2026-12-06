import { matchedSeqOf, reverseComplement } from './seqUtils';

export function primerSiteKey(primer) {
  return primer?.renderKey || primer?.id;
}

export function findSelectedPrimer(enrichedPrimers, id, siteKey) {
  if (siteKey) {
    return (enrichedPrimers || []).find(
      (primer) => primer.id === id && primerSiteKey(primer) === siteKey,
    );
  }
  return (enrichedPrimers || []).find((primer) => primer.id === id);
}

export function getSelectedPrimerPair(
  enrichedPrimers,
  selectedPrimerIds,
  selectedPrimerSiteKeys = [],
) {
  if (selectedPrimerIds.length !== 2) return null;
  const first = findSelectedPrimer(
    enrichedPrimers,
    selectedPrimerIds[0],
    selectedPrimerSiteKeys[0],
  );
  const second = findSelectedPrimer(
    enrichedPrimers,
    selectedPrimerIds[1],
    selectedPrimerSiteKeys[1],
  );
  if (!first || !second) return null;
  const fwdPrimer = first.isFwd ? first : second;
  const revPrimer = first.isFwd ? second : first;
  if (fwdPrimer.isFwd && !revPrimer.isFwd) return { fwdPrimer, revPrimer };
  return null;
}

export function buildAmplimer(fwdPrimer, revPrimer, cleanSeq, topology = 'linear') {
  if (topology !== 'circular' && fwdPrimer.matchEnd >= revPrimer.matchStart) return null;
  const fSeq = fwdPrimer.primerSeq || matchedSeqOf(fwdPrimer, cleanSeq);
  const rSeq = revPrimer.primerSeq || matchedSeqOf(revPrimer, cleanSeq);
  const intervening =
    fwdPrimer.matchEnd < revPrimer.matchStart
      ? cleanSeq.substring(fwdPrimer.matchEnd + 1, revPrimer.matchStart)
      : cleanSeq.substring(fwdPrimer.matchEnd + 1) + cleanSeq.substring(0, revPrimer.matchStart);
  return {
    intervening,
    length: fSeq.length + intervening.length + rSeq.length,
    sequence: fSeq + intervening + reverseComplement(rSeq),
  };
}

export function primerTmSite(primer) {
  return primer?.bindingSite || primer?.bindingSites?.[0];
}
