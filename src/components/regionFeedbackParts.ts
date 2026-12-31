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

const SAMPLE_SIZE = 48;
const BATCH_SIZE = 4;

// Each open feedback session gets its own cache. A failed load should fall back
// to the bounds for this selection, then allow a later selection to retry.
export function createRegionHitTester() {
  const images = new Map<string, Promise<HTMLImageElement | null>>();

  function load(src: string) {
    const cached = images.get(src);
    if (cached) return cached;
    const pending = new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => {
        images.delete(src);
        resolve(null);
      };
      img.src = src;
    });
    images.set(src, pending);
    return pending;
  }

  return async (rough: HitPart[], box: PartRect): Promise<HitPart[]> => {
    const probe = document.createElement('canvas');
    probe.width = probe.height = SAMPLE_SIZE;
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    if (!ctx) return rough;
    const refined: HitPart[] = [];
    // Bound simultaneous decodes and sample in z-order, regardless of load order.
    for (let i = 0; i < rough.length; i += BATCH_SIZE) {
      const batch = rough.slice(i, i + BATCH_SIZE);
      const loaded = await Promise.all(batch.map(({ part }) => load(part.src)));
      for (const [index, hit] of batch.entries()) {
        const measured = sampleHit(ctx, hit, box, loaded[index]);
        if (measured) refined.push(measured);
      }
    }
    return refined;
  };
}

function sampleHit(
  ctx: CanvasRenderingContext2D,
  hit: HitPart,
  box: PartRect,
  img: HTMLImageElement | null
): HitPart | null {
  if (!img || img.naturalWidth === 0) return hit;
  const b = hit.part.bounds;
  const kx = img.naturalWidth / Math.max(1, b.w);
  const ky = img.naturalHeight / Math.max(1, b.h);
  const ix0 = Math.max(box.x, b.x);
  const iy0 = Math.max(box.y, b.y);
  const ix1 = Math.min(box.x + box.w, b.x + b.w);
  const iy1 = Math.min(box.y + box.h, b.y + b.h);
  ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  try {
    ctx.drawImage(
      img, (ix0 - b.x) * kx, (iy0 - b.y) * ky, (ix1 - ix0) * kx, (iy1 - iy0) * ky,
      0, 0, SAMPLE_SIZE, SAMPLE_SIZE
    );
    const data = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
    let solid = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 24) solid++;
    const boxShare = hit.boxShare * (solid / (SAMPLE_SIZE * SAMPLE_SIZE));
    return boxShare >= 0.01 ? { ...hit, boxShare } : null;
  } catch {
    // A cross-origin image can taint the canvas. Reset it before sampling the next part.
    ctx.canvas.width = SAMPLE_SIZE;
    return hit;
  }
}
