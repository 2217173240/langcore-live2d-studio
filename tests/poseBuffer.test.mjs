import test from 'node:test';
import assert from 'node:assert/strict';
import { copyParams, createDefaultParams, createPoseBuffer, PARAM_DEFINITIONS } from '../src/types/live2d.ts';
import { decodeParamValues, encodeParamValues, OBS_PARAM_ORDER } from '../src/types/obsBridge.ts';
import { mirrorParams } from '../src/stage/castCore.ts';
import { DEFAULT_PHYSICS_CONFIG, Live2DPhysicsEngine } from '../src/engine/physics.ts';

test('buffered frames keep ordinary values, serialization and the legacy OBS prefix', () => {
  const frame = createPoseBuffer();
  const plain = createDefaultParams();
  assert.deepEqual(Object.keys(frame), Object.keys(plain));
  assert.deepEqual(Object.keys(frame), OBS_PARAM_ORDER);
  assert.deepEqual({ ...frame }, plain);
  for (const [i, p] of PARAM_DEFINITIONS.entries()) {
    const value = p.min + (p.max - p.min) * (i + 1) / (PARAM_DEFINITIONS.length + 1);
    frame[p.id] = plain[p.id] = value;
  }
  assert.equal(JSON.stringify(frame), JSON.stringify(plain));
  assert.deepEqual(structuredClone(frame), plain);
  assert.deepEqual(encodeParamValues(frame), encodeParamValues(plain));
  const legacy = encodeParamValues(frame).slice(0, 45);
  assert.deepEqual({ ...decodeParamValues(legacy, frame) }, decodeParamValues(legacy));
});

test('copying plain, buffered and held poses preserves manual controls without aliasing', () => {
  for (const createSource of [createDefaultParams, createPoseBuffer]) {
    for (const createTarget of [createDefaultParams, createPoseBuffer]) {
      const src = createSource(), dst = createTarget();
      for (const p of PARAM_DEFINITIONS) {
        src[p.id] = p.max;
        dst[p.id] = p.min;
      }
      copyParams(dst, src, true);
      for (const p of PARAM_DEFINITIONS) assert.equal(dst[p.id], p.readOnlyPhysics ? p.min : p.max);
      copyParams(dst, src);
      assert.deepEqual({ ...dst }, { ...src });
      src.ParamMouthSmileL = 0.125;
      assert.equal(dst.ParamMouthSmileL, 1);
      mirrorParams(src, dst);
      assert.equal(dst.ParamMouthSmileR, 0.125);
      assert.equal(src.ParamMouthSmileR, 1);
      const old = Object.fromEntries(Object.entries(src).slice(0, 45));
      copyParams(dst, old);
      for (const id of OBS_PARAM_ORDER.slice(45)) assert.equal(dst[id], 0);
    }
  }
});

test('coefficient reuse tracks in-place tuning, profile changes and a disabled interval', () => {
  const reused = new Live2DPhysicsEngine();
  const fresh = new Live2DPhysicsEngine();
  const config = { ...DEFAULT_PHYSICS_CONFIG, breathEnabled: false, ledPulse: false };
  const initial = createPoseBuffer();
  const pose = createPoseBuffer();
  pose.ParamAngleX = 18;
  pose.ParamAngleZ = -15;
  pose.ParamBodyAngleZ = 4;
  pose.ParamEyeBallX = 0.55;
  const expected = { ...pose };

  // The simulation clocks advance equally. Only the first actor has cached old settings.
  reused.update(1 / 60, initial, config, false);
  fresh.update(1 / 60, initial, { ...config, enabled: false }, false);
  config.enabled = false;
  reused.update(1 / 60, initial, config, false);
  fresh.update(1 / 60, initial, config, false);
  Object.assign(config, { enabled: true, hairDamping: 1.37, hairStiffness: 0.72 });
  for (const actor of [reused, fresh]) {
    actor.setExpressive(true);
    actor.update(1 / 60, initial, config, false);
  }
  for (const dt of [1 / 30, 1 / 60, 1 / 100, 1 / 120]) {
    const a = reused.update(dt, pose, config, false);
    const b = fresh.update(dt, expected, config, false);
    assert.deepEqual({ ...a }, { ...b });
    assert.deepEqual({ ...pose }, expected);
  }
});
