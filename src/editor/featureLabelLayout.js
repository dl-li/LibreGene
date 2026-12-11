export function featureLabelLayout({
  continuous,
  scrollX,
  viewportW,
  leftViewportInset,
  onHideAlignment,
  padL,
  padR,
  svgWidth,
}) {
  const centerOffset = Math.max(0, (viewportW - padL - padR - svgWidth) / 2);
  const viewportLeft = (continuous ? scrollX : 0) - padL - centerOffset;
  const right = viewportLeft + viewportW - (continuous ? 32 : 16);
  const labelBounds = {
    left: viewportLeft + leftViewportInset + (continuous ? 48 : 0),
    right,
    rightFeat: right - (onHideAlignment ? 26 : 8),
  };
  return { labelBounds, labelViewport: continuous ? labelBounds : null };
}
