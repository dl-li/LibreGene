export function featureSelectionStrand(feature) {
  return feature?.strand === '+' || feature?.strand === '-' ? feature.strand : null;
}

export function nextSelectionStrand(strand, doubleStrand) {
  if (doubleStrand) return strand === '-' ? '+' : '-';
  return strand === '-' ? null : '-';
}

export function resolveDisplayedSelectionStrand(selectionStrand, previewStrand = null) {
  return previewStrand ?? selectionStrand;
}

function cutRange(pairs, key) {
  const cuts = pairs.map((pair) => pair[key]);
  if (cuts.some((cut) => !Number.isFinite(cut))) return null;
  const start = Math.min(...cuts);
  const end = Math.max(...cuts) - 1;
  return start <= end ? { start, end } : null;
}

export function enzymeFragmentRanges(enzymes, selectedEnzymeIds) {
  if (selectedEnzymeIds.length !== 2) return null;
  const pairs = selectedEnzymeIds.map((entryId) => {
    for (const enzyme of enzymes) {
      const enzymePairs = enzyme.cutPairs || [
        { topCutIndex: enzyme.cutIndex, botCutIndex: enzyme.botCutIndex },
      ];
      for (let i = 0; i < enzymePairs.length; i++) {
        if (
          entryId === `${enzyme.id}_p${i}` ||
          (enzymePairs.length === 1 && entryId === enzyme.id)
        ) {
          return enzymePairs[i];
        }
      }
    }
    return null;
  });
  if (pairs.some((pair) => !pair)) return null;
  return {
    sense: cutRange(pairs, 'topCutIndex'),
    antisense: cutRange(pairs, 'botCutIndex'),
  };
}

export function listenForStandaloneModifier({ target, canToggle, isIgnored, onToggle }) {
  let press = null;
  const onKeyDown = (e) => {
    const isModifier = e.key === 'Shift' || e.key === 'Alt';
    if (!isModifier) {
      if (press) press.used = true;
      return;
    }
    if (e.repeat) return;
    if (press) {
      press.used = true;
      return;
    }
    if (!canToggle || isIgnored(e.target)) {
      press = null;
      return;
    }
    if (e.key === 'Alt') e.preventDefault();
    press = { key: e.key, used: false };
  };
  const onKeyUp = (e) => {
    if (!press || press.key !== e.key) return;
    const completed = press;
    press = null;
    if (completed.used || !canToggle || isIgnored(e.target)) return;
    e.preventDefault();
    onToggle();
  };
  const onMouseDown = () => {
    if (press) press.used = true;
  };
  const cancel = () => {
    press = null;
  };
  target.addEventListener('keydown', onKeyDown);
  target.addEventListener('keyup', onKeyUp);
  target.addEventListener('mousedown', onMouseDown, true);
  target.addEventListener('blur', cancel);
  return () => {
    cancel();
    target.removeEventListener('keydown', onKeyDown);
    target.removeEventListener('keyup', onKeyUp);
    target.removeEventListener('mousedown', onMouseDown, true);
    target.removeEventListener('blur', cancel);
  };
}
