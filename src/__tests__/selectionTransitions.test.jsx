import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { renderFeatures, renderFeatureLabels } from '../editor/layers/features';
import { renderEnzymeLabels } from '../editor/layers/enzymes';
import {
  SelectionLayer,
  SeqSelLayer,
  TranslationSelectionLayer,
} from '../editor/layers/selectionLayers';
import { wholeFeatureSelectionId } from '../editor/useEditorSelection';
import { cw, getX } from '../editorConstants';

const feature = {
  id: 'f1',
  name: 'Feature 1',
  start: 2,
  end: 5,
  strand: '+',
  color: '#60A5FA',
  segments: [{ start: 2, end: 5 }],
};

const mouseEvent = {
  button: 0,
  clientX: 0,
  clientY: 0,
  stopPropagation: vi.fn(),
  preventDefault: vi.fn(),
};

function mouseDownHandlers(node, handlers = []) {
  if (Array.isArray(node)) {
    node.forEach((child) => mouseDownHandlers(child, handlers));
    return handlers;
  }
  if (!node || typeof node !== 'object') return handlers;
  if (node.props?.onMouseDown) handlers.push(node.props.onMouseDown);
  mouseDownHandlers(node.props?.children, handlers);
  return handlers;
}

const geometry = {
  visibleFeatures: [feature],
  hoveredFeature: null,
  alwaysExpandFeatures: false,
  featureLabelsBelow: false,
  labelViewport: null,
  sp: (start, end) => [{ row: 0, colStart: start, colEnd: end }],
  abutColors: { feat: {}, seg: {} },
  rowStarts: [0],
  rowCounts: [10],
  getSeqY: () => 0,
  alignLaneInfo: { chromBelow: [0], counts: [0] },
  featureRowTracks: {},
  lp: { featTrackHeight: 10, featBaseOffset: 20 },
  ALIGN_FEAT_GAP: 10,
  colRuns: (start, end) => [[start, end - start + 1]],
  colFromVis: (col) => col,
  colVis: (col) => col,
  solidLineCols: new Map(),
  isDraggingRef: { current: false },
  featureLeaveRef: { current: null },
  setHoveredFeature: vi.fn(),
  openFeatureMenu: vi.fn(),
  selectFeature: vi.fn(),
  setCreateFeatureLoc: vi.fn(),
  setFeatureInfoFeature: vi.fn(),
};

describe('whole feature selection', () => {
  const featureSelection = { id: 'f1', selStart: 2, selEnd: 5 };

  it('tracks only the intact text selection created by a feature click', () => {
    expect(
      wholeFeatureSelectionId({
        featureSelection,
        selectionMode: 'text',
        selectionSegments: feature.segments,
        selStart: 2,
        selEnd: 5,
      }),
    ).toBe('f1');
    expect(
      wholeFeatureSelectionId({
        featureSelection,
        selectionMode: 'text',
        selectionSegments: null,
        selStart: 2,
        selEnd: 5,
      }),
    ).toBe('f1');
    expect(
      wholeFeatureSelectionId({
        featureSelection,
        selectionMode: 'text',
        selectionSegments: feature.segments,
        selStart: 2,
        selEnd: 4,
      }),
    ).toBeNull();
  });

  it('keeps the full-length PIF1 gene selected without a segment payload', () => {
    expect(
      wholeFeatureSelectionId({
        featureSelection: { id: 'pif1-gene', selStart: 0, selEnd: 11430 },
        selectionMode: 'text',
        selectionSegments: null,
        selStart: 0,
        selEnd: 11430,
      }),
    ).toBe('pif1-gene');
  });

  it('excludes codon selections even when feature click metadata is stale', () => {
    expect(
      wholeFeatureSelectionId({
        featureSelection,
        selectionMode: 'translation',
        selectionSegments: null,
        selStart: 2,
        selEnd: 5,
      }),
    ).toBeNull();
  });
});

describe('selection type transitions', () => {
  it.each([false, true])('uses the shared selection for a feature bar (ORF=%s)', (orf) => {
    const selectFeature = vi.fn();
    const clickedFeature = { ...feature, orf };
    const tree = renderFeatures({
      ...geometry,
      visibleFeatures: [clickedFeature],
      translationDragRef: { current: null },
      cdsFeatureData: {},
      svgRef: { current: null },
      setHoveredCodon: vi.fn(),
      selectFeature,
      rowOf: () => 0,
      hoveredCodon: null,
      startTranslationSelection: vi.fn(),
    });
    const handlers = mouseDownHandlers(tree);
    expect(handlers).toHaveLength(1);
    handlers[0](mouseEvent);
    expect(selectFeature).toHaveBeenCalledWith(clickedFeature);
  });

  it.each(['+', '-'])('uses the shared selection for %s feature labels', (strand) => {
    const selectFeature = vi.fn();
    const clickedFeature = { ...feature, strand };
    const tree = renderFeatureLabels({
      ...geometry,
      visibleFeatures: [clickedFeature],
      selectFeature,
    });
    const handlers = mouseDownHandlers(tree);
    expect(handlers).toHaveLength(1);
    handlers[0](mouseEvent);
    expect(selectFeature).toHaveBeenCalledWith(clickedFeature);
  });

  it('prepares a text-compatible selection before selecting an enzyme label', () => {
    const prepareEnzymeSelection = vi.fn();
    const setIsEnzymeSelection = vi.fn();
    const tree = renderEnzymeLabels({
      hoveredEnzyme: null,
      enzymeLayout: [
        {
          id: 'e1',
          groupId: 'e1',
          name: 'EcoRI',
          cutX: 0,
          yTop: 0,
          sy: 20,
          enzW: 50,
          isUnique: true,
          pairIndex: 0,
          topCutIndex: 3,
        },
      ],
      enzymes: [
        {
          id: 'e1',
          name: 'EcoRI',
          cutIndex: 3,
          botCutIndex: 4,
          recStart: 1,
          recEnd: 6,
          displayStart: 1,
          displayEnd: 6,
        },
      ],
      selectedEnzymeIds: [],
      totalNameCounts: new Map(),
      openEnzymeMenu: vi.fn(),
      openEnzymeDetail: vi.fn(),
      enzymeDragRef: { current: null },
      isDraggingRef: { current: false },
      setHoveredEnzyme: vi.fn(),
      setSelStart: vi.fn(),
      setSelEnd: vi.fn(),
      setCursorIndex: vi.fn(),
      setSelectedEnzymeIds: vi.fn(),
      prepareEnzymeSelection,
      lastEnzymeSelRef: { current: null },
      clearCursorTimer: vi.fn(),
      setIsEnzymeSelection,
      cleanSeq: 'ACGTACGTACGT',
      topology: 'linear',
      setIsDragging: vi.fn(),
      setIsEnzymeDragging: vi.fn(),
    });
    const handlers = mouseDownHandlers(tree);
    expect(handlers).toHaveLength(1);
    handlers[0](mouseEvent);
    expect(prepareEnzymeSelection).toHaveBeenCalledOnce();
    expect(setIsEnzymeSelection).toHaveBeenCalledWith(true);
    expect(prepareEnzymeSelection.mock.invocationCallOrder[0]).toBeLessThan(
      setIsEnzymeSelection.mock.invocationCallOrder[0],
    );
  });
});

describe('segmented feature selection rendering', () => {
  const layerProps = {
    hasSelection: true,
    selectionMode: 'text',
    isEnzymeSelection: false,
    selStart: 1,
    selEnd: 9,
    selectionSegments: [
      { start: 1, end: 2 },
      { start: 7, end: 8 },
    ],
    cleanSeq: 'ACGTACGTACGT',
    getSeqY: () => 40,
    sp: (start, end) => [{ row: 0, colStart: start, colEnd: end }],
    rowStarts: [0],
    colVis: (col) => col,
    colRuns: (start, end) => [[start, end - start + 1]],
    currentSelColor: '#123456',
  };

  it('draws background only over feature segments', () => {
    const html = renderToString(<SelectionLayer {...layerProps} />);
    expect(html.match(/<rect/g)).toHaveLength(2);
    expect(html).toContain(`x="${getX(1)}"`);
    expect(html).toContain(`x="${getX(7)}"`);
    expect(html).not.toContain(`x="${getX(3)}"`);
    expect(html.match(new RegExp(`width="${2 * cw}"`, 'g'))).toHaveLength(2);
  });

  it('draws white selection text only over feature segments', () => {
    const html = renderToString(<SeqSelLayer {...layerProps} />);
    expect(html.match(/<tspan/g)).toHaveLength(4);
    for (const col of [1, 2, 7, 8]) {
      expect(html).toContain(`x="${getX(col) + cw / 2}"`);
    }
    expect(html).not.toContain(`x="${getX(3) + cw / 2}"`);
  });

  it('keeps ordinary text selections contiguous', () => {
    const props = { ...layerProps, selectionSegments: null };
    const background = renderToString(<SelectionLayer {...props} />);
    const text = renderToString(<SeqSelLayer {...props} />);
    expect(background.match(/<rect/g)).toHaveLength(1);
    expect(background).toContain(`width="${9 * cw}"`);
    expect(text.match(/<tspan/g)).toHaveLength(9);
  });
});

describe('translation selection rendering', () => {
  const layerProps = {
    selectionMode: 'translation',
    translationSel: { featureId: 'cds', startCodon: 0, endCodon: 0 },
    cdsFeatureData: { cds: { trans: [{ bases: [0, 1, 2] }] } },
    cleanSeq: 'ATG',
    currentSelColor: '#123456',
    rowOf: () => 0,
    rowStarts: [0],
    getSeqY: () => 40,
    colRuns: (start, end) => [[start, end - start + 1]],
    colVis: (col) => col,
  };

  it('keeps single-strand rendering by default', () => {
    const html = renderToString(<TranslationSelectionLayer {...layerProps} />);
    expect(html).toContain('height="28"');
    expect(html.match(/<text/g)).toHaveLength(1);
    expect(html.match(/<tspan/g)).toHaveLength(3);
    expect(html.replace(/<[^>]+>/g, '')).toBe('ATG');
  });

  it('highlights both strands and renders complementary bases in double-strand mode', () => {
    const html = renderToString(<TranslationSelectionLayer {...layerProps} dsBottomY={36} />);
    expect(html).toContain('height="64.2"');
    expect(html).toContain('y="76"');
    expect(html.match(/<text/g)).toHaveLength(2);
    expect(html.match(/<tspan/g)).toHaveLength(6);
    expect(html.replace(/<[^>]+>/g, '')).toBe('ATGTAC');
  });
});
