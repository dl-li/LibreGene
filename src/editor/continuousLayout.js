const MANY_ALIGNMENTS = 6;
const SEQUENCE_VIEWPORT_FRACTION = 0.22;
const DEFAULT_ENZYME_VIEWPORT_FRACTION = 0.45;

export function allowsNativeVerticalScroll(viewMode) {
  return viewMode !== 'continuous';
}

export function continuousTopPadding({ viewportHeight, contentHeight, sequenceY, alignmentCount }) {
  const centered = Math.max(0, (viewportHeight - contentHeight) / 2);
  const upperViewportPad = Math.max(0, viewportHeight * SEQUENCE_VIEWPORT_FRACTION - sequenceY);
  const crowdedAbove = sequenceY > viewportHeight * DEFAULT_ENZYME_VIEWPORT_FRACTION;
  if (alignmentCount < MANY_ALIGNMENTS && !crowdedAbove) return centered;
  return Math.min(centered, upperViewportPad);
}

export function continuousEnzymeLiftCap({ viewportHeight, trackHeight, labelBase, abovePad }) {
  return Math.max(
    trackHeight * 2,
    viewportHeight * DEFAULT_ENZYME_VIEWPORT_FRACTION - (labelBase + abovePad),
  );
}
