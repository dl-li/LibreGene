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

export function canFormAmplimer(fwdPrimer, revPrimer, topology = 'linear') {
  if (!fwdPrimer || !revPrimer) return false;
  if (!fwdPrimer.isFwd || revPrimer.isFwd) return false;
  if (topology !== 'circular' && fwdPrimer.matchEnd >= revPrimer.matchStart) return false;
  return true;
}

function samePrimerSite(a, b) {
  return a?.id === b?.id && primerSiteKey(a) === primerSiteKey(b);
}

function singlePrimerSelection(primer) {
  return {
    selectionMode: 'primer',
    selectedPrimerIds: [primer.id],
    selectedPrimerSiteKeys: [primerSiteKey(primer)],
  };
}

function pairPrimerSelection(first, second, topology = 'linear') {
  const fwdPrimer = first.isFwd ? first : second;
  const revPrimer = first.isFwd ? second : first;
  if (!canFormAmplimer(fwdPrimer, revPrimer, topology)) return null;
  return {
    selectionMode: 'amplimer',
    selectedPrimerIds: [fwdPrimer.id, revPrimer.id],
    selectedPrimerSiteKeys: [primerSiteKey(fwdPrimer), primerSiteKey(revPrimer)],
  };
}

export function resolveShiftClickPrimer({
  clickedPrimer,
  enrichedPrimers,
  selectionMode,
  selectedPrimerIds = [],
  selectedPrimerSiteKeys = [],
  topology = 'linear',
}) {
  if (!clickedPrimer) {
    return {
      selectionMode: 'none',
      selectedPrimerIds: [],
      selectedPrimerSiteKeys: [],
    };
  }

  if (selectionMode === 'amplimer' && selectedPrimerIds.length === 2) {
    const pair = getSelectedPrimerPair(enrichedPrimers, selectedPrimerIds, selectedPrimerSiteKeys);
    if (!pair) return singlePrimerSelection(clickedPrimer);
    const { fwdPrimer, revPrimer } = pair;
    if (samePrimerSite(clickedPrimer, fwdPrimer)) {
      return singlePrimerSelection(revPrimer);
    }
    if (samePrimerSite(clickedPrimer, revPrimer)) {
      return singlePrimerSelection(fwdPrimer);
    }
    const nextPair = clickedPrimer.isFwd
      ? pairPrimerSelection(clickedPrimer, revPrimer, topology)
      : pairPrimerSelection(fwdPrimer, clickedPrimer, topology);
    return nextPair || singlePrimerSelection(clickedPrimer);
  }

  if (selectionMode === 'primer' && selectedPrimerIds.length === 1) {
    const currentPrimer = findSelectedPrimer(
      enrichedPrimers,
      selectedPrimerIds[0],
      selectedPrimerSiteKeys[0],
    );
    if (!currentPrimer || samePrimerSite(clickedPrimer, currentPrimer)) {
      return singlePrimerSelection(clickedPrimer);
    }
    if (clickedPrimer.isFwd !== currentPrimer.isFwd) {
      return (
        pairPrimerSelection(currentPrimer, clickedPrimer, topology) ||
        singlePrimerSelection(clickedPrimer)
      );
    }
  }

  return singlePrimerSelection(clickedPrimer);
}

export function buildAmplimer(fwdPrimer, revPrimer, cleanSeq, topology = 'linear') {
  if (!canFormAmplimer(fwdPrimer, revPrimer, topology)) return null;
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
