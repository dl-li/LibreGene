import { beforeEach, describe, expect, it, vi } from 'vitest';
import useProjectMutations, { requirePrimerMutationData } from '../workspace/useProjectMutations';
import { applyInitialProject, applyProjectMutation } from '../workspace/projectMutation';
import { transformSequence as transformSequenceCommand } from '../tauriApi';

vi.mock('react', () => ({
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }),
}));

vi.mock('../tauriApi', async (importOriginal) => ({
  ...(await importOriginal()),
  transformSequence: vi.fn(),
}));

function MutationsHarness(props) {
  return useProjectMutations(props);
}

beforeEach(() => {
  transformSequenceCommand.mockReset();
});

describe('sequence transform mutations', () => {
  it.each([
    ['reverseComplement', undefined],
    ['resetOrigin', 2],
  ])('refreshes recomputed enzymes after %s', async (operation, newOrigin) => {
    const onEnzymesStale = vi.fn();
    transformSequenceCommand.mockResolvedValue({
      revision: 1,
      changedFields: ['sequence'],
      sequence: 'GGATCCGAATTC',
      enzymesStale: true,
    });
    const mutations = MutationsHarness({
      agentLockedRef: { current: false },
      operationGenRef: { current: 0 },
      projectIdRef: { current: 'project' },
      latestRevisionRef: { current: 0 },
      myPrimerBinding: { results: [] },
      myPrimers: [],
      primers: [],
      onEnzymesStale,
    });

    await expect(mutations.transformProjectSequence(operation, newOrigin)).resolves.toBe(true);

    expect(transformSequenceCommand).toHaveBeenCalledWith('project', operation, newOrigin);
    expect(onEnzymesStale).toHaveBeenCalledTimes(1);
  });
});

describe('primer mutation responses', () => {
  it('accepts a response containing the updated primers', () => {
    const data = { primers: [] };
    expect(requirePrimerMutationData(data)).toBe(data);
  });

  it('surfaces backend business errors to the dialog', () => {
    expect(() => requirePrimerMutationData({ error: 'Duplicate primer name' })).toThrow(
      'Duplicate primer name',
    );
  });

  it('rejects missing or malformed responses instead of reporting success', () => {
    expect(() => requirePrimerMutationData(null)).toThrow('Primer update failed');
    expect(() => requirePrimerMutationData({})).toThrow('Primer update failed');
  });
});

describe('initial project loading', () => {
  it('hydrates an empty workspace when initial data arrives after mounting', () => {
    const setSequence = vi.fn();
    const setFeatures = vi.fn();
    const setHiddenAlignIds = vi.fn();
    const setIsDirty = vi.fn();
    const latestRevisionRef = { current: 0 };
    const baselineSnapshotRef = { current: null };
    const data = {
      sequence: 'ACGT',
      features: [{ id: 'feature', name: 'Feature', start: 0, end: 3 }],
      alignments: [{ id: 'alignment', name: 'Read' }],
      revision: 7,
      dirty: false,
    };

    expect(
      applyInitialProject(data, '/tmp/late.gbk', {
        latestRevisionRef,
        baselineSnapshotRef,
        setSequence,
        setFeatures,
        setHiddenAlignIds,
        setIsDirty,
      }),
    ).toBe(true);

    expect(setSequence).toHaveBeenCalledWith('ACGT');
    expect(setFeatures).toHaveBeenCalledWith(data.features);
    expect(setHiddenAlignIds).toHaveBeenCalledWith([]);
    expect(setIsDirty).toHaveBeenCalledWith(false);
    expect(latestRevisionRef.current).toBe(7);
    expect(baselineSnapshotRef.current.sequence).toBe('ACGT');
    expect(baselineSnapshotRef.current.features).toEqual(data.features);
  });

  it('requests deferred enzymes while hydrating the opening snapshot', () => {
    const onEnzymesStale = vi.fn();
    expect(
      applyInitialProject(
        { sequence: 'ACGT', revision: 1, enzymesStale: true },
        '/tmp/deferred.gbk',
        { latestRevisionRef: { current: 0 }, onEnzymesStale },
      ),
    ).toBe(true);
    expect(onEnzymesStale).toHaveBeenCalledTimes(1);
  });

  it('rejects an opening snapshot that is older than the current edit', () => {
    const setSequence = vi.fn();
    const latestRevisionRef = { current: 8 };
    const baselineSnapshotRef = { current: { sequence: 'TTTT' } };

    expect(
      applyInitialProject({ sequence: 'AAAA', revision: 7, dirty: false }, '/tmp/rekeyed.gbk', {
        latestRevisionRef,
        baselineSnapshotRef,
        setSequence,
      }),
    ).toBe(false);
    expect(setSequence).not.toHaveBeenCalled();
    expect(latestRevisionRef.current).toBe(8);
    expect(baselineSnapshotRef.current.sequence).toBe('TTTT');
  });
});

describe('unified project mutation application', () => {
  it('applies only declared fields and backend dirty/revision metadata', () => {
    const calls = [];
    const latestRevisionRef = { current: 4 };
    const applied = applyProjectMutation(
      {
        revision: 5,
        dirty: false,
        changedFields: ['primers'],
        primers: [{ id: 'p' }],
        enzymes: [{ id: 'ignored' }],
        projects: [{ id: 'project' }],
      },
      {
        latestRevisionRef,
        setPrimers: (value) => calls.push(['primers', value]),
        setEnzymes: (value) => calls.push(['enzymes', value]),
        setIsDirty: (value) => calls.push(['dirty', value]),
        onProjectsSync: (value) => calls.push(['projects', value]),
      },
    );
    expect(applied).toBe(true);
    expect(calls).toEqual([
      ['primers', [{ id: 'p' }]],
      ['projects', [{ id: 'project' }]],
      ['dirty', false],
    ]);
    expect(latestRevisionRef.current).toBe(5);
  });

  it('requests the omitted enzyme list after a sequence edit', () => {
    const onEnzymesStale = vi.fn();
    applyProjectMutation(
      { revision: 6, changedFields: ['sequence'], sequence: 'AAAA', enzymesStale: true },
      {
        latestRevisionRef: { current: 5 },
        setSequence: () => {},
        onEnzymesStale,
      },
    );
    expect(onEnzymesStale).toHaveBeenCalledTimes(1);
  });

  it('does not refresh enzymes when the sequence did not change', () => {
    const onEnzymesStale = vi.fn();
    applyProjectMutation(
      { revision: 6, changedFields: ['sequence'], sequence: 'AAAA', enzymesStale: false },
      {
        latestRevisionRef: { current: 5 },
        setSequence: () => {},
        onEnzymesStale,
      },
    );
    expect(onEnzymesStale).not.toHaveBeenCalled();
  });

  it('rejects stale revisions and reports malformed responses', () => {
    const setSequence = vi.fn();
    const onError = vi.fn();
    expect(
      applyProjectMutation(
        { sequence: 'AAAA', revision: 3 },
        { latestRevisionRef: { current: 4 }, setSequence },
      ),
    ).toBe(false);
    expect(setSequence).not.toHaveBeenCalled();
    expect(applyProjectMutation({ error: 'denied' }, {}, { onError })).toBe(false);
    expect(onError).toHaveBeenCalledWith('Project update failed', 'denied');
  });
});
