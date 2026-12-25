export function featureLabelLayout({
  continuous,
  scrollX,
  viewportW,
  leftViewportInset,
  onHideAlignment,
  padL,
  padR,
  svgWidth,
  scale = 1,
}) {
  // Screen-pixel margins convert to SVG base units so they stay fixed while
  // the canvas viewBox scales with the editor font size.
  const padLBase = padL / scale;
  const padRBase = padR / scale;
  const centerOffset = Math.max(0, (viewportW - padLBase - padRBase - svgWidth) / 2);
  const viewportLeft = (continuous ? scrollX : 0) - padLBase - centerOffset;
  const right = viewportLeft + viewportW - (continuous ? 32 : 16) / scale;
  const labelBounds = {
    left: viewportLeft + leftViewportInset / scale + (continuous ? 48 : 0) / scale,
    right,
    rightFeat: right - (onHideAlignment ? 26 : 8) / scale,
  };
  return { labelBounds, labelViewport: continuous ? labelBounds : null };
}
