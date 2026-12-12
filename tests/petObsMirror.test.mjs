import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import test from 'node:test';
import { createServer } from 'vite';
import { WebSocket } from 'ws';
import { petBridgePlugin } from '../server/petBridgePlugin.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { encodeParamValues } from '../src/types/obsBridge.ts';
import { expressionPose, findExpression } from '../src/characters/expressions.ts';

test('pet mirror follows current subscribers, separates guest controls and restores the last expression', { timeout: 10000 }, async t => {
  const vite = await createServer({
    configFile: false, plugins: [petBridgePlugin()], logLevel: 'error',
    server: { watch: null, hmr: false }, optimizeDeps: { noDiscovery: true },
  });
  const clients = [];
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await vite.close();
  });
  const server = vite.httpServer;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  function connect(role) {
    const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/pet-ws?role=${role}`);
    clients.push(ws);
    const inbox = on(ws, 'message', { signal: t.signal });
    return {
      next: async () => JSON.parse((await inbox.next()).value[0]),
      send: data => ws.send(JSON.stringify(data)),
      close: () => ws.close(),
    };
  }

  const a = connect('studio'), b = connect('studio'), pet = connect('pet');
  assert.equal((await a.next()).type, 'pet:status');
  assert.equal((await b.next()).type, 'pet:status');
  assert.equal((await pet.next()).connected, true);
  const params = encodeParamValues(createDefaultParams());
  const frame = { ts: Date.now(), params };
  const update = { type: 'pet:character-changed', characterId: 'ai-gpt', activeExpressionId: 'happy' };
  pet.send({ type: 'pet:pose', frame });
  pet.send(update);
  for (const studio of [a,b]) {
    assert.deepEqual(await studio.next(), update);
    assert.equal((await studio.next()).type, 'pet:status');
  }
  a.send({ type: 'pet:mirror', enabled: true });
  assert.deepEqual(await pet.next(), { type: 'pet:mirror', enabled: true, control: false });
  b.send({ type: 'pet:mirror', enabled: true, control: true });
  assert.deepEqual(await pet.next(), { type: 'pet:mirror', enabled: true, control: true });
  const cast = { ...frame, control: params, lookAtCursor: false, allowAutoBlink: true };
  pet.send({ type: 'pet:pose', frame: { params: [null], ts: 1 } });
  pet.send({ type: 'pet:pose', frame: { ...cast, extra: 'unrelated' } });
  assert.deepEqual(await a.next(), { type: 'pet:pose', frame });
  assert.deepEqual(await b.next(), { type: 'pet:pose', frame: cast });
  b.close();
  assert.deepEqual(await pet.next(), { type: 'pet:mirror', enabled: true, control: false });

  a.send({ type: 'state:sync', state: { characterId: 'ai-gpt', activeExpressionId: 'happy', manualParams: createDefaultParams() } });
  assert.equal((await pet.next()).type, 'state:sync');
  pet.send({ type: 'pet:character-changed', characterId: 'langcore', activeExpressionId: 'playful' });
  assert.equal((await a.next()).activeExpressionId, 'playful');
  const manual = {
    source: 'manual', mouthOnly: false, ts: Date.now(),
    params: { ParamLipPress: 1, ParamAngleX: -30, ParamMouthOpenY: 7, ParamEyeLOpen: '1', ParamHairFront: 1, unknown: 0 },
  };
  a.send({ type: 'frame:params', frame: manual });
  assert.deepEqual((await pet.next()).frame.params, { ParamLipPress: 1, ParamAngleX: -30 });
  const speech = { source: 'speech', mouthOnly: true, ts: Date.now(), params: { ParamLipPress: 0, ParamMouthOpenY: 1 } };
  a.send({ type: 'frame:params', frame: speech });
  assert.deepEqual((await pet.next()).frame, speech);
  pet.close();
  const resumed = connect('pet');
  const { state } = await resumed.next();
  assert.equal(state.characterId, 'langcore');
  assert.equal(state.activeExpressionId, 'playful');
  assert.deepEqual(state.manualParams, {
    ...createDefaultParams(), ...expressionPose(findExpression('playful')), ParamLipPress: 1, ParamAngleX: -30,
  });
  assert.equal((await resumed.next()).connected, true);
  assert.equal((await resumed.next()).enabled, true);
  a.send({ type: 'pet:mirror', enabled: false });
  assert.equal((await resumed.next()).enabled, false);
  a.close();
  assert.equal((await resumed.next()).connected, false);
});
