/** Mouse wheel notches to zoom by: positive zooms in, at most one notch per event. */
export function wheelZoomNotches(e: Pick<WheelEvent, 'ctrlKey' | 'deltaMode' | 'deltaY'>): number {
  // Line and page deltas (Firefox mouse wheels, page scrolling on Windows) arrive once per notch.
  if (e.deltaMode !== 0) return -Math.sign(e.deltaY);
  // A trackpad pinch arrives as ctrl + wheel, where about 7 px stand for a 7 % spread of the fingers.
  const notchPx = e.ctrlKey ? 7 : 100;
  return Math.max(-1, Math.min(1, -e.deltaY / notchPx));
}
