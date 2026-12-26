import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDefaultBounds,
  scaleBoundsFromCenter,
  scaleBoundsFromTopLeft,
  validateBoundsOnDisplays,
} from '../electron/petBounds.cjs';

const primary = { x: 0, y: 0, width: 1920, height: 1040 };
const defaults = { x: 1556, y: 556, width: 340, height: 460 };

test('startup and reset place the pet 24px from the bottom-right, fitting short displays', () => {
  assert.deepEqual(getDefaultBounds(primary), defaults);
  const small = { x: -640, y: -360, width: 640, height: 360 };
  assert.deepEqual(getDefaultBounds(small), { x: -290, y: -360, width: 266, height: 360 });
  assert.deepEqual(validateBoundsOnDisplays(null, [small], small), getDefaultBounds(small));
});

test('restore keeps a secondary monitor position and recovers it on unplug', () => {
  const secondary = { ...primary, x: 1920 };
  const saved = { x: 2100, y: 300, width: 400, height: 541 };
  assert.deepEqual(validateBoundsOnDisplays(saved, [primary, secondary], primary), saved);
  assert.deepEqual(validateBoundsOnDisplays(saved, [primary], primary), defaults);
});

test('corner resize preserves the top-left and the 17:23 aspect ratio at both limits', () => {
  const start = { x: 200, y: 150, width: 340, height: 460 };
  for (const [target, width, height] of [[80, 120, 162], [510, 510, 690], [1600, 900, 1218]]) {
    assert.deepEqual(scaleBoundsFromTopLeft(start, target), { x: 200, y: 150, width, height });
  }
});

test('wheel scaling preserves the center and corner resize only moves the opposite corner', () => {
  const start = { x: 200, y: 150, width: 340, height: 460 };
  assert.deepEqual(scaleBoundsFromCenter(start, 1.5, primary),
    { x: 115, y: 35, width: 510, height: 690 });
  assert.deepEqual(scaleBoundsFromTopLeft(start, 510, primary),
    { x: 200, y: 150, width: 510, height: 690 });
});

test('wheel and corner resize stay on screen at the edges of mixed displays', () => {
  const bottomRight = { x: 960, y: 300, width: 340, height: 460 };
  const leftEdge = { x: -1900, y: -600, width: 340, height: 460 };
  const narrow = { x: 20, y: 100, width: 240, height: 325 };
  for (const [area, start] of [
    [{ x: 0, y: 0, width: 1280, height: 720 }, bottomRight],
    [{ x: -1920, y: -1080, width: 1920, height: 1040 }, leftEdge],
    [{ x: 0, y: 0, width: 300, height: 800 }, narrow],
  ]) {
    for (const next of [
      scaleBoundsFromCenter(start, 2, area),
      scaleBoundsFromTopLeft(start, 800, area),
    ]) {
      assert.ok(next.width > start.width && next.height > start.height);
      assert.ok(next.x >= area.x && next.x + next.width <= area.x + area.width);
      assert.ok(next.y >= area.y && next.y + next.height <= area.y + area.height);
      assert.ok(Math.abs(next.width - next.height * 17 / 23) <= 1);
    }
  }
});
