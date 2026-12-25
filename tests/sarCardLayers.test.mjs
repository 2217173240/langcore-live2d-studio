import test from 'node:test';
import assert from 'node:assert/strict';
import { createSarLayers, renderPlateMask } from '../src/sarCard/sarLayers.ts';

const MW = 600;
const MH = 750;
const X0 = 88;
const Y0 = 110;
const CW = 824;
const CH = 1174;
const PX = 100;
const PY = 50;

class MockPath2D {
  constructor(d) {
    this.d = String(d);
  }
}

function intersectRect(a, b) {
  if (!a) return { ...b };
  const x0 = Math.max(a.x0, b.x0);
  const y0 = Math.max(a.y0, b.y0);
  const x1 = Math.min(a.x1, b.x1);
  const y1 = Math.min(a.y1, b.y1);
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 0, y1: 0 };
}

/**
 * Minimal Canvas 2D mock honoring the HTML Canvas 2D spec rule that `setTransform`
 * does NOT reset the clipping region while `save()` / `restore()` does.
 */
function createMockCanvas(width = MW, height = MH, { throwOnDrawImage = false } = {}) {
  let w = width;
  let h = height;
  let data = new Uint8ClampedArray(w * h * 4);
  const stack = [];
  let state = { sx: 1, sy: 1, tx: 0, ty: 0, clip: null };
  let pendingRect = null;
  const drawEvents = [];

  const toCanvas = (x, y) => [x * state.sx + state.tx, y * state.sy + state.ty];

  const writePixel = (cx, cy, alpha = 255) => {
    const px = Math.round(cx);
    const py = Math.round(cy);
    if (px < 0 || px >= w || py < 0 || py >= h) return;
    if (state.clip) {
      if (px < state.clip.x0 || px >= state.clip.x1 || py < state.clip.y0 || py >= state.clip.y1) {
        return;
      }
    }
    data[(py * w + px) * 4 + 3] = alpha;
  };

  const paintRect = (x, y, rw, rh, alpha = 255) => {
    const [x0, y0] = toCanvas(x, y);
    const [x1, y1] = toCanvas(x + rw, y + rh);
    const minX = Math.max(0, Math.floor(Math.min(x0, x1)));
    const maxX = Math.min(w, Math.ceil(Math.max(x0, x1)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1)));
    const maxY = Math.min(h, Math.ceil(Math.max(y0, y1)));
    const cMinX = state.clip ? Math.max(minX, Math.ceil(state.clip.x0)) : minX;
    const cMaxX = state.clip ? Math.min(maxX, Math.floor(state.clip.x1)) : maxX;
    const cMinY = state.clip ? Math.max(minY, Math.ceil(state.clip.y0)) : minY;
    const cMaxY = state.clip ? Math.min(maxY, Math.floor(state.clip.y1)) : maxY;
    for (let py = cMinY; py < cMaxY; py++) {
      for (let px = cMinX; px < cMaxX; px++) {
        data[(py * w + px) * 4 + 3] = alpha;
      }
    }
  };

  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    filter: 'none',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingQuality: 'high',
    setTransform(a, _b, _c, d, e, f) {
      state.sx = a;
      state.sy = d;
      state.tx = e;
      state.ty = f;
    },
    scale(x, y) {
      state.sx *= x;
      state.sy *= y;
    },
    translate(x, y) {
      state.tx += x * state.sx;
      state.ty += y * state.sy;
    },
    rotate() {},
    transform() {},
    save() {
      stack.push({
        sx: state.sx,
        sy: state.sy,
        tx: state.tx,
        ty: state.ty,
        clip: state.clip ? { ...state.clip } : null,
      });
    },
    restore() {
      const prev = stack.pop();
      assert.ok(prev, 'restore() called with empty state stack');
      state = prev;
    },
    clearRect(x, y, rw, rh) {
      drawEvents.push({ op: 'clearRect', clip: state.clip ? { ...state.clip } : null });
      paintRect(x, y, rw, rh, 0);
    },
    fillRect(x, y, rw, rh) {
      paintRect(x, y, rw, rh, 255);
    },
    beginPath() {
      pendingRect = null;
    },
    rect(x, y, rw, rh) {
      const [x0, y0] = toCanvas(x, y);
      const [x1, y1] = toCanvas(x + rw, y + rh);
      pendingRect = {
        x0: Math.min(x0, x1),
        y0: Math.min(y0, y1),
        x1: Math.max(x0, x1),
        y1: Math.max(y0, y1),
      };
    },
    clip(path) {
      if (path) return;
      assert.ok(pendingRect, 'clip() called without a pending rect path');
      state.clip = intersectRect(state.clip, pendingRect);
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    measureText(s) {
      return { width: String(s).length * 10 };
    },
    fill(path) {
      drawEvents.push({
        op: 'fill',
        clip: state.clip ? { ...state.clip } : null,
      });
      if (!path?.d) return;
      // Paint every explicit M/L vertex of the SVG path into alpha respecting active clip/transform.
      for (const m of path.d.matchAll(/[ML]\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)) {
        writePixel(...toCanvas(Number(m[1]), Number(m[2])), 255);
      }
    },
    stroke() {},
    fillText() {},
    drawImage(img, x, y, rw = w, rh = h) {
      drawEvents.push({ op: 'drawImage', clip: state.clip ? { ...state.clip } : null });
      if (throwOnDrawImage) throw new Error('broken frame image');
      if (typeof img?.__getData === 'function') {
        const srcData = img.__getData();
        const sw = img.width;
        const sh = img.height;
        const [x0, y0] = toCanvas(x, y);
        const [x1, y1] = toCanvas(x + rw, y + rh);
        const minX = Math.max(0, Math.floor(Math.min(x0, x1)));
        const maxX = Math.min(w, Math.ceil(Math.max(x0, x1)));
        const minY = Math.max(0, Math.floor(Math.min(y0, y1)));
        const maxY = Math.min(h, Math.ceil(Math.max(y0, y1)));
        const cMinX = state.clip ? Math.max(minX, Math.ceil(state.clip.x0)) : minX;
        const cMaxX = state.clip ? Math.min(maxX, Math.floor(state.clip.x1)) : maxX;
        const cMinY = state.clip ? Math.max(minY, Math.ceil(state.clip.y0)) : minY;
        const cMaxY = state.clip ? Math.min(maxY, Math.floor(state.clip.y1)) : maxY;
        const spanX = Math.max(1, maxX - minX);
        const spanY = Math.max(1, maxY - minY);
        for (let py = cMinY; py < cMaxY; py++) {
          const sy = Math.min(sh - 1, Math.floor(((py - minY) / spanY) * sh));
          for (let px = cMinX; px < cMaxX; px++) {
            const sx = Math.min(sw - 1, Math.floor(((px - minX) / spanX) * sw));
            data[(py * w + px) * 4 + 3] = srcData[(sy * sw + sx) * 4 + 3];
          }
        }
        return;
      }
      paintRect(x, y, rw, rh, 255);
    },
    createImageData(iw, ih) {
      return { width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) };
    },
    getImageData() {
      return { width: w, height: h, data: new Uint8ClampedArray(data) };
    },
    putImageData(imgData) {
      data = new Uint8ClampedArray(imgData.data);
    },
  };

  const canvas = {
    get width() {
      return w;
    },
    set width(next) {
      w = next;
      data = new Uint8ClampedArray(w * h * 4);
    },
    get height() {
      return h;
    },
    set height(next) {
      h = next;
      data = new Uint8ClampedArray(w * h * 4);
    },
    getContext(kind) {
      assert.equal(kind, '2d');
      return ctx;
    },
    __getData: () => data,
  };

  return {
    canvas,
    ctx,
    drawEvents,
    getState: () => ({ ...state, stackDepth: stack.length }),
  };
}

const channelAtDesign = (rgba, designX, designY, channel) => {
  const px = Math.round((designX + PX) * 0.5);
  const py = Math.round((designY + PY) * 0.5);
  return rgba[(py * MW + px) * 4 + channel];
};

// Concrete vertices from painter().plate() in design space:
// - Top-left LC emblem vertex L46 0 transformed by translate(155, 211) + scale(0.66, 0.66) -> (185.36, 211)
// - Upper nameplate chevron tip L910 1011 -> (910, 1011), strictly above the 79% strip (y = 1037.46)
// - Lower nameplate vertex M89 1082 -> (89, 1082), inside the lower 21% strip
const EMBLEM_PT = [155 + 46 * 0.66, 211];
const UPPER_PLATE_PT = [910, 1011];
const LOWER_PLATE_PT = [89, 1082];
const OPEN_WINDOW_PT = [500, 500];

test('renderPlateMask restores clipping state after custom frames so default nameplate and emblem stay unclipped', (t) => {
  const prevPath2D = globalThis.Path2D;
  globalThis.Path2D = MockPath2D;
  t.after(() => {
    globalThis.Path2D = prevPath2D;
  });

  const mock = createMockCanvas();
  const fakeFrame1 = {};
  const fakeFrame2 = {};

  // 1. Initial default face: emblem, upper nameplate chevron, and lower plate are masked; window stays open.
  const initialMask = renderPlateMask(mock.ctx, null, '语核酱', 'SSR');
  assert.equal(mock.getState().clip, null);
  assert.equal(mock.getState().stackDepth, 0);
  assert.equal(channelAtDesign(initialMask, ...EMBLEM_PT, 3), 255);
  assert.equal(channelAtDesign(initialMask, ...UPPER_PLATE_PT, 3), 255);
  assert.equal(channelAtDesign(initialMask, ...LOWER_PLATE_PT, 3), 255);
  assert.equal(channelAtDesign(initialMask, ...OPEN_WINDOW_PT, 3), 0);

  // 2. Consecutive custom frames: clip drawImage to the lower 21% strip, then restore pc to unclipped state.
  for (const frame of [fakeFrame1, fakeFrame2]) {
    mock.drawEvents.length = 0;
    const customMask = renderPlateMask(mock.ctx, frame, 'Custom', 'SR');
    const clearEv = mock.drawEvents.find((ev) => ev.op === 'clearRect');
    const drawEv = mock.drawEvents.find((ev) => ev.op === 'drawImage');
    assert.equal(clearEv?.clip, null, 'clearRect must always run unclipped');
    assert.ok(drawEv?.clip, 'custom frame drawImage must be clipped to the lower 21% strip');
    assert.equal(drawEv.clip.x0, (X0 + PX) * 0.5);
    assert.equal(drawEv.clip.x1, (X0 + CW + PX) * 0.5);
    assert.ok(Math.abs(drawEv.clip.y0 - (Y0 + CH * 0.79 + PY) * 0.5) < 1e-6);
    assert.ok(Math.abs(drawEv.clip.y1 - (Y0 + CH + PY) * 0.5) < 1e-6);
    assert.equal(mock.getState().clip, null, 'pc clip must be restored after custom frame');
    assert.equal(mock.getState().stackDepth, 0);
    assert.equal(channelAtDesign(customMask, ...EMBLEM_PT, 3), 0);
    assert.equal(channelAtDesign(customMask, ...UPPER_PLATE_PT, 3), 0);
    assert.equal(channelAtDesign(customMask, ...OPEN_WINDOW_PT, 3), 0);
    assert.equal(channelAtDesign(customMask, ...LOWER_PLATE_PT, 3), 255);
  }

  // 3. Switching back to default face: full nameplate and top-left LC emblem render unclipped.
  mock.drawEvents.length = 0;
  const restoredMask = renderPlateMask(mock.ctx, null, '语核酱', 'SSR');
  assert.equal(mock.getState().clip, null);
  assert.equal(mock.getState().stackDepth, 0);
  assert.ok(
    mock.drawEvents.every((ev) => ev.clip === null),
    'default plate render after custom frame must not inherit any clip rect'
  );
  assert.equal(channelAtDesign(restoredMask, ...EMBLEM_PT, 3), 255);
  assert.equal(channelAtDesign(restoredMask, ...UPPER_PLATE_PT, 3), 255);
  assert.equal(channelAtDesign(restoredMask, ...LOWER_PLATE_PT, 3), 255);
  assert.equal(channelAtDesign(restoredMask, ...OPEN_WINDOW_PT, 3), 0);
  assert.deepEqual(restoredMask, initialMask);
});

test('renderPlateMask restores pc clipping state even if custom frame drawImage throws', (t) => {
  const prevPath2D = globalThis.Path2D;
  globalThis.Path2D = MockPath2D;
  t.after(() => {
    globalThis.Path2D = prevPath2D;
  });

  const mock = createMockCanvas(MW, MH, { throwOnDrawImage: true });
  assert.throws(() => renderPlateMask(mock.ctx, {}, 'Broken', 'SSR'), /broken frame image/);
  assert.equal(mock.getState().clip, null, 'clip must be restored in finally on drawImage error');
  assert.equal(mock.getState().stackDepth, 0);

  const fallbackMask = renderPlateMask(mock.ctx, null, '语核酱', 'SSR');
  assert.equal(channelAtDesign(fallbackMask, ...EMBLEM_PT, 3), 255);
  assert.equal(channelAtDesign(fallbackMask, ...UPPER_PLATE_PT, 3), 255);
});

test('createSarLayers.setFace preserves default emblem and upper-nameplate breakout occlusion after a custom frame', (t) => {
  const prevPath2D = globalThis.Path2D;
  const prevDocument = globalThis.document;
  globalThis.Path2D = MockPath2D;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return createMockCanvas(1, 1).canvas;
    },
  };
  t.after(() => {
    globalThis.Path2D = prevPath2D;
    globalThis.document = prevDocument;
  });

  const fakeImg = { width: 1000, height: 1400, naturalWidth: 1000, naturalHeight: 1400 };
  const fakeFit = { scale: 1.2, x: 0, y: 0 };
  const layers = createSarLayers({
    renderer: { updatePartState() {}, render() {}, getPartPositions: () => null },
    actor: createMockCanvas(800, 800).canvas,
    manifest: { parts: [], canvasHeight: 1024 },
    city: fakeImg,
    body: fakeImg,
  });

  // 1. Default frame + full-card static character: map.g (breakout) is 0 behind emblem/plate and 255 in open window.
  layers.setFace({ title: '语核酱', rarity: 'SSR', background: null, frame: null, character: fakeImg, fit: fakeFit });
  const initialMap = layers.paintChar(0, 0, 0, 0, 80).map.__getData();
  assert.equal(channelAtDesign(initialMap, ...OPEN_WINDOW_PT, 1), 255);
  assert.equal(channelAtDesign(initialMap, ...EMBLEM_PT, 1), 0);
  assert.equal(channelAtDesign(initialMap, ...UPPER_PLATE_PT, 1), 0);
  assert.equal(channelAtDesign(initialMap, ...LOWER_PLATE_PT, 1), 0);

  // 2. Apply custom frame: emblem & upper plate areas are no longer occluded (map.g === 255), lower 21% still is.
  layers.setFace({ title: 'Custom', rarity: 'SR', background: null, frame: fakeImg, character: fakeImg, fit: fakeFit });
  const customMap = layers.paintChar(0, 0, 0, 0, 80).map.__getData();
  assert.equal(channelAtDesign(customMap, ...OPEN_WINDOW_PT, 1), 255);
  assert.equal(channelAtDesign(customMap, ...EMBLEM_PT, 1), 255);
  assert.equal(channelAtDesign(customMap, ...UPPER_PLATE_PT, 1), 255);
  assert.equal(channelAtDesign(customMap, ...LOWER_PLATE_PT, 1), 0);

  // 3. Switch back to default frame: emblem & upper nameplate occlusion (map.g === 0) must be fully restored.
  layers.setFace({ title: '语核酱', rarity: 'SSR', background: null, frame: null, character: fakeImg, fit: fakeFit });
  const restoredMap = layers.paintChar(0, 0, 0, 0, 80).map.__getData();
  assert.equal(channelAtDesign(restoredMap, ...OPEN_WINDOW_PT, 1), 255);
  assert.equal(channelAtDesign(restoredMap, ...EMBLEM_PT, 1), 0, 'LC emblem must occlude breakout after custom frame');
  assert.equal(
    channelAtDesign(restoredMap, ...UPPER_PLATE_PT, 1),
    0,
    'upper nameplate chevron must occlude breakout after custom frame'
  );
  assert.equal(channelAtDesign(restoredMap, ...LOWER_PLATE_PT, 1), 0);
});

test('createSarLayers computeMap LUT and separable Gaussian match reference formula across live and static modes', (t) => {
  const prevPath2D = globalThis.Path2D;
  const prevDocument = globalThis.document;
  globalThis.Path2D = MockPath2D;

  // Track created canvases so we can inject varied alpha gradients into bgx/smx and read plateA
  const createdCanvases = [];
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const m = createMockCanvas(1, 1);
      const origGetImageData = m.ctx.getImageData.bind(m.ctx);
      m.ctx.getImageData = (x, y, w, h) => {
        const res = origGetImageData(x, y, w, h);
        // For the two blur canvases (bgx, smx), populate deterministic varied alpha gradients
        if (m.blurSeed !== undefined) {
          for (let py = 0; py < res.height; py++) {
            for (let px = 0; px < res.width; px++) {
              const idx = (py * res.width + px) * 4 + 3;
              res.data[idx] = (px * 7 + py * 13 + m.blurSeed) & 255;
            }
          }
        }
        return res;
      };
      createdCanvases.push(m);
      return m.canvas;
    },
  };
  t.after(() => {
    globalThis.Path2D = prevPath2D;
    globalThis.document = prevDocument;
  });

  const fakeImg = { width: 1000, height: 1400, naturalWidth: 1000, naturalHeight: 1400 };
  const layers = createSarLayers({
    renderer: { updatePartState() {}, render() {}, getPartPositions: () => null },
    actor: createMockCanvas(800, 800).canvas,
    manifest: { parts: [], canvasHeight: 1024 },
    city: fakeImg,
    body: fakeImg,
  });

  // In createSarLayers: bgx and smx are the two MWxMH canvases created with read=true after mapC.
  // Specifically: [plateC, bgx, smx] all have MWxMH dimensions; mapC is also MWxMH.
  const mapSized = createdCanvases.filter((m) => m.canvas.width === MW && m.canvas.height === MH);
  // Order in createSarLayers: plateC (index 0), mapC (index 1), bgx (index 2), smx (index 3)
  assert.ok(mapSized.length >= 4);
  const plateCanvas = mapSized[0];
  const bgxCanvas = mapSized[2];
  const smxCanvas = mapSized[3];
  bgxCanvas.blurSeed = 17;
  smxCanvas.blurSeed = 91;

  const ssRef = (e0, e1, v) => {
    const q = Math.max(0, Math.min(1, (v - e0) / (e1 - e0)));
    return q * q * (3 - 2 * q);
  };

  const refCompute = (live, cx, cy) => {
    const A = bgxCanvas.ctx.getImageData(0, 0, MW, MH).data;
    const S = smxCanvas.ctx.getImageData(0, 0, MW, MH).data;
    const plateA = plateCanvas.ctx.getImageData(0, 0, MW, MH).data;
    const expected = new Uint8ClampedArray(MW * MH * 4);
    const hx = (cx + PX) / 2;
    const hy = (cy - 95 + PY) / 2;
    for (let y = 0, i = 3; y < MH; y++) {
      for (let x = 0; x < MW; x++, i += 4) {
        const a = A[i] / 255;
        const s = S[i] / 255;
        if (live) {
          const X = x * 2 - PX;
          const Y = y * 2 - PY;
          const hd = Math.exp(-((x - hx) ** 2 + (y - hy) ** 2) / 4200);
          const wArm = (1 - ssRef(250, 360, X)) * ssRef(540, 600, Y) * (1 - ssRef(880, 1010, Y));
          const armD = 0.72 + 0.28 * (1 - ssRef(80, 330, X));
          expected[i - 3] = 255 * ((1 - wArm) * Math.min(1, a ** 0.7 * 0.74 + s * 0.16 * hd) + wArm * armD);
        } else {
          expected[i - 3] = 255 * Math.min(1, a ** 0.7 * 0.8 + s * 0.1);
        }
        expected[i - 2] = s * (255 - plateA[i]);
        expected[i - 1] = 255;
        expected[i] = A[i];
      }
    }
    return expected;
  };

  const assertPixelMatch = (actual, expected, label, maxRedTolerance = 0) => {
    assert.equal(actual.length, expected.length);
    let maxRedDiff = 0;
    let redToleranceHits = 0;
    for (let i = 0; i < actual.length; i += 4) {
      const rDiff = Math.abs(actual[i] - expected[i]);
      if (rDiff > maxRedDiff) maxRedDiff = rDiff;
      if (rDiff > 0) redToleranceHits += 1;
      assert.equal(actual[i + 1], expected[i + 1], `${label}: G mismatch at pixel ${i / 4}`);
      assert.equal(actual[i + 2], expected[i + 2], `${label}: B mismatch at pixel ${i / 4}`);
      assert.equal(actual[i + 3], expected[i + 3], `${label}: A mismatch at pixel ${i / 4}`);
    }
    assert.ok(
      maxRedDiff <= maxRedTolerance,
      `${label}: max R channel diff ${maxRedDiff} exceeded tolerance ${maxRedTolerance}`
    );
    if (maxRedTolerance > 0) {
      assert.ok(
        redToleranceHits <= 5,
        `${label}: expected only rare IEEE-754 half-integer rounding hits, got ${redToleranceHits}`
      );
    }
  };

  // Live mode: anchor.cx = 501, anchor.cy = 509 + (motion / 80) * 4 * sin(4 * PI * u)
  const u = 0.125;
  const motion = 80;
  const liveMap = layers.paintChar(u, 0.2, -0.1, 0, motion).map.__getData();
  const dy = (motion / 80) * 4 * Math.sin(4 * Math.PI * u);
  const expectedLive = refCompute(true, 501, 509 + dy);
  assertPixelMatch(liveMap, expectedLive, 'live mode', 0);

  // Static mode (exact 0 diff across all 450,000 pixels)
  layers.setFace({
    title: 'Static',
    rarity: 'SR',
    background: null,
    frame: null,
    character: fakeImg,
    fit: { scale: 1, x: 0, y: 0 },
  });
  const staticMap = layers.paintChar(0, 0, 0, 0, 80).map.__getData();
  const expectedStatic = refCompute(false, 501, 509);
  assertPixelMatch(staticMap, expectedStatic, 'static mode', 0);
});
