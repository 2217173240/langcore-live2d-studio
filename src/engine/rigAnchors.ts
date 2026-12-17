import type { Live2DPartMeta, RigManifest } from '../types/live2d.ts';
import type { RigBustConfig } from '../characters/types.ts';
import { PartRole, resolvePartClassification } from './partRole.ts';
import { computeUnifiedSkirtBounds } from './clothPhysics.ts';
import { hairRootBand, type HairRootBand } from './hairRoots.ts';

export interface TailSpineMetrics {
  rootX: number;
  rootY: number;
  dirX: number;
  dirY: number;
  perpX: number;
  perpY: number;
  maxProj: number;
  bilateral: boolean;
  maxRadius: number;
}

export interface UnifiedRigAnchors {
  headBase0X: number;
  headBase0Y: number;
  neckBase0X: number;
  neckBase0Y: number;
  tailSpine: TailSpineMetrics;
  hasSkirtBounds: boolean;
  skirtX: number;
  skirtY: number;
  skirtW: number;
  skirtH: number;
  hairRoots: HairRootBand | null;
  hasBackHairBounds: boolean;
  backHairTopY: number;
  backHairH: number;
  hasBangsBounds: boolean;
  bangsTopY: number;
  bangsH: number;
  hasSideHairL: boolean;
  sideHairLRootX: number;
  sideHairLRootY: number;
  sideHairLTopY: number;
  sideHairLH: number;
  hasSideHairR: boolean;
  sideHairRRootX: number;
  sideHairRRootY: number;
  sideHairRTopY: number;
  sideHairRH: number;
  hasMultiTwintailL: boolean;
  twintailLRootX: number;
  twintailLRootY: number;
  twintailLBottomY: number;
  hasMultiTwintailR: boolean;
  twintailRRootX: number;
  twintailRRootY: number;
  twintailRBottomY: number;
  hasArmL: boolean;
  armLRootX: number;
  armLRootY: number;
  armLTopY: number;
  armLH: number;
  armLCenterX: number;
  armLPScale: number;
  hasArmR: boolean;
  armRRootX: number;
  armRRootY: number;
  armRTopY: number;
  armRH: number;
  armRCenterX: number;
  armRPScale: number;
  hasHeadFinL: boolean;
  headFinLRootX: number;
  headFinLRootY: number;
  headFinLSpan: number;
  headFinLPScale: number;
  hasHeadFinR: boolean;
  headFinRRootX: number;
  headFinRRootY: number;
  headFinRSpan: number;
  headFinRPScale: number;
  hasHeaddressBase: boolean;
  headdressRootX: number;
  headdressRootY: number;
  eyeGazeScaleX: number;
  eyeGazeScaleY: number;
  eyeBlinkScale: number;
}

export const BustMode = {
  NONE: 0,
  /** Soft cloth/skin: every vertex samples the shared bust field (zero-seam across layers). */
  SOFT: 1,
  /** Rigid trinket resting on the chest: translates as one piece by the field at its anchor. */
  RIGID: 2,
} as const;

export type BustMode = (typeof BustMode)[keyof typeof BustMode];

export interface AnchorInputPart {
  readonly role: PartRole;
  readonly sideSign: number;
  readonly isSkirtRibbon: boolean;
  readonly isPrimarySkirt?: boolean;
  readonly isHangingSleeve?: boolean;
  readonly isBowHead?: boolean;
  readonly rootX: number;
  readonly rootY: number;
  readonly meta: Pick<Live2DPartMeta, 'id' | 'visible' | 'bounds'> & {
    readonly role?: Live2DPartMeta['role'];
    readonly physicsScale?: number;
  };
}

export type AnchorManifest = Pick<
  RigManifest,
  'canvasWidth' | 'canvasHeight' | 'headPivot' | 'neckPivot' | 'eyeLCenter' | 'eyeRCenter'
>;

export function hashIdToPhase(id: string): number {
  // Strip _(tip_)?(upper|lower) suffix so paired hair strand segments share one seamless column phase
  const key = id.replace(/_(?:tip_)?(?:upper|lower)$/, '');
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 500 - 1; // [-1, 1)
}

/** Which torso layers ride the bust field, and how. Arms, skirts and legs never do. */
export function classifyBustMode(
  role: PartRole,
  meta: Pick<Live2DPartMeta, 'id' | 'group' | 'bounds' | 'role' | 'attach' | 'grip'>,
  bust: RigBustConfig | null,
  isSoftChestAccessory?: boolean,
): BustMode {
  if (!bust || bust.amount <= 0) return BustMode.NONE;
  const b = meta.bounds;
  const x0 = Math.min(bust.left[0], bust.right[0]) - bust.radius[0];
  const x1 = Math.max(bust.left[0], bust.right[0]) + bust.radius[0];
  const y0 = Math.min(bust.left[1], bust.right[1]) - bust.radius[1];
  const y1 = Math.max(bust.left[1], bust.right[1]) + bust.radius[1];
  if (b.x > x1 || b.x + b.w < x0 || b.y > y1 || b.y + b.h < y0) return BustMode.NONE;
  switch (role) {
    case PartRole.BODY_INNER:
    case PartRole.BODY_GENERIC:
    case PartRole.JACKET_TORSO:
    case PartRole.STRAP:
      return BustMode.SOFT;
    case PartRole.CHEST_ACCESSORY: {
      const isSoft = isSoftChestAccessory ?? resolvePartClassification(meta).isSoftChestAccessory;
      return isSoft ? BustMode.SOFT : BustMode.RIGID;
    }
    case PartRole.FALLBACK_BODY:
      return meta.group === 'body' ? BustMode.SOFT : BustMode.RIGID;
    default:
      return BustMode.NONE;
  }
}

/**
 * Normalized mesh breakpoints along one axis: the authored uniform grid, with every coarse cell
 * that overlaps [bandLo, bandHi] split down to ~fineStep. Keeps the original breakpoints, so
 * vertices outside the chest band are exactly where they were.
 */
export function buildAxisBreaks(
  start: number,
  len: number,
  baseCount: number,
  bandLo: number,
  bandHi: number,
  fineStep: number
): number[] {
  const out: number[] = [0];
  const coarse = len / baseCount;
  for (let i = 0; i < baseCount; i++) {
    const a = start + i * coarse;
    const bEnd = a + coarse;
    const overlaps = fineStep > 0 && bEnd > bandLo && a < bandHi;
    const subdiv = overlaps ? Math.max(1, Math.ceil(coarse / fineStep)) : 1;
    for (let k = 1; k <= subdiv; k++) {
      out.push((i + k / subdiv) / baseCount);
    }
  }
  out[out.length - 1] = 1;
  return out;
}

/** Splits the cells of `breaks` (0-1 along an axis) that overlap [bandLo, bandHi] to `fineStep`. */
export function refineAxisBreaks(
  breaks: number[],
  start: number,
  len: number,
  bandLo: number,
  bandHi: number,
  fineStep: number
): number[] {
  const out: number[] = [breaks[0]];
  for (let i = 1; i < breaks.length; i++) {
    const a = breaks[i - 1], b = breaks[i];
    const pa = start + a * len, pb = start + b * len;
    const subdiv = pb > bandLo && pa < bandHi ? Math.max(1, Math.ceil((pb - pa) / fineStep)) : 1;
    for (let k = 1; k <= subdiv; k++) out.push(a + ((b - a) * k) / subdiv);
  }
  return out;
}

export function computeUnifiedAnchors(
  manifest: AnchorManifest,
  parts: readonly AnchorInputPart[],
  partMap: ReadonlyMap<string, AnchorInputPart>
): UnifiedRigAnchors {
  const W = manifest.canvasWidth;
  const H = manifest.canvasHeight;

  const headBase0X = manifest.headPivot[0];
  const headBase0Y = manifest.headPivot[1];
  const neckBase0X = manifest.neckPivot[0];
  const neckBase0Y = manifest.neckPivot[1];

  // Unified articulated tail spine across all tail* / legacy whale_tail* segments
  const tailParts = parts.filter((p) => p.role === PartRole.TAIL);
  let tailSpine: TailSpineMetrics = {
    rootX: W * 0.5,
    rootY: H * 0.7,
    dirX: 0,
    dirY: 1,
    perpX: 1,
    perpY: 0,
    maxProj: 1,
    bilateral: false,
    maxRadius: 1,
  };
  if (tailParts.length > 0) {
    const visibleTailParts = tailParts.filter((p) => p.meta.visible);
    const spineParts = visibleTailParts.length > 0 ? visibleTailParts : tailParts;
    const rootPart =
      partMap.get('tail') ??
      partMap.get('tail_base') ??
      partMap.get('whale_tail') ??
      partMap.get('whale_tail_base') ??
      spineParts[0];
    const rX = rootPart.rootX;
    const rY = rootPart.rootY;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const tp of spineParts) {
      const b = tp.meta.bounds;
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.x + b.w > maxX) maxX = b.x + b.w;
      if (b.y + b.h > maxY) maxY = b.y + b.h;
    }
    const spanW = Math.max(1, maxX - minX);
    const bilateral = rX - minX > 0.25 * spanW && maxX - rX > 0.25 * spanW;
    const maxRadius = Math.max(
      24,
      Math.hypot(minX - rX, minY - rY),
      Math.hypot(maxX - rX, minY - rY),
      Math.hypot(minX - rX, maxY - rY),
      Math.hypot(maxX - rX, maxY - rY)
    );
    const spX = (minX + maxX) * 0.5 - rX;
    const spY = (minY + maxY) * 0.5 - rY;
    const spLen = Math.hypot(spX, spY);
    const dirX = spLen >= 4 ? spX / spLen : 0;
    const dirY = spLen >= 4 ? spY / spLen : 1;
    // Choose the perpendicular with +X screen-right polarity when the tail hangs downward (dirY > 0)
    // so positive ParamTailSway moves toward +X consistently with hair, skirt, ribbons, and bust.
    const perpX = dirY;
    const perpY = -dirX;
    let maxProj = 24;
    const cX0 = (minX - rX) * dirX + (minY - rY) * dirY;
    const cX1 = (maxX - rX) * dirX + (minY - rY) * dirY;
    const cX2 = (minX - rX) * dirX + (maxY - rY) * dirY;
    const cX3 = (maxX - rX) * dirX + (maxY - rY) * dirY;
    if (cX0 > maxProj) maxProj = cX0;
    if (cX1 > maxProj) maxProj = cX1;
    if (cX2 > maxProj) maxProj = cX2;
    if (cX3 > maxProj) maxProj = cX3;
    tailSpine = { rootX: rX, rootY: rY, dirX, dirY, perpX, perpY, maxProj, bilateral, maxRadius };
  }

  const findDeclared = (predicate: (p: AnchorInputPart) => boolean): AnchorInputPart | undefined =>
    parts.find((p) => p.meta.role !== undefined && predicate(p));

  const skirtBounds = computeUnifiedSkirtBounds(
    parts.map((p) => ({
      id: p.meta.id,
      role: p.role,
      isSkirtRibbon: p.isSkirtRibbon,
      isPrimarySkirt: p.isPrimarySkirt,
      bounds: p.meta.bounds,
    }))
  );
  const backHairCore =
    partMap.get('hair_back_core') ??
    partMap.get('back_hair') ??
    findDeclared((p) => p.role === PartRole.BACK_HAIR_WARP || p.role === PartRole.HAIR_BACK_STRAND);
  const bangsMain =
    partMap.get('hair_bangs') ?? findDeclared((p) => p.role === PartRole.HAIR_BANGS);
  const sideHairL =
    partMap.get('hair_side_L') ??
    findDeclared((p) => p.role === PartRole.HAIR_SIDE && p.sideSign > 0);
  const sideHairR =
    partMap.get('hair_side_R') ??
    findDeclared((p) => p.role === PartRole.HAIR_SIDE && p.sideSign < 0);
  const twinPartsL = parts.filter((p) => p.role === PartRole.TWINTAIL && p.sideSign > 0);
  const twinPartsR = parts.filter((p) => p.role === PartRole.TWINTAIL && p.sideSign < 0);
  const hasMultiTwintailL = twinPartsL.length > 1;
  const hasMultiTwintailR = twinPartsR.length > 1;
  const twinAnchorL = hasMultiTwintailL
    ? (partMap.get('twintail_L') ?? twinPartsL.reduce((a, b) => (b.rootY < a.rootY ? b : a)))
    : undefined;
  const twinAnchorR = hasMultiTwintailR
    ? (partMap.get('twintail_R') ?? twinPartsR.reduce((a, b) => (b.rootY < a.rootY ? b : a)))
    : undefined;
  let twinLBottomY = 0;
  if (hasMultiTwintailL) {
    for (const tp of twinPartsL) {
      const bot = tp.meta.bounds.y + tp.meta.bounds.h;
      if (bot > twinLBottomY) twinLBottomY = bot;
    }
  }
  let twinRBottomY = 0;
  if (hasMultiTwintailR) {
    for (const tp of twinPartsR) {
      const bot = tp.meta.bounds.y + tp.meta.bounds.h;
      if (bot > twinRBottomY) twinRBottomY = bot;
    }
  }
  const armL =
    partMap.get('arm_L') ??
    findDeclared((p) => p.role === PartRole.ARM_LIMB && !p.isHangingSleeve && p.sideSign > 0);
  const armR =
    partMap.get('arm_R') ??
    findDeclared((p) => p.role === PartRole.ARM_LIMB && !p.isHangingSleeve && p.sideSign < 0);
  const finL =
    partMap.get('head_fin_L') ??
    findDeclared((p) => p.role === PartRole.HEAD_FIN && p.sideSign > 0);
  const finR =
    partMap.get('head_fin_R') ??
    findDeclared((p) => p.role === PartRole.HEAD_FIN && p.sideSign < 0);
  const headdressBase =
    partMap.get('maid_headdress_base') ??
    partMap.get('maid_headdress') ??
    findDeclared((p) => p.role === PartRole.MAID_HEADDRESS && !p.isBowHead);
  const scleraL =
    partMap.get('eye_L_sclera') ??
    findDeclared((p) => p.role === PartRole.EYE_SCLERA && p.sideSign > 0);
  const scleraR =
    partMap.get('eye_R_sclera') ??
    findDeclared((p) => p.role === PartRole.EYE_SCLERA && p.sideSign < 0);
  let eyeGazeScaleX = 1.0;
  let eyeGazeScaleY = 1.0;
  let eyeBlinkScale = 1.0;
  if (scleraL || scleraR) {
    const avgW =
      scleraL && scleraR
        ? (scleraL.meta.bounds.w + scleraR.meta.bounds.w) * 0.5
        : (scleraL ?? scleraR)!.meta.bounds.w;
    const avgH =
      scleraL && scleraR
        ? (scleraL.meta.bounds.h + scleraR.meta.bounds.h) * 0.5
        : (scleraL ?? scleraR)!.meta.bounds.h;
    eyeGazeScaleX = Math.max(0.48, Math.min(1.0, avgW / 64));
    eyeGazeScaleY = Math.max(0.45, Math.min(1.0, avgH / 48));
    eyeBlinkScale = Math.max(0.55, Math.min(1.0, avgH / 48));
  }

  let headFinLSpan = 120;
  let headFinRSpan = 120;
  if (finL || finR) {
    if (finL) headFinLSpan = 40;
    if (finR) headFinRSpan = 40;
    for (const p of parts) {
      if (p.role !== PartRole.HEAD_FIN) continue;
      const b = p.meta.bounds;
      if (finL && p.sideSign >= 0) {
        const dy = Math.max(0, finL.rootY - b.y);
        const span = Math.max(Math.hypot(b.x - finL.rootX, dy), Math.hypot(b.x + b.w - finL.rootX, dy));
        if (span > headFinLSpan) headFinLSpan = span;
      } else if (finR && p.sideSign < 0) {
        const dy = Math.max(0, finR.rootY - b.y);
        const span = Math.max(Math.hypot(b.x - finR.rootX, dy), Math.hypot(b.x + b.w - finR.rootX, dy));
        if (span > headFinRSpan) headFinRSpan = span;
      }
    }
  }

  return {
    headBase0X,
    headBase0Y,
    neckBase0X,
    neckBase0Y,
    tailSpine,
    hasSkirtBounds: skirtBounds.hasSkirtBounds,
    skirtX: skirtBounds.x,
    skirtY: skirtBounds.y,
    skirtW: skirtBounds.w,
    skirtH: skirtBounds.h,
    hairRoots: hairRootBand(
      bangsMain?.meta.bounds,
      backHairCore?.meta.bounds,
      (manifest.eyeLCenter[1] + manifest.eyeRCenter[1]) * 0.5,
    ),
    hasBackHairBounds: Boolean(backHairCore),
    backHairTopY: backHairCore ? backHairCore.meta.bounds.y : 0,
    backHairH: backHairCore ? Math.max(1, backHairCore.meta.bounds.h) : 1,
    hasBangsBounds: Boolean(bangsMain),
    bangsTopY: bangsMain ? bangsMain.meta.bounds.y : 0,
    bangsH: bangsMain ? Math.max(1, bangsMain.meta.bounds.h) : 1,
    hasSideHairL: Boolean(sideHairL),
    sideHairLRootX: sideHairL ? sideHairL.rootX : 0,
    sideHairLRootY: sideHairL ? sideHairL.rootY : 0,
    sideHairLTopY: sideHairL ? sideHairL.meta.bounds.y : 0,
    sideHairLH: sideHairL ? Math.max(1, sideHairL.meta.bounds.h) : 1,
    hasSideHairR: Boolean(sideHairR),
    sideHairRRootX: sideHairR ? sideHairR.rootX : 0,
    sideHairRRootY: sideHairR ? sideHairR.rootY : 0,
    sideHairRTopY: sideHairR ? sideHairR.meta.bounds.y : 0,
    sideHairRH: sideHairR ? Math.max(1, sideHairR.meta.bounds.h) : 1,
    hasMultiTwintailL,
    twintailLRootX: twinAnchorL ? twinAnchorL.rootX : 0,
    twintailLRootY: twinAnchorL ? twinAnchorL.rootY : 0,
    twintailLBottomY: twinLBottomY,
    hasMultiTwintailR,
    twintailRRootX: twinAnchorR ? twinAnchorR.rootX : 0,
    twintailRRootY: twinAnchorR ? twinAnchorR.rootY : 0,
    twintailRBottomY: twinRBottomY,
    hasArmL: Boolean(armL),
    armLRootX: armL ? armL.rootX : 0,
    armLRootY: armL ? armL.rootY : 0,
    armLTopY: armL ? armL.meta.bounds.y : 0,
    armLH: armL ? Math.max(1, armL.meta.bounds.h) : 1,
    armLCenterX: armL ? armL.meta.bounds.x + armL.meta.bounds.w * 0.5 : 0,
    armLPScale: armL?.meta.physicsScale ?? 1,
    hasArmR: Boolean(armR),
    armRRootX: armR ? armR.rootX : 0,
    armRRootY: armR ? armR.rootY : 0,
    armRTopY: armR ? armR.meta.bounds.y : 0,
    armRH: armR ? Math.max(1, armR.meta.bounds.h) : 1,
    armRCenterX: armR ? armR.meta.bounds.x + armR.meta.bounds.w * 0.5 : 0,
    armRPScale: armR?.meta.physicsScale ?? 1,
    hasHeadFinL: Boolean(finL),
    headFinLRootX: finL ? finL.rootX : 0,
    headFinLRootY: finL ? finL.rootY : 0,
    headFinLSpan,
    headFinLPScale: finL?.meta.physicsScale ?? 1,
    hasHeadFinR: Boolean(finR),
    headFinRRootX: finR ? finR.rootX : 0,
    headFinRRootY: finR ? finR.rootY : 0,
    headFinRSpan,
    headFinRPScale: finR?.meta.physicsScale ?? 1,
    hasHeaddressBase: Boolean(headdressBase),
    headdressRootX: headdressBase ? headdressBase.rootX : 0,
    headdressRootY: headdressBase ? headdressBase.rootY : 0,
    eyeGazeScaleX,
    eyeGazeScaleY,
    eyeBlinkScale,
  };
}
