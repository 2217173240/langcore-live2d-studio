import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { wheelZoomNotches } from '../src/utils/wheelZoom.ts';

const notches = (deltaY, { ctrlKey = false, deltaMode = 0 } = {}) =>
  wheelZoomNotches({ ctrlKey, deltaMode, deltaY });

const sum = (count, deltaY, options) => {
  let total = 0;
  for (let i = 0; i < count; i += 1) total += notches(deltaY, options);
  return total;
};

test('a 100 px mouse wheel notch zooms by one step, and a larger event by no more than that', () => {
  assert.equal(notches(-100), 1);
  assert.equal(notches(100), -1);
  assert.equal(notches(-1000), 1);
  assert.equal(notches(1000), -1);
});

test('small trackpad events add up to the notches of the same distance', () => {
  assert.ok(Math.abs(sum(100, -3) - 3) < 1e-9);
  assert.ok(Math.abs(sum(400, 0.25) + 1) < 1e-9);
});

test('sideways scrolling does not zoom', () => {
  assert.ok(notches(0) === 0);
  assert.ok(notches(0, { deltaMode: 1 }) === 0);
});

test('line and page events count as one notch whatever their size', () => {
  assert.equal(notches(-3, { deltaMode: 1 }), 1);
  assert.equal(notches(1, { deltaMode: 2 }), -1);
});

test('a trackpad pinch, sent as ctrl + wheel, zooms by as much as the fingers spread', () => {
  // Chromium sends deltaY = -100 * ln(scale); one notch zooms the stage by 7 %.
  const zoom = 1.07 ** sum(50, (-100 * Math.log(2)) / 50, { ctrlKey: true });
  assert.ok(Math.abs(zoom - 2) < 0.1, String(zoom));
  assert.equal(notches(-100, { ctrlKey: true }), 1);
});

test('the main stage, Mini Stage and layer preview all zoom by scroll distance', () => {
  for (const file of ['App.tsx', 'components/MiniStagePipView.tsx', 'components/PartPreviewModal.tsx']) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    assert.match(source, /wheelZoomNotches\(e\)/, file);
    assert.doesNotMatch(source, /deltaY/, file);
  }
});
