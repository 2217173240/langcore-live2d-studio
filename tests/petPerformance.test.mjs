import test from 'node:test';
import assert from 'node:assert/strict';
import { launchPet } from './helpers/petWindow.mjs';
import { readFileSync } from 'node:fs';
import {
  beginPetInteractiveResize,
  createPetHitTestCache,
  createPetResizeDeferState,
  endPetInteractiveResize,
  evaluatePetHitTest,
  evaluatePetHitTestDetailed,
  HIT_TEST_MOVE_THROTTLE_MS,
  HIT_TEST_STATIONARY_TTL_MS,
  HIT_TEST_WHEEL_MOVE_EPSILON_PX,
  HIT_TEST_WHEEL_THROTTLE_MS,
  HIT_TEST_WHEEL_TTL_MS,
  invalidatePetHitTestCache,
  notePetViewportResize,
  RESIZE_REBUILD_SETTLE_MS,
  resetPetResizeDeferState,
  resolvePetRenderSizeOverride,
} from '../src/bridge/petPerformance.ts';

test('hit-test cache reuses stationary result until TTL and throttles moving probes', () => {
  const cache = createPetHitTestCache();
  let probes = 0;
  let nextResult = true;
  const probe = () => {
    probes += 1;
    return nextResult;
  };

  // Initial probe
  assert.equal(evaluatePetHitTest(cache, 100, 120, 1000, probe), true);
  assert.equal(probes, 1);

  // Stationary (< 2px) within TTL reuses cached result without probing
  nextResult = false;
  assert.equal(
    evaluatePetHitTest(cache, 101, 121, 1000 + HIT_TEST_STATIONARY_TTL_MS - 1, probe),
    true
  );
  assert.equal(probes, 1);

  // Stationary after TTL re-probes
  assert.equal(
    evaluatePetHitTest(cache, 101, 121, 1000 + HIT_TEST_STATIONARY_TTL_MS, probe),
    false
  );
  assert.equal(probes, 2);

  // Moving (>= 2px) within throttle window reuses cached result and signals trailing retry
  nextResult = true;
  const t2 = 1000 + HIT_TEST_STATIONARY_TTL_MS;
  const throttledEval = evaluatePetHitTestDetailed(
    cache,
    110,
    121,
    t2 + HIT_TEST_MOVE_THROTTLE_MS - 10,
    probe
  );
  assert.equal(throttledEval.opaque, false);
  assert.equal(throttledEval.throttled, true);
  assert.ok(throttledEval.retryAfterMs >= 10);
  assert.equal(probes, 2);

  // Moving after throttle window re-probes without throttled flag
  const freshEval = evaluatePetHitTestDetailed(
    cache,
    110,
    121,
    t2 + HIT_TEST_MOVE_THROTTLE_MS,
    probe
  );
  assert.equal(freshEval.opaque, true);
  assert.equal(freshEval.throttled, false);
  assert.equal(probes, 3);
});

test('hit-test force and invalidation bypass cache; wheel options reuse recent hover hit', () => {
  const cache = createPetHitTestCache();
  let probes = 0;
  let nextResult = true;
  const probe = () => {
    probes += 1;
    return nextResult;
  };

  assert.equal(evaluatePetHitTest(cache, 50, 60, 500, probe), true);
  assert.equal(probes, 1);

  // Wheel event shortly after hover with slight cursor drift reuses cached hit
  nextResult = false;
  assert.equal(
    evaluatePetHitTest(cache, 55, 64, 580, probe, {
      moveEpsilonPx: HIT_TEST_WHEEL_MOVE_EPSILON_PX,
      moveThrottleMs: HIT_TEST_WHEEL_THROTTLE_MS,
      stationaryTtlMs: HIT_TEST_WHEEL_TTL_MS,
    }),
    true
  );
  assert.equal(probes, 1);

  // Force (e.g. pointerdown/contextmenu) probes immediately and refreshes cache
  assert.equal(evaluatePetHitTest(cache, 55, 64, 590, probe, { force: true }), false);
  assert.equal(probes, 2);

  // Non-monotonic / rolled-back timestamp (nowMs < checkedAtMs) bypasses stale cache safely
  nextResult = true;
  const rollbackEval = evaluatePetHitTestDetailed(cache, 55, 64, 500, probe);
  assert.equal(rollbackEval.opaque, true);
  assert.equal(rollbackEval.throttled, false);
  assert.equal(probes, 3);

  // Invalidation forces next non-forced check to probe
  invalidatePetHitTestCache(cache);
  nextResult = false;
  assert.equal(evaluatePetHitTest(cache, 55, 64, 595, probe), false);
  assert.equal(probes, 4);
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
    resolvePetRenderSizeOverride(state, 1100 + RESIZE_REBUILD_SETTLE_MS - 1),
    { width: 680, height: 920 }
  );

  // Once settled, override clears so the renderer rebuilds at full DPR resolution
  assert.equal(resolvePetRenderSizeOverride(state, 1100 + RESIZE_REBUILD_SETTLE_MS), undefined);
  assert.equal(resolvePetRenderSizeOverride(state, 1500), undefined);

  // Explicit reset clears active lock immediately
  notePetViewportResize(state, 500, 700, 2000);
  resetPetResizeDeferState(state);
  assert.equal(resolvePetRenderSizeOverride(state, 2010), undefined);

  // Interactive corner-drag resize stays pinned past settle window and releases immediately on end
  beginPetInteractiveResize(state, 680, 920);
  notePetViewportResize(state, 900, 1200, 3000);
  assert.deepEqual(resolvePetRenderSizeOverride(state, 99999), { width: 680, height: 920 });
  endPetInteractiveResize(state);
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
    const hit = local.insideBounds && evaluatePetHitTest(cache, local.x, local.y, elapsed, () => opaque);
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

test('PetApp and main stage render loop wire trailing-timer cleanup and multi-actor aspect guards', () => {
  const petApp = readFileSync(new URL('../src/PetApp.tsx', import.meta.url), 'utf8');
  const mainLoop = readFileSync(
    new URL('../src/hooks/useMainStageRenderLoop.ts', import.meta.url),
    'utf8'
  );

  // lock-changed and visibility-changed must clear pending trailing hit timer and invalidate cache
  assert.match(
    petApp,
    /action\.type === 'lock-changed'[\s\S]{0,180}clearTrailingHitTimer\(\);\s*invalidatePetHitTestCache\(hitTestCacheRef\.current\);/
  );
  assert.match(
    petApp,
    /action\.type === 'visibility-changed'[\s\S]{0,200}clearTrailingHitTimer\(\);\s*invalidatePetHitTestCache\(hitTestCacheRef\.current\);/
  );
  assert.match(petApp, /if \(!renderingRef\.current\) return;/);

  // castActive must not pass sizeOverride to main actor while guest canvases resize immediately
  assert.match(
    mainLoop,
    /else if \(castActive\) \{\s*\/\/[^\n]*\s*rendererRef\.current\?\.render\(\s*finalParams,\s*applyActorView\(effectiveOpts,\s*cast\.main,\s*stageScratch\.mainView\)\s*\);/
  );
});
