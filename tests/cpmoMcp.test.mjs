// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { until } from './agentPlaybackBridge.mjs';
import pack from '../src/characters/langcore/pack.json' with { type: 'json' };

const origin = 'http://127.0.0.1:46792';

// Exercise production stdio framing and both sides of the loopback trust boundary.
// The renderer peer deliberately controls receipt order to reproduce late frames.
async function launch(t) {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ['scripts/agent-mcp-server.mjs', '--body', origin, String(port)],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const responses = new Map();
  const peers = new Set();
  t.after(async () => {
    for (const ws of peers) ws.terminate();
    if (child.exitCode !== null) return;
    const exit = once(child, 'exit', { signal: AbortSignal.timeout(4000) });
    child.stdin.end();
    try { assert.deepEqual(await exit, [0, null]); } finally { child.kill(); }
  });
  createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line);
    responses.get(message.id)?.(message);
  });
  let seq = 0;
  async function rpc(method, params = {}) {
    const id = ++seq;
    const reply = new Promise(resolve => responses.set(id, resolve));
    child.stdin.write(JSON.stringify({ id, method, params, jsonrpc: '2.0' }) + '\n');
    const { result, error } = await reply;
    responses.delete(id);
    assert.ifError(error);
    return result;
  }
  async function tool(name, args = {}, expectedError) {
    const result = await rpc('tools/call', { name: 'avatar_' + name, arguments: args });
    const data = JSON.parse(result.content[0].text);
    assert.equal(result.isError, !!expectedError, result.content[0].text);
    if (expectedError) assert.equal(data.error, expectedError);
    return data;
  }
  const address = '127.0.0.1:' + port;
  const url = 'ws://' + address + '/ws/agent-driver?role=pet';
  async function connect() {
    const ws = new WebSocket(url, { origin });
    peers.add(ws);
    const messages = [];
    ws.on('message', raw => messages.push(JSON.parse(raw)));
    await once(ws, 'message');
    const send = frame => ws.send(JSON.stringify(frame));
    async function sync() {
      const pong = once(ws, 'pong');
      ws.ping();
      await pong;
    }
    send({ type: 'hello', capabilities: { characterId: pack.id, expressions: ['calm'],
      supportsPlaybackId: true, supportsScopedInterrupt: true, supportsParallelGesture: true } });
    await sync();
    async function next(type) {
      await until(() => messages.some(m => m.type === type));
      return messages.splice(messages.findIndex(m => m.type === type), 1)[0];
    }
    return { ws, send, sync, messages, next, observe: observation => send({ type: 'observation', observation }) };
  }
  await rpc('initialize', { protocolVersion: '2025-11-25' });
  return { rpc, tool, connect, url, address };
}

test('body MCP restricts tools, origin, role and ownership even for direct RPC calls', { timeout: 15000 }, async t => {
  const { rpc, tool, connect, url, address } = await launch(t);
  const { tools } = await rpc('tools/list');
  assert.ok(tools.some(tool => tool.name === 'avatar_observe'));
  for (const { inputSchema } of tools) {
    assert.equal(inputSchema.additionalProperties, false);
    for (const k of ['record', 'speech', 'characterId', 'props', 'state', 'target', 'awaitExport', 'resetState']) {
      assert.equal(Object.hasOwn(inputSchema.properties, k), false);
    }
  }
  assert.equal((await fetch('http://' + address + '/api/agent/status')).status, 403);
  async function refused(path, from) {
    const ws = new WebSocket(path, { origin: from });
    await assert.rejects(once(ws, 'open'));
  }
  await refused(url, 'http://localhost:46792');
  await refused(url.replace('role=pet', 'role=studio'), origin);
  await tool('perform', { durationSec: 1 }, 'DISCONNECTED');
  const peer = await connect();
  await refused(url, origin);
  assert.equal((await tool('get_capabilities')).clients[0].characterId, pack.id);
  for (const args of [{ speech: { text: 'no' } }, { record: { outputPath: 'no.webm' } },
    { characterId: pack.id }, { target: 'all' }, { version: 2 }, { awaitExport: true }]) {
    await tool('perform', args, 'BODY_ONLY');
  }
  for (const value of [null, 0, false, 'gesture', []]) await tool('interrupt', value, 'BODY_ONLY');
  await tool('interrupt', { scope: 'speech' }, 'BODY_ONLY');
  await tool('interrupt', { scope: 'gesture', resetState: true }, 'BODY_ONLY');
  await tool('perform', { track:'gesture', expression:'calm' }, 'BODY_ONLY');
  await tool('set_state', { state: 'speaking' }, 'BODY_ONLY');
  await tool('toggle_props', { props: {} }, 'BODY_ONLY');
  await peer.sync();
  assert.ok(!peer.messages.some(m => ['state','perform','interrupt'].includes(m.type)));
});

test('MCP observations reject stale, duplicated, malformed and excess input and expire on read', { timeout: 15000 }, async t => {
  const { tool, connect } = await launch(t);
  const { ws, observe, sync } = await connect();
  const now = Date.now();
  const gaze = { id: 'gaze', atMs: now, ttlMs: 9000, source: 'pet', silent: true, viewRev: 1,
    data: { kind: 'fact', key: 'gaze', value: { x: 0.4, y: -0.3 } } };
  ws.send('{');
  for (const o of [null, {}, { ...gaze, silent: false }, { ...gaze, atMs: now + 30000 },
    { ...gaze, atMs: now - 3000, ttlMs: 500 }, { ...gaze, data: { kind: 'media', track: 'mic' } },
    { ...gaze, transcript: 'unexpected' }, { ...gaze, data: { ...gaze.data, note: 'unexpected' } },
    { ...gaze, data: { ...gaze.data, value: { ...gaze.data.value, label: 'unexpected' } } },
    { ...gaze, data: { ...gaze.data, value: { x: 2, y: 0 } } }]) observe(o);
  await sync();
  assert.deepEqual((await tool('observe')).observations, []);
  observe(gaze);
  observe({ ...gaze, viewRev: 2 });
  observe({ ...gaze, id: 'late', atMs: now - 1 });
  await sync();
  assert.deepEqual((await tool('observe')).observations, [gaze]);
  const tap = { ...gaze, id: 'tap', source: 'pet-contact', viewRev: 2, ttlMs: 1000, atMs: Date.now(),
    data: { kind: 'contact', uv: [0.4, 0.6], phase: 'up', dtMs: 100, region: 'middle' } };
  observe(tap);
  observe({ ...tap, id: 'stale-contact', atMs: tap.atMs - 50, ttlMs: 5000 });
  observe({ ...gaze, id: 'old-view' });
  await sync();
  assert.deepEqual((await tool('observe')).observations, [tap]);
  await delay(1020);
  assert.deepEqual((await tool('observe')).observations, []);
  for (let n = 0; n < 300; n++) observe({ ...gaze, viewRev: 2, id: 'flood-' + n });
  await sync();
  const snapshot = await tool('observe');
  assert.equal(snapshot.observations.length, 1);
  assert.match(snapshot.observations[0].id, /^flood-/);
  assert.notEqual(snapshot.observations[0].id, 'flood-299');
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) <= 2048);
});

test('focus requires a matching renderer receipt and disconnect clears pending requests and context', { timeout: 15000 }, async t => {
  const { tool, connect } = await launch(t);
  const { ws, send, next, observe } = await connect();
  const point = { x: 120, y: 170, viewRevision: 1, eyesOnly: true, ttlMs: 1500 };
  for (const bad of [{ ttlMs: 7000 }, { ttlMs: 5.5 }, { viewRevision: -1 }, { viewRevision: 1.5 }]) {
    await tool('focus', { ...point, ...bad }, 'INVALID_FOCUS');
  }
  const first = tool('focus', point, 'SUPERSEDED');
  const old = await next('focus');
  assert.deepEqual(old.point, { ...point, space: 'client-css' });
  const yielded = tool('focus', point, 'FOCUS_YIELDED');
  const live = await next('focus');
  await first;
  send({ type: 'focus.receipt', requestId: old.requestId, accepted: true });
  send({ type: 'focus.receipt', requestId: live.requestId, accepted: false });
  await yielded;
  const clear = tool('focus', { clear: true });
  const release = await next('focus');
  assert.equal(release.point, null);
  send({ type: 'focus.receipt', requestId: release.requestId, accepted: true });
  assert.equal((await clear).accepted, true);
  await tool('focus', { ...point, ttlMs: 60 }, 'NO_RECEIPT');
  await next('focus');
  const host = { id: 'host', atMs: Date.now(), ttlMs: 5000, source: 'host', silent: true,
    data: { kind: 'fact', key: 'floor', value: { phase: 'interrupted', generation: 3, turn: 4, rms: 0, playedMs: 60, cut: true } } };
  observe(host);
  observe({ ...host, id: 'delayed-playout', atMs: Date.now(),
    data: { ...host.data, value: { phase: 'playing', generation: 2, turn: 3, rms: 0.2, playedMs: 85, cut: false } } });
  observe({ ...host, id: 'unexpected-field',
    data: { ...host.data, value: { ...host.data.value, transcript: 'unexpected' } } });
  const action = { running: 1, pendingPermission: true, result: 'cancelled' };
  observe({ ...host, id: 'work', data: { kind: 'fact', key: 'action', value: action } });
  observe({ ...host, id: 'work-text', data: { kind: 'fact', key: 'action', value: { ...action, summary: 'unexpected' } } });
  const pending = tool('focus', point, 'DISCONNECTED');
  await next('focus');
  const snapshot = await tool('observe');
  assert.deepEqual(snapshot.floor, host.data.value);
  assert.deepEqual(snapshot.action, action);
  ws.close();
  await pending;
  assert.deepEqual(await tool('observe'), { connected: false, observations: [] });
  await connect();
  assert.deepEqual(await tool('observe'), { connected: true, observations: [] });
});

test('body commands preserve independent tracks and reject late receipts across renderer generations', { timeout: 15000 }, async t => {
  const { tool, connect } = await launch(t);
  const peer = await connect();
  const receipt = async ({ operationId }) => (await tool('get_operation', { operationId })).recipients[0];
  const report = (to, { playbackId, requestId }, event) => to.send({ type: 'event', playbackId, requestId, event });
  const pose = { track: 'gesture', durationSec: 5, idempotencyKey: 'gesture-one',
    keyframes: [{ t: 0, params: { ParamAngleX: 4 } }] };
  const gesture = await tool('perform', pose);
  assert.equal(gesture.audioOwnerClientId, null);
  assert(gesture.reportingClientId);
  const g = await peer.next('perform');
  assert.equal(g.deliveryRole.audibleOwner, false);
  assert.equal(g.allowRecord, false);
  assert.equal((await receipt(gesture)).status, 'sent');
  report(peer, g, 'started');
  await peer.sync();
  assert.equal((await receipt(gesture)).status, 'started');
  const clip = await tool('perform', { track: 'performance', expression: 'calm', durationSec: 3 });
  const c = await peer.next('perform');
  report(peer, c, 'started');
  await peer.sync();
  await tool('interrupt', { operationId: gesture.operationId, scope: 'gesture' });
  assert.equal((await peer.next('interrupt')).operationId, gesture.operationId);
  report(peer, g, 'interrupted');
  report(peer, g, 'done');
  await peer.sync();
  assert.equal((await receipt(gesture)).status, 'interrupted');
  assert.equal((await receipt(gesture)).audio, 'none');
  assert.equal((await receipt(clip)).status, 'started');
  report(peer, c, 'done');
  await peer.sync();
  assert.equal((await receipt(clip)).status, 'done');
  const failed = await tool('perform', { durationSec: 3 });
  report(peer, await peer.next('perform'), 'error');
  await peer.sync();
  assert.equal((await receipt(failed)).status, 'failed');
  await tool('set_state', { params: { ParamAngleX: 3 }, ttlMs: 5000 });
  await peer.next('state');
  const active = await tool('perform', { durationSec: 3 });
  const abandoned = await peer.next('perform');
  peer.ws.close();
  await once(peer.ws, 'close');
  await untilDisconnected(tool);
  const replacement = await connect();
  report(replacement, abandoned, 'done');
  await replacement.sync();
  assert.equal((await receipt(active)).status, 'interrupted');
  assert.equal((await tool('perform', pose)).operationId, gesture.operationId);
  assert.ok(!replacement.messages.some(m => ['state', 'perform'].includes(m.type)));
});

async function untilDisconnected(tool) {
  for (let i = 0; i < 30; i++) {
    if (!(await tool('observe')).connected) return;
    await delay(10);
  }
  assert.fail('Renderer remained connected after close');
}

test('default motion and replacement expression keep independent receipt tracks', { timeout: 15000 }, async t => {
  const { tool, connect } = await launch(t);
  const peer = await connect();
  const status = async op => (await tool('get_operation', { operationId: op.operationId })).recipients[0].status;
  async function start(args, track) {
    const op = await tool('perform', args);
    const { payload, requestId, playbackId } = await peer.next('perform');
    assert.equal(payload.track, track);
    peer.send({ type:'event', event:'started', requestId, playbackId });
    await peer.sync();
    return op;
  }
  const motion = await start({ keyframes:[{ t:0, params:{ ParamAngleX:2 } }] }, 'gesture');
  const expression = await start({ expression:'calm' }, 'performance');
  const replacement = await start({ expression:'calm', mode:'interrupt' }, 'performance');
  assert.equal(await status(expression), 'interrupted');
  assert.equal(await status(motion), 'started');
  await tool('interrupt', { scope:'gesture' });
  assert.equal(await status(motion), 'interrupted');
  assert.equal(await status(replacement), 'started');
});
