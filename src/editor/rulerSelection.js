import { getSelectedPrimerPair } from './primerSelection';

export function translationSelectionBases(translationSel, cdsFeatureData) {
  const bases = new Set();
  if (!translationSel) return bases;
  const cds = cdsFeatureData[translationSel.featureId];
  if (!cds) return bases;
  const start = Math.min(translationSel.startCodon, translationSel.endCodon);
  const end = Math.max(translationSel.startCodon, translationSel.endCodon);
  for (let i = start; i <= end; i++) {
    const codon = cds.trans[i];
    if (!codon) continue;
    for (const base of codon.bases) bases.add(base);
  }
  return bases;
}

function contiguousRanges(bases) {
  const sorted = [...bases].sort((a, b) => a - b);
  const ranges = [];
  for (const base of sorted) {
    const previous = ranges[ranges.length - 1];
    if (previous && base === previous.end + 1) previous.end = base;
    else ranges.push({ start: base, end: base });
  }
  return ranges;
}

function intersectRanges(ranges, other) {
  const intersections = [];
  for (const range of ranges) {
    for (const bottom of other) {
      const start = Math.max(range.start, bottom.start);
      const end = Math.min(range.end, bottom.end);
      if (start <= end) intersections.push({ start, end });
    }
  }
  return intersections;
}

export function amplimerSelectionRanges({
  selectedPrimerIds,
  selectedPrimerSiteKeys,
  enrichedPrimers,
  cleanSeq,
  topology,
}) {
  const pair = getSelectedPrimerPair(enrichedPrimers, selectedPrimerIds, selectedPrimerSiteKeys);
  if (!pair) return [];
  const { fwdPrimer, revPrimer } = pair;
  const range = (start, end) => {
    if (start > end || start >= cleanSeq.length || end < 0) return null;
    return { start, end };
  };
  if (topology === 'circular' && fwdPrimer.matchEnd >= revPrimer.matchStart) {
    return [
      range(fwdPrimer.matchEnd + 1, cleanSeq.length - 1),
      revPrimer.matchStart > 0 ? range(0, revPrimer.matchStart - 1) : null,
    ].filter(Boolean);
  }
  const result = range(fwdPrimer.matchEnd + 1, revPrimer.matchStart - 1);
  return result ? [result] : [];
}

export function rulerSelectionRanges({
  hasSelection,
  selectionMode,
  selStart,
  selEnd,
  selectionSegments,
  bottomSelectionRange,
  selectionStrand,
  translationSel,
  cdsFeatureData,
  selectedPrimerIds,
  selectedPrimerSiteKeys,
  enrichedPrimers,
  cleanSeq,
  topology,
}) {
  if (hasSelection) {
    if (selectionStrand === '+' || selectionStrand === '-') return [];
    const ranges = selectionSegments || [{ start: selStart, end: selEnd }];
    return bottomSelectionRange ? intersectRanges(ranges, [bottomSelectionRange]) : ranges;
  }
  if (selectionMode === 'translation') {
    return contiguousRanges(translationSelectionBases(translationSel, cdsFeatureData));
  }
  if (selectionMode === 'amplimer') {
    return amplimerSelectionRanges({
      selectedPrimerIds,
      selectedPrimerSiteKeys,
      enrichedPrimers,
      cleanSeq,
      topology,
    });
  }
  return [];
}
