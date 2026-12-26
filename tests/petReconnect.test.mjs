import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { WebSocket } from 'ws';
import { createDefaultParams, parseRigManifest, VOWEL_PRESETS } from 'banana-live2d-player';
import { petBridgePlugin } from '../server/petBridgePlugin.ts';
import { switchPetCharacterPose } from '../src/bridge/petPlayback.ts';
import { resolveExpressionPreset } from '../src/characters/expressions.ts';
import { initializeRigParts } from '../src/characters/partVisibility.ts';
import { headDirections } from '../src/components/headDirections.ts';

async function startBridge(t) {
  const root = new URL('../', import.meta.url);
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(root),
    envFile: false,
    plugins: [petBridgePlugin()],
    server: { host: '127.0.0.1', port: 0, ws: false, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const sockets = new Set();
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await server.close();
  });
  await server.listen();
  const { port } = server.httpServer.address();
  async function connect(role) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/pet-ws?role=${role}`);
    sockets.add(socket);
    const messages = on(socket, 'message', { signal: AbortSignal.timeout(8000) });
    await once(socket, 'open');
    return {
      send: (message) => socket.send(JSON.stringify(message)),
      async drain() {
        const pong = once(socket, 'pong', { signal: AbortSignal.timeout(8000) });
        socket.ping();
        await pong;
      },
      async close() {
        const closed = once(socket, 'close', { signal: AbortSignal.timeout(8000) });
        socket.close();
        await closed;
        sockets.delete(socket);
      },
      async receive(type) {
        const { value } = await messages.next();
        const message = JSON.parse(value[0].toString());
        assert.equal(message.type, type);
        return message;
      },
    };
  }
  const { CHARACTER_PACKS } = await server.ssrLoadModule('/src/characters/registry.ts');
  const [first, second] = CHARACTER_PACKS;
  const rawRig = JSON.parse(await readFile(new URL(first.rigUrl, new URL('public/', root)), 'utf8'));
  const { initialParts } = initializeRigParts(parseRigManifest(rawRig, first.id).parts);
  const state = {
    characterId: first.id,
    activeExpressionId: 'happy',
    trackingMode: 'manual',
    holdLastPose: true,
    partStates: initialParts,
    exprPartOverrides: { [Object.keys(initialParts)[0]]: false },
    manualParams: { ...createDefaultParams(), ...resolveExpressionPreset('happy', first).params },
  };
  const studio = await connect('studio');
  await studio.receive('pet:status');
  const pet = await connect('pet');
  await pet.receive('studio:connection');
  studio.send({ type: 'state:sync', state });
  assert.deepEqual((await pet.receive('state:sync')).state, state);
  async function replay() {
    await studio.drain();
    const next = await connect('pet');
    const snapshot = (await next.receive('state:sync')).state;
    await next.close();
    return snapshot;
  }
  return { first, second, state, studio, pet, replay };
}

test('a Pet reload honors device stops sent while its renderer was disconnected', async (t) => {
  const { first, state, studio, pet, replay } = await startBridge(t);
  pet.send({
    type: 'pet:status',
    status: {
      characterId: first.id, visible: true, clickThroughLocked: false, captureProtected: false,
      webcamActive: true, audioActive: true,
    },
  });
  await studio.receive('pet:status');
  await pet.close();
  assert.deepEqual(await replay(), { ...state, webcamEnabled: true, audioLipSyncEnabled: true });

  studio.send({ type: 'tracking:command', action: 'stop-webcam' });
  studio.send({ type: 'state:sync', state });
  assert.deepEqual(await replay(), { ...state, webcamEnabled: false, audioLipSyncEnabled: true });

  studio.send({ type: 'tracking:command', action: 'stop-audio' });
  assert.deepEqual(await replay(), { ...state, webcamEnabled: false, audioLipSyncEnabled: false });
});

test('reopening the pet keeps the same character’s edits and clears previous layers on a tray switch', async (t) => {
  const { first, second, state, studio, pet, replay } = await startBridge(t);
  pet.send({ type: 'pet:character-changed', characterId: first.id });
  await studio.receive('pet:character-changed');
  await studio.receive('pet:status');
  assert.deepEqual(await replay(), state);
  if (!second) return;

  const manualParams = switchPetCharacterPose({ ...state.manualParams }, null, first, second);
  pet.send({ type: 'pet:character-changed', characterId: second.id, manualParams });
  assert.equal((await studio.receive('pet:character-changed')).characterId, second.id);
  const next = await replay();
  assert.equal(next.characterId, second.id);
  assert.equal(next.trackingMode, 'manual');
  assert.equal(next.holdLastPose, true);
  assert.equal(next.activeExpressionId, 'default');
  assert.deepEqual(next.exprPartOverrides, {});
  assert.deepEqual(next.partStates, {});
  assert.equal(next.manualParams.ParamMouthForm, createDefaultParams().ParamMouthForm);
});

test('manual edits and resets survive a pet reload without carrying over live speech or another rig’s pose', async (t) => {
  const { first, second, state, studio, pet, replay } = await startBridge(t);
  const turned = headDirections.find((p) => p.ParamAngleX > 0 && p.ParamAngleY === 0);
  const neutral = headDirections.find((p) => p.ParamAngleX === 0 && p.ParamAngleY === 0);
  const vowel = VOWEL_PRESETS.find((p) => p.id === 'A');
  const rest = VOWEL_PRESETS.find((p) => p.id === 'REST');
  const manual = (params, characterId = first.id) => studio.send({
    type: 'frame:params', frame: { source: 'manual', characterId, mouthOnly: false, params, ts: Date.now() },
  });

  manual(turned);
  assert.deepEqual((await pet.receive('frame:params')).frame.params, turned);
  manual(vowel.params);
  assert.deepEqual((await pet.receive('frame:params')).frame.params, vowel.params);
  if (second) manual(neutral, second.id);
  studio.send({
    type: 'frame:params',
    frame: { source: 'speech', mouthOnly: true, params: rest.params, ts: Date.now() },
  });
  assert.equal((await pet.receive('frame:params')).frame.source, 'speech');
  const edited = await replay();
  assert.equal(edited.characterId, first.id);
  assert.equal(edited.trackingMode, 'manual');
  assert.deepEqual(edited.manualParams, { ...state.manualParams, ...turned, ...vowel.params });

  manual(neutral);
  assert.deepEqual((await pet.receive('frame:params')).frame.params, neutral);
  const reset = await replay();
  assert.deepEqual(reset.manualParams, { ...edited.manualParams, ...neutral });
  assert.deepEqual(reset.partStates, state.partStates);
});
