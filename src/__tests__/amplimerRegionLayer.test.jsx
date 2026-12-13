import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AmplimerRegionLayer } from '../editor/layers/selectionLayers';
import { DS_BOTTOM_Y } from '../editor/layers/DsLayers';

const enrichedPrimers = [
  {
    id: 'fwd',
    renderKey: 'fwd:0',
    primerSeq: 'AAAA',
    isFwd: true,
    matchStart: 0,
    matchEnd: 3,
  },
  {
    id: 'rev',
    renderKey: 'rev:0',
    primerSeq: 'TTTT',
    isFwd: false,
    matchStart: 8,
    matchEnd: 11,
  },
];

function renderAmplimer(overrides = {}) {
  return renderToString(
    <svg>
      <AmplimerRegionLayer
        selectionMode="amplimer"
        selectedPrimerIds={['fwd', 'rev']}
        selectedPrimerSiteKeys={['fwd:0', 'rev:0']}
        enrichedPrimers={enrichedPrimers}
        cleanSeq="AAAACGTATTTT"
        topology="linear"
        getSeqY={() => 40}
        sp={(start, end) => [{ row: 0, colStart: start, colEnd: end }]}
        rowStarts={[0]}
        colVis={(col) => col}
        colRuns={(start, end) => [[start, end - start + 1]]}
        {...overrides}
      />
    </svg>,
  );
}

describe('AmplimerRegionLayer', () => {
  it('renders single-strand highlight height and sense bases when dsBottomY is 0', () => {
    const html = renderAmplimer({ dsBottomY: 0 });

    expect(html).toContain('height="28"');
    expect(html).toContain('y="40"');
    expect(html).not.toContain(`y="${40 + DS_BOTTOM_Y}"`);
  });

  it('spans both strands and renders complement bases in double-strand mode', () => {
    const html = renderAmplimer({ dsBottomY: DS_BOTTOM_Y });

    expect(html).toContain('height="56.2"');
    expect(html).toContain('y="40"');
    expect(html).toContain(`y="${40 + DS_BOTTOM_Y}"`);
    // Intervening sequence is CGTA -> complement is GCAT
    expect(html).toMatch(/>G<\/tspan>.*>C<\/tspan>.*>A<\/tspan>.*>T<\/tspan>/);
  });
});
