import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { createAgentDriverCore, AGENT_WS_PATH } from '../server/agentDriverCore.ts';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { stepAgentDriverInto } from '../src/hooks/renderLoopCore.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import pack from '../src/characters/langcore/pack.json' with { type: 'json' };

async function until(predicate) {
  const end = Date.now() + 3000;
  while (!predicate()) {
    assert.ok(Date.now() < end, 'Timed out waiting for playback');
    await wait(10);
  }
}

async function bridge(t) {
  const root = mkdtempSync(join(tmpdir(), 'agent-ownership-'));
  const core = createAgentDriverCore({ projectRoot: root });
  const server = createServer((req, res) => core.handleHttpRequest(req, res));
  const sockets = new WebSocketServer({ server, path: AGENT_WS_PATH });
  sockets.on('connection', (ws, req) => {
    core.handleWsConnection(ws, new URL(req.url, 'http://localhost').searchParams.get('role'));
  });
  const engines = [];
  t.after(async () => {
    for (const engine of engines) engine.dispose();
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    await core.dispose();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  const base = 'http://' + host + '/api/agent/';
  const url = (role) => 'ws://' + host + AGENT_WS_PATH + '?role=' + role;
  const status = core.getStatus;
  const post = async (path, body) => {
    const res = await fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
    assert.equal(res.status, 200);
    return res.json();
  };
  const connect = async (role) => {
    const before = status().connectedClients;
    const engine = new AgentDriverEngine({
      role,
      getCapabilities: () => ({
        role, characterId: pack.id, availableCharacters: [pack.id],
        expressions: [], props: [], canRecord: typeof MediaRecorder !== 'undefined',
      }),
    });
    engines.push(engine);
    engine.connect(url(role));
    await until(() => status().clients.filter((c) => c.characterId === pack.id).length === before + 1);
    return engine;
  };
  return { base, url, server, root, status, post, connect, sockets };
}

test('MCP drains the final piped command through the bridge into a render frame', { timeout: 10000 }, async (t) => {
  const { connect, base, status } = await bridge(t);
  const studio = await connect('studio');
  const child = spawn(process.execPath, ['scripts/agent-mcp-server.mjs'], {
    env: { ...process.env, AGENT_DRIVER_URL: new URL(base).origin },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => child.kill());
  const closed = once(child, 'close', { signal: t.signal });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  const call = (id, name, args) =>
    JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  child.stdin.end([
    call(1, 'avatar_set_state', { state: 'listening' }),
    call(2, 'avatar_perform', {
      requestId: '眨眼', durationSec: 10,
      keyframes: [{ t: 0, params: { ParamEyeLOpen: 0.25, ParamAngleX: 13 } }],
    }),
  ].join('\n'));
  assert.equal((await closed)[0], 0);
  const replies = stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(replies.map((r) => [r.id, r.result.isError]), [[1, false], [2, false]]);
  await until(() => status().activeRequestId === '眨眼');
  assert.equal(studio.getSemanticState(), 'listening');
  const frame = createDefaultParams();
  assert.equal(stepAgentDriverInto(frame, studio, 1 / 60), true);
  assert.equal(frame.ParamEyeLOpen, 0.25);
  assert.equal(frame.ParamAngleX, 13);
});

test('the same renderer reconnects without replaying work from the lost connection', { timeout: 10000 }, async (t) => {
  const { connect, sockets, post, status } = await bridge(t);
  await connect('studio');
  const initial = status().primaryClientId;
  await post('perform', { requestId: 'old', durationSec: 30 });
  await post('perform', { requestId: 'pending', durationSec: 30 });
  await until(() => status().queueLength === 1);
  const [socket] = sockets.clients;
  socket.terminate();
  await until(() => status().connectedClients === 0);
  await until(() => status().clients.some((c) => c.clientId !== initial && c.characterId === pack.id));
  await post('perform', { requestId: 'new', durationSec: 30 });
  await until(() => status().lastEvent?.requestId === 'new');
  assert.equal(status().activeRequestId, 'new');
  assert.equal(status().queueLength, 0);
});

test('a primary interruption follows pending work across a handoff and preserves role-specific clips', { timeout: 10000 }, async (t) => {
  const { post, connect, status } = await bridge(t);
  const studio = await connect('studio');
  await post('perform', { requestId: 'old', durationSec: 30 });
  await post('perform', { requestId: 'pending', durationSec: 30 });
  await post('perform', { requestId: 'studio-only', target: 'studio', durationSec: 30 });
  await until(() => status().activeRequestId === 'old' && status().queueLength === 2);

  const pet = await connect('pet');
  await post('perform', { requestId: 'new', mode: 'interrupt', durationSec: 30 });
  await until(() => status().activeRequestId === 'new' && status().queueLength === 0);
  await post('interrupt', { target: 'pet' });
  await until(() => status().activeRequestId === 'studio-only');
  assert.equal(status().queueLength, 0);

  studio.setPaused(true);
  await until(() => status().clients.find((c) => c.role === 'studio').paused);
  await post('perform', { requestId: 'pet-active', durationSec: 30 });
  await post('perform', { requestId: 'pet-next', durationSec: 30 });
  await until(() => status().queueLength === 1);
  const state = await post('state', { target: 'studio', state: 'listening' });
  await until(() => status().lastEvent?.requestId === state.requestId);
  assert.equal(status().activeRequestId, 'pet-active');
  assert.equal(status().queueLength, 1);
  pet.dispose();
  await until(() => status().connectedClients === 1);
  assert.equal(status().activeRequestId, null);
  assert.equal(status().queueLength, 0);
});

test('a bystander leaving preserves the live queue and the final owner leaving clears it', { timeout: 10000 }, async (t) => {
  const { post, connect, status } = await bridge(t);
  const studio = await connect('studio');
  const pet = await connect('pet');
  for (const requestId of ['live', 'one', 'two']) {
    await post('perform', { target: 'studio', durationSec: 30, requestId });
  }
  await until(() => status().queueLength === 2);
  pet.dispose();
  await until(() => status().connectedClients === 1);
  assert.equal(status().activeRequestId, 'live');
  assert.equal(status().queueLength, 2);
  studio.dispose();
  await until(() => status().connectedClients === 0);
  assert.equal(status().activeRequestId, null);
  assert.equal(status().queueLength, 0);
});

test('a broadcast mirror finishing cannot clear the active clip of the owner', { timeout: 10000 }, async (t) => {
  const { post, connect, status } = await bridge(t);
  const mirror = await connect('studio');
  const owner = await connect('pet');
  const result = await post('perform', { target: 'all', durationSec: 0.25 });
  assert.equal(result.deliveredTo, 2);
  await until(() => status().lastEvent?.clientId === result.audioOwnerClientId && mirror.isActive());
  await wait(300);
  mirror.sample(createDefaultParams(), 0.016);
  // A same-socket state acknowledgement ensures the mirror's preceding events arrived.
  const ack = await post('state', { target: 'studio', state: 'listening' });
  await until(() => status().lastEvent?.requestId === ack.requestId);
  assert.equal(status().activeRequestId, result.requestId);
  owner.sample(createDefaultParams(), 0.016);
  await until(() => status().activeRequestId === null);
  assert.equal(status().lastEvent.clientId, result.audioOwnerClientId);
});

function recordings(t) {
  // Encode a frame from the default pack. The bridge itself does not require a local encoder.
  const encode = (size) => spawnSync('ffmpeg', [
    '-v', 'error', '-i', 'public/model/avatar.png', '-vf', 'scale=' + size + ':-2',
    '-frames:v', '1', '-pix_fmt', 'yuv420p', '-c:v', 'libvpx', '-threads', '2', '-f', 'webm', 'pipe:1',
  ]);
  const original = encode(96);
  if (original.error?.code === 'ENOENT') return t.skip('ffmpeg is unavailable');
  const newer = encode(128);
  for (const file of [original, newer]) assert.equal(file.status, 0, file.stderr.toString());
  return { original: original.stdout, newer: newer.stdout };
}

async function beginUpload(t, server, url, bytes) {
  const started = once(server, 'request', { signal: t.signal });
  const stream = request(url, { method: 'POST' });
  t.after(() => stream.destroy());
  const response = once(stream, 'response', { signal: t.signal });
  stream.write(bytes.subarray(0, 64));
  await started;
  return async () => {
    stream.end(bytes.subarray(64));
    const [res] = await response;
    res.resume();
    return res.statusCode;
  };
}

async function recordingClient(url, status, legacy = false) {
  const ws = new WebSocket(url('studio'));
  await once(ws, 'message');
  ws.send(JSON.stringify({
    type: 'hello',
    capabilities: {
      role: 'studio', characterId: pack.id, availableCharacters: [pack.id],
      expressions: [], props: [], canRecord: true, ...(!legacy && { supportsPlaybackId: true }),
    },
  }));
  await until(() => status().clients[0].characterId === pack.id);
  return ws;
}

test('a legacy renderer can acknowledge playback but cannot replace a recording by path alone', { timeout: 10000 }, async (t) => {
  const { base, url, status, post } = await bridge(t);
  const ws = await recordingClient(url, status, true);
  assert.equal(status().clients[0].canRecord, false);
  const incoming = once(ws, 'message', { signal: t.signal });
  await post('perform', { requestId: 'line' });
  const { requestId } = JSON.parse((await incoming)[0]);
  const report = (event) => ws.send(JSON.stringify({ type: 'event', requestId, event, ts: Date.now() }));
  report('started');
  await until(() => status().activeRequestId === requestId);
  const rejected = async (body) => {
    const res = await fetch(base + 'perform', { method: 'POST', body: JSON.stringify(body) });
    assert.equal(res.status, 409);
    return (await res.json()).error;
  };
  assert.equal(await rejected({ requestId }), 'REQUEST_ID_IN_USE');
  assert.equal(await rejected({ mode: 'interrupt', record: { outputPath: 'line.webm' } }), 'RECORDING_REQUIRES_PLAYBACK_ID');
  assert.equal(status().activeRequestId, requestId);
  report('done');
  await until(() => status().activeRequestId === null);
  assert.equal((await post('perform', { requestId })).deliveredTo, 1);
});

test('a silent legacy connection cannot accumulate unbounded unacknowledged work', { timeout: 10000 }, async (t) => {
  const { base, url, status, post } = await bridge(t);
  const ws = await recordingClient(url, status, true);
  for (let i = 0; i < 65; i++) await post('perform', {});
  const full = await fetch(base + 'perform', { method: 'POST', body: '{}' });
  assert.equal(full.status, 429);
  assert.equal((await full.json()).deliveredTo, 0);
  ws.close();
  await until(() => status().connectedClients === 0);
  await recordingClient(url, status, true);
  assert.equal((await post('perform', {})).deliveredTo, 1);
});

test('a superseded recording cannot publish even if its upload was already in progress', { timeout: 10000 }, async (t) => {
  const clips = recordings(t);
  if (!clips) return;
  const { base, server, url, root, post, status } = await bridge(t);
  const ws = await recordingClient(url, status);
  const take = async (outputPath) => {
    const incoming = once(ws, 'message', { signal: t.signal });
    await post('perform', { mode: 'interrupt', requestId: 'retry', record: { outputPath } });
    const [raw] = await incoming;
    const { playbackId } = JSON.parse(raw);
    return base + 'upload-export?' + new URLSearchParams({ path: outputPath, playbackId });
  };
  const oldUrl = await take('exports/take.webm');
  const finishOld = await beginUpload(t, server, oldUrl, clips.original);
  const nextUrl = await take('take.webm');
  const saved = await fetch(nextUrl, { method: 'POST', body: clips.newer });
  assert.equal(saved.status, 200);
  assert.equal(await finishOld(), 409);
  assert.equal((await fetch(oldUrl, { method: 'POST', body: clips.original })).status, 409);
  assert.deepEqual(readdirSync(join(root, 'exports')), ['take.webm']);
  assert.deepEqual(readFileSync(join(root, 'exports', 'take.webm')), clips.newer);
});

test('a direct stream cannot reclaim a completed export, and stop leaves finished clips saving', { timeout: 10000 }, async (t) => {
  const clips = recordings(t);
  if (!clips) return;
  const { base, server, url, root, post, status } = await bridge(t);
  const direct = base + 'upload-export?path=exports/take.webm';
  const finishDirect = await beginUpload(t, server, direct, clips.original);
  const ws = await recordingClient(url, status);
  const incoming = once(ws, 'message', { signal: t.signal });
  await post('perform', { record: { outputPath: 'take.webm' } });
  const { requestId, playbackId } = JSON.parse((await incoming)[0]);
  const report = (event) => ws.send(JSON.stringify({ type: 'event', requestId, playbackId, event, ts: Date.now() }));
  report('started');
  report('done');
  await until(() => status().lastEvent?.event === 'done');
  const finishManaged = await beginUpload(t, server, direct + '&playbackId=' + playbackId, clips.newer);
  await post('stop', {});
  assert.equal(await finishManaged(), 200);
  report('exported');
  await until(() => status().lastEvent?.event === 'exported');
  assert.equal(await finishDirect(), 409);
  assert.deepEqual(readdirSync(join(root, 'exports')), ['take.webm']);
  assert.deepEqual(readFileSync(join(root, 'exports', 'take.webm')), clips.newer);
  assert.equal((await fetch(direct, { method: 'POST', body: clips.original })).status, 200);
});

test('a disconnected owner may finish only a completed recording with no newer claim', { timeout: 10000 }, async (t) => {
  const clips = recordings(t);
  if (!clips) return;
  const { base, url, server, root, post, status } = await bridge(t);
  const take = async (ws, outputPath, done) => {
    const incoming = once(ws, 'message', { signal: t.signal });
    await post('perform', { record: { outputPath } });
    const { requestId, playbackId } = JSON.parse((await incoming)[0]);
    const report = (event) => ws.send(JSON.stringify({ type: 'event', requestId, playbackId, event, ts: Date.now() }));
    report('started');
    if (done) report('done');
    await until(() => status().lastEvent?.requestId === requestId && status().lastEvent.event === (done ? 'done' : 'started'));
    return base + 'upload-export?' + new URLSearchParams({ path: outputPath, playbackId });
  };
  const first = await recordingClient(url, status);
  const finished = await take(first, 'finished.webm', true);
  const finish = await beginUpload(t, server, finished, clips.original);
  const old = await take(first, 'retry.webm', true);
  const unfinished = await take(first, 'incomplete.webm', false);
  first.terminate();
  await until(() => status().connectedClients === 0);
  const second = await recordingClient(url, status);
  const replacement = await take(second, 'exports/retry.webm', true);
  const upload = async (endpoint, body) => (await fetch(endpoint, { method: 'POST', body })).status;
  assert.equal(await upload(unfinished, clips.original), 409);
  assert.equal(await upload(old, clips.original), 409);
  assert.equal(await finish(), 200);
  assert.equal(await upload(finished, clips.newer), 409);
  assert.equal(await upload(replacement, clips.newer), 200);
  assert.deepEqual(readdirSync(join(root, 'exports')).sort(), ['finished.webm', 'retry.webm']);
  assert.deepEqual(readFileSync(join(root, 'exports', 'finished.webm')), clips.original);
  assert.deepEqual(readFileSync(join(root, 'exports', 'retry.webm')), clips.newer);
});
