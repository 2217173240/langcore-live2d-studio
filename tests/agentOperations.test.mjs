import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { PARAM_DEFINITIONS } from 'banana-live2d-player';
import { createAgentOperations } from '../server/agentOperations.ts';
import { createVoiceLease } from '../server/voiceLease.ts';
import { createAgentDriverCore } from '../server/agentDriverCore.ts';
import { bridge, until } from './agentPlaybackBridge.mjs';

async function command(base, path, body, status = 202) {
  const res = await fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
  const result = await res.json();
  assert.equal(res.status, status, JSON.stringify(result));
  return result;
}

test('terminal retention is bounded independently of active operations, private deliveries and principals', () => {
  let now = 0;
  const store = createAgentOperations(() => now);
  function accept(key, principal = 'local') {
    return store.prepare(principal, 'perform', { target: 'primary', idempotencyKey: key }, [], store.begin());
  }
  const active = accept('A').commit('line');
  active.deliver({ clientId: 'studio', status: 'sent' }, 'private-upload-token');
  const other = accept('A', 'peer').commit('line');
  assert.notEqual(active.operationId, other.operationId);
  assert.equal(store.getOperation(other.operationId, 'local'), undefined);
  store.finish(other.operationId);
  let latest;
  for (let i = 0; i < 256; i++) {
    latest = accept(String(i)).commit('line');
    store.finish(latest.operationId);
  }
  assert.equal(store.getOperation(other.operationId), undefined);
  assert.ok(store.getOperation(latest.operationId));
  now += 600000;
  assert.equal(store.getOperation(latest.operationId), undefined);
  store.update('private-upload-token', { status: 'started' });
  const receipt = accept('A').replay;
  assert.equal(receipt.operationId, active.operationId);
  assert.doesNotMatch(JSON.stringify(receipt), /private-upload-token|playbackId/);
  receipt.recipients[0].status = 'failed';
  assert.equal(store.getOperation(active.operationId).recipients[0].status, 'started');
});

test('idempotent retries bind normalized commands to the original recipients through handoff', async t => {
  const { base, connect, status } = await bridge(t);
  await connect('studio');
  const first = await command(base, 'perform', { version: 1, durationSec: 30, idempotencyKey: 'a' });
  await until(() => status().activeRequestId === first.requestId);
  await connect('pet');
  const retry = await command(base, 'perform', {
    mode: 'queue', target: 'primary', idempotencyKey: 'a', durationSec: 30, version: 1,
  }, 200);
  assert.equal(first.operationId, retry.operationId);
  assert.equal(retry.recipients[0].clientId, first.recipients[0].clientId);
  assert.equal(retry.recipients[0].status, 'started');
  assert.equal(status().queueLength, 0);
  assert.equal((await command(base, 'perform', {
    version: 1, idempotencyKey: 'a', durationSec: 31,
  }, 409)).error, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await fetch(base + 'operations/missing')).status, 404);
});

test('invalid v1 controls cannot broaden stop and legacy patches retain usable values', async t => {
  const { base, url, status } = await bridge(t);
  const ws = new WebSocket(url('studio'));
  await once(ws, 'message');
  const messages = [];
  ws.on('message', data => messages.push(JSON.parse(data)));
  for (const bad of [{ version: 2 }, { scope: 'gestur' }, { target: 'stduio' }, { track: 'everything' },
    { scop: 'speech' }, { scope: null }, { target: null }, { seq: 0 }]) {
    await command(base, 'stop', { version: 1, ...bad }, 400);
  }
  await command(base, 'stop', { version: 1, scope: 'speech' }, 422);
  const physics = PARAM_DEFINITIONS.filter(def => def.readOnlyPhysics);
  for (const params of [{ ParamAngleX: 1000 }, { Unknown: 7 }, { ParamAngleY: null },
    ...physics.map(def => ({ [def.id]: 1 }))]) {
    await command(base, 'state', { version: 1, params }, 400);
    await command(base, 'perform', { version: 1, keyframes: [{ t: 0, params }] }, 400);
  }
  const legacy = await command(base, 'state', {
    params: { ParamAngleX: 1000, Unknown: 7, [physics[0].id]: 1, ParamAngleY: 2 },
  }, 200);
  assert.equal(legacy.warnings.length, 3);
  await until(() => messages.length > 0);
  assert.deepEqual(messages.map(m => m.type), ['state']);
  assert.deepEqual(messages[0].payload.params, { ParamAngleX: 30, ParamAngleY: 2 });
  assert.equal(status().state, 'idle');
});

test('producer watermarks survive out-of-order arrival without suppressing other roles or tracks', async t => {
  const { base, url, status } = await bridge(t);
  const ws = new WebSocket(url('studio'));
  await once(ws, 'message');
  ws.send(JSON.stringify({ type: 'hello', capabilities: { supportsScopedInterrupt: true, supportsPlaybackId: true } }));
  await until(() => status().clients[0].supportsScopedInterrupt);
  const shared = { version: 1, target: 'studio', producerId: 'one' };
  const stop = await command(base, 'stop', { ...shared, seq: 8, scope: 'gesture' });
  assert.ok(stop.operationId);
  const old = await command(base, 'perform', { ...shared, track: 'gesture', seq: 7 }, 409);
  assert.equal(old.error, 'SUPERSEDED_BY_STOP');
  await command(base, 'perform', { ...shared, track: 'performance', seq: 7 });
  await command(base, 'perform', { ...shared, track: 'gesture', seq: 9 });
  await command(base, 'perform', { ...shared, track: 'gesture', producerId: 'two', seq: 1 });
  await command(base, 'state', { ...shared, target: 'pet', track: 'gesture', seq: 1 });
  assert.equal((await command(base, 'perform', { ...shared, track: 'gesture', seq: 9 }, 409)).error, 'STALE_SEQUENCE');
});

test('finite and streaming leases cut before replacement and reject stale releases', async t => {
  let now = 0;
  const cuts = [];
  const lease = createVoiceLease(() => now);
  const stream = lease.acquire('studio-1', 'stream', { ttlMs: 5, onCut: old => cuts.push(old.epoch) });
  assert.equal(lease.acquire('other', 'finite'), undefined);
  const core = createAgentDriverCore({ projectRoot: process.cwd(), voiceLease: lease });
  const server = createServer(core.handleHttpRequest);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/agent/';
  t.after(async () => {
    await core.dispose();
    server.closeAllConnections();
    server.close();
  });
  assert.equal(core.voiceLease.verify('studio-1', stream.epoch), true);
  await command(base, 'interrupt', { version: 1, scope: 'gesture' });
  assert.deepEqual(cuts, []);
  await command(base, 'interrupt', { version: 1, scope: 'speech' });
  assert.deepEqual(cuts, [stream.epoch]);
  const finite = lease.acquire('studio-1', 'finite', { ttlMs: 5 });
  assert.ok(finite.epoch > stream.epoch);
  assert.equal(lease.release('studio-1', stream.epoch), false);
  assert.equal(lease.verify('studio-1', finite.epoch), true);
  now = 5;
  assert.equal(lease.verify('studio-1', finite.epoch), false);
  const next = lease.acquire('other', 'stream');
  assert.deepEqual(lease.revoke('barge-in'), next);
  assert.equal(lease.verify('other', next.epoch), false);
});

test('one shared lease survives a silent gesture and stale finite acknowledgements after stream takeover', async t => {
  const core = createAgentDriverCore({ projectRoot: process.cwd() });
  const server = createServer(core.handleHttpRequest);
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', ws => core.handleWsConnection(ws, 'studio'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  const base = 'http://' + host + '/api/agent/';
  const ws = new WebSocket('ws://' + host);
  t.after(async () => {
    ws.terminate();
    sockets.close();
    await core.dispose();
    server.closeAllConnections();
    server.close();
  });
  const { clientId } = JSON.parse((await once(ws, 'message'))[0]);
  ws.send(JSON.stringify({ type: 'hello', capabilities: { supportsPlaybackId: true, supportsScopedInterrupt: true } }));
  await until(() => core.getStatus().clients[0].supportsScopedInterrupt);
  const lease = core.voiceLease;
  let cut = false;
  const first = lease.acquire(clientId, 'stream', { onCut: () => { cut = true; } });
  const speech = { audioUrl: '/api/agent/audio/test.wav' };
  await command(base, 'perform', { version: 1, speech }, 409);
  const gesture = once(ws, 'message');
  await command(base, 'perform', { version: 1, track: 'gesture', durationSec: 1 });
  assert.deepEqual(JSON.parse((await gesture)[0]).deliveryRole, { reportingOwner: true, audibleOwner: false });
  assert.ok(lease.verify(clientId, first.epoch));
  assert.equal(cut, false);
  const line = once(ws, 'message');
  const op = await command(base, 'perform', { version: 1, mode: 'interrupt', speech });
  const { outputLease, deliveryRole, playbackId, requestId } = JSON.parse((await line)[0]);
  assert.equal(cut, true);
  assert.deepEqual(deliveryRole, { reportingOwner: true, audibleOwner: true });
  assert.equal(outputLease.kind, 'finite');
  assert.ok(lease.verify(clientId, outputLease.epoch));
  assert.equal(lease.acquire(clientId, 'stream'), undefined);
  ws.send(JSON.stringify({ type: 'event', event: 'started', playbackId, requestId }));
  await until(() => core.getStatus().activeRequestId === requestId);
  const stop = { version: 1, scope: 'speech', idempotencyKey: 'stop-once' };
  const original = await command(base, 'interrupt', stop);
  const replacement = lease.acquire(clientId, 'stream');
  assert.ok(replacement.epoch > outputLease.epoch);
  assert.equal((await command(base, 'stop', stop, 200)).operationId, original.operationId);
  ws.send(JSON.stringify({ type: 'audio-ended', playbackId, requestId }));
  ws.send(JSON.stringify({ type: 'event', event: 'done', playbackId, requestId }));
  await until(() => core.getStatus().activeRequestId === null);
  assert.ok(lease.verify(clientId, replacement.epoch));
  const receipt = await (await fetch(base + 'operations/' + op.operationId)).json();
  assert.equal(receipt.recipients[0].audio, 'cut');
  assert.equal(receipt.recipients[0].status, 'done');
  ws.close();
  await until(() => core.getStatus().connectedClients === 0);
  assert.equal(lease.current(), undefined);
});

test('a stop fences an already reading POST from another producer even without a sequence', async t => {
  const { base, server, connect, status } = await bridge(t);
  await connect('studio');
  const started = once(server, 'request');
  const old = request(base + 'perform', { method: 'POST' });
  const result = once(old, 'response');
  old.write('{"requestId":"old",');
  await started;
  await command(base, 'interrupt', { version: 1, producerId: 'other', seq: 9 });
  old.end('"durationSec":10}');
  const [response] = await result;
  let body = '';
  for await (const chunk of response) body += chunk;
  assert.equal(response.statusCode, 409);
  assert.equal(JSON.parse(body).error, 'SUPERSEDED_BY_STOP');
  assert.equal(status().activeRequestId, null);
});

test('stdio stop crosses 100 stalled bodies and 100 stalled responses before release with zero resurrections',
  { timeout: 30000 }, async t => {
    const { base, server, connect, status, sockets } = await bridge(t);
    await connect('studio');
    const [socket] = sockets.clients;
    const starts = [];
    socket.on('message', bytes => {
      const message = JSON.parse(bytes);
      if (message.event === 'started') starts.push(message.requestId);
    });

    // Forward the actual HTTP stream independently of the caller's abort.
    // A held body keeps the real bridge in readJsonBody until stop has returned.
    let gate;
    const proxy = createServer(async (incoming, outgoing) => {
      const current = gate;
      const destination = new URL(incoming.url, base);
      let body = '';
      for await (const chunk of incoming) body += chunk;
      const perform = destination.pathname.endsWith('/perform');
      const upstream = request(destination, { method: 'POST' });
      const response = once(upstream, 'response');
      if (perform && current.holdBody) {
        const started = once(server, 'request');
        upstream.write(body.slice(0, 1));
        await started;
        current.held.resolve();
        await current.release.promise;
        upstream.end(body.slice(1));
      } else upstream.end(body);
      const [res] = await response;
      let text = '';
      for await (const chunk of res) text += chunk;
      if (perform) {
        if (!current.holdBody) {
          current.held.resolve();
          await current.release.promise;
        }
        current.finished.resolve({ status: res.statusCode, data: JSON.parse(text) });
      }
      outgoing.writeHead(res.statusCode).end(text);
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const child = spawn(process.execPath, ['scripts/agent-mcp-server.mjs'], {
      env: { ...process.env, AGENT_DRIVER_URL: 'http://127.0.0.1:' + proxy.address().port },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    t.after(() => {
      gate?.release.resolve();
      child.kill();
      proxy.closeAllConnections();
      proxy.close();
    });
    const waiters = new Map();
    createInterface({ input: child.stdout }).on('line', line => {
      const { id, result } = JSON.parse(line);
      waiters.get(id).resolve(JSON.parse(result.content[0].text));
      waiters.delete(id);
    });
    function rpc(name, id) {
      const result = Promise.withResolvers();
      waiters.set(id, result);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call',
        params: { name, arguments: { requestId: id } } }) + '\n');
      return result.promise;
    }
    for (let i = 0; i < 200; i++) {
      const holdBody = i < 100;
      gate = { holdBody, held: Promise.withResolvers(), release: Promise.withResolvers(), finished: Promise.withResolvers() };
      const performing = rpc('avatar_perform', 'line-' + i);
      await gate.held.promise;
      if (!holdBody) await until(() => status().activeRequestId === 'line-' + i);
      const stop = await rpc('avatar_interrupt', 'stop-' + i);
      assert.equal(stop.deliveredTo, 1);
      gate.release.resolve();
      const delivered = await gate.finished.promise;
      assert.equal(delivered.status, holdBody ? 409 : 200);
      if (holdBody) assert.equal(delivered.data.error, 'SUPERSEDED_BY_STOP');
      await performing;
      await until(() => status().activeRequestId === null && status().queueLength === 0);
    }
    assert.deepEqual(starts, Array.from({ length: 100 }, (_, i) => 'line-' + (100 + i)));
    const next = await command(base, 'perform', { version: 1, requestId: 'new', durationSec: 10 });
    await until(() => status().activeRequestId === next.requestId);
  });
