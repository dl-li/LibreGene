import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { bgColor, cw, getX } from '../editorConstants';
import { findSeqMatches } from '../searchUtils';
import SearchHighlightLayer, {
  DS_STRAND_BOX_HEIGHT,
  SEARCH_HIGHLIGHT_COLOR,
  SEARCH_STRAND_BAR_COLOR,
  SEARCH_STRAND_BAR_HEIGHT,
} from '../editor/layers/SearchHighlightLayer';
import { SelectionLayer, SeqSelLayer } from '../editor/layers/selectionLayers';

const wrappedSp = (start, end) => {
  const segments = [];
  const firstRow = Math.floor(start / 6);
  const lastRow = Math.floor(end / 6);
  for (let row = firstRow; row <= lastRow; row++) {
    segments.push({
      row,
      colStart: row === firstRow ? start % 6 : 0,
      colEnd: row === lastRow ? end % 6 : 5,
    });
  }
  return segments;
};

function renderLayer(matches, overrides = {}) {
  return renderToString(
    <svg>
      <SearchHighlightLayer
        matches={matches}
        visibleRows={{ start: 0, end: 1 }}
        rowBuf={0}
        numRows={2}
        getSeqY={(row) => 40 + row * 60}
        sp={wrappedSp}
        colRuns={(start, end) => [[start, end - start + 1]]}
        {...overrides}
      />
    </svg>,
  );
}

describe('SearchHighlightLayer', () => {
  it('highlights every visible untyped match across rows and both strands', () => {
    const html = renderLayer(
      [
        { start: 0, end: 2 },
        { start: 4, end: 7 },
        { start: 12, end: 14 },
      ],
      { dsBottomY: 28 },
    );

    expect(
      html.match(new RegExp(`fill="${SEARCH_HIGHLIGHT_COLOR.replace(/[()]/g, '\\$&')}"`, 'g')),
    ).toHaveLength(3);
    expect(html).toContain('height="56.2"');
    expect(html).not.toContain('y="121"');
  });

  it('highlights only the matched strand in double-strand mode and avoids the ruler', () => {
    const plusHtml = renderLayer([{ start: 0, end: 2, strand: '+' }], { dsBottomY: 28 });
    expect(plusHtml).toContain(`y="26"`);
    expect(plusHtml).toContain(`height="${DS_STRAND_BOX_HEIGHT}"`);
    expect(plusHtml).not.toContain('y="55"');

    const minusHtml = renderLayer([{ start: 0, end: 2, strand: '-' }], { dsBottomY: 28 });
    expect(minusHtml).toContain(`y="55"`);
    expect(minusHtml).toContain(`height="${DS_STRAND_BOX_HEIGHT}"`);
    expect(minusHtml).not.toContain('y="26"');

    const bothHtml = renderLayer([{ start: 0, end: 2, strand: 'both' }], { dsBottomY: 28 });
    expect(bothHtml).toContain('y="26"');
    expect(bothHtml).toContain('y="55"');
    expect(bothHtml.match(new RegExp(`height="${DS_STRAND_BOX_HEIGHT}"`, 'g'))).toHaveLength(2);
    expect(bothHtml).not.toContain('height="56.2"');
  });

  it('renders a top indicator bar only for negative-strand matches in single-strand mode', () => {
    const barFill = `fill="${SEARCH_STRAND_BAR_COLOR}"`;

    const plusHtml = renderLayer([{ start: 0, end: 2, strand: '+' }]);
    expect(plusHtml).not.toContain(barFill);

    const minusHtml = renderLayer([{ start: 0, end: 2, strand: '-' }]);
    expect(minusHtml).toContain(
      `y="21" width="${3 * cw}" height="${SEARCH_STRAND_BAR_HEIGHT}" ${barFill}`,
    );
    expect(minusHtml).not.toContain('y="46.5"');

    const bothHtml = renderLayer([{ start: 0, end: 2, strand: 'both' }]);
    expect(bothHtml).not.toContain(barFill);
  });

  it('clips matches to the horizontal viewport in continuous mode', () => {
    const html = renderLayer([{ start: 0, end: 5 }], {
      numRows: 1,
      sp: (start, end) => [{ row: 0, colStart: start, colEnd: end }],
      colFromVis: (vis) => vis,
      visibleCols: { start: 2, end: 4 },
    });

    expect(html).toContain(`x="${getX(2)}"`);
    expect(html).toContain(`width="${3 * cw}"`);
  });

  it('renders nothing without matches', () => {
    expect(renderLayer([])).toBe('<svg></svg>');
  });
});

describe('strand-aware active search selection', () => {
  const baseProps = {
    hasSelection: true,
    selectionMode: 'text',
    isEnzymeSelection: false,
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

  it('restricts SelectionLayer and SeqSelLayer to the matched strand in double-strand mode', () => {
    const plusBg = renderToString(
      <svg>
        <SelectionLayer {...baseProps} dsBottomY={28} selectionStrand="+" />
      </svg>,
    );
    const plusText = renderToString(
      <svg>
        <SeqSelLayer {...baseProps} bottomY={28} selectionStrand="+" />
      </svg>,
    );
    expect(plusBg).toContain('y="26"');
    expect(plusBg).toContain(`height="${DS_STRAND_BOX_HEIGHT}"`);
    expect(plusBg).not.toContain('y="55"');
    expect(plusText).toContain('y="40"');
    expect(plusText).not.toContain('y="68"');

    const minusBg = renderToString(
      <svg>
        <SelectionLayer {...baseProps} dsBottomY={28} selectionStrand="-" />
      </svg>,
    );
    const minusText = renderToString(
      <svg>
        <SeqSelLayer {...baseProps} bottomY={28} selectionStrand="-" />
      </svg>,
    );
    expect(minusBg).toContain('y="55"');
    expect(minusBg).not.toContain('y="26"');
    expect(minusText).toContain('y="68"');
    expect(minusText).not.toContain('y="40"');

    const bothBg = renderToString(
      <svg>
        <SelectionLayer {...baseProps} dsBottomY={28} selectionStrand="both" />
      </svg>,
    );
    const bothText = renderToString(
      <svg>
        <SeqSelLayer {...baseProps} bottomY={28} selectionStrand="both" />
      </svg>,
    );
    expect(bothBg).toContain('y="26"');
    expect(bothBg).toContain('y="55"');
    expect(bothText).toContain('y="40"');
    expect(bothText).toContain('y="68"');
  });

  it('adds a cased top line only to active negative-strand selections in single-strand mode', () => {
    const barFill = `fill="${SEARCH_HIGHLIGHT_COLOR}"`;
    const minusBg = renderToString(
      <svg>
        <SelectionLayer {...baseProps} dsBottomY={0} selectionStrand="-" negativeStrandLine />
      </svg>,
    );
    expect(minusBg.match(/<line/g)).toHaveLength(2);
    expect(minusBg).toContain(`stroke="${bgColor}"`);
    expect(minusBg).toContain(`stroke="${baseProps.currentSelColor}"`);
    expect(minusBg.match(/stroke-linecap="butt"/g)).toHaveLength(2);
    expect(minusBg).toContain(`x1="${getX(0)}"`);
    expect(minusBg).toContain(`x2="${getX(0) + 3 * cw}"`);
    expect(minusBg).toContain('y1="21"');
    expect(minusBg).not.toContain(barFill);

    for (const strand of ['+', 'both']) {
      const html = renderToString(
        <svg>
          <SelectionLayer
            {...baseProps}
            dsBottomY={0}
            selectionStrand={strand}
            negativeStrandLine
          />
        </svg>,
      );
      expect(html).not.toContain(barFill);
      expect(html).not.toContain('<line');
    }
  });

  it('shows complementary bases for an active negative-strand search selection in single-strand mode', () => {
    const html = renderToString(
      <svg>
        <SeqSelLayer {...baseProps} bottomY={0} selectionStrand="-" complementNegativeStrand />
      </svg>,
    );
    expect(html.replace(/<[^>]+>/g, '')).toBe('TAC');
  });
});

describe('findSeqMatches strand classification', () => {
  it('marks palindromic matches as both without duplicating counts', () => {
    const hits = findSeqMatches('AAAGAATTCTTT', 'GAATTC');
    expect(hits).toEqual([{ type: 'seq', start: 3, end: 8, strand: 'both' }]);

    const iupacHits = findSeqMatches('CCACGTTT', 'RYRY');
    expect(iupacHits).toEqual([{ type: 'seq', start: 2, end: 5, strand: 'both' }]);
  });

  it('keeps distinct + and - strand tags for non-palindromic queries', () => {
    const hits = findSeqMatches('ATGCCGCAT', 'ATGC');
    expect(hits).toEqual([
      { type: 'seq', start: 0, end: 3, strand: '+' },
      { type: 'seq', start: 5, end: 8, strand: '-' },
    ]);
  });
});
