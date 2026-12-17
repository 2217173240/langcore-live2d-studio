/**
 * Relative draw-order (`zAnchor`) resolution.
 *
 * Resolves declarative `{ above?, below? }` anchors against exact part IDs or semantic layer
 * tokens into deterministic fractional `zIndex` values without mutating static parts.
 */

import type { Live2DPartMeta, PartZAnchor } from '../types/live2d.ts';
import { PartRole, resolvePartClassification } from './partRole.ts';

export const Z_ANCHOR_SEMANTIC_TOKENS = [
  'back_hair',
  'body',
  'body_inner',
  'ear',
  'face',
  'face_base',
  'eyes',
  'hair_side',
  'hair_bangs',
  'headdress',
] as const;

export type ZAnchorSemanticToken = (typeof Z_ANCHOR_SEMANTIC_TOKENS)[number];

export interface ZAnchorPartLike {
  readonly id: string;
  readonly group?: Live2DPartMeta['group'];
  readonly role?: Live2DPartMeta['role'];
  readonly attach?: Live2DPartMeta['attach'];
  readonly grip?: Live2DPartMeta['grip'];
  zIndex: number;
  readonly zAnchor?: PartZAnchor;
}

function matchesSemanticToken(token: string, role: PartRole): boolean {
  switch (token) {
    case 'back_hair':
      return role === PartRole.BACK_HAIR_WARP || role === PartRole.HAIR_BACK_STRAND;
    case 'body':
    case 'body_inner':
      return role === PartRole.BODY_INNER;
    case 'ear':
      return role === PartRole.EAR;
    case 'face':
    case 'face_base':
      return role === PartRole.FACE_BASE;
    case 'eyes':
      return role >= PartRole.EYE_SCLERA && role <= PartRole.EYE_GENERIC;
    case 'hair_side':
      return role === PartRole.HAIR_SIDE;
    case 'hair_bangs':
      return role === PartRole.HAIR_BANGS;
    case 'headdress':
      return role === PartRole.MAID_HEADDRESS || role === PartRole.PROP_HEAD;
    default:
      return false;
  }
}

interface StaticPartEntry {
  readonly id: string;
  readonly role: PartRole;
  readonly zIndex: number;
}

function resolveTargetZ(
  target: string,
  bound: 'above' | 'below',
  resolvedById: ReadonlyMap<string, number>,
  staticEntries: readonly StaticPartEntry[]
): number | null {
  const exactZ = resolvedById.get(target);
  if (exactZ !== undefined) return exactZ;

  let matched: number | null = null;
  for (let i = 0; i < staticEntries.length; i++) {
    const entry = staticEntries[i];
    if (!matchesSemanticToken(target, entry.role)) continue;
    if (matched === null) {
      matched = entry.zIndex;
    } else if (bound === 'above') {
      if (entry.zIndex > matched) matched = entry.zIndex;
    } else if (entry.zIndex < matched) {
      matched = entry.zIndex;
    }
  }
  return matched;
}

function findNextHigherZ(referenceZs: readonly number[], lo: number): number {
  let nextZ = Infinity;
  for (let i = 0; i < referenceZs.length; i++) {
    const z = referenceZs[i];
    if (z > lo && z < nextZ) nextZ = z;
  }
  return Number.isFinite(nextZ) ? nextZ : lo + 1;
}

function findPrevLowerZ(referenceZs: readonly number[], hi: number): number {
  let prevZ = -Infinity;
  for (let i = 0; i < referenceZs.length; i++) {
    const z = referenceZs[i];
    if (z < hi && z > prevZ) prevZ = z;
  }
  return Number.isFinite(prevZ) ? prevZ : hi - 1;
}

/**
 * Resolves `zAnchor` on parts in place, assigning deterministic fractional `zIndex` values while
 * leaving all non-`zAnchor` parts (and any parts before `startIndex`) untouched.
 *
 * Rules:
 * - Exact part ID matches take precedence over semantic tokens.
 * - Parts sharing the same resolved `(lo, hi)` bracket interleave evenly in declaration order.
 * - When both `above` and `below` resolve and `lo >= hi` (rig layer inversion), `above` wins.
 * - When neither target exists in the rig, the part keeps its fallback numeric `zIndex`.
 */
export function resolvePartZAnchors<T extends ZAnchorPartLike>(
  parts: readonly T[],
  startIndex = 0
): void {
  const staticEntries: StaticPartEntry[] = [];
  const resolvedById = new Map<string, number>();
  const referenceZs: number[] = [];
  const pending: T[] = [];
  const pendingIds = new Set<string>();

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const isTarget = i >= startIndex && part.zAnchor !== undefined;
    if (isTarget) {
      pending.push(part);
      pendingIds.add(part.id);
    } else {
      const role = resolvePartClassification({
        id: part.id,
        group: part.group ?? 'body',
        role: part.role,
        attach: part.attach,
        grip: part.grip,
      }).role;
      staticEntries.push({ id: part.id, role, zIndex: part.zIndex });
      if (!resolvedById.has(part.id)) {
        resolvedById.set(part.id, part.zIndex);
      }
      referenceZs.push(part.zIndex);
    }
  }

  if (pending.length === 0) return;

  // Multi-pass resolution allows exact-ID chaining between zAnchor parts while preventing cycles.
  let remaining = pending;
  for (let pass = 0; pass < pending.length && remaining.length > 0; pass++) {
    const ready: Array<{ part: T; lo: number | null; hi: number | null }> = [];
    const deferred: T[] = [];

    for (let i = 0; i < remaining.length; i++) {
      const part = remaining[i];
      const anchor = part.zAnchor!;
      const waitAbove =
        anchor.above !== undefined &&
        pendingIds.has(anchor.above) &&
        !resolvedById.has(anchor.above);
      const waitBelow =
        anchor.below !== undefined &&
        pendingIds.has(anchor.below) &&
        !resolvedById.has(anchor.below);
      if (waitAbove || waitBelow) {
        deferred.push(part);
        continue;
      }

      let lo =
        anchor.above !== undefined
          ? resolveTargetZ(anchor.above, 'above', resolvedById, staticEntries)
          : null;
      let hi =
        anchor.below !== undefined
          ? resolveTargetZ(anchor.below, 'below', resolvedById, staticEntries)
          : null;

      // Inversion rule: when rig places `above` target at or above `below` target, `above` wins.
      if (lo !== null && hi !== null && lo >= hi) {
        hi = null;
      }

      ready.push({ part, lo, hi });
    }

    if (ready.length === 0) break;

    const groups = new Map<string, Array<{ part: T; lo: number | null; hi: number | null }>>();
    for (let i = 0; i < ready.length; i++) {
      const item = ready[i];
      if (item.lo === null && item.hi === null) {
        // Neither target exists: preserve fallback numeric zIndex.
        if (!resolvedById.has(item.part.id)) {
          resolvedById.set(item.part.id, item.part.zIndex);
        }
        continue;
      }
      const key = `${item.lo ?? ''}|${item.hi ?? ''}`;
      let bucket = groups.get(key);
      if (!bucket) {
        bucket = [];
        groups.set(key, bucket);
      }
      bucket.push(item);
    }

    for (const bucket of groups.values()) {
      const { lo, hi } = bucket[0];
      const count = bucket.length;
      let minZ: number;
      let maxZ: number;
      if (lo !== null && hi !== null) {
        minZ = lo;
        maxZ = hi;
      } else if (lo !== null) {
        minZ = lo;
        maxZ = findNextHigherZ(referenceZs, lo);
      } else {
        maxZ = hi!;
        minZ = findPrevLowerZ(referenceZs, maxZ);
      }
      const span = maxZ - minZ;
      for (let k = 0; k < count; k++) {
        const part = bucket[k].part;
        part.zIndex = minZ + span * ((k + 1) / (count + 1));
        if (!resolvedById.has(part.id)) {
          resolvedById.set(part.id, part.zIndex);
        }
        referenceZs.push(part.zIndex);
      }
    }

    remaining = deferred;
  }
}
