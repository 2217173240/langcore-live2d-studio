import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { expressionFrame, scaleExpressionPoint } from '../src/engine/expressionFrame.ts';

const read = id => JSON.parse(readFileSync(new URL('../public/characters/' + id + '/rig.json', import.meta.url)));
const ids = ['ai-deepseek', 'ai-claude', 'ai-gemini', 'ai-glm', 'ai-minimax', 'ai-kimi'];

test('tilted mouth artwork follows the eye line at each opening, including the smile transition', () => {
  for (const id of ids) {
    const rig = parseRigManifest(read(id), id);
    const frame = expressionFrame(rig);
    assert.ok(frame, id);
    for (const source of [frame.closed, frame.open]) {
      const [cx, cy] = frame.mouth;
      const point = new Float64Array(2);
      for (const height of [0.24, 0.36, 0.54, 0.87, 1.16]) {
        scaleExpressionPoint(point, source, frame.face, frame.mouth,
          cx + 10 * source.cos, cy + 10 * source.sin, 1, height, 0, 0);
        assert.ok(Math.abs(point[0] - cx - 10 * frame.face.cos) < 1e-6, id);
        assert.ok(Math.abs(point[1] - cy - 10 * frame.face.sin) < 1e-6, id);
      }
    }
  }
});

test('eye compression keeps the lid baseline in face space and never shifts the eye center', () => {
  for (const id of ids) {
    const frame = expressionFrame(parseRigManifest(read(id), id));
    for (const center of [frame.left, frame.right]) {
      const [x, y] = center;
      const point = new Float64Array(2);
      const axis = frame.face;
      scaleExpressionPoint(point, axis, axis, center, x, y, 1, 0.5, 0, 0);
      assert.deepEqual([...point], center);
      scaleExpressionPoint(point, axis, axis, center, x - 8 * axis.sin, y + 8 * axis.cos, 1, 0.5, 0, 0);
      assert.ok(Math.abs(Math.hypot(point[0] - x, point[1] - y) - 4) < 1e-6, id);
    }
  }
});

test('expression calibration is opt-in, validated, and part of the rig cache key', () => {
  assert.equal(expressionFrame(parseRigManifest(read('ai-gpt'), 'ai-gpt')), null);
  const raw = read('ai-deepseek');
  const parse = () => parseRigManifest(raw, 'ai-deepseek');
  const original = parse().contentHash;
  raw.expressionAxes.openMouth += 1;
  assert.notEqual(parse().contentHash, original);
  for (const value of [91, -100, '12', NaN, null]) {
    raw.expressionAxes.openMouth = value;
    assert.throws(parse, /expressionAxes/);
  }
});
