// SPDX-License-Identifier: AGPL-3.0-only
import { computeNormalizedContactUv } from '../bridge/petPerformance.ts';
import type { ObservationData } from '../types/duplexPrimitives.ts';

const SIDE = 80;
const OPAQUE = 24;
type Contact = Extract<ObservationData, { kind: 'contact' }>;
type Rect = { x: number; y: number; width: number; height: number };

/** Sample after drawing while the WebGL drawing buffer is valid. Never make the
 * transparent margins clickable, even during initial load or a role switch. */
export function createMask() {
  const sample = document.createElement('canvas');
  sample.width = sample.height = SIDE;
  const ctx = sample.getContext('2d', { willReadFrequently: true })!;
  let mask: ImageData | undefined;
  let extent: Rect | null = null;
  let width = 0, height = 0;
  function measure(canvas: HTMLCanvasElement, w: number, h: number) {
    width = w;
    height = h;
    ctx.clearRect(0, 0, SIDE, SIDE);
    ctx.drawImage(canvas, 0, 0, SIDE, SIDE);
    mask = ctx.getImageData(0, 0, SIDE, SIDE);
    let l = SIDE, r = -1, t = SIDE, b = -1;
    for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
      if (mask.data[(y * SIDE + x) * 4 + 3] <= OPAQUE) continue;
      l = Math.min(l, x);
      r = Math.max(r, x);
      t = Math.min(t, y);
      b = Math.max(b, y);
    }
    extent = r < 0 ? null : {
      x: l * w / SIDE, y: t * h / SIDE,
      width: (r - l + 1) * w / SIDE, height: (b - t + 1) * h / SIDE,
    };
  }
  function hitTest(x: number, y: number) {
    return !!mask && x >= 0 && x < width && y >= 0 && y < height &&
      mask.data[(Math.floor(y / height * SIDE) * SIDE + Math.floor(x / width * SIDE)) * 4 + 3] > OPAQUE;
  }
  function drawMaskDebug(target: HTMLCanvasElement) {
    if (!mask) return false;
    target.width = target.height = SIDE;
    target.style.width = width + 'px';
    target.style.height = height + 'px';
    const out = new ImageData(SIDE, SIDE);
    for (let i = 0; i < out.data.length; i += 4) {
      out.data[i] = 255;
      out.data[i + 3] = mask.data[i + 3] > OPAQUE ? 100 : 0;
    }
    target.getContext('2d')?.putImageData(out, 0, 0);
    return true;
  }
  return {
    measure, hitTest, drawMaskDebug, bounds: () => extent,
    maskExtent: () => extent ? { left: extent.x, right: extent.x + extent.width } : null,
    clear() { mask = undefined; extent = null; },
  };
}

/** CPM-o's usePetDrag (including its native window movement threshold) is the
 * sole click classifier. playTap also runs on voice wake, so a contact must be
 * consumed synchronously inside the very same mouseup that the host accepted. */
export function trackContacts(
  canvas: HTMLCanvasElement, mask: ReturnType<typeof createMask>,
  onPhysicalInput: () => void, signal: AbortSignal,
) {
  let pending: { uv: [number, number]; at: number; region: Contact['region'] } | undefined;
  let released: { event: MouseEvent; contact: Contact } | undefined;
  function clear() {
    pending = released = undefined;
  }
  canvas.addEventListener('mousedown', event => {
    if (event.button !== 0) return;
    clear();
    const rect = canvas.getBoundingClientRect();
    const bounds = mask.bounds();
    const y = event.clientY - rect.top;
    if (!bounds || !mask.hitTest(event.clientX - rect.left, y)) return;
    const uv = computeNormalizedContactUv(event.clientX, event.clientY, rect);
    if (!uv) return;
    onPhysicalInput();
    const fraction = (y - bounds.y) / bounds.height;
    pending = { uv, at: performance.now(), region: fraction < 1/3 ? 'upper' : fraction < 2/3 ? 'middle' : 'lower' };
  }, { signal, capture: true });
  window.addEventListener('mouseup', event => {
    if (event.button !== 0 || !pending) return;
    const { at, uv, region } = pending;
    clear();
    released = { event, contact: {
      kind: 'contact', phase: 'up', uv, region, dtMs: Math.max(0, Math.round(performance.now() - at)),
    } };
  }, { signal, capture: true });
  window.addEventListener('mousemove', event => {
    if (pending && (event.buttons & 1) === 0) clear();
  }, { signal, capture: true });
  window.addEventListener('blur', clear, { signal });
  return {
    clear,
    held: () => !!pending,
    consume() {
      const next = released;
      released = undefined;
      return next && next.event.eventPhase !== Event.NONE ? next.contact : null;
    },
  };
}
