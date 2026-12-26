import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { createAgentDriverCore, AGENT_WS_PATH } from '../server/agentDriverCore.ts';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import pack from '../src/characters/langcore/pack.json' with { type: 'json' };

export async function until(predicate) {
  const end = Date.now() + 3000;
  while (!predicate()) {
    assert.ok(Date.now() < end, 'Timed out waiting for playback');
    await wait(10);
  }
}

export async function bridge(t) {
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
  const connect = async (role, schedulePlaybackCheck) => {
    const before = status().connectedClients;
    const engine = new AgentDriverEngine({
      role,
      schedulePlaybackCheck,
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
