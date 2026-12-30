import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { HostRenderFrame } from '../src/hooks/renderLoopCore.ts';
import { launchPet } from './helpers/petWindow.mjs';
import { browserTest } from './helpers/browser.mjs';

async function waitForPetCanvas(page) {
  await page.waitForFunction(() => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return false;
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(canvas, 0, 0, 100, 100);
    return ctx.getImageData(50, 50, 1, 1).data[3] > 240;
  });
}

browserTest('Pet taps report contact without drag IPC, and dragging or losing capture cancels contact', async (t, { page, origin }) => {
  const { api, win } = await launchPet(t);
  const initial = win.getBounds();
  const gestures = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push([msg.text(), msg.location().url]); });
  await page.setViewportSize({ width: 400, height: 600 });
  await page.goto(origin + '/?mode=pet');
  await waitForPetCanvas(page);
  assert.deepEqual(errors, []);
  // Forward gesture calls to the shipped preload once the browser preview has loaded.
  const methods = ['startDrag', 'dragMove', 'endDrag', 'setMousePassthrough', 'syncTrayState'];
  for (const name of methods) {
    await page.exposeFunction(name, (...args) => {
      if (name === 'startDrag' || name === 'dragMove' || name === 'endDrag') gestures.push(name);
      return api[name](...args);
    });
  }
  await page.evaluate(names => {
    window.petAPI = Object.fromEntries(names.map(name => [name, window[name]]));
    window.contacts = [];
    window.addEventListener('live2d:pet-contact', e => window.contacts.push(e.detail));
    window.addEventListener('pointerdown', e => { window.lastPointer = e.pointerId; });
  }, methods);
  const down = async () => {
    await page.mouse.move(200, 300);
    await page.mouse.down();
    assert.equal(await page.evaluate(() =>
      document.querySelector('canvas').parentElement.hasPointerCapture(window.lastPointer)), true);
  };
  const posted = page.waitForRequest(req => req.url().endsWith('/api/voice/observation'));
  await down();
  await page.mouse.move(203, 304);
  await page.mouse.up();
  const request = await posted;
  assert.equal(request.method(), 'POST');
  assert.deepEqual(gestures, []);
  assert.deepEqual(win.getBounds(), initial);
  const observation = request.postDataJSON();
  assert.equal(observation.source, 'pet-contact');
  assert.equal(observation.silent, false);
  assert.equal(observation.ttlMs, 4000);
  assert.ok(Number.isInteger(observation.viewRev));
  assert.ok(Number.isInteger(observation.data.dtMs) && observation.data.dtMs >= 0);
  assert.deepEqual(observation.data, { kind: 'contact', phase: 'up', uv: [203 / 400, 304 / 600], dtMs: observation.data.dtMs });
  await down();
  await page.mouse.move(206, 300);
  await page.mouse.move(200, 300);
  await page.mouse.up();
  assert.deepEqual(gestures.slice(0, 2), ['startDrag', 'dragMove']);
  assert.equal(gestures.filter(name => name === 'startDrag').length, 1);
  assert.equal(gestures.at(-1), 'endDrag');
  gestures.length = 0;
  await down();
  await page.mouse.move(202, 300);
  await page.evaluate(() => document.querySelector('canvas').parentElement.releasePointerCapture(window.lastPointer));
  await page.mouse.move(201, 300);
  await page.mouse.up();
  await down();
  await page.evaluate(() => document.querySelector('canvas').dispatchEvent(
    new PointerEvent('pointercancel', { bubbles: true, pointerId: window.lastPointer })));
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => window.contacts), [observation]);
  assert.deepEqual(gestures, []);
  assert.deepEqual(errors, []);
});

browserTest('Studio disconnect releases Pet gaze while retaining the auto-expression preference', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=pet&voiceLab=1');
  await waitForPetCanvas(page);
  await page.evaluate(async () => {
    const { HostRenderFrame } = await import('/src/hooks/renderLoopCore.ts');
    const resolve = HostRenderFrame.prototype.resolveFocus;
    HostRenderFrame.prototype.resolveFocus = function (...args) {
      window.petFocused = resolve.apply(this, args);
      window.petAuto = this.getAutoEnabled();
      return window.petFocused;
    };
    window.studio = new WebSocket('ws://' + location.host + '/pet-ws?role=studio');
    await new Promise(done => window.studio.addEventListener('open', done, { once: true }));
  });
  await page.waitForFunction(() => window.petFocused === false);
  await page.evaluate(() => {
    const hooks = window.__live2dVoiceHooks;
    window.studio.send(JSON.stringify({ type: 'state:sync', state: {
      characterId: hooks.getCharacter(), activeExpressionId: 'default', partStates: {},
      autoExpression: false,
      focusTarget: { space: 'client-css', x: 160, y: 120, viewRevision: hooks.getViewRevision() },
    } }));
  });
  await page.waitForFunction(() => window.petFocused && window.petAuto === false);
  await page.evaluate(() => window.studio.close());
  await page.waitForFunction(() => !window.petFocused && window.petAuto === false);
});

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

test('a stationary press yields through release and the quiet period without starting a window drag', { timeout: 5000 }, async t => {
  const { api, win, cursor, ignored } = await launchPet(t, { savedBounds: { x: 100, y: 100, width: 340, height: 460 } });
  win.emit('ready-to-show');
  const bounds = win.getBounds();
  const passthrough = [...ignored];
  const input = type => win.webContents.emit('input-event', {}, { type });
  const idle = Promise.withResolvers();
  const changes = [];
  t.after(api.onWindowGeometryChanged(geometry => {
    changes.push(geometry.userBusy);
    if (!geometry.userBusy) idle.resolve();
  }));
  input('mouseDown');
  const pressed = await api.getWindowGeometry();
  assert.equal(pressed.userBusy, true);
  cursor.x += 3;
  const held = Promise.withResolvers();
  const unsubscribe = api.onCursorTick(() => {
    if (Date.now() - pressed.lastPhysicalInputAt >= 400) held.resolve();
  });
  await held.promise;
  unsubscribe();
  assert.equal((await api.getWindowGeometry()).userBusy, true);
  assert.deepEqual(win.getBounds(), bounds);
  const releasedAt = Date.now();
  input('mouseUp');
  await idle.promise;
  assert.ok(Date.now() - releasedAt >= 400);
  assert.deepEqual(changes, [true, false]);
  assert.deepEqual(ignored, passthrough);
  api.setClickThroughLocked(true);
  input('mouseDown');
  assert.equal((await api.getWindowGeometry()).userBusy, false);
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
