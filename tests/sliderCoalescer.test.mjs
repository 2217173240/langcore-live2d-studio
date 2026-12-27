import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultParams } from '../src/types/live2d.ts';
import { createLiveParamStore } from '../src/engine/liveParamStore.ts';
import {
  applySliderKeyboardStep,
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

test('applySliderKeyboardStep prevents default at limits without starting an edit', () => {
  const makeEvent = (key, valueAsNumber, min = -30, max = 30) => {
    let prevented = false;
    const input = { valueAsNumber, min: String(min), max: String(max) };
    return {
      input,
      isPrevented: () => prevented,
      event: {
        key,
        currentTarget: input,
        preventDefault: () => { prevented = true; },
      },
    };
  };

  const atMax = makeEvent('ArrowRight', 30);
  assert.equal(applySliderKeyboardStep(atMax.event, 0.5), false);
  assert.equal(atMax.isPrevented(), true);
  assert.equal(atMax.input.valueAsNumber, 30);

  const atMin = makeEvent('Home', -30);
  assert.equal(applySliderKeyboardStep(atMin.event, 0.5), false);
  assert.equal(atMin.isPrevented(), true);
  assert.equal(atMin.input.valueAsNumber, -30);

  const inRange = makeEvent('ArrowRight', 10);
  assert.equal(applySliderKeyboardStep(inRange.event, 0.5), true);
  assert.equal(inRange.isPrevented(), true);
  assert.equal(inRange.input.valueAsNumber, 10.5);

  const unrelated = makeEvent('Tab', 10);
  assert.equal(applySliderKeyboardStep(unrelated.event, 0.5), false);
  assert.equal(unrelated.isPrevented(), false);
  assert.equal(unrelated.input.valueAsNumber, 10);
});

test('frame delivery is isolated from React while authoritative resets interrupt even an unchanged pose', () => {
  const initial = createDefaultParams();
  const store = createLiveParamStore(initial);
  const events = [];
  const id = 'ParamAngleX';
  const unsubscribe = store.subscribeFrame(id, (value, source) => events.push([value, source]));
  const reactValues = [];
  const stop = store.subscribe(id, () => reactValues.push(store.get(id)));
  const frame = { ...initial, [id]: 12 };
  store.syncFrame(frame);
  store.syncFrame(frame);
  assert.deepEqual(reactValues, []);
  store.syncLive(frame);
  store.patch({ [id]: 12 });
  store.replace(initial);
  store.replace(initial);
  assert.deepEqual(events, [[12, 'frame'], [12, 'patch'], [0, 'replace'], [0, 'replace']]);
  assert.deepEqual(reactValues, [12, 0]);
  unsubscribe();
  stop();
  assert.equal(store.hasFrameSubscribers(), false);
  store.syncFrame(frame);
  assert.equal(events.length, 4);
});

test('offscreen controls refresh at the slower cadence while a sibling is visible', () => {
  const initial = createDefaultParams();
  const store = createLiveParamStore(initial);
  const seen = [];
  const stop = store.subscribeFrame('ParamAngleX', value => seen.push(value));
  store.syncFrame({ ...initial, ParamAngleX: 6 });
  store.syncLive({ ...initial, ParamAngleY: 9 });
  assert.equal(store.getFrame('ParamAngleY'), 9);
  assert.equal(store.getFrame('ParamAngleX'), 6);
  assert.deepEqual(seen, [6]);
  stop();
});
