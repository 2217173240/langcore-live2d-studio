import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { stepAgentDriverInto } from '../src/hooks/renderLoopCore.ts';
import { AGENT_QUEUE_CAPACITY } from '../src/types/agentDriver.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import pack from '../src/characters/langcore/pack.json' with { type: 'json' };
import { bridge, until } from './agentPlaybackBridge.mjs';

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

test('mouth-only and paused playback leave blinking to the render loop', { timeout: 10000 }, async (t) => {
  const { base, connect, post, status } = await bridge(t);
  const studio = await connect('studio');
  const frame = createDefaultParams();
  const eyes = frame.ParamEyeLOpen;
  assert.equal(stepAgentDriverInto(frame, null, 1 / 60), false);
  const clip = await post('perform', {
    durationSec: 10, keyframes: [{ t: 0, params: { ParamMouthOpenY: 0.5 } }],
  });
  await until(() => status().activeRequestId === clip.requestId);
  assert.equal(stepAgentDriverInto(frame, studio, 1 / 60), false);
  assert.equal(frame.ParamMouthOpenY, 0.5);
  assert.equal(frame.ParamEyeLOpen, eyes);
  studio.setPaused(true);
  const paused = createDefaultParams();
  assert.equal(stepAgentDriverInto(paused, studio, 1 / 60), false);
  assert.deepEqual(paused, createDefaultParams());

  await until(() => status().clients.some(c => c.role === 'studio' && c.paused));
  const command = { target: 'studio', durationSec: 10, keyframes: [{ t: 0, params: { ParamAngleX: 13 } }] };
  const rejected = await fetch(base + 'perform', { method: 'POST', body: JSON.stringify(command) });
  assert.equal(rejected.status, 409);
  const rejectedBody = await rejected.json();
  assert.equal(rejectedBody.error, 'CLIENT_PAUSED');
  assert.equal(rejectedBody.deliveredTo, 0);

  studio.setPaused(false);
  await until(() => status().primaryClientId !== null);
  const accepted = await post('perform', command);
  await until(() => status().activeRequestId === accepted.requestId);
  stepAgentDriverInto(paused, studio, 1 / 60);
  assert.equal(paused.ParamAngleX, 13);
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
  const { post, connect, status, sockets } = await bridge(t);
  await connect('studio');
  const [owner] = sockets.clients;
  const pet = await connect('pet');
  for (const requestId of ['live', 'one', 'two']) {
    await post('perform', { target: 'studio', durationSec: 30, requestId });
  }
  await until(() => status().queueLength === 2);
  pet.dispose();
  await until(() => status().connectedClients === 1);
  assert.equal(status().activeRequestId, 'live');
  assert.equal(status().queueLength, 2);
  // A close handshake removes the socket from dispatch before its close
  // callback runs. Every field in this snapshot must describe the same owners.
  owner.close();
  const closing = status();
  assert.equal(closing.connectedClients, 0);
  assert.equal(closing.activeRequestId, null);
  assert.equal(closing.queueLength, 0);
  await until(() => sockets.clients.size === 0);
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

for (const [legacy, mode] of [[true, 'queue'], [false, 'queue'], [false, 'interrupt']]) {
  test(`a silent ${legacy ? 'legacy' : 'modern'} renderer cannot accumulate unacknowledged ${mode} requests`,
    { timeout: 10000 }, async (t) => {
      const { base, url, status, post } = await bridge(t);
      const ws = await recordingClient(url, status, legacy);
      const received = [];
      ws.on('message', raw => received.push(JSON.parse(raw)));
      for (let i = 0; i <= AGENT_QUEUE_CAPACITY; i++) await post('perform', { mode });
      for (const nextMode of ['queue', 'interrupt']) {
        const full = await fetch(base + 'perform', { method: 'POST', body: JSON.stringify({ mode: nextMode }) });
        assert.equal(full.status, 429);
        assert.equal((await full.json()).deliveredTo, 0);
      }
      const marker = await post('state', { state: 'listening' });
      await until(() => received.some(m => m.requestId === marker.requestId));
      const sent = received.filter(m => m.type === 'perform');
      assert.equal(sent.length, AGENT_QUEUE_CAPACITY + 1);
      // A rejected interrupt must not invalidate the last accepted request.
      const { requestId, playbackId } = sent.at(-1);
      ws.send(JSON.stringify({ type: 'event', event: 'started', requestId, playbackId: legacy ? undefined : playbackId }));
      await until(() => status().activeRequestId === requestId);
      if (!legacy) assert.equal((await post('perform', {})).deliveredTo, 1);
      ws.close();
      await until(() => status().connectedClients === 0);
      await recordingClient(url, status, legacy);
      assert.equal((await post('perform', {})).deliveredTo, 1);
    });
}

test('an acknowledged full queue still accepts replacements and can be interrupted', { timeout: 10000 }, async t => {
  const { connect, post, status } = await bridge(t);
  await connect('studio');
  await post('perform', { requestId: 'active', durationSec: 30 });
  for (let i = 0; i < AGENT_QUEUE_CAPACITY; i++) await post('perform', { durationSec: 30 });
  await until(() => status().activeRequestId === 'active' && status().queueLength === AGENT_QUEUE_CAPACITY);
  const extra = await post('perform', { durationSec: 30 });
  await until(() => status().lastEvent?.requestId === extra.requestId);
  assert.equal(status().queueLength, AGENT_QUEUE_CAPACITY);
  const replacement = await post('perform', { mode: 'interrupt', durationSec: 30 });
  await until(() => status().activeRequestId === replacement.requestId);
  assert.equal(status().queueLength, 0);
});

test('queued receipts alone cannot grow the live playback list indefinitely', { timeout: 10000 }, async t => {
  const { base, url, status } = await bridge(t);
  const ws = await recordingClient(url, status);
  ws.on('message', raw => {
    const { type, requestId, playbackId } = JSON.parse(raw);
    if (type === 'perform') ws.send(JSON.stringify({ type: 'event', requestId, playbackId, event: 'queued' }));
  });
  // Even a renderer that never retires a clip should fit within its own
  // active clip + FIFO and the bridge's outstanding delivery window.
  const capacity = AGENT_QUEUE_CAPACITY + 1;
  for (let i = 1; i <= 2 * capacity + 1; i++) {
    const response = await fetch(base + 'perform', { method: 'POST', body: '{}' });
    const reply = await response.json();
    if (response.status === 429) {
      assert.equal(reply.error, 'CLIENT_QUEUE_FULL');
      assert.equal(reply.deliveredTo, 0);
      return;
    }
    assert.equal(response.status, 200);
    if (i % capacity === 0) await until(() => status().lastEvent?.requestId === reply.requestId);
  }
  assert.fail('queued clips accumulated past both windows');
});

test('a recording failure remains visible after playback ends, including when a request ID is reused', async t => {
  const { base, url, post, status } = await bridge(t);
  const ws = await recordingClient(url, status);
  const start = async () => {
    const incoming = once(ws, 'message', { signal: t.signal });
    await post('perform', { requestId: 'take', record: { outputPath: 'take.webm' } });
    const { playbackId, requestId } = JSON.parse((await incoming)[0]);
    return (event, extra) => ws.send(JSON.stringify({ type: 'event', requestId, playbackId, event, ts: Date.now(), ...extra }));
  };
  const previous = await start();
  const latest = await start();
  const read = async () => (await (await fetch(base + 'status')).json()).latestRecording;
  previous('error', { component: 'recording', detail: 'old capture failed' });
  previous('done');
  latest('started');
  await until(() => status().activeRequestId === 'take');
  assert.equal((await read()).state, 'pending');
  latest('error', { component: 'recording', detail: 'frames stopped' });
  latest('done');
  await until(() => status().lastEvent?.event === 'done');
  assert.deepEqual(await read(), { requestId: 'take', state: 'error', detail: 'frames stopped' });
});

test('operations isolate two reverse-order exports sharing a request ID and hide upload credentials', async t => {
  const { base, url, status, post, root } = await bridge(t);
  const ws = await recordingClient(url, status);
  const clips = recordings(t);
  if (!clips) return;
  async function take(outputPath) {
    const delivery = once(ws, 'message');
    const accepted = await post('perform', { requestId: 'shared', record: { outputPath } });
    const message = JSON.parse((await delivery)[0]);
    assert.equal(accepted.operationId, message.operationId);
    assert.deepEqual(message.deliveryRole, { reportingOwner: true, audibleOwner: false });
    assert.equal(message.allowAudio, true);
    assert.doesNotMatch(JSON.stringify(accepted), /playbackId/);
    const { playbackId, requestId, operationId } = message;
    const report = event => ws.send(JSON.stringify({ type: 'event', event, requestId, playbackId }));
    const read = async () => {
      const receipt = await (await fetch(base + 'operations/' + operationId)).json();
      assert.equal(receipt.operationId, operationId);
      assert.ok(!JSON.stringify(receipt).includes(playbackId));
      assert.doesNotMatch(JSON.stringify(receipt), /playbackId/);
      return receipt.recipients[0];
    };
    const upload = async bytes => {
      const url = base + 'upload-export?' + new URLSearchParams({ path: outputPath, playbackId });
      assert.equal((await fetch(url, { method: 'POST', body: bytes })).status, 200);
      assert.deepEqual(readFileSync(join(root, 'exports', outputPath)), bytes);
      report('exported');
    };
    return { read, report, upload, operationId };
  }
  const a = await take('a.webm');
  const b = await take('b.webm');
  assert.notEqual(a.operationId, b.operationId);
  b.report('done');
  await until(() => status().lastEvent?.event === 'done');
  assert.equal((await b.read()).recording, 'uploading');
  await b.upload(clips.newer);
  assert.equal((await a.read()).recording, 'pending');
  assert.equal((await b.read()).outputPath, 'exports/b.webm');
  a.report('done');
  await a.upload(clips.original);
  for (const [take, file] of [[a, 'a'], [b, 'b']]) {
    const recipient = await take.read();
    assert.equal(recipient.status, 'done');
    assert.equal(recipient.recording, 'exported');
    assert.equal(recipient.outputPath, 'exports/' + file + '.webm');
  }
  assert.equal(status().latestRecording.outputPath, 'exports/b.webm');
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
  // A delayed message cannot put a finished recording back in the live queue.
  report('queued');
  report('started');
  ws.send(JSON.stringify({ type: 'event', event: 'state', requestId: 'after-late-receipts' }));
  await until(() => status().lastEvent?.requestId === 'after-late-receipts');
  assert.equal(status().activeRequestId, null);
  assert.equal(status().queueLength, 0);
  // A finished take must neither occupy the playback window nor be revoked
  // by a replacement rejected before dispatch.
  for (let i = 0; i <= AGENT_QUEUE_CAPACITY; i++) await post('perform', {});
  const rejected = await fetch(base + 'perform', {
    method: 'POST', body: JSON.stringify({ mode: 'interrupt', record: { outputPath: 'take.webm' } }),
  });
  assert.equal(rejected.status, 429);
  assert.equal((await rejected.json()).deliveredTo, 0);
  await post('stop', {});
  assert.equal(status().latestRecording.state, 'pending');
  assert.equal(await finishManaged(), 200);
  assert.deepEqual(status().latestRecording, { requestId, state: 'exported', outputPath: 'exports/take.webm' });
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
