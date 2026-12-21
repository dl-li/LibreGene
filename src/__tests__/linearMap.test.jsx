import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  LinearMap,
  MapViewContent,
  layoutLinearFeatures,
  linearFeatureSelectionId,
  linearPiecePoints,
} from '../MapView';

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

  it('centers short maps and lets dense maps grow inside the scroll viewport', () => {
    const renderMap = (features) =>
      renderToString(
        <MapViewContent
          sequenceLength={100}
          features={features}
          topology="linear"
          selection={null}
          onSelect={() => {}}
          onClear={() => {}}
          onFeatureOpen={() => {}}
        />,
      );
    const sparse = renderMap([feature('A', 10, 29)]);
    const dense = renderMap(
      Array.from({ length: 12 }, (_, index) => feature(`feature-${index}`, 10, 29)),
    );
    const height = (html) => Number(html.match(/viewBox="0 0 640 (\d+)"/)[1]);

    expect(sparse).toContain('class="flex flex-1 overflow-y-auto p-3"');
    expect(sparse).toContain('class="my-auto w-full"');
    expect(dense).toContain('class="my-auto w-full"');
    expect(height(dense)).toBeGreaterThan(height(sparse));
  });

  it('centers sparse content within the viewport without compressing dense content', () => {
    const viewport = { width: 1280, height: 600 };
    const sparse = renderToString(
      <LinearMap {...mapProps([feature('A', 10, 29)])} viewport={viewport} />,
    );
    const dense = renderToString(
      <LinearMap
        {...mapProps(Array.from({ length: 12 }, (_, index) => feature(`F${index}`, 10, 29)))}
        viewport={viewport}
      />,
    );

    expect(sparse).toContain('viewBox="0 0 640 300"');
    expect(sparse).toContain('transform="translate(0 113.5)"');
    expect(sparse).toContain('<polygon points="83.2,18');
    expect(dense).toContain('viewBox="0 0 640 535"');
    expect(dense).toContain('transform="translate(0 0)"');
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

  it('uses rendered feature extents for hover background bands', () => {
    const [regular] = layoutLinearFeatures([feature('A', 25, 49)], 100);
    const [short] = layoutLinearFeatures([feature('short', 50, 50)], 100);
    const [segmented] = layoutLinearFeatures(
      [
        feature('segmented', 10, 39, [
          { start: 10, end: 19 },
          { start: 30, end: 39 },
        ]),
      ],
      100,
    );
    const [wrapping] = layoutLinearFeatures(
      [
        feature('wrapping', 80, 19, [
          { start: 80, end: 99 },
          { start: 0, end: 19 },
        ]),
      ],
      100,
    );

    expect(regular.hoverBands).toEqual([{ start: 172, end: 320 }]);
    expect(short.hoverBands[0].end - short.hoverBands[0].start).toBe(12);
    expect(segmented.hoverBands).toHaveLength(1);
    expect(segmented.hoverBands[0].start).toBeCloseTo(83.2);
    expect(segmented.hoverBands[0].end).toBeCloseTo(260.8);
    expect(wrapping.hoverBands).toHaveLength(2);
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
