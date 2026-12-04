import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import MsaWorkspace from '../msa/MsaWorkspace';
import { applyMsaProjectMutation } from '../msa/msaProjectState';

describe('MSA project updates', () => {
  it('does not let the opening snapshot overwrite edits after Save As rekeying', () => {
    const latestRevisionRef = { current: 0 };
    const setRows = vi.fn();
    const editedRows = [{ id: 'edited', sequence: 'TTTT' }];
    const openingRows = [{ id: 'opening', sequence: 'AAAA' }];
    const setters = { latestRevisionRef, setRows };

    expect(
      applyMsaProjectMutation(
        { revision: 8, msaRows: editedRows, moleculeType: 'dna', msaAligned: false },
        setters,
      )?.rows,
    ).toBe(editedRows);
    expect(
      applyMsaProjectMutation(
        { revision: 7, msaRows: openingRows, moleculeType: 'dna', msaAligned: false },
        setters,
      ),
    ).toBeNull();

    expect(setRows).toHaveBeenCalledTimes(1);
    expect(setRows).toHaveBeenCalledWith(editedRows);
    expect(latestRevisionRef.current).toBe(8);
  });
});

describe('MsaWorkspace layout', () => {
  it('reserves space for the collapsed sidebar rail', () => {
    const html = renderToString(
      React.createElement(MsaWorkspace, {
        projectId: '/tmp/test.msa.fa',
        projectName: 'test.msa.fa',
        initialData: {
          msaRows: [{ id: 'a', name: 'alpha', sequence: 'ACGT', alignedSequence: 'ACGT' }],
          moleculeType: 'dna',
          msaAligned: true,
        },
        hidden: false,
        leftViewportInset: 48,
        onDirtyChange: () => {},
        registerHandle: () => {},
        onProjectsSync: () => {},
        onRekey: () => {},
      }),
    );
    expect(html).toContain('padding-left:48px');
    expect(html).toContain('title="Save options"');
  });
});
