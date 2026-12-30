import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const { featureInfoDialog, primerAlignmentDialog, primerDesignDialog } = vi.hoisted(() => ({
  featureInfoDialog: vi.fn(() => null),
  primerAlignmentDialog: vi.fn(() => null),
  primerDesignDialog: vi.fn(() => null),
}));

vi.mock('../dialogs/FeatureInfoDialog', () => ({ default: featureInfoDialog }));
vi.mock('../dialogs/EnzymeDetailDialog', () => ({ default: () => null }));
vi.mock('../dialogs/PrimerAlignmentDialog', () => ({ default: primerAlignmentDialog }));
vi.mock('../plugins/builtin/primerDesign/PrimerDesignDialog', () => ({
  default: primerDesignDialog,
}));

import EditorDialogs from '../editor/EditorDialogs';

describe('EditorDialogs project commands', () => {
  it('forwards projectId to both project-scoped primer dialogs', () => {
    const projectId = '/tmp/example.libregene.gbk';

    renderToString(
      <EditorDialogs
        featureInfoFeature={null}
        createFeatureLoc={null}
        features={[]}
        moleculeType="dna"
        enzymeDetailRecord={null}
        enzymeDbRef={{ current: [] }}
        providerIndexRef={{ current: null }}
        enzymeDetailCutSites={[]}
        cleanSeq="ACGT"
        primerAlignmentPrimer={null}
        createPrimerSeq={null}
        primerAlignmentCache={{}}
        primers={[]}
        projectId={projectId}
        designDialog={{ mode: 'amplify', segments: [{ start: 0, end: 3 }] }}
      />,
    );

    expect(primerAlignmentDialog.mock.calls[0][0].projectId).toBe(projectId);
    expect(primerDesignDialog.mock.calls[0][0].projectId).toBe(projectId);
  });

  it('keeps project-editing dialogs closed while an MCP agent holds the lock', () => {
    featureInfoDialog.mockClear();
    primerAlignmentDialog.mockClear();
    primerDesignDialog.mockClear();

    renderToString(
      <EditorDialogs
        agentLocked
        featureInfoFeature={{ id: 'f1', name: 'Feature 1' }}
        createFeatureLoc=""
        features={[]}
        moleculeType="dna"
        enzymeDetailRecord={null}
        enzymeDbRef={{ current: [] }}
        providerIndexRef={{ current: null }}
        enzymeDetailCutSites={[]}
        cleanSeq="ACGT"
        primerAlignmentPrimer={{ id: 'p1' }}
        createPrimerSeq=""
        primerAlignmentCache={{}}
        primers={[]}
        projectId="/tmp/locked.libregene.gbk"
        designDialog={{ mode: 'amplify', segments: [{ start: 0, end: 3 }] }}
      />,
    );

    expect(featureInfoDialog.mock.calls[0][0].open).toBe(false);
    expect(primerAlignmentDialog.mock.calls[0][0].open).toBe(false);
    expect(primerDesignDialog.mock.calls[0][0].open).toBe(false);
  });
});
