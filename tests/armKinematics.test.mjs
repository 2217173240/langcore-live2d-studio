import test from 'node:test';
import assert from 'node:assert/strict';
import { evalArticulatedArmInto } from '../src/engine/armKinematics.ts';

const ARM_SH_X = 506;
const ARM_SH_Y = 489;
const ARM_TOP_Y = 448;
const ARM_H = 377;
const ARM_CENTER_X = 449; // Right arm (sideSign = -1, viewer-left)

test('articulated arm preserves exact rest-pose identity at neutral parameters', () => {
  const out = new Float32Array(2);
  for (const [bx, by] of [[506, 489], [455, 621], [408, 742], [360, 820]]) {
    evalArticulatedArmInto(bx, by, ARM_SH_X, ARM_SH_Y, ARM_TOP_Y, ARM_H, ARM_CENTER_X, ARM_SH_X, ARM_SH_Y, 0, 0, -1, 0.5, 0, 0, 1, out);
    assert.ok(Math.abs(out[0] - bx) < 1e-4 && Math.abs(out[1] - by) < 1e-4, `expected identity at (${bx},${by}), got (${out[0]},${out[1]})`);
  }
});

test('body roll stabilizes relaxed arm toward vertical gravity instead of sticking out like a rigid plank', () => {
  const out = new Float32Array(2);
  const shRoll = 0.22; // ~12.6 deg torso roll
  const handX = 390;
  const handY = 810;

  // Rigid rotation of hand around shoulder by shRoll
  const rdx = handX - ARM_SH_X;
  const rdy = handY - ARM_SH_Y;
  const rigidX = ARM_SH_X + rdx * Math.cos(shRoll) - rdy * Math.sin(shRoll);

  evalArticulatedArmInto(handX, handY, ARM_SH_X, ARM_SH_Y, ARM_TOP_Y, ARM_H, ARM_CENTER_X, ARM_SH_X, ARM_SH_Y, shRoll, 0, -1, 0.5, 0, 0, 1, out);
  const rigidShift = Math.abs(rigidX - handX);
  const humanShift = Math.abs(out[0] - handX);
  assert.ok(
    humanShift < rigidShift * 0.4,
    `expected gravity-stabilized arm drift (${humanShift.toFixed(1)}px) << rigid plank tilt (${rigidShift.toFixed(1)}px)`
  );
});

test('raising arm bends elbow and relaxes wrist instead of keeping shoulder-elbow-hand strictly collinear', () => {
  const outSh = new Float32Array(2);
  const outEl = new Float32Array(2);
  const outHa = new Float32Array(2);

  // Rest points along the arm's medial axis (strictly collinear at rest!)
  const slope = (ARM_CENTER_X - ARM_SH_X) / (ARM_TOP_Y + ARM_H * 0.5 - ARM_SH_Y);
  const elY = ARM_TOP_Y + ARM_H * 0.46;
  const elX = ARM_SH_X + (elY - ARM_SH_Y) * slope;
  const haY = ARM_TOP_Y + ARM_H * 0.96;
  const haX = ARM_SH_X + (haY - ARM_SH_Y) * slope;

  evalArticulatedArmInto(ARM_SH_X, ARM_SH_Y, ARM_SH_X, ARM_SH_Y, ARM_TOP_Y, ARM_H, ARM_CENTER_X, ARM_SH_X, ARM_SH_Y, 0, 0.85, -1, 0.5, 0, 0, 1, outSh);
  evalArticulatedArmInto(elX, elY, ARM_SH_X, ARM_SH_Y, ARM_TOP_Y, ARM_H, ARM_CENTER_X, ARM_SH_X, ARM_SH_Y, 0, 0.85, -1, 0.5, 0, 0, 1, outEl);
  evalArticulatedArmInto(haX, haY, ARM_SH_X, ARM_SH_Y, ARM_TOP_Y, ARM_H, ARM_CENTER_X, ARM_SH_X, ARM_SH_Y, 0, 0.85, -1, 0.5, 0, 0, 1, outHa);

  // Compute angle between upper arm vector (Sh->El) and forearm/hand vector (El->Ha)
  const ux = outEl[0] - outSh[0], uy = outEl[1] - outSh[1];
  const vx = outHa[0] - outEl[0], vy = outHa[1] - outEl[1];
  const cross = Math.abs(ux * vy - uy * vx);
  const bendSin = cross / (Math.hypot(ux, uy) * Math.hypot(vx, vy));
  assert.ok(bendSin > 0.12, `expected natural elbow/wrist curvature (sin > 0.12), got ${bendSin.toFixed(4)}`);

  // Dynamic 2-stage inertial phase lag: when ribbonSway lags opposite to skirtSway, hand shifts cleanly behind upper arm
  const outLagA = new Float32Array(2);
  const outLagB = new Float32Array(2);
  evalArticulatedArmInto(haX, haY, ARM_SH_X, ARM_SH_Y, ARM_TOP_Y, ARM_H, ARM_CENTER_X, ARM_SH_X, ARM_SH_Y, 0, 0, -1, 0.5, 0.4, 0.4, 1, outLagA);
  evalArticulatedArmInto(haX, haY, ARM_SH_X, ARM_SH_Y, ARM_TOP_Y, ARM_H, ARM_CENTER_X, ARM_SH_X, ARM_SH_Y, 0, 0, -1, 0.5, 0.4, -0.4, 1, outLagB);
  assert.ok(Math.abs(outLagB[0] - outLagA[0]) > 14, `expected clear 2-stage forearm/wrist lag (>14px), got ${Math.abs(outLagB[0] - outLagA[0]).toFixed(1)}px`);
});
