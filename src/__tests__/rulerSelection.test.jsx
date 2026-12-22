import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DS_RULER_Y, RulerLayer } from '../editor/layers/DsLayers';
import { rulerSelectionRanges } from '../editor/rulerSelection';
import { bgColor, cw, getX } from '../editorConstants';

function renderRuler(selectionSegments = []) {
  return renderToString(
    <RulerLayer
      visibleRows={{ start: 0, end: 0 }}
      rowBuf={0}
      numRows={1}
      rowCounts={[12]}
      getSeqY={() => 40}
      colRuns={(start, end) => [[start, end - start + 1]]}
      colFromVis={(col) => col}
      visibleCols={null}
      selectionSegments={selectionSegments}
    />,
  );
}

describe('selected ruler rendering', () => {
  it('uses the selection text color for ruler lines and ticks inside each selected segment', () => {
    const html = renderRuler([
      { row: 0, colStart: 2, colEnd: 4 },
      { row: 0, colStart: 8, colEnd: 9 },
    ]);

    expect(html.match(/<line/g)).toHaveLength(3);
    expect(html).toContain(
      `x1="${getX(2)}" x2="${getX(4) + cw}" y1="${40 + DS_RULER_Y}" y2="${40 + DS_RULER_Y}" stroke="${bgColor}"`,
    );
    expect(html).toContain(
      `x1="${getX(8)}" x2="${getX(9) + cw}" y1="${40 + DS_RULER_Y}" y2="${40 + DS_RULER_Y}" stroke="${bgColor}"`,
    );
    const selectedPaths = html
      .split('<path')
      .slice(1)
      .map((part) => part.slice(0, part.indexOf('>')))
      .filter((tag) => tag.includes(`stroke="${bgColor}"`));
    expect(selectedPaths).toHaveLength(2);
  });

  it('keeps the default ruler color without a selection', () => {
    const html = renderRuler();
    expect(html).toContain('stroke="var(--editor-line)"');
    expect(html).not.toContain(`stroke="${bgColor}"`);
  });
});

describe('ruler selection ranges', () => {
  it('intersects segmented top and bottom selections', () => {
    expect(
      rulerSelectionRanges({
        hasSelection: true,
        selectionSegments: [
          { start: 1, end: 4 },
          { start: 7, end: 9 },
        ],
        bottomSelectionRange: { start: 3, end: 8 },
      }),
    ).toEqual([
      { start: 3, end: 4 },
      { start: 7, end: 8 },
    ]);
  });

  it('leaves staggered enzyme overhangs in the default ruler color', () => {
    expect(
      rulerSelectionRanges({
        hasSelection: true,
        selStart: 2,
        selEnd: 9,
        bottomSelectionRange: { start: 4, end: 12 },
      }),
    ).toEqual([{ start: 4, end: 9 }]);
  });

  it.each(['+', '-'])('leaves the ruler unchanged for a %s single-strand selection', (strand) => {
    expect(
      rulerSelectionRanges({
        hasSelection: true,
        selStart: 2,
        selEnd: 9,
        selectionStrand: strand,
      }),
    ).toEqual([]);
  });

  it('uses the actual bases of every selected codon', () => {
    expect(
      rulerSelectionRanges({
        hasSelection: false,
        selectionMode: 'translation',
        translationSel: { featureId: 'cds', startCodon: 0, endCodon: 1 },
        cdsFeatureData: {
          cds: { trans: [{ bases: [0, 1, 2] }, { bases: [6, 7, 8] }] },
        },
      }),
    ).toEqual([
      { start: 0, end: 2 },
      { start: 6, end: 8 },
    ]);
  });

  it.each(['+', '-'])(
    'leaves the ruler unchanged for a %s single-strand codon selection',
    (strand) => {
      expect(
        rulerSelectionRanges({
          hasSelection: false,
          selectionMode: 'translation',
          selectionStrand: strand,
          translationSel: { featureId: 'cds', startCodon: 0, endCodon: 1 },
          cdsFeatureData: {
            cds: { trans: [{ bases: [0, 1, 2] }, { bases: [6, 7, 8] }] },
          },
        }),
      ).toEqual([]);
    },
  );

  const primers = [
    { id: 'fwd', renderKey: 'fwd:0', isFwd: true, matchStart: 0, matchEnd: 3 },
    { id: 'rev', renderKey: 'rev:0', isFwd: false, matchStart: 8, matchEnd: 11 },
  ];

  it('uses the intervening region between a primer pair', () => {
    expect(
      rulerSelectionRanges({
        hasSelection: false,
        selectionMode: 'amplimer',
        selectedPrimerIds: ['fwd', 'rev'],
        selectedPrimerSiteKeys: ['fwd:0', 'rev:0'],
        enrichedPrimers: primers,
        cleanSeq: 'AAAACGTATTTT',
        topology: 'linear',
      }),
    ).toEqual([{ start: 4, end: 7 }]);
  });

  it('splits a circular amplimer at the origin', () => {
    expect(
      rulerSelectionRanges({
        hasSelection: false,
        selectionMode: 'amplimer',
        selectedPrimerIds: ['fwd', 'rev'],
        selectedPrimerSiteKeys: ['fwd:0', 'rev:0'],
        enrichedPrimers: [
          { ...primers[0], matchStart: 8, matchEnd: 11 },
          { ...primers[1], matchStart: 2, matchEnd: 5 },
        ],
        cleanSeq: 'AAAACGTATTTTACGT',
        topology: 'circular',
      }),
    ).toEqual([
      { start: 12, end: 15 },
      { start: 0, end: 1 },
    ]);
  });
});
