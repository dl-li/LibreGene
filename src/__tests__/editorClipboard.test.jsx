import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useEditorClipboard from '../editor/useEditorClipboard';

let clipboard;
let writeText;

function ClipboardHarness(props) {
  clipboard = useEditorClipboard(props);
  return null;
}

function renderClipboard(overrides = {}) {
  renderToString(
    <ClipboardHarness
      cleanSeq="AAACCCGGGTTT"
      features={[{ id: 'cds', ftype: 'CDS', strand: '-' }]}
      primers={[]}
      translationSel={{ featureId: 'cds', startCodon: 0, endCodon: 1 }}
      cdsFeatureDataRef={{
        current: {
          cds: {
            codingBases: [8, 7, 6, 5, 4, 3],
            trans: [
              { aa: 'M', bases: [8, 7, 6] },
              { aa: 'K', bases: [5, 4, 3] },
            ],
          },
        },
      }}
      hasSelection={false}
      selStart={null}
      selEnd={null}
      selectionSegments={null}
      selectionStrand={null}
      hasTranslationSelection
      selectionMode="translation"
      translationBaseRange={() => [3, 8]}
      selWraps={false}
      cursorIndex={null}
      hidden
      selectedPrimerIds={[]}
      selectedPrimerSiteKeys={[]}
      enrichedPrimers={[]}
      topology="linear"
      enzymes={[]}
      isEnzymeSelection={false}
      selectedEnzymeIds={[]}
      {...overrides}
    />,
  );
  return clipboard;
}

describe('useEditorClipboard', () => {
  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('copies plus-strand DNA by default for a reverse-strand CDS translation selection', () => {
    renderClipboard().copySelection();

    expect(writeText).toHaveBeenCalledWith('CCCGGG');
  });

  it('copies the negative strand by default when a codon selection selects the negative strand', () => {
    const clipboard = renderClipboard({
      cleanSeq: 'ACGTTGCATGCA',
      selectionStrand: '-',
      translationSel: { featureId: 'cds', startCodon: 0, endCodon: 0 },
      cdsFeatureDataRef: {
        current: {
          cds: {
            codingBases: [4, 3, 2],
            trans: [{ aa: 'M', bases: [4, 3, 2] }],
          },
        },
      },
    });

    clipboard.copySelection();
    expect(writeText).toHaveBeenLastCalledWith('AAC');

    clipboard.copySelection('sense');
    expect(writeText).toHaveBeenLastCalledWith('GTT');
  });

  it('keeps explicit translation copy available', () => {
    renderClipboard().copySelection('translation');

    expect(writeText).toHaveBeenCalledWith('MK');
  });

  it('copies RNA sequence verbatim and its complement in the RNA alphabet', () => {
    const clipboard = renderClipboard({
      moleculeType: 'rna',
      cleanSeq: 'AAACGU',
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'text',
      hasSelection: true,
      selStart: 0,
      selEnd: 5,
    });

    clipboard.copySelection('sense');
    expect(writeText).toHaveBeenLastCalledWith('AAACGU');

    clipboard.copySelection('antisense');
    expect(writeText).toHaveBeenLastCalledWith('ACGUUU');
  });

  it('copies a direct text selection in plus-strand order by default', () => {
    const clipboard = renderClipboard({
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'text',
      hasSelection: true,
      selStart: 0,
      selEnd: 3,
    });

    clipboard.copySelection();
    expect(writeText).toHaveBeenLastCalledWith('AAAC');

    clipboard.copySelection('antisense');
    expect(writeText).toHaveBeenLastCalledWith('GTTT');
  });

  it('copies an origin-wrapping selection in displayed plus-strand order', () => {
    renderClipboard({
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'text',
      hasSelection: true,
      selStart: 9,
      selEnd: 1,
      selWraps: true,
      topology: 'circular',
    }).copySelection();

    expect(writeText).toHaveBeenCalledWith('TTTAA');
  });

  it('copies only the displayed segments of a segmented feature selection', () => {
    const clipboard = renderClipboard({
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'text',
      hasSelection: true,
      selStart: 1,
      selEnd: 7,
      selectionSegments: [
        { start: 1, end: 2 },
        { start: 6, end: 7 },
      ],
    });

    clipboard.copySelection();
    expect(writeText).toHaveBeenLastCalledWith('AAGG');

    clipboard.copySelection('antisense');
    expect(writeText).toHaveBeenLastCalledWith('CCTT');
  });

  it('copies a single wrapping segment across the origin in join order', () => {
    const clipboard = renderClipboard({
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'text',
      hasSelection: true,
      selStart: 10,
      selEnd: 2,
      selectionSegments: [{ start: 10, end: 2 }],
      selWraps: true,
      topology: 'circular',
    });

    clipboard.copySelection();
    expect(writeText).toHaveBeenLastCalledWith('TTAAA');

    clipboard.copySelection('antisense');
    expect(writeText).toHaveBeenLastCalledWith('TTTAA');
  });

  it('copies the selected amino acids underlying plus-strand bases across exons', () => {
    renderClipboard({
      cdsFeatureDataRef: {
        current: {
          cds: {
            codingBases: [10, 9, 8, 3, 2, 1],
            trans: [
              { aa: 'M', bases: [10, 9, 8] },
              { aa: 'K', bases: [3, 2, 1] },
            ],
          },
        },
      },
    }).copySelection();

    expect(writeText).toHaveBeenCalledWith('AACGTT');
  });

  it.each([
    ['+', [8, 9, 10, 11, 0, 1]],
    ['-', [1, 0, 11, 10, 9, 8]],
  ])('preserves origin-wrapping plus-strand order for a %s CDS', (strand, codingBases) => {
    const clipboard = renderClipboard({
      features: [{ id: 'cds', ftype: 'CDS', strand }],
      cdsFeatureDataRef: {
        current: {
          cds: {
            codingBases,
            trans: [
              { aa: 'M', bases: codingBases.slice(0, 3) },
              { aa: 'K', bases: codingBases.slice(3, 6) },
            ],
          },
        },
      },
    });

    clipboard.copySelection();
    expect(writeText).toHaveBeenLastCalledWith('GTTTAA');

    clipboard.copySelection('antisense');
    expect(writeText).toHaveBeenLastCalledWith('TTAAAC');
  });

  it.each([
    [true, 'AACC'],
    [false, 'GGTT'],
  ])("copies the selected primer's own 5'→3' sequence (forward=%s)", (isFwd, primerSeq) => {
    const primer = {
      id: 'p1',
      renderKey: 'p1:0',
      primerSeq,
      matchStart: 1,
      matchEnd: 4,
      matchSegs: [{ start: 1, end: 4 }],
      isFwd,
    };
    renderClipboard({
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'primer',
      selectedPrimerIds: ['p1'],
      selectedPrimerSiteKeys: ['p1:0'],
      enrichedPrimers: [primer],
    }).copySelection();

    expect(writeText).toHaveBeenLastCalledWith(primerSeq);
  });

  it.each([
    [true, 'AACC'],
    [false, 'GGTT'],
  ])('derives a missing primer sequence in its own orientation (forward=%s)', (isFwd, expected) => {
    const primer = {
      id: 'p1',
      renderKey: 'p1:0',
      matchStart: 1,
      matchEnd: 4,
      matchSegs: [{ start: 1, end: 4 }],
      isFwd,
    };
    renderClipboard({
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'primer',
      selectedPrimerIds: ['p1'],
      selectedPrimerSiteKeys: ['p1:0'],
      enrichedPrimers: [primer],
    }).copySelection();

    expect(writeText).toHaveBeenLastCalledWith(expected);
  });

  it('copies the explicitly right-clicked reverse primer instead of an older text selection', () => {
    const primer = {
      id: 'p2',
      primerSeq: 'GGTT',
      matchStart: 1,
      matchEnd: 4,
      isFwd: false,
    };
    renderClipboard({
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'text',
      hasSelection: true,
      selStart: 9,
      selEnd: 11,
    }).copySelection('sense', { primer });

    expect(writeText).toHaveBeenCalledWith('GGTT');
  });

  it('uses the explicitly right-clicked enzyme range instead of an older selection', () => {
    const clipboard = renderClipboard({
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'text',
      hasSelection: true,
      selStart: 0,
      selEnd: 3,
    });

    clipboard.copySelection('sense', { selStart: 6, selEnd: 8 });
    expect(writeText).toHaveBeenLastCalledWith('GGG');

    clipboard.copySelection('antisense', { selStart: 6, selEnd: 8 });
    expect(writeText).toHaveBeenLastCalledWith('CCC');
  });

  it('copies the explicitly right-clicked feature sequence and translation', () => {
    const feature = {
      id: 'cds',
      start: 1,
      end: 7,
      segments: [
        { start: 1, end: 2 },
        { start: 6, end: 7 },
      ],
    };
    const clipboard = renderClipboard({
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'text',
      hasSelection: true,
      selStart: 0,
      selEnd: 3,
    });

    clipboard.copySelection('sense', { feature });
    expect(writeText).toHaveBeenLastCalledWith('AAGG');

    clipboard.copySelection('translation', { feature });
    expect(writeText).toHaveBeenLastCalledWith('MK');
  });

  it('uses the selected negative strand for default copy and preserves explicit strand choices', () => {
    const clipboard = renderClipboard({
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'text',
      hasSelection: true,
      selStart: 0,
      selEnd: 3,
      selectionStrand: '-',
    });

    clipboard.copySelection();
    expect(writeText).toHaveBeenLastCalledWith('GTTT');

    clipboard.copySelection('sense');
    expect(writeText).toHaveBeenLastCalledWith('AAAC');

    clipboard.copySelection('antisense');
    expect(writeText).toHaveBeenLastCalledWith('GTTT');
  });

  it('copies a two-enzyme fragment between the requested strand cuts', () => {
    const clipboard = renderClipboard({
      translationSel: null,
      hasTranslationSelection: false,
      selectionMode: 'text',
      hasSelection: true,
      selStart: 4,
      selEnd: 11,
      selectionStrand: '-',
      isEnzymeSelection: true,
      selectedEnzymeIds: ['e1_p0', 'e2_p0'],
      enzymes: [
        { id: 'e1', cutIndex: 2, botCutIndex: 4 },
        { id: 'e2', cutIndex: 10, botCutIndex: 12 },
      ],
    });

    clipboard.copySelection();
    expect(writeText).toHaveBeenLastCalledWith('AAACCCGG');

    clipboard.copySelection('sense');
    expect(writeText).toHaveBeenLastCalledWith('ACCCGGGT');

    clipboard.copySelection('antisense');
    expect(writeText).toHaveBeenLastCalledWith('AAACCCGG');
  });
});
