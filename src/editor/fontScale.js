import { cw, endX, startX } from '../editorConstants';

// Editor-canvas font scale presets. The whole editor SVG is scaled uniformly
// (viewBox), so sequence cells, labels, translations and their geometry stay
// aligned at every level. The label gutters (startX/endX) stay fixed in
// screen pixels, so growing the font does not take width away from the
// sequence grid. The middle preset is the default.
export const EDITOR_FONT_SCALE_LEVELS = [
  { value: 0.8, percent: 80 },
  { value: 0.9, percent: 90 },
  { value: 1, percent: 100 },
  { value: 1.1, percent: 110 },
  { value: 1.2, percent: 120 },
];

export const DEFAULT_EDITOR_FONT_SCALE = EDITOR_FONT_SCALE_LEVELS[2].value;

export const isEditorFontScale = (value) =>
  EDITOR_FONT_SCALE_LEVELS.some((level) => level.value === value);

export const normalizeEditorFontScale = (value) =>
  isEditorFontScale(value) ? value : DEFAULT_EDITOR_FONT_SCALE;

export function editorCanvasFrame({ svgWidth, svgHeight, scale }) {
  const viewBoxX = startX - startX / scale;
  const viewBoxWidth = svgWidth - startX - endX + (startX + endX) / scale;
  return {
    viewBoxX,
    viewBoxWidth,
    width: viewBoxWidth * scale,
    height: svgHeight * scale,
  };
}

export function editorCanvasColumns({ clientWidth, padX, scale }) {
  return Math.max(20, Math.floor((clientWidth - padX - startX - endX) / (cw * scale)));
}
