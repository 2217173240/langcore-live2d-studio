import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeSliderFillBounds,
  computeSliderKeyboardStep,
  createSliderRafCoalescer,
  formatSliderValue,
} from '../src/components/sliderCoalescer.ts';

// Real browser coverage for held keys, pointer release and external edits lives in scripts/qa/slider-interaction.html.
test('a burst delivers the leading and latest value, then flushes or cancels the next edit once', async () => {
  const edits = [];
  const frame = Promise.withResolvers();
  const slider = createSliderRafCoalescer(value => {
    edits.push(value);
    if (edits.length === 2) frame.resolve();
  });
  slider.push(1);
  slider.push(2);
  slider.push(3);
  assert.deepEqual(edits, [1]);
  assert.equal(slider.hasPending(), true);
  await frame.promise;
  assert.deepEqual(edits, [1, 3]);
  assert.equal(slider.hasPending(), false);

  slider.push(4);
  slider.flush();
  slider.flush();
  assert.deepEqual(edits, [1, 3, 4]);
  slider.push(5);
  slider.push(6);
  slider.cancel();
  slider.flush();
  assert.deepEqual(edits, [1, 3, 4, 5]);
});

test('continuous slider values keep discrete keyboard steps, limits and signed fill', () => {
  assert.equal(computeSliderKeyboardStep('ArrowRight', 0.123, 0, 1, 0.01), 0.13);
  assert.equal(computeSliderKeyboardStep('ArrowLeft', 0.5, 0, 1, 0.02), 0.48);
  for (const [key, expected] of [['ArrowRight', 28.5], ['PageUp', 30], ['PageDown', 23],
    ['Home', -30], ['End', 30], ['Tab', null]]) {
    assert.equal(computeSliderKeyboardStep(key, 28, -30, 30, 0.5), expected, key);
  }
  assert.deepEqual(computeSliderFillBounds(20, true, 50), { leftPct: 20, widthPct: 30 });
  assert.deepEqual(computeSliderFillBounds(75, true, 50), { leftPct: 50, widthPct: 25 });
  assert.deepEqual(computeSliderFillBounds(115, false, 0), { leftPct: 0, widthPct: 100 });
  assert.equal(formatSliderValue(12.34, 0.5, true, '°'), '+12.3°');
  assert.equal(formatSliderValue(0.75, 0.01, false), '0.75');
});
