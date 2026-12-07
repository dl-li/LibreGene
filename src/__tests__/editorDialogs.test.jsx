import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const { primerAlignmentDialog, primerDesignDialog } = vi.hoisted(() => ({
  primerAlignmentDialog: vi.fn(() => null),
  primerDesignDialog: vi.fn(() => null),
}));

vi.mock('../dialogs/FeatureInfoDialog', () => ({ default: () => null }));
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
});
