import assert from 'node:assert/strict';
import test from 'node:test';
import { PARAM_DEFINITIONS } from 'banana-live2d-player';
import { arbitrateParams } from '../src/engine/arbitrateParams.ts';
import { compileAgentKeyframes, evaluateCompiledAgentKeyframes } from '../src/engine/agentTimeline.ts';

test('reused producer and frame buffers release absent keys while preserving explicit zero', () => {
  const mouth = compileAgentKeyframes([{ t: 0, params: { ParamMouthOpenY: 0.75 } }]);
  const head = compileAgentKeyframes([{ t: 0, params: { ParamAngleX: 10 } }]);
  const scratch = {};
  const layer = { source: 'pose', values: scratch,
    producer: (time, out) => evaluateCompiledAgentKeyframes(time < 1 ? mouth : head, time, out) };
  const input = { now: 0, base: {}, candidates: [layer] };
  const params = {};
  const out = { params };
  assert.equal(arbitrateParams(input, out), out);
  assert.equal(params.ParamMouthOpenY, 0.75);
  input.now = 1000;
  arbitrateParams(input, out);
  assert.equal(out.params, params);
  assert.deepEqual(scratch, { ParamAngleX: 10 });
  assert.deepEqual(params, scratch);
  layer.producer = (_, values) => { values.ParamMouthOpenY = 0; };
  input.base.ParamMouthOpenY = 0.9;
  assert.equal(arbitrateParams(input, out).params.ParamMouthOpenY, 0);
});

test('one speaker owns all nine mouth channels until it releases them', () => {
  const keys = ['OpenY', 'Form', 'Funnel', 'Pucker', 'TongueOut', 'Press', 'Shrug', 'UpperUp', 'LowerDown']
    .map(name => 'ParamMouth' + name);
  const base = Object.fromEntries(keys.map(key => [key, 0.1]));
  const layer = (source, open) => ({ source, values: { ParamMouthOpenY: open }, authorized: true });
  const tts = layer('studioTts', 0.9);
  const pet = layer('petSpeech', 0.8);
  const pcm = layer('pcm', 0.7);
  const finite = layer('finite', 0.6);
  const silent = layer('viseme', 0.5);
  const input = { base, candidates: [tts, pet, pcm, finite, silent], now: 10 };
  const out = { params: {} };
  pet.authorized = finite.authorized = false;
  const check = open => {
    arbitrateParams(input, out);
    assert.deepEqual(keys.map(key => out.params[key]), [open, ...Array(8).fill(0)]);
  };
  check(0.9);
  tts.active = false;
  pet.authorized = true;
  pet.expiresAt = 11;
  check(0.8);
  input.now = 11;
  check(0.7);
  pcm.authorized = false;
  finite.authorized = true;
  check(0.6);
  finite.authorized = false;
  check(0.5);
  silent.active = false;
  assert.deepEqual(arbitrateParams(input, out).params, base);
});

test('monotonic expiry hands eyelids back to blink while gaze and physics remain independent', () => {
  const physics = PARAM_DEFINITIONS.filter(def => def.readOnlyPhysics);
  assert.equal(physics.length, 21);
  const values = Object.fromEntries(physics.map(def => [def.id, 7]));
  Object.assign(values, { ParamAngleX: 1000, ParamEyeBallX: 0.2, Unknown: 7, ParamAngleY: NaN });
  const lids = { source: 'pose', receivedAt: 10, ttlMs: 5, values: { ParamEyeLOpen: 0 } };
  const input = { now: 14, base: {}, candidates: [{ source: 'pose', values }, lids] };
  const out = { params: {} };
  assert.equal(arbitrateParams(input, out).allowAutoBlink, false);
  assert.equal(out.params.ParamEyeLOpen, 0);
  input.policy = { protectedParams: new Set(['ParamEyeLOpen']) };
  assert.equal(arbitrateParams(input, out).allowAutoBlink, true);
  input.policy = {};
  input.now = 15;
  assert.equal(arbitrateParams(input, out).allowAutoBlink, true);
  assert.deepEqual(out.params, { ParamEyeBallX: 0.2, ParamAngleX: 30 });
});
