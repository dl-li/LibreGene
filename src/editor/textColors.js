import { editorCanvasHex, ensureReadableColor } from './colors';

// Per-strand sequence text colors (ProjectData.textColorsTop/Bottom):
// [{start, end, color}] runs, 0-based inclusive, canonical (sorted,
// non-overlapping, no adjacent same-color runs — enforced by the backend's
// strand_colors::canonicalize and by the writers below).

// Preset palettes for the selection context menu and display-time color mapping.
export const TEXT_COLOR_PALETTE = [
  { label: 'Green', color: '#008429' },
  { label: 'Blue', color: '#0065af' },
  { label: 'Orange', color: '#da8200' },
  { label: 'Red', color: '#e00000' },
  { label: 'Purple', color: '#7b2bb1' },
  { label: 'Cyan', color: '#0092bd' },
  { label: 'Yellow', color: '#b0ab00' },
  { label: 'Gray', color: '#707070' },
];

export const HIGH_CONTRAST_TEXT_COLOR_PALETTE = [
  { label: 'Green', color: '#00cc44' },
  { label: 'Blue', color: '#00aaff' },
  { label: 'Orange', color: '#ff9100' },
  { label: 'Red', color: '#ff0000' },
  { label: 'Purple', color: '#9d00ff' },
  { label: 'Cyan', color: '#00eaff' },
  { label: 'Yellow', color: '#ffea00' },
  { label: 'Gray', color: '#000000' },
];

const LEGACY_TEXT_COLOR_PAIRS = [
  ['#009844', '#00b050'],
  ['#0065af', '#0070c0'],
  ['#da8200', '#ffa500'],
  ['#e00000', '#ff0000'],
  ['#662990', '#7030a0'],
  ['#0092bd', '#00b0f0'],
  ['#b0ab00', '#e6e600'],
  ['#707070', '#808080'],
];
const TEXT_COLOR_MAPPINGS = TEXT_COLOR_PALETTE.map((entry, index) => ({
  balanced: entry.color,
  vivid: HIGH_CONTRAST_TEXT_COLOR_PALETTE[index].color,
  legacy: LEGACY_TEXT_COLOR_PAIRS[index],
}));
const TO_HIGH_CONTRAST = new Map(
  TEXT_COLOR_MAPPINGS.flatMap(({ balanced, vivid, legacy }) => [
    [balanced, vivid],
    [vivid, vivid],
    [legacy[0], vivid],
    [legacy[1], vivid],
  ]),
);
const TO_BALANCED = new Map(
  TEXT_COLOR_MAPPINGS.flatMap(({ balanced, vivid, legacy }) => [
    [balanced, balanced],
    [vivid, balanced],
    [legacy[0], balanced],
    [legacy[1], balanced],
  ]),
);

export function mapTextColorPalette(ranges, highContrast) {
  if (!ranges?.length) return ranges;
  const colors = highContrast ? TO_HIGH_CONTRAST : TO_BALANCED;
  let changed = false;
  const next = ranges.map((range) => {
    const color = colors.get(range.color?.toLowerCase());
    if (!color || color === range.color) return range;
    changed = true;
    return { ...range, color };
  });
  return changed ? next : ranges;
}

export const DEFAULT_TEXT_FILL = 'var(--editor-foreground)';

export const resolveTextColor = (color, darkMode = false, highContrast = false) =>
  color
    ? highContrast
      ? color
      : ensureReadableColor(color, editorCanvasHex(darkMode))
    : DEFAULT_TEXT_FILL;

/**
 * Shift/clip color runs after replacing [editStart, editEnd] (0-based
 * inclusive, oldLen bases) with newLen bases. Mirrors the backend
 * utils::adjust_text_colors_for_edit (same span math as adjustAnnotations):
 * equal-length edits are a no-op, runs fully inside the replaced span drop,
 * runs spanning it stretch over the inserted bases.
 */
export function adjustTextColorsForEdit(ranges, editStart, editEnd, oldLen, newLen) {
  const delta = newLen - oldLen;
  if (delta === 0) return ranges;
  const out = [];
  for (const r of ranges || []) {
    const s = r.start;
    const e = r.end;
    if (e < editStart) {
      out.push(r);
      continue;
    }
    if (s > editEnd) {
      out.push({ ...r, start: s + delta, end: e + delta });
      continue;
    }
    const ns = s < editStart ? s : editStart + newLen;
    const ne = e > editEnd ? e + delta : editStart + newLen - 1;
    if (ns > ne) continue;
    out.push({ ...r, start: ns, end: ne });
  }
  // Re-merge adjacent same-color runs produced by clipping.
  out.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && last.color === r.color && last.end + 1 >= r.start) {
      last.end = Math.max(last.end, r.end);
      continue;
    }
    merged.push({ ...r });
  }
  return merged;
}

/**
 * Split the `len` columns starting at absolute template column `absStart`
 * into pieces of uniform color. Returns [{off, len, color}] where color is
 * null for default-colored stretches. `ranges` must be canonical.
 */
export function splitByTextColor(absStart, len, ranges) {
  const pieces = [];
  let pos = 0;
  for (const r of ranges || []) {
    const s = Math.max(r.start, absStart) - absStart;
    const e = Math.min(r.end, absStart + len - 1) - absStart;
    if (s > e) continue;
    if (s > pos) pieces.push({ off: pos, len: s - pos, color: null });
    pieces.push({ off: s, len: e - s + 1, color: r.color });
    pos = e + 1;
  }
  if (pos < len) pieces.push({ off: pos, len: len - pos, color: null });
  return pieces;
}
