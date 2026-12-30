import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { createVoiceBridgeServer } from '../../server/voiceSession.ts';
import { createMossLiveSimServer } from '../../scripts/experiments/moss-live-sim-server.mjs';
import { until } from '../agentPlaybackBridge.mjs';

async function fixture(t) {
  const sim = await createMossLiveSimServer({ chunkIntervalMs: 50 });
  const bridge = await createVoiceBridgeServer({ mode: 'sim', upstreamUrl: sim.url, memoryPath: null,
    simTaskADelayMs: 350, getCapabilities: () => ({ expressions: [] }) });
  const ws = new WebSocket(bridge.url + '?avatarDispatch=client', { origin: bridge.origin });
  t.after(async () => { ws.terminate(); await bridge.close(); await sim.close(); });
  const frames = [];
  ws.on('message', (raw, binary) => frames.push(binary ? raw : JSON.parse(raw)));
  const events = type => frames.filter(m => (m.type ?? m.action) === type);
  await until(() => events('voice:ready').length);
  const url = bridge.origin + '/api/voice/';
  const health = () => fetch(url + 'health').then(r => r.json());
  const send = value => ws.send(JSON.stringify(value));
  async function post(route, value, status = 202, headers) {
    const response = await fetch(url + route, { method: 'POST', headers, body: JSON.stringify(value) });
    assert.equal(response.status, status);
    if (status !== 403) return response.json();
  }
  const floor = async (id, edge, options = {}) =>
    (await post('floor', { id, edge, source: 'media', speaker: 'Narrator', atMs: Date.now(), ...options })).floor;
  return { ws, frames, events, health, send, post, floor, log: sim.sessions[0] };
}

const contact = () => ({ id: 'touch', source: 'pet', atMs: Date.now(), ttlMs: 5000, silent: true,
  data: { kind: 'contact', phase: 'down', uv: [0, 1], dtMs: 0 } });

for (const [first, last, pending] of [['always', 'never', null], ['never', 'always', 'always']]) {
  test('adjacent media starts coalesce with the last reply policy: ' + first + ' then ' + last, async t => {
    const { floor, events, health, post, log } = await fixture(t);
    await floor('a', 'start', { reply: first, deadlineMs: 100 });
    const current = await floor('b', 'start', { reply: last, speaker: 'Director' });
    assert.equal(current.activeId, 'b');
    assert.equal(current.reply, last);
    assert.equal(current.pendingReply, null);
    assert.deepEqual(await floor('a', 'end'), current);
    const observation = contact();
    assert.deepEqual(await post('observation', observation), { ok: true, id: 'touch', activeFloor: current, queued: true });
    await until(() => events('observation:received').length);
    assert.deepEqual(events('observation:received'), [{ type: 'observation:received', observation }]);
    await wait(125);
    const active = await health();
    assert.deepEqual(active.floor, current);
    assert.equal(active.recentObservations, 1);
    assert.equal(events('floor:released').length, 0);
    assert.equal(log.received.some(m => m.action === 'response.create'), false);
    const released = await floor('b', 'end');
    assert.equal(released.activeId, null);
    assert.equal(released.pendingReply, pending);
    assert.deepEqual(await floor('b', 'end'), released);
    assert.deepEqual((await health()).floor, released);
    if (pending) await until(() => events('floor:released').length);
    assert.deepEqual(events('floor:released'), pending ?
      [{ type: 'floor:released', id: 'b', speaker: 'Director', reply: last }] : []);
  });
}

test('human floor cuts PCM once with real playout progress and lets the background delegation finish', async t => {
  const { floor, frames, events, send, log } = await fixture(t);
  send({ action: 'sim.control', cue: 'count' });
  await until(() => events('task:snapshot').some(m => m.event === 'task-running'));
  assert.ok(frames.some(Buffer.isBuffer));
  const human = { source: 'human', speaker: 'Ada' };
  await floor('human', 'start', human);
  await until(() => events('response.audio.stop').length);
  assert.deepEqual(events('floor:yield'), [{ type: 'floor:yield', id: 'human', ...human }]);
  const stop = events('response.audio.stop')[0];
  assert.equal(stop.data.reason, 'floor_yield');
  const { run_id, turn_id } = stop.data;
  assert.equal(log.received.some(m => m.action === 'playback.stopped'), false);
  await wait(70);
  send({ type: 'playout:stopped', run_id, turn_id, played_audio_ms: 30 });
  await until(() => events('response.interrupted').length);
  assert.deepEqual(log.received.filter(m => m.action === 'playback.stopped'),
    [{ action: 'playback.stopped', run_id, turn_id, played_audio_ms: 30 }]);
  send({ action: 'sim.control', cue: 'count' });
  await until(() => events('response.interrupted').length === 2);
  assert.equal(log.received.filter(m => m.action === 'playback.stopped').at(-1).played_audio_ms, 0);
  assert.equal(frames.slice(frames.indexOf(stop) + 1).some(m => Buffer.isBuffer(m) || m.action === 'response.audio.context'), false);
  await until(() => events('task:snapshot').some(m => m.task.delivery === 'acknowledged'));
  assert.ok(log.appends.some(m => m.delegation_id === 'A' && m.status === 'completed'));
  assert.equal(frames.some(m => m.event === 'task-cancel-requested' || m.type === 'voice:error'), false);
  assert.equal((await floor('human', 'end', human)).pendingReply, 'maybe');
  await until(() => events('floor:released').length === 1);
});

test('cancel, clamped deadline and disconnect release without a reply', async t => {
  const { ws, floor, events, health, log } = await fixture(t);
  const silent = state => {
    assert.equal(state.activeId, null);
    assert.equal(state.pendingReply, null);
    assert.equal(events('floor:released').length, 0);
  };
  await floor('a', 'start', { reply: 'always' });
  silent(await floor('a', 'cancel'));
  await floor('b', 'start', { reply: 'always', deadlineMs: -5 });
  assert.equal((await health()).floor.activeId, 'b');
  await wait(150);
  silent((await health()).floor);
  silent(await floor('b', 'end'));
  await floor('c', 'start', { reply: 'always' });
  const closed = once(ws, 'close');
  ws.close();
  await closed;
  // 客户端 close 可能先于服务端收到 TCP 断开。等上游看到桥接器的关闭请求。
  await until(() => log.received.some(m => m.action === 'session.close'));
  silent((await health()).floor);
});

test('only valid loopback events enter the bounded, expiring observation queue', async t => {
  const { post, health, events } = await fixture(t);
  const obs = contact();
  const start = { id: 'line', speaker: 'Media', source: 'media', edge: 'start', atMs: Date.now() };
  for (const route of ['floor', 'observation']) {
    await post(route, {}, 403, { Origin: 'https://example.org' });
    await post(route, { text: '界'.repeat(5500) }, 413);
  }
  for (const bad of [{ id: '' }, { source: 'bot' }, { speaker: ' ' }, { edge: 'stop' }, { reply: 'yes' },
    { atMs: null }, { deadlineMs: '100' }]) await post('floor', { ...start, ...bad }, 422);
  for (const bad of [{ id: 1 }, { silent: 0 }, { source: '' }, { atMs: -1 }, { ttlMs: 0 }, { ttlMs: 60001 },
    { atMs: 1 }, { data: { kind: 'other' } }, { data: { kind: 'fact', key: 'a' } },
    { data: { kind: 'media', track: 'unknown', ref: 'x', ptsMs: 0 } },
    ...[[0], ['0', 1], [-0.1, 0], [0, 1.1]].map(uv => ({ data: { ...obs.data, uv } }))]) {
    await post('observation', { ...obs, ...bad }, 422);
  }
  assert.equal((await health()).recentObservations, 0);
  assert.equal(events('observation:received').length, 0);
  await post('observation', { ...contact(), ttlMs: 50, data: { kind: 'media', track: 'mic', ref: 'a', ptsMs: 0 } });
  await wait(80);
  assert.equal((await health()).recentObservations, 0);
  for (let i = 0; i < 33; i++) await post('observation', { ...contact(), id: String(i),
    data: { kind: 'fact', key: 'volume', value: i } });
  assert.equal((await health()).recentObservations, 32);
  await until(() => events('observation:received').length === 34);
});
