// Per-file alignment visibility, keyed by project path. Track names are stored
// instead of positional ids, which shift when a track is removed.
const HIDDEN_ALN_KEY = 'hiddenAlignments';

function readStore(key) {
  try {
    const all = JSON.parse(localStorage.getItem(key));
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

function writeStore(key, all) {
  try {
    localStorage.setItem(key, JSON.stringify(all));
  } catch {
    // storage may be unavailable; memory just won't persist
  }
}

export function readHiddenAlnNames(pid) {
  const names = readStore(HIDDEN_ALN_KEY)[pid];
  return Array.isArray(names) ? names : [];
}

export function writeHiddenAlnNames(pid, names) {
  if (!pid) return;
  const all = readStore(HIDDEN_ALN_KEY);
  if (names.length) all[pid] = names;
  else delete all[pid];
  writeStore(HIDDEN_ALN_KEY, all);
}

export function copyAlignmentVisibility(sourcePid, targetPid) {
  if (!sourcePid || !targetPid || sourcePid === targetPid) return;
  writeHiddenAlnNames(targetPid, readHiddenAlnNames(sourcePid));
}

export function shouldRevealAlignments(showAlignments, alignments, hiddenAlignIds) {
  return (
    !showAlignments &&
    alignments.length > 0 &&
    alignments.every((alignment) => hiddenAlignIds.includes(alignment.id))
  );
}
