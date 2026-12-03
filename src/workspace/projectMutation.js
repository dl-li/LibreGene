import { EMPTY_ARRAY } from './constants';
import { readHiddenAlnNames } from './hiddenAlignments';
import { createProjectSnapshot } from './projectSnapshot';

const FIELD_SETTERS = {
  sequence: 'setSequence',
  features: 'setFeatures',
  enzymes: 'setEnzymes',
  primers: 'setPrimers',
  alignments: 'setAlignments',
  textColorsTop: 'setTextColorsTop',
  textColorsBottom: 'setTextColorsBottom',
  moleculeType: 'setMoleculeType',
  topology: 'setTopologyLive',
  tracePath: 'setTracePath',
  msaRows: 'setRows',
  msaAligned: 'setAligned',
  referenceRowId: 'setReferenceRowId',
};

export function applyProjectMutation(data, setters, { defaultDirty, onError } = {}) {
  if (!data || data.error) {
    onError?.('Project update failed', data?.error || 'Invalid mutation response');
    return false;
  }
  const revision = data.revision;
  const latestRevision = setters.latestRevisionRef?.current;
  if (typeof revision === 'number' && typeof latestRevision === 'number') {
    if (revision < latestRevision) return false;
  }
  const changedFields = Array.isArray(data.changedFields) ? new Set(data.changedFields) : null;
  for (const [field, setterName] of Object.entries(FIELD_SETTERS)) {
    if (data[field] !== undefined && (!changedFields || changedFields.has(field))) {
      setters[setterName]?.(data[field]);
    }
  }
  if (typeof revision === 'number' && setters.latestRevisionRef) {
    setters.latestRevisionRef.current = revision;
  }
  if (data.projects) setters.onProjectsSync?.(data.projects);
  if (typeof data.dirty === 'boolean') setters.setIsDirty?.(data.dirty);
  else if (typeof defaultDirty === 'boolean') setters.setIsDirty?.(defaultDirty);
  // The sequence-edit response leaves the (heavy) enzyme list out; fetch it
  // once the edit has painted instead of blocking on it.
  if (data.enzymesStale === true) setters.onEnzymesStale?.();
  return true;
}

export function applyInitialProject(data, projectId, setters) {
  if (!data || data.error || !data.sequence) return false;
  const alignments = data.alignments || EMPTY_ARRAY;
  const normalized = {
    ...data,
    features: data.features || EMPTY_ARRAY,
    enzymes: data.enzymes || EMPTY_ARRAY,
    primers: data.primers || EMPTY_ARRAY,
    alignments,
    moleculeType: data.moleculeType || 'dna',
    topology: data.topology || 'circular',
    tracePath: data.tracePath || null,
    textColorsTop: data.textColorsTop || EMPTY_ARRAY,
    textColorsBottom: data.textColorsBottom || EMPTY_ARRAY,
  };
  if (!applyProjectMutation(normalized, setters, { defaultDirty: false })) return false;
  if (setters.latestRevisionRef) setters.latestRevisionRef.current = data.revision || 0;
  const hiddenNames = readHiddenAlnNames(projectId);
  setters.setHiddenAlignIds?.(
    alignments.filter((alignment) => hiddenNames.includes(alignment.name)).map((a) => a.id),
  );
  if (setters.baselineSnapshotRef) {
    setters.baselineSnapshotRef.current = createProjectSnapshot(normalized);
  }
  return true;
}
