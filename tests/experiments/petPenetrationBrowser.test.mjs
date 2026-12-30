import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createPetBridgeCore } from '../../server/petBridgeCore.ts';
import { mountVoiceBridge } from '../../server/voiceSession.ts';
import { PET_AUTO_EXPRESSION_STORAGE_KEY } from '../../src/engine/petAutoExpression.ts';
import { browserTest } from '../helpers/browser.mjs';
import { launchPet } from '../helpers/petWindow.mjs';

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

async function waitForPetCanvas(page) {
  await page.waitForFunction(() => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return false;
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(canvas, 0, 0, 100, 100);
    return ctx.getImageData(50, 50, 1, 1).data[3] > 240;
  });
}

let activeVoiceBridge;
browserTest('Pet taps report contact without drag IPC, and dragging or losing capture cancels contact', async (t, { page, origin, httpServer }) => {
  activeVoiceBridge = await mountVoiceBridge(httpServer, { mode: 'sim' });
  t.after(async () => {
    const bridge = activeVoiceBridge;
    activeVoiceBridge = undefined;
    await bridge?.();
  });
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
  const responded = page.waitForResponse(res => res.url().endsWith('/api/voice/observation'));
  await down();
  await page.mouse.move(203, 304);
  await page.mouse.up();
  const response = await responded;
  const request = response.request();
  assert.equal(request.method(), 'POST');
  assert.equal(response.status(), 202);
  assert.deepEqual(gestures, []);
  assert.deepEqual(win.getBounds(), initial);
  const observation = request.postDataJSON();
  assert.equal(observation.source, 'pet-contact');
  assert.equal(observation.silent, false);
  assert.equal(observation.ttlMs, 4000);
  assert.ok(observation.atMs + observation.ttlMs > Date.now());
  const health = await (await fetch(origin + '/api/voice/health')).json();
  assert.equal(health.recentObservations, 1);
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
}, {
  middleware(req, res, next) {
    if (!activeVoiceBridge?.handleHttp(req, res)) next();
  },
});

browserTest('Studio disconnect releases Pet gaze while retaining the auto-expression preference', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=pet&voiceLab=1');
  await waitForPetCanvas(page);
  await page.waitForFunction(() => typeof window.__live2dVoiceHooks?.getCharacter === 'function');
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
