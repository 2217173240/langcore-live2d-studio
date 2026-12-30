import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createPetBridgeCore } from '../server/petBridgeCore.ts';
import { HostRenderFrame } from '../src/hooks/renderLoopCore.ts';
import { PET_AUTO_EXPRESSION_STORAGE_KEY } from '../src/engine/petAutoExpression.ts';
import { browserTest } from './helpers/browser.mjs';
import { launchPet } from './helpers/petWindow.mjs';

// Load the main process up to the Electron ready event, without creating a tray
// or asking macOS for real device access in a test run.
function loadMain(platform, systemPreferences) {
  const main = new URL('../electron/pet-main.cjs', import.meta.url);
  const require = createRequire(main);
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => true,
    whenReady: () => new Promise(() => {}),
  });
  const defaultSession = {
    setPermissionCheckHandler(handler) { this.check = handler; },
    setPermissionRequestHandler(handler) { this.request = handler; },
  };
  const context = {
    process: { platform, argv: [] },
    require: id => id === 'electron' ? { app, session: { defaultSession }, systemPreferences } : require(id),
  };
  runInNewContext(readFileSync(main, 'utf8'), context);
  context.setupMediaPermissions();
  return { ...defaultSession, sample: context.samplePhysicalInput };
}

test('the 4 DIP threshold and the last physical input determine the exact 400 ms quiet period', () => {
  const { sample } = loadMain('linux');
  const cursor = { x: -10, y: 50 };
  assert.equal(sample(1000, 0, null, cursor, false).busy, false);
  assert.equal(sample(1010, 0, cursor, { x: -7, y: 52 }, false).busy, false);
  const moved = sample(1020, 0, cursor, { x: -10, y: 54 }, false);
  assert.equal(moved.timestamp, 1020);
  assert.equal(moved.busy, true);
  const held = sample(1300, moved.timestamp, cursor, cursor, true);
  assert.equal(held.timestamp, 1300);
  assert.equal(sample(1699, held.timestamp, cursor, cursor, false).busy, true);
  assert.equal(sample(1700, held.timestamp, cursor, cursor, false).busy, false);
});

test('cursor polling publishes both busy edges through preload even when hit tests are idle', { timeout: 5000 }, async t => {
  const { api, win, cursor, ignored } = await launchPet(t);
  win.emit('ready-to-show');
  const initial = await api.getWindowGeometry();
  const frame = new HostRenderFrame();
  frame.updateGeometry(initial);
  const revision = frame.getViewRevision();
  const focus = () => frame.setFocusPoint({ space: 'client-css', x: 200, y: 100, viewRevision: revision });
  focus();
  const passthrough = [...ignored];
  const changes = [];
  const finished = Promise.withResolvers();
  const stop = api.onWindowGeometryChanged(geometry => {
    changes.push(geometry);
    frame.updateGeometry(geometry);
    if (geometry.userBusy) focus();
    else finished.resolve();
  });
  t.after(stop);
  const firstTick = Promise.withResolvers();
  const unsubscribe = api.onCursorTick(firstTick.resolve);
  await firstTick.promise;
  unsubscribe();
  cursor.x += 4;
  await finished.promise;
  assert.deepEqual(changes.map(g => g.userBusy), [true, false]);
  assert.ok(changes[0].lastPhysicalInputAt > 0);
  assert.ok(Date.now() - changes[0].lastPhysicalInputAt >= 400);
  assert.ok(changes.every(g => g.viewRevision === initial.viewRevision));
  assert.equal(frame.getViewRevision(), revision);
  assert.equal(frame.resolveFocus(performance.now(), null, 400, 600), false);
  focus();
  assert.equal(frame.resolveFocus(performance.now(), null, 400, 600), true);
  assert.deepEqual(ignored, passthrough);
});

test('Ctrl outside the Pet yields gaze without arming click-through unlock', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let held = false;
  const { api, win, cursor, ignored } = await launchPet(t, {
    platformInput: { hasControlPolling: true, isControlPressed: () => held },
  });
  cursor.x = -3000;
  win.emit('ready-to-show');
  api.setClickThroughLocked(true);
  const passthrough = [...ignored];
  t.mock.timers.tick(33);
  held = true;
  t.mock.timers.tick(33);
  assert.equal((await api.getWindowGeometry()).userBusy, true);
  assert.deepEqual(ignored, passthrough);
});

for (const gesture of ['startDrag', 'startResize', 'wheelZoom']) {
  test(gesture + ' yields immediately before any cursor poll', async t => {
    const { api, win } = await launchPet(t);
    win.emit('ready-to-show');
    const before = await api.getWindowGeometry();
    const changes = [];
    const stop = api.onWindowGeometryChanged(g => changes.push(g));
    api[gesture](100);
    stop();
    assert.equal(changes.length, 1);
    assert.equal(changes[0].userBusy, true);
    assert.equal(changes[0].viewRevision, before.viewRevision);
    assert.ok(changes[0].lastPhysicalInputAt > before.lastPhysicalInputAt);
  });
}

test('display identity and visibility invalidate the native view without moving the Pet', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { api, win, screen } = await launchPet(t);
  const workArea = screen.getPrimaryDisplay().workArea;
  let id = 0;
  screen.getDisplayMatching = () => ({ id, bounds: workArea, workArea, scaleFactor: 2 });
  win.emit('ready-to-show');
  const before = await api.getWindowGeometry();
  assert.equal(before.activeWindowId, '0');
  assert.equal(before.scaleFactor, 2);
  assert.deepEqual(before.displayBoundsDip, workArea);
  const changes = [];
  const stop = api.onWindowGeometryChanged(g => changes.push(g));
  id = 23;
  t.mock.timers.tick(66);
  win.hide();
  win.showInactive();
  stop();
  assert.equal(changes.length, 3);
  for (const [index, geometry] of changes.entries()) {
    assert.equal(geometry.viewRevision, before.viewRevision + index + 1);
    assert.equal(geometry.activeWindowId, '23');
    assert.deepEqual(geometry.boundsDip, before.boundsDip);
  }
});

test('local microphone requests settle once across TCC grants, denials, errors and unsupported platforms', async () => {
  const url = 'http://127.0.0.1:5179';
  const wc = { getURL: () => url, isDestroyed: () => false };
  let status = 'not-determined';
  const prompts = [];
  const preferences = {
    getMediaAccessStatus: device => { assert.equal(device, 'microphone'); return status; },
    async askForMediaAccess(device) { prompts.push(device); return true; },
  };
  const { request, check } = loadMain('darwin', preferences);
  async function verify(handler, permission, expected, source = wc, mediaTypes) {
    const results = [];
    await handler(source, permission, result => results.push(result), { mediaTypes });
    assert.deepEqual(results, [expected]);
  }
  assert.equal(check(wc, 'audioCapture', url), true);
  await verify(request, 'media', false, { ...wc, getURL: () => 'https://example.org' });
  await verify(request, 'geolocation', false);
  await verify(request, 'media', true, wc, ['video']);
  await verify(loadMain('linux', preferences).request, 'media', true);
  await verify(loadMain('darwin').request, 'audioCapture', true);
  assert.deepEqual(prompts, []);
  await verify(request, 'media', true, wc, ['audio']);
  assert.deepEqual(prompts, ['microphone']);
  status = 'granted';
  await verify(request, 'audioCapture', true);
  status = 'denied';
  await verify(request, 'audioCapture', false);
  assert.equal(prompts.length, 1);
  status = 'not-determined';
  preferences.askForMediaAccess = async () => false;
  await verify(request, 'media', false);
  preferences.askForMediaAccess = async () => { throw Error('TCC unavailable'); };
  await verify(request, 'audioCapture', false);
});

browserTest('browser Pet mounts Voice Lab and persists live bridge preferences',
  async (_, { page, origin }) => {
    await page.goto(origin + '/?mode=pet&voiceLab=1');
    await page.locator('#voice-lab').waitFor();
    const key = PET_AUTO_EXPRESSION_STORAGE_KEY;
    await page.evaluate(async () => {
      const socket = new WebSocket('ws://' + location.host + '/pet-ws?role=studio');
      await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
      window.syncPreference = autoExpression => socket.send(JSON.stringify({
        type: 'state:sync', state: { characterId: window.__live2dVoiceHooks.getCharacter(),
          activeExpressionId: 'default', partStates: {}, autoExpression },
      }));
      window.syncPreference(false);
    });
    await page.waitForFunction(key => localStorage.getItem(key) === '0', key);
    await page.evaluate(() => window.syncPreference(true));
    await page.waitForFunction(key => localStorage.getItem(key) === '1', key);
  });

browserTest('Studio Voice Lab drives the Pet frame through validated snapshots and both peers advertise rig revisions',
  async (t, { context, page: studio, origin }) => {
    const { win, api } = await launchPet(t);
    win.emit('ready-to-show');
    // Use the same bridge with the isolated window, without launching the user's tray.
    const bridge = createPetBridgeCore({
      isRunning: () => !win.isDestroyed(), isElectronAvailable: () => !!win,
    });
    const states = [];
    const status = new EventEmitter();
    await context.routeWebSocket(/\/pet-ws\?role=/, route => {
      const role = new URL(route.url()).searchParams.get('role');
      const socket = Object.assign(new EventEmitter(), {
        readyState: 1,
        send(data) {
          const message = JSON.parse(data);
          if (role === 'pet' && message.type === 'state:sync') states.push(message.state);
          route.send(data);
        },
      });
      route.onMessage(data => {
        socket.emit('message', data);
        if (role === 'pet' && JSON.parse(data).type === 'pet:status') {
          status.emit(bridge.getStatus().visible ? 'show' : 'hide');
        }
      });
      route.onClose(() => socket.emit('close'));
      bridge.handleWsConnection(socket, role);
    });
    const pet = await context.newPage();
    const revisions = new Map();
    for (const page of [studio, pet]) {
      page.on('websocket', socket => {
        if (new URL(socket.url()).pathname !== '/ws/agent-driver') return;
        socket.on('framesent', ({ payload }) => {
          const { capabilities } = JSON.parse(payload);
          if (capabilities) revisions.set(capabilities.role, capabilities.rigRevision);
        });
      });
    }
    // Forward the actual preload API across Chrome's isolated page boundary.
    const methods = ['getMainState', 'getWindowGeometry', 'syncTrayState', 'setMousePassthrough'];
    for (const name of methods) await pet.exposeFunction(name, api[name]);
    await pet.addInitScript(names => {
      const subscribe = name => listener => {
        const forward = event => listener(event.detail);
        window.addEventListener(name, forward);
        return () => window.removeEventListener(name, forward);
      };
      window.petAPI = {
        ...Object.fromEntries(names.map(name => [name, window[name]])),
        onMainAction: subscribe('onMainAction'), onCursorTick: subscribe('onCursorTick'),
        onWindowGeometryChanged: subscribe('onWindowGeometryChanged'),
      };
    }, methods);
    await pet.setViewportSize({ width: 400, height: 600 });
    await pet.goto(origin + '/?mode=pet&voiceLab=1');
    await pet.waitForFunction(() => typeof window.__live2dVoiceHooks?.getTelemetry === 'function');
    await pet.evaluate(async () => {
      const { HostRenderFrame } = await import('/src/hooks/renderLoopCore.ts');
      const resolve = HostRenderFrame.prototype.resolveFocus;
      HostRenderFrame.prototype.resolveFocus = function (...args) {
        window.focused = resolve.apply(this, args);
        window.autoEnabled = this.getAutoEnabled();
        return window.focused;
      };
    });
    await pet.waitForFunction(() => window.focused === false);
    assert.equal(await pet.locator('#voice-lab').count(), 0);
    await studio.goto(origin + '/?mode=manual&voiceLab=1');
    await studio.locator('#voice-lab').waitFor();
    await studio.waitForFunction(async () => {
      const status = await (await fetch('/api/agent/status')).json();
      return status.clients.some(client => client.role === 'studio' && client.paused);
    });
    await studio.evaluate(() => {
      const hooks = window.__live2dVoiceHooks;
      hooks.setFocusPoint({ space: 'client-css', x: innerWidth * 0.8, y: innerHeight / 2,
        viewRevision: hooks.getViewRevision() });
    });
    await pet.waitForFunction(() => window.focused);
    assert.ok(states.at(-1).focusTarget);
    assert.equal(states.at(-1).autoExpression, true);
    await pet.evaluate(key => localStorage.setItem(key, '0'), PET_AUTO_EXPRESSION_STORAGE_KEY);
    await pet.waitForFunction(() => window.autoEnabled === false);
    assert.equal(Object.hasOwn(states.at(-1), 'focusTarget'), false);
    assert.equal(await pet.evaluate(() => window.focused), true);
    await studio.evaluate(() => window.__live2dVoiceHooks.setFocusPoint(null));
    await pet.waitForFunction(() => window.focused === false);
    assert.equal(states.at(-1).focusTarget, null);
    const observe = () => studio.evaluate(() => {
      const hooks = window.__live2dVoiceHooks;
      hooks.setFocusPoint({ space: 'screen-dip', x: 100, y: 100, viewRevision: hooks.getViewRevision() });
    });
    await observe();
    await pet.waitForFunction(() => window.focused);
    const visibility = async visible => {
      const events = [];
      const stop = api.onMainAction(detail => events.push(detail));
      if (visible) win.showInactive();
      else win.hide();
      stop();
      assert.deepEqual(events.map(event => event.visible), [visible]);
      const acknowledged = once(status, visible ? 'show' : 'hide', { signal: AbortSignal.timeout(5000) });
      await pet.evaluate(detail => window.dispatchEvent(new CustomEvent('onMainAction', { detail })), events[0]);
      await acknowledged;
    };
    await visibility(false);
    await observe();
    await pet.evaluate(() => {
      const hooks = window.__live2dVoiceHooks;
      hooks.setFocusPoint({ space: 'client-css', x: 1, y: 2, viewRevision: hooks.getViewRevision() });
    });
    await visibility(true);
    await pet.waitForFunction(() => window.focused === false);
    assert.equal(await pet.locator('#voice-lab').count(), 0);
    for (const role of ['pet', 'studio']) assert.ok(Number.isSafeInteger(revisions.get(role)), role);
  });
