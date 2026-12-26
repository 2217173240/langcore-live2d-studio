import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCursorGazeParams,
  computeCursorGazeTargets,
  normalizeCursorTarget,
  stepCursorGaze,
} from '../src/engine/cursorGaze.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { applyLookShift, mirrorParams } from '../src/stage/castCore.ts';
import { stepCursorGazeInto } from '../src/hooks/renderLoopCore.ts';

test('demo cursor clamps pixel coordinates and centers only invalid axes', () => {
  assert.deepEqual(normalizeCursorTarget(720, 450), { x: 1, y: 1 });
  assert.deepEqual(normalizeCursorTarget(-720, -0.4), { x: -1, y: -0.4 });
  assert.deepEqual(normalizeCursorTarget(NaN, 0.25), { x: 0, y: 0.25 });
  assert.deepEqual(normalizeCursorTarget(Infinity, -Infinity), { x: 0, y: 0 });
});

test('computeCursorGazeTargets falls back to clamped cursorTarget without eye anchor', () => {
  const res = computeCursorGazeTargets({
    cursorTarget: { x: 1.5, y: -0.5 },
    pointerClient: null,
    eyeAnchor: null,
    eyesOnly: false,
  });
  assert.equal(res.eyeTargetX, 1);
  assert.equal(res.eyeTargetY, -0.5);
  assert.equal(res.headTargetX, 1);
  assert.equal(res.headTargetY, -0.5);
});

test('computeCursorGazeTargets zeros headTarget when eyesOnly is enabled while keeping eyeTarget', () => {
  const anchor = { x: 500, y: 300, radiusX: 250, radiusY: 180 };
  const res = computeCursorGazeTargets({
    cursorTarget: { x: 0.2, y: 0.2 },
    pointerClient: { x: 750, y: 120 },
    eyeAnchor: anchor,
    eyesOnly: true,
  });
  assert.ok(res.eyeTargetX > 0.7 && res.eyeTargetX <= 1);
  assert.ok(res.eyeTargetY > 0.7 && res.eyeTargetY <= 1);
  assert.equal(res.headTargetX, 0);
  assert.equal(res.headTargetY, 0);
});

test('computeCursorGazeTargets centers cleanly when pointer is on eye midpoint', () => {
  const res = computeCursorGazeTargets({
    cursorTarget: { x: 0.9, y: -0.9 },
    pointerClient: { x: 400, y: 260 },
    eyeAnchor: { x: 400, y: 260, radiusX: 200, radiusY: 160 },
    eyesOnly: false,
  });
  assert.equal(res.eyeTargetX, 0);
  assert.equal(res.eyeTargetY, 0);
  assert.equal(res.headTargetX, 0);
  assert.equal(res.headTargetY, 0);
});

test('stepCursorGaze and applyCursorGazeParams hold head/body steady at neutral in eyesOnly mode', () => {
  const eyeSmooth = { x: 0, y: 0 };
  const headSmooth = { x: 0.8, y: -0.6 };

  for (let i = 0; i < 60; i++) {
    const targets = computeCursorGazeTargets({
      cursorTarget: { x: 0.9, y: 0.5 },
      pointerClient: null,
      eyeAnchor: null,
      eyesOnly: true,
    });
    stepCursorGaze(eyeSmooth, headSmooth, targets, 1 / 30);
  }

  const working = createDefaultParams();
  applyCursorGazeParams(working, eyeSmooth, headSmooth);

  assert.ok(working.ParamEyeBallX > 0.85);
  assert.ok(working.ParamEyeBallY > 0.44);
  assert.equal(working.ParamAngleX, 0);
  assert.equal(working.ParamAngleY, 0);
  assert.equal(working.ParamAngleZ, 0);
  assert.equal(working.ParamBodyAngleX, 0);
  assert.equal(working.ParamArmL, 0);
  assert.equal(working.ParamArmR, 0);
});

test('applyCursorGazeParams preserves base head/body pose when eyesOnly and clamps additive cursor offsets', () => {
  const basePose = createDefaultParams();
  basePose.ParamAngleX = 18;
  basePose.ParamAngleY = -10;
  basePose.ParamBodyAngleX = 10;

  // In eyesOnly mode (headSmooth settled at 0), expression/manual head & body poses stay intact.
  const eyesOnlyFrame = { ...basePose };
  applyCursorGazeParams(eyesOnlyFrame, { x: 0.75, y: -0.5 }, { x: 0, y: 0 });
  assert.ok(eyesOnlyFrame.ParamEyeBallX > 0 && eyesOnlyFrame.ParamEyeBallX < 1);
  assert.ok(eyesOnlyFrame.ParamEyeBallY < 0 && eyesOnlyFrame.ParamEyeBallY > -1);
  assert.equal(eyesOnlyFrame.ParamAngleX, 18);
  assert.equal(eyesOnlyFrame.ParamAngleY, -10);
  assert.equal(eyesOnlyFrame.ParamBodyAngleX, 10);

  // In full follow mode, cursor offsets compose additively onto base pose and clamp within safe bounds.
  const followFrame = { ...basePose };
  applyCursorGazeParams(followFrame, { x: 1, y: -1 }, { x: 0.8, y: -0.9 });
  assert.equal(followFrame.ParamAngleX, 30);
  assert.ok(followFrame.ParamAngleY < basePose.ParamAngleY && followFrame.ParamAngleY > -30);
  assert.equal(followFrame.ParamBodyAngleX, 15);
});

test('offset actors can look toward the pointer with their eyes while keeping a manual pose', () => {
  const frame = { ...createDefaultParams(), ParamAngleX: 12, ParamBodyAngleZ: -3 };
  stepCursorGazeInto(frame, {
    cursorTarget: { x: 0, y: 0.5 }, pointerClient: null, eyeAnchor: null, eyesOnly: true,
  }, { x: 0, y: 0 }, { x: 0, y: 0 }, 1 / 30);
  const reflected = mirrorParams(frame, createDefaultParams());
  for (const [pose, shift] of [[frame, -0.34], [reflected, 0.34]]) {
    const eyes = { ...pose };
    applyLookShift(eyes, shift, true);
    assert.ok(eyes.ParamEyeBallX * shift < 0);
    assert.ok(eyes.ParamEyeBallY > 0);
    assert.deepEqual(eyes, { ...pose, ParamEyeBallX: eyes.ParamEyeBallX });

    const full = { ...pose };
    applyLookShift(full, shift, false);
    assert.equal(full.ParamEyeBallX, eyes.ParamEyeBallX);
    assert.ok((full.ParamAngleX - pose.ParamAngleX) * shift < 0);
    assert.ok((full.ParamBodyAngleX - pose.ParamBodyAngleX) * shift < 0);
  }
});

test('vertical placement shifts the eyes alone or adds pitch to an existing pose', () => {
  const pose = { ...createDefaultParams(), ParamAngleY: 5, ParamBodyAngleY: -2 };
  for (const y of [-0.3, 0.3]) {
    const eyes = { ...pose };
    applyLookShift(eyes, 0, true, y);
    assert.ok(eyes.ParamEyeBallY * y < 0);
    assert.deepEqual(eyes, { ...pose, ParamEyeBallY: eyes.ParamEyeBallY });
    const full = { ...pose };
    applyLookShift(full, 0, false, y);
    assert.equal(full.ParamEyeBallY, eyes.ParamEyeBallY);
    assert.ok((full.ParamAngleY - pose.ParamAngleY) * y < 0);
    assert.ok((full.ParamBodyAngleY - pose.ParamBodyAngleY) * y < 0);
  }
});
