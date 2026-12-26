import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createDefaultParams } from '../src/types/live2d.ts';
import { bridge, until } from './agentPlaybackBridge.mjs';

test('a preset sent before Studio connects never drives Pet, and still drives Studio', async (t) => {
  const { connect, post, status } = await bridge(t);
  const preset = await post('state', { target: 'studio', state: 'thinking', params: { ParamAngleX: 20 } });
  assert.equal(preset.deliveredTo, 0);
  const pet = await connect('pet');
  // The acknowledgement follows any replay on this same socket.
  const marker = await post('state', { target: 'pet', expression: 'happy' });
  await until(() => status().lastEvent?.requestId === marker.requestId);
  assert.equal(pet.getSemanticState(), 'idle');
  assert.equal(marker.state, 'idle');
  const still = createDefaultParams();
  pet.sample(still, 1 / 60);
  assert.deepEqual(still, createDefaultParams());

  const studio = await connect('studio');
  await until(() => status().lastEvent?.requestId === preset.requestId);
  assert.equal(studio.getSemanticState(), 'thinking');
  const pose = createDefaultParams();
  for (let i = 0; i < 120; i++) studio.sample(pose, 1 / 60);
  assert.ok(Math.abs(pose.ParamAngleX - 20) < 0.001);
});

test('broadcast patches preserve each role’s character, props and parameter overrides across reconnects', async (t) => {
  const { url, post } = await bridge(t);
  await post('state', { state: 'listening', props: { shared: true } });
  await post('state', { target: 'pet', characterId: 'pet-pack', props: { hat: true }, params: { ParamAngleX: 8 } });
  await post('state', { target: 'studio', characterId: 'studio-pack', state: 'working',
    props: { glasses: true }, params: { ParamAngleY: -4 } });
  const update = await post('state', { target: 'all', expression: 'happy', props: { shared: false } });

  async function replay(role) {
    const ws = new WebSocket(url(role));
    const messages = [];
    ws.on('message', bytes => messages.push(JSON.parse(bytes.toString())));
    await once(ws, 'open');
    const marker = await post('state', { target: role });
    await until(() => messages.some(m => m.requestId === marker.requestId));
    ws.close();
    await once(ws, 'close');
    const replays = messages.filter(m => m.type === 'state' && m.requestId !== marker.requestId);
    assert.equal(replays.length, 1);
    return replays[0];
  }

  const pet = await replay('pet');
  assert.equal(pet.requestId, update.requestId);
  assert.equal(pet.payload.characterId, 'pet-pack');
  assert.equal(pet.payload.state, 'listening');
  assert.equal(pet.payload.expression, 'happy');
  assert.deepEqual(pet.payload.props, { shared: false, hat: true });
  assert.deepEqual(pet.payload.params, { ParamAngleX: 8 });
  await post('stop', { target: 'pet', resetState: true });
  const studio = await replay('studio');
  assert.equal(studio.requestId, update.requestId);
  assert.equal(studio.payload.characterId, 'studio-pack');
  assert.equal(studio.payload.state, 'working');
  assert.equal(studio.payload.expression, 'happy');
  assert.deepEqual(studio.payload.props, { shared: false, glasses: true });
  assert.deepEqual(studio.payload.params, { ParamAngleY: -4 });
  const reset = await replay('pet');
  assert.equal(reset.payload.state, 'idle');
  for (const field of ['characterId', 'expression', 'props', 'params']) assert.equal(reset.payload[field], undefined);
});

test('an offline role reset reaches the same renderer on reconnect without resetting its peer', async (t) => {
  const { connect, sockets, post, status } = await bridge(t);
  const studio = await connect('studio');
  const [socket] = sockets.clients;
  await post('state', { state: 'listening', params: { ParamAngleX: 15 } });
  await until(() => studio.getSemanticState() === 'listening');
  socket.terminate();
  await until(() => status().connectedClients === 0);
  const reset = await post('interrupt', { target: 'studio', resetState: true });
  assert.equal(reset.deliveredTo, 0);
  await until(() => status().clients.some(c => c.role === 'studio' && c.characterId));
  const marker = await post('state', { target: 'studio', expression: 'default' });
  await until(() => status().lastEvent?.requestId === marker.requestId);
  assert.equal(studio.getSemanticState(), 'idle');
  const frame = createDefaultParams();
  studio.sample(frame, 1 / 60);
  assert.deepEqual(frame, createDefaultParams());
  const pet = await connect('pet');
  const check = await post('state', { target: 'pet', expression: 'default' });
  await until(() => status().lastEvent?.requestId === check.requestId);
  assert.equal(pet.getSemanticState(), 'listening');
});

test('primary updates reach the current owner and a default reset reaches both live roles', async (t) => {
  const { connect, post, status } = await bridge(t);
  const studio = await connect('studio');
  const pet = await connect('pet');
  const shared = await post('state', { state: 'listening' });
  assert.equal(shared.deliveredTo, 2);
  await until(() => [studio, pet].every(engine => engine.getSemanticState() === 'listening'));
  const primary = await post('state', { target: 'primary', state: 'working' });
  assert.equal(primary.deliveredTo, 1);
  await until(() => pet.getSemanticState() === 'working');
  assert.equal(studio.getSemanticState(), 'listening');
  const reset = await post('interrupt', { resetState: true });
  assert.equal(reset.deliveredTo, 2);
  await until(() => [studio, pet].every(engine => engine.getSemanticState() === 'idle'));
  pet.dispose();
  await until(() => status().connectedClients === 1);
  await post('state', { target: 'primary', state: 'thinking' });
  await until(() => studio.getSemanticState() === 'thinking');
});
