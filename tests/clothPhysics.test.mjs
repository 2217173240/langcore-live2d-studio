import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeUnifiedSkirtBounds,
  createHangingSleeveFrame,
  evalHangingSleeveFromFrameInto,
  evalHangingSleeveInto,
  evalSkirtClothDeltaInto,
  fillSkirtBezierGrid,
  prepareHangingSleeveFrameInto,
} from '../src/engine/clothPhysics.ts';
import { PartRole } from '../src/engine/partRole.ts';

function makeFrame(overrides = {}) {
  const frame = {
    sway1: 0,
    sway2: 0,
    breath: 0,
    timeSec: 0,
    skirtH: 800,
    warpDx: new Float32Array(16),
    warpDy: new Float32Array(16),
    ...overrides,
  };
  fillSkirtBezierGrid(frame);
  return frame;
}

const DEFAULT_OPTS = {
  isBackLayer: false,
  isSkirtPanel: false,
  isSkirtRibbon: false,
  strandLag: 0,
  physicsScale: 1,
  localV: 0,
};

test('computeUnifiedSkirtBounds spans multi-tier high-low gowns instead of clamping to a small inner petticoat', () => {
  const bounds = computeUnifiedSkirtBounds([
    { id: 'skirt_train_back', role: PartRole.CLOTH_SWAY, isSkirtRibbon: false, bounds: { x: 170, y: 624, w: 838, h: 811 } },
    { id: 'skirt_pleated', role: PartRole.SKIRT_PLEATED, isSkirtRibbon: false, bounds: { x: 417, y: 822, w: 339, h: 242 } },
    { id: 'skirt_panel_flounce', role: PartRole.CLOTH_SWAY, isSkirtRibbon: false, bounds: { x: 353, y: 630, w: 494, h: 435 } },
    { id: 'skirt_ribbon_R', role: PartRole.CLOTH_SWAY, isSkirtRibbon: true, bounds: { x: 100, y: 500, w: 40, h: 200 } },
  ]);

  assert.equal(bounds.hasSkirtBounds, true);
  assert.equal(bounds.x, 170);
  assert.equal(bounds.y, 624);
  assert.equal(bounds.w, 838);
  assert.equal(bounds.h, 811);
});

test('skirt waistband (sv=0) stays strictly pinned while hem exhibits 2-stage S-wave lag, arc-length lift, and non-linear pleat ripples', () => {
  const out = new Float32Array(2);
  // Direction reversal: mid-skirt already swung right (+0.65), trailing hem still lags left (-0.55)
  const frame = makeFrame({ sway1: 0.65, sway2: -0.55, breath: 0.4, timeSec: 1.7 });

  evalSkirtClothDeltaInto(0.5, 0, frame, DEFAULT_OPTS, out);
  assert.equal(out[0], 0);
  assert.equal(out[1], 0);

  // Mid-skirt (sv=0.45) follows sway1 (+X), while lower hem (sv=1.0) lags toward sway2 (-X) -> genuine S-curve!
  evalSkirtClothDeltaInto(0.5, 0.45, frame, DEFAULT_OPTS, out);
  const midDx = out[0];
  evalSkirtClothDeltaInto(0.5, 1.0, frame, DEFAULT_OPTS, out);
  const hemDx = out[0];
  assert.ok(midDx > 0, `expected mid-skirt to lead toward +X, got ${midDx}`);
  assert.ok(hemDx < midDx - 12, `expected lower hem (${hemDx}) to trail mid-skirt (${midDx}) in S-wave lag`);

  // Strong unidirectional swing lifts the cloth upward via arc-length preservation (dy < 0)
  const swingFrame = makeFrame({ sway1: 0.85, sway2: 0.85, breath: 0, timeSec: 0 });
  evalSkirtClothDeltaInto(0.5, 1.0, swingFrame, DEFAULT_OPTS, out);
  assert.ok(out[0] > 35, `expected substantial lateral hem swing, got ${out[0]}`);
  assert.ok(out[1] < -1.0, `expected upward pendulum arc lift (dy < 0), got ${out[1]}`);

  // Horizontal row at sv=0.85 must NOT stay collinear like a flat ruler: measure curvature deviation across su
  const ys = [];
  for (const su of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    evalSkirtClothDeltaInto(su, 0.85, swingFrame, DEFAULT_OPTS, out);
    ys.push(out[1]);
  }
  const linearMid = (ys[0] + ys[4]) * 0.5;
  const maxNonLinearity = Math.max(
    Math.abs(ys[1] - (ys[0] * 0.75 + ys[4] * 0.25)),
    Math.abs(ys[2] - linearMid),
    Math.abs(ys[3] - (ys[0] * 0.25 + ys[4] * 0.75))
  );
  assert.ok(maxNonLinearity > 1.2, `expected non-linear pleat/arc curvature across hem row, got ${maxNonLinearity}`);
});

test('hanging back-sleeve locks top cuff to arm rotation while draping lower veil vertically under gravity', () => {
  const bounds = { x: 250, y: 550, w: 220, h: 400 };
  const shX = 506;
  const shY = 489;
  const out = new Float32Array(2);

  // Rest-pose identity: zero rotation & zero cloth motion leaves vertices unchanged
  evalHangingSleeveInto(360, 950, bounds, shX, shY, 0, 0, shX, shY, 0, 0, 0, -1, 0, 0, 1, out);
  assert.ok(Math.abs(out[0] - 360) < 1.0, `expected rest-pose X near 360, got ${out[0]}`);
  assert.ok(Math.abs(out[1] - 950) < 1.0, `expected rest-pose Y near 950, got ${out[1]}`);

  // Arm swings outward by armAngle = +0.28 rad (~16 deg)
  const armAngle = 0.28;
  const rigidRotate = (px, py) => {
    const dx = px - shX;
    const dy = py - shY;
    return [shX + dx * Math.cos(armAngle) - dy * Math.sin(armAngle), shY + dx * Math.sin(armAngle) + dy * Math.cos(armAngle)];
  };

  // Top cuff vertex (y=550, v=0) MUST stay 100% locked to rigid arm bone (0px gap!)
  const [rigidTopX, rigidTopY] = rigidRotate(420, 550);
  evalHangingSleeveInto(420, 550, bounds, shX, shY, armAngle, 0, shX, shY, 0, 0, 1.0, -1, 0, 0, 1, out);
  assert.ok(Math.hypot(out[0] - rigidTopX, out[1] - rigidTopY) < 0.01, 'top cuff must stay locked to arm bone');

  // Bottom hanging hem (y=950, v=1) MUST NOT swing out rigidly like a plank: horizontal deviation from cuff stays small
  const [rigidBotX] = rigidRotate(420, 950);
  evalHangingSleeveInto(420, 950, bounds, shX, shY, armAngle, 0, shX, shY, 0, 0, 1.0, -1, 0, 0, 1, out);
  const rigidShift = Math.abs(rigidBotX - rigidTopX);
  const gravityShift = Math.abs(out[0] - rigidTopX);
  assert.ok(
    gravityShift < rigidShift * 0.45,
    `expected gravity-draped hem horizontal swing (${gravityShift.toFixed(1)}px) << rigid plank swing (${rigidShift.toFixed(1)}px)`
  );
  // And bottom hem hangs vertically below cuff (positive Y drop)
  assert.ok(out[1] > rigidTopY + 340, `expected hem to hang vertically downward below cuff, got dy=${out[1] - rigidTopY}`);
});

test('precomputed HangingSleeveFrame produces bit-identical vertices to evalHangingSleeveInto', () => {
  const bounds = { x: 250, y: 550, w: 220, h: 400 };
  const shX = 506;
  const shY = 489;
  const frame = createHangingSleeveFrame();
  const outDirect = new Float32Array(2);
  const outFrame = new Float32Array(2);
  const poses = [
    [0, 0, 0, 0, 0, -1, 0.5, 0, 1],
    [0.28, -0.11, 0.32, -0.48, 0.85, -1, 0.7, 2.4, 0.9],
    [-0.22, 0.14, -0.4, 0.35, -0.6, 1, 0.25, 5.1, 1.1],
  ];
  const verts = [
    [420, 550],
    [390, 620],
    [360, 780],
    [280, 950],
  ];
  for (const [armAngle, bodyRoll, sway1, sway2, armParam, sideSign, breath, timeSec, pScale] of poses) {
    prepareHangingSleeveFrameInto(
      bounds, shX, shY, armAngle, bodyRoll, shX + 4.2, shY - 2.1,
      sway1, sway2, armParam, sideSign, breath, timeSec, pScale,
      frame
    );
    for (const [bx, by] of verts) {
      evalHangingSleeveInto(
        bx, by, bounds, shX, shY, armAngle, bodyRoll, shX + 4.2, shY - 2.1,
        sway1, sway2, armParam, sideSign, breath, timeSec, pScale,
        outDirect
      );
      evalHangingSleeveFromFrameInto(bx, by, frame, outFrame);
      assert.equal(outFrame[0], outDirect[0]);
      assert.equal(outFrame[1], outDirect[1]);
    }
  }
});

test('hanging sleeve caps cuff band at elbowRestY and keeps cuff boundary tangent jump < 0.02 rad', () => {
  // Representative hanging back-sleeve where default 0.22 * h extends below the elbow rest Y
  const bounds = { x: 250, y: 563.59, w: 220, h: 475.38 };
  const shX = 506;
  const shY = 489;
  const elbowRestY = 639.5; // 75.91px below bounds.y (< 0.22 * 475.38 = 104.58px)
  const frame = createHangingSleeveFrame();

  const armAngle = 0.28;
  prepareHangingSleeveFrameInto(
    bounds, shX, shY, armAngle, 0, shX, shY,
    0, 0, 1.0, -1, 0, 0, 1.0,
    frame,
    elbowRestY
  );

  // Cuff band must be capped at elbowRestY - bounds.y instead of overshooting past the elbow
  assert.ok(
    Math.abs(frame.cuffBandH - (elbowRestY - bounds.y)) < 1e-6,
    `expected cuffBandH capped at ${(elbowRestY - bounds.y).toFixed(2)}, got ${frame.cuffBandH}`
  );

  // Measure tangent direction just above and just below the locked cuff boundary
  const boundaryY = bounds.y + frame.cuffBandH;
  const bx = 360;
  const eps = 2.0; // 2 canvas px either side of the cuff boundary
  const pAbove = new Float32Array(2);
  const pMid = new Float32Array(2);
  const pBelow = new Float32Array(2);

  evalHangingSleeveFromFrameInto(bx, boundaryY - eps, frame, pAbove);
  evalHangingSleeveFromFrameInto(bx, boundaryY, frame, pMid);
  evalHangingSleeveFromFrameInto(bx, boundaryY + eps, frame, pBelow);

  const angleAbove = Math.atan2(-(pMid[0] - pAbove[0]), pMid[1] - pAbove[1]);
  const angleBelow = Math.atan2(-(pBelow[0] - pMid[0]), pBelow[1] - pMid[1]);
  const tangentJump = Math.abs(angleBelow - angleAbove);

  assert.ok(
    tangentJump < 0.02,
    `expected tangent jump across cuff boundary < 0.02 rad, got ${tangentJump.toFixed(5)} rad (above=${angleAbove.toFixed(4)}, below=${angleBelow.toFixed(4)})`
  );

  // Also verify bit-identical parity between evalHangingSleeveInto and frame with elbowRestY
  const direct = new Float32Array(2);
  evalHangingSleeveInto(
    bx, boundaryY + eps, bounds, shX, shY, armAngle, 0, shX, shY,
    0, 0, 1.0, -1, 0, 0, 1.0,
    direct,
    elbowRestY
  );
  assert.equal(direct[0], pBelow[0]);
  assert.equal(direct[1], pBelow[1]);
});
