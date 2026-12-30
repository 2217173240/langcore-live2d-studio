import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createVoiceBridgeServer } from '../../server/voiceSession.ts';
import { createMossLiveSimServer } from '../../scripts/experiments/moss-live-sim-server.mjs';
import { createLiveSession } from '../../scripts/experiments/live-session.mjs';
import { createPcmRingEngine } from '../../scripts/experiments/pcm-sink.worklet.mjs';
import { inspectLocalRig } from '../../scripts/experiments/task-controller.mjs';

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

test('duplex sim drives the mouth, keeps speech through tools, truncates on barge-in and delivers only B', async t => {
  const sim = await createMossLiveSimServer({ requireAuth: true });
  t.after(() => sim.close());
  const bridge = await createVoiceBridgeServer({ mode: 'sim', upstreamUrl: sim.url, maxDurationSec: 25 });
  t.after(() => bridge.close());
  const original = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = OutputNode;
  t.after(() => {
    if (original) globalThis.AudioWorkletNode = original;
    else delete globalThis.AudioWorkletNode;
  });
  const controls = [], posts = [], focus = [];
  const ctx = new AudioDevice();
  let source, ws, viewRevision = 8, legacy = false;
  const release = Promise.withResolvers();
  let signalA;
  const options = {
    origin: bridge.origin,
    WebSocket: class extends WebSocket {
      constructor(url) {
        assert.equal(url, bridge.url + '?mode=sim&avatarDispatch=client');
        super(legacy ? bridge.url : url, { origin: bridge.origin });
        this.on('error', error => { legacy = error.message === 'Unexpected server response: 404'; });
        ws = this;
      }
      send(message) {
        if (typeof message === 'string') controls.push(JSON.parse(message));
        super.send(message);
      }
    },
    engine: {
      attachDevPcmSource(create) { return source = create(ctx, () => !!source); },
      detachDevPcmSource(current) {
        assert.equal(current, source);
        source = null;
        current.cancel();
      },
    },
    hostHooks: { setFocusPoint: value => focus.push(value), getViewRevision: () => viewRevision },
    async fetch(path, options) {
      const body = JSON.parse(options.body);
      posts.push({ path, body });
      return Response.json({ ok: true, requestId: body.requestId, target: body.target, deliveredTo: 1 });
    },
    async executeTask(spec, context) {
      const result = await inspectLocalRig(spec, context);
      if (spec.taskId === 'A') {
        signalA = context.signal;
        await release.promise;
      }
      return { ...result, revision: spec.revision };
    },
  };
  let session = createLiveSession(options);
  t.after(async () => { release.resolve(); await session.stop(); });
  assert.equal(session.start(), session.start());
  const ready = await session.start().catch(async error => {
    // Only the pre-query loopback fixture has a bare, simulator-pinned route.
    if (!legacy) throw error;
    await session.stop();
    t.diagnostic('Legacy simulator route. Browser tool results are checked at the socket boundary.');
    session = createLiveSession(options);
    return session.start();
  });
  const telemetry = session.getTelemetry;
  assert.equal(ready.status, 'ready');
  assert.equal(ready.sessionId, sim.sessions[0].sessionId);
  assert.equal(controls[0].type, 'voice:start');
  const log = sim.sessions[0];
  await until(() => ctx.node?.ring.getSnapshot().queuedFrames >= 19200);
  const node = ctx.node;
  const generation = telemetry().generation;
  assert.ok(node.render(9600).some(sample => Math.abs(sample) > 0.05));
  assert.ok(source.sample().rms > 0.05);
  await until(() => signalA && telemetry().gestures === 1 && focus.length);
  assert.ok(posts.some(({ path, body }) => path === '/api/agent/state' && body.expression === 'smile'));
  const gesture = posts.find(({ path }) => path === '/api/agent/perform').body;
  assert.equal(gesture.version, 1);
  assert.equal(gesture.track, 'gesture');
  assert.equal(gesture.speech, undefined);
  assert.ok(gesture.keyframes.some(frame => frame.params.ParamAngleY < 0));
  assert.equal(controls.filter(m => m.type === 'tool:result' && m.output.dispatched).length, 3);
  if (!legacy) {
    await until(() => log.received.filter(m => m.action === 'response.create').length === 3);
    assert.equal(log.received.filter(m => m.item?.type === 'function_call_output' &&
      JSON.parse(m.item.output).dispatched).length, 3);
  }
  assert.ok(await session.triggerSilentGesture());
  assert.equal(focus.at(-1).viewRevision, 8);
  viewRevision++;
  assert.ok(session.setCoGazeTarget(0));
  const left = focus.at(-1);
  assert.equal(left.viewRevision, 9);
  assert.equal(left.space, 'client-css');
  assert.ok(session.setCoGazeTarget(2));
  assert.ok(focus.at(-1).x > left.x);
  session.invalidateCoGaze();
  assert.equal(focus.at(-1), null);
  assert.equal(node.gate, undefined);
  assert.equal(source.sample().generation, generation);
  assert.ok(node.render(12000).some(sample => sample !== 0));
  assert.equal(telemetry().ackedChunks, 1);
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
  assert.equal(signalA.aborted, false);
  assert.deepEqual(telemetry().activeTasks.map(task => [task.taskId, task.status]), [['A', 'running']]);
  assert.ok(session.reviseTask({ objective: 'Count the default rig textures' }));
  assert.equal(session.reviseTask(), false);
  assert.equal(signalA.aborted, true);
  await until(() => telemetry().tasks.some(task => task.taskId === 'B' && task.delivery === 'acknowledged'));
  release.resolve();
  await until(() => telemetry().lateResults === 1);
  assert.deepEqual(log.appends.map(m => [m.action, m.delegation_id]), [
    ['session.thinking.append', 'A'], ['session.thinking.append', 'B'], ['session.commentary.append', 'B'],
  ]);
  const result = JSON.parse(log.appends.at(-1).content);
  assert.equal(result.revision, 2);
  assert.ok(result.textures > 0);
  const stop = session.stop();
  assert.equal(session.stop(), stop);
  const final = await stop;
  if (!legacy) assert.equal(final.lastError, null);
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
