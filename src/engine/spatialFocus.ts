import {
  computeCursorGazeTargets,
  normalizeCursorTarget,
  stepCursorGaze,
  type CursorGazeTargets,
  type Point2D,
} from './cursorGaze.ts';

export interface FocusPoint extends Point2D {
  viewRevision: number;
  space: 'screen-dip' | 'client-css';
  eyesOnly?: boolean;
  ttlMs?: number;
}

export interface FocusView {
  currentViewRevision: number;
  /** Elapsed host monotonic time since observation. Required for a target with a TTL. */
  ageMs?: number;
  viewportWidth: number;
  viewportHeight: number;
  faceOriginCss: Point2D;
  gazeRadiusCss: Point2D;
  windowBoundsDip?: Point2D & { width: number; height: number };
  /** Screen DIP position of client (0, 0), including any content offset. */
  contentOriginDip?: Point2D;
  /** Clockwise content rotation relative to screen DIP axes. Electron display rotation is already applied. */
  contentRotationDeg?: 0 | 90 | 180 | 270;
  /** Physical pixels per DIP. The host converts capture pixels to DIP before submitting a point. */
  scaleFactor?: number;
  /** Host-provided normalized direction, positive Y up, when exact placement is unavailable. */
  directionHint?: Point2D;
}

export interface CoGazeTargets extends CursorGazeTargets {
  eyesOnly: boolean;
}

function finitePoint(point?: Point2D): point is Point2D {
  return !!point && Number.isFinite(point.x) && Number.isFinite(point.y);
}

function positive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

// Electron's frameless content and screen positions are both logical units. Applying
// the monitor's pixel ratio again would move the target when crossing displays.
function screenToClient(point: Point2D, view: FocusView): Point2D | null {
  const { windowBoundsDip: bounds, contentOriginDip, contentRotationDeg: rotation = 0 } = view;
  const origin = contentOriginDip ?? bounds;
  if (!finitePoint(origin)) return null;
  let x = point.x - origin.x;
  let y = point.y - origin.y;
  if (!contentOriginDip && bounds) {
    if (!positive(bounds.width) || !positive(bounds.height)) return null;
    // The bounding box starts at its minimum screen coordinates after rotation.
    if (rotation === 90 || rotation === 180) x -= bounds.width;
    if (rotation === 180 || rotation === 270) y -= bounds.height;
  }
  switch (rotation) {
    case 0: return { x, y };
    case 90: return { x: y, y: -x };
    case 180: return { x: -x, y: -y };
    case 270: return { x: -y, y: x };
    default: return null;
  }
}

/** Resolve afresh each frame. A stale observation also invalidates its direction hint. */
export function resolveSpatialFocus(
  focus: FocusPoint | null | undefined,
  view: FocusView
): CoGazeTargets | null {
  if (!focus || !finitePoint(focus) || (focus.space !== 'screen-dip' && focus.space !== 'client-css') ||
      !Number.isSafeInteger(focus.viewRevision) ||
      focus.viewRevision < 0 || focus.viewRevision !== view.currentViewRevision) return null;
  if (focus.ttlMs !== undefined) {
    const age = view.ageMs;
    if (!positive(focus.ttlMs) || age === undefined || !Number.isFinite(age) ||
        age < 0 || age >= focus.ttlMs) return null;
  }
  const { faceOriginCss, gazeRadiusCss, directionHint } = view;
  const eyesOnly = focus.eyesOnly === true;
  const pointerClient = focus.space === 'client-css' ? focus : screenToClient(focus, view);
  const canAnchor = pointerClient && finitePoint(pointerClient) && finitePoint(faceOriginCss) &&
    positive(view.viewportWidth) && positive(view.viewportHeight) &&
    finitePoint(gazeRadiusCss) && positive(gazeRadiusCss.x) && positive(gazeRadiusCss.y);
  if (!canAnchor && !finitePoint(directionHint)) return null;
  const targets = computeCursorGazeTargets({
    cursorTarget: directionHint ? normalizeCursorTarget(directionHint.x, directionHint.y) : { x: 0, y: 0 },
    pointerClient,
    eyeAnchor: canAnchor ? { ...faceOriginCss, radiusX: gazeRadiusCss.x, radiusY: gazeRadiusCss.y } : null,
    eyesOnly,
  });
  return { ...targets, eyesOnly };
}

export interface CoGazeState {
  eye: Point2D;
  head: Point2D;
  target: CoGazeTargets | null;
}

export function createCoGazeState(): CoGazeState {
  return { eye: { x: 0, y: 0 }, head: { x: 0, y: 0 }, target: null };
}

const neutral = { eyeTargetX: 0, eyeTargetY: 0, headTargetX: 0, headTargetY: 0 };

/** Use the same independent eye/head response times as cursor tracking. dt is in seconds. */
export function stepCoGaze(state: CoGazeState, dt: number): CoGazeState {
  const eye = { ...state.eye };
  const head = state.target?.eyesOnly ? { x: 0, y: 0 } : { ...state.head };
  stepCursorGaze(eye, head, state.target ?? neutral, dt);
  return { eye, head, target: state.target };
}
