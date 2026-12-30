import test from 'node:test';
import assert from 'node:assert/strict';
import { HostRenderFrame } from '../src/hooks/renderLoopCore.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import {
  PET_AUTO_EXPRESSION_CONFIG,
  PET_AUTO_EXPRESSION_STORAGE_KEY,
  applyPetAutoExpressionOverlay,
  clearPetAutoExpressionOverlay,
  createPetAutoExpressionOverlay,
  createPetAutoExpressionState,
  noteManualPetExpression,
  reconcilePetAutoExpressionWithLive,
  readPetAutoExpressionEnabled,
  resetPetAutoExpressionState,
  stepPetAutoExpression,
  writePetAutoExpressionEnabled,
} from '../src/engine/petAutoExpression.ts';

const CFG = PET_AUTO_EXPRESSION_CONFIG;

test('hot-toggle releases the live overlay and manual edits hold off the next expression', () => {
  const frame = new HostRenderFrame();
  const manual = Object.freeze({ ...createDefaultParams(), ParamCheek: 0.15 });
  const pose = createDefaultParams();
  const presets = [{ id: 'default', params: {} }, { id: 'smile', params: { ParamCheek: 0.9 } }];
  function draw(dt) {
    frame.begin(pose, manual, 0, dt, presets, true, false);
    frame.resolve(pose, undefined, dt);
    return pose.ParamCheek;
  }
  assert.equal(frame.getAutoEnabled(), true);
  assert.ok(draw(11) > 0.8);
  frame.setAutoEnabled(false);
  assert.equal(frame.getAutoEnabled(), false);
  const fading = draw(1 / 60);
  assert.ok(fading < 0.9 && fading > 0.75);
  assert.equal(draw(30), manual.ParamCheek);
  frame.setAutoEnabled(true);
  assert.equal(draw(1 / 60), manual.ParamCheek);
  assert.ok(draw(11) > 0.8);
  frame.manualEdit();
  assert.equal(draw(CFG.manualHoldSec - 1), manual.ParamCheek);
  assert.ok(draw(2) > 0.8);
});

function makePresets(count) {
  const presets = [{ id: 'default', name: 'Neutral', nameZh: 'default', params: { ParamMouthForm: 0.25 } }];
  for (let i = 1; i < count; i++) {
    presets.push({ id: `expr_${i}`, name: `Expr ${i}`, nameZh: `expr ${i}`, params: { ParamMouthForm: i * 0.1 } });
  }
  return presets;
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  };
}

function step(state, presets, dt, extra = {}) {
  return stepPetAutoExpression(state, { dt, enabled: true, paused: false, presets, ...extra });
}

test('storage helpers default to enabled and persist the toggled state', () => {
  const storage = makeMemoryStorage();
  assert.equal(readPetAutoExpressionEnabled(storage), true);
  writePetAutoExpressionEnabled(false, storage);
  assert.equal(storage.getItem(PET_AUTO_EXPRESSION_STORAGE_KEY), '0');
  assert.equal(readPetAutoExpressionEnabled(storage), false);
  writePetAutoExpressionEnabled(true, storage);
  assert.equal(readPetAutoExpressionEnabled(storage), true);
  assert.equal(readPetAutoExpressionEnabled(makeMemoryStorage({ [PET_AUTO_EXPRESSION_STORAGE_KEY]: 'x' })), true);
  assert.equal(readPetAutoExpressionEnabled(null), true);
});

test('storage helpers survive throwing getItem/setItem', () => {
  const broken = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('quota'); },
  };
  assert.equal(readPetAutoExpressionEnabled(broken), true);
  assert.doesNotThrow(() => writePetAutoExpressionEnabled(false, broken));
});

test('uses every non-neutral expression of an arbitrary-size list', () => {
  const presets = makePresets(15);
  const state = createPetAutoExpressionState();
  const seen = new Set();
  let seed = 7;
  const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 20000; i++) {
    step(state, presets, 1, { rng });
    if (state.activePreset) seen.add(state.activePreset.id);
  }
  assert.equal(seen.size, 14);
  assert.ok(!seen.has('default'));
});

test('neutral anchor: starts neutral, dwell ranges and 65% fall-back are respected', () => {
  const presets = makePresets(5);
  const state = createPetAutoExpressionState();
  assert.equal(state.activePreset, null);

  // neutral dwell is 5-10s: min roll => 5s, max roll => 10s
  assert.equal(step(state, presets, 4.9, { rng: () => 0 }), false);
  assert.equal(step(state, presets, 0.2, { rng: () => 0 }), true);
  assert.ok(state.activePreset);
  const first = state.activePreset.id;

  // expression dwell with rng()=0 is 6s; a roll below the return probability goes back to neutral
  assert.equal(step(state, presets, 5.9, { rng: () => 0 }), false);
  assert.equal(step(state, presets, 0.2, { rng: () => CFG.returnToNeutralProb - 0.01 }), true);
  assert.equal(state.activePreset, null);
  assert.equal(state.currentId, CFG.neutralId);
  assert.ok(first.startsWith('expr_'));
});

test('direct jump never repeats the current expression and down-weights the recent two', () => {
  const presets = makePresets(5); // expr_1..expr_4
  const state = createPetAutoExpressionState();
  state.currentId = 'expr_1';
  state.activePreset = presets[1];
  state.recent0 = 'expr_1';
  state.recent1 = 'expr_2';
  state.initialized = true;
  state.nextSwitchSec = 1;
  step(state, presets, 2, { rng: () => 0.99 });
  assert.notEqual(state.currentId, 'expr_1');
  assert.ok(state.activePreset);

  // recent expressions carry 0.15 weight vs 1.0 for the rest: a low roll lands on a fresh one
  const fresh = createPetAutoExpressionState();
  fresh.recent0 = 'expr_1';
  fresh.recent1 = 'expr_2';
  fresh.initialized = true;
  fresh.nextSwitchSec = 0.5;
  step(fresh, presets, 1, { rng: () => 0.2 });
  assert.equal(fresh.activePreset.id, 'expr_3');
});

test('manual expression selection releases the overlay and holds the chain for 25s', () => {
  const presets = makePresets(4);
  const state = createPetAutoExpressionState();
  step(state, presets, 6, { rng: () => 0.5 });
  step(state, presets, 11, { rng: () => 0.5 });
  step(state, presets, 11, { rng: () => 0.5 });
  noteManualPetExpression(state);
  assert.equal(state.activePreset, null);
  assert.equal(step(state, presets, CFG.manualHoldSec - 0.5, { rng: () => 0 }), false);
  assert.equal(state.activePreset, null);
  assert.equal(step(state, presets, 1, { rng: () => 0 }), true);
  assert.ok(state.activePreset);
});

test('a second of speech counts toward the manual hold without cancelling it', () => {
  const state = createPetAutoExpressionState();
  const presets = makePresets(2);
  noteManualPetExpression(state);
  assert.equal(step(state, presets, 8), false);
  assert.equal(step(state, presets, 1, { paused: true }), false);
  assert.equal(step(state, presets, 15.99), false);
  assert.equal(step(state, presets, 0.02), true);
  noteManualPetExpression(state);
  resetPetAutoExpressionState(state);
  assert.equal(step(state, presets, 11), true);
});

test('webcam/agent pause releases the preset at once and does not advance the chain', () => {
  const presets = makePresets(4);
  const state = createPetAutoExpressionState();
  step(state, presets, 11, { rng: () => 0 });
  assert.ok(state.activePreset);
  assert.equal(step(state, presets, 100, { paused: true }), true);
  assert.equal(state.activePreset, null);
  const elapsed = state.elapsedSec;
  assert.equal(step(state, presets, 100, { paused: true }), false);
  assert.equal(state.elapsedSec, elapsed);
});

test('disabling releases the overlay even when it happens while paused', () => {
  const presets = makePresets(4);
  const state = createPetAutoExpressionState();
  step(state, presets, 11, { rng: () => 0 });
  assert.ok(state.activePreset);
  assert.equal(step(state, presets, 1, { enabled: false, paused: true }), true);
  assert.equal(state.activePreset, null);
  assert.equal(step(state, presets, 1, { enabled: false }), false);
});

test('<=1 presets, invalid dt and reset are safe', () => {
  const state = createPetAutoExpressionState();
  assert.equal(step(state, makePresets(1), 100), false);
  assert.equal(step(state, makePresets(3), Number.NaN), false);
  assert.equal(step(state, makePresets(3), -1), false);
  step(state, makePresets(4), 11, { rng: () => 0 });
  resetPetAutoExpressionState(state);
  assert.equal(state.activePreset, null);
  assert.equal(state.initialized, false);
});

test('2-preset pack returns to neutral even on a direct-jump roll', () => {
  const presets = makePresets(2);
  const state = createPetAutoExpressionState();
  step(state, presets, 11, { rng: () => 0 });
  assert.equal(state.activePreset.id, 'expr_1');
  step(state, presets, 13, { rng: () => 0.99 });
  assert.equal(state.activePreset, null);
});

// ---- overlay ---------------------------------------------------------------

const settle = (working, manual, overlay, target, seconds) => {
  for (let t = 0; t < seconds; t += 1 / 60) {
    Object.assign(working, manual);
    applyPetAutoExpressionOverlay(working, manual, overlay, target, 1 / 60);
  }
};

test('overlay blends toward the preset without ever writing the manual pose', () => {
  const manual = { ParamMouthForm: 0.1, ParamEyeLOpen: 1 };
  const snapshot = { ...manual };
  const working = { ...manual };
  const overlay = createPetAutoExpressionOverlay();
  settle(working, manual, overlay, { ParamMouthForm: 0.9 }, 2);
  assert.ok(Math.abs(working.ParamMouthForm - 0.9) < 0.01);
  assert.equal(working.ParamEyeLOpen, 1);
  assert.deepEqual(manual, snapshot);
});

test('release glides back to the latest manual value, not an old snapshot', () => {
  const manual = { ParamMouthForm: 0.1 };
  const working = { ...manual };
  const overlay = createPetAutoExpressionOverlay();
  settle(working, manual, overlay, { ParamMouthForm: 0.9 }, 1);
  // user nudges a channel the overlay does not hold: it is preserved through release
  manual.ParamAngleX = 12;
  manual.ParamMouthForm = 0.1;
  settle(working, manual, overlay, null, 2);
  assert.equal(overlay.count, 0);
  assert.equal(working.ParamMouthForm, 0.1);
  assert.equal(working.ParamAngleX, 12);
});

test('manual edit of a held channel detaches it and survives release', () => {
  const manual = { ParamMouthForm: 0.1, ParamBrowLY: 0 };
  const working = { ...manual };
  const overlay = createPetAutoExpressionOverlay();
  const target = { ParamMouthForm: 0.9, ParamBrowLY: 0.8 };
  settle(working, manual, overlay, target, 1);
  manual.ParamMouthForm = 0.5; // slider tweak while the auto expression is showing
  settle(working, manual, overlay, target, 0.5);
  assert.equal(working.ParamMouthForm, 0.5);
  assert.ok(working.ParamBrowLY > 0.7);
  settle(working, manual, overlay, null, 2);
  assert.equal(working.ParamMouthForm, 0.5);
  assert.equal(working.ParamBrowLY, 0);
  assert.equal(overlay.count, 0);
});

test('overlay is a no-op when idle and clearable on character switch', () => {
  const manual = { ParamMouthForm: 0.1 };
  const working = { ...manual };
  const overlay = createPetAutoExpressionOverlay();
  assert.equal(applyPetAutoExpressionOverlay(working, manual, overlay, null, 1 / 60), false);
  settle(working, manual, overlay, { ParamMouthForm: 0.9 }, 0.2);
  assert.ok(overlay.count > 0);
  clearPetAutoExpressionOverlay(overlay);
  assert.equal(overlay.count, 0);
  Object.assign(working, manual);
  applyPetAutoExpressionOverlay(working, manual, overlay, null, 1 / 60);
  assert.equal(working.ParamMouthForm, 0.1);
});

test('switching presets releases channels the next preset does not hold', () => {
  const manual = { ParamMouthForm: 0.1, ParamBrowLY: 0 };
  const working = { ...manual };
  const overlay = createPetAutoExpressionOverlay();
  settle(working, manual, overlay, { ParamBrowLY: 0.8 }, 1);
  settle(working, manual, overlay, { ParamMouthForm: 0.7 }, 2);
  assert.ok(Math.abs(working.ParamMouthForm - 0.7) < 0.01);
  assert.ok(Math.abs(working.ParamBrowLY) < 0.01);
});

test('editing a channel while it is gliding back detaches it immediately', () => {
  const manual = { ParamMouthForm: 0.1 };
  const working = { ...manual };
  const overlay = createPetAutoExpressionOverlay();
  settle(working, manual, overlay, { ParamMouthForm: 0.9 }, 1);
  settle(working, manual, overlay, null, 0.05); // mid-release
  manual.ParamMouthForm = 0.4;
  Object.assign(working, manual);
  applyPetAutoExpressionOverlay(working, manual, overlay, null, 1 / 60);
  assert.equal(working.ParamMouthForm, 0.4);
  assert.equal(overlay.count, 0);
});

test('preset channels missing from the manual pose are ignored instead of producing NaN', () => {
  const manual = { ParamMouthForm: 0.1 };
  const working = { ...manual };
  const overlay = createPetAutoExpressionOverlay();
  settle(working, manual, overlay, { ParamCustomX: 0.9, ParamMouthForm: 0.5 }, 1);
  assert.equal('ParamCustomX' in working, false);
  assert.ok(Number.isFinite(working.ParamMouthForm));
  assert.equal(overlay.count, 1);
});
function overlayFrame(manual, working, final, target) {
  const overlay = createPetAutoExpressionOverlay();
  const shown = { ...final };
  for (let t = 0; t < 1; t += 1 / 60) {
    Object.assign(shown, final);
    applyPetAutoExpressionOverlay(shown, manual, overlay, target, 1 / 60);
  }
  reconcilePetAutoExpressionWithLive(shown, final, working, manual, overlay);
  return shown;
}

test('post-physics overlay keeps live lip-sync instead of the preset mouth', () => {
  const manual = { ParamMouthOpenY: 0, ParamBrowLY: 0 };
  const working = { ParamMouthOpenY: 0.7, ParamBrowLY: 0 }; // mic/TTS drove the mouth
  const final = { ...working };
  const shown = overlayFrame(manual, working, final, { ParamMouthOpenY: 0, ParamBrowLY: 0.8 });
  assert.equal(shown.ParamMouthOpenY, 0.7);
  assert.ok(shown.ParamBrowLY > 0.7);
});

test('post-physics overlay keeps the automatic blink on eye-open channels', () => {
  const manual = { ParamEyeLOpen: 1, ParamEyeROpen: 1 };
  const working = { ParamEyeLOpen: 1, ParamEyeROpen: 1 };
  const final = { ParamEyeLOpen: 0.2, ParamEyeROpen: 0.2 }; // physics blink mid-close
  const shown = overlayFrame(manual, working, final, { ParamEyeLOpen: 0.8, ParamEyeROpen: 0.8 });
  assert.ok(shown.ParamEyeLOpen < 0.2, `blink lost: ${shown.ParamEyeLOpen}`);
  const open = overlayFrame(manual, working, { ParamEyeLOpen: 1, ParamEyeROpen: 1 }, { ParamEyeLOpen: 0.8, ParamEyeROpen: 0.8 });
  assert.ok(Math.abs(open.ParamEyeLOpen - 0.8) < 0.02);
});

test('Agent or Voice takeover eases the displayed pose home while live speech owns the mouth', () => {
  const manual = Object.freeze({ ParamMouthOpenY: 0.1, ParamBrowLY: -0.2 });
  const presets = [
    { id: 'default', params: {} },
    { id: 'alert', params: { ParamMouthOpenY: 1, ParamBrowLY: 0.8 } },
  ];
  const state = createPetAutoExpressionState();
  const overlay = createPetAutoExpressionOverlay();
  step(state, presets, CFG.neutralDwellMaxSec);
  const shown = { ...manual };
  settle(shown, manual, overlay, state.activePreset.params, 1);
  const peak = shown.ParamBrowLY;
  assert.ok(peak > 0.7);

  const speaking = { ...manual, ParamMouthOpenY: 0.6 };
  for (let frame = 0; frame < 120; frame++) {
    step(state, presets, 1 / 60, { paused: true });
    assert.equal(state.activePreset, null);
    Object.assign(shown, speaking);
    applyPetAutoExpressionOverlay(shown, manual, overlay, state.activePreset?.params ?? null, 1 / 60);
    reconcilePetAutoExpressionWithLive(shown, speaking, speaking, manual, overlay);
    assert.equal(shown.ParamMouthOpenY, 0.6);
    if (frame === 0) assert.ok(shown.ParamBrowLY < peak && shown.ParamBrowLY > manual.ParamBrowLY);
  }
  assert.deepEqual(shown, speaking);
  assert.equal(overlay.count, 0);
  assert.deepEqual(manual, { ParamMouthOpenY: 0.1, ParamBrowLY: -0.2 });
  assert.equal(step(state, presets, CFG.neutralDwellMinSec - 0.1), false);
});
