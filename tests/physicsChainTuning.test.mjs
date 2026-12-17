import test from 'node:test';
import assert from 'node:assert/strict';
import { Live2DPhysicsEngine } from '../src/engine/physics.ts';
import { MultiPendulumChain } from '../src/engine/bezierWarp.ts';
import {
  CHAIN_REFERENCE_SLIDERS,
  PHYSICS_CHAIN_NAMES,
  PHYSICS_CHAIN_SPECS,
  chainStageModes,
  parseRigPhysics,
  resolveChainStages,
} from '../src/engine/physicsChains.ts';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { suggestChainFrequency } from '../scripts/rigkit/index.mjs';

// App defaults, with the stochastic and time-driven extras (blink, breath, LED) off.
const CONFIG = {
  enabled: true,
  hairStiffness: CHAIN_REFERENCE_SLIDERS.hairStiffness,
  hairDamping: CHAIN_REFERENCE_SLIDERS.hairDamping,
  eyeJellyIntensity: 1.15,
  clothIntensity: 1.15,
  earBounce: 1.1,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: false,
  breathSpeed: 1.0,
  breathAmp: 1.0,
  autoBlink: false,
  blinkInterval: 3.4,
  ledPulse: false,
};

// Natural frequency and damping ratio of a recorded ring-down (zero crossings + log decrement).
function ringDown(samples, hz) {
  const fin = samples[samples.length - 1];
  const e = samples.map((v) => v - fin);
  const zc = [];
  for (let k = 1; k < e.length; k++) {
    if ((e[k - 1] < 0) !== (e[k] < 0) && e[k - 1] !== e[k]) zc.push((k - 1 + e[k - 1] / (e[k - 1] - e[k])) / hz);
  }
  const peaks = [];
  for (let z = 0; z + 1 < zc.length && peaks.length < 3; z++) {
    let best = 0;
    for (let k = Math.ceil(zc[z] * hz); k < zc[z + 1] * hz; k++) if (Math.abs(e[k]) > Math.abs(best)) best = e[k];
    peaks.push(Math.abs(best));
  }
  const halfPeriods = zc.slice(1, 6).map((z, i) => z - zc[i]);
  const fd = 1 / (2 * (halfPeriods.reduce((p, q) => p + q, 0) / halfPeriods.length));
  const d = Math.log(peaks[0] / peaks[2]);
  const zeta = d / Math.sqrt(4 * Math.PI * Math.PI + d * d);
  return { frequencyHz: fd / Math.sqrt(1 - zeta * zeta), dampingRatio: zeta };
}

// One stage of a chain on its own, stepped by a small target change (below the strand limit).
function measureStage(chainName, stage) {
  const spec = PHYSICS_CHAIN_SPECS[chainName];
  const kMult = spec.stiffness * (spec.sliders ? CONFIG.hairStiffness : 1);
  const dMult = spec.damping * (spec.sliders ? CONFIG.hairDamping : 1);
  const chain = new MultiPendulumChain([stage]);
  const hz = 240;
  const out = [0];
  const samples = [];
  for (let i = 0; i < hz * 12; i++) {
    chain.stepInto(1 / hz, 0.1, 0, kMult, dMult, out);
    samples.push(out[0]);
  }
  return ringDown(samples, hz);
}

// Engine step response of one output channel to a small head roll, minus the same run without it.
function measureEngine(tuning, channel, hz = 60) {
  const run = (on) => {
    const engine = new Live2DPhysicsEngine();
    engine.setChainTuning(tuning);
    const base = createDefaultParams();
    const input = { ...base };
    const samples = [];
    for (let i = 1; i <= hz * 12.5; i++) {
      input.ParamAngleZ = base.ParamAngleZ + (on && i > hz / 2 ? 3 : 0);
      const o = engine.update(1 / hz, input, CONFIG, false);
      if (i > hz / 2) samples.push(o[channel]);
    }
    return samples;
  };
  const a = run(true);
  const b = run(false);
  return ringDown(a.map((v, i) => v - b[i]), hz);
}

const within = (actual, expected, tol, label) =>
  assert.ok(Math.abs(actual - expected) <= tol * Math.abs(expected), `${label}: ${actual} vs ${expected}`);

test('rig.json physics.chains parses declared chains and rejects unknown names and out-of-range values', () => {
  assert.equal(parseRigPhysics(undefined), undefined);
  assert.equal(parseRigPhysics({}), undefined);
  assert.equal(parseRigPhysics({ chains: {} }), undefined);
  assert.deepEqual(parseRigPhysics({ chains: { hairBack: { frequencyHz: 0.55, dampingRatio: 0.25 }, tail: { dampingRatio: 0.4 } } }), {
    chains: { hairBack: { frequencyHz: 0.55, dampingRatio: 0.25 }, tail: { dampingRatio: 0.4 } },
  });
  assert.throws(() => parseRigPhysics({ chains: { braid: { frequencyHz: 1 } } }), /physics\.chains\.braid.*hairBack/);
  assert.throws(() => parseRigPhysics({ gravity: 1 }), /physics\.gravity/);
  assert.throws(() => parseRigPhysics({ chains: { hairBack: { stiffness: 30 } } }), /physics\.chains\.hairBack\.stiffness/);
  for (const bad of [0.19, 5.01, Number.NaN, '1', null]) {
    assert.throws(() => parseRigPhysics({ chains: { hairBack: { frequencyHz: bad } } }), /frequencyHz.*\[0\.2, 5\]/);
  }
  for (const bad of [0.01, 2.01, Infinity]) {
    assert.throws(() => parseRigPhysics({ chains: { skirt: { dampingRatio: bad } } }), /dampingRatio.*\[0\.02, 2\]/);
  }
  assert.throws(() => parseRigPhysics([]), /physics/);
  assert.throws(() => parseRigPhysics({ chains: { hairBack: 0.5 } }), /physics\.chains\.hairBack/);
});

test('parseRigManifest carries physics and fingerprints it only when declared', () => {
  const rig = {
    schema: 2,
    modelName: 'Chain Rig',
    version: '1.0.0',
    canvasWidth: 512,
    canvasHeight: 768,
    headPivot: [256, 260],
    neckPivot: [256, 300],
    eyeLCenter: [290, 220],
    eyeRCenter: [222, 220],
    mouthCenter: [256, 270],
    parts: [
      { id: 'back_hair', name: 'Back Hair', group: 'hair', src: './parts/back_hair.png', zIndex: 1, pivot: [256, 180],
        bounds: { x: 130, y: 100, w: 252, h: 420 }, meshCols: 8, meshRows: 10, visible: true, opacity: 1 },
    ],
  };
  const plain = parseRigManifest(rig, 'chain');
  assert.equal(plain.physics, undefined);
  assert.equal(parseRigManifest({ ...rig, physics: { chains: {} } }, 'chain').contentHash, plain.contentHash);
  const tuned = parseRigManifest({ ...rig, physics: { chains: { hairBack: { frequencyHz: 0.55 } } } }, 'chain');
  assert.deepEqual(tuned.physics, { chains: { hairBack: { frequencyHz: 0.55 } } });
  assert.notEqual(tuned.contentHash, plain.contentHash);
  const retuned = parseRigManifest({ ...rig, physics: { chains: { hairBack: { frequencyHz: 0.6 } } } }, 'chain');
  assert.notEqual(retuned.contentHash, tuned.contentHash);
  assert.throws(() => parseRigManifest({ ...rig, physics: { chains: { hair: {} } } }, 'chain'), /physics\.chains\.hair/);
});

test('without a declared tuning every chain keeps the engine constants and motion is unchanged', () => {
  for (const name of PHYSICS_CHAIN_NAMES) {
    assert.equal(resolveChainStages(name, undefined), PHYSICS_CHAIN_SPECS[name].stages);
    assert.equal(resolveChainStages(name, {}), PHYSICS_CHAIN_SPECS[name].stages);
  }
  const fresh = new Live2DPhysicsEngine();
  const retuned = new Live2DPhysicsEngine();
  retuned.setChainTuning({ hairBack: { frequencyHz: 0.5 } });
  retuned.setChainTuning(undefined);
  const input = createDefaultParams();
  for (let i = 1; i <= 240; i++) {
    input.ParamAngleX = 20 * Math.sin(i / 20);
    input.ParamBodyAngleX = 8 * Math.sin(i / 31);
    const a = { ...fresh.update(1 / 60, input, CONFIG, false) };
    const b = retuned.update(1 / 60, input, CONFIG, false);
    for (const [k, v] of Object.entries(a)) assert.equal(b[k], v, `${k} at frame ${i}`);
  }
});

test("declaring today's frequency and damping ratio reproduces today's constants", () => {
  for (const name of PHYSICS_CHAIN_NAMES) {
    const modes = chainStageModes(name);
    const slow = modes.reduce((m, x) => (x.frequencyHz < m.frequencyHz ? x : m));
    const stages = resolveChainStages(name, slow);
    PHYSICS_CHAIN_SPECS[name].stages.forEach((s, i) => {
      within(stages[i].stiffness, s.stiffness, 1e-12, `${name}[${i}].stiffness`);
      within(stages[i].damping, s.damping, 1e-12, `${name}[${i}].damping`);
    });
  }
});

test('declared frequency and damping ratio are what every stage measures, other stages keep their ratios', () => {
  const declared = [
    { frequencyHz: 0.55, dampingRatio: 0.25 },
    { frequencyHz: 1.3, dampingRatio: 0.12 },
    { frequencyHz: 3, dampingRatio: 0.5 },
  ];
  for (const name of PHYSICS_CHAIN_NAMES) {
    const today = chainStageModes(name);
    const slowIdx = today.reduce((m, x, i) => (x.frequencyHz < today[m].frequencyHz ? i : m), 0);
    for (const tuning of declared) {
      const stages = resolveChainStages(name, tuning);
      stages.forEach((stage, i) => {
        const f = tuning.frequencyHz * (today[i].frequencyHz / today[slowIdx].frequencyHz);
        const z = tuning.dampingRatio * (today[i].dampingRatio / today[slowIdx].dampingRatio);
        const m = measureStage(name, stage);
        within(m.frequencyHz, f, 0.05, `${name}[${i}] f @${tuning.frequencyHz} Hz`);
        within(m.dampingRatio, z, 0.05, `${name}[${i}] ζ @${tuning.dampingRatio}`);
      });
    }
  }
});

test('the engine applies a declared chain tuning to the rendered parameters', () => {
  const front = measureEngine({ hairFront: { frequencyHz: 2, dampingRatio: 0.15 } }, 'ParamHairFront');
  within(front.frequencyHz, 2, 0.05, 'ParamHairFront f');
  within(front.dampingRatio, 0.15, 0.05, 'ParamHairFront ζ');

  // ParamHairBack1 is the root stage; the declared value sets the slower tip, the root keeps its ratio.
  const [root, tip] = chainStageModes('hairBack');
  const back = measureEngine({ hairBack: { frequencyHz: 0.55, dampingRatio: 0.25 } }, 'ParamHairBack1');
  within(back.frequencyHz, 0.55 * (root.frequencyHz / tip.frequencyHz), 0.05, 'ParamHairBack1 f');
  within(back.dampingRatio, 0.25 * (root.dampingRatio / tip.dampingRatio), 0.05, 'ParamHairBack1 ζ');
  for (const hz of [30, 144]) {
    within(measureEngine({ hairBack: { frequencyHz: 0.55 } }, 'ParamHairBack1', hz).frequencyHz,
      0.55 * (root.frequencyHz / tip.frequencyHz), 0.05, `ParamHairBack1 f at ${hz} Hz`);
  }
});

test('suggestChainFrequency: a long braid swings slower than a short bob, as a hanging chain', () => {
  const long = suggestChainFrequency({ strandLengthPx: 826, figureHeightPx: 1106 });
  const short = suggestChainFrequency({ strandLengthPx: 145, figureHeightPx: 1089 });
  within(long, (1.2024 * Math.sqrt(9.81 / ((826 / 1106) * 1.6))) / (2 * Math.PI), 1e-4, 'long');
  assert.ok(long > 0.5 && long < 0.6, `long strand ${long}`);
  assert.ok(short > 1.25 && short < 1.4, `short strand ${short}`);
  // Quadrupling the length halves the frequency; a taller real figure lowers it the same way.
  within(suggestChainFrequency({ strandLengthPx: 400, figureHeightPx: 1000 }),
    2 * suggestChainFrequency({ strandLengthPx: 1600, figureHeightPx: 1000 }), 1e-12, 'L scaling');
  within(suggestChainFrequency({ strandLengthPx: 400, figureHeightPx: 1000, figureHeightM: 0.4 }),
    2 * suggestChainFrequency({ strandLengthPx: 400, figureHeightPx: 1000 }), 1e-12, 'figure scaling');
  for (const bad of [0, -1, Number.NaN, '400']) {
    assert.throws(() => suggestChainFrequency({ strandLengthPx: bad, figureHeightPx: 1000 }), /strandLengthPx/);
  }
});
