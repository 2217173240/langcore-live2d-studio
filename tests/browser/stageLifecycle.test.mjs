import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { WebSocket } from 'ws';
import { createDefaultPhysicsConfig } from 'banana-live2d-player';
import { browserTest } from '../helpers/browser.mjs';
import { OBS_WS_PATH } from '../../src/types/obsBridge.ts';

browserTest('Studio publishes each reset and resends its state when it regains OBS ownership', async (t, { origin, page }) => {
  const endpoint = origin.replace('http:', 'ws:') + OBS_WS_PATH;
  const obs = new WebSocket(endpoint + '?role=obs');
  t.after(() => obs.terminate());
  async function receive(accept) {
    for await (const [raw] of on(obs, 'message', { signal: AbortSignal.timeout(15_000) })) {
      const message = JSON.parse(raw);
      if (accept(message)) return message;
    }
  }
  const snapshot = receive(m => m.type === 'state:sync');
  await page.goto(origin + '/?mode=manual');
  const initial = await snapshot;
  const nextReset = seq => receive(m => m.type === 'frame:params' && m.frame.physicsResetSeq > seq);
  const first = await nextReset(0);
  const reset = async previous => {
    const next = nextReset(previous.frame.physicsResetSeq);
    await page.keyboard.press('r');
    const sent = await next;
    assert.equal(sent.frame.physicsResetSeq, previous.frame.physicsResetSeq + 1);
    return sent;
  };
  await reset(await reset(first));

  const other = new WebSocket(endpoint + '?role=studio');
  t.after(() => other.terminate());
  await once(other, 'message');
  const resumed = receive(m => m.type === 'state:sync' && m.primaryEpoch > initial.primaryEpoch);
  other.close();
  assert.equal((await resumed).state.characterId, initial.state.characterId);
});

browserTest('only current, drawn guest canvases can be exported across loss, reload and disposal', async (_, { origin, page }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async physics => {
    const { GuestActorRuntime } = await import('/src/stage/guestRuntime.ts');
    const { CHARACTER_PACKS } = await import('/src/characters/registry.ts');
    const { createDefaultParams } = await import('/src/types/live2d.ts');
    const { createDefaultRenderOptions } = await import('/src/hooks/renderLoopCore.ts');
    const { addGuest, createSoloCast } = await import('/src/stage/cast.ts');
    const pack = CHARACTER_PACKS[0];
    let cast = createSoloCast();
    for (let n = 0; n < 4; n++) cast = addGuest(cast, pack.id);
    cast.guests[1].mirror = true;
    cast.guests[2].linked = false;
    const frame = Object.freeze({ ...createDefaultParams(), ParamAngleX: 15, ParamEyeBallX: 0.5 });
    const view = createDefaultRenderOptions('transparent');
    const guests = cast.guests.map(actor => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 256;
      document.body.append(canvas);
      const restored = [];
      const runtime = new GuestActorRuntime(canvas, () => restored.push(runtime.isReady()));
      const step = () => runtime.step(1 / 60, frame, actor, view, physics, false, undefined, true);
      const drawn = () => runtime.getDrawnCanvas(pack.id) === canvas;
      return { canvas, runtime, step, drawn, restored };
    });
    const snapshots = [];
    const observe = () => snapshots.push(guests.map(g => [g.runtime.isReady(), g.drawn()]));
    guests.forEach(g => g.step());
    observe();
    await Promise.all(guests.map(g => g.runtime.load(pack)));
    observe();
    const painted = guests.map(({ canvas, step }) => {
      step();
      const gl = canvas.getContext('webgl2');
      const pixels = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels.some((value, index) => index % 4 === 3 && value);
    });
    observe();

    const { canvas, runtime, step, restored } = guests[1];
    const extension = canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
    const changeContext = async (event, command) => {
      const ready = new Promise(resolve => canvas.addEventListener(event, resolve, { once: true }));
      extension[command]();
      await ready;
      await new Promise(requestAnimationFrame);
    };
    await changeContext('webglcontextlost', 'loseContext');
    observe();
    await changeContext('webglcontextrestored', 'restoreContext');
    step();
    observe();
    const older = runtime.load(pack);
    const seq = runtime.getLoadSeq();
    await Promise.all([older, runtime.load(pack)]);
    const superseded = !runtime.isLoadCurrent(seq);
    observe();
    step();
    observe();
    guests.forEach(g => g.runtime.dispose());
    await runtime.load(pack);
    guests.forEach(g => g.step());
    observe();
    return { snapshots, restored, painted, superseded };
  }, createDefaultPhysicsConfig());
  const empty = [false, false], loaded = [true, false], drawn = [true, true];
  assert.deepEqual(result.painted, [true, true, true]);
  assert.deepEqual(result.restored, [false]);
  assert.equal(result.superseded, true);
  assert.deepEqual(result.snapshots, [
    [empty, empty, empty], [loaded, loaded, loaded], [drawn, drawn, drawn],
    [drawn, empty, drawn], [drawn, empty, drawn], [drawn, loaded, drawn], [drawn, drawn, drawn],
    [empty, empty, empty],
  ]);
});

browserTest('context loss cancels an unfinished rig request before the guest can become ready', async (_, { origin, page }) => {
  await page.goto(origin + '/__blank');
  const started = page.waitForResponse(origin + '/pending-rig.json');
  const failed = page.waitForEvent('requestfailed', request => request.url() === origin + '/pending-rig.json');
  const loading = page.evaluate(async () => {
    const { GuestActorRuntime } = await import('/src/stage/guestRuntime.ts');
    const { CHARACTER_PACKS } = await import('/src/characters/registry.ts');
    const canvas = document.body.appendChild(document.createElement('canvas'));
    const runtime = new GuestActorRuntime(canvas, () => {});
    try {
      const pending = runtime.load({ ...CHARACTER_PACKS[0], rigUrl: '/pending-rig.json' });
      const seq = runtime.getLoadSeq();
      await pending;
      return { ready: runtime.isReady(), current: runtime.isLoadCurrent(seq) };
    } finally {
      runtime.dispose();
    }
  });
  await started;
  await page.locator('canvas').evaluate(el => el.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
  await failed;
  assert.deepEqual(await loading, { ready: false, current: false });
}, {
  middleware(req, res, next) {
    if (req.url !== '/pending-rig.json') return next();
    // Keep a real response in flight until the browser cancels its body.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.flushHeaders();
  },
});
