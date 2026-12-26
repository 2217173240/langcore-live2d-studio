import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { browserTest } from '../helpers/browser.mjs';

// Explicit opt-in: never download or install anything as part of this test.
const sdkPath = process.env.QWEN_GCP_SDK_BUNDLE;
const sdkBytes = sdkPath && readFileSync(sdkPath);
const schemas = sdkPath && await import(pathToFileURL(sdkPath).href);
const CAP = ['input.text', 'tasks.commands', 'playback.receipts', 'session.takeover'];

if (!sdkPath) {
  test.skip('Optional historical Gateway SDK experiment requires QWEN_GCP_SDK_BUNDLE');
} else browserTest('real pinned SDK and local fake Gateway: task state is distinct from digitally observed PCM playout', async (t, { page, origin, httpServer }) => {
  const server = new WebSocketServer({ noServer: true });
  const upgraded = (req, socket, head) => {
    if (req.url === '/__gcp-fixture') server.handleUpgrade(req, socket, head, ws => server.emit('connection', ws));
  };
  httpServer.on('upgrade', upgraded);
  const received = [];
  let owner, lease = 0, eventId = 0;
  const send = (ws, value) => {
    const enriched = { event_id: 'fixture-' + ++eventId, ...value };
    if (value.type.startsWith('audio.') || value.type.startsWith('response.') ||
        value.type.startsWith('task.') && !value.type.endsWith('.result') ||
        value.type === 'voice.state' || value.type === 'playback.clear') {
      schemas.parseGatewayServerMessage(enriched);
    } else {
      schemas.parseGatewayServerProtocolMessage(enriched);
    }
    ws.send(JSON.stringify(enriched));
  };
  server.on('connection', ws => {
    ws.on('message', data => {
      const msg = JSON.parse(data.toString());
      schemas.parseGatewayClientProtocolMessage(msg);
      received.push({ lease: ws.lease, msg });
      if (msg.type === 'session.hello') {
        if (owner && !msg.connection?.takeover) { ws.close(4002); return; }
        const replaced = Boolean(owner);
        if (owner) owner.close(4001);
        owner = ws;
        ws.lease = ++lease;
        send(ws, { type: 'session.ready', request_event_id: msg.event_id,
          protocol_version: '7.0.0', session_id: 'fixture', capabilities: msg.capabilities.filter(c => CAP.includes(c)),
          connection: { lease_generation: lease, replaced } });
      } else if (msg.type === 'task.list') {
        send(ws, { type: 'task.list.result', request_event_id: msg.event_id, tasks: [] });
      } else if (msg.type.startsWith('playback.')) {
        // These receipts go ONLY to this synthetic server, and are explicitly
        // marked digital-only to avoid claiming audible delivery from mute mode.
        schemas.parseGatewayClientMessage(msg);
        assert.equal(msg.fixture, 'digital-only');
      }
    });
  });
  t.after(() => {
    httpServer.off('upgrade', upgraded);
    for (const ws of server.clients) ws.terminate();
    server.close();
  });
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.locator('canvas').first().waitFor();
  await page.mouse.click(4, 4);
  await page.evaluate(async () => {
    const { AgentDriverEngine } = await import('/src/engine/agentDriver.ts');
    const { createPcmPlayout } = await import('/scripts/experiments/pcm-playout.mjs');
    const { createGcpPcmAdapter } = await import('/scripts/experiments/gcp-pcm-adapter.mjs');
    const { GatewayClient } = await import('/__gcp-sdk.mjs');
    const original = AgentDriverEngine.prototype.sample;
    AgentDriverEngine.prototype.sample = function (working, dt) {
      window.actual = this;
      const result = original.call(this, working, dt);
      window.mouth = working.ParamMouthOpenY;
      return result;
    };
    window.openFixture = async () => {
      const player = window.actual.attachDevPcmSource(createPcmPlayout);
      await player.resume();
      const evidence = [], tasks = [], seen = [], statuses = [], secondStatuses = [];
      let client;
      const adapter = createGcpPcmAdapter({
        player, onTask: e => tasks.push(e),
        onEvidence: e => {
          evidence.push(e);
          if (!client.ready || !client.supports('playback.receipts')) return;
          // Mapping for FAKE Gateway only. No claim of user-heard playback.
          const type = { 'digital-start': 'playback.started', 'digital-cut': 'playback.cancelled',
            'digital-drain': 'playback.ended' }[e.kind];
          client.send({ type, responseId: e.responseId, fixture: 'digital-only' });
        },
      });
      const settings = { url: location.origin.replace('http:', 'ws:') + '/__gcp-fixture',
        createSocket: url => new WebSocket(url), reconnect: false,
        capabilities: ['input.text', 'tasks.commands', 'playback.receipts'],
        configure: { voiceEnabled: true, inputEnabled: false, outputEnabled: true, textOnly: false } };
      client = new GatewayClient({ ...settings, clientInstanceId: 'fixture-first',
        onStatus: s => { statuses.push(s.state); adapter.status(s); },
        onEvent: (e, meta) => {
          const accepted = adapter.event(e, meta);
          seen.push({ type: e.type, id: e.responseId, accepted });
        },
      }).start();
      const timer = setInterval(() => adapter.observe(), 15);
      window.fixture = { player, adapter, client, evidence, tasks, seen, statuses, secondStatuses,
        takeover() {
          this.second = new GatewayClient({ ...settings, clientInstanceId: 'fixture-second', takeover: true,
            onStatus: s => secondStatuses.push({ state: s.state, lease: s.event?.connection?.lease_generation }) }).start();
        },
        close() { clearInterval(timer); client.stop(); this.second?.stop(); player.cancel(); },
      };
    };
  });
  await page.waitForFunction(() => window.actual);
  await page.evaluate(() => window.openFixture());
  const until = async predicate => {
    const deadline = Date.now() + 10000;
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error('Fake Gateway expected event not received');
      await wait(10);
    }
  };
  const receipt = (type, id) => received.some(x => x.msg.type === type && x.msg.responseId === id);
  const chunk = Buffer.alloc(3840 * 2);
  for (let i = 0; i < chunk.length / 2; i++) chunk.writeInt16LE(Math.round(14000 * Math.sin(2 * Math.PI * 240 * i / 24000)), i * 2);
  const output = (id, n=6, rate=24000) => {
    send(owner, { type: 'response.started', responseId: id });
    for (let i = 0; i < n; i++) send(owner, { type: 'audio.delta', responseId: id, sampleRate: rate, audio: chunk.toString('base64') });
  };
  const observe = () => page.evaluate(() => ({ ...window.fixture.player.observe(), mouth: window.mouth }));
  try {
    await page.waitForFunction(() => window.fixture.adapter.ready && window.fixture.player.observe().owner);
    await until(() => received.some(x => x.msg.type === 'task.list'));
    const hello = received.find(x => x.msg.type === 'session.hello').msg;
    assert.equal(hello.protocol.min, '7.0.0'); assert.equal(hello.protocol.max, '7.0.0');
    assert.equal(hello.connection.input_enabled, false);
    assert.equal(hello.capabilities.includes('input.audio'), false);
    assert.equal(await page.evaluate(() => window.fixture.adapter.lease), 1);

    output('r1');
    await until(() => receipt('playback.started', 'r1'));
    send(owner, { type: 'voice.state', state: 'listening' }); // injected backchannel candidate
    send(owner, { type: 'response.interrupted', responseId: 'r1' }); // soft model interruption
    const task = { id: 'work', workState: 'working', status: 'running', kind: 'work', objective: 'fixture', createdAt: 1, elapsedMs: 1 };
    send(owner, { type: 'task.running', task });
    send(owner, { type: 'task.completed', task: { ...task, workState: 'completed', status: 'completed', result: 'synthetic-only' } });
    await page.waitForFunction(() => window.fixture.tasks.length === 2);
    assert.equal(await page.evaluate(() => window.fixture.tasks[1].task.result), 'synthetic-only');
    assert.equal(receipt('playback.ended', 'r1'), false);
    assert.equal(receipt('playback.cancelled', 'r1'), false);
    assert.equal((await observe()).activeGeneration, 1);

    send(owner, { type: 'audio.done', responseId: 'r1' });
    await page.waitForFunction(() => window.fixture.player.observe().sealed);
    assert.ok((await observe()).queuedNodes > 0);
    // Explicit hard cut BEFORE asking even the fake remote model to cancel.
    const stopped = await page.evaluate(() => {
      const { adapter, player, client } = window.fixture;
      const cut = adapter.hardCut('user-hard-stop');
      const immediate = player.observe();
      client.send({ type: 'response.cancel' });
      return { cut, immediate };
    });
    assert.ok(stopped.cut.discardedNodes > 0);
    assert.equal(stopped.immediate.queuedNodes, 0);
    await until(() => receipt('playback.cancelled', 'r1'));
    await page.waitForFunction(() => window.fixture.player.observe().rms < 0.001 && window.mouth < 0.001);
    const silent = await observe();
    send(owner, { type: 'audio.delta', responseId: 'r1', sampleRate: 24000, audio: chunk.toString('base64') });
    send(owner, { type: 'response.started', responseId: 'r1' });
    await page.waitForFunction(() => window.fixture.seen.filter(e => e.type === 'response.started' && e.id === 'r1').length === 2);
    assert.equal(await page.evaluate(() => window.fixture.seen.at(-1).accepted), false);
    assert.equal((await observe()).queuedNodes, 0);
    assert.equal(received.some(x => x.msg.type === 'task.cancel'), false);

    output('bad-rate', 1, 16000);
    await until(() => receipt('playback.cancelled', 'bad-rate'));
    assert.equal(receipt('playback.started', 'bad-rate'), false);
    assert.equal((await observe()).queuedNodes, 0);

    output('r2', 4);
    send(owner, { type: 'audio.done', responseId: 'r2' });
    await until(() => receipt('playback.started', 'r2'));
    assert.equal(receipt('playback.ended', 'r2'), false);
    await until(() => receipt('playback.ended', 'r2'));
    const drained = await observe();
    assert.equal(drained.terminal.kind, 'drained');
    assert.equal(drained.queuedNodes, 0);

    output('r3');
    await until(() => receipt('playback.started', 'r3'));
    send(owner, { type: 'playback.clear', reason: 'fixture-clear' });
    await until(() => receipt('playback.cancelled', 'r3'));
    await page.waitForFunction(() => window.fixture.player.observe().rms < 0.001);
    const cleared = await observe();
    assert.equal(cleared.queuedNodes, 0);

    output('r4');
    await until(() => receipt('playback.started', 'r4'));
    await page.evaluate(() => window.fixture.takeover());
    await page.waitForFunction(() => window.fixture.statuses.includes('replaced') &&
      window.fixture.secondStatuses.some(s => s.state === 'ready' && s.lease === 2) &&
      window.fixture.player.observe().rms < 0.001 && window.mouth < 0.001);
    const replaced = await observe();
    assert.equal(replaced.queuedNodes, 0); assert.equal(replaced.terminal.kind, 'cut');
    assert.equal(await page.evaluate(() => window.fixture.adapter.ready), false);
    assert.equal(received.filter(x => x.msg.type === 'session.hello').length, 2);
    // The replaced SDK must not send a receipt via the replacement connection.
    assert.equal(receipt('playback.cancelled', 'r4'), false);
    console.log('GCP fake Gateway observations:', JSON.stringify({ stopped, silent, drained, cleared, replaced,
      receipts: received.filter(x => x.msg.type.startsWith('playback.')).map(x => [x.msg.type, x.msg.responseId]),
      taskEvents: await page.evaluate(() => window.fixture.tasks.map(t => t.type)) }));
  } finally { await page.evaluate(() => window.fixture.close()); }
}, {
  timeout: 90000,
  middleware(req, res, next) {
    if (req.url === '/__gcp-sdk.mjs') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return res.end(sdkBytes);
    }
    next();
  },
});
