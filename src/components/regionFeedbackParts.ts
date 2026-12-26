import type { PartStateMap } from '../characters/partVisibility.ts';
import type { Live2DPartMeta, PartRect } from '../types/live2d.ts';

export interface HitPart {
  part: Live2DPartMeta;
  /** Share of the box painted by this part (0..1). */
  boxShare: number;
}

/** Capture visible candidates once, before the asynchronous texture measurements. */
export function findHitParts(
  parts: readonly Live2DPartMeta[],
  partStates: Readonly<PartStateMap>,
  box: PartRect
): HitPart[] {
  const boxArea = Math.max(1, box.w * box.h);
  const hits: HitPart[] = [];
  for (const part of parts) {
    const state = partStates[part.id] ?? part;
    if (!state.visible || state.opacity <= 0) continue;
    const b = part.bounds;
    const ix = Math.min(box.x + box.w, b.x + b.w) - Math.max(box.x, b.x);
    const iy = Math.min(box.y + box.h, b.y + b.h) - Math.max(box.y, b.y);
    if (ix <= 0 || iy <= 0) continue;
    hits.push({ part, boxShare: (ix * iy) / boxArea });
  }
  return hits.sort((a, b) => b.part.zIndex - a.part.zIndex);
}
