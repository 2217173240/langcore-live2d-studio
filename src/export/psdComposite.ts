import type { PsdLayer } from './psdWriter.ts';

/** Source-over composite of a straight-alpha layer onto a straight-alpha canvas. */
export function compositeOver(
  dst: Uint8Array,
  dstWidth: number,
  dstHeight: number,
  layer: PsdLayer
): void {
  const { rgba: src, width, height, left, top, opacity } = layer;
  const xStart = Math.max(0, -left);
  const xEnd = Math.min(width, dstWidth - left);
  const yStart = Math.max(0, -top);
  const yEnd = Math.min(height, dstHeight - top);

  for (let y = yStart; y < yEnd; y++) {
    let si = (y * width + xStart) * 4;
    let di = ((top + y) * dstWidth + left + xStart) * 4;
    for (let x = xStart; x < xEnd; x++, si += 4, di += 4) {
      const alpha = src[si + 3];
      if (alpha === 0) continue;
      const sa = (alpha / 255) * opacity;
      if (sa <= 0) continue;
      if (sa === 1) {
        dst[di] = src[si];
        dst[di + 1] = src[si + 1];
        dst[di + 2] = src[si + 2];
        dst[di + 3] = 255;
        continue;
      }
      const da = dst[di + 3] / 255;
      const remaining = 1 - sa;
      const oa = sa + da * remaining;
      dst[di] = Math.round((src[si] * sa + dst[di] * da * remaining) / oa);
      dst[di + 1] = Math.round((src[si + 1] * sa + dst[di + 1] * da * remaining) / oa);
      dst[di + 2] = Math.round((src[si + 2] * sa + dst[di + 2] * da * remaining) / oa);
      dst[di + 3] = Math.round(oa * 255);
    }
  }
}
