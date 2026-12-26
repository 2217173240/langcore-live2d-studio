import assert from 'node:assert/strict';
import test from 'node:test';
import { headDirections, stepHead } from '../src/components/headDirections.ts';
import { PARAM_DEFINITIONS } from '../src/types/live2d.ts';

test('head presets run from upper left to lower right and only set yaw and pitch', () => {
  const poses = [];
  for (const y of [30, 0, -30]) {
    for (const x of [-30, 0, 30]) poses.push({ ParamAngleX: x, ParamAngleY: y });
  }
  assert.deepEqual(headDirections, poses);
  assert.deepEqual(stepHead('Home', 12, -9), poses[4]);
});

test('arrow keys move one slider step and respect both limits', () => {
  const yaw = PARAM_DEFINITIONS.find(def => def.id === 'ParamAngleX');
  const pitch = PARAM_DEFINITIONS.find(def => def.id === 'ParamAngleY');
  for (const [key, dx, dy] of [
    ['ArrowLeft', -yaw.step, 0], ['ArrowRight', yaw.step, 0],
    ['ArrowDown', 0, -pitch.step], ['ArrowUp', 0, pitch.step],
  ]) {
    assert.deepEqual(stepHead(key, 1, -2), { ParamAngleX: 1 + dx, ParamAngleY: -2 + dy });
    const x = dx < 0 ? yaw.min : yaw.max;
    const y = dy < 0 ? pitch.min : pitch.max;
    assert.deepEqual(stepHead(key, x, y), { ParamAngleX: x, ParamAngleY: y });
    assert.deepEqual(stepHead(key, x - dx / 2, y - dy / 2), { ParamAngleX: x, ParamAngleY: y });
  }
  assert.equal(stepHead('Tab', 0, 0), undefined);
});
