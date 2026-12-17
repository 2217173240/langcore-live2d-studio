import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeVisibleRigBounds,
  isHomeView,
  needsSafariBleed,
  sanitizeRenderView,
  stageHome,
} from '../src/stage/stageLayout.ts';

test('demo framing keeps Y-up clip coordinates and clamps pan at the requested zoom', () => {
  const prev = { zoom: 2, panX: 1.5, panY: -0.4 };
  assert.deepEqual(sanitizeRenderView(prev, 1), { zoom: 1, panX: 0, panY: -0.06 });
  assert.deepEqual(sanitizeRenderView(prev, 2, -3, 0.5), { zoom: 2, panX: -2, panY: 0.5 });
  assert.deepEqual(sanitizeRenderView(prev, 99, 55, -60), { zoom: 50, panX: 50, panY: -50 });
  assert.deepEqual(sanitizeRenderView(prev, NaN, Infinity, -Infinity), prev);
  assert.deepEqual(sanitizeRenderView(prev, 0, NaN, -2), { zoom: 0.3, panX: 0.85, panY: -0.85 });
});

test('9:16 rigs keep the same toolbar clearance as 3:4 rigs in portrait', () => {
  const tall = { canvasWidth: 864, canvasHeight: 1536 };
  const regular = { canvasWidth: 864, canvasHeight: 1152 };
  for (const [width, height] of [[320, 568], [375, 812], [390, 844], [430, 932]]) {
    const view = stageHome(width, height, 0, tall);
    const fill = Math.min(1, width / height * tall.canvasHeight / tall.canvasWidth) * view.zoom;
    assert.ok((1 - view.panY - fill) * height / 2 >= 108 - 1e-6);
    assert.ok(view.zoom < stageHome(width, height).zoom);
    assert.deepEqual(stageHome(width, height, 0, regular), stageHome(width, height));
  }
  assert.deepEqual(stageHome(1440, 900, 0, tall), stageHome(1440, 900));
  assert.deepEqual(stageHome(844, 390, 0, tall), stageHome(844, 390));
});

test('refitting recognizes round-trip rounding but preserves manual zoom and pan', () => {
  const home = stageHome(390, 844);
  assert.ok(isHomeView({ ...home, zoom: Number(home.zoom.toFixed(2)) }, home));
  for (const field of ['zoom', 'panX', 'panY']) {
    assert.ok(!isHomeView({ ...home, [field]: home[field] + 0.1 }, home));
  }
});

test('home framing leaves room above the face in portrait, landscape and tablet viewports', () => {
  for (const [width, height] of [
    [320, 568],
    [375, 667],
    [390, 844],
    [844, 390],
    [768, 1024],
    [1024, 768],
  ]) {
    const home = stageHome(width, height);
    const occupied = Math.min(1, width / height / 0.75) * home.zoom;
    assert.ok(occupied <= 0.89);
    const headRoom = ((1 - home.panY - occupied) * height) / 2;
    assert.ok(headRoom >= (width < 568 ? 108 : 56) - 1e-6);
    assert.ok(stageHome(width, height, 1).zoom <= 1.05);
  }
  assert.ok(stageHome(390, 844).zoom > stageHome(844, 390).zoom);
});

test('limit expanded scroll band to mobile Safari, including desktop-mode iPad', () => {
  const safari = 'AppleWebKit/605.1 Version/26.0 Mobile Safari/605.1';
  assert.ok(needsSafariBleed('iPhone ' + safari, 5));
  assert.ok(needsSafariBleed('Macintosh ' + safari, 5));
  assert.equal(needsSafariBleed('Macintosh ' + safari, 0), false);
  assert.equal(needsSafariBleed('iPhone AppleWebKit/605.1 Mobile', 5), false);
  assert.equal(needsSafariBleed('iPhone CriOS/125 ' + safari, 5), false);
  assert.equal(needsSafariBleed('Linux Android Chrome/125 Mobile Safari/537.36', 5), false);
});

test('four actors stay between the desktop panels and inside a portrait stage', () => {
  for (const [w, h] of [
    [320, 568],
    [390, 844],
    [844, 390],
    [1024, 768],
    [1440, 900],
    [1920, 1080],
  ]) {
    const { zoom, panX } = stageHome(w, h, 3);
    const left = ((1 + panX - zoom * 0.84) * w) / 2;
    const right = ((1 + panX + zoom * 0.84) * w) / 2;
    assert.ok(zoom >= 0.3 && zoom <= 0.88);
    assert.ok(left > (w >= 1024 ? 276 : 0) + 0.1 * w * zoom);
    assert.ok(right < w - (w >= 1024 ? 324 : 0) - 0.1 * w * zoom);
  }
});

test('computeVisibleRigBounds ignores hidden and zero-opacity parts and returns null when empty', () => {
  assert.equal(computeVisibleRigBounds(null), null);
  assert.equal(computeVisibleRigBounds({ canvasWidth: 864, canvasHeight: 1152 }), null);
  assert.equal(computeVisibleRigBounds({ canvasWidth: 864, canvasHeight: 1152, parts: [] }), null);
  assert.equal(
    computeVisibleRigBounds({
      canvasWidth: 864,
      canvasHeight: 1152,
      parts: [
        { visible: false, opacity: 1, bounds: { x: 0, y: 0, w: 864, h: 1152 } },
        { visible: true, opacity: 0, bounds: { x: 0, y: 0, w: 864, h: 1152 } },
      ],
    }),
    null
  );

  const b = computeVisibleRigBounds({
    canvasWidth: 1000,
    canvasHeight: 1000,
    parts: [
      { visible: true, opacity: 1, bounds: { x: 200, y: 100, w: 400, h: 500 } },
      { visible: false, opacity: 1, bounds: { x: 0, y: 0, w: 1000, h: 1000 } },
      { visible: true, opacity: 0.5, bounds: { x: 500, y: 400, w: 300, h: 400 } },
    ],
  });
  assert.deepEqual(b, {
    minX: 0.2,
    minY: 0.1,
    maxX: 0.8,
    maxY: 0.8,
    widthRatio: 0.6,
    heightRatio: 0.7,
    centerX: 0.5,
    centerY: 0.45,
  });
});

test('adaptive solo stageHome keeps standard full-body rigs bit-identical on desktop', () => {
  const standardFullBody = {
    canvasWidth: 864,
    canvasHeight: 1152,
    parts: [
      { visible: true, opacity: 1, bounds: { x: 1, y: 31, w: 862, h: 1121 } },
    ],
  };
  for (const [w, h] of [[1280, 800], [1440, 900], [1920, 1080]]) {
    assert.deepEqual(stageHome(w, h, 0, standardFullBody), {
      zoom: 0.88,
      panX: 0,
      panY: -0.06,
    });
  }
});

test('adaptive solo stageHome fits wide-dress characters inside desktop side-panel clearance', () => {
  const wideDress = {
    canvasWidth: 1536,
    canvasHeight: 1152,
    parts: [
      { visible: true, opacity: 1, bounds: { x: 30, y: 46, w: 1476, h: 1080 } },
    ],
  };
  const view = stageHome(1440, 900, 0, wideDress);
  assert.ok(view.zoom < 0.88, `expected wide dress to zoom out below 0.88, got ${view.zoom}`);
  const actualAspect = wideDress.canvasWidth / wideDress.canvasHeight;
  const sx = actualAspect / (1440 / 900);
  const bounds = computeVisibleRigBounds(wideDress);
  const renderedWidthPx = bounds.widthRatio * sx * view.zoom * 1440;
  assert.ok(
    renderedWidthPx <= 1440 - 600 + 1e-6,
    `expected wide dress width ${renderedWidthPx.toFixed(1)}px <= 840px`
  );
});

test('adaptive solo stageHome preserves top toolbar clearance for tall-crown characters', () => {
  const tallCrown = {
    canvasWidth: 864,
    canvasHeight: 1152,
    parts: [
      { visible: true, opacity: 1, bounds: { x: 140, y: -92, w: 584, h: 1228 } },
    ],
  };
  const view = stageHome(1440, 900, 0, tallCrown);
  const bounds = computeVisibleRigBounds(tallCrown);
  const topPx = (0.5 + (bounds.minY - 0.5) * view.zoom - view.panY * 0.5) * 900;
  const botPx = (0.5 + (bounds.maxY - 0.5) * view.zoom - view.panY * 0.5) * 900;
  assert.ok(topPx >= 64 - 1e-6, `expected tall crown top ${topPx.toFixed(1)}px >= 64px`);
  assert.ok(botPx <= 900 * 0.975 + 1e-6, `expected tall crown bottom ${botPx.toFixed(1)}px within safe margin`);
  assert.ok(view.zoom < 0.88 || view.panY < -0.06);
});

test('adaptive solo stageHome boosts and centers compact and vertically offset chibi characters', () => {
  const chibi = {
    canvasWidth: 864,
    canvasHeight: 1152,
    parts: [
      { visible: true, opacity: 1, bounds: { x: 216, y: 432, w: 432, h: 576 } },
    ],
  };
  const view = stageHome(1440, 900, 0, chibi);
  const bounds = computeVisibleRigBounds(chibi);
  assert.ok(view.zoom > 0.88, `expected compact chibi zoom > 0.88, got ${view.zoom}`);
  assert.ok(view.panY > -0.06, `expected low-sitting chibi panY > -0.06, got ${view.panY}`);
  const centerY = 0.5 + (bounds.centerY - 0.5) * view.zoom - view.panY * 0.5;
  assert.ok(Math.abs(centerY - 0.53) < 0.05, `expected centered chibi around 0.53, got ${centerY}`);
});
