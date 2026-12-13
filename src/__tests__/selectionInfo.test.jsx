import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HoverIndexLayer, SelectionInfoLayer } from '../editor/layers/selectionLayers';

const selection = {
  isDragging: true,
  hasSelection: true,
  cursorIndex: 233,
  selectionMode: 'text',
  selStart: 0,
  selEnd: 233,
  currentSelColor: '#000000',
  selectionTm: 52.4,
  seqUnit: 'bp',
  seqLength: 300,
  isDna: true,
  rowOf: () => 0,
  colOfAbs: (index) => index,
  numRows: 1,
  getSeqY: () => 100,
  rowAbove: [20],
  rowBelow: [20],
};

describe('HoverIndexLayer', () => {
  const props = {
    hoveredIndex: 6,
    isDragging: false,
    isTranslationDragging: false,
    rowOf: () => 0,
    colOfAbs: (index) => index,
    getSeqY: () => 100,
  };

  it('stays noninteractive and hides while a primer is hovered', () => {
    const html = renderToString(<HoverIndexLayer {...props} />);
    expect(html).toContain('>7</text>');
    expect(html).toContain('pointer-events:none');
    expect(renderToString(<HoverIndexLayer {...props} hoveredPrimer="fwd" />)).toBe('');
  });
});

describe('SelectionInfoLayer', () => {
  it('shows the 1-based inclusive location above length and Tm', () => {
    const html = renderToString(<SelectionInfoLayer {...selection} />);
    expect(html).toContain('1..234');
    expect(html).toContain('234 bp, 52°C');
    expect(html).toContain('y="130"');
    expect(html).toContain('y="144"');
    expect(html.indexOf('1..234')).toBeLessThan(html.indexOf('234 bp, 52°C'));
  });

  it('handles origin-wrapping locations and lengths', () => {
    const html = renderToString(
      <SelectionInfoLayer
        {...selection}
        cursorIndex={2}
        selStart={8}
        selEnd={2}
        seqLength={10}
        selectionTm={null}
      />,
    );
    expect(html).toContain('join(9..10,1..3)');
    expect(html).toContain('5 bp');
  });
});
