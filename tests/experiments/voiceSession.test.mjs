import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createVoiceBridgeServer } from '../../server/voiceSession.ts';
import { createVoiceLease } from '../../server/voiceLease.ts';
import { createMossLiveSimServer } from '../../scripts/experiments/moss-live-sim-server.mjs';
import { until } from '../agentPlaybackBridge.mjs';

async function setup(t, options = {}) {
  const sim = await createMossLiveSimServer({ chunkIntervalMs: 5 });
  const bridge = await createVoiceBridgeServer({ mode: 'sim', upstreamUrl: sim.url, ...options });
  const sockets = [];
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await bridge.close();
    await sim.close();
  });
  function peer(host = new URL(bridge.origin).host) {
    const ws = new WebSocket(bridge.url, { origin: 'http://' + host, headers: { Host: host } });
    sockets.push(ws);
    const frames = [];
    ws.on('message', (data, binary) => { if (!binary) frames.push(JSON.parse(data)); });
    const send = m => ws.send(JSON.stringify(m));
    const event = async (name, predicate = () => true) => {
      const find = () => frames.find(m => (m.type ?? m.action) === name && predicate(m));
      await until(find);
      return find();
    };
    return { ws, frames, send, event };
  }
  const health = () => fetch(bridge.origin + '/api/voice/health').then(r => r.json());
  return { bridge, sim, peer, health };
}

test('localhost handshake reports a single lease and redacted health before, during and after the session', async t => {
  const { bridge, health, peer } = await setup(t, { apiKey: 'configured-for-health', maxDurationSec: 40 });
  const idle = { ok: true, liveConfigured: true, occupied: false, activeMode: null, maxLiveDurationSec: 25,
    maxSimDurationSec: 40, explicitLiveRequired: true, lease: null, appliedMemoryRevision: null, recentObservations: 0,
    floor: { activeId: null, speaker: null, source: null, reply: 'maybe', pendingReply: null, updatedAtMs: 0 } };
  assert.deepEqual(await health(), idle);
  assert.equal((await fetch(bridge.origin + '/api/voice/health', { method: 'POST' })).status, 405);
  const { ws, event, send } = peer('localhost:' + bridge.server.address().port);
  ws.once('open', () => send({ type: 'task:approve', taskId: 'A', revision: 1 }));
  const error = await event('voice:error');
  assert.equal(error.code, 'NOT_LIVE');
  assert.ok(['initial', 'opening', 'updating', 'configuring'].includes(error.state));
  const ready = await event('voice:ready');
  const active = await health();
  assert.equal(active.lease.kind, 'stream');
  assert.deepEqual(ready, { type: 'voice:ready', mode: 'sim', maxDurationSec: 40,
    sessionId: 'sim_1', leaseEpoch: active.lease.epoch });
  assert.deepEqual(active, { ...idle, occupied: true, activeMode: 'sim', lease: active.lease, appliedMemoryRevision: 0 });
  const other = new WebSocket(bridge.url, { origin: bridge.origin });
  const [, response] = await once(other, 'unexpected-response');
  assert.equal(response.statusCode, 409);
  response.resume();
  send({ type: 'voice:close' });
  await once(ws, 'close');
  assert.deepEqual(await health(), idle);
});

test('mismatched, external and duplicate Host or Origin headers fail before upgrade', async t => {
  const { bridge } = await setup(t);
  const { port } = bridge.server.address();
  const host = '127.0.0.1:' + port;
  for (const headers of [
    ['Host: ' + host, 'Origin: http://localhost:' + port],
    ['Host: example.org:' + port, 'Origin: http://example.org:' + port],
    ['Host: ' + host, 'Host: ' + host, 'Origin: http://' + host],
    ['Host: ' + host, 'Origin: http://' + host, 'Origin: http://' + host],
  ]) {
    const socket = connect(port, '127.0.0.1');
    socket.write(['GET /ws/voice HTTP/1.1', 'Connection: Upgrade', 'Upgrade: websocket', ...headers, '', ''].join('\r\n'));
    const [data] = await once(socket, 'data');
    socket.destroy();
    assert.match(data.toString(), /^HTTP\/1.1 403 /);
  }
});

test('a finite owner blocks streaming without starting a simulator session or losing its lease', async t => {
  const voiceLease = createVoiceLease();
  const { peer, sim, health } = await setup(t, { voiceLease, apiKey: '  ' });
  const lease = voiceLease.acquire('studio', 'finite');
  const { ws, frames } = peer();
  assert.equal((await once(ws, 'close'))[0], 1008);
  assert.deepEqual(frames, [{ type: 'voice:error', code: 'AUDIO_OUTPUT_BUSY' }]);
  assert.equal(sim.sessions.length, 0);
  assert.deepEqual((await health()).lease, lease);
  assert.equal((await health()).liveConfigured, false);
  assert.ok(voiceLease.release('studio', lease.epoch));
});

test('an expressionless rig can run sim, finish A once and reject revisions after settlement', async t => {
  const { peer, sim } = await setup(t, { getCapabilities: () => ({ expressions: [] }), simTaskADelayMs: 0 });
  const { send, event, frames } = peer();
  await event('voice:ready');
  send({ action: 'sim.control', cue: 'count' });
  await event('task:snapshot', m => m.task.delivery === 'acknowledged');
  const log = sim.sessions[0];
  assert.deepEqual(log.received[1].session.tools.map(t => t.name), ['avatar_gesture', 'avatar_look_at', 'avatar_capabilities']);
  assert.deepEqual(frames.filter(m => m.action === 'response.function_call_arguments.done').map(m => m.data.name),
    ['avatar_gesture', 'avatar_look_at']);
  assert.deepEqual(log.appends.map(m => [m.delegation_id, m.action]), [
    ['A', 'session.thinking.append'], ['A', 'session.commentary.append'],
  ]);
  send({ type: 'task:revise', taskId: 'A', objective: 'Too late', idempotencyKey: 'revision' });
  await event('voice:error', m => m.code === 'TASK_UNAVAILABLE');
  assert.equal(log.received.some(m => m.cue === 'revise'), false);
});

test('only server-owned commentary for revised B reaches the simulator, with a counted late A', async t => {
  const { peer, sim } = await setup(t);
  const { event, send, frames } = peer();
  await event('voice:ready');
  send({ action: 'sim.control', cue: 'count' });
  await event('task:snapshot', m => m.event === 'task-running' && m.task.taskId === 'A');
  send({ action: 'sim.control', cue: 'barge-in' });
  const stop = await event('response.audio.stop');
  send({ type: 'playout:stopped', run_id: stop.data.run_id, turn_id: stop.data.turn_id, played_audio_ms: 0 });
  await event('response.interrupted');
  assert.equal(frames.some(m => m.event === 'task-cancel-requested'), false);
  for (const action of ['session.thinking.append', 'session.commentary.append']) {
    send({ action, delegation_id: 'A', event_id: action, content: 'unauthorized', status: 'completed' });
  }
  const change = { type: 'task:revise', taskId: 'A', objective: 'Count textures', idempotencyKey: 'revision' };
  send(change);
  send(change);
  const late = await event('task:snapshot', m => m.event === 'task-late-result-ignored');
  assert.equal(late.task.taskId, 'A');
  assert.equal(late.task.status, 'cancelled');
  assert.equal(late.lateResults, 1);
  const result = await event('task:snapshot', m => m.task.delivery === 'acknowledged');
  assert.equal(result.task.taskId, 'B');
  assert.equal(result.task.revision, 2);
  assert.equal(result.task.objective, change.objective);
  assert.ok(result.task.result.layers > 0);
  assert.equal(result.lateResults, 1);
  assert.equal(frames.filter(m => m.code === 'RAW_APPEND_FORBIDDEN').length, 2);
  const log = sim.sessions[0];
  assert.equal(log.received.filter(m => m.cue === 'revise').length, 1);
  assert.deepEqual(log.appends.map(m => [m.delegation_id, m.action, m.status]), [
    ['A', 'session.thinking.append', undefined], ['B', 'session.thinking.append', undefined],
    ['B', 'session.commentary.append', 'completed'],
  ]);
  assert.deepEqual(JSON.parse(log.appends.at(-1).content), result.task.result);
});

test('sealed PCM completes once, after every emitted chunk has an ordered receipt', async t => {
  const { peer, sim } = await setup(t);
  const { event, send, frames } = peer();
  await event('voice:ready');
  send({ action: 'sim.control', cue: 'count' });
  await event('response.audio.done');
  const chunks = frames.filter(m => m.action === 'response.audio.context').map(m => m.data);
  assert.equal(chunks.length, 6);
  const receipt = data => send({ type: 'playout:receipt', receipt: { action: 'playback.chunk.completed', ...data } });
  receipt(chunks[1]);
  for (const chunk of chunks) {
    receipt(chunk);
    receipt(chunk);
  }
  await event('response.ended');
  const playback = sim.sessions[0].received.filter(m => m.action.startsWith('playback.'));
  assert.deepEqual(playback.map(m => m.action), [...chunks.map(() => 'playback.chunk.completed'), 'playback.completed']);
  assert.deepEqual(playback.slice(0, -1).map(m => m.chunk_id), chunks.map(m => m.chunk_id));
});
