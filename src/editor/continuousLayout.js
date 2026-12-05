const MANY_ALIGNMENTS = 6;
const SEQUENCE_VIEWPORT_FRACTION = 0.22;

export function allowsNativeVerticalScroll(viewMode) {
  return viewMode !== 'continuous';
}

export function continuousTopPadding({ viewportHeight, contentHeight, sequenceY, alignmentCount }) {
  const centered = Math.max(0, (viewportHeight - contentHeight) / 2);
  const upperViewportPad = Math.max(0, viewportHeight * SEQUENCE_VIEWPORT_FRACTION - sequenceY);
  if (alignmentCount < MANY_ALIGNMENTS && upperViewportPad > 0) return centered;
  return Math.min(centered, upperViewportPad);
}

export function continuousEnzymeLiftCap({ viewportHeight, trackHeight, labelBase, abovePad }) {
  return Math.max(
    trackHeight * 2,
    viewportHeight * SEQUENCE_VIEWPORT_FRACTION - (labelBase + abovePad),
  );
}
