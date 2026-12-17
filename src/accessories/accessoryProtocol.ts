/**
 * Community accessory library — wire protocol shared by the studio UI and the server core.
 * Pure data and validation only, so both sides (and the unit tests) agree on every limit.
 */

import type { DeclaredPartRole, PartZAnchor, PartZShiftByAngleX } from '../types/live2d.ts';
import { isDeclaredPartRole } from '../engine/partRole.ts';

export const ACCESSORY_API_PREFIX = '/api/accessories';

export const ACCESSORY_LIMITS = {
  /** Hard cap per image; the studio downsizes before uploading. */
  maxImageBytes: 300_000,
  /** Longest side in pixels. */
  maxDimension: 512,
  minDimension: 8,
  maxNameLength: 24,
  /** Library-wide cap so a single Durable Object stays far below its storage limit. */
  maxItems: 2_000,
  uploadsPerClientPerDay: 10,
  reportsPerClientPerDay: 20,
  likesPerClientPerDay: 200,
  /** Distinct reporters needed before an item disappears from the public list. */
  reportsToHide: 3,
  pageSize: 48,
} as const;

export type AccessoryAnchor = 'head' | 'body' | 'float';
export const ACCESSORY_ANCHORS: readonly AccessoryAnchor[] = ['head', 'body', 'float'];

export type AccessoryLandmarkId =
  | 'eye_L'
  | 'eye_R'
  | 'ear_L'
  | 'ear_R'
  | 'crown'
  | 'temple_L'
  | 'temple_R'
  | 'neck'
  | 'chest';

export const ACCESSORY_LANDMARKS: readonly AccessoryLandmarkId[] = [
  'eye_L',
  'eye_R',
  'ear_L',
  'ear_R',
  'crown',
  'temple_L',
  'temple_R',
  'neck',
  'chest',
];

export const MAX_LAYERS_PER_ACCESSORY = 6;
export const ACCESSORY_LAYER_ID_PATTERN = /^[a-z0-9_-]{1,24}$/;

export interface AccessoryCalibrationPoint {
  /** Normalized [0..1] image UV point on this layer. */
  uv: [number, number];
  /** Target semantic rig landmark. */
  landmark: AccessoryLandmarkId;
}

export type AccessoryGripMode = 'rigid' | 'pendulum';

export interface AccessoryLayerSpec {
  id: string;
  src: string;
  width: number;
  height: number;
  anchor?: AccessoryAnchor;
  role?: DeclaredPartRole;
  depth?: number;
  zAnchor?: PartZAnchor;
  zShiftByAngleX?: PartZShiftByAngleX;
  physicsScale?: number;
  calibrate?:
    | readonly [AccessoryCalibrationPoint]
    | readonly [AccessoryCalibrationPoint, AccessoryCalibrationPoint];
  gripMode?: AccessoryGripMode;
}

/**
 * Placement relative to the anchor origin. All three values are in "eye units" (the distance
 * between the rig's eye centres), so one placement fits rigs of any canvas size.
 * `size` is the accessory's width.
 */
export interface AccessoryPlacement {
  x: number;
  y: number;
  size: number;
}

export const PLACEMENT_RANGE = {
  offset: 8,
  minSize: 0.2,
  maxSize: 10,
  defaultSize: 1.6,
} as const;

export interface AccessoryItem {
  id: string;
  name: string;
  anchor: AccessoryAnchor;
  placement: AccessoryPlacement;
  width: number;
  height: number;
  bytes: number;
  createdAt: number;
  likes: number;
  role?: DeclaredPartRole;
  depth?: number;
  zAnchor?: PartZAnchor;
  zShiftByAngleX?: PartZShiftByAngleX;
  physicsScale?: number;
  calibrate?:
    | readonly [AccessoryCalibrationPoint]
    | readonly [AccessoryCalibrationPoint, AccessoryCalibrationPoint];
  gripMode?: AccessoryGripMode;
  layers?: readonly AccessoryLayerSpec[];
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Reads width/height from a PNG's IHDR chunk; null when the bytes are not a PNG. */
export function readPngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 33) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }
  // First chunk must be IHDR: length(4) "IHDR"(4) width(4) height(4)
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0) return null;
  return { width, height };
}

/** Control, zero-width, bidi-override and markup characters that must never reach a public name. */
function isUnsafeNameChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202f) ||
    (code >= 0x2060 && code <= 0x206f) ||
    code === 0xfeff ||
    ch === '<' ||
    ch === '>'
  );
}

/** Trims, collapses whitespace and strips control / markup characters. Null when nothing usable is left. */
export function sanitizeAccessoryName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = Array.from(raw.normalize('NFKC'), (ch) => (isUnsafeNameChar(ch) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(cleaned);
  if (chars.length === 0 || chars.length > ACCESSORY_LIMITS.maxNameLength) return null;
  return cleaned;
}

export function parseAccessoryAnchor(raw: unknown): AccessoryAnchor | null {
  return ACCESSORY_ANCHORS.includes(raw as AccessoryAnchor) ? (raw as AccessoryAnchor) : null;
}

export function isAccessoryLandmarkId(raw: unknown): raw is AccessoryLandmarkId {
  return typeof raw === 'string' && ACCESSORY_LANDMARKS.includes(raw as AccessoryLandmarkId);
}

export function parseAccessoryDepth(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < -1 || raw > 1.5) return null;
  return raw;
}

export function parseAccessoryPhysicsScale(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 2) return null;
  return raw;
}

export function parseAccessoryGripMode(raw: unknown): AccessoryGripMode | null {
  return raw === 'rigid' || raw === 'pendulum' ? raw : null;
}

export function parseAccessoryRole(raw: unknown): DeclaredPartRole | null {
  return isDeclaredPartRole(raw) ? raw : null;
}

const Z_ANCHOR_TOKEN_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function parseAccessoryZAnchor(raw: unknown): PartZAnchor | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (key !== 'above' && key !== 'below') return null;
  }
  const above = rec.above;
  const below = rec.below;
  if (above !== undefined && (typeof above !== 'string' || !Z_ANCHOR_TOKEN_RE.test(above))) {
    return null;
  }
  if (below !== undefined && (typeof below !== 'string' || !Z_ANCHOR_TOKEN_RE.test(below))) {
    return null;
  }
  if (above === undefined && below === undefined) return null;
  return {
    ...(above !== undefined ? { above } : {}),
    ...(below !== undefined ? { below } : {}),
  };
}

export function parseAccessoryZShiftByAngleX(raw: unknown): PartZShiftByAngleX | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (key !== 'neg' && key !== 'pos' && key !== 'threshold') return null;
  }
  const neg = rec.neg === undefined ? 0 : rec.neg;
  const pos = rec.pos === undefined ? 0 : rec.pos;
  const threshold = rec.threshold === undefined ? 5 : rec.threshold;
  if (
    typeof neg !== 'number' ||
    !Number.isFinite(neg) ||
    Math.abs(neg) > 500 ||
    typeof pos !== 'number' ||
    !Number.isFinite(pos) ||
    Math.abs(pos) > 500 ||
    typeof threshold !== 'number' ||
    !Number.isFinite(threshold) ||
    threshold <= 0 ||
    threshold > 30
  ) {
    return null;
  }
  return { neg, pos, threshold };
}

export function parseAccessoryCalibration(
  raw: unknown
): AccessoryLayerSpec['calibrate'] | null {
  if (!Array.isArray(raw) || (raw.length !== 1 && raw.length !== 2)) return null;
  const pts: AccessoryCalibrationPoint[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
    const rec = entry as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if (key !== 'uv' && key !== 'landmark') return null;
    }
    if (!isAccessoryLandmarkId(rec.landmark)) return null;
    if (!Array.isArray(rec.uv) || rec.uv.length !== 2) return null;
    const u = rec.uv[0];
    const v = rec.uv[1];
    if (
      typeof u !== 'number' ||
      !Number.isFinite(u) ||
      u < 0 ||
      u > 1 ||
      typeof v !== 'number' ||
      !Number.isFinite(v) ||
      v < 0 ||
      v > 1
    ) {
      return null;
    }
    pts.push({ uv: [u, v], landmark: rec.landmark });
  }
  if (pts.length === 1) return [pts[0]];
  if (Math.hypot(pts[1].uv[0] - pts[0].uv[0], pts[1].uv[1] - pts[0].uv[1]) < 1e-4) {
    return null;
  }
  return [pts[0], pts[1]];
}

function clampNumber(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, raw));
}

export function normalizePlacement(raw: unknown): AccessoryPlacement {
  const src = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const round = (v: number) => Math.round(v * 1_000) / 1_000;
  return {
    x: round(clampNumber(src.x, -PLACEMENT_RANGE.offset, PLACEMENT_RANGE.offset, 0)),
    y: round(clampNumber(src.y, -PLACEMENT_RANGE.offset, PLACEMENT_RANGE.offset, 0)),
    size: round(clampNumber(src.size, PLACEMENT_RANGE.minSize, PLACEMENT_RANGE.maxSize, PLACEMENT_RANGE.defaultSize)),
  };
}
