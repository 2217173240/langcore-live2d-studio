import test from 'node:test';
import assert from 'node:assert/strict';
import { Live2DPhysicsEngine } from '../src/engine/physics.ts';
import { evaluateAgentKeyframes, sampleSemanticStateMotion } from '../src/engine/agentTimeline.ts';
import { createDefaultParams, PARAM_DEFINITIONS } from '../src/types/live2d.ts';
import { evalCubicWarpDelta, evalCubicWarpDeltaInto, MultiPendulumChain } from '../src/engine/bezierWarp.ts';

const config = {
  enabled: true, hairStiffness: 1, hairDamping: 0.72, eyeJellyIntensity: 1.15,
  clothIntensity: 1.15, earBounce: 1.1, bustIntensity: 1, bustSoftness: 1,
  breathEnabled: true, breathSpeed: 1, breathAmp: 1, autoBlink: false, blinkInterval: 3.4, ledPulse: true,
};
const outputs = PARAM_DEFINITIONS.filter(p => p.readOnlyPhysics);

function pose(x, y, z, tilt, eyes, gaze) {
  return {
    ParamAngleX: x, ParamAngleY: y, ParamAngleZ: z,
    ParamBodyAngleX: x * 0.35, ParamBodyAngleY: y * 0.36, ParamBodyAngleZ: tilt,
    ParamEyeLOpen: eyes, ParamEyeROpen: eyes, ParamEyeBallX: gaze, ParamEyeBallY: y / 36,
  };
}

const still = pose(0, 0, 0, 0, 1, 0);
const turns = [
  [0, still], [1, still],
  [1.12, pose(22, 17, 18, -7, 1, 0.8)], [1.23, pose(22, 17, 18, -7, 0, 0.8)],
  [1.35, pose(-24, -18, -23, 11, 1, -0.9)], [1.52, still], [3.4, still],
  [3.68, pose(-12, 15, -18, -6, 1, -0.6)], [3.95, pose(18, -19, 12, -5, 0.1, 0.5)],
  [4.23, still], [4.9, still], [5.03, pose(-28, -18, 29, -11, 0, 0.8)],
  [5.135, pose(24, 15, -25, 10, 1, -0.9)], [5.38, still], [10, still],
].map(([t, params]) => ({ t, params }));

function replay(rate, sample, expressive) {
  const engine = new Live2DPhysicsEngine();
  engine.setExpressive(expressive);
  const input = createDefaultParams();
  return Array.from({ length: rate * 10 }, (_, i) => {
    Object.assign(input, sample((i + 1) / rate));
    const output = engine.update(1 / rate, input, config, false);
    return outputs.map(({ id, min, max }) => {
      assert.ok(output[id] >= min && output[id] <= max, id + ' outside the declared range');
      return output[id];
    });
  });
}

for (const [name, sample] of [
  ['head turns with opposing body tilt, blinks and recovery', t => evaluateAgentKeyframes(turns, t)],
  ['speaking agent', t => sampleSemanticStateMotion('speaking', t)],
  ['rapid gaze changes and blinks', t => {
    const open = Math.min(1, Math.abs((t % 1) - 0.5) * 12);
    return { ParamEyeLOpen: open, ParamEyeROpen: open, ParamEyeBallX: Math.sin(4 * t) * 0.87, ParamEyeBallY: Math.cos(5 * t) * 0.9 };
  }],
]) {
  for (const expressive of [false, true]) {
    test((expressive ? 'expressive' : 'standard') + ' physics stays within 5% at all rates for ' + name, () => {
      compareRates(sample, expressive);
    });
  }
}

function compareRates(sample, expressive) {
  const reference = replay(120, sample, expressive);
  assert.ok(reference.some(row => Math.abs(row[0]) > 0.001), 'motion must reach the hair');
  for (const rate of [30, 60, 90, 100, 144]) {
    const rows = replay(rate, sample, expressive);
    for (const [c, { id, min, max }] of outputs.entries()) {
      let sum = 0, count = 0;
      for (let i = 1; i <= rows.length; i++) {
        if ((i * 120) % rate !== 0) continue;
        const delta = rows[i - 1][c] - reference[i * 120 / rate - 1][c];
        sum += delta * delta;
        count++;
      }
      const error = Math.sqrt(sum / count) / (max - min);
      assert.ok(error <= 0.05, id + ' at ' + rate + ' Hz, normalized error ' + error);
    }
  }
}

test('expressive materials settle at different rates after a 25° tilt', () => {
  // The reference actor receives the same breath and breeze, but never moves.
  const actor = new Live2DPhysicsEngine();
  const reference = new Live2DPhysicsEngine();
  const input = createDefaultParams(), still = createDefaultParams();
  const keys = [
    { t: 0, params: { ParamAngleZ: 0 } }, { t: 1, params: { ParamAngleZ: 0 } },
    { t: 1.25, params: { ParamAngleZ: 25 } }, { t: 1.75, params: { ParamAngleZ: 25 } },
    { t: 2, params: { ParamAngleZ: 0 } },
  ];
  const bands = { ParamHairFront: [0.4, 1.2], ParamAhoge: [0.4, 1.2], ParamHairSide2: [0.8, 2], ParamHairBack2: [0.8, 2] };
  const probes = outputs.filter(p => p.id in bands).map(p => ({
    id: p.id, threshold: (p.max - p.min) * 0.02, held: 0, settled: null,
  }));
  for (const engine of [actor, reference]) {
    engine.setExpressive(true);
    engine.reset();
  }
  for (let frame = 1; frame <= 5 * 120; frame++) {
    const t = frame / 120;
    Object.assign(input, evaluateAgentKeyframes(keys, t));
    const a = actor.update(1/120, input, config, false);
    const b = reference.update(1/120, still, config, false);
    if (t < 2) continue;
    for (const probe of probes) {
      const error = Math.abs(a[probe.id] - b[probe.id]);
      probe.held = error <= probe.threshold ? probe.held + 1 : 0;
      if (probe.held === 24 && probe.settled === null) probe.settled = t - 2 - 23/120;
    }
  }
  assert.equal(probes.length, 4);
  for (const { id, settled } of probes) {
    const [min, max] = bands[id];
    assert.ok(settled >= min && settled <= max, id + ' settled at ' + settled);
  }
});

test('expressive breathing spends more time exhaling and respects manual controls', () => {
  const engine = new Live2DPhysicsEngine();
  const input = createDefaultParams();
  engine.setExpressive(true);
  let inhaling = 0, exhaling = 0, previous = 0.5;
  for (let i = 0; i < 20 * 120; i++) {
    const breath = engine.update(1/120, input, config, false).ParamBreath;
    if (breath < previous) exhaling++;
    if (breath > previous) inhaling++;
    previous = breath;
  }
  assert.ok(inhaling > 0 && exhaling > inhaling);
  engine.setExpressive(false);
  assert.ok(Math.abs(engine.update(1/120, input, config, false).ParamBreath - previous) < 0.02);
  input.ParamBreath = 0.28;
  engine.setExpressive(true);
  assert.equal(engine.update(1/120, input, { ...config, breathEnabled: false }, false).ParamBreath, 0.28);
});

test('disabled dynamics preserve manual input, then re-enable without replaying old velocity', () => {
  const engine = new Live2DPhysicsEngine();
  const input = createDefaultParams();
  engine.update(1/60, input, config, false);
  input.ParamAngleZ = 24;
  engine.update(1/60, input, config, false);
  const manual = Object.freeze({ ...input, ParamHairFront: 0.31, ParamAngleZ: -24 });
  const off = { ...config, enabled: false, breathEnabled: false, ledPulse: false };
  assert.deepEqual(engine.update(1/60, manual, off, false), manual);
  const resumed = engine.update(1/60, manual, config, false);
  assert.ok(Math.abs(resumed.ParamHairFront) < 0.02);
});

test('legacy pose input clears extension channels left by the previous expression', () => {
  const engine = new Live2DPhysicsEngine();
  const input = createDefaultParams();
  const legacy = Object.fromEntries(PARAM_DEFINITIONS.slice(0, 45).map(p => [p.id, p.defaultValue]));
  input.ParamTongueUp = 1;
  input.ParamMouthSmileR = 0.8;
  assert.equal(engine.update(1/120, input, config, false).ParamTongueUp, 1);
  const out = engine.update(1/120, legacy, config, false);
  assert.equal(out.ParamTongueUp, 0);
  assert.equal(out.ParamMouthSmileR, 0);
  assert.equal(out.ParamMouthForm, input.ParamMouthForm);
});

test('changing breath speed keeps the current phase, and camera takeover cancels a partial blink', () => {
  const engine = new Live2DPhysicsEngine();
  const input = Object.freeze(createDefaultParams());
  const active = { ...config, autoBlink: true };
  for (let i = 0; i < 296; i++) engine.update(1/120, input, active, true);
  const blink = engine.update(1/120, input, active, true);
  assert.ok(blink.ParamEyeLOpen < 0.1);
  const previous = blink.ParamBreath;
  const tracked = engine.update(1/120, input, { ...active, breathSpeed: 1.8 }, false);
  assert.equal(tracked.ParamEyeLOpen, 1);
  assert.ok(Math.abs(tracked.ParamBreath - previous) < 0.02);
  assert.equal(engine.update(1/120, input, active, true).ParamEyeLOpen, 1);
});

test('pause and reset leave finite channels and no stale momentum', () => {
  const engine = new Live2DPhysicsEngine();
  const input = createDefaultParams();
  for (const dt of [1/60, 1/144, 1/90, 0.3, 120, 1/30, NaN, 1/120]) {
    input.ParamAngleX = input.ParamAngleX === 30 ? -30 : 30;
    const out = engine.update(dt, input, config, false);
    for (const { id } of PARAM_DEFINITIONS) assert.ok(Number.isFinite(out[id]), id);
  }
  engine.reset();
  const neutral = engine.update(1/60, input, config, false);
  for (const { id } of outputs) assert.ok(Math.abs(neutral[id]) < 0.02, id);
});

test('fractional display times keep moving strands smooth even between solver ticks', () => {
  for (const rate of [100, 120, 144]) {
    const engine = new Live2DPhysicsEngine();
    const input = createDefaultParams();
    let previous = 0, last = 0, repeats = 0;
    for (let i = 1; i <= rate * 3; i++) {
      // Quantize to 0.1 ms as in a browser with reduced clock precision.
      const now = Math.round(i * 10000 / rate) / 10000;
      Object.assign(input, sampleSemanticStateMotion('speaking', now));
      const tip = engine.update(now - last, input, config, false).ParamHairSide2;
      if (tip === previous) repeats++;
      previous = tip;
      last = now;
    }
    assert.ok(repeats <= 1, rate + ' Hz repeated ' + repeats + ' moving poses');
  }
});

test('an angular stop absorbs excess impulse and still lets the spring return', () => {
  const chain = new MultiPendulumChain([{ length: 1, reaction: 1, stiffness: 30, damping: 3, scale: 0.5 }]);
  const clipped = chain.step(1/120, 0, 30000);
  assert.deepEqual(chain.getOutputs(), clipped);
  const out = new Float32Array(1);
  chain.stepInto(1/120, 0, 0, 1, 1, out);
  assert.ok(out[0] < clipped[0] && out[0] > 0.99 * clipped[0]);
  for (let i = 0; i < 480; i++) chain.stepInto(1/120, 0, 0, 1, 1, out);
  assert.ok(Math.abs(out[0]) < 0.01);
});

test('both cubic warp APIs reproduce a planar field', () => {
  const x = Array.from({ length: 16 }, (_, i) => (i % 4) * 3);
  const y = x.map((_, i) => -Math.floor(i / 4));
  const pair = new Float32Array(2);
  for (const u of [0, 0.35, 1]) for (const v of [0, 0.45, 1]) {
    const [dx, dy] = evalCubicWarpDelta(u, v, x, y);
    assert.ok(Math.abs(dx - 9 * u) < 1e-12 && Math.abs(dy + 3 * v) < 1e-12);
    evalCubicWarpDeltaInto(u, v, x, y, pair);
    assert.equal(pair[0], Math.fround(dx));
    assert.equal(pair[1], Math.fround(dy));
  }
});
