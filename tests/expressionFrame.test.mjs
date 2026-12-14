import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { expressionFrame, scaleExpressionPoint } from '../src/engine/expressionFrame.ts';

function makeSyntheticRig(overrides = {}) {
  const base = {
    schema: 2,
    modelName: 'synthetic-expression-fixture',
    version: '1.0.0',
    canvasWidth: 1152,
    canvasHeight: 1536,
    headPivot: [586, 238],
    neckPivot: [586, 252],
    eyeLCenter: [612, 167],
    eyeRCenter: [554, 187],
    mouthCenter: [590, 215],
    expressionAxes: { openMouth: -10, closedMouth: -14 },
    bust: false,
    parts: [
      {
        id: 'face_base',
        name: 'Face Base',
        nameZh: '脸部',
        group: 'face',
        zIndex: 10,
        pivot: [586, 200],
        meshCols: 4,
        meshRows: 4,
        src: './model/parts/face_base.png',
        bounds: { x: 500, y: 120, w: 170, h: 170 },
        visible: true,
        opacity: 1,
      },
    ],
  };
  const merged = { ...base, ...overrides };
  if ('expressionAxes' in overrides && overrides.expressionAxes === undefined) {
    delete merged.expressionAxes;
  }
  return merged;
}

function assertMouthFollowsEyeLine(frame, label) {
  assert.ok(frame, label);
  const [cx, cy] = frame.mouth;
  const point = new Float64Array(2);
  for (const source of [frame.closed, frame.open]) {
    for (const height of [0.24, 0.36, 0.54, 0.87, 1.16]) {
      scaleExpressionPoint(
        point,
        source,
        frame.face,
        frame.mouth,
        cx + 10 * source.cos,
        cy + 10 * source.sin,
        1,
        height,
        0,
        0
      );
      assert.ok(Math.abs(point[0] - cx - 10 * frame.face.cos) < 1e-6, label);
      assert.ok(Math.abs(point[1] - cy - 10 * frame.face.sin) < 1e-6, label);
    }
  }
}

function assertEyeCompression(frame, label) {
  assert.ok(frame, label);
  const point = new Float64Array(2);
  const axis = frame.face;
  for (const center of [frame.left, frame.right]) {
    const [x, y] = center;
    scaleExpressionPoint(point, axis, axis, center, x, y, 1, 0.5, 0, 0);
    assert.deepEqual([...point], center);
    scaleExpressionPoint(point, axis, axis, center, x - 8 * axis.sin, y + 8 * axis.cos, 1, 0.5, 0, 0);
    assert.ok(Math.abs(Math.hypot(point[0] - x, point[1] - y) - 4) < 1e-6, label);
  }
}

test('tilted mouth artwork follows the eye line at each opening, including the smile transition', () => {
  const fixtures = [
    ['neg-tilt', makeSyntheticRig({ eyeLCenter: [612, 167], eyeRCenter: [554, 187], expressionAxes: { openMouth: -8, closedMouth: -12 } })],
    ['pos-tilt', makeSyntheticRig({ eyeLCenter: [620, 195], eyeRCenter: [550, 175], expressionAxes: { openMouth: 14, closedMouth: 18 } })],
    ['steep-tilt', makeSyntheticRig({ eyeLCenter: [608, 155], eyeRCenter: [550, 190], expressionAxes: { openMouth: -21, closedMouth: -23 } })],
  ];
  for (const [id, raw] of fixtures) {
    const frame = expressionFrame(parseRigManifest(raw, id));
    assertMouthFollowsEyeLine(frame, id);
  }
});

test('neutral pose preserves identity when source, face, and scale are unrotated', () => {
  const rig = parseRigManifest(
    makeSyntheticRig({
      eyeLCenter: [620, 180],
      eyeRCenter: [540, 180],
      mouthCenter: [580, 220],
      expressionAxes: { openMouth: 0, closedMouth: 0 },
    }),
    'neutral-pose'
  );
  const frame = expressionFrame(rig);
  assert.ok(frame);
  assert.equal(frame.face.cos, 1);
  assert.equal(frame.face.sin, 0);
  const point = new Float64Array(2);
  scaleExpressionPoint(point, frame.open, frame.face, frame.mouth, 593.5, 227.25, 1, 1, 0, 0);
  assert.ok(Math.abs(point[0] - 593.5) < 1e-9);
  assert.ok(Math.abs(point[1] - 227.25) < 1e-9);
  scaleExpressionPoint(point, frame.open, frame.face, frame.mouth, 590, 230, 1.5, 0.5, 2, -3);
  assert.ok(Math.abs(point[0] - (580 + 10 * 1.5 + 2)) < 1e-9);
  assert.ok(Math.abs(point[1] - (220 + 10 * 0.5 - 3)) < 1e-9);
});

test('eye compression keeps the lid baseline in face space and never shifts the eye center', () => {
  const rig = parseRigManifest(makeSyntheticRig(), 'synthetic-eye');
  assertEyeCompression(expressionFrame(rig), 'synthetic-eye');
});

test('expression calibration is opt-in, validated, and part of the rig cache key', () => {
  const uncalibrated = parseRigManifest(makeSyntheticRig({ expressionAxes: undefined }), 'opt-in');
  assert.equal(uncalibrated.expressionAxes, undefined);
  assert.equal(expressionFrame(uncalibrated), null);

  const calibrated = parseRigManifest(makeSyntheticRig(), 'opt-in');
  assert.notEqual(calibrated.contentHash, uncalibrated.contentHash);

  const raw = makeSyntheticRig();
  const parse = () => parseRigManifest(raw, 'synthetic-validate');
  const original = parse().contentHash;

  raw.expressionAxes.openMouth += 1;
  assert.notEqual(parse().contentHash, original);

  raw.expressionAxes.openMouth -= 1;
  raw.expressionAxes.closedMouth -= 1;
  assert.notEqual(parse().contentHash, original);

  raw.expressionAxes.closedMouth += 1;
  assert.equal(parse().contentHash, original);

  for (const value of [91, -100, '12', NaN, Infinity, null, undefined]) {
    raw.expressionAxes = { openMouth: value, closedMouth: -12 };
    assert.throws(parse, /expressionAxes/);
    raw.expressionAxes = { openMouth: -10, closedMouth: value };
    assert.throws(parse, /expressionAxes/);
  }

  for (const invalidBlock of [null, 12, 'bad', []]) {
    raw.expressionAxes = invalidBlock;
    assert.throws(parse, /expressionAxes/);
  }

  raw.expressionAxes = { openMouth: -10, closedMouth: -12 };
  raw.eyeLCenter = [540, 167];
  raw.eyeRCenter = [612, 187];
  assert.throws(parse, /expressionAxes/);
});

const charactersDir = new URL('../public/characters/', import.meta.url);

test('bundled AI Girls expressionAxes presets align mouth and eyelid axes', { skip: !existsSync(charactersDir) }, () => {
  const read = id => JSON.parse(readFileSync(new URL(id + '/rig.json', charactersDir), 'utf8'));
  const ids = ['ai-deepseek', 'ai-claude', 'ai-gemini', 'ai-glm', 'ai-minimax', 'ai-kimi'];
  for (const id of ids) {
    const frame = expressionFrame(parseRigManifest(read(id), id));
    assertMouthFollowsEyeLine(frame, id);
    assertEyeCompression(frame, id);
  }
  assert.equal(expressionFrame(parseRigManifest(read('ai-gpt'), 'ai-gpt')), null);
});
