import test from 'node:test';
import assert from 'node:assert/strict';
import { FacePose } from '../src/engine/facePose.ts';
import { createDefaultParams, createDefaultTrackingConfig } from '../src/types/live2d.ts';

// Selected MediaPipe 0.10.35 readings from the original project portraits on a white 640 × 480 canvas.
const yuhe = {
  eyeSquintLeft: 0.07598530501127243, eyeSquintRight: 0.02567686140537262,
  browOuterUpLeft: 0.6107674837112427, browOuterUpRight: 0.3819461464881897,
  mouthLeft: 0.00036808665026910603, mouthRight: 0.07483772933483124,
  mouthPucker: 0.5289174318313599,
  mouthSmileLeft: 0.000011715070286300033, mouthSmileRight: 0.000013521836081054062,
  mouthPressLeft: 0.02040972001850605, mouthPressRight: 0.0416082926094532,
  mouthRollLower: 0.23942148685455322,
};
const claude = { mouthPucker: 0.9503471255302429 };

function apply(pose, readings, mirror) {
  const neutral = createDefaultParams();
  const cfg = createDefaultTrackingConfig({ mirror });
  pose.setTarget(readings, cfg, neutral.ParamAngleX, neutral.ParamAngleY, neutral.ParamAngleZ, neutral.ParamMouthOpenY, {
    eyeLOpen: neutral.ParamEyeLOpen, eyeROpen: neutral.ParamEyeROpen,
    gazeX: neutral.ParamEyeBallX, gazeY: neutral.ParamEyeBallY,
  });
  return pose.advance(cfg.smoothing, 1 / 60);
}

test('the first missing sample can hold a pose, without claiming detection or carrying it twice', () => {
  const pose = new FacePose('webcam');
  const first = { ...apply(pose, yuhe, false) };
  const held = pose.lost(true, 25, undefined, true);
  assert.equal(held.telemetry.faceDetected, false);
  assert.equal(held.telemetry.confidence, 0);
  assert.deepEqual(held.params, first);
  assert.equal(pose.lost(true, 25, undefined, true).params, null);
  apply(pose, yuhe, false);
  assert.equal(pose.lost(false, 0, undefined, true).params, null);
});

for (const source of ['webcam', 'iphone']) {
  test(source + ' mirrors asymmetric brow, squint and lip movement exactly once', () => {
    const direct = apply(new FacePose(source), yuhe, false);
    const mirrored = apply(new FacePose(source), yuhe, true);
    assert.ok(direct.ParamBrowLForm > direct.ParamBrowRForm);
    assert.ok(direct.ParamEyeLSmile > direct.ParamEyeRSmile);
    assert.ok(direct.ParamMouthX < 0);
    assert.equal(mirrored.ParamBrowLForm, direct.ParamBrowRForm);
    assert.equal(mirrored.ParamEyeRSmile, direct.ParamEyeLSmile);
    assert.equal(mirrored.ParamMouthX, -direct.ParamMouthX);
    assert.equal(mirrored.ParamMouthPucker, direct.ParamMouthPucker);
    assert.equal(direct.ParamMouthSmileL, yuhe.mouthSmileLeft);
    assert.equal(mirrored.ParamMouthSmileL, yuhe.mouthSmileRight);
    assert.equal(mirrored.ParamMouthSmileR, yuhe.mouthSmileLeft);
    assert.equal(mirrored.ParamMouthForm, direct.ParamMouthForm);
    assert.equal(mirrored.ParamLowerBite, yuhe.mouthRollLower);
    assert.equal(mirrored.ParamLipPress, (yuhe.mouthPressLeft + yuhe.mouthPressRight) / 2);
    assert.ok(!('ParamTongueUp' in direct));
    assert.ok(!('ParamBreath' in direct) && !('ParamEyeStarry' in direct));
  });

  test(source + ' relinquishes optional controls when a source stops publishing them', () => {
    const pose = new FacePose(source);
    assert.ok(!('ParamMouthSmileL' in apply(pose, claude, false)));
    assert.equal(apply(pose, yuhe, false).ParamMouthSmileL, yuhe.mouthSmileLeft);
    const partial = apply(pose, claude, false);
    for (const key of ['ParamMouthSmileL', 'ParamMouthSmileR', 'ParamLipPress', 'ParamLowerBite']) {
      assert.ok(!(key in partial), key);
    }
    assert.equal(apply(pose, yuhe, true).ParamMouthSmileL, yuhe.mouthSmileRight);
  });

  test(source + ' smoothing converges between samples and resets on reacquisition', () => {
    const pose = new FacePose(source);
    const from = apply(pose, yuhe, false).ParamMouthPucker;
    const target = apply(new FacePose(source), claude, false).ParamMouthPucker;
    const first = apply(pose, claude, false).ParamMouthPucker;
    const next = pose.advance(createDefaultTrackingConfig().smoothing, 1 / 60).ParamMouthPucker;
    assert.ok(from < first && first < next && next < target);
    pose.clear();
    assert.equal(apply(pose, claude, false).ParamMouthPucker, target);
  });

  test(source + ' drops controls on face loss and preserves the latest connection status', () => {
    const pose = new FacePose(source);
    const first = apply(pose, yuhe, false).ParamMouthPucker;
    assert.ok(pose.frame.telemetry.faceDetected);
    apply(pose, claude, false);
    const missing = pose.lost(true, 25);
    assert.equal(missing.params, null);
    assert.equal(missing.telemetry.faceDetected, false);
    assert.equal(missing.telemetry.active, true);
    assert.equal(missing.telemetry.fps, 25);
    const offline = pose.lost(false, 0, 'disconnected');
    assert.equal(offline.telemetry.error, 'disconnected');
    assert.equal(offline.telemetry.active, false);
    assert.equal(apply(pose, yuhe, false).ParamMouthPucker, first);
    assert.equal(pose.frame.telemetry.error, undefined);
    assert.equal(offline.params, null);
  });
}
