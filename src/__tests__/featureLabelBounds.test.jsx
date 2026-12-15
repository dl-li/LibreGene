import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { renderFeatureLabels } from '../editor/layers/features';
import { featureLabelW, getX, LABEL_LOOP_GAP } from '../editorConstants';

const longName = "PIF1 5'-to-3' DNA helicase, transcript variant X2";

function firstNameX(html) {
  const beforeName = html.slice(0, html.indexOf('PIF1'));
  const match = beforeName.match(/<text x="(-?\d+(?:\.\d+)?)"[^>]*>[^<]*$/);
  return Number(match?.[1]);
}

const geometry = {
  visibleFeatures: [
    {
      id: 'pif1',
      name: longName,
      ftype: 'mRNA',
      start: 0,
      end: 0,
      strand: '+',
      color: '#60A5FA',
      segments: [{ start: 0, end: 0 }],
    },
  ],
  hoveredFeature: 'pif1',
  featureLabelsBelow: false,
  labelViewport: null,
  labelBounds: { left: 64, right: 400, rightFeat: 400 },
  labelIdPrefix: 'test-feature-labels',
  sp: (start, end) => [{ row: 0, colStart: start, colEnd: end }],
  abutColors: { feat: {}, seg: {} },
  getSeqY: () => 0,
  alignLaneInfo: { chromBelow: [0], counts: [0] },
  featureRowTracks: {},
  lp: { featTrackHeight: 10, featBaseOffset: 20 },
  ALIGN_FEAT_GAP: 10,
  rowCounts: [10],
  colVis: (column) => column,
  isDraggingRef: { current: false },
  featureLeaveRef: { current: null },
  setHoveredFeature: vi.fn(),
  openFeatureMenu: vi.fn(),
  selectFeature: vi.fn(),
  setCreateFeatureLoc: vi.fn(),
  setFeatureInfoFeature: vi.fn(),
};

describe('feature label viewport bounds', () => {
  it('clips a long forward label at the left inset and scrolls it on hover', () => {
    const html = renderToString(<>{renderFeatureLabels(geometry)}</>);

    expect(html).toContain('<clipPath id="test-feature-labels-clip-0"');
    expect(html).toContain('x="64"');
    expect(html).toContain('width="100"');
    expect(html).toContain('clip-path="url(#test-feature-labels-clip-0)"');
    expect(html).toContain('clip-path="url(#test-feature-labels-clip-0-name)"');
    expect(html).toContain('featureLabelScroll');
    expect(html).toContain('linear infinite');
    expect(html).not.toContain('infinite alternate');
    expect(html).toContain('text-anchor="start"');
    expect(html.match(/DNA helicase, transcript variant X2/g)).toHaveLength(4);
    expect(html).toContain(`x="${32 + featureLabelW(longName) + LABEL_LOOP_GAP}"`);
    const arrows = html.match(/<text[^>]*>&gt;<\/text>/g) || [];
    expect(arrows).toHaveLength(2);
    expect(arrows.every((arrow) => !arrow.includes('featureLabelScroll'))).toBe(true);
    expect(arrows.every((arrow) => !arrow.includes('feature-label-marquee'))).toBe(true);
  });

  it('keeps collapsed label hit areas within their own text and arrows', () => {
    const names = ['DSCP', 'SV40 NLS', 'dParTasR'];
    const features = names.map((name, index) => ({
      id: name,
      name,
      ftype: 'misc_feature',
      start: 10 + index * 20,
      end: 15 + index * 20,
      strand: '+',
      color: '#60A5FA',
      segments: [{ start: 10 + index * 20, end: 15 + index * 20 }],
    }));
    const html = renderToString(
      <>
        {renderFeatureLabels({
          ...geometry,
          visibleFeatures: features,
          hoveredFeature: null,
          labelBounds: { left: 0, right: 1000, rightFeat: 1000 },
        })}
      </>,
    );
    const hitAreas = [
      ...html.matchAll(/<rect x="([\d.-]+)"[^>]*width="([\d.-]+)"[^>]*fill="transparent"/g),
    ];

    expect(hitAreas).toHaveLength(names.length);
    hitAreas.forEach((match, index) => {
      const width = featureLabelW(names[index]) + featureLabelW('>') + 12;
      expect(Number(match[2])).toBe(width);
      expect(Number(match[1])).toBe(getX(features[index].start) - 8 - width);
    });
  });

  it('starts scrolling from the collapsed label position', () => {
    const collapsed = renderToString(
      <>{renderFeatureLabels({ ...geometry, hoveredFeature: null })}</>,
    );
    const expanded = renderToString(<>{renderFeatureLabels(geometry)}</>);

    expect(firstNameX(collapsed)).toBe(144);
    expect(firstNameX(expanded)).toBe(firstNameX(collapsed) - featureLabelW("PIF1 5'-to-3··"));
  });

  it('expands, scrolls, and underlines a selected label without hover', () => {
    const html = renderToString(
      <>
        {renderFeatureLabels({
          ...geometry,
          hoveredFeature: null,
          selectedFeatureId: 'pif1',
        })}
      </>,
    );

    expect(html).toContain('DNA helicase, transcript variant X2');
    expect(html).toContain('featureLabelScroll');
    expect(html).not.toContain('<line');
    expect(html.match(/text-decoration:underline/g)).toHaveLength(2);
    expect(html.match(/text-decoration-color:#60A5FA/g)).toHaveLength(2);
    expect(html).toContain('text-underline-offset:2px');
  });

  it('keeps the continuous label window fixed before and after hover', () => {
    const viewport = { left: 64, right: 1000, rightFeat: 1000 };
    const continuous = {
      ...geometry,
      featureLabelsBelow: true,
      labelViewport: viewport,
      labelBounds: viewport,
      hoveredFeature: null,
    };
    const collapsed = renderToString(<>{renderFeatureLabels(continuous)}</>);
    const expanded = renderToString(
      <>{renderFeatureLabels({ ...continuous, hoveredFeature: 'pif1' })}</>,
    );

    expect(collapsed).toContain('width="320"');
    expect(collapsed).toContain('··');
    expect(collapsed).not.toContain('featureLabelScroll');
    expect(expanded).toContain('width="320"');
    expect(expanded).toContain('width="296"');
    expect(expanded).toContain('featureLabelScroll');
    expect(firstNameX(expanded)).toBe(firstNameX(collapsed));
    for (const html of [collapsed, expanded]) {
      const arrows = html.match(/<text[^>]*>&gt;<\/text>/g) || [];
      expect(arrows).toHaveLength(2);
      expect(arrows.every((arrow) => arrow.includes('x="480"'))).toBe(true);
    }
  });

  it('draws the underline under the full-length PIF1 gene label', () => {
    const gene = {
      ...geometry.visibleFeatures[0],
      id: 'pif1-gene',
      name: 'PIF1',
      ftype: 'gene',
      end: 11430,
      segments: [{ start: 0, end: 11430 }],
    };
    const html = renderToString(
      <>
        {renderFeatureLabels({
          ...geometry,
          visibleFeatures: [gene],
          hoveredFeature: null,
          selectedFeatureId: 'pif1-gene',
        })}
      </>,
    );

    expect(html).toContain('text-decoration:underline');
    expect(html).toContain('text-decoration-color:#60A5FA');
    expect(html).not.toContain('<line');
    expect(html).not.toContain('featureLabelScroll');
  });

  it('clips a long reverse label at the right viewport edge', () => {
    const html = renderToString(
      <>
        {renderFeatureLabels({
          ...geometry,
          visibleFeatures: [{ ...geometry.visibleFeatures[0], strand: '-' }],
        })}
      </>,
    );

    expect(html).toContain('x="192"');
    expect(html).toContain('width="208"');
    expect(html).toContain('featureLabelScroll');
    const arrows = html.match(/<text[^>]*>&lt;<\/text>/g) || [];
    expect(arrows).toHaveLength(2);
    expect(arrows.every((arrow) => !arrow.includes('featureLabelScroll'))).toBe(true);
  });
});
