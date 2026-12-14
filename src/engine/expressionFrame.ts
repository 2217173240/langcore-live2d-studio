import type { ParsedRigManifest } from '../characters/types';

interface Axis {
  readonly cos: number;
  readonly sin: number;
}

function axis(radians: number): Axis {
  return { cos: Math.cos(radians), sin: Math.sin(radians) };
}

/** 眼线决定脸部横轴，张口与闭口素材分别标定。每次载入只计算一次。 */
export function expressionFrame(rig: ParsedRigManifest) {
  const { eyeLCenter: left, eyeRCenter: right, expressionAxes: angles } = rig;
  if (!angles) return null;
  return {
    face: axis(Math.atan2(left[1] - right[1], left[0] - right[0])),
    closed: axis(angles.closedMouth * Math.PI / 180),
    open: axis(angles.openMouth * Math.PI / 180),
    mouth: rig.mouthCenter,
    left,
    right,
  };
}

/** 先把点投影到原画局部坐标，再沿面部方向缩放。所有口腔图层共享同一锚点。 */
export function scaleExpressionPoint(
  out: Float64Array, source: Axis, face: Axis, center: readonly [number, number],
  x: number, y: number, scaleX: number, scaleY: number, offsetX: number, offsetY: number
): void {
  const dx = x - center[0];
  const dy = y - center[1];
  const u = (dx * source.cos + dy * source.sin) * scaleX + offsetX;
  const v = (dy * source.cos - dx * source.sin) * scaleY + offsetY;
  out[0] = center[0] + u * face.cos - v * face.sin;
  out[1] = center[1] + u * face.sin + v * face.cos;
}
