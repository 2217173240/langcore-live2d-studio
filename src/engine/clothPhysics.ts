import { evalCubicWarpDeltaInto } from './bezierWarp.ts';
import { PartRole } from './partRole.ts';

export interface ClothRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SkirtFieldBounds {
  hasSkirtBounds: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SkirtClothFrame {
  sway1: number;
  sway2: number;
  breath: number;
  timeSec: number;
  skirtH: number;
  warpDx: Float32Array;
  warpDy: Float32Array;
}

export interface SkirtLayerClothOpts {
  isBackLayer: boolean;
  isSkirtPanel: boolean;
  isSkirtRibbon: boolean;
  strandLag: number;
  physicsScale: number;
  localV: number;
}

/**
 * Computes one unified waist-to-hem cloth domain spanning every primary skirt layer
 * (`SKIRT_PLEATED` + non-ribbon `skirt_*` `CLOTH_SWAY` tiers). Single-skirt rigs resolve to
 * `skirt_pleated`'s exact box; multi-tier high-low gowns avoid clamping wide overskirts or
 * floor-length rear trains against a small inner petticoat.
 */
export function computeUnifiedSkirtBounds(
  parts: readonly {
    id: string;
    role: PartRole;
    isSkirtRibbon: boolean;
    bounds: ClothRect;
  }[]
): SkirtFieldBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const isPrimarySkirt =
      p.role === PartRole.SKIRT_PLEATED ||
      (p.role === PartRole.CLOTH_SWAY && p.id.startsWith('skirt_') && !p.isSkirtRibbon);
    if (!isPrimarySkirt) continue;
    const b = p.bounds;
    if (b.w <= 0 || b.h <= 0) continue;
    found = true;
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.w > maxX) maxX = b.x + b.w;
    if (b.y + b.h > maxY) maxY = b.y + b.h;
  }

  if (!found) {
    return { hasSkirtBounds: false, x: 0, y: 0, w: 1, h: 1 };
  }
  return {
    hasSkirtBounds: true,
    x: minX,
    y: minY,
    w: Math.max(1, maxX - minX),
    h: Math.max(1, maxY - minY),
  };
}

/**
 * Populates the 4x4 cubic Bezier skirt cloth control grid using two coupled physics stages:
 * - Upper/mid skirt follows heavy `sway1` (`ParamSkirtSway`)
 * - Lower hem lags via lighter 2nd-stage `sway2` (`ParamRibbonSway`) for genuine S-curve whip
 * - Non-linear windward/leeward gathering and circular arc-length lift prevent flat ruler shear
 */
export function fillSkirtBezierGrid(frame: SkirtClothFrame): void {
  const { sway1, sway2, breath, skirtH, warpDx, warpDy } = frame;
  warpDx.fill(0);
  warpDy.fill(0);

  const midLat = (sway1 * 0.72 + sway2 * 0.28) * 26;
  const hemLat = (sway1 * 0.38 + sway2 * 0.62) * 44;
  const upperLat = sway1 * 11;
  const energy = Math.abs(sway1) * 0.65 + Math.abs(sway2) * 0.55;
  const flare = energy * 16 + breath * 4.2;
  const effLen = Math.max(180, skirtH * 0.85);

  for (let c = 0; c < 4; c++) {
    const side = (c - 1.5) / 1.5; // [-1, +1]
    const edgeSq = side * side;
    // Leading side fans out gently while trailing pleats gather slightly
    const gatherMid = (1 - edgeSq * 0.35) * sway1 * 3.8;
    const gatherHem = (1 - edgeSq * 0.28) * sway2 * 6.2;

    const dx1 = upperLat + side * flare * 0.22;
    const dx2 = midLat + side * flare * 0.62 + gatherMid;
    const dx3 = hemLat + side * flare + gatherHem;

    warpDx[4 + c] = dx1;
    warpDx[8 + c] = dx2;
    warpDx[12 + c] = dx3;

    // Circular pendulum arc-length preservation (dy = -dx^2 / 2L) + aerodynamic side lift
    const arc1 = -(dx1 * dx1) / (2 * effLen) * 0.55;
    const arc2 = -(dx2 * dx2) / (2 * effLen) * 0.85;
    const arc3 = -(dx3 * dx3) / (2 * effLen);
    const aeroMid = -side * (sway1 * 3.4 + sway2 * 1.4);
    const aeroHem = -side * (sway1 * 5.2 + sway2 * 4.4);

    warpDy[4 + c] = arc1;
    warpDy[8 + c] = arc2 + aeroMid;
    warpDy[12 + c] = arc3 + aeroHem;
  }
}

/**
 * Evaluates physically layered cloth displacement `(dx, dy)` at unified skirt UV `(su, sv)`.
 * Adds travelling vertical S-wave lag, multi-pleat accordion gathering, and hem ruffle ripples
 * smoothly weighted by `sv^1.45` so the waistband (`sv = 0`) stays 100% locked.
 */
export function evalSkirtClothDeltaInto(
  su: number,
  sv: number,
  frame: SkirtClothFrame,
  opts: SkirtLayerClothOpts,
  out: Float32Array
): void {
  evalCubicWarpDeltaInto(su, sv, frame.warpDx, frame.warpDy, out);
  const pScale = opts.physicsScale;
  const panelMult = opts.isSkirtPanel ? 1 + opts.strandLag * 0.35 : 1.0;

  let dx = out[0] * panelMult * pScale;
  let dy = out[1] * pScale;

  if (sv > 0.0001 && pScale > 0) {
    const hemW = Math.pow(sv, 1.45);
    const archU = Math.sin(su * Math.PI);
    const lagDiff = frame.sway2 - frame.sway1;
    const motion = Math.min(1.5, Math.abs(frame.sway1) * 0.75 + Math.abs(frame.sway2) * 0.75 + 0.16);

    const phaseOffset = opts.isBackLayer
      ? -0.85
      : opts.isSkirtPanel
        ? 0.45 + opts.strandLag * 1.4
        : 0;
    const wavePhase = frame.timeSec * 2.1 + phaseOffset;

    // 1. Travelling vertical S-wave bulge during direction reversal (mid leads with sway1 while hem trails with sway2)
    const sWaveDx = -lagDiff * Math.sin(sv * Math.PI) * (opts.isBackLayer ? 14 : 9.5) * hemW * pScale;

    // 2. Multi-pleat horizontal gathering / fanning + vertical hem scallop ripple across `su`
    const pleatWave = Math.sin(su * Math.PI * 3.0 - wavePhase * 0.75 + frame.sway1 * 1.6);
    const scallopWave = Math.cos(su * Math.PI * 4.0 - wavePhase + frame.sway2 * 2.1);
    const pleatAmp = (2.8 * motion + 1.0 * frame.breath) * (opts.isBackLayer ? 1.15 : 1.0);
    const scallopAmp = (2.4 * motion + 0.85 * frame.breath) * (opts.isBackLayer ? 1.2 : 1.0);

    const pleatDx = pleatWave * archU * pleatAmp * hemW * pScale;
    const pleatDy = scallopWave * (0.35 + 0.65 * archU) * scallopAmp * hemW * pScale;

    dx += sWaveDx + pleatDx;
    dy += pleatDy;

    // 3. Rear train extra lower-half inertia flow & floor-hem lift
    if (opts.isBackLayer) {
      const lowerFlow = Math.pow(Math.max(0, (sv - 0.38) / 0.62), 1.35);
      dx += frame.sway2 * 14 * lowerFlow * pScale;
      dy -= Math.abs(frame.sway2) * 3.2 * lowerFlow * pScale;
    }

    // 4. Optional skirt-attached ribbon whip
    if (opts.isSkirtRibbon) {
      const tipPow = opts.localV * Math.sqrt(opts.localV);
      dx += frame.sway2 * 10 * tipPow * pScale;
      dy -= Math.abs(frame.sway2) * 2.5 * tipPow * pScale;
    }

    // 5. Fine local inextensible arc-length correction on added horizontal displacement
    const effLen = Math.max(200, frame.skirtH * 0.9);
    const addedDx = sWaveDx + pleatDx;
    dy -= (addedDx * addedDx) / (2 * effLen) * 0.6;
  }

  out[0] = dx;
  out[1] = dy;
}

/**
 * Deforms a hanging sheer back-sleeve (`sleeve_*_back`) as gravity-draped fabric suspended from
 * the rotating arm cuff:
 * - Upper attachment band (`v <= 0.22`) stays rigidly locked to the arm bone (`0px` cuff gap)
 * - Hanging veil below (`v > 0.22`) unwinds the arm's rigid rotation back toward vertical gravity,
 *   trails softly behind arm swings via aerodynamic drag + 2-stage cloth pendulum inertia, and
 *   ripples smoothly along its lace hem while preserving rest-pose identity at zero motion.
 */
export function evalHangingSleeveInto(
  bx0: number,
  by0: number,
  bounds: ClothRect,
  armShX: number,
  armShY: number,
  armAngle: number,
  bodyRollAtSh: number,
  liveShX: number,
  liveShY: number,
  sway1: number,
  sway2: number,
  armParam: number,
  sideSign: number,
  breath: number,
  timeSec: number,
  pScale: number,
  out: Float32Array
): void {
  const u = Math.max(0, Math.min(1, (bx0 - bounds.x) / Math.max(1, bounds.w)));

  const cuffBandH = bounds.h * 0.22;
  const anchorY = bounds.y + Math.min(Math.max(0, by0 - bounds.y), cuffBandH);
  const hangDy = Math.max(0, by0 - anchorY);
  const hv = hangDy / Math.max(1, bounds.h - cuffBandH);

  // 1. Rotate the cuff/upper-arm attachment point rigidly with the arm + shoulder body roll
  const totalArmRot = armAngle + bodyRollAtSh;
  const cosA = Math.cos(totalArmRot);
  const sinA = Math.sin(totalArmRot);
  const ax = bx0 - armShX;
  const ay = anchorY - armShY;
  const liveAnchorX = liveShX + ax * cosA - ay * sinA;
  const liveAnchorY = liveShY + ax * sinA + ay * cosA;

  if (hangDy <= 0.0001) {
    out[0] = liveAnchorX;
    out[1] = liveAnchorY;
    return;
  }

  // 2. Gravity counter-rotation: upper sleeve retains slight shoulder angle; lower veil hangs vertical
  const carryFactor = 0.22 * (1 - 0.78 * hv) * pScale + (1 - pScale);
  const drapeAngle = totalArmRot * carryFactor;
  const cosD = Math.cos(drapeAngle);
  const sinD = Math.sin(drapeAngle);
  let dx = -hangDy * sinD;
  let dy = hangDy * cosD;

  // 3. Soft aerodynamic trail opposing outward arm lift + 2-stage cloth pendulum + hem chiffon ripple
  const midW = Math.sin(hv * Math.PI * 0.85);
  const tipW = Math.pow(hv, 1.5);
  const armTrailX = -armParam * sideSign * 14 * tipW * pScale;
  const clothSwayX = (sway1 * 13 * midW + sway2 * 26 * tipW) * pScale;
  const motion = Math.min(1.5, Math.abs(armParam) * 0.8 + Math.abs(sway2) + 0.14);
  const ripplePhase = timeSec * 2.35 + (sideSign > 0 ? 0.6 : -0.6);
  const hemRippleX = Math.sin(u * Math.PI * 2.5 - ripplePhase) * (2.6 * motion + 0.8 * breath) * tipW * pScale;
  const hemRippleY = Math.cos(u * Math.PI * 3.0 - ripplePhase) * (2.2 * motion + 0.7 * breath) * tipW * pScale;

  const extraX = armTrailX + clothSwayX + hemRippleX;
  const arcLiftY = -(extraX * extraX) / (2 * Math.max(120, hangDy + 80));

  dx += extraX;
  dy += arcLiftY + hemRippleY;

  out[0] = liveAnchorX + dx;
  out[1] = liveAnchorY + dy;
}
