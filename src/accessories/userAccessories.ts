/**
 * User-attached accessories: turns single-PNG or multi-layer calibrated accessories (from a
 * community repository, library, or local draft) into declarative rig parts with explicit roles,
 * optional depth, relative zAnchor ordering, and landmark-calibrated geometry / grip binding.
 */
import type { ParsedRigManifest } from '../characters/types.ts';
import { PartRole, resolvePartClassification } from '../engine/partRole.ts';
import { resolvePartZAnchors } from '../engine/zAnchor.ts';
import type {
  DeclaredPartRole,
  Live2DPartMeta,
  PartGrip,
  PartRect,
  PartZAnchor,
  PartZShiftByAngleX,
} from '../types/live2d.ts';
import {
  ACCESSORY_LAYER_ID_PATTERN,
  ACCESSORY_LIMITS,
  MAX_LAYERS_PER_ACCESSORY,
  normalizePlacement,
  parseAccessoryAnchor,
  parseAccessoryCalibration,
  parseAccessoryDepth,
  parseAccessoryGripMode,
  parseAccessoryPhysicsScale,
  parseAccessoryRole,
  parseAccessoryZAnchor,
  parseAccessoryZShiftByAngleX,
  sanitizeAccessoryName,
  type AccessoryAnchor,
  type AccessoryGripMode,
  type AccessoryItem,
  type AccessoryLandmarkId,
  type AccessoryLayerSpec,
  type AccessoryPlacement,
} from './accessoryProtocol.ts';
import { isAllowedRemoteAccessoryUrl } from './githubAccessoryRepo.ts';

export const MAX_WORN_ACCESSORIES = 6;
export const WORN_STORAGE_KEY = 'live2d-studio-worn-accessories';

export interface WornAccessory {
  /** Unique per worn accessory: the library id, or a short local key for an unpublished draft. */
  key: string;
  libraryId: string | null;
  name: string;
  anchor: AccessoryAnchor;
  placement: AccessoryPlacement;
  src: string;
  width: number;
  height: number;
  role?: DeclaredPartRole;
  depth?: number;
  zAnchor?: PartZAnchor;
  zShiftByAngleX?: PartZShiftByAngleX;
  physicsScale?: number;
  calibrate?: AccessoryLayerSpec['calibrate'];
  gripMode?: AccessoryGripMode;
  layers?: readonly AccessoryLayerSpec[];
}

export type RigLandmarkPartLike = Pick<Live2DPartMeta, 'id'> & {
  readonly group?: Live2DPartMeta['group'];
  readonly role?: Live2DPartMeta['role'];
  readonly attach?: Live2DPartMeta['attach'];
  readonly grip?: Live2DPartMeta['grip'];
  readonly bounds?: PartRect;
};

type RigFrame = Pick<
  ParsedRigManifest,
  'canvasWidth' | 'canvasHeight' | 'neckPivot' | 'eyeLCenter' | 'eyeRCenter'
> & {
  readonly parts?: readonly RigLandmarkPartLike[];
};

export interface ResolvedRigLandmark {
  pt: [number, number];
  partId: string | null;
}

export type ResolvedRigLandmarks = Record<AccessoryLandmarkId, ResolvedRigLandmark>;

export interface CalibratedLayerGeometry {
  bounds: PartRect;
  pivot: [number, number];
  grip?: PartGrip;
}

export interface AccessoryLayerGeometryEntry extends CalibratedLayerGeometry {
  partId: string;
  anchor: AccessoryAnchor;
  layer: AccessoryLayerSpec | null;
}

const KEY_PATTERN = /^[0-9a-f]{1,16}$/;
const LIBRARY_ID_PATTERN = /^[0-9a-f]{16}$/;

/** Suggested starting placement per anchor (a hat is wider than a badge). */
export const DEFAULT_PLACEMENT: Record<AccessoryAnchor, AccessoryPlacement> = {
  head: { x: 0, y: 0, size: 2.2 },
  body: { x: 0, y: 0, size: 0.9 },
  float: { x: 0, y: 0, size: 1.5 },
};

export function accessoryImageUrl(libraryId: string): string {
  return `/api/accessories/${libraryId}/image`;
}

/** Distance between the eye centres in canvas pixels — the rig-independent unit for placement. */
export function rigEyeUnit(rig: RigFrame): number {
  const d = Math.hypot(rig.eyeLCenter[0] - rig.eyeRCenter[0], rig.eyeLCenter[1] - rig.eyeRCenter[1]);
  return d >= 8 ? d : rig.canvasWidth * 0.12;
}

/** Canvas point each anchor measures from: crown of the head, upper chest, or beside the head. */
export function accessoryAnchorOrigin(rig: RigFrame, anchor: AccessoryAnchor): [number, number] {
  const u = rigEyeUnit(rig);
  const eyeX = (rig.eyeLCenter[0] + rig.eyeRCenter[0]) * 0.5;
  const eyeY = (rig.eyeLCenter[1] + rig.eyeRCenter[1]) * 0.5;
  if (anchor === 'head') return [eyeX, eyeY - u * 1.15];
  if (anchor === 'body') return [rig.neckPivot[0], rig.neckPivot[1] + u * 0.9];
  return [eyeX + u * 2.3, eyeY - u * 0.5];
}

/**
 * Canonical neutral part ID for a worn accessory (or one of its layers). Motion routing uses
 * explicit `Live2DPartMeta.role` instead of ID-spelling heuristics.
 */
export function accessoryPartId(_anchor: AccessoryAnchor, key: string, layerId?: string): string {
  const safeKey = KEY_PATTERN.test(key) ? key : '0';
  if (layerId !== undefined) {
    const safeLayer = ACCESSORY_LAYER_ID_PATTERN.test(layerId) ? layerId : '0';
    return `user_acc_${safeKey}_${safeLayer}`;
  }
  return `user_acc_${safeKey}`;
}

export function isUserAccessoryPartId(partId: string): boolean {
  return (
    partId.startsWith('user_acc_') ||
    partId.startsWith('prop_user_') ||
    partId.startsWith('badge_user_')
  );
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function pointInsideBounds(pt: readonly [number, number], b: PartRect): boolean {
  return pt[0] >= b.x && pt[1] >= b.y && pt[0] <= b.x + b.w && pt[1] <= b.y + b.h;
}

function pointInsideCanvas(pt: readonly [number, number], rig: RigFrame): boolean {
  return pt[0] >= 0 && pt[1] >= 0 && pt[0] <= rig.canvasWidth && pt[1] <= rig.canvasHeight;
}

/**
 * Deterministically derives semantic rig landmarks (in canvas pixels + host part ID) from a
 * parsed rig manifest without extra asset fetches.
 */
export function resolveRigLandmarks(rig: RigFrame): ResolvedRigLandmarks {
  const u = rigEyeUnit(rig);
  const eyeMidX = (rig.eyeLCenter[0] + rig.eyeRCenter[0]) * 0.5;
  const eyeMidY = (rig.eyeLCenter[1] + rig.eyeRCenter[1]) * 0.5;

  let faceBase: RigLandmarkPartLike | null = null;
  let bodyInner: RigLandmarkPartLike | null = null;
  let earL: RigLandmarkPartLike | null = null;
  let earR: RigLandmarkPartLike | null = null;

  for (const part of rig.parts ?? []) {
    const classified = resolvePartClassification({
      id: part.id,
      group: part.group ?? 'body',
      role: part.role,
      attach: part.attach,
      grip: part.grip,
    });
    if (classified.role === PartRole.FACE_BASE && !faceBase) {
      faceBase = part;
    } else if (classified.role === PartRole.BODY_INNER && !bodyInner) {
      bodyInner = part;
    } else if (classified.role === PartRole.EAR) {
      if (classified.sideSign > 0 && !earL) {
        earL = part;
      } else if (classified.sideSign < 0 && !earR) {
        earR = part;
      } else if (part.bounds) {
        const cx = part.bounds.x + part.bounds.w * 0.5;
        if (cx >= eyeMidX && !earL) earL = part;
        else if (cx < eyeMidX && !earR) earR = part;
      }
    }
  }

  const faceBounds = faceBase?.bounds;
  const earLLandmark: ResolvedRigLandmark = earL?.bounds
    ? {
        pt: [earL.bounds.x + earL.bounds.w * 0.5, earL.bounds.y + earL.bounds.h * 0.5],
        partId: earL.id,
      }
    : faceBounds
      ? {
          pt: [
            faceBounds.x + faceBounds.w,
            clamp(eyeMidY + 0.1 * u, faceBounds.y, faceBounds.y + faceBounds.h),
          ],
          partId: faceBase!.id,
        }
      : {
          pt: [eyeMidX + 1.1 * u, eyeMidY],
          partId: null,
        };

  const earRLandmark: ResolvedRigLandmark = earR?.bounds
    ? {
        pt: [earR.bounds.x + earR.bounds.w * 0.5, earR.bounds.y + earR.bounds.h * 0.5],
        partId: earR.id,
      }
    : faceBounds
      ? {
          pt: [
            faceBounds.x,
            clamp(eyeMidY + 0.1 * u, faceBounds.y, faceBounds.y + faceBounds.h),
          ],
          partId: faceBase!.id,
        }
      : {
          pt: [eyeMidX - 1.1 * u, eyeMidY],
          partId: null,
        };

  const crownY = Math.min(eyeMidY - 1.15 * u, faceBounds ? faceBounds.y : Infinity);

  return {
    eye_L: { pt: [rig.eyeLCenter[0], rig.eyeLCenter[1]], partId: faceBase?.id ?? null },
    eye_R: { pt: [rig.eyeRCenter[0], rig.eyeRCenter[1]], partId: faceBase?.id ?? null },
    ear_L: earLLandmark,
    ear_R: earRLandmark,
    crown: { pt: [eyeMidX, crownY], partId: faceBase?.id ?? null },
    temple_L: { pt: [earLLandmark.pt[0], eyeMidY - 0.55 * u], partId: faceBase?.id ?? null },
    temple_R: { pt: [earRLandmark.pt[0], eyeMidY - 0.55 * u], partId: faceBase?.id ?? null },
    neck: { pt: [rig.neckPivot[0], rig.neckPivot[1]], partId: bodyInner?.id ?? null },
    chest: { pt: [rig.neckPivot[0], rig.neckPivot[1] + 0.9 * u], partId: bodyInner?.id ?? null },
  };
}

export function accessoryPartGeometry(
  rig: RigFrame,
  worn: Pick<WornAccessory, 'anchor' | 'placement' | 'width' | 'height'>
): { bounds: PartRect; pivot: [number, number] } {
  const u = rigEyeUnit(rig);
  const placement = normalizePlacement(worn.placement);
  const [ox, oy] = accessoryAnchorOrigin(rig, worn.anchor);
  const w = placement.size * u;
  const h = w * (worn.height > 0 && worn.width > 0 ? worn.height / worn.width : 1);
  const cx = ox + placement.x * u;
  const cy = oy + placement.y * u;
  // Head accessories sit on their bottom edge (a hat rests on the crown); others are centred.
  const top = worn.anchor === 'head' ? cy - h : cy - h * 0.5;
  return { bounds: { x: cx - w * 0.5, y: top, w, h }, pivot: [cx, cy] };
}

/**
 * Solves canvas-space bounds, pivot, and optional declarative `grip` for a single accessory layer
 * using 2-point or 1-point semantic rig landmark calibration (falling back to anchor placement).
 */
export function calibrateLayerGeometry(
  rig: RigFrame,
  landmarks: ResolvedRigLandmarks,
  spec: {
    anchor: AccessoryAnchor;
    width: number;
    height: number;
    calibrate?: AccessoryLayerSpec['calibrate'];
    gripMode?: AccessoryGripMode;
  },
  placementInput: AccessoryPlacement,
  partBoundsById?: ReadonlyMap<string, PartRect>
): CalibratedLayerGeometry {
  const u = rigEyeUnit(rig);
  const placement = normalizePlacement(placementInput);
  const aspect = spec.height > 0 && spec.width > 0 ? spec.height / spec.width : 1;

  let boundsMap = partBoundsById;
  if (!boundsMap && rig.parts && spec.gripMode !== undefined) {
    const map = new Map<string, PartRect>();
    for (const part of rig.parts) {
      if (part.bounds && !map.has(part.id)) map.set(part.id, part.bounds);
    }
    boundsMap = map;
  }

  const cal = spec.calibrate;
  if (cal && cal.length === 2) {
    const [c1, c2] = cal;
    const L1 = landmarks[c1.landmark];
    const L2 = landmarks[c2.landmark];
    const [u1, v1] = c1.uv;
    const [u2, v2] = c2.uv;
    const imgSpan = Math.hypot(u2 - u1, (v2 - v1) * aspect);
    const rigSpan = Math.hypot(L2.pt[0] - L1.pt[0], L2.pt[1] - L1.pt[1]);
    if (imgSpan >= 0.05 && rigSpan >= 1) {
      const baseW = rigSpan / imgSpan;
      const w = baseW * placement.size;
      const h = w * aspect;
      const midX = (L1.pt[0] + L2.pt[0]) * 0.5 + placement.x * u;
      const midY = (L1.pt[1] + L2.pt[1]) * 0.5 + placement.y * u;
      const bounds: PartRect = {
        x: midX - ((u1 + u2) * 0.5) * w,
        y: midY - ((v1 + v2) * 0.5) * h,
        w,
        h,
      };
      const pivot: [number, number] = [midX, midY];
      let grip: PartGrip | undefined;
      if (spec.gripMode === 'rigid' && L1.partId && L2.partId && boundsMap) {
        const b1 = boundsMap.get(L1.partId);
        const b2 = boundsMap.get(L2.partId);
        if (
          b1 &&
          b2 &&
          pointInsideCanvas(L1.pt, rig) &&
          pointInsideCanvas(L2.pt, rig) &&
          pointInsideBounds(L1.pt, b1) &&
          pointInsideBounds(L2.pt, b2)
        ) {
          grip = {
            part: L1.partId,
            at: [L1.pt[0], L1.pt[1]],
            ...(L2.partId !== L1.partId ? { part2: L2.partId } : {}),
            at2: [L2.pt[0], L2.pt[1]],
            mode: 'rigid',
          };
        }
      }
      return grip ? { bounds, pivot, grip } : { bounds, pivot };
    }
  } else if (cal && cal.length === 1) {
    const [c1] = cal;
    const L1 = landmarks[c1.landmark];
    const [u1, v1] = c1.uv;
    const w = placement.size * u;
    const h = w * aspect;
    const px = L1.pt[0] + placement.x * u;
    const py = L1.pt[1] + placement.y * u;
    const bounds: PartRect = {
      x: px - u1 * w,
      y: py - v1 * h,
      w,
      h,
    };
    const pivot: [number, number] = [px, py];
    let grip: PartGrip | undefined;
    if ((spec.gripMode === 'rigid' || spec.gripMode === 'pendulum') && L1.partId && boundsMap) {
      const b1 = boundsMap.get(L1.partId);
      if (
        b1 &&
        pointInsideCanvas(L1.pt, rig) &&
        pointInsideBounds(L1.pt, b1) &&
        pointInsideBounds(L1.pt, bounds)
      ) {
        grip = {
          part: L1.partId,
          at: [L1.pt[0], L1.pt[1]],
          mode: spec.gripMode,
        };
      }
    }
    return grip ? { bounds, pivot, grip } : { bounds, pivot };
  }

  return accessoryPartGeometry(rig, {
    anchor: spec.anchor,
    placement,
    width: spec.width,
    height: spec.height,
  });
}

function resolveAccessoryPartRole(
  anchor: AccessoryAnchor,
  declaredRole: DeclaredPartRole | undefined,
  depth: number | undefined,
  grip: PartGrip | undefined
): DeclaredPartRole {
  if (declaredRole !== undefined) return declaredRole;
  if (anchor === 'head') {
    return depth !== undefined || grip !== undefined ? 'fallback_head' : 'prop_head';
  }
  if (anchor === 'body') return 'chest_accessory';
  return 'prop_float';
}

/**
 * Computes per-layer part IDs, bounds, pivots, and optional grip bindings for a worn accessory.
 * Used both when augmenting a rig manifest and during live placement drag/scale updates.
 */
export function buildAccessoryLayerGeometries(
  rig: RigFrame,
  worn: WornAccessory
): AccessoryLayerGeometryEntry[] {
  const landmarks = resolveRigLandmarks(rig);
  const partBoundsById = new Map<string, PartRect>();
  for (const part of rig.parts ?? []) {
    if (part.bounds && !partBoundsById.has(part.id)) {
      partBoundsById.set(part.id, part.bounds);
    }
  }

  if (worn.layers && worn.layers.length > 0) {
    return worn.layers.slice(0, MAX_LAYERS_PER_ACCESSORY).map((layer) => {
      const anchor = layer.anchor ?? worn.anchor;
      const geom = calibrateLayerGeometry(
        rig,
        landmarks,
        {
          anchor,
          width: layer.width,
          height: layer.height,
          calibrate: layer.calibrate,
          gripMode: layer.gripMode,
        },
        worn.placement,
        partBoundsById
      );
      return {
        partId: accessoryPartId(anchor, worn.key, layer.id),
        anchor,
        layer,
        ...geom,
      };
    });
  }

  const geom = calibrateLayerGeometry(
    rig,
    landmarks,
    {
      anchor: worn.anchor,
      width: worn.width,
      height: worn.height,
      calibrate: worn.calibrate,
      gripMode: worn.gripMode,
    },
    worn.placement,
    partBoundsById
  );
  return [
    {
      partId: accessoryPartId(worn.anchor, worn.key),
      anchor: worn.anchor,
      layer: null,
      ...geom,
    },
  ];
}

export function buildAccessoryParts(
  rig: RigFrame,
  worn: WornAccessory,
  startZIndex: number
): Live2DPartMeta[] {
  const entries = buildAccessoryLayerGeometries(rig, worn);
  return entries.map((entry, idx) => {
    const layer = entry.layer;
    const depth = layer ? layer.depth : worn.depth;
    const zAnchor = layer ? layer.zAnchor : worn.zAnchor;
    const zShiftByAngleX = layer ? layer.zShiftByAngleX : worn.zShiftByAngleX;
    const physicsScale = layer ? layer.physicsScale : worn.physicsScale;
    const declaredRole = layer ? layer.role : worn.role;
    const role = resolveAccessoryPartRole(entry.anchor, declaredRole, depth, entry.grip);
    const label = layer ? `${worn.name} (${layer.id})` : worn.name;
    return {
      id: entry.partId,
      name: label,
      nameZh: label,
      group: 'accessory',
      role,
      src: layer ? layer.src : worn.src,
      zIndex: startZIndex + idx,
      pivot: entry.pivot,
      bounds: entry.bounds,
      meshCols: 4,
      meshRows: 4,
      visible: true,
      opacity: 1,
      ...(depth !== undefined ? { depth } : {}),
      ...(zAnchor !== undefined ? { zAnchor } : {}),
      ...(zShiftByAngleX !== undefined ? { zShiftByAngleX } : {}),
      ...(physicsScale !== undefined ? { physicsScale } : {}),
      ...(entry.grip !== undefined ? { grip: entry.grip } : {}),
    };
  });
}

export function buildAccessoryPart(rig: RigFrame, worn: WornAccessory, zIndex: number): Live2DPartMeta {
  return buildAccessoryParts(rig, worn, zIndex)[0];
}

function fingerprintLayerStructure(
  partId: string,
  src: string,
  meta: {
    anchor?: AccessoryAnchor;
    role?: DeclaredPartRole;
    depth?: number;
    zAnchor?: PartZAnchor;
    zShiftByAngleX?: PartZShiftByAngleX;
    physicsScale?: number;
    gripMode?: AccessoryGripMode;
    calibrate?: AccessoryLayerSpec['calibrate'];
  }
): string {
  const parts = [`${partId}@${src}`];
  if (meta.anchor !== undefined) parts.push(`a(${meta.anchor})`);
  if (meta.role !== undefined) parts.push(`r(${meta.role})`);
  if (meta.depth !== undefined) parts.push(`d(${meta.depth})`);
  if (meta.zAnchor !== undefined) parts.push(`z(${meta.zAnchor.above ?? ''},${meta.zAnchor.below ?? ''})`);
  if (meta.zShiftByAngleX !== undefined) {
    parts.push(`zs(${meta.zShiftByAngleX.neg},${meta.zShiftByAngleX.pos},${meta.zShiftByAngleX.threshold})`);
  }
  if (meta.physicsScale !== undefined) parts.push(`ps(${meta.physicsScale})`);
  if (meta.gripMode !== undefined) parts.push(`g(${meta.gripMode})`);
  if (meta.calibrate !== undefined) {
    parts.push(
      `c(${meta.calibrate.map((pt) => `${pt.landmark}@${pt.uv[0]},${pt.uv[1]}`).join(';')})`
    );
  }
  return parts.join(':');
}

/**
 * Structural fingerprint for one worn accessory covering all layer IDs, images, and declarative
 * rigging properties (deliberately excluding `placement` so dragging/scaling never reloads the rig).
 */
export function accessoryStructureSignature(worn: WornAccessory): string {
  if (worn.layers && worn.layers.length > 0) {
    return worn.layers
      .slice(0, MAX_LAYERS_PER_ACCESSORY)
      .map((layer) =>
        fingerprintLayerStructure(
          accessoryPartId(layer.anchor ?? worn.anchor, worn.key, layer.id),
          layer.src,
          {
            anchor: layer.anchor ?? worn.anchor,
            role: layer.role,
            depth: layer.depth,
            zAnchor: layer.zAnchor,
            zShiftByAngleX: layer.zShiftByAngleX,
            physicsScale: layer.physicsScale,
            gripMode: layer.gripMode,
            calibrate: layer.calibrate,
          }
        )
      )
      .join('+');
  }
  return fingerprintLayerStructure(accessoryPartId(worn.anchor, worn.key), worn.src, {
    anchor: worn.anchor,
    role: worn.role,
    depth: worn.depth,
    zAnchor: worn.zAnchor,
    zShiftByAngleX: worn.zShiftByAngleX,
    physicsScale: worn.physicsScale,
    gripMode: worn.gripMode,
    calibrate: worn.calibrate,
  });
}

/**
 * Returns the rig with the worn accessories inserted (resolving any `zAnchor` relative to the
 * base rig and sorting by `zIndex`). The content hash tracks structure & rigging metadata only
 * (never `placement`), so live dragging/scaling never triggers a reload.
 */
export function augmentRigManifest(base: ParsedRigManifest, worn: readonly WornAccessory[]): ParsedRigManifest {
  if (worn.length === 0) return base;
  let topZ = 0;
  for (const part of base.parts) topZ = Math.max(topZ, part.zIndex);
  const taken = new Set(base.parts.map((p) => p.id));
  const extra: Live2DPartMeta[] = [];
  const usedSignatures: string[] = [];

  for (const item of worn.slice(0, MAX_WORN_ACCESSORIES)) {
    const built = buildAccessoryParts(base, item, topZ + 1 + extra.length);
    const accepted: Live2DPartMeta[] = [];
    for (const part of built) {
      if (taken.has(part.id)) continue;
      taken.add(part.id);
      accepted.push(part);
    }
    if (accepted.length > 0) {
      extra.push(...accepted);
      usedSignatures.push(accessoryStructureSignature(item));
    }
  }
  if (extra.length === 0) return base;

  const combined = [...base.parts, ...extra];
  resolvePartZAnchors(combined, base.parts.length);
  combined.sort((a, b) => a.zIndex - b.zIndex);

  return {
    ...base,
    parts: combined,
    contentHash: `${base.contentHash}+${usedSignatures.join(',')}`,
  };
}

export function wornFromLibraryItem(item: AccessoryItem): WornAccessory {
  return {
    key: item.id,
    libraryId: item.id,
    name: item.name,
    anchor: item.anchor,
    placement: normalizePlacement(item.placement),
    src: accessoryImageUrl(item.id),
    width: item.width,
    height: item.height,
    ...(item.role !== undefined ? { role: item.role } : {}),
    ...(item.depth !== undefined ? { depth: item.depth } : {}),
    ...(item.zAnchor !== undefined ? { zAnchor: item.zAnchor } : {}),
    ...(item.zShiftByAngleX !== undefined ? { zShiftByAngleX: item.zShiftByAngleX } : {}),
    ...(item.physicsScale !== undefined ? { physicsScale: item.physicsScale } : {}),
    ...(item.calibrate !== undefined ? { calibrate: item.calibrate } : {}),
    ...(item.gripMode !== undefined ? { gripMode: item.gripMode } : {}),
    ...(item.layers !== undefined ? { layers: item.layers } : {}),
  };
}

/** Adds (or replaces) one accessory; returns null when the wearable limit is reached. */
export function wearAccessory(worn: readonly WornAccessory[], next: WornAccessory): WornAccessory[] | null {
  const without = worn.filter((w) => w.key !== next.key);
  if (without.length >= MAX_WORN_ACCESSORIES) return null;
  return [...without, next];
}

function isPersistableWorn(w: WornAccessory): boolean {
  if (w.src.startsWith('blob:')) return false;
  if (w.layers && w.layers.length > 0) {
    return w.layers.every((layer) => !layer.src.startsWith('blob:') && isAllowedRemoteAccessoryUrl(layer.src));
  }
  return w.libraryId !== null || isAllowedRemoteAccessoryUrl(w.src);
}

/** Persists remote GitHub accessories (and legacy library IDs); local blob drafts stay in memory. */
export function serializeWorn(worn: readonly WornAccessory[]): string {
  return JSON.stringify(
    worn
      .filter(isPersistableWorn)
      .map((w) => ({
        key: w.key,
        id: w.libraryId,
        src: isAllowedRemoteAccessoryUrl(w.src) ? w.src : undefined,
        name: w.name,
        anchor: w.anchor,
        placement: w.placement,
        width: w.width,
        height: w.height,
        ...(w.role !== undefined ? { role: w.role } : {}),
        ...(w.depth !== undefined ? { depth: w.depth } : {}),
        ...(w.zAnchor !== undefined ? { zAnchor: w.zAnchor } : {}),
        ...(w.zShiftByAngleX !== undefined ? { zShiftByAngleX: w.zShiftByAngleX } : {}),
        ...(w.physicsScale !== undefined ? { physicsScale: w.physicsScale } : {}),
        ...(w.calibrate !== undefined ? { calibrate: w.calibrate } : {}),
        ...(w.gripMode !== undefined ? { gripMode: w.gripMode } : {}),
        ...(w.layers !== undefined ? { layers: w.layers } : {}),
      }))
  );
}

function parseSerializedOptionalFields(rec: Record<string, unknown>): {
  role?: DeclaredPartRole;
  depth?: number;
  zAnchor?: PartZAnchor;
  zShiftByAngleX?: PartZShiftByAngleX;
  physicsScale?: number;
  calibrate?: AccessoryLayerSpec['calibrate'];
  gripMode?: AccessoryGripMode;
} | null {
  const out: {
    role?: DeclaredPartRole;
    depth?: number;
    zAnchor?: PartZAnchor;
    zShiftByAngleX?: PartZShiftByAngleX;
    physicsScale?: number;
    calibrate?: AccessoryLayerSpec['calibrate'];
    gripMode?: AccessoryGripMode;
  } = {};
  if (rec.role !== undefined) {
    const role = parseAccessoryRole(rec.role);
    if (role === null) return null;
    out.role = role;
  }
  if (rec.depth !== undefined) {
    const depth = parseAccessoryDepth(rec.depth);
    if (depth === null) return null;
    out.depth = depth;
  }
  if (rec.zAnchor !== undefined) {
    const zAnchor = parseAccessoryZAnchor(rec.zAnchor);
    if (zAnchor === null) return null;
    out.zAnchor = zAnchor;
  }
  if (rec.zShiftByAngleX !== undefined) {
    const zShiftByAngleX = parseAccessoryZShiftByAngleX(rec.zShiftByAngleX);
    if (zShiftByAngleX === null) return null;
    out.zShiftByAngleX = zShiftByAngleX;
  }
  if (rec.physicsScale !== undefined) {
    const physicsScale = parseAccessoryPhysicsScale(rec.physicsScale);
    if (physicsScale === null) return null;
    out.physicsScale = physicsScale;
  }
  if (rec.calibrate !== undefined) {
    const calibrate = parseAccessoryCalibration(rec.calibrate);
    if (calibrate === null) return null;
    out.calibrate = calibrate;
  }
  if (rec.gripMode !== undefined) {
    const gripMode = parseAccessoryGripMode(rec.gripMode);
    if (gripMode === null) return null;
    out.gripMode = gripMode;
  }
  return out;
}

function parseSerializedLayers(raw: unknown): AccessoryLayerSpec[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_LAYERS_PER_ACCESSORY) {
    return null;
  }
  const sizeOk = (n: number) => Number.isInteger(n) && n > 0 && n <= ACCESSORY_LIMITS.maxDimension;
  const seen = new Set<string>();
  const layers: AccessoryLayerSpec[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id : '';
    if (!ACCESSORY_LAYER_ID_PATTERN.test(id) || seen.has(id)) return null;
    const src = typeof rec.src === 'string' && isAllowedRemoteAccessoryUrl(rec.src) ? rec.src : null;
    const width = Number(rec.width);
    const height = Number(rec.height);
    if (!src || !sizeOk(width) || !sizeOk(height)) return null;
    let anchor: AccessoryAnchor | undefined;
    if (rec.anchor !== undefined) {
      const parsedAnchor = parseAccessoryAnchor(rec.anchor);
      if (parsedAnchor === null) return null;
      anchor = parsedAnchor;
    }
    const opt = parseSerializedOptionalFields(rec);
    if (!opt) return null;
    seen.add(id);
    layers.push({
      id,
      src,
      width,
      height,
      ...(anchor !== undefined ? { anchor } : {}),
      ...opt,
    });
  }
  return layers;
}

export function parseWorn(raw: string | null): WornAccessory[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: WornAccessory[] = [];
  const sizeOk = (n: number) => Number.isInteger(n) && n > 0 && n <= ACCESSORY_LIMITS.maxDimension;
  for (const entry of data) {
    if (typeof entry !== 'object' || entry === null) continue;
    const rec = entry as Record<string, unknown>;
    const remoteSrc = typeof rec.src === 'string' && isAllowedRemoteAccessoryUrl(rec.src) ? rec.src : null;
    const legacyId = typeof rec.id === 'string' && LIBRARY_ID_PATTERN.test(rec.id) ? rec.id : null;
    const key =
      typeof rec.key === 'string' && KEY_PATTERN.test(rec.key)
        ? rec.key
        : legacyId;
    const src = remoteSrc ?? (legacyId ? accessoryImageUrl(legacyId) : null);
    const name = sanitizeAccessoryName(rec.name);
    const anchor = parseAccessoryAnchor(rec.anchor);
    const width = Number(rec.width);
    const height = Number(rec.height);
    if (!key || !src || !name || !anchor || !sizeOk(width) || !sizeOk(height)) continue;
    if (out.some((w) => w.key === key)) continue;

    const opt = parseSerializedOptionalFields(rec);
    if (!opt) continue;

    let layers: AccessoryLayerSpec[] | undefined;
    if (rec.layers !== undefined) {
      const parsedLayers = parseSerializedLayers(rec.layers);
      if (!parsedLayers) continue;
      layers = parsedLayers;
    }

    out.push({
      key,
      libraryId: legacyId,
      name,
      anchor,
      placement: normalizePlacement(rec.placement),
      src,
      width,
      height,
      ...opt,
      ...(layers ? { layers } : {}),
    });
    if (out.length >= MAX_WORN_ACCESSORIES) break;
  }
  return out;
}
