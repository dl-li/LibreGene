import CodonTableIcon from './CodonTableIcon';
import CodonTableWindow from './CodonTableWindow';

const codonTablePlugin = {
  id: 'codonTable',
  name: 'Codon Table',
  description: 'Codon usage frequencies and preferred codons for common organisms',
  version: '1.0.0',
  author: 'dl-li',
  distributable: true,
  notForProtein: true,
  dialogVisible: ({ isTauri }) => isTauri,
  sidebarItems: [
    {
      windowKey: 'codon-table',
      label: 'Codon Table',
      tooltip: 'Open codon usage table',
      icon: CodonTableIcon,
    },
  ],
  window: {
    label: 'codon-table',
    title: 'LibreGene Codon Table',
    width: 1160,
    height: 768,
    minWidth: 940,
    minHeight: 680,
    center: true,
    component: CodonTableWindow,
  },
};

export default codonTablePlugin;
