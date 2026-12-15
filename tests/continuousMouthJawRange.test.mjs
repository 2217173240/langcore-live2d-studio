import assert from 'node:assert/strict';
import test from 'node:test';

import { parseRigManifest } from '../src/characters/parseRig.ts';
import { expressionFrame, deformExpressionMouthPoint } from '../src/engine/expressionFrame.ts';
import { PartRole } from '../src/engine/partRole.ts';

function makeMinimalRig(extra = {}) {
  return {
    schema: 2,
    modelName: 'Test Model',
    canvasWidth: 1152,
    canvasHeight: 1536,
    headPivot: [576, 360],
    neckPivot: [576, 400],
    eyeLCenter: [632, 260],
    eyeRCenter: [520, 260],
    mouthCenter: [576, 300],
    parts: [
      {
        id: 'face_base',
        name: 'Face',
        group: 'head',
        zIndex: 10,
        bounds: { x: 460, y: 180, w: 232, h: 160 },
        pivot: [576, 340],
        meshCols: 8,
        meshRows: 8,
        src: './parts/face_base.png',
        visible: true,
        opacity: 1,
      },
    ],
    ...extra,
  };
}

test('parseRigManifest validates optional headRange and jawMesh and folds them into contentHash', () => {
  const base = parseRigManifest(makeMinimalRig(), 'test-char', './parts');
  assert.equal(base.headRange, undefined);
  assert.equal(base.jawMesh, undefined);

  const configured = parseRigManifest(
    makeMinimalRig({
      headRange: { x: 0.65, y: 0.6, z: 0.7 },
      jawMesh: { dropPx: 6.5, pivotY: 284, width: 64, bottomY: 328 },
    }),
    'test-char',
    './parts'
  );
  assert.deepEqual(configured.headRange, { x: 0.65, y: 0.6, z: 0.7 });
  assert.deepEqual(configured.jawMesh, { dropPx: 6.5, pivotY: 284, width: 64, bottomY: 328 });
  assert.notEqual(configured.contentHash, base.contentHash);

  assert.throws(
    () => parseRigManifest(makeMinimalRig({ headRange: { x: 0.05, y: 1, z: 1 } }), 'test-char', './parts'),
    /Invalid headRange/
  );
  assert.throws(
    () =>
      parseRigManifest(
        makeMinimalRig({ jawMesh: { dropPx: 6, pivotY: 300, width: 60, bottomY: 290 } }),
        'test-char',
        './parts'
      ),
    /Invalid jawMesh/
  );
});

test('deformExpressionMouthPoint rounds open-mouth corners smoothly under funnel/pucker without inverting', () => {
  const rig = parseRigManifest(
    makeMinimalRig({ expressionAxes: { openMouth: 0, closedMouth: 0 } }),
    'test-char',
    './parts'
  );
  const frame = expressionFrame(rig);
  assert.ok(frame);
  const neutral = new Float64Array(2);
  deformExpressionMouthPoint(
    neutral,
    frame,
    PartRole.MOUTH_CAVITY,
    560,
    294,
    0,
    0.2,
    20,
    0.8,
    0,
    0,
    0,
    0,
    0,
    0.9,
    1.0,
    0,
    0,
    false
  );
  const rounded = new Float64Array(2);
  deformExpressionMouthPoint(
    rounded,
    frame,
    PartRole.MOUTH_CAVITY,
    560,
    294,
    0,
    0.2,
    20,
    0.8,
    0,
    0.9,
    0.45,
    0,
    0,
    0.65,
    0.9,
    0,
    0,
    false
  );
  assert.ok(rounded[1] > neutral[1], 'funnel/pucker should gently arc outer corners downward');
  assert.ok(Math.abs(rounded[0] - 576) < Math.abs(neutral[0] - 576), 'rounded O mouth should stay narrower than wide A');
});
