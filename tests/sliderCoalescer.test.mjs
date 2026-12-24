import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createDefaultParams } from '../src/types/live2d.ts';
import { createLiveParamStore } from '../src/engine/liveParamStore.ts';
import {
  computeSliderFillBounds,
  computeSliderKeyboardStep,
  createSliderRafCoalescer,
  formatSliderValue,
} from '../src/components/sliderCoalescer.ts';

const readRepoFile = (relPath) =>
  readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');

function createManualRafHarness() {
  let nextId = 1;
  const pending = new Map();
  let canceledCount = 0;
  return {
    schedule(cb) {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    },
    cancel(id) {
      if (pending.delete(id)) canceledCount++;
    },
    get queuedCount() {
      return pending.size;
    },
    get canceledCount() {
      return canceledCount;
    },
    stepFrame() {
      const entries = Array.from(pending.entries());
      pending.clear();
      for (const [, cb] of entries) {
        cb();
      }
    },
  };
}

test('createSliderRafCoalescer emits leading edge immediately and coalesces intra-frame drag bursts to one per rAF', () => {
  const raf = createManualRafHarness();
  const emitted = [];
  const coalescer = createSliderRafCoalescer(
    (v) => emitted.push(v),
    raf.schedule,
    raf.cancel
  );

  // Leading edge fires synchronously with 0ms latency
  coalescer.push(1);
  assert.deepEqual(emitted, [1]);
  assert.equal(raf.queuedCount, 1);

  // Burst of rapid pointer/touch move events within the same frame keeps only the latest value
  coalescer.push(2);
  coalescer.push(3);
  coalescer.push(4);
  assert.deepEqual(emitted, [1]);
  assert.equal(raf.queuedCount, 1);

  // Next display frame delivers only the latest coalesced value and arms the next cooldown frame
  raf.stepFrame();
  assert.deepEqual(emitted, [1, 4]);
  assert.equal(raf.queuedCount, 1);

  // Quiet frame with no new input returns to idle without re-emitting
  raf.stepFrame();
  assert.deepEqual(emitted, [1, 4]);
  assert.equal(raf.queuedCount, 0);

  // Next interaction after idle emits synchronously on leading edge again
  coalescer.push(10);
  assert.deepEqual(emitted, [1, 4, 10]);
  assert.equal(raf.queuedCount, 1);
});

test('drag, touch, and keyboard release flush delivers final value synchronously without double-emitting', () => {
  const raf = createManualRafHarness();
  const emitted = [];
  const coalescer = createSliderRafCoalescer(
    (v) => emitted.push(v),
    raf.schedule,
    raf.cancel
  );

  // Simulate pointer/touch drag ending mid-frame
  coalescer.push(0.2);
  coalescer.push(0.5);
  coalescer.push(0.85);
  assert.deepEqual(emitted, [0.2]);

  // pointerup / touchend / blur flush emits final value synchronously and cancels queued rAF
  coalescer.flush();
  assert.deepEqual(emitted, [0.2, 0.85]);
  assert.equal(raf.queuedCount, 0);
  assert.equal(raf.canceledCount, 1);

  // Duplicate release events (e.g. touchend followed by blur) and stale frame ticks are no-ops
  coalescer.flush();
  raf.stepFrame();
  assert.deepEqual(emitted, [0.2, 0.85]);

  // Simulate held keyboard arrow repeats followed by keyup flush
  coalescer.push(1.0);
  coalescer.push(1.5);
  coalescer.push(2.0);
  assert.deepEqual(emitted, [0.2, 0.85, 1.0]);
  coalescer.flush();
  assert.deepEqual(emitted, [0.2, 0.85, 1.0, 2.0]);
  assert.equal(raf.queuedCount, 0);
});

test('unmount cancel drops pending coalesced values and cancels scheduled rAF without emitting', () => {
  const raf = createManualRafHarness();
  const emitted = [];
  const coalescer = createSliderRafCoalescer(
    (v) => emitted.push(v),
    raf.schedule,
    raf.cancel
  );

  coalescer.push(5);
  coalescer.push(9);
  coalescer.push(12);
  assert.equal(raf.queuedCount, 1);

  // Unmount cancels queued rAF and clears pending state
  coalescer.cancel();
  assert.equal(raf.queuedCount, 0);
  assert.equal(raf.canceledCount, 1);

  // Neither a subsequent rAF tick nor a stray flush after unmount emits the dropped value
  raf.stepFrame();
  coalescer.flush();
  assert.deepEqual(emitted, [5]);

  // Calling cancel twice is safely idempotent
  coalescer.cancel();
  assert.equal(raf.canceledCount, 1);
});

test('computeSliderFillBounds maps monotonic and zero-centered ranges accurately', () => {
  assert.deepEqual(computeSliderFillBounds(40, false, 0), { leftPct: 0, widthPct: 40 });
  assert.deepEqual(computeSliderFillBounds(75, true, 50), { leftPct: 50, widthPct: 25 });
  assert.deepEqual(computeSliderFillBounds(20, true, 50), { leftPct: 20, widthPct: 30 });
  assert.deepEqual(computeSliderFillBounds(50, true, 50), { leftPct: 50, widthPct: 0 });
  assert.deepEqual(computeSliderFillBounds(140, false, 0), { leftPct: 0, widthPct: 100 });
  assert.deepEqual(computeSliderFillBounds(-10, false, 0), { leftPct: 0, widthPct: 0 });
});

test('formatSliderValue and computeSliderKeyboardStep preserve precision and discrete keyboard stepping', () => {
  assert.equal(formatSliderValue(12.34, 0.5, true, '°'), '+12.3°');
  assert.equal(formatSliderValue(-4.2, 0.5, true, '°'), '-4.2°');
  assert.equal(formatSliderValue(0.75, 0.01, false, ''), '0.75');

  assert.equal(computeSliderKeyboardStep('ArrowRight', 0, -30, 30, 0.5), 0.5);
  assert.equal(computeSliderKeyboardStep('ArrowUp', 0, -30, 30, 0.5), 0.5);
  assert.equal(computeSliderKeyboardStep('ArrowLeft', 0, -30, 30, 0.5), -0.5);
  assert.equal(computeSliderKeyboardStep('ArrowDown', 0, -30, 30, 0.5), -0.5);
  assert.equal(computeSliderKeyboardStep('PageUp', 28, -30, 30, 0.5), 30);
  assert.equal(computeSliderKeyboardStep('PageDown', -28, -30, 30, 0.5), -30);
  assert.equal(computeSliderKeyboardStep('Home', 12, -30, 30, 0.5), -30);
  assert.equal(computeSliderKeyboardStep('End', -12, -30, 30, 0.5), 30);
  assert.equal(computeSliderKeyboardStep('ArrowRight', 0.123, 0, 1, 0.01), 0.13);
  assert.equal(computeSliderKeyboardStep('Tab', 0, -30, 30, 0.5), null);
});

test('LiveParamStore syncFrame delivers per-frame direct-DOM updates independently of 15Hz syncLive and cleans up on unsubscribe', () => {
  const initial = createDefaultParams();
  const store = createLiveParamStore(initial);
  const frameValues = [];
  let reactNotifies = 0;

  const unsubReact = store.subscribe('ParamAngleX', () => {
    reactNotifies++;
  });
  const unsubFrame = store.subscribeFrame('ParamAngleX', (val) => {
    frameValues.push(val);
  });

  assert.equal(store.hasFrameSubscribers(), true);

  const frame = { ...initial, ParamAngleX: 5.125 };
  store.syncFrame(frame);
  assert.deepEqual(frameValues, [5.125]);
  assert.equal(store.getFrame('ParamAngleX'), 5.125);
  // React 15Hz channel is unaffected by syncFrame and still notifies when syncLive runs.
  assert.equal(reactNotifies, 0);
  store.syncLive(frame);
  assert.equal(reactNotifies, 1);

  // patch and replace update both channels immediately
  store.patch({ ParamAngleX: -8.5 });
  assert.deepEqual(frameValues, [5.125, -8.5]);
  assert.equal(reactNotifies, 2);

  store.replace({ ...initial, ParamAngleX: 0 });
  assert.deepEqual(frameValues, [5.125, -8.5, 0]);
  assert.equal(reactNotifies, 3);

  // Unsubscribe stops future frame notifications
  unsubFrame();
  assert.equal(store.hasFrameSubscribers(), false);
  store.syncFrame({ ...initial, ParamAngleX: 15 });
  assert.deepEqual(frameValues, [5.125, -8.5, 0]);

  unsubReact();
});

test('StudioSlider, StudioEditors, and render loop wire touch/pointer/keyboard/unmount lifecycle and keep GPU track transforms out of scope', () => {
  const sliderSrc = readRepoFile('src/components/StudioSlider.tsx');
  const editorsSrc = readRepoFile('src/components/StudioEditors.tsx');
  const loopSrc = readRepoFile('src/hooks/useMainStageRenderLoop.ts');

  assert.match(sliderSrc, /createSliderRafCoalescer/);
  assert.match(sliderSrc, /subscribeFrame/);
  assert.match(sliderSrc, /step="any"/);
  assert.match(sliderSrc, /onTouchStart=\{handleDragStart\}/);
  assert.match(sliderSrc, /onTouchEnd=\{handleRelease\}/);
  assert.match(sliderSrc, /onTouchCancel=\{handleRelease\}/);
  assert.match(sliderSrc, /onPointerUp=\{handleRelease\}/);
  assert.match(sliderSrc, /onPointerCancel=\{handleRelease\}/);
  assert.match(sliderSrc, /onKeyDown=\{handleKeyDown\}/);
  assert.match(sliderSrc, /onKeyUp=\{handleKeyUp\}/);
  assert.match(sliderSrc, /onBlur=\{handleRelease\}/);
  assert.match(sliderSrc, /coalescer\?\.cancel\(\)/);
  assert.doesNotMatch(sliderSrc, /scaleX/);

  assert.match(editorsSrc, /createSliderRafCoalescer/);
  assert.match(editorsSrc, /onTouchStart=\{handleOpacityDragStart\}/);
  assert.match(editorsSrc, /onTouchEnd=\{handleOpacityRelease\}/);
  assert.match(editorsSrc, /onTouchCancel=\{handleOpacityRelease\}/);
  assert.match(editorsSrc, /onKeyDown=\{handleOpacityKeyDown\}/);
  assert.match(editorsSrc, /onKeyUp=\{handleOpacityKeyUp\}/);
  assert.match(editorsSrc, /const PhysicsSliderRow:/);
  assert.match(editorsSrc, /liveSource=\{liveSource\}/);
  assert.doesNotMatch(editorsSrc, /onChange=\{\(v\) => onChangePhysics\(/);

  assert.match(loopSrc, /syncFrame\(/);
});
