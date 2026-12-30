import test from 'node:test';
import assert from 'node:assert/strict';
import { launchPet } from './helpers/petWindow.mjs';
import {
  beginPetInteractiveResize,
  computeNormalizedContactUv,
  createPetHitTestCache,
  createPetResizeDeferState,
  evaluatePetHitTest,
  invalidatePetHitTestCache,
  normalizePetWheelDeltaY,
  notePetViewportResize,
  PET_DRAG_THRESHOLD_PX,
  resetPetResizeDeferState,
  resolvePetRenderSizeOverride,
  shouldStartPetDrag,
} from '../src/bridge/petPerformance.ts';

test('pet drag starts at six CSS pixels of radial travel from the original press', () => {
  assert.equal(PET_DRAG_THRESHOLD_PX, 6);
  assert.equal(shouldStartPetDrag(17, 24, 17, 24), false);
  assert.equal(shouldStartPetDrag(17, 24, 21, 20), false);
  assert.equal(shouldStartPetDrag(17, 24, 11, 24), true);
  assert.equal(shouldStartPetDrag(17, 24, 12, 28), true);
  assert.equal(shouldStartPetDrag(17, 24, 20, 28, 5), true);
});

test('contact UV uses the CSS canvas rectangle and clamps captured releases at either edge', () => {
  const rect = { left: -40, top: 12, width: 320, height: 480 };
  assert.deepEqual(computeNormalizedContactUv(40, 372, rect), [0.25, 0.75]);
  assert.deepEqual(computeNormalizedContactUv(-41, 493, rect), [0, 1]);
  assert.deepEqual(computeNormalizedContactUv(281, 11, rect), [1, 0]);
  for (const bad of [null, { width: 0 }, { height: -1 }, { left: NaN }, { top: Infinity }, { width: Infinity }]) {
    assert.equal(computeNormalizedContactUv(10, 20, bad && { ...rect, ...bad }), null);
  }
  assert.equal(computeNormalizedContactUv(NaN, 2, rect), null);
});

test('pet wheel converts fractional pixels, lines and pages to signed CSS pixels', () => {
  assert.equal(normalizePetWheelDeltaY(1.25, 0, 460), 1.25);
  assert.equal(normalizePetWheelDeltaY(-2.5, 1, 460), -40);
  assert.equal(normalizePetWheelDeltaY(1, 1, 460), 16);
  assert.equal(normalizePetWheelDeltaY(-1, 2, 460), -460);
  assert.equal(normalizePetWheelDeltaY(0, 2, 460), 0);
});

test('resting on the pet reuses a recent hit and moving schedules a retry at the latest pixel', () => {
  const cache = createPetHitTestCache();
  const probes = [];
  const probe = (x, y) => {
    probes.push([x, y]);
    return x === 100 || x === 110;
  };
  const hit = (x, y, time) => evaluatePetHitTest(cache, x, y, time, probe);
  assert.equal(hit(100, 120, 1000).opaque, true);
  assert.equal(hit(101, 121, 1100).opaque, true);
  assert.equal(hit(101, 121, 1250).opaque, false);
  const moving = hit(110, 121, 1260);
  assert.equal(moving.opaque, false);
  assert.equal(moving.throttled, true);
  assert.ok(moving.retryAfterMs > 0 && moving.retryAfterMs < 100);
  const retry = hit(110, 121, 1260 + moving.retryAfterMs);
  assert.equal(retry.opaque, true);
  assert.equal(retry.throttled, false);
  assert.deepEqual(probes, [[100, 120], [101, 121], [110, 121]]);
});

test('wheel drift reuses a hover hit, while clicks, clock reversal and invalidation probe again', () => {
  const cache = createPetHitTestCache();
  let opaque = true;
  const hit = (x, time, opts) => evaluatePetHitTest(cache, x, 60, time, () => opaque, opts).opaque;
  assert.equal(hit(50, 500), true);
  opaque = false;
  assert.equal(hit(55, 580, { wheel: true }), true);
  assert.equal(hit(55, 590, { force: true }), false);
  opaque = true;
  assert.equal(hit(55, 500), true);
  invalidatePetHitTestCache(cache);
  opaque = false;
  assert.equal(hit(55, 595), false);
});

test('resize deferral freezes backing size during active resize and releases after settle window', () => {
  const state = createPetResizeDeferState();
  assert.equal(resolvePetRenderSizeOverride(state, 1000), undefined);

  // Zero/invalid dimensions do not lock
  notePetViewportResize(state, 0, 460, 1000);
  assert.equal(resolvePetRenderSizeOverride(state, 1010), undefined);

  // First valid resize locks current backing dimensions
  notePetViewportResize(state, 680, 920, 1000);
  assert.deepEqual(resolvePetRenderSizeOverride(state, 1050), { width: 680, height: 920 });

  // Subsequent resize extends settle deadline without mutating the locked size
  notePetViewportResize(state, 740, 1000, 1100);
  assert.deepEqual(
    resolvePetRenderSizeOverride(state, 1220),
    { width: 680, height: 920 }
  );

  // Once settled, override clears so the renderer rebuilds at full DPR resolution
  assert.equal(resolvePetRenderSizeOverride(state, 1300), undefined);
  assert.equal(resolvePetRenderSizeOverride(state, 1500), undefined);

  // Explicit reset clears active lock immediately
  notePetViewportResize(state, 500, 700, 2000);
  resetPetResizeDeferState(state);
  assert.equal(resolvePetRenderSizeOverride(state, 2010), undefined);

  // Interactive corner-drag resize stays pinned past settle window and releases immediately on end
  beginPetInteractiveResize(state, 680, 920);
  notePetViewportResize(state, 900, 1200, 3000);
  assert.deepEqual(resolvePetRenderSizeOverride(state, 99999), { width: 680, height: 920 });
  resetPetResizeDeferState(state);
  assert.equal(resolvePetRenderSizeOverride(state, 100000), undefined);

  // Proportional Web viewport resize stays locked; non-proportional aspect change releases immediately
  notePetViewportResize(state, 800, 600, 4000, { viewportWidth: 1000, viewportHeight: 750 });
  assert.deepEqual(resolvePetRenderSizeOverride(state, 4050), { width: 800, height: 600 });
  notePetViewportResize(state, 800, 600, 4060, { viewportWidth: 1280, viewportHeight: 750 });
  assert.equal(resolvePetRenderSizeOverride(state, 4070), undefined);
});

test('a resting cursor is rechecked after the cached hit expires, except outside and when locked', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let ctrlPressed = false;
  const { win, api, cursor, switches } = await launchPet(t, {
    platform: 'linux',
    savedBounds: { x: 100, y: 100, width: 340, height: 460 },
    platformInput: { hasControlPolling: true, isControlPressed: () => ctrlPressed },
  });
  const cache = createPetHitTestCache();
  let opaque = true;
  const hits = [];
  let elapsed = 0;
  const advance = ms => {
    for (let i = 0; i < ms; i++) {
      elapsed++;
      t.mock.timers.tick(1);
    }
  };
  api.onCursorTick(({ local, ctrlPressed }) => {
    const hit = local.insideBounds && evaluatePetHitTest(cache, local.x, local.y, elapsed, () => opaque).opaque;
    hits.push({ hit, ctrlPressed });
  });
  win.emit('ready-to-show');
  advance(80);
  assert.deepEqual(hits, [{ hit: true, ctrlPressed: false }]);
  opaque = false;
  advance(300);
  assert.deepEqual(hits.slice(1), [{ hit: false, ctrlPressed: false }]);
  cursor.x = 900;
  advance(1000);
  assert.equal(hits.length, 3);
  cursor.x = 210;
  cursor.y = 205;
  advance(50);
  assert.equal(hits.length, 4);
  ctrlPressed = true;
  advance(50);
  assert.deepEqual(hits.at(-1), { hit: false, ctrlPressed: true });

  api.startDrag();
  cursor.x += 30;
  cursor.y += 30;
  advance(100);
  assert.deepEqual(win.getBounds(), { x: 130, y: 130, width: 340, height: 460 });
  assert.equal(hits.length, 5);
  api.endDrag();
  advance(50);
  assert.equal(hits.length, 6);
  api.setClickThroughLocked(true);
  advance(50);
  assert.equal(hits.length, 7);
  ctrlPressed = false;
  advance(1000);
  assert.equal(hits.length, 8);
  ctrlPressed = true;
  advance(350);
  assert.equal(hits.length, 10);
  assert.ok(switches.includes('disable-renderer-backgrounding'));
  assert.ok(switches.includes('disable-backgrounding-occluded-windows'));
  assert.ok(!switches.includes('disable-background-timer-throttling'));
});

test('Win32 drag uses physical cursor deltas and updates the shape on drop without resizing', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const moves = [];
  let position = [1000, 1200];
  const { win, api, events } = await launchPet(t, {
    platform: 'win32',
    platformInput: {
      hasLeftMousePolling: true,
      isLeftMousePressed: () => true,
      win32Api: {
        readPhysicalCursor(out) {
          [out[0], out[1]] = position;
          return true;
        },
        getPhysicalWindowOrigin: () => ({ x: 400, y: 500 }),
        moveWindowPhysical(hwnd, x, y) { moves.push({ hwnd, x, y }); return true; },
      },
    },
  });
  const start = win.getBounds();
  api.startDrag();
  position = [1045, 1180];
  t.mock.timers.tick(4);
  assert.deepEqual(moves, [{ hwnd: 0x9988n, x: 445, y: 480 }]);
  assert.deepEqual(win.getBounds(), start);
  events.length = 0;
  api.endDrag();
  assert.deepEqual(events, ['shape']);
  position = [1300, 1220];
  t.mock.timers.tick(100);
  assert.equal(moves.length, 1);
});
