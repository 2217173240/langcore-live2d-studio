import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createPcmRingEngine } from '../scripts/experiments/pcm-sink.worklet.mjs';
import { voiceDevPlugin } from '../server/voiceDevPlugin.ts';
import { createVoiceLease } from '../server/voiceLease.ts';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { AgentHostAdapter } from '../src/engine/agentHostAdapter.ts';
import { HostRenderFrame, stepAgentDriverInto } from '../src/hooks/renderLoopCore.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { bridge, until } from './agentPlaybackBridge.mjs';

const dt = 1 / 60;

function stateCommand(driver, payload) {
  driver.handleRawServerMessage(JSON.stringify({ type: 'state', requestId: crypto.randomUUID(), payload }));
}

test('state appearance waits for installation, merges patches and ignores obsolete or failed loads', async t => {
  const loads = [], applied = [];
  let rig = 'initial';
  const driver = new AgentDriverEngine({
    role: 'studio',
    prepareCharacter(id, signal) {
      if (id === 'installed') {
        rig = id;
        return true;
      }
      const ready = Promise.withResolvers();
      loads.push({ ...ready, signal });
      return ready.promise;
    },
    onExpression: expression => applied.push([rig, expression]),
    onProps: props => applied.push([rig, props]),
  });
  t.after(() => driver.dispose());
  stateCommand(driver, { characterId: 'first', expression: 'stale', props: { hat: true } });
  stateCommand(driver, { characterId: 'second', expression: 'smile', props: { hat: false } });
  stateCommand(driver, { state: 'listening', expression: 'calm', props: { bow: true } });
  assert.equal(driver.getSemanticState(), 'listening');
  assert.equal(loads[0].signal.aborted, true);
  loads[0].resolve(true);
  await loads[0].promise;
  assert.deepEqual(applied, []);
  rig = 'second';
  loads[1].resolve(true);
  await loads[1].promise;
  assert.deepEqual(applied, [['second', 'calm'], ['second', { hat: false, bow: true }]]);
  stateCommand(driver, { characterId: 'missing', expression: 'stale' });
  loads[2].resolve(false);
  await loads[2].promise;
  assert.equal(applied.length, 2);
  stateCommand(driver, { characterId: 'installed', expression: 'happy', props: { hat: true } });
  assert.deepEqual(applied.slice(2), [['installed', 'happy'], ['installed', { hat: true }]]);
  stateCommand(driver, { characterId: 'late', expression: 'stale' });
  driver.dispose();
  assert.equal(loads[3].signal.aborted, true);
  loads[3].resolve(true);
  await loads[3].promise;
  assert.equal(applied.length, 4);
});

test('a real host keeps state appearance persistent and aborts an unfinished switch when a clip starts', async t => {
  const loads = [];
  const host = new AgentHostAdapter({
    requestCharacter: (id, revision, signal) => loads.push({ id, revision, signal }),
    readCanvas: () => null,
    readCapabilities: () => ({ role: 'pet', characterId: 'first', availableCharacters: [], expressions: [], props: [] }),
  });
  const driver = new AgentDriverEngine({
    role: 'pet', prepareCharacter: host.prepareCharacter, releaseClip: signal => host.releaseClip(signal),
    onExpression: host.onExpression, onProps: host.onProps, getCapabilities: host.getCapabilities,
  });
  t.after(() => driver.dispose());
  stateCommand(driver, { characterId: 'first', expression: 'calm', props: { bow: true } });
  assert.deepEqual(host.appearance.persistent, {});
  assert.ok(host.markInstalled(loads[0].revision));
  await Promise.resolve();
  const expected = { expression: 'calm', props: { bow: true } };
  assert.deepEqual(host.appearance, { persistent: expected, clip: null });
  stateCommand(driver, { characterId: 'second', expression: 'stale' });
  driver.handleRawServerMessage(JSON.stringify({ type: 'perform', requestId: 'clip', playbackId: 'clip',
    payload: { version: 1, characterId: 'first', durationSec: 1, expression: 'alert' } }));
  assert.equal(loads[1].signal.aborted, true);
  assert.equal(host.markInstalled(loads[1].revision), false);
  await Promise.resolve();
  assert.deepEqual(host.appearance, { persistent: expected, clip: { expression: 'alert' } });
});

async function duplex(t, role = 'studio') {
  const { base, connect, status, sockets } = await bridge(t);
  const engine = await connect(role);
  assert.equal(status().clients[0].supportsScopedInterrupt, true);
  const [socket] = sockets.clients;
  const next = once(socket, 'message', { signal: t.signal });
  engine.notifyCapabilitiesChanged();
  const announcement = JSON.parse((await next)[0]);
  assert.equal(announcement.capabilities.supportsParallelGesture, true);
  const lease = createVoiceLease();
  const { clientId, epoch } = lease.acquire(status().primaryClientId, 'stream');
  t.after(() => lease.release(clientId, epoch));
  const generation = 17;
  const ring = createPcmRingEngine({ outputRate: 48000, generation });
  const samples = Float32Array.from({ length: 48000 }, (_, i) => 0.2 * Math.sin(i * Math.PI / 12));
  assert.ok(ring.appendChunk({ sourceRate: 48000, generation, chunkId: 'tone', token: 1, samples }));
  const output = new Float32Array(128);
  let cuts = 0;
  // Node has no AudioContext. Feed the real worklet ring at the driver's browser device boundary.
  engine.devPcmSource = {
    hasOutputLease: () => lease.verify(clientId, epoch),
    sample() {
      if (ring.getSnapshot().stopped) return null;
      const rendered = ring.render(output);
      assert.equal(rendered.underrunFrames, 0);
      return rendered;
    },
    cancel() {
      cuts++;
      ring.cut(generation);
    },
  };
  async function send(action, body) {
    const response = await fetch(base + action, { method: 'POST', body: JSON.stringify({ version: 1, ...body }) });
    const receipt = await response.json();
    assert.equal(response.status, 202, JSON.stringify(receipt));
    if (action === 'perform') await until(() => status().activeRequestId === receipt.requestId);
    return receipt;
  }
  function sample() {
    const pose = createDefaultParams();
    engine.sample(pose, dt);
    return pose;
  }
  return { engine, ring, generation, sample, send, lease, cuts: () => cuts };
}

test('100 same-window gesture replacements leave every PCM quantum intact and release sparse channels', async t => {
  const { engine, ring, generation, sample, send, cuts } = await duplex(t);
  let now = performance.now();
  t.mock.method(performance, 'now', () => now);
  assert.ok(sample().ParamMouthOpenY > 0);
  for (let i = 0; i < 100; i++) {
    const angle = i % 2 === 0 ? 12 : -12;
    await send('perform', {
      track: 'gesture', mode: 'interrupt', durationSec: 0.25,
      keyframes: [{ t: 0, params: { ParamAngleX: angle, ParamMouthOpenY: 0, ParamMouthPress: 1 } }],
    });
    const pose = sample();
    assert.equal(pose.ParamAngleX, angle);
    assert.ok(pose.ParamMouthOpenY > 0);
    assert.equal(pose.ParamMouthPress, 0);
    assert.equal(engine.getPlaybackTelemetry().pcmGeneration, generation);
    assert.equal(engine.getPlaybackTelemetry().ownsOutput, true);
  }
  now += 270;
  sample();
  const released = sample();
  assert.equal(released.ParamAngleX, 0);
  assert.equal(released.ParamMouthPress, 0);
  assert.ok(released.ParamMouthOpenY > 0.5);
  assert.equal(ring.getSnapshot().renderedThrough, 103 * 128);
  assert.equal(ring.getSnapshot().stopped, null);
  assert.equal(cuts(), 0);
  await send('interrupt', { scope: 'speech' });
  await until(() => cuts() === 1);
  assert.equal(sample().ParamMouthOpenY, 0);
  const manual = createDefaultParams();
  manual.ParamMouthOpenY = 0.31;
  manual.ParamMouthPress = 0.42;
  assert.equal(engine.sample(manual, dt), false);
  assert.equal(manual.ParamMouthOpenY, 0.31);
  assert.equal(manual.ParamMouthPress, 0.42);
});

test('gesture, performance and speech stops are independent on the Pet connection', async t => {
  const { engine, sample, send, cuts } = await duplex(t, 'pet');
  const gesture = { durationSec: 10, keyframes: [{ t: 0, params: { ParamAngleY: 8 } }] };
  await send('perform', { ...gesture, track: 'gesture' });
  assert.equal(sample().ParamAngleY, 8);
  await send('interrupt', { scope: 'gesture' });
  await until(() => !engine.getPlaybackTelemetry().gestureActive);
  const speaking = sample();
  assert.ok(speaking.ParamAngleY > 0 && speaking.ParamAngleY <= 2.2, 'only a speech accent remains');
  assert.ok(speaking.ParamMouthOpenY > 0);
  assert.equal(cuts(), 0);
  await send('perform', gesture);
  assert.equal(engine.getPlaybackTelemetry().gestureActive, true);
  await send('perform', { durationSec: 10, speech: { text: 'あーー' },
    keyframes: [{ t: 0, params: { ParamAngleX: 9, ParamMouthUpperUp: 0.85 } }] });
  const combined = sample();
  assert.equal(combined.ParamAngleX, 9);
  assert.equal(combined.ParamAngleY, 8);
  assert.ok(combined.ParamMouthOpenY > 0);
  await send('interrupt', { scope: 'performance' });
  await until(() => !engine.getPlaybackTelemetry().performanceActive);
  assert.equal(sample().ParamAngleY, 8);
  assert.equal(cuts(), 0);
  await send('interrupt', { scope: 'speech' });
  await until(() => cuts() === 1);
  const silent = sample();
  assert.equal(silent.ParamMouthOpenY, 0);
  assert.equal(silent.ParamAngleY, 8);
  const afterCut = sample();
  assert.equal(afterCut.ParamMouthOpenY, 0, 'the fading performance cannot reopen a stopped mouth');
  assert.equal(afterCut.ParamMouthUpperUp, 0);
  engine.interrupt();
  assert.equal(engine.getPlaybackTelemetry().gestureActive, false);
});

test('Studio TTS temporarily overrides PCM while the silent gesture timeline and playout both advance', async t => {
  const { engine, send, cuts, ring } = await duplex(t);
  let now = performance.now();
  t.mock.method(performance, 'now', () => now);
  await send('perform', { track: 'gesture', durationSec: 5, keyframes: [
    { t: 0, params: { ParamAngleY: -10 } },
    { t: 5, ease: 'linear', params: { ParamAngleY: 10 } },
  ] });
  const frame = new HostRenderFrame();
  const manual = Object.freeze(createDefaultParams());
  const plugins = new Map([['mouth', { ParamMouthPucker: 1 }]]);
  function draw(mouth) {
    const working = createDefaultParams();
    frame.begin(working, manual, performance.now(), dt, [], false, false);
    frame.studioFrame(mouth, null, plugins, dt);
    stepAgentDriverInto(working, engine, dt, frame);
    return working;
  }
  const first = draw({ open: 0.94, form: 0.6, funnel: 0.5, pucker: 0.1 });
  assert.equal(first.ParamMouthOpenY, 0.94);
  assert.equal(first.ParamMouthPucker, 0.1);
  now += 20;
  const next = draw(null);
  assert.ok(next.ParamAngleY > first.ParamAngleY);
  assert.ok(next.ParamMouthOpenY > 0 && next.ParamMouthOpenY < 0.94);
  assert.equal(next.ParamMouthPucker, 0);
  assert.equal(ring.getSnapshot().renderedThrough, 256);
  assert.equal(cuts(), 0);
});

test('Pet speech-only frames own the whole mouth through agent sampling until their TTL expires', async t => {
  const { engine, send } = await duplex(t, 'pet');
  await send('perform', { track: 'gesture', keyframes: [{ t: 0, params: { ParamAngleX: -12, ParamMouthPress: 1 } }] });
  const frame = new HostRenderFrame();
  const manual = Object.freeze(createDefaultParams());
  const remote = { source: 'speech', mouthOnly: true, ts: 1000,
    params: { ParamMouthOpenY: 0.86, ParamMouthForm: -0.4, ParamAngleX: 22 } };
  function draw(time) {
    const working = createDefaultParams();
    frame.begin(working, manual, time, dt, [], false, false);
    frame.petFrame(working, remote, time);
    stepAgentDriverInto(working, engine, dt, frame);
    return working;
  }
  const fresh = draw(1250);
  assert.equal(fresh.ParamMouthOpenY, 0.86);
  assert.equal(fresh.ParamMouthForm, -0.4);
  assert.equal(fresh.ParamMouthPress, 0);
  assert.equal(fresh.ParamAngleX, -12);
  assert.notEqual(draw(1251).ParamMouthOpenY, 0.86);
  assert.notEqual(draw(999).ParamMouthOpenY, 0.86);
});

test('a revoked output lease releases the stream mouth and leaves the gesture running', async t => {
  const { engine, ring, sample, send, lease } = await duplex(t);
  await send('perform', { track: 'gesture', durationSec: 10,
    keyframes: [{ t: 0, params: { ParamAngleY: 7 } }] });
  assert.ok(sample().ParamMouthOpenY > 0);
  lease.revoke('handoff');
  const released = sample();
  assert.equal(engine.getPlaybackTelemetry().ownsOutput, false);
  assert.equal(released.ParamMouthOpenY, 0);
  assert.equal(released.ParamAngleY, 7);
  assert.equal(ring.getSnapshot().renderedThrough, 128);
});

test('an operation-specific stop leaves the other gesture and the stream untouched', async t => {
  const { engine, sample, send, cuts } = await duplex(t);
  const gesture = { track: 'gesture', mode: 'interrupt', durationSec: 10 };
  const earlier = await send('perform', gesture);
  await send('perform', { ...gesture, keyframes: [{ t: 0, params: { ParamAngleX: 11 } }] });
  await send('interrupt', { scope: 'all', operationId: earlier.operationId });
  await send('state', { state: 'listening' });
  await until(() => engine.getSemanticState() === 'listening');
  assert.equal(sample().ParamAngleX, 11);
  assert.equal(cuts(), 0);
});

test('voice plugin accepts a real loopback development socket and stays detached in other modes', async t => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  t.after(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });
  const plugin = voiceDevPlugin();
  assert.equal(plugin.apply, 'serve');
  const httpServer = createServer();
  const configure = (mode, host) => plugin.configureServer({ httpServer, config: { mode, server: { host }, logger: { warn() {} } } });
  await configure('production', '127.0.0.1');
  await configure('development', '0.0.0.0');
  assert.equal(httpServer.listenerCount('upgrade'), 0);
  await configure('development', '127.0.0.1');
  httpServer.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');
  const host = '127.0.0.1:' + httpServer.address().port;
  const ws = new WebSocket('ws://' + host + '/ws/voice', { origin: 'http://' + host });
  t.after(async () => {
    ws.terminate();
    await new Promise(resolve => httpServer.close(resolve));
  });
  const events = [];
  ws.on('message', raw => {
    const message = JSON.parse(raw);
    events.push(message.action ?? message.type);
  });
  await until(() => events.includes('voice:ready'));
  ws.send(JSON.stringify({ type: 'voice:close' }));
  await once(ws, 'close', { signal: AbortSignal.timeout(3000) });
  assert.ok(events.includes('session.closed'));
});

test('Co-Gaze revokes geometry, stale input and TTL immediately while motion settles', () => {
  const frame = new HostRenderFrame();
  const driver = new AgentDriverEngine({ role: 'pet', onFocusTarget: point => frame.setFocusPoint(point, 100) });
  const point = { x: 780, y: 300, space: 'client-css', viewRevision: frame.getViewRevision(), ttlMs: 50 };
  function draw(now, permitted = true) {
    const pose = createDefaultParams();
    assert.equal(frame.resolveFocus(now, { x: 400, y: 300 }, 800, 600), permitted);
    stepAgentDriverInto(pose, driver, dt, frame);
    return pose;
  }
  driver.setFocusTarget(point);
  const first = draw(100);
  assert.ok(first.ParamEyeBallX > first.ParamAngleX / 22 && first.ParamAngleX > 0);
  const peak = draw(120);
  assert.ok(peak.ParamAngleX > first.ParamAngleX);
  frame.updateGeometry({ boundsDip: { x: 40, y: 20, width: 800, height: 600 }, scaleFactor: 2, viewRevision: 1 });
  assert.equal(frame.getViewRevision(), 1);
  const fading = draw(121, false);
  assert.ok(fading.ParamAngleX > 0 && fading.ParamAngleX < peak.ParamAngleX);
  driver.setFocusTarget(point);
  assert.ok(draw(122, false).ParamAngleX < fading.ParamAngleX);
  driver.setFocusTarget({ ...point, space: 'screen-dip', viewRevision: 1, eyesOnly: true });
  const eyes = draw(149);
  assert.ok(eyes.ParamEyeBallX > 0);
  assert.equal(eyes.ParamAngleX, 0);
  const expired = draw(150, false);
  assert.ok(expired.ParamEyeBallX > 0 && expired.ParamEyeBallX < eyes.ParamEyeBallX);
  for (let i = 1; i < 36; i++) draw(150 + i * dt * 1000, false);
  assert.deepEqual(draw(750, false), createDefaultParams());
  driver.dispose();
});

test('buffered host state and a simultaneous clip do not steal each other’s installation claim', async t => {
  for (const stateFirst of [true, false]) {
    const loads = [];
    const host = new AgentHostAdapter({
      requestCharacter: (id, revision, signal) => loads.push({ id, revision, signal }),
      readCanvas: () => null,
      readCapabilities: () => ({ role:'pet', characterId:'first', availableCharacters:[], expressions:[], props:[] }),
    });
    const driver = new AgentDriverEngine({
      role:'pet', prepareCharacter:host.prepareCharacter, bufferStateAppearance:true,
      releaseClip:signal => host.releaseClip(signal), onExpression:host.onExpression,
      onProps:host.onProps, getCapabilities:host.getCapabilities,
    });
    t.after(() => driver.dispose());
    const select = () => stateCommand(driver, { characterId:'next', props:{ glasses:false } });
    if (stateFirst) select();
    driver.handleRawServerMessage(JSON.stringify({ type:'perform', requestId:'clip', playbackId:'clip',
      payload:{ track:'performance', ...(!stateFirst && { characterId:'next' }), durationSec:5, expression:'happy' } }));
    if (stateFirst) driver.interrupt('performance');
    else select();
    assert.equal(loads.length, 1);
    assert.equal(loads[0].signal.aborted, false);
    assert.equal(host.ready, 'loading');
    assert.equal(host.markInstalled(loads[0].revision), true);
    await Promise.resolve();
    assert.deepEqual(host.appearance.persistent, { props:{ glasses:false } });
    assert.deepEqual(host.appearance.clip, stateFirst ? null : { expression:'happy' });
    driver.interrupt('performance');
    assert.deepEqual(host.appearance, { persistent:{ props:{ glasses:false } }, clip:null });
  }
});
