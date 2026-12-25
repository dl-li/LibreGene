import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SequenceEditor from '../SequenceEditor';
import {
  DEFAULT_EDITOR_FONT_SCALE,
  EDITOR_FONT_SCALE_LEVELS,
  editorCanvasColumns,
  editorCanvasFrame,
  isEditorFontScale,
  normalizeEditorFontScale,
} from '../editor/fontScale';
import { cw, endX, startX } from '../editorConstants';

const sequence = `ATG${'GCT'.repeat(38)}TAA`;
const feature = {
  id: 'cds-1',
  name: 'Test CDS',
  ftype: 'CDS',
  start: 0,
  end: sequence.length - 1,
  strand: '+',
  color: '#60A5FA',
  segments: [{ start: 0, end: sequence.length - 1 }],
};

function renderEditor(editorFontScale) {
  return renderToString(
    React.createElement(SequenceEditor, {
      sequence,
      features: [feature],
      enzymes: [],
      primers: [],
      editorFontScale,
    }),
  );
}

function mainSvgTag(html) {
  return html.match(/<svg width="100%"[^>]*>/)?.[0] || '';
}

function viewBoxNumbers(svgTag) {
  return svgTag
    .match(/viewBox="([^"]+)"/)?.[1]
    .split(' ')
    .map((value) => Number(value));
}

describe('editor font scale presets', () => {
  it('has five ascending levels with the middle level as default', () => {
    expect(EDITOR_FONT_SCALE_LEVELS).toHaveLength(5);
    const values = EDITOR_FONT_SCALE_LEVELS.map((level) => level.value);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(values[2]).toBe(1);
    expect(DEFAULT_EDITOR_FONT_SCALE).toBe(1);
    expect(values.every(isEditorFontScale)).toBe(true);
    expect(isEditorFontScale(0.75)).toBe(false);
    expect(normalizeEditorFontScale(0.75)).toBe(DEFAULT_EDITOR_FONT_SCALE);
    expect(normalizeEditorFontScale(undefined)).toBe(DEFAULT_EDITOR_FONT_SCALE);
  });

  it('keeps the physical left and right gutters fixed while scaling the grid', () => {
    const scale = 1.2;
    const frame = editorCanvasFrame({ svgWidth: 1080, svgHeight: 212, scale });

    expect(frame.width).toBeCloseTo(172 + 720 * scale + 188);
    expect((startX - frame.viewBoxX) * scale).toBeCloseTo(startX);
    expect((frame.viewBoxX + frame.viewBoxWidth - (1080 - endX)) * scale).toBeCloseTo(endX);

    const columnsAt100 = editorCanvasColumns({ clientWidth: 1000, padX: 32, scale: 1 });
    const columnsAt120 = editorCanvasColumns({ clientWidth: 1000, padX: 32, scale });
    expect(columnsAt100).toBe(50);
    expect(columnsAt120).toBe(42);
    // The center grid's pixel width must not shrink when the font grows.
    expect(columnsAt120 * cw * scale).toBeGreaterThan(columnsAt100 * cw);
  });

  it('scales the editor canvas uniformly while cropping only the gutter surplus', () => {
    const baseHtml = renderEditor(1);
    const scaledHtml = renderEditor(1.2);
    const baseSvg = mainSvgTag(baseHtml);
    const scaledSvg = mainSvgTag(scaledHtml);

    const baseBox = viewBoxNumbers(baseSvg);
    const scaledBox = viewBoxNumbers(scaledSvg);
    expect(baseBox).toEqual([0, 0, 1080, 212]);
    expect(scaledBox[0]).toBeCloseTo(172 - 172 / 1.2);
    expect(scaledBox[1]).toBe(0);
    expect(scaledBox[2]).toBeCloseTo(720 + (172 + 188) / 1.2);
    expect(scaledBox[3]).toBe(212);
    const baseHeight = Number(baseSvg.match(/height="([^"]+)"/)?.[1]);
    const scaledHeight = Number(scaledSvg.match(/height="([^"]+)"/)?.[1]);
    expect(scaledHeight).toBeCloseTo(baseHeight * 1.2);
    expect(baseHtml).toContain('width:1080px');
    expect(scaledHtml).toContain('width:1224px');

    // Sequence glyphs, labels and translations keep the same base-unit
    // positions at both levels; only the SVG viewport mapping changes.
    const sequenceText = (html) => html.match(/<text y="100"[^>]*font-size="14px"[^>]*>/)?.[0];
    expect(sequenceText(scaledHtml)).toBe(sequenceText(baseHtml));
    const translation = (html) =>
      html.match(/<text x="190" y="114" font-size="10"[^>]*>M<\/text>/)?.[0];
    expect(translation(scaledHtml)).toBe(translation(baseHtml));
    expect(translation(scaledHtml)).toBeTruthy();
    const label = (html) =>
      html.match(/<text x="144" y="118" font-size="12px"[^>]*>Test CDS<\/text>/)?.[0];
    expect(label(scaledHtml)).toBe(label(baseHtml));
    expect(label(scaledHtml)).toBeTruthy();
    expect(baseHtml).toContain('font-size="14px"');
    expect(baseHtml).toContain('font-size="10"');
    expect(baseHtml).toContain('>M<');
  });

  it('also scales down without changing the canvas geometry', () => {
    const baseSvg = mainSvgTag(renderEditor(1));
    const smallSvg = mainSvgTag(renderEditor(0.8));
    const baseHeight = Number(baseSvg.match(/height="([^"]+)"/)?.[1]);
    const smallHeight = Number(smallSvg.match(/height="([^"]+)"/)?.[1]);
    expect(smallHeight).toBeCloseTo(baseHeight * 0.8);
    expect(viewBoxNumbers(smallSvg)[2]).toBeCloseTo(720 + (172 + 188) / 0.8);
  });
});
