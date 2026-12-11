export function featureLabelLayout({
  continuous,
  scrollX,
  viewportW,
  leftViewportInset,
  onHideAlignment,
  padL,
  padR,
  svgWidth,
  measuredViewportLeft = null,
}) {
  const centerOffset = Math.max(0, (viewportW - padL - padR - svgWidth) / 2);
  const viewportLeft = measuredViewportLeft ?? scrollX - padL - centerOffset;
  const right = viewportLeft + viewportW - 32;
  const labelBounds = {
    left: viewportLeft + leftViewportInset + 48,
    right,
    rightFeat: right - (onHideAlignment ? 26 : 8),
  };
  return { labelBounds, labelViewport: continuous ? labelBounds : null };
}
