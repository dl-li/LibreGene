const MANY_ALIGNMENTS = 6;
const SEQUENCE_VIEWPORT_FRACTION = 0.22;

export function continuousTopPadding({ viewportHeight, contentHeight, sequenceY, alignmentCount }) {
  const centered = Math.max(0, (viewportHeight - contentHeight) / 2);
  if (alignmentCount < MANY_ALIGNMENTS) return centered;
  const upperViewportPad = Math.max(0, viewportHeight * SEQUENCE_VIEWPORT_FRACTION - sequenceY);
  return Math.min(centered, upperViewportPad);
}
