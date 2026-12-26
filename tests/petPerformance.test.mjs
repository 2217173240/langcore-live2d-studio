import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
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

test('pet-main cursor polling deduplicates stationary ticks and pauses during drag', () => {
  const mainUrl = new URL('../electron/pet-main.cjs', import.meta.url);
  const require = createRequire(mainUrl);
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const ticks = [];
  const switches = [];
  const setBoundsCalls = [];
  let displayQueries = 0;
  let cursorPoint = { x: 200, y: 200 };
  let ctrlPressed = false;
  let bounds = { x: 100, y: 100, width: 340, height: 460 };
  const intervals = new Map();
  let nextIntervalId = 1;

  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    setWindowOpenHandler() {},
    getBackgroundThrottling: () => false,
    setBackgroundThrottling() {},
    send(channel, payload) {
      if (channel === 'pet:cursor-tick') ticks.push(payload);
    },
  });

  class BrowserWindow extends EventEmitter {
    webContents = contents;
    isDestroyed() { return false; }
    isVisible() { return true; }
    getBounds() { return { ...bounds }; }
    setBounds(next) {
      setBoundsCalls.push({ ...next });
      bounds = { ...next };
    }
    setShape() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    loadURL() {}
    hide() {}
    showInactive() {}
  }

  const electron = {
    ipcMain,
    BrowserWindow,
    app: {
      on() {},
      getPath: () => '.',
      requestSingleInstanceLock: () => true,
      whenReady: () => ({ then() {} }),
      commandLine: { appendSwitch: (name) => switches.push(name) },
    },
    Menu: { setApplicationMenu() {}, buildFromTemplate: () => ({ popup() {} }) },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getCursorScreenPoint: () => ({ ...cursorPoint }),
      getDisplayNearestPoint: () => {
        displayQueries += 1;
        return { bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
      },
    },
  };

  const context = {
    __dirname: '.',
    process: { argv: [], platform: 'linux' },
    setTimeout,
    clearTimeout,
    setInterval(fn, ms) {
      const id = nextIntervalId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    require(id) {
      if (id === 'electron') return electron;
      if (id === 'node:fs') return { readFileSync: () => 'null' };
      if (id === './petInput.cjs') {
        return {
          ...require(id),
          createPlatformInput: () => ({
            hasControlPolling: true,
            hasLeftMousePolling: false,
            isControlPressed: () => ctrlPressed,
            isLeftMousePressed: () => false,
            win32Api: null,
            dispose() {},
          }),
        };
      }
      return require(id);
    },
  };

  runInNewContext(readFileSync(mainUrl, 'utf8'), context);
  context.setupIpc();
  context.createPetWindow();
  context.startCursorPolling();

  const runCursorTick = () => {
    for (const entry of intervals.values()) {
      if (entry.ms === 33) entry.fn();
    }
  };

  // First tick emits; repeated identical ticks are deduplicated
  runCursorTick();
  runCursorTick();
  runCursorTick();
  assert.equal(ticks.length, 1);
  assert.equal(displayQueries, 1);

  // A resting cursor over the pet is re-checked periodically, because the model keeps animating
  const pollsPerRecheck = 8;
  for (let i = 0; i < pollsPerRecheck - 3; i += 1) runCursorTick();
  assert.equal(ticks.length, 1);
  runCursorTick();
  assert.equal(ticks.length, 2);
  assert.ok(pollsPerRecheck * 33 > HIT_TEST_STATIONARY_TTL_MS, 'recheck must outlive the cached hit');

  // Outside the window there is nothing to hit-test, so a resting cursor stays silent
  cursorPoint = { x: 900, y: 900 };
  runCursorTick();
  for (let i = 0; i < pollsPerRecheck * 3; i += 1) runCursorTick();
  assert.equal(ticks.length, 3);
  ticks.length = 1;
  displayQueries = 1;

  // Cursor movement emits a new tick
  cursorPoint = { x: 210, y: 205 };
  runCursorTick();
  runCursorTick();
  assert.equal(ticks.length, 2);
  assert.equal(displayQueries, 2);

  // Ctrl state change emits immediately even when cursor is stationary
  ctrlPressed = true;
  runCursorTick();
  assert.equal(ticks.length, 3);
  assert.equal(ticks[2].ctrlPressed, true);

  // Active drag suppresses cursor-tick IPC, locks original size via setBounds on fallback, and resumes cleanly
  ipcMain.emit('pet:drag-start', { sender: contents });
  cursorPoint = { x: 240, y: 235 };
  for (const entry of intervals.values()) {
    if (entry.ms === 16) entry.fn();
  }
  assert.equal(setBoundsCalls.length, 1);
  assert.deepEqual(setBoundsCalls[0], { x: 130, y: 130, width: 340, height: 460 });
  runCursorTick();
  assert.equal(ticks.length, 3);
  ipcMain.emit('pet:drag-end', { sender: contents });
  runCursorTick();
  assert.equal(ticks.length, 4);

  // Toggling click-through lock invalidates cache so stationary cursor re-syncs
  ipcMain.emit('pet:set-locked', { sender: contents }, true);
  runCursorTick();
  assert.equal(ticks.length, 5);

  // Locked: silent without Ctrl; with Ctrl held the unlock target is re-checked while resting
  ctrlPressed = false;
  runCursorTick();
  assert.equal(ticks.length, 6);
  for (let i = 0; i < pollsPerRecheck * 3; i += 1) runCursorTick();
  assert.equal(ticks.length, 6);
  ctrlPressed = true;
  runCursorTick();
  assert.equal(ticks.length, 7);
  for (let i = 0; i < pollsPerRecheck; i += 1) runCursorTick();
  assert.equal(ticks.length, 8);

  // Foreground scheduling switches are applied on startup
  assert.ok(switches.includes('disable-renderer-backgrounding'));
  assert.ok(switches.includes('disable-backgrounding-occluded-windows'));
  // Process-wide, so it would keep the hidden pet's timers at full rate as well
  assert.ok(!switches.includes('disable-background-timer-throttling'));
});

test('pet-main uses Win32 physical SWP_NOSIZE 4ms drag path when win32Api is available', () => {
  const mainUrl = new URL('../electron/pet-main.cjs', import.meta.url);
  const require = createRequire(mainUrl);
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const physMoves = [];
  let setBoundsCalls = 0;
  let setShapeCalls = 0;
  let physCursor = { x: 1000, y: 1200 };
  const intervals = new Map();
  let nextIntervalId = 1;

  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    setWindowOpenHandler() {},
    getBackgroundThrottling: () => false,
    setBackgroundThrottling() {},
    send() {},
  });

  class BrowserWindow extends EventEmitter {
    webContents = contents;
    isDestroyed() { return false; }
    isVisible() { return true; }
    getNativeWindowHandle() {
      const b = Buffer.alloc(8);
      b.writeBigUInt64LE(0x9988n, 0);
      return b;
    }
    getBounds() { return { x: 100, y: 200, width: 340, height: 460 }; }
    setBounds() { setBoundsCalls += 1; }
    setShape() { setShapeCalls += 1; }
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    loadURL() {}
    hide() {}
    showInactive() {}
  }

  const electron = {
    ipcMain,
    BrowserWindow,
    app: {
      on() {},
      getPath: () => '.',
      requestSingleInstanceLock: () => true,
      whenReady: () => ({ then() {} }),
    },
    Menu: { setApplicationMenu() {}, buildFromTemplate: () => ({ popup() {} }) },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getCursorScreenPoint: () => ({ x: 500, y: 600 }),
    },
  };

  const context = {
    __dirname: '.',
    process: { argv: [], platform: 'win32' },
    Buffer,
    setTimeout,
    clearTimeout,
    setInterval(fn, ms) {
      const id = nextIntervalId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    require(id) {
      if (id === 'electron') return electron;
      if (id === 'node:fs') return { readFileSync: () => 'null' };
      if (id === './petInput.cjs') {
        return {
          ...require(id),
          createPlatformInput: () => ({
            hasControlPolling: true,
            hasLeftMousePolling: true,
            isControlPressed: () => false,
            isLeftMousePressed: () => true,
            win32Api: {
              GetWindowLongW: () => 0x80000000,
              SetWindowLongW: () => 0,
              DwmSetWindowAttribute: () => 0,
              SetWindowPos: () => 1,
              readPhysicalCursor(out) {
                out[0] = physCursor.x;
                out[1] = physCursor.y;
                return true;
              },
              getPhysicalWindowOrigin: () => ({ x: 400, y: 500 }),
              moveWindowPhysical(hwnd, x, y) {
                physMoves.push({ hwnd, x, y });
                return true;
              },
            },
            dispose() {},
          }),
        };
      }
      return require(id);
    },
  };

  runInNewContext(readFileSync(mainUrl, 'utf8'), context);
  context.setupIpc();
  context.createPetWindow();

  ipcMain.emit('pet:drag-start', { sender: contents });
  physCursor = { x: 1045, y: 1180 };
  for (const entry of intervals.values()) {
    if (entry.ms === 4) entry.fn();
  }
  assert.equal(physMoves.length, 1);
  assert.deepEqual(physMoves[0], { hwnd: 0x9988n, x: 445, y: 480 });
  assert.equal(setBoundsCalls, 0);
  const shapeBeforeDrop = setShapeCalls;
  ipcMain.emit('pet:drag-end', { sender: contents });
  assert.equal(setShapeCalls, shapeBeforeDrop + 1);
});

test('hit-test cache re-probes a resting cursor at the pet-main recheck interval', () => {
  const cache = createPetHitTestCache();
  const pollMs = 33;
  const recheckMs = 8 * pollMs;
  let opaque = true;
  let seen = evaluatePetHitTest(cache, 100, 100, 0, () => opaque);
  opaque = false;
  for (let t = recheckMs; t <= recheckMs * 2; t += recheckMs) {
    seen = evaluatePetHitTest(cache, 100, 100, t, () => opaque);
  }
  assert.equal(seen, false);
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
