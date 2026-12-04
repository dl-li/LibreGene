import { applyProjectMutation } from '../workspace/projectMutation';

export function snapshotOf(data) {
  return {
    rows: data.msaRows || data.rows || [],
    moleculeType: data.moleculeType || 'dna',
    aligned: data.msaAligned ?? data.aligned ?? false,
    referenceRowId: data.referenceRowId || null,
  };
}

export function snapshotKey(snapshot) {
  return JSON.stringify({
    rows: snapshot.rows,
    moleculeType: snapshot.moleculeType,
    aligned: snapshot.aligned,
  });
}

export function applyMsaProjectMutation(data, setters) {
  if (!applyProjectMutation(data, setters)) return null;
  return snapshotOf(data);
}
