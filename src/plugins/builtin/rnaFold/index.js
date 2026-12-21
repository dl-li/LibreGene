import RnaFoldWindow from './RnaFoldWindow';

const rnaFoldPlugin = {
  id: 'rnaFold',
  name: 'RNA Folding',
  description: 'Predict MFE secondary structure (Turner 2004)',
  version: '1.0.0',
  // RNA-only: MFE secondary-structure prediction is meaningful only for
  // single-stranded RNA projects.
  rnaOnly: true,
  dialogVisible: ({ isTauri }) => isTauri,
  // Entry point is the "Folding" button in EditorNavMenu,
  // wired via SequenceEditor.onOpenRnaFold, not the sidebar.
  sidebarItems: [],
  window: {
    label: 'rna-fold',
    title: 'LibreGene RNA Secondary Structure',
    width: 1000,
    height: 760,
    minWidth: 640,
    minHeight: 480,
    component: RnaFoldWindow,
  },
};

export default rnaFoldPlugin;
