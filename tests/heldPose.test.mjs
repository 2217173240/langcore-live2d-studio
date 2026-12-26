import test from 'node:test';
import assert from 'node:assert/strict';
import { clearHeldPose, createHeldPose, stepHeldPose } from '../src/engine/heldPose.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

const FACE = {
  ParamAngleX: 12,
  ParamAngleZ: -18,
  ParamBodyAngleZ: -7,
  ParamBodyPosX: 0.3,
  ParamEyeBallX: 0.4,
  ParamBrowLY: 0.2,
  ParamEyeLOpen: 0,
  ParamEyeROpen: 0,
  ParamMouthOpenY: 0.9,
};

// One frame the way both render loops run it: tracked values first, then the held pose.
function frame(held, key, tracked) {
  const working = createDefaultParams();
  if (tracked) Object.assign(working, tracked);
  const applied = stepHeldPose(held, key, tracked, working);
  return { applied, working };
}

test('the last tracked pose stays while the face is lost and gives way when it returns', () => {
  const held = createHeldPose();
  assert.equal(frame(held, 'webcam:a', null).applied, false, 'nothing to hold before the first face');
  assert.equal(frame(held, 'webcam:a', FACE).applied, false);

  for (let i = 0; i < 3; i++) {
    const { applied, working } = frame(held, 'webcam:a', null);
    assert.equal(applied, true);
    assert.equal(working.ParamAngleX, 12);
    assert.equal(working.ParamAngleZ, -18);
    assert.equal(working.ParamBodyAngleZ, -7);
    assert.equal(working.ParamBodyPosX, 0.3);
    assert.equal(working.ParamEyeBallX, 0.4);
    assert.equal(working.ParamBrowLY, 0.2);
  }

  const back = frame(held, 'webcam:a', { ...FACE, ParamAngleX: 3 });
  assert.equal(back.applied, false);
  assert.equal(back.working.ParamAngleX, 3);
  assert.equal(frame(held, 'webcam:a', null).working.ParamAngleX, 3);
});

test('closed eyes and an open mouth are not held', () => {
  const held = createHeldPose();
  const rest = createDefaultParams();
  frame(held, 'webcam:a', FACE);
  const { working } = frame(held, 'webcam:a', null);
  for (const id of ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamMouthOpenY']) {
    assert.equal(working[id], rest[id], id);
  }
});

test('the pose is a copy, because trackers reuse their parameter object', () => {
  const held = createHeldPose();
  const live = { ...FACE };
  frame(held, 'webcam:a', live);
  live.ParamAngleX = 0;
  assert.equal(frame(held, 'webcam:a', null).working.ParamAngleX, 12);
});

test('switching off, stopping, or changing source or character drops the pose for good', () => {
  for (const [name, key] of [
    ['switched off or stopped', null],
    ['other source', 'iphone:a'],
    ['other character', 'webcam:b'],
  ]) {
    const held = createHeldPose();
    frame(held, 'webcam:a', FACE);
    const gone = frame(held, key, null);
    assert.equal(gone.applied, false, name);
    assert.deepEqual(gone.working, createDefaultParams(), name);
    assert.equal(frame(held, 'webcam:a', null).applied, false, `${name}: must not come back`);
  }

  const held = createHeldPose();
  frame(held, 'webcam:a', FACE);
  clearHeldPose(held);
  assert.equal(frame(held, 'webcam:a', null).applied, false);
});

test('a switched-off option never changes a frame', () => {
  const held = createHeldPose();
  assert.deepEqual(frame(held, null, FACE).working, { ...createDefaultParams(), ...FACE });
  assert.deepEqual(frame(held, null, null).working, createDefaultParams());
  assert.equal(frame(held, 'webcam:a', null).applied, false);
});
