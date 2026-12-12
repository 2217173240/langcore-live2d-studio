import type { ParamId, ParamValues } from '../types/live2d.ts';

type Point = { x: number; y: number };

export function followCursor(p: ParamValues, current: Point, target: Point, dt: number) {
  const alpha = 1 - Math.exp(-8.5 * dt);
  const x = current.x += (target.x - current.x) * alpha;
  const y = current.y += (target.y - current.y) * alpha;
  p.ParamAngleX = x * 24;
  p.ParamAngleY = y * 18;
  p.ParamAngleZ = x * -7.5;
  p.ParamBodyAngleX = x * 9.5;
  p.ParamBodyAngleY = y * 4.5;
  p.ParamBodyAngleZ = x * -5.5;
  p.ParamEyeBallX = x * 0.88;
  p.ParamEyeBallY = y * 0.75;
  p.ParamArmL = -x * 0.14 + y * 0.08;
  p.ParamArmR = x * 0.14 + y * 0.08;
}

export function playDemo(p: ParamValues, t: number) {
  p.ParamAngleX = Math.sin(t * 0.92) * 16 + Math.sin(t * 0.37) * 4;
  p.ParamAngleY = Math.sin(t * 1.2) * 8;
  p.ParamAngleZ = Math.cos(t * 0.78) * 7.5;
  p.ParamBodyAngleX = Math.sin(t * 0.92 - 0.35) * 7.5;
  p.ParamBodyAngleY = Math.sin(t * 1.2 - 0.4) * 3.5;
  p.ParamBodyAngleZ = Math.cos(t * 0.78 - 0.32) * 5.2;
  p.ParamArmL = Math.sin(t * 1.15) * 0.2;
  p.ParamArmR = Math.sin(t * 1.15 + 0.6) * 0.2;
  p.ParamEyeBallX = Math.sin(t * 1.35) * 0.7;
  p.ParamEyeBallY = Math.sin(t * 0.85) * 0.32;
  const gate = Math.max(0, Math.sin(t * 0.85));
  p.ParamMouthOpenY = Math.max(p.ParamMouthOpenY, (Math.sin(t * 5.2) * 0.5 + 0.5) * gate * 0.68);
  p.ParamMouthFunnel = Math.max(p.ParamMouthFunnel, Math.max(0, Math.cos(t * 2.1)) * 0.4 * gate);
  p.ParamMouthForm += (0.35 + Math.sin(t * 1.7) * 0.5 - p.ParamMouthForm) * (gate * 0.6);
}

/** Only the channels owned by the expression move. Round the last step to the exact target. */
export function easeExpression(p: ParamValues, target: Partial<ParamValues>, dt: number): boolean {
  const alpha = 1 - Math.exp(-11 * dt);
  let maxDiff = 0;
  for (const key in target) {
    const id = key as ParamId;
    const value = target[id]!;
    p[id] += (value - p[id]) * alpha;
    maxDiff = Math.max(maxDiff, Math.abs(p[id] - value));
  }
  if (maxDiff >= 0.004) return false;
  Object.assign(p, target);
  return true;
}
