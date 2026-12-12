import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LinearMap, linearFeatureSelectionId, linearPiecePoints } from '../MapView';

function feature(id, start, end, segments = []) {
  return { id, name: id, start, end, strand: '+', color: '#60a5fa', segments };
}

function mapProps(features, selection = null) {
  return {
    length: 100,
    features,
    selection,
    onSelect: () => {},
    onClear: () => {},
    onFeatureOpen: () => {},
  };
}

describe('linear map rendering', () => {
  it('places the first feature lane on the sequence axis', () => {
    const axisFeature = { ...feature('axis', 0, 99), strand: '' };
    const html = renderToString(<LinearMap {...mapProps([axisFeature])} />);

    expect(html).toContain('<polygon points="24,18 616,18 616,34 24,34"');
    expect(html).toContain('y="47" text-anchor="middle"');
  });

  it('draws separated segments with dashed connectors and a capped bold axis', () => {
    const segmented = feature('segmented', 10, 39, [
      { start: 10, end: 19 },
      { start: 30, end: 39 },
    ]);
    const html = renderToString(<LinearMap {...mapProps([segmented])} />);

    expect(html.match(/<polygon/g)).toHaveLength(2);
    expect(html.match(/stroke-dasharray="4 4"/g)).toHaveLength(1);
    expect(html).toContain('<g stroke="#000" stroke-width="3"');
    expect(html).toContain('<line x1="24" y1="19" x2="24" y2="33"></line>');
    expect(html).toContain('<line x1="616" y1="19" x2="616" y2="33"></line>');
  });

  it('gives very short directed features a clear minimum-width arrow', () => {
    expect(linearPiecePoints(100, 101, 26, true, '+', 8, 0, 640)).toBe(
      '94.5,18 100.5,18 100.5,14 106.5,26 100.5,38 100.5,34 94.5,34',
    );
    expect(linearPiecePoints(100, 101, 26, true, '-', 8, 0, 640)).toBe(
      '106.5,18 100.5,18 100.5,14 94.5,26 100.5,38 100.5,34 106.5,34',
    );
    expect(linearPiecePoints(100, 101, 26, false, '', 8, 0, 640)).toBe(
      '100,18 101,18 101,34 100,34',
    );
  });

  it('renders opaque feature fills', () => {
    const html = renderToString(<LinearMap {...mapProps([feature('A', 10, 29)])} />);

    expect(html).toContain('<polygon');
    expect(html).not.toContain('fill-opacity=');
  });

  it('does not highlight every overlapping feature for a sequence selection', () => {
    const features = [feature('A', 10, 29), feature('B', 15, 34)];
    const html = renderToString(<LinearMap {...mapProps(features, { start: 10, end: 29 })} />);

    expect(html.match(/<polygon[^>]*fill="var\(--editor-selection\)"/g) || []).toHaveLength(0);
    expect(html).toContain('font-weight="400" font-family="TeX Gyre Heros"');
    expect(html).not.toContain('font-weight="700"');
  });

  it('matches clicked-feature highlighting only to its own sequence selection', () => {
    const clicked = { id: 'A', start: 10, end: 29 };

    expect(linearFeatureSelectionId(clicked, { start: 10, end: 29 })).toBe('A');
    expect(linearFeatureSelectionId(clicked, { start: 15, end: 34 })).toBeNull();
    expect(linearFeatureSelectionId(clicked, null)).toBeNull();
    expect(linearFeatureSelectionId(null, { start: 10, end: 29 })).toBeNull();
  });
});
