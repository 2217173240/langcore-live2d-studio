import assert from 'node:assert/strict';
import test from 'node:test';
import { createPcmRingEngine } from '../scripts/experiments/pcm-sink.worklet.mjs';
import { avatarGesture, createAvatarToolDispatcher } from '../scripts/experiments/task-controller.mjs';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { HostRenderFrame } from '../src/hooks/renderLoopCore.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { bridge, until } from './agentPlaybackBridge.mjs';

const dt = 1 / 60;
const manual = Object.freeze(createDefaultParams());

for (const reason of ['clear', 'physical input', 'expiry', 'view change']) {
  test('co-gaze releases permission immediately and settles within 600 ms on ' + reason, () => {
    const frame = new HostRenderFrame();
    const point = { x: 400, y: 300, space: 'client-css', viewRevision: 0 };
    if (reason === 'expiry') point.ttlMs = 1000;
    const pose = createDefaultParams();
    function draw(i, permitted) {
      const now = i * 1000 / 60;
      assert.equal(frame.resolveFocus(now, null, 400, 600), permitted);
      frame.begin(pose, manual, now, dt, [], false, false);
      frame.resolve(pose, undefined, dt);
    }
    frame.setFocusPoint(point, 0);
    for (let i = 0; i < 60; i++) draw(i, true);
    assert.ok(pose.ParamAngleX > 15 && pose.ParamEyeBallX > 0.85);
    if (reason === 'clear') frame.setFocusPoint(null, 1000);
    if (reason === 'physical input') frame.setPhysicalInputYield(true);
    if (reason === 'view change') frame.invalidateView();
    for (let i = 60; i < 96; i++) {
      const head = pose.ParamAngleX;
      const eye = pose.ParamEyeBallX;
      draw(i, false);
      assert.ok(pose.ParamAngleX >= 0 && pose.ParamAngleX <= head);
      assert.ok(pose.ParamEyeBallX >= 0 && pose.ParamEyeBallX <= eye);
      if (i === 60) {
        assert.ok(pose.ParamAngleX > head * 0.6 && pose.ParamAngleX < head);
        assert.ok(pose.ParamEyeBallX > eye * 0.6 && pose.ParamEyeBallX < eye);
        if (reason === 'physical input' || reason === 'view change') frame.setFocusPoint(point, 1000);
        frame.setPhysicalInputYield(false);
      }
    }
    assert.deepEqual(pose, manual);
    frame.setFocusPoint({ ...point, viewRevision: frame.getViewRevision() }, 1600);
    draw(96, true);
    frame.resetCharacter();
    draw(97, false);
    assert.deepEqual(pose, manual);
  });
}

test('speech takes the entire mouth on frame zero while the brow glides to manual', () => {
  const frame = new HostRenderFrame();
  const base = Object.freeze({ ...manual, ParamBrowLY: -0.2, ParamMouthPress: 0.1 });
  const presets = [{ id: 'default', params: {} }, { id: 'smile', params: {
    ParamBrowLY: 0.8, ParamBrowRY: 0.6, ParamMouthOpenY: 0.9, ParamMouthPress: 0.75,
  } }];
  const pose = createDefaultParams();
  frame.begin(pose, base, 0, 11, presets, true, false);
  frame.resolve(pose, undefined, 11);
  assert.ok(pose.ParamBrowLY > 0.79 && pose.ParamMouthPress > 0.7);
  for (let i = 0; i < 60; i++) {
    const prev = pose.ParamBrowLY;
    frame.begin(pose, base, i * dt * 1000, dt, presets, true, false);
    pose.ParamBrowRY = -0.4;
    frame.resolve(pose, i === 0 ? { ParamMouthOpenY: 0.6 } : undefined, dt);
    assert.equal(pose.ParamMouthOpenY, i === 0 ? 0.6 : base.ParamMouthOpenY);
    assert.equal(pose.ParamMouthPress, i === 0 ? 0 : base.ParamMouthPress);
    assert.equal(pose.ParamBrowRY, -0.4);
    assert.ok(pose.ParamBrowLY <= prev && prev - pose.ParamBrowLY < 0.12);
  }
  assert.equal(pose.ParamBrowLY, base.ParamBrowLY);
});

function clock(t) {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  return ms => { now = ms; };
}

function driver(t) {
  const engine = new AgentDriverEngine({ role: 'studio' });
  t.after(() => engine.dispose());
  return engine;
}

function command(engine, type, payload) {
  engine.handleRawServerMessage(JSON.stringify({ type, payload, mode: 'queue', requestId: type }));
}

function sample(engine, base = manual) {
  const pose = { ...base };
  engine.sample(pose, dt);
  return pose;
}

test('loopback v1 nod and tilt reach a real driver as clamped deltas, invalid modes return 422', async t => {
  const { base, connect } = await bridge(t);
  const engine = await connect('studio');
  const setTime = clock(t);
  const dispatch = createAvatarToolDispatcher(new URL(base).origin);
  const tilted = { ...manual, ParamAngleY: 8, ParamAngleZ: 26 };
  for (const [gesture, axis, peak, start] of [['nod', 'ParamAngleY', -4, 0], ['tilt', 'ParamAngleZ', 30, 500]]) {
    setTime(start);
    await dispatch({ name: 'avatar_gesture', call_id: gesture, arguments: JSON.stringify({ gesture }) });
    await until(() => engine.getPlaybackTelemetry().gestureActive);
    assert.equal(sample(engine, tilted)[axis], tilted[axis]);
    setTime(start + 180);
    assert.equal(sample(engine, tilted)[axis], peak);
    const moved = { ...tilted, [axis]: 3 };
    assert.equal(sample(engine, moved)[axis], gesture === 'nod' ? -9 : 13);
    setTime(start + 420);
    assert.equal(sample(engine, tilted)[axis], tilted[axis]);
    assert.equal(engine.getPlaybackTelemetry().gestureActive, false);
  }
  for (const blendMode of ['set', 'multiply', null, 1]) {
    const response = await fetch(base + 'perform', {
      method: 'POST', body: JSON.stringify({ ...avatarGesture('nod'), blendMode }),
    });
    assert.equal(response.status, blendMode === 'set' ? 202 : 422);
    if (!response.ok) assert.equal((await response.json()).path, 'blendMode');
  }
});

test('explicit keyframe-only performance provides the baseline for a separate additive gesture', t => {
  const setTime = clock(t);
  const engine = driver(t);
  command(engine, 'perform', { version: 1, track: 'performance', durationSec: 2,
    keyframes: [{ t: 0, params: { ParamAngleY: 8 } }] });
  assert.equal(engine.getPlaybackTelemetry().performanceActive, true);
  assert.equal(engine.getPlaybackTelemetry().gestureActive, false);
  command(engine, 'perform', avatarGesture('nod'));
  setTime(180);
  assert.equal(sample(engine).ParamAngleY, -4);
  engine.interrupt('gesture');
  assert.equal(sample(engine).ParamAngleY, 8);
  command(engine, 'perform', { version: 1, keyframes: [{ t: 0, params: { ParamAngleY: 4 } }] });
  assert.equal(engine.getPlaybackTelemetry().gestureActive, true);
  assert.equal(sample(engine).ParamAngleY, 4);
});

test('TTL releases eyelids at the deadline, eases other overrides out and preserves semantic phase', t => {
  const setTime = clock(t);
  const engine = driver(t);
  const reference = driver(t);
  command(reference, 'state', { state: 'listening' });
  command(engine, 'state', { state: 'listening', ttlMs: 1000,
    params: { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamCheek: 0.9 } });
  for (let i = 0; i < 90; i++) {
    setTime(i * 1000 / 60);
    if (i === 30) command(engine, 'state', { state: 'listening' });
    const pose = sample(engine);
    assert.equal(pose.ParamAngleX, sample(reference).ParamAngleX);
    assert.equal(engine.getSemanticState(), 'listening');
    assert.equal(engine.isControllingEyes(), i < 60);
    if (i === 60) {
      assert.equal(pose.ParamEyeLOpen, manual.ParamEyeLOpen);
      assert.equal(pose.ParamEyeROpen, manual.ParamEyeROpen);
      assert.ok(pose.ParamCheek > 0.8 && pose.ParamCheek < 0.9);
    }
    if (i > 82) assert.equal(pose.ParamCheek, manual.ParamCheek);
  }
  command(engine, 'state', { params: { ParamEyeLOpen: 0 }, ttlMs: 100 });
  command(engine, 'state', { params: { ParamEyeLOpen: 0.3 } });
  setTime(2500);
  sample(engine);
  assert.equal(engine.isControllingEyes(), true);
});

test('local voice hints yield to explicit Agent state, including on teardown', t => {
  const engine = driver(t);
  engine.setLiveSemanticHint('listening');
  assert.equal(engine.getSemanticState(), 'listening');
  engine.setLiveSemanticHint('speaking');
  assert.equal(engine.getSemanticState(), 'speaking');
  engine.setLiveSemanticHint(null);
  assert.equal(engine.getSemanticState(), 'idle');
  command(engine, 'state', { state: 'thinking' });
  engine.setLiveSemanticHint('speaking');
  engine.setLiveSemanticHint(null);
  assert.equal(engine.getSemanticState(), 'thinking');
  command(engine, 'state', { state: 'idle', params: { ParamCheek: 0.8 } });
  engine.setLiveSemanticHint('speaking');
  assert.equal(engine.getSemanticState(), 'idle');
  command(engine, 'state', { params: null });
  engine.setLiveSemanticHint('listening');
  assert.equal(engine.getSemanticState(), 'listening');
});

// A 48 kHz device renders exactly 800 samples per animation frame.
function speech(t, onset) {
  const engine = driver(t);
  const ring = createPcmRingEngine({ outputRate: 48000, generation: 1 });
  const samples = new Float32Array(48000);
  for (let i = onset * 800; i < (onset + 6) * 800; i++) samples[i] = 0.32 * Math.sin(i * Math.PI / 8);
  assert.ok(ring.appendChunk({ sourceRate: 48000, samples, generation: 1, token: 1, chunkId: 'accent' }));
  const output = new Float32Array(800);
  engine.handleRawServerMessage(JSON.stringify({ type: 'welcome', primary: true }));
  engine.devPcmSource = {
    sample: () => ring.getSnapshot().stopped ? null : ring.render(output),
    cancel: () => ring.cut(1),
  };
  return engine;
}

test('moving the RMS accent shifts both brows and pitch, silence and hard cuts settle without rebound', t => {
  // ParamMouthX is lateral pose, outside the nine speech channels.
  const mouth = ['ParamMouthOpenY', 'ParamMouthForm', 'ParamMouthFunnel', 'ParamMouthPucker',
    'ParamMouthTongueOut', 'ParamMouthPress', 'ParamMouthShrug', 'ParamMouthUpperUp', 'ParamMouthLowerDown'];
  const base = { ...manual };
  for (const id of mouth) base[id] = 0.65;
  function trace(onset, cut) {
    const engine = speech(t, onset);
    const angles = [], brows = [];
    const stop = onset + (cut ? 4 : 6);
    for (let i = 0; i < 60; i++) {
      if (cut && i === stop) engine.interrupt('speech');
      const pose = sample(engine, base);
      assert.equal(pose.ParamBrowLY, pose.ParamBrowRY);
      assert.ok(pose.ParamBrowLY >= 0 && pose.ParamBrowLY <= 0.14);
      assert.ok(pose.ParamAngleY >= 0 && pose.ParamAngleY <= 2.2);
      if (i >= onset && i < stop) assert.ok(pose.ParamMouthOpenY > 0);
      if (i >= stop) {
        assert.ok(pose.ParamAngleY <= angles.at(-1) && pose.ParamBrowLY <= brows.at(-1));
        for (const id of mouth) {
          const rest = id === 'ParamMouthForm' ? 0.25 : 0;
          assert.equal(pose[id], cut && i > stop ? base[id] : rest);
        }
      }
      angles.push(pose.ParamAngleY);
      brows.push(pose.ParamBrowLY);
    }
    assert.equal(angles.at(-1), 0);
    assert.equal(brows.at(-1), 0);
    assert.ok(Math.max(...angles) > 1 && Math.max(...brows) > 0.06);
    return [angles, brows].map(series => series.indexOf(Math.max(...series)));
  }
  const early = trace(4, false);
  assert.equal(early[0], early[1]);
  assert.deepEqual(trace(20, false), early.map(i => i + 16));
  trace(4, true);
});

test('prosody respects per-channel state, performance and gesture ownership', t => {
  clock(t);
  const engine = speech(t, 0);
  command(engine, 'state', { params: { ParamBrowLY: -0.3 } });
  command(engine, 'perform', { version: 1, track: 'performance',
    keyframes: [{ t: 0, params: { ParamBrowRY: -0.4 } }] });
  command(engine, 'perform', { version: 1, track: 'gesture',
    keyframes: [{ t: 0, params: { ParamAngleY: 8, ParamMouthPress: 1 } }] });
  const pose = sample(engine, { ...manual, ParamBrowLY: -0.3 });
  assert.equal(pose.ParamBrowLY, -0.3);
  assert.equal(pose.ParamBrowRY, -0.4);
  assert.equal(pose.ParamAngleY, 8);
  assert.equal(pose.ParamMouthPress, 0);
  assert.ok(pose.ParamMouthOpenY > 0);
});
