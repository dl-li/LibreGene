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
import {
  enzymeFragmentRanges,
  featureSelectionStrand,
  listenForStandaloneModifier,
  nextSelectionStrand,
  resolveDisplayedSelectionStrand,
} from '../editor/selectionStrand';
import { ContextMenuLeaf } from '../components/ContextMenuHost';
import { bgColor, cw, getX, startX } from '../editorConstants';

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

  it('highlights only the positive strand when selectionStrand is +', () => {
    const html = renderToString(
      <TranslationSelectionLayer {...layerProps} dsBottomY={36} selectionStrand="+" />,
    );
    expect(html).toContain('y="26"');
    expect(html).toContain('height="18"');
    expect(html.match(/<rect/g)).toHaveLength(1);
    expect(html.match(/<text/g)).toHaveLength(1);
    expect(html.replace(/<[^>]+>/g, '')).toBe('ATG');
  });

  it('highlights only the negative strand when selectionStrand is -', () => {
    const html = renderToString(
      <TranslationSelectionLayer {...layerProps} dsBottomY={36} selectionStrand="-" />,
    );
    expect(html).toContain('y="63"');
    expect(html).toContain('height="18"');
    expect(html.match(/<rect/g)).toHaveLength(1);
    expect(html.match(/<text/g)).toHaveLength(1);
    expect(html.replace(/<[^>]+>/g, '')).toBe('TAC');
  });

  it('shows complementary bases and a cased line for negative strand codon selections in single-strand mode', () => {
    const html = renderToString(
      <TranslationSelectionLayer
        {...layerProps}
        dsBottomY={0}
        selectionStrand="-"
        complementNegativeStrand
      />,
    );
    expect(html).toContain('height="28"');
    expect(html.match(/<line/g)).toHaveLength(2);
    expect(html).toContain(`stroke="${bgColor}"`);
    expect(html).toContain(`stroke="${layerProps.currentSelColor}"`);
    expect(html.match(/<text/g)).toHaveLength(1);
    expect(html.replace(/<[^>]+>/g, '')).toBe('TAC');
  });
});

describe('strand selection state', () => {
  it('alternates between the default and negative strand in single-strand mode', () => {
    expect(nextSelectionStrand(null, false)).toBe('-');
    expect(nextSelectionStrand('-', false)).toBeNull();
    expect(nextSelectionStrand('+', false)).toBe('-');
  });

  it('alternates between negative and positive strands in double-strand mode', () => {
    expect(nextSelectionStrand(null, true)).toBe('-');
    expect(nextSelectionStrand('-', true)).toBe('+');
    expect(nextSelectionStrand('+', true)).toBe('-');
  });

  it('uses a hovered strand in place of the committed selection strand', () => {
    expect(resolveDisplayedSelectionStrand(null, '-')).toBe('-');
    expect(resolveDisplayedSelectionStrand('-', '+')).toBe('+');
    expect(resolveDisplayedSelectionStrand('-', null)).toBe('-');
  });

  it.each([
    ['+', '+'],
    ['-', '-'],
    ['.', null],
    ['', null],
    [undefined, null],
  ])('maps feature strand %s to selection strand %s', (featureStrand, expected) => {
    expect(featureSelectionStrand({ strand: featureStrand })).toBe(expected);
  });

  it.each([
    ['+', '+'],
    ['-', '-'],
    ['.', null],
  ])('passes the feature strand %s when starting a codon selection', (featureStrand, expected) => {
    const startTranslationSelection = vi.fn();
    const clickedFeature = { ...feature, ftype: 'CDS', strand: featureStrand };
    const svg = {
      createSVGPoint: () => ({ matrixTransform: () => ({ x: startX + 2 * cw, y: 0 }) }),
      getScreenCTM: () => ({ inverse: () => ({}) }),
    };
    const tree = renderFeatures({
      ...geometry,
      visibleFeatures: [clickedFeature],
      translationDragRef: { current: null },
      cdsFeatureData: { f1: { codonMap: new Map([[2, 1]]) } },
      svgRef: { current: svg },
      setHoveredCodon: vi.fn(),
      selectFeature: vi.fn(),
      rowOf: () => 0,
      hoveredCodon: null,
      startTranslationSelection,
    });
    const handlers = mouseDownHandlers(tree);
    handlers[0](mouseEvent);
    expect(startTranslationSelection).toHaveBeenCalledWith('f1', 1, expected);
  });

  it('uses the actual top and bottom cuts for a two-enzyme fragment', () => {
    const enzymes = [
      { id: 'e1', cutIndex: 2, botCutIndex: 4 },
      { id: 'e2', cutPairs: [{ topCutIndex: 10, botCutIndex: 12 }] },
    ];
    expect(enzymeFragmentRanges(enzymes, ['e1_p0', 'e2_p0'])).toEqual({
      sense: { start: 2, end: 9 },
      antisense: { start: 4, end: 11 },
    });
    expect(enzymeFragmentRanges(enzymes, ['e2_p0', 'e1_p0'])).toEqual({
      sense: { start: 2, end: 9 },
      antisense: { start: 4, end: 11 },
    });
  });
});

describe('ordinary strand selection rendering', () => {
  const layerProps = {
    hasSelection: true,
    selectionMode: 'text',
    selStart: 0,
    selEnd: 2,
    selectionSegments: null,
    cleanSeq: 'ATGCCC',
    getSeqY: () => 40,
    sp: () => [{ row: 0, colStart: 0, colEnd: 2 }],
    rowStarts: [0],
    colVis: (col) => col,
    colRuns: (start, end) => [[start, end - start + 1]],
    currentSelColor: '#3e2723',
  };

  it.each([
    ['#3e2723', false],
    ['#1e40af', true],
  ])('draws a cased negative-strand line with selection color %s', (color, isEnzymeSelection) => {
    const html = renderToString(
      <SelectionLayer
        {...layerProps}
        currentSelColor={color}
        isEnzymeSelection={isEnzymeSelection}
        selectionStrand="-"
        negativeStrandLine
      />,
    );
    expect(html.match(/<line/g)).toHaveLength(2);
    expect(html).toContain(`stroke="${bgColor}"`);
    expect(html).toContain(`stroke="${color}"`);
    expect(html).toContain('stroke-width="6"');
    expect(html).toContain('stroke-width="2.5"');
    expect(html.match(/stroke-linecap="butt"/g)).toHaveLength(2);
    expect(html).toContain(`x1="${getX(0)}"`);
    expect(html).toContain(`x2="${getX(0) + 3 * cw}"`);
    expect(html).toContain('y1="21"');
  });

  it('shows complementary bases in place for a single-strand DNA negative selection', () => {
    const html = renderToString(
      <SeqSelLayer {...layerProps} selectionStrand="-" complementNegativeStrand />,
    );
    expect(html.replace(/<[^>]+>/g, '')).toBe('TAC');
    for (const col of [0, 1, 2]) {
      expect(html).toContain(`x="${getX(col) + cw / 2}"`);
    }
  });

  it('masks underlying colored bases before drawing the complementary selection text', () => {
    const html = renderToString(
      <SeqSelLayer {...layerProps} selectionStrand="-" complementNegativeStrand />,
    );
    const mask = `<rect x="${getX(0)}" y="27" width="${3 * cw}" height="17" fill="${layerProps.currentSelColor}"></rect>`;
    expect(html).toContain(mask);
    expect(html.indexOf(mask)).toBeLessThan(html.indexOf('<text'));
    expect(html.replace(/<[^>]+>/g, '')).toBe('TAC');
  });

  it.each([null, '+'])(
    'keeps top-strand bases for a non-negative single-strand selection (%s)',
    (selectionStrand) => {
      const html = renderToString(
        <SeqSelLayer {...layerProps} selectionStrand={selectionStrand} complementNegativeStrand />,
      );
      expect(html.replace(/<[^>]+>/g, '')).toBe('ATG');
    },
  );

  it('leaves non-DNA selections on the top strand when complement rendering is disabled', () => {
    const html = renderToString(<SeqSelLayer {...layerProps} selectionStrand="-" />);
    expect(html.replace(/<[^>]+>/g, '')).toBe('ATG');
  });

  it('restricts blue enzyme selections to the negative strand in double-strand mode', () => {
    const props = {
      ...layerProps,
      isEnzymeSelection: true,
      currentSelColor: '#1e40af',
      selectionStrand: '-',
    };
    const background = renderToString(<SelectionLayer {...props} dsBottomY={28} />);
    const text = renderToString(<SeqSelLayer {...props} bottomY={28} />);
    expect(background).toContain('y="55"');
    expect(background).not.toContain('y="26"');
    expect(text).toContain('y="68"');
    expect(text).not.toContain('y="40"');
  });
});

describe('context menu strand previews', () => {
  it('wires hover and hover-end callbacks on leaf items', () => {
    const onHover = vi.fn();
    const onHoverEnd = vi.fn();
    const leaf = ContextMenuLeaf({
      item: { label: 'Copy (−) Strand', onHover, onHoverEnd },
      onActivate: vi.fn(),
    });
    leaf.props.onMouseEnter();
    expect(onHover).toHaveBeenCalledOnce();
    leaf.props.onMouseLeave();
    expect(onHoverEnd).toHaveBeenCalledOnce();
  });
});

describe('standalone modifier handling', () => {
  function harness(canToggle = true) {
    const target = new globalThis.EventTarget();
    const onToggle = vi.fn();
    const stop = listenForStandaloneModifier({
      target,
      canToggle,
      isIgnored: () => false,
      onToggle,
    });
    const key = (type, value, repeat = false) => {
      const event = new globalThis.Event(type, { cancelable: true });
      Object.assign(event, { key: value, repeat });
      target.dispatchEvent(event);
      return event;
    };
    return { target, onToggle, stop, key };
  }

  it.each(['Shift', 'Alt'])('toggles after a standalone %s press and release', (modifier) => {
    const { onToggle, stop, key } = harness();
    key('keydown', modifier);
    key('keyup', modifier);
    expect(onToggle).toHaveBeenCalledOnce();
    stop();
  });

  it('does not toggle for Shift+click or Shift+keyboard shortcuts', () => {
    const click = harness();
    click.key('keydown', 'Shift');
    click.target.dispatchEvent(new globalThis.Event('mousedown'));
    click.key('keyup', 'Shift');
    expect(click.onToggle).not.toHaveBeenCalled();
    click.stop();

    const shortcut = harness();
    shortcut.key('keydown', 'Shift');
    shortcut.key('keydown', 'ArrowLeft');
    shortcut.key('keyup', 'Shift');
    expect(shortcut.onToggle).not.toHaveBeenCalled();
    shortcut.stop();
  });

  it('ignores repeated keydown events and unavailable selections', () => {
    const repeated = harness();
    repeated.key('keydown', 'Shift');
    repeated.key('keydown', 'Shift', true);
    repeated.key('keyup', 'Shift');
    expect(repeated.onToggle).toHaveBeenCalledOnce();
    repeated.stop();

    const unavailable = harness(false);
    unavailable.key('keydown', 'Alt');
    unavailable.key('keyup', 'Alt');
    expect(unavailable.onToggle).not.toHaveBeenCalled();
    unavailable.stop();
  });
});

describe('exact double-strand enzyme fragment rendering', () => {
  const layerProps = {
    hasSelection: true,
    selectionMode: 'text',
    isEnzymeSelection: true,
    selStart: 2,
    selEnd: 9,
    selectionSegments: null,
    bottomSelectionRange: { start: 4, end: 12 },
    cleanSeq: 'AACCGGTTAACCGGTT',
    getSeqY: () => 40,
    sp: (start, end) => [{ row: 0, colStart: start, colEnd: end }],
    rowStarts: [0],
    colVis: (col) => col,
    colRuns: (start, end) => [[start, end - start + 1]],
    currentSelColor: '#1e40af',
  };

  it('uses separate cut ranges with connected boxes and ordinary outer boundaries', () => {
    const background = renderToString(<SelectionLayer {...layerProps} dsBottomY={28} />);
    expect(background.match(/<rect/g)).toHaveLength(2);
    expect(background).toContain(`x="${getX(2)}" y="21" width="${8 * cw}" height="29"`);
    expect(background).toContain(`x="${getX(4)}" y="50" width="${9 * cw}" height="27.2"`);
    expect(background).not.toContain('height="56.2"');

    const text = renderToString(<SeqSelLayer {...layerProps} bottomY={28} />);
    expect(text.match(/<tspan/g)).toHaveLength(17);
    const top = text.match(/<text y="40"[^>]*>.*?<\/text>/)?.[0] || '';
    const bottom = text.match(/<text y="68"[^>]*>.*?<\/text>/)?.[0] || '';
    expect(top).toContain(`x="${getX(2) + cw / 2}"`);
    expect(top).not.toContain(`x="${getX(10) + cw / 2}"`);
    expect(bottom).toContain(`x="${getX(4) + cw / 2}"`);
    expect(bottom).toContain(`x="${getX(12) + cw / 2}"`);
    expect(bottom).not.toContain(`x="${getX(2) + cw / 2}"`);
    expect(bottom).not.toContain(`x="${getX(3) + cw / 2}"`);
  });

  it('uses narrow strand boxes when only one strand is selected', () => {
    const plus = renderToString(
      <SelectionLayer {...layerProps} dsBottomY={28} selectionStrand="+" />,
    );
    expect(plus.match(/<rect/g)).toHaveLength(1);
    expect(plus).toContain(`x="${getX(2)}" y="26" width="${8 * cw}" height="18"`);
    expect(plus).not.toContain('y="21"');

    const minus = renderToString(
      <SelectionLayer {...layerProps} dsBottomY={28} selectionStrand="-" />,
    );
    expect(minus.match(/<rect/g)).toHaveLength(1);
    expect(minus).toContain(`x="${getX(4)}" y="55" width="${9 * cw}" height="18"`);
    expect(minus).not.toContain('y="50"');
  });

  it('keeps ordinary double-strand selections as a full block without a bottom override', () => {
    const props = { ...layerProps, bottomSelectionRange: null };
    const html = renderToString(<SelectionLayer {...props} dsBottomY={28} />);
    expect(html.match(/<rect/g)).toHaveLength(1);
    expect(html).toContain('y="21"');
    expect(html).toContain('height="56.2"');
  });
});
