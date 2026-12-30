import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createVoiceBridgeServer, mountVoiceBridge } from '../../server/voiceSession.ts';
import { browserTest } from '../helpers/browser.mjs';
import { createMossLiveSimServer } from '../../scripts/experiments/moss-live-sim-server.mjs';
import { createLiveSession } from '../../scripts/experiments/live-session.mjs';
import { createPcmRingEngine } from '../../scripts/experiments/pcm-sink.worklet.mjs';
import { createVoiceLease } from '../../server/voiceLease.ts';

async function until(read) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (read()) return;
    await wait(5);
  }
  assert.fail('Timed out waiting for ' + read);
}

// Advance the actual worklet ring by an exact number of device frames.
class OutputNode {
  constructor(ctx, name, { processorOptions }) {
    assert.equal(name, 'live2d-pcm-sink');
    this.ctx = ctx;
    ctx.node = this;
    this.ring = createPcmRingEngine({ outputRate: ctx.sampleRate, ...processorOptions });
    this.parameters = new Map([['gate', { setValueAtTime: (value, at) => { this.gate = { value, at }; } }]]);
    this.port = {
      postMessage: message => {
        if (message.type === 'append') assert.ok(this.ring.appendChunk(message));
        if (message.type === 'cut') {
          const data = this.ring.cut(message.generation);
          queueMicrotask(() => this.port.onmessage?.({ data }));
        }
      },
      close: () => { this.closed = true; },
    };
  }
  connect() { this.connected = true; }
  disconnect() { this.connected = false; }
  render(frames) {
    const output = new Float32Array(frames);
    const data = this.ring.render(output);
    this.ctx.currentTime += frames / this.ctx.sampleRate;
    this.port.onmessage({ data });
    return output;
  }
}

class AudioDevice extends EventTarget {
  sampleRate = 48000;
  currentTime = 0;
  audioWorklet = { addModule: async url => assert.match(url.pathname, /pcm-sink\.worklet\.mjs$/) };
  async resume() { this.state = 'running'; }
  getOutputTimestamp() { return { contextTime: this.currentTime, performanceTime: 1 }; }
}

let labBridge;
browserTest('the lab shows live prerequisites and keeps the active mode with a localized stop notice',
  async (t, { page, origin, httpServer }) => {
    labBridge = await mountVoiceBridge(httpServer, { mode: 'sim', apiKey: '', maxDurationSec: 19 });
    t.after(() => labBridge());
    assert.equal(typeof labBridge.handleHealth, 'function', 'the shared bridge must expose voice health');
    await page.goto(origin + '/?mode=manual&voiceLab=1');
    await page.locator('#voice-lab .lab-live > summary').click();
    const sim = page.locator('[data-voice-mode="sim"]');
    const live = page.locator('[data-voice-mode="moss-live"]');
    const start = page.locator('[data-voice-action="startSession"]');
    const alert = page.locator('.lab-session [role="alert"]');
    await sim.click();
    await page.locator('.lab-health').filter({ hasText: 'Live key missing · Live up to 19s · Output free' }).waitFor();
    await page.waitForFunction(async () => (await (await fetch('/api/agent/status')).json()).primaryClientId);
    await start.click();
    await page.waitForFunction(() => window.__live2dVoiceLab.getTelemetry().leaseActive);
    await live.click();
    assert.equal(await sim.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => window.__live2dVoiceLab.getTelemetry().notice), 'MODE_SWITCH_REQUIRES_STOP');
    const notices = new Set();
    for (const lang of ['en', 'zh-CN', 'zh-TW', 'ja', 'ko']) {
      await page.evaluate(lang => { document.documentElement.lang = lang; }, lang);
      const message = await alert.innerText();
      assert.ok(message && !message.includes('MODE_SWITCH_REQUIRES_STOP'));
      notices.add(message);
      assert.match(await page.locator('.lab-health').innerText(), /19/);
    }
    assert.equal(notices.size, 5);
    await page.locator('[data-voice-action="stopSession"]').click();
    await start.waitFor();
    await live.click();
    assert.equal(await live.getAttribute('aria-pressed'), 'true');
    await start.click();
    await alert.filter({ hasText: 'MOSS API' }).waitFor();
    assert.equal(await page.evaluate(() => window.__live2dVoiceLab.getTelemetry().lastError), 'MISSING_API_KEY');
  }, { middleware(req, res, next) {
    if (!labBridge.handleHealth(req, res)) next();
  } });

test('duplex sim drives the mouth, keeps speech through tools, truncates on barge-in and delivers only B', async t => {
  const sim = await createMossLiveSimServer({ requireAuth: true });
  t.after(() => sim.close());
  const voiceLease = createVoiceLease();
  const previous = voiceLease.acquire('finite', 'finite');
  voiceLease.release(previous.clientId, previous.epoch);
  const bridge = await createVoiceBridgeServer({ mode: 'sim', upstreamUrl: sim.url, maxDurationSec: 25, voiceLease });
  t.after(() => bridge.close());
  const original = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = OutputNode;
  t.after(() => {
    if (original) globalThis.AudioWorkletNode = original;
    else delete globalThis.AudioWorkletNode;
  });
  const controls = [], posts = [], focus = [];
  const ctx = new AudioDevice();
  let source, ws, viewRevision = 8, hasOutputLease;
  const options = {
    origin: bridge.origin,
    WebSocket: class extends WebSocket {
      constructor(url) {
        assert.equal(url, bridge.url + '?mode=sim&avatarDispatch=client');
        super(url, { origin: bridge.origin });
        ws = this;
      }
      send(message) {
        if (typeof message === 'string') controls.push(JSON.parse(message));
        super.send(message);
      }
    },
    engine: {
      attachDevPcmSource(create, options) {
        hasOutputLease = options.hasOutputLease;
        assert.equal(hasOutputLease(), false);
        return source = create(ctx, () => !!source);
      },
      detachDevPcmSource(current) {
        assert.equal(current, source);
        source = null;
        current.cancel();
      },
    },
    hostHooks: { setFocusPoint: value => focus.push(value), getViewRevision: () => viewRevision,
      getViewportRect: () => ({ left: 80, top: 30, width: 400, height: 200 }) },
    async fetch(path, options) {
      if (path === '/api/voice/health') return fetch(bridge.origin + path, options);
      const body = JSON.parse(options.body);
      posts.push({ path, body });
      return Response.json({ ok: true, requestId: body.requestId, target: body.target, deliveredTo: 1 });
    },
  };
  const session = createLiveSession(options);
  assert.equal(session.getTelemetry().memory, null);
  t.after(() => session.stop());
  assert.equal(session.start(), session.start());
  const ready = await session.start();
  const telemetry = session.getTelemetry;
  assert.equal(ready.status, 'ready');
  assert.equal(ready.audioContextState, 'running');
  assert.equal(ready.leaseEpoch, 2);
  assert.equal(ready.maxDurationSec, 25);
  assert.equal(hasOutputLease(), true);
  assert.equal(ready.sessionId, sim.sessions[0].sessionId);
  assert.equal(controls[0].type, 'voice:start');
  const log = sim.sessions[0];
  await until(() => ctx.node?.ring.getSnapshot().queuedFrames >= 19200);
  const node = ctx.node;
  const generation = telemetry().generation;
  assert.ok(node.render(9600).some(sample => Math.abs(sample) > 0.05));
  assert.ok(source.sample().rms > 0.05);
  await until(() => telemetry().activeTasks.some(t => t.taskId === 'A' && t.status === 'running') &&
    telemetry().gestures === 1 && focus.length && controls.filter(m => m.type === 'tool:result').length === 3);
  assert.ok(posts.some(({ path, body }) => path === '/api/agent/state' && body.expression === 'smile'));
  const gesture = posts.find(({ path }) => path === '/api/agent/perform').body;
  assert.equal(gesture.version, 1);
  assert.equal(gesture.track, 'gesture');
  assert.equal(gesture.speech, undefined);
  assert.ok(gesture.keyframes.some(frame => frame.params.ParamAngleY < 0));
  assert.equal(controls.filter(m => m.type === 'tool:result' && m.output.dispatched).length, 3);
  await until(() => log.received.filter(m => m.action === 'response.create').length === 3);
  assert.equal(log.received.filter(m => m.item?.type === 'function_call_output' &&
    JSON.parse(m.item.output).dispatched).length, 3);
  const memory = { revision: 3, writerEpoch: crypto.randomUUID(), tasks: [],
    permanentMemory: { text: '短句', units: 1 }, limits: { permanentMemoryUnits: 100 } };
  ws.emit('message', JSON.stringify({ type: 'memory:snapshot', memory }), false);
  assert.deepEqual(telemetry().memory, memory);
  for (const name of ['memory_memorize', 'task_note', 'task_peek']) {
    ws.emit('message', JSON.stringify({ action: 'response.function_call_arguments.done',
      data: { call_id: 'server-' + name, name, arguments: '{}' } }), false);
  }
  assert.equal(controls.filter(m => m.type === 'tool:result').length, 3);
  assert.equal(telemetry().lastError, null);
  assert.ok(await session.triggerSilentGesture());
  assert.equal(focus.at(-1).viewRevision, 8);
  viewRevision++;
  assert.ok(session.setCoGazeTarget(0));
  const left = focus.at(-1);
  assert.equal(left.viewRevision, 9);
  assert.equal(left.space, 'client-css');
  assert.deepEqual([left.x, left.y, left.ttlMs], [120, 105, 8000]);
  assert.ok(session.setCoGazeTarget(2));
  assert.ok(focus.at(-1).x > left.x);
  session.invalidateCoGaze();
  assert.equal(focus.at(-1), null);
  assert.equal(node.gate, undefined);
  assert.equal(source.sample().generation, generation);
  assert.ok(node.render(12000).some(sample => sample !== 0));
  assert.equal(telemetry().ackedChunks, 1);
  assert.equal(controls.find(m => m.type === 'playout:receipt').receipt.leaseEpoch, ready.leaseEpoch);
  const cut = session.triggerBargeIn();
  assert.equal(session.triggerBargeIn(), cut);
  assert.deepEqual(node.gate, { value: 0, at: ctx.currentTime });
  assert.equal(source.sample(), null);
  assert.equal((await cut).playedAudioMs, 50);
  await until(() => telemetry().status === 'interrupted');
  assert.equal(telemetry().evidenceTier, 'deviceEstimated');
  assert.equal(telemetry().playedAudioMs, 50);
  assert.equal(telemetry().heardText, 'one t');
  assert.ok(telemetry().transcript.length > telemetry().heardText.length);
  assert.equal(log.sent.find(m => m.action === 'response.interrupted').data.reason, 'user_interrupt');
  assert.deepEqual(log.received.filter(m => m.action.startsWith('playback.')), [
    { action: 'playback.chunk.completed', run_id: 'run_1', turn_id: 'turn_1', chunk_id: 'chunk_1' },
    { action: 'playback.stopped', run_id: 'run_1', turn_id: 'turn_1', played_audio_ms: 50 },
  ]);
  assert.deepEqual(telemetry().activeTasks.map(task => [task.taskId, task.status]), [['A', 'running']]);
  const spec = { objective: 'Count the default rig textures', idempotencyKey: crypto.randomUUID() };
  assert.ok(session.reviseTask(spec));
  assert.equal(session.reviseTask(), false);
  assert.deepEqual(controls.at(-1), { type: 'task:revise', taskId: 'A', ...spec });
  await until(() => telemetry().tasks.some(task => task.taskId === 'B' && task.delivery === 'acknowledged'));
  await until(() => telemetry().lateResults === 1);
  assert.equal(telemetry().tasks.find(task => task.taskId === 'B').revision, 2);
  assert.equal(controls.some(m => /session\.(thinking|commentary)\.append/.test(m.action ?? m.type)), false);
  assert.deepEqual(log.appends.map(m => [m.action, m.delegation_id]), [
    ['session.thinking.append', 'A'], ['session.thinking.append', 'B'], ['session.commentary.append', 'B'],
  ]);
  const result = JSON.parse(log.appends.at(-1).content);
  assert.ok(result.textures > 0);
  const stop = session.stop();
  assert.equal(session.stop(), stop);
  const final = await stop;
  assert.equal(hasOutputLease(), false);
  assert.equal(final.lastError, null);
  assert.equal(final.status, 'closed');
  assert.deepEqual(final.lastUsage, log.sent.find(m => m.action === 'session.closed').data.usage);
  assert.equal(final.lastUsage.total_duration_ms, 2400);
  assert.equal(log.received.filter(m => m.action === 'session.close').length, 1);
  assert.equal(ws.readyState, WebSocket.CLOSED);
  await until(() => sim.server.clients.size === 0);
  assert.equal(source, null);
  assert.equal(node.closed, true);
  assert.equal(node.connected, false);
  assert.deepEqual(final.activeTasks, []);
});

test('server revocation cuts the gate and drops the mouth lease before disconnect', async t => {
  const voiceLease = createVoiceLease();
  const bridge = await createVoiceBridgeServer({ mode: 'sim', voiceLease });
  t.after(() => bridge.close());
  const original = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = OutputNode;
  t.after(() => {
    if (original) globalThis.AudioWorkletNode = original;
    else delete globalThis.AudioWorkletNode;
  });
  const ctx = new AudioDevice();
  const observed = [], controls = [];
  let hasOutputLease;
  const session = createLiveSession({
    origin: bridge.origin,
    WebSocket: class extends WebSocket {
      constructor(url) { super(url, { origin: bridge.origin }); }
      send(frame) {
        if (typeof frame === 'string') controls.push(JSON.parse(frame));
        super.send(frame);
      }
    },
    engine: {
      attachDevPcmSource(create, options) {
        hasOutputLease = options.hasOutputLease;
        return create(ctx, () => true);
      },
      detachDevPcmSource(source) { source.cancel(); },
    },
    fetch: (path, init) => fetch(bridge.origin + path, init),
    onChange(snapshot) {
      const proposal = snapshot.activeTasks.find(task => task.status === 'proposed');
      if (proposal) session.approveTask(proposal.taskId);
      if (snapshot.lastError === 'LEASE_LOST') {
        observed.push([snapshot.status, hasOutputLease(), ctx.node.gate?.value, snapshot.mouthRms]);
      }
    },
  });
  t.after(() => session.stop());
  await session.start();
  assert.equal(voiceLease.current()?.epoch, session.getTelemetry().leaseEpoch);
  await until(() => ctx.node?.ring.getSnapshot().queuedFrames > 0 && session.getTelemetry().activeTasks[0]?.status === 'running');
  assert.ok(session.cancelTask('A'));
  await until(() => session.getTelemetry().activeTasks.length === 0);
  assert.deepEqual(controls.filter(frame => frame.type?.startsWith('task:')), [
    { type: 'task:approve', taskId: 'A', revision: 1 },
    { type: 'task:cancel', taskId: 'A', revision: 1 },
  ]);
  ctx.node.render(9600);
  assert.ok(session.getTelemetry().mouthRms > 0);
  assert.equal(hasOutputLease(), true);
  voiceLease.revoke('handoff');
  await until(() => session.getTelemetry().status === 'closed');
  assert.deepEqual(observed[0], ['closing', false, 0, 0]);
  assert.equal(session.getTelemetry().lastError, 'LEASE_LOST');
  assert.equal(ctx.node.closed, true);
});

test('preconditions fail before opening the microphone or socket and preserve the exact error', async () => {
  for (const [code, health] of [
    ['MISSING_API_KEY', { liveConfigured: false }],
    ['VOICE_SESSION_OCCUPIED', { occupied: true }],
    ['AUDIO_OUTPUT_BUSY', { lease: { kind: 'finite' } }],
    ['AUDIO_GESTURE_REQUIRED', {}],
  ]) {
    let requests = 0, opened = 0, closed = 0;
    const session = createLiveSession({
      mode: 'moss-live', origin: 'http://127.0.0.1',
      AudioContext: class extends AudioDevice {
        async resume() { this.state = code === 'AUDIO_GESTURE_REQUIRED' ? 'suspended' : 'running'; }
        async close() { closed++; }
      },
      fetch(path, { signal }) {
        assert.equal(path, '/api/voice/health');
        assert.ok(signal instanceof AbortSignal);
        requests++;
        return Response.json({ ok: true, ...health });
      },
      mediaDevices: { getUserMedia() { opened++; } },
      WebSocket: class { constructor() { opened++; } },
    });
    await assert.rejects(session.start(), { message: code });
    const final = await session.stop();
    assert.equal(final.lastError, code);
    assert.equal(final.leaseEpoch, 0);
    assert.equal(requests, 1);
    assert.equal(opened, 0);
    assert.equal(closed, 1);
  }
});

test('live budget is bounded and hanging up during mic permission retires a late stream before connecting', async () => {
  const requested = Promise.withResolvers();
  const permission = Promise.withResolvers();
  let opened = 0, closed = 0, stopped = 0;
  const session = createLiveSession({
    mode: 'moss-live', origin: 'http://127.0.0.1', maxDurationSec: 3600,
    WebSocket: class { constructor() { opened++; } },
    AudioContext: class extends AudioDevice {
      audioWorklet = { addModule: async () => {} };
      async close() { closed++; }
    },
    mediaDevices: {
      getUserMedia(options) {
        requested.resolve(options);
        return permission.promise;
      },
    },
  });
  assert.equal(session.getTelemetry().maxDurationSec, 25);
  const started = assert.rejects(session.start(), /SESSION_CLOSED/);
  assert.equal((await requested.promise).video, false);
  const final = await session.stop();
  await started;
  assert.equal(final.status, 'closed');
  assert.equal(final.lastUsage, null);
  permission.resolve({ getTracks: () => [{ stop() { stopped++; } }] });
  await until(() => stopped === 1);
  assert.equal(opened, 0);
  assert.equal(closed, 1);
});
