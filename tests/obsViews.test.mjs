import test from 'node:test';
import assert from 'node:assert/strict';
import { once, on } from 'node:events';
import { readFile } from 'node:fs/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { createObsBridgeCore } from '../server/obsBridgeCore.ts';
import { OBS_WS_PATH } from '../src/types/obsBridge.ts';

async function bridge(t) {
  const core = createObsBridgeCore();
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: OBS_WS_PATH });
  server.on('connection', (ws, req) => {
    const q = new URL(req.url, 'http://localhost').searchParams;
    core.handleWsConnection(ws, q.get('role'), q.get('view') === '1');
  });
  await once(server, 'listening');
  t.after(() => {
    core.dispose();
    for (const ws of server.clients) ws.terminate();
    server.close();
  });
  return (role, modern = true) => {
    const url = 'ws://127.0.0.1:' + server.address().port + OBS_WS_PATH + '?role=' + role;
    const ws = new WebSocket(url + (modern ? '&view=1' : ''));
    const events = on(ws, 'message', { signal: t.signal });
    return {
      ws,
      send: msg => ws.send(JSON.stringify(msg)),
      next: async () => JSON.parse((await events.next()).value[0]),
    };
  };
}

const view = zoom => ({ zoom, panX: 0.25, panY: -0.1 });
const change = (zoom, characterId = 'langcore') => ({ type: 'view:sync', characterId, view: view(zoom) });
const snapshot = (characterId, partStates) => ({
  type: 'state:sync',
  state: { characterId, partStates, view: view(1), updatedAt: 100 },
});

test('view deltas preserve late join and legacy state, reject stale owners and mismatched characters', { timeout: 5000 }, async t => {
  const connect = await bridge(t);
  const a = connect('studio');
  assert.equal((await a.next()).status.viewPatch, true);
  const viewer = connect('obs');
  const legacy = connect('obs', false);
  assert.ok((await viewer.next()).connected);
  assert.ok((await legacy.next()).connected);
  await a.next(); await a.next();
  const rig = JSON.parse(await readFile(new URL('../public/model/rig.json', import.meta.url)));
  const parts = Object.fromEntries(rig.parts.map(p => [p.id, { visible: p.visible, opacity: p.opacity }]));
  const initial = snapshot('langcore', parts);
  a.send(change(4)); // No full state yet.
  a.send(initial);
  assert.deepEqual(await viewer.next(), initial);
  assert.deepEqual(await legacy.next(), initial);
  a.send(change(null));
  a.send(change(3, 'ai-gpt'));
  a.send(change(1.5));
  assert.deepEqual(await viewer.next(), change(1.5));
  const merged = await legacy.next();
  assert.deepEqual(merged.state.partStates, parts);
  assert.deepEqual(merged.state.view, view(1.5));
  const late = connect('obs');
  assert.ok((await late.next()).connected);
  assert.deepEqual(await late.next(), merged);
  await a.next();

  const b = connect('studio', false);
  assert.equal((await b.next()).status.viewPatch, undefined);
  assert.equal((await a.next()).status.isPrimary, false);
  const switched = snapshot('ai-gpt', {});
  a.send(change(4));
  b.send(switched);
  assert.deepEqual(await viewer.next(), switched);
  b.send(change(2, 'ai-gpt')); // no negotiation
  b.send(switched);
  assert.deepEqual(await viewer.next(), switched);
  b.ws.close();
  assert.equal((await a.next()).status.isPrimary, true);
  a.send(change(5, 'ai-gpt')); // no baseline after promotion
  a.send(initial);
  assert.deepEqual(await viewer.next(), initial);
  a.send(change(1.25));
  assert.deepEqual(await viewer.next(), change(1.25));
  a.ws.close();
  assert.equal((await viewer.next()).connected, false);
  const offline = connect('obs', false);
  assert.equal((await offline.next()).connected, false);
  assert.deepEqual((await offline.next()).state.view, view(1.25));
});

test('late OBS receives no cached pose from a different character on the same Studio', { timeout: 5000 }, async t => {
  const connect = await bridge(t);
  const studio = connect('studio');
  await studio.next();
  const first = connect('obs');
  await first.next();
  studio.send(snapshot('langcore', {}));
  studio.send({ type: 'frame:params', frame: { params: [12.5, -3.25, 0], ts: 123456 } });
  const next = snapshot('ai-gpt', {});
  studio.send(next);
  await first.next(); await first.next();
  assert.deepEqual(await first.next(), next);
  const late = connect('obs');
  await late.next();
  assert.deepEqual(await late.next(), next);
  studio.send(change(1.25, 'ai-gpt'));
  assert.deepEqual(await late.next(), change(1.25, 'ai-gpt'));
});
