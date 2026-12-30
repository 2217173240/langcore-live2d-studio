import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { WebSocket } from 'ws';
import { bridge } from './agentPlaybackBridge.mjs';

const caps = { characterId: 'first', availableCharacters: ['first', 'second'],
  expressions: ['happy'], props: [{ id: 'hat' }], rigRevision: 0, supportsPlaybackId: true };

async function report(ws, capabilities) {
  ws.send(JSON.stringify({ type: 'capabilities', capabilities }));
  const applied = once(ws, 'pong');
  ws.ping();
  await applied;
}

async function command(base, action, args, expected) {
  const res = await fetch(base + action, { method: 'POST', body: JSON.stringify({ version: 1, ...args }) });
  const body = await res.json();
  assert.equal(res.status, expected, JSON.stringify(body));
  return body;
}

test('status preserves safe rig revisions and exposes the finite audio owner', async t => {
  const { base, url, status } = await bridge(t);
  const ws = new WebSocket(url('studio'));
  await once(ws, 'message');
  for (const rigRevision of [0, 7, -1, 0.1, '7', Number.MAX_SAFE_INTEGER + 1]) {
    await report(ws, { ...caps, rigRevision });
    assert.equal(status().clients[0].rigRevision, [0, 7].includes(rigRevision) ? rigRevision : undefined);
  }
  assert.equal(status().voiceLease, null);
  await command(base, 'perform', { speech: { audioUrl: '/audio.wav' } }, 202);
  const { voiceLease, primaryClientId } = await (await fetch(base + 'status')).json();
  assert.equal(voiceLease.kind, 'finite');
  assert.equal(voiceLease.clientId, primaryClientId);
});

test('paused targets are distinct from missing roles and still receive interrupts', async t => {
  const { base, url } = await bridge(t);
  const ws = new WebSocket(url('studio'));
  await once(ws, 'message');
  await report(ws, { ...caps, paused: true });
  for (const target of ['studio', 'primary', 'all']) {
    const rejected = await command(base, 'perform', { target }, 409);
    assert.equal(rejected.error, 'CLIENT_PAUSED');
    assert.equal(rejected.deliveredTo, 0);
  }
  const pausedPrimaryState = await command(base, 'state', { target: 'primary' }, 409);
  assert.equal(pausedPrimaryState.error, 'CLIENT_PAUSED');
  assert.equal(pausedPrimaryState.deliveredTo, 0);
  assert.equal((await command(base, 'state', { target: 'studio', state: 'listening' }, 202)).deliveredTo, 1);
  assert.equal((await command(base, 'perform', { target: 'pet' }, 503)).error, 'NO_CONNECTED_CLIENT');
  assert.equal((await command(base, 'interrupt', { target: 'studio' }, 202)).deliveredTo, 1);
});

for (const action of ['state', 'perform']) {
  test(action + ' validates every recipient before delivery and permits a new character’s own presets', async t => {
    const { base, url } = await bridge(t);
    const studio = new WebSocket(url('studio'));
    await once(studio, 'message');
    await report(studio, caps);
    const pet = new WebSocket(url('pet'));
    await once(pet, 'message');
    await report(pet, { ...caps, expressions: ['sleepy'], props: [] });
    const messages = [];
    studio.on('message', raw => messages.push(JSON.parse(raw)));
    for (const [patch, error, field] of [
      [{ characterId: 'unknown' }, 'INVALID_CHARACTER', 'characterId'],
      [{ characterId: 'first', expression: 'happy' }, 'INVALID_EXPRESSION', 'expression'],
      [{ props: { hat: false } }, 'INVALID_PROP', 'props.hat'],
    ]) {
      assert.deepEqual(await command(base, action, { target: 'all', ...patch }, 422), { ok: false, error, field });
    }
    await report(studio, caps);
    assert.equal(messages.filter(m => m.type === action).length, 0);
    assert.equal((await command(base, action, { target: 'studio', expression: 'happy', props: { hat: true } }, 202)).deliveredTo, 1);
    assert.equal((await command(base, action, { target: 'all', characterId: 'second',
      expression: 'new', props: { scarf: true } }, 202)).deliveredTo, 2);
  });
}
