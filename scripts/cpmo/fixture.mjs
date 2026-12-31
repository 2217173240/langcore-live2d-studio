// SPDX-License-Identifier: AGPL-3.0-only
// Offline acceptance only. Both model endpoints are local doubles. All routing,
// authorization, MCP discovery, execution, audio and cancellation belong to CPM-o.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const toolNames = ['observe', 'get_capabilities', 'focus', 'perform', 'get_operation', 'interrupt'].map(k => 'mcp_body_avatar_' + k);

// The pinned upstream stub supplies all handshake, flow control and turn frames.
// Change just its all-zero signal in a temporary copy so actual RMS can be tested.
async function startAudioStub(admin, dir) {
  const source = readFileSync(join(admin, 'test/fixtures/o5-stub-server.ts'), 'utf8');
  const silence = 'new Float32Array(samples).buffer';
  assert(source.includes(silence), 'Unexpected upstream O5 test fixture');
  const file = join(dir, 'o5.mts');
  const ws = pathToFileURL(join(admin, 'node_modules/ws/wrapper.mjs')).href;
  writeFileSync(file, source.replace("from 'ws'", "from '" + ws + "'").replace(silence,
    'Float32Array.from({length:samples}, (_, i) => .24 * Math.sin(i * Math.PI / 50) * (.65 + .35 * Math.cos(i * Math.PI / 4000))).buffer'));
  const { startO5Stub } = await import(pathToFileURL(file));
  let stub;
  const spokenScript = {
    onUnit: 2,
    get texts() { return Array(stub.connectionCount() > 1 ? 2 : 17).fill('·'); },
  };
  stub = await startO5Stub({ spokenScript, speakAudioMs: 1000 });
  return stub;
}

// Return tool_calls over the OpenAI wire, never call an avatar endpoint directly.
// Only mark something as seen when it comes back in Brain's next model request.
function modelEndpoint(proof, bodyGate, backgroundGate, speechGate) {
  const reply = async (request, response) => {
    if (request.url !== '/v1/chat/completions') return response.writeHead(404).end();
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { messages, tools } = JSON.parse(Buffer.concat(chunks));
    const users = messages.filter(m => m.role === 'user').map(m => m.content).join('\n');
    const send = message => response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...message } }] }));
    if (!tools?.length) return send({ content: '[]' });
    if (users.includes('fixture-failure')) return response.writeHead(400).end('Synthetic model failure');
    if (users.includes('fixture-cancel')) {
      proof.cancelStarted = true;
      response.once('close', () => { proof.aborted = !response.writableFinished; });
      return;
    }
    if (users.includes('fixture-background')) {
      proof.backgroundStarted = true;
      await backgroundGate;
      return send({ content: 'Background work finished' });
    }
    assert(users.includes('fixture-body'));
    proof.tools = tools.map(tool => tool.function.name).filter(name => name.startsWith('mcp_body_'));
    const results = messages.filter(m => m.role === 'tool');
    function call(name, args = {}) {
      assert(tools.some(tool => tool.function.name === name), 'Tool missing from Brain schema: ' + name);
      send({ content: null, tool_calls: [{
        type: 'function', id: 'body_' + results.length,
        function: { name, arguments: JSON.stringify(args) },
      }] });
    }
    const [observe, capabilities, focus, perform, operation, interrupt] = toolNames;
    const result = () => {
      const text = results.at(-1).content;
      assert(text.startsWith('{'), 'Brain reported a tool failure in round ' + results.length);
      return JSON.parse(text);
    };
    // Use Brain's default per-task search instead of forcing every MCP schema
    // into the initial prompt. The next model request must contain all seven.
    if (results.length === 0) {
      assert.deepEqual(proof.tools, []);
      assert(!JSON.stringify(messages).includes('pet-contact'), 'Contact leaked into initial Brain context');
      return call('find_tools', { query:'mcp_body_avatar_' });
    }
    assert.equal(proof.tools.length, 7);
    switch (results.length - 1) {
      case 0:
        assert(!JSON.stringify(messages).includes('pet-contact'), 'Discovery must not retrieve observations');
        return call(observe);
      case 1: {
        const snapshot = result();
        assert.equal(snapshot.connected, true);
        assert(snapshot.observations.some(o => o.source === 'pet-contact' && o.silent));
        assert(!users.includes('pet-contact'), 'Contact must arrive as tool output, never as user text');
        proof.observations = snapshot.observations;
        proof.floor = snapshot.floor;
        return call(capabilities);
      }
      case 2: {
        const client = result().clients.find(c => c.primary);
        assert.equal(client.characterId, 'langcore');
        proof.expressionId = client.expressions.find(id => id !== 'default');
        assert(proof.expressionId, 'Expected an expression on the active role');
        // Align a second observation with actual host playout, independent of
        // cold start, preroll, hardware and software rendering speed.
        await speechGate;
        return call(observe);
      }
      case 3: {
        const snapshot = result();
        proof.playout = snapshot.floor;
        assert(proof.playout.playedMs > 0);
        proof.coGaze = snapshot.observations.find(o => o.data.key === 'gaze');
        const view = snapshot.observations.find(o => o.data.key === 'environment');
        assert(view && view.atMs + view.ttlMs > Date.now(), 'Missing fresh canvas geometry');
        const { width, height } = view.data.value;
        return call(focus, { x: width * .78, y: height * .25, viewRevision: view.viewRev, ttlMs: 4500 });
      }
      case 4:
        proof.focus = result();
        assert(proof.focus.accepted);
        return call(perform, { track: 'performance', expression: proof.expressionId, durationSec: 4 });
      case 5:
        proof.expression = result();
        assert(proof.expression.operationId);
        return call(perform, {
          track: 'gesture', durationSec: 20, requestId: 'initial-gesture',
          keyframes: [5, -16, 0].map((angle, t) => ({ t, params: { ParamAngleZ: angle } })),
        });
      case 6:
        proof.gesture = result();
        assert(proof.gesture.operationId);
        assert.notEqual(proof.gesture.operationId, proof.expression.operationId);
        await bodyGate;
        return call(operation, { operationId: proof.gesture.operationId });
      case 7:
        assert.equal(result().recipients[0].status, 'started');
        proof.corrected = users.includes('replace gesture');
        assert(proof.corrected, 'Expected mailbox correction');
        return call(interrupt, { scope: 'gesture', operationId: proof.gesture.operationId });
      case 8:
        assert.equal(result().deliveredTo, 1);
        return call(operation, { operationId: proof.gesture.operationId });
      case 9:
        proof.stopped = result();
        assert.equal(proof.stopped.recipients[0].status, 'interrupted');
        return call(perform, {
          track: 'gesture', durationSec: 1.5, requestId: 'corrected-gesture',
          keyframes: [0, 10, 0].map((angle, i) => ({ t:i*.75, params: { ParamAngleX: angle } })),
        });
      case 10:
        proof.replacement = result();
        assert(proof.replacement.operationId && proof.replacement.operationId !== proof.gesture.operationId);
        await delay(2500);
        return call(operation, { operationId: proof.expression.operationId });
      default: {
        // Completion is a renderer receipt, never a duration estimate. A slow
        // GPU may still be in 'started' on the first poll.
        const reply = result();
        const expression = !proof.expressionOperation;
        const expected = expression ? proof.expression : proof.replacement;
        assert.equal(reply.operationId, expected.operationId);
        const status = reply.recipients[0].status;
        if (['sent','queued','started'].includes(status) && results.length < 20) {
          await delay(500);
          return call(operation, { operationId: expected.operationId });
        }
        assert.equal(status, 'done');
        if (expression) {
          proof.expressionOperation = reply;
          return call(operation, { operationId: proof.replacement.operationId });
        }
        proof.operation = reply;
        return send({ content: 'Gesture complete, correction received' });
      }

    }
  };
  return createServer((req, res) => {
    reply(req, res).catch(error => {
      proof.error = error.message;
      res.writeHead(400).end('Unexpected offline model input');
    });
  });
}

// Run from a fresh Node process so CPM-o reads the isolated paths at import time.
export async function startFixture(hostDir, mcpEntry, webPort = 46792, webDist) {
  const dir = mkdtempSync(join(tmpdir(), 'cpmo-body-'));
  const admin = resolve(hostDir, 'packages/admin-server');
  const proof = {
    permissions: [], tools: [], observations: [], gesture: null, operation: null,
    focus: null, expression: null, expressionOperation: null,
    backgroundStarted: false, cancelStarted: false, aborted: false, corrected: false,
    controls: [], connections: 0, peakClients: 0, audioAtInterrupt: null,
  };
  const body = Promise.withResolvers();
  const background = Promise.withResolvers();
  const speech = Promise.withResolvers();
  const model = modelEndpoint(proof, body.promise, background.promise, speech.promise);
  const dbPath = join(dir, 'harness.db');
  const configFile = join(dir, 'config.json');
  const env = { CPM_DATA_DIR: dir, CPM_DB_FILE: dbPath, BRAIN_API_KEY: '', O5_BACKEND_TOKEN: '' };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  let o5, host, timer;
  async function close() {
    clearTimeout(timer);
    speech.resolve();
    body.resolve();
    background.resolve();
    model.close();
    model.closeAllConnections();
    try {
      await host?.close();
    } finally {
      await o5?.close();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }
  try {
    const { startServer } = await import(pathToFileURL(join(admin, 'dist/index.js')));
    o5 = await startAudioStub(admin, dir);
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const apiAuthKey = randomUUID();
    writeFileSync(configFile, JSON.stringify({
      'o5-adapter': { dialect: 'semantic-v5', backendWsUrl: o5.url },
      brain: {
        endpoint: 'http://127.0.0.1:' + model.address().port + '/v1',
        model: 'offline-fixture', apiKey: randomUUID(), apiAuthKey, warmupEnabled: false,
        timeoutMs: 90000, totalTimeoutMs: 120000,
      },
      perception: { kwsEnabled: false, faceEnabled: false },
      mcp: { servers: [{ label: 'Body', enabled: true, ...mcpEntry, name: 'body' }] },
    }), { mode: 0o600 });
    host = await startServer({
      port: webDist ? webPort : 0, host: '127.0.0.1', webDist,
      guard: webDist ? {} : { extraHosts: ['127.0.0.1:' + webPort] },
      appOptions: { dbPath, workspacesRoot: join(dir, 'ws'), configFile },
    });
    const port = host.admin.port;
    if (webDist) assert.equal(port, webPort, 'Unexpected fallback port, check pet origin');
    const audioCount = () => o5.sent.filter(e => e.type === 'response.spoken.delta' && e.audio).length;
    const interaction = host.admin.interactionWss;
    interaction.on('connection', ws => {
      proof.connections++;
      proof.peakClients = Math.max(proof.peakClients, interaction.clients.size);
      ws.on('message', raw => {
        let command;
        try { command = JSON.parse(raw.toString()); } catch { return; }
        if (command?.type !== 'control') return;
        proof.controls.push(command.action);
        if (command.action === 'interrupt') proof.audioAtInterrupt = audioCount();
      });
    });
    async function api(path, payload) {
      const res = await fetch('http://127.0.0.1:' + port + '/api/v1' + path, {
        method: payload ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(path.startsWith('/brain/') && { Authorization: 'Bearer ' + apiAuthKey }),
        },
        body: JSON.stringify(payload),
      });
      const envelope = await res.json();
      assert(res.ok && envelope.code === 0, 'CPM-o ' + path + ' returned ' + res.status);
      return envelope.data;
    }
    // Simulate one-time responses in this disposable server only. Leave unrelated
    // prompts and the default permission policy intact.
    let stopped = false;
    async function answer(taskId) {
      for (const prompt of await api('/prompts')) {
        if (prompt.taskId !== taskId || prompt.kind !== 'authorize' || !toolNames.includes(prompt.toolName)) continue;
        await api('/prompts/' + encodeURIComponent(prompt.id) + '/respond', { decision: 'once' });
        proof.permissions.push(prompt.toolName);
      }
      if (!stopped && !proof.operation) timer = setTimeout(() => {
        answer(taskId).catch(err => { if (!stopped) proof.error = err.message; });
      }, 80);
    }
    return {
      port, proof, o5, audioCount, allowGesture: speech.resolve, finishBody: body.resolve, finishBackground: background.resolve,
      injectLateRunning(delegationId) {
        const frame = { type:'delegation.event', data:{ delegationId, status:'running', ts:Date.now() - 1000 } };
        for (const socket of host.admin.wss.clients) socket.send(JSON.stringify(frame));
      },
      dropManagement() {
        assert.equal(host.admin.wss.clients.size, 1);
        for (const socket of host.admin.wss.clients) socket.terminate();
      },
      async submit(kind) {
        assert(['body', 'cancel', 'background', 'failure'].includes(kind));
        const task = await api('/brain/tasks', { request: 'fixture-' + kind });
        assert(task.id);
        if (kind === 'body') await answer(task.id);
        return task.id;
      },
      async close() { stopped = true; await close(); },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
