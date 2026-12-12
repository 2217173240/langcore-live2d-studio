// Run directly with Node. Uses the dev bridge without launching Electron or requesting devices.
import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import { WebSocket } from 'ws';
import { petBridgePlugin } from '../server/petBridgePlugin.ts';
import { GESTURES } from '../src/characters/gestures.ts';

const { chromium } = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_ENTRY)).href : 'playwright');

test('pet reconnect restores state without replaying gestures, calibration or device starts', { timeout: 12000 }, async t => {
  const vite = await createServer({
    configFile: false, plugins: [petBridgePlugin()], logLevel: 'error', cacheDir: process.env.TEST_CACHE_DIR,
    server: { watch: null, hmr: false }, optimizeDeps: { noDiscovery: true },
  });
  const server = vite.httpServer;
  let studioPeer;
  server.on('upgrade', (req, socket) => {
    if (req.url === '/pet-ws?role=studio') studioPeer = socket;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  const pet = new WebSocket('ws://' + host + '/pet-ws?role=pet');
  const events = on(pet, 'message', { signal: t.signal });
  const next = async () => JSON.parse((await events.next()).value[0]);
  let browser;
  t.after(async () => {
    pet.terminate();
    await browser?.close();
    await vite.close();
  });
  assert.equal((await next()).connected, false);
  browser = await chromium.launch({ args: ['--disable-gpu', '--disable-webgl', '--disable-software-rasterizer'] });
  const page = await browser.newPage();
  await page.goto('http://' + host + '/api/pet/status');
  const online = { type: 'studio:gesture', id: GESTURES[0].id };
  const snapshot = await page.evaluate(async ({ online, stale }) => {
    const { PetBridgeSocket } = await import('/src/bridge/petBridgeClient.ts');
    const { CHARACTER_PACKS, DEFAULT_CHARACTER_ID } = await import('/src/characters/registry.ts');
    const { createDefaultParams, createDefaultTrackingConfig, VOWEL_PRESETS } = await import('/src/types/live2d.ts');
    const { DEFAULT_PHYSICS_CONFIG } = await import('/src/engine/physics.ts');
    const snapshot = { type: 'state:sync', state: {
      characterId: DEFAULT_CHARACTER_ID, activeExpressionId: 'default', trackingMode: 'manual',
      characters: CHARACTER_PACKS.map(({ id, i18n, rigUrl }) => ({ id, name: i18n.en.name, rigUrl })),
      manualParams: createDefaultParams(), partStates: {},
      trackingConfig: createDefaultTrackingConfig(), physicsConfig: DEFAULT_PHYSICS_CONFIG,
    } };
    const studio = new PetBridgeSocket('studio', () => {}, connected => {
      // A fresh gesture marks the end of the reconnect queue on this ordered socket.
      if (connected) return queueMicrotask(() => studio.send(online));
      studio.send({ type: 'studio:gesture', id: stale });
      for (const source of ['manual', 'speech']) {
        studio.send({ type: 'frame:params', frame: {
          source, mouthOnly: source === 'speech', params: VOWEL_PRESETS[1].params, ts: Date.now(),
        } });
      }
      for (const action of ['calibrate', 'start-webcam', 'start-audio', 'stop-webcam', 'stop-audio']) {
        studio.send({ type: 'tracking:command', action });
      }
      studio.send(snapshot);
    });
    return snapshot;
  }, { online, stale: GESTURES[1].id });
  assert.equal((await next()).connected, true);
  assert.deepEqual(await next(), online);
  studioPeer.destroy();
  assert.equal((await next()).connected, false);
  assert.equal((await next()).connected, true);
  assert.deepEqual(await next(), { type: 'tracking:command', action: 'stop-webcam' });
  assert.deepEqual(await next(), { type: 'tracking:command', action: 'stop-audio' });
  assert.deepEqual(await next(), snapshot);
  assert.deepEqual(await next(), online);
});
