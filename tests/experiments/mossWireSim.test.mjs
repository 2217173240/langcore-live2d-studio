import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createAgentDriverCore } from '../../server/agentDriverCore.ts';
import { createMossWire, MAX_OUTPUT_BYTES } from '../../server/mossWire.ts';
import { createVoiceBridgeServer, mountVoiceBridge } from '../../server/voiceSession.ts';
import { createMossLiveSimServer } from '../../scripts/experiments/moss-live-sim-server.mjs';
import { createMossPcmAdapter } from '../../scripts/experiments/moss-pcm-adapter.mjs';
import { createTaskController, inspectLocalRig } from '../../scripts/experiments/task-controller.mjs';

async function until(read) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const value = read();
    if (value) return value;
    await wait(5);
  }
  assert.fail('Timed out waiting for ' + read);
}

function peer(url, origin) {
  const ws = new WebSocket(url, { origin });
  const frames = [];
  ws.on('message', (raw, binary) => frames.push(binary ? raw : JSON.parse(raw.toString())));
  return {
    ws, frames,
    send: m => ws.send(Buffer.isBuffer(m) ? m : JSON.stringify(m)),
    event: (action, predicate = () => true) => until(() =>
      frames.find(m => (m.action ?? m.type) === action && predicate(m.data ?? m))),
  };
}

async function local(t, options = {}, query = '') {
  const sim = await createMossLiveSimServer({ requireAuth: true, chunkIntervalMs: 20 });
  const bridge = await createVoiceBridgeServer({ mode: 'sim', upstreamUrl: sim.url, maxDurationSec: 25, ...options });
  const browser = peer(bridge.url + query, bridge.origin);
  t.after(async () => {
    browser.ws.terminate();
    await bridge.close();
    await sim.close();
  });
  await browser.event('voice:ready');
  return { ...browser, sim, bridge, log: sim.sessions[0] };
}

const run = { run_id: 'run_1', turn_id: 'turn_1' };
const chunk = (n, ids = run) => ({ type: 'playout:receipt',
  receipt: { action: 'playback.chunk.completed', ...ids, chunk_id: 'chunk_' + n } });
const cue = cue => ({ action: 'sim.control', cue });
const pulse = Buffer.alloc(640, 0x20);
const silence = Buffer.alloc(640);

test('client dispatch forwards each tool result once without sending avatar HTTP requests', async t => {
  const { bridge, log, send, event, frames } = await local(t, {}, '?mode=sim&maxDurationSec=10&avatarDispatch=client');
  const requests = [];
  bridge.server.on('request', req => requests.push(req.url));
  send(cue('count'));
  await event('session.delegation.created');
  const calls = frames.filter(m => m.action === 'response.function_call_arguments.done').map(m => m.data);
  assert.deepEqual(calls.map(call => call.name), ['avatar_express', 'avatar_gesture', 'avatar_look_at']);
  for (const { call_id, name } of calls) {
    send({ type: 'tool:result', call_id, output: { browser: name } });
    send({ type: 'tool:result', call_id, output: { duplicate: true } });
  }
  await until(() => log.received.filter(m => m.action === 'response.create').length === calls.length);
  send({ type: 'session.close' });
  await event('session.closed');
  const outputs = log.received.filter(m => m.action === 'conversation.item.create');
  assert.deepEqual(outputs.map(m => [m.item.call_id, JSON.parse(m.item.output)]),
    calls.map(call => [call.call_id, { browser: call.name }]));
  assert.deepEqual(requests, []);
  assert.equal(frames.some(m => m.type === 'voice:error' || m.action === 'error'), false);
});

test('task revisions can be retried and only the new revision can be approved', async t => {
  const { send, event, log } = await local(t, { simTaskADelayMs: 5000 }, '?avatarDispatch=client');
  send(cue('count'));
  await event('session.delegation.created');
  const change = { type: 'task:revise', taskId: 'A', objective: 'Count textures', idempotencyKey: 'A-v2' };
  send(change);
  send(change);
  send({ type: 'task:approve', taskId: 'A', revision: 1 });
  await event('voice:error', m => m.code === 'TASK_UNAVAILABLE');
  await event('session.commentary.appended', d => d.delegation_id === 'B');
  const completed = log.appends.filter(m => m.status === 'completed');
  assert.deepEqual(completed.map(m => [m.delegation_id, m.status]), [['B', 'completed']]);
});

test('real duplex loopback: gesture during counting, interruption, task correction, final usage', async t => {
  const sim = await createMossLiveSimServer({ requireAuth: true });
  const agent = createAgentDriverCore({ projectRoot: process.cwd() });
  const server = createServer((req, res) => agent.handleHttpRequest(req, res));
  const studio = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (req.url === '/ws/agent-driver') {
      studio.handleUpgrade(req, socket, head, ws => agent.handleWsConnection(ws, 'studio'));
    }
  });
  const dispose = await mountVoiceBridge(server, {
    mode: 'sim', upstreamUrl: sim.url, maxDurationSec: 25, simTaskADelayMs: 5000,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  const origin = 'http://' + host;
  const avatar = peer('ws://' + host + '/ws/agent-driver', origin);
  await avatar.event('welcome');
  avatar.send({
    type: 'capabilities',
    capabilities: {
      role: 'studio', characterId: 'langcore', availableCharacters: ['langcore'],
      expressions: ['happy', 'neutral'], props: [], canRecord: true,
      supportsPlaybackId: true, supportsScopedInterrupt: true, supportsParallelGesture: true,
    },
  });
  const browser = peer('ws://' + host + '/ws/voice', origin);
  const { frames, send, event } = browser;
  t.after(async () => {
    browser.ws.terminate();
    avatar.ws.terminate();
    await dispose();
    studio.close();
    await agent.dispose();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await sim.close();
  });
  await event('voice:ready');
  const log = sim.sessions[0];
  assert.deepEqual(log.received.map(m => m.action), ['attach_session', 'session.update', 'media.configure']);
  assert.deepEqual(log.received[0], { action: 'attach_session', session_id: null,
    memory_scope: 'session', delegation: { type: 'client' } });
  assert.deepEqual(new Set(log.received[1].session.tools.map(t => t.execution_mode)),
    new Set(['sync', 'async_query', 'async_effect']));
  assert.equal(log.received[1].session.tools.some(t => t.name === 'web_search'), false);
  assert.deepEqual(frames.map(m => m.action ?? m.type),
    ['session_attached', 'session.updated', 'media.configured', 'voice:ready']);

  send(pulse);
  send(silence);
  const a = (await event('session.delegation.created')).data;
  assert.equal(a.delegation.id, 'A');
  await event('session.thinking.appended', d => d.delegation_id === 'A');
  // Raw client appends bypassing the authoritative server task controller are rejected.
  send({ action: 'session.thinking.append', event_id: 'raw-client',
    delegation_id: 'A', content: 'Bypass attempt' });
  await event('voice:error', m => m.code === 'RAW_APPEND_FORBIDDEN');
  await avatar.event('perform', m => m.payload.track === 'gesture' &&
    m.payload.keyframes?.some(frame => frame.params?.ParamAngleY === -12));
  const calls = frames.filter(m => m.action === 'response.function_call_arguments.done');
  assert.deepEqual(calls.map(m => m.data.name), ['avatar_express', 'avatar_gesture', 'avatar_look_at']);
  assert.equal(frames.some(m => m.action === 'response.audio.done'), false);
  const contexts = frames.filter(m => m.action === 'response.audio.context');
  assert.ok(contexts.length >= 2);
  for (const ctx of contexts) {
    const pcm = frames[frames.indexOf(ctx) + 1];
    assert.equal(pcm.length, 38400);
    assert.equal(pcm[0], 0);
    assert.ok(pcm.some(byte => byte !== 0));
  }
  send(pulse);
  const stop = await event('response.audio.stop');
  assert.deepEqual(stop.data, { ...run, reason: 'user_interrupt' });
  assert.equal(log.received.some(m => m.action.startsWith('playback.')), false);
  send(chunk(2));
  send(chunk(1));
  send(chunk(1));
  const partialFrames = 2400;
  for (const ms of [450, -1, 0.001, partialFrames / 48, 300]) {
    send({ type: 'playout:stopped', ...run, played_audio_ms: ms });
  }
  const interrupted = await event('response.interrupted');
  assert.equal(interrupted.data.text, 'one t');
  assert.deepEqual(log.received.filter(m => m.action.startsWith('playback.')), [
    { action: 'playback.chunk.completed', ...run, chunk_id: 'chunk_1' },
    { action: 'playback.stopped', ...run, played_audio_ms: 50 },
  ]);
  assert.equal(log.inputFrames, 960);
  send({ type: 'task:revise', taskId: 'A', objective: 'Count textures', idempotencyKey: 'revise-B' });
  await event('session.delegation.cancelled');
  const b = (await event('session.delegation.created', d => d.delegation.id === 'B')).data;
  assert.equal(b.delegation.id, 'B');
  await event('session.commentary.appended', d => d.delegation_id === 'B');
  const finalB = await event('task:snapshot', m => m.task?.taskId === 'B' && m.task?.delivery === 'acknowledged');
  assert.equal(finalB.task.status, 'succeeded');
  const completedAppends = log.appends.filter(m => m.status === 'completed');
  assert.deepEqual(completedAppends.map(m => [m.delegation_id, m.status]), [['B', 'completed']]);
  assert.ok(JSON.parse(completedAppends[0].content).layers > 0);
  await until(() => log.received.filter(m => m.action === 'response.create').length === 3);
  for (const { data: call } of calls) {
    const output = log.received.find(m => m.item?.call_id === call.call_id);
    assert.deepEqual(JSON.parse(output.item.output), { dispatched: true });
    assert.ok(frames.some(m => m.action === 'conversation.item.created' && m.data.item.call_id === call.call_id));
    assert.ok(log.received.some(m => m.response?.call_ids[0] === call.call_id));
  }
  assert.equal(log.sent.some(m => m.action === 'error'), false);
  send({ action: 'session.close' });
  send({ action: 'session.close' });
  const closed = await event('session.closed');
  assert.equal(closed.data.usage.audio_duration_ms, 2400);
  assert.equal(log.received.filter(m => m.action === 'session.close').length, 1);
  assert.equal((await (await fetch(origin + '/api/agent/status')).json()).connectedClients, 1);
});

test('zero before first chunk, then six raw chunks and exactly one completion on the same connection', async t => {
  const { event, frames, send, log } = await local(t, { taggedV1: true, simTaskADelayMs: 0 });
  send(cue('stop-before-first'));
  assert.equal((await event('response.interrupted')).data.text, '');
  assert.deepEqual(log.received.at(-1), { action: 'playback.stopped', ...run, played_audio_ms: 0 });
  send(pulse);
  const ids = { run_id: 'run_2', turn_id: 'turn_2' };
  await event('response.audio.done');
  assert.equal(log.inputFrames, 320);
  assert.equal(log.received.filter(m => m.action === 'playback.completed').length, 0);
  assert.equal(frames.filter(Buffer.isBuffer).length, 6);
  for (let n = 1; n <= 6; n++) {
    send(chunk(n, ids));
    send(chunk(n, ids));
  }
  send({ type: 'playout:stopped', ...ids, played_audio_ms: 0 });
  await event('response.ended');
  const receipts = log.received.filter(m => m.run_id === ids.run_id);
  assert.deepEqual(receipts, [...Array.from({ length: 6 }, (_, i) => chunk(i + 1, ids).receipt),
    { action: 'playback.completed', ...ids }]);
  await event('session.commentary.appended', d => d.delegation_id === 'A');
  const completed = log.appends.filter(m => m.status === 'completed');
  assert.equal(completed.length, 1);
  assert.ok(JSON.parse(completed[0].content).textures > 0);
});

test('no reliable playback progress stays unknown, append IDs bind content and count Unicode characters', async t => {
  const sent = [];
  const wire = createMossWire({ send: frame => sent.push(frame), emit: () => {} });
  wire.open();
  wire.receive({ action: 'session_attached', data: { session_id: 's', delegation: 'client', memory_scope: 'session', error: '' } });
  wire.receive({ action: 'session.updated', data: { error: '', tools: sent[1].session.tools.map(t => t.name) } });
  wire.receive({ action: 'media.configured', data: { error: '', playback: 'client',
    input_audio: { format: 'pcm16', sample_rate: 16000, channels: 1, framing: 's16le' },
    output_audio: { format: 'pcm16', sample_rate: 48000, channels: 1, framing: 's16le' } } });
  wire.receive({ action: 'session.delegation.created', data: { event_id: 'ev-1', owner_turn_id: 't1',
    delegation: { id: 'A', type: 'delegation', target: 'client' }, objective: 'Inspect rig' } });
  const message = { action: 'session.commentary.append', status: 'in_progress', event_id: 'progress',
    delegation_id: 'A', content: '🟢'.repeat(2000) };
  assert.equal(wire.append(message), true);
  assert.equal(wire.append(message), true);
  assert.equal(wire.append({ ...message, content: 'conflict' }), false);
  assert.equal(wire.append({ ...message, event_id: 'too-long', content: message.content + 'a' }), false);
  assert.equal(sent.filter(m => m.action === 'session.commentary.append').length, 1);

  const { event, send, log } = await local(t, { simTaskADelayMs: 5000 });
  send(cue('count'));
  await event('session.delegation.created');
  send(message);
  await event('voice:error', m => m.code === 'RAW_APPEND_FORBIDDEN');
  send(cue('barge-in'));
  await event('response.audio.stop');
  send({ type: 'playout:stopped', ...run });
  assert.equal((await event('response.interrupted')).data.progress_unknown, true);
  assert.deepEqual(log.received.at(-1), { action: 'playback.stopped', ...run });
});

test('hard budget retires input, closes once and preserves final usage', async t => {
  const { event, log, frames } = await local(t, { maxDurationSec: 0.2 });
  const closed = await event('session.closed');
  assert.equal(closed.data.usage.total_duration_ms, 2400);
  assert.equal(frames.at(-2).reason, 'duration_limit');
  assert.equal(log.received.at(-1).action, 'session.close');
});

test('local cancellation blocks pending callbacks and client loss still ends the upstream session', async t => {
  const { ws, event, send, log, bridge } = await local(t, { simTaskADelayMs: 5000 });
  send(cue('count'));
  await event('session.delegation.created');
  send({ type: 'task:cancel', taskId: 'A', revision: 1 });
  send({ action: 'session.commentary.append', event_id: 'stale', delegation_id: 'A',
    content: 'late delivery', status: 'completed' });
  await event('voice:error', m => m.code === 'RAW_APPEND_FORBIDDEN');
  assert.equal(log.appends.filter(m => m.status === 'completed').length, 0);
  ws.terminate();
  await bridge.close();
  assert.equal(log.received.filter(m => m.action === 'session.close').length, 1);
  assert.equal(log.sent.at(-1).action, 'session.closed');
});

async function rejected(url, options) {
  const socket = new WebSocket(url, options);
  const [, response] = await once(socket, 'unexpected-response');
  response.resume();
  return response.statusCode;
}

test('strict Host and Origin, one owner, simulator auth and upstream allowlist', async t => {
  const { bridge, sim } = await local(t);
  assert.equal(await rejected(bridge.url, { origin: 'https://invalid.example' }), 403);
  assert.equal(await rejected(bridge.url, { origin: bridge.origin, headers: { Host: 'localhost' } }), 403);
  assert.equal(await rejected(bridge.url), 403);
  assert.equal(await rejected(bridge.url, { origin: bridge.origin }), 409);
  assert.equal(await rejected(sim.url), 401);
  assert.equal(sim.sessions.length, 1);
  for (const upstreamUrl of ['ws://localhost:4000', 'ws://127.0.0.1:1@invalid.example',
    'ws://127.0.0.1:1234/other', 'wss://api.moss.cn/v1/realtime?model=other']) {
    for (const mode of ['sim', 'moss-live']) {
      await assert.rejects(createVoiceBridgeServer({ mode, upstreamUrl }), /INVALID_UPSTREAM/);
    }
  }
  await assert.rejects(createVoiceBridgeServer({ mode: 'sim', maxDurationSec: Infinity }), /INVALID_DURATION/);
});

test('missing credentials fail locally with a fixed structured message', async t => {
  const bridge = await createVoiceBridgeServer({ mode: 'moss-live', apiKey: '' });
  t.after(() => bridge.close());
  const browser = peer(bridge.url, bridge.origin);
  await once(browser.ws, 'close');
  assert.deepEqual(browser.frames, [{ type: 'voice:error', code: 'MISSING_API_KEY' }]);
});

test('a missing live key leaves the lazy simulator available across reconnects', async t => {
  const bridge = await createVoiceBridgeServer({ mode: 'sim', apiKey: '' });
  t.after(() => bridge.close());
  const live = peer(bridge.url + '?mode=moss-live', bridge.origin);
  await once(live.ws, 'close');
  assert.deepEqual(live.frames, [{ type: 'voice:error', code: 'MISSING_API_KEY' }]);
  for (const sessionId of ['sim_1', 'sim_2']) {
    const browser = peer(bridge.url + '?mode=sim&maxDurationSec=10&avatarDispatch=client', bridge.origin);
    const start = { type: 'voice:start', mode: 'sim', maxDurationSec: 10, scenario: 'normal' };
    browser.ws.once('open', () => browser.send(start));
    assert.equal((await browser.event('voice:ready')).sessionId, sessionId);
    browser.send(start);
    browser.send({ type: 'voice:start', mode: 'sim' });
    browser.send({ ...start, mode: 'moss-live' });
    browser.send({ ...start, maxDurationSec: 11 });
    browser.send({ type: 'session.close' });
    await once(browser.ws, 'close');
    assert.deepEqual(browser.frames.filter(m => m.type === 'voice:error').map(m => m.code),
      ['START_MISMATCH', 'START_MISMATCH']);
    assert.equal(browser.frames.filter(m => m.type === 'voice:ready').length, 1);
    assert.equal(browser.frames.at(-1).action, 'session.closed');
  }
});

test('invalid query values fail before upgrade and a request can only narrow the server budget', async t => {
  const bridge = await createVoiceBridgeServer({ mode: 'sim', maxDurationSec: 0.3, apiKey: '' });
  t.after(() => bridge.close());
  for (const query of ['mode=evil', 'mode=', 'mode=sim&mode=moss-live', 'avatarDispatch=bad',
    'maxDurationSec=', 'maxDurationSec=0', 'maxDurationSec=-1', 'maxDurationSec=Infinity', 'maxDurationSec=NaN']) {
    assert.equal(await rejected(bridge.url + '?' + query, { origin: bridge.origin }), 400, query);
  }
  for (const duration of [999999, 0.1]) {
    const browser = peer(bridge.url + '?maxDurationSec=' + duration, bridge.origin);
    await browser.event('voice:ready');
    browser.send({ type: 'voice:start', mode: 'sim', maxDurationSec: Math.min(duration, 0.3) });
    await browser.event('session.closed');
    assert.equal(browser.frames.at(-2).reason, 'duration_limit');
    assert.equal(browser.frames.some(m => m.type === 'voice:error'), false);
  }
});

test('simulator rejects premature media, out-of-order confirmations, impossible progress and stale callbacks', async t => {
  const sim = await createMossLiveSimServer({ chunkIntervalMs: 20 });
  const raw = peer(sim.url);
  t.after(async () => { raw.ws.terminate(); await sim.close(); });
  await once(raw.ws, 'open');
  raw.send(pulse);
  await raw.event('error', d => d.error.code === 'invalid_audio');
  raw.send({ action: 'media.configure' });
  await raw.event('error', d => d.error.code === 'invalid_handshake');
  const wire = createMossWire({ send: raw.send, emit() {} });
  wire.open();
  raw.ws.on('message', (data, binary) => {
    if (wire.state !== 'live') wire.receive(binary ? data : JSON.parse(data.toString()));
  });
  await until(() => wire.state === 'live');
  raw.send(cue('count'));
  await raw.event('session.delegation.created');
  raw.send(cue('barge-in'));
  await raw.event('response.audio.stop');
  raw.send(chunk(2).receipt);
  await raw.event('error', d => d.error.code === 'invalid_chunk_order');
  raw.send(chunk(1).receipt);
  raw.send({ action: 'playback.stopped', ...run, played_audio_ms: 450 });
  await raw.event('error', d => d.error.code === 'invalid_played_audio_ms');
  raw.send({ action: 'playback.stopped', ...run, played_audio_ms: 50 });
  await raw.event('response.interrupted');
  const progress = { action: 'session.thinking.append', event_id: 'a', delegation_id: 'A', content: 'Active' };
  raw.send(progress);
  raw.send(progress);
  raw.send(cue('revise'));
  raw.send({ ...progress, event_id: 'late' });
  await raw.event('error', d => d.error.code === 'unknown_delegation_id');
  assert.equal(sim.sessions[0].appends.length, 1);
  assert.equal(raw.frames.filter(m => m.action === 'session.thinking.appended').length, 2);
});

function wireSession(change = {}) {
  const sent = [], emitted = [];
  const wire = createMossWire({ send: m => sent.push(m), emit: m => emitted.push(m) });
  const receive = (action, data) => wire.receive({ action, data });
  const mic = [];
  wire.open();
  receive('session_attached', { session_id: 's', memory_scope: 'session', delegation: 'client', ...change.attached });
  mic.push(wire.microphone(pulse));
  receive('session.updated', { error: '', tools: sent[1]?.session?.tools.map(t => t.name), ...change.updated });
  mic.push(wire.microphone(pulse));
  const mono = { channels: 1, framing: 's16le', format: 'pcm16' };
  receive('media.configured', { error: '', playback: 'client', input_audio: { ...mono, sample_rate: 16000 },
    output_audio: { ...mono, sample_rate: 48000 }, ...change.media });
  assert.deepEqual(mic, [false, false]);
  return { wire, sent, emitted, receive };
}

test('no live transition on denied delegation, configuration errors, tool mismatch, or wrong playback format', () => {
  for (const change of [{ attached: { delegation: 'none' } }, { updated: { error: 'invalid_tool' } },
    { updated: { tools: [] } }, { media: { error: 'invalid_media' } }, { media: { playback: 'server' } },
    { media: { input_audio: { sample_rate: 48000 } } }]) {
    const { wire, sent } = wireSession(change);
    assert.equal(wire.state, 'closing');
    assert.equal(wire.microphone(pulse), false);
    assert.equal(sent.at(-1).action, 'session.close');
  }
});

test('raw PCM preserves byte zero and rejects unpaired, intervening, odd and oversized frames', () => {
  for (const fault of ['orphan', 'intervening', 'odd', 'oversize']) {
    const { wire, sent, emitted, receive } = wireSession();
    assert.equal(wire.microphone(pulse), true);
    assert.deepEqual(sent.at(-1), pulse);
    receive('response.created', run);
    receive('response.audio.started', run);
    const context = { ...run, chunk_id: 'q' };
    const bytes = Buffer.from([0, 128, 255, 127]);
    for (let i = 0; i < 2; i++) {
      receive('response.audio.context', context);
      wire.receive(bytes);
    }
    assert.deepEqual(emitted.filter(Buffer.isBuffer), [bytes]);
    if (fault !== 'orphan') receive('response.audio.context', { ...run, chunk_id: 'bad' });
    if (fault === 'intervening') receive('response.audio.done', run);
    else wire.receive(Buffer.alloc(fault === 'odd' ? 3 : fault === 'oversize' ? MAX_OUTPUT_BYTES + 2 : 2));
    assert.equal(wire.state, 'closing');
    assert.equal(sent.at(-1).action, 'session.close');
  }
});

test('a duplicate tool invocation or mismatched item acknowledgement cannot start a second response', () => {
  const { receive, wire, sent, emitted } = wireSession();
  const call = { call_id: 'call_1', name: 'avatar_express', arguments: '{"expression":"smile"}' };
  receive('response.function_call_arguments.done', call);
  receive('response.function_call_arguments.done', call);
  assert.equal(emitted.filter(m => m.action === 'response.function_call_arguments.done').length, 1);
  assert.equal(wire.toolResult(call.call_id, { dispatched: true }), true);
  assert.equal(wire.toolResult(call.call_id, { dispatched: true }), false);
  const item = { type: 'function_call_output', call_id: call.call_id };
  receive('conversation.item.created', { item: { ...item, call_id: 'other' } });
  assert.equal(sent.at(-1).action, 'conversation.item.create');
  receive('conversation.item.created', { item });
  receive('conversation.item.created', { item });
  assert.deepEqual(sent.filter(m => m.action === 'response.create'),
    [{ action: 'response.create', response: { call_ids: ['call_1'] } }]);
});

test('offline adapter emits a single legal zero on early stop without permanently retiring output', () => {
  const events = [];
  const adapter = createMossPcmAdapter({ player: { sampleRate: 48000 }, onEvidence: e => events.push(e) });
  const receive = (action, data) => adapter.event({ action, data });
  receive('session_attached', { session_id: 's', memory_scope: 'session', delegation: 'client' });
  receive('session.updated', {});
  receive('response.created', run);
  assert.equal(receive('response.audio.stop', run), true);
  assert.equal(adapter.cutCurrentRun(run.run_id, run.turn_id), false);
  assert.equal(adapter.outputGated, false);
  assert.equal(events.filter(e => e.type === 'playback.stopped').length, 1);
  assert.equal(events.at(-1).played_audio_ms, 0);
});
