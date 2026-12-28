import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PET_AUTO_EXPRESSION_CONFIG,
  PET_AUTO_EXPRESSION_STORAGE_KEY,
  createPetAutoExpressionState,
  noteManualPetExpression,
  readPetAutoExpressionEnabled,
  resetPetAutoExpressionState,
  stepPetAutoExpression,
  writePetAutoExpressionEnabled,
} from '../src/engine/petAutoExpression.ts';

function makePresets(count) {
  const presets = [{ id: 'default', name: 'Neutral', nameZh: '默认', params: { ParamMouthForm: 0.25 } }];
  for (let i = 1; i < count; i++) {
    presets.push({
      id: `expr_${i}`,
      name: `Expr ${i}`,
      nameZh: `表情 ${i}`,
      params: { ParamMouthForm: i * 0.1 },
    });
  }
  return presets;
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

test('storage helpers default to enabled=true and persist toggled state', () => {
  const storage = makeMemoryStorage();
  assert.equal(readPetAutoExpressionEnabled(storage), true);

  writePetAutoExpressionEnabled(false, storage);
  assert.equal(storage.getItem(PET_AUTO_EXPRESSION_STORAGE_KEY), '0');
  assert.equal(readPetAutoExpressionEnabled(storage), false);

  writePetAutoExpressionEnabled(true, storage);
  assert.equal(storage.getItem(PET_AUTO_EXPRESSION_STORAGE_KEY), '1');
  assert.equal(readPetAutoExpressionEnabled(storage), true);

  // Corrupted or missing storage safely defaults to true
  assert.equal(readPetAutoExpressionEnabled(makeMemoryStorage({ [PET_AUTO_EXPRESSION_STORAGE_KEY]: 'invalid' })), true);
  assert.equal(readPetAutoExpressionEnabled(null), true);
});

test('dynamically supports arbitrary expression lists (>8 custom expressions) without hardcoding', () => {
  const presets = makePresets(15); // 1 default + 14 custom expressions
  const state = createPetAutoExpressionState('default');
  const seen = new Set();

  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  for (let step = 0; step < 1500; step++) {
    const res = stepPetAutoExpression(state, {
      dt: 0.5,
      enabled: true,
      paused: false,
      presets,
      rng,
    });
    if (res) seen.add(res.preset.id);
  }

  // Should have reached expressions well beyond the built-in 8
  assert.ok(seen.has('expr_12') || seen.has('expr_13') || seen.has('expr_14'));
  assert.ok(seen.size >= 12, `expected broad coverage across 15 presets, got ${seen.size}`);
});

test('neutral-anchored Markov transitions respect dwell ranges and 65% return-to-neutral probability', () => {
  const presets = makePresets(5);
  const state = createPetAutoExpressionState('default');

  // rng=0 -> min neutral dwell (5s), picks first non-neutral (expr_1)
  const rngZero = () => 0;
  assert.equal(
    stepPetAutoExpression(state, { dt: 4.9, enabled: true, paused: false, presets, rng: rngZero }),
    null
  );
  const first = stepPetAutoExpression(state, {
    dt: 0.2,
    enabled: true,
    paused: false,
    presets,
    rng: rngZero,
  });
  assert.ok(first);
  assert.equal(first.preset.id, 'expr_1');
  assert.equal(first.isRestore, false);

  // From non-neutral, rng=0.5 (< 0.65) -> returns to default after >= 6s
  let rollCount = 0;
  const rngReturn = () => {
    rollCount++;
    // First call in non-neutral dwell scheduling was already done with rngZero (6s),
    // so after 5.9s still null, after +0.2s returns to default because roll < 0.65.
    return 0.5;
  };
  assert.equal(
    stepPetAutoExpression(state, { dt: 5.9, enabled: true, paused: false, presets, rng: rngReturn }),
    null
  );
  const backToDefault = stepPetAutoExpression(state, {
    dt: 0.2,
    enabled: true,
    paused: false,
    presets,
    rng: rngReturn,
  });
  assert.ok(backToDefault);
  assert.equal(backToDefault.preset.id, 'default');
  assert.ok(rollCount > 0);
});

test('direct non-neutral jump (rng >= 0.65) avoids repeating the current expression and downweights recent 2', () => {
  const presets = makePresets(4); // default, expr_1, expr_2, expr_3
  const state = createPetAutoExpressionState('default');

  // Step 1: default -> expr_1
  const s1 = stepPetAutoExpression(state, {
    dt: PET_AUTO_EXPRESSION_CONFIG.neutralDwellMaxSec + 1,
    enabled: true,
    paused: false,
    presets,
    rng: () => 0,
  });
  assert.equal(s1?.preset.id, 'expr_1');

  // Step 2: from expr_1, force direct jump (roll = 0.8 >= 0.65), then pick among expr_2, expr_3
  const rolls = [0.8, 0.0, 0.0];
  let idx = 0;
  const s2 = stepPetAutoExpression(state, {
    dt: PET_AUTO_EXPRESSION_CONFIG.exprDwellMaxSec + 1,
    enabled: true,
    paused: false,
    presets,
    rng: () => rolls[idx++] ?? 0,
  });
  assert.ok(s2);
  assert.notEqual(s2.preset.id, 'default');
  assert.notEqual(s2.preset.id, 'expr_1');
  assert.equal(s2.preset.id, 'expr_2');

  // Step 3: from expr_2, recent=[expr_1, expr_2]. Force direct jump (0.8).
  // Candidates: expr_1 (weight 0.15) and expr_3 (weight 1.0). Total = 1.15.
  // Pick roll = 0.2 -> 0.2 * 1.15 = 0.23 > 0.15 -> selects expr_3 (proving expr_1 was downweighted!)
  const rolls2 = [0.8, 0.2, 0.0];
  let idx2 = 0;
  const s3 = stepPetAutoExpression(state, {
    dt: PET_AUTO_EXPRESSION_CONFIG.exprDwellMaxSec + 1,
    enabled: true,
    paused: false,
    presets,
    rng: () => rolls2[idx2++] ?? 0,
  });
  assert.equal(s3?.preset.id, 'expr_3');
});

test('manual expression selection pauses auto-switching for 25s then resumes smoothly', () => {
  const presets = makePresets(6);
  const state = createPetAutoExpressionState('default');

  noteManualPetExpression(state, 'expr_2');
  // 24s elapsed -> still holding manual expression
  for (let i = 0; i < 24; i++) {
    assert.equal(
      stepPetAutoExpression(state, { dt: 1, enabled: true, paused: false, presets, rng: () => 0.1 }),
      null
    );
  }
  // Cross 25s -> resumes and transitions
  const resumed = stepPetAutoExpression(state, {
    dt: 1.5,
    enabled: true,
    paused: false,
    presets,
    rng: () => 0.1,
  });
  assert.ok(resumed);
  assert.equal(resumed.preset.id, 'default');
});

test('pauses without advancing when webcam or agent is active, and restores baseline once when disabled', () => {
  const presets = makePresets(5);
  const state = createPetAutoExpressionState('default');

  // Trigger an auto expression first
  const switched = stepPetAutoExpression(state, {
    dt: PET_AUTO_EXPRESSION_CONFIG.neutralDwellMaxSec + 1,
    enabled: true,
    paused: false,
    presets,
    rng: () => 0,
  });
  assert.equal(switched?.preset.id, 'expr_1');

  // While paused (e.g. webcam or agent active), no transitions occur
  assert.equal(
    stepPetAutoExpression(state, { dt: 30, enabled: true, paused: true, presets, rng: () => 0 }),
    null
  );

  // Turning enabled=false restores baseline ('default') exactly once
  const restored = stepPetAutoExpression(state, {
    dt: 0.016,
    enabled: false,
    paused: false,
    presets,
    rng: () => 0,
  });
  assert.ok(restored);
  assert.equal(restored.preset.id, 'default');
  assert.equal(restored.isRestore, true);

  // Subsequent frames while disabled stay quiet
  assert.equal(
    stepPetAutoExpression(state, { dt: 20, enabled: false, paused: false, presets, rng: () => 0 }),
    null
  );
});

test('handles <=1 presets, invalid dt, and character reset safely', () => {
  const singlePreset = makePresets(1);
  const state = createPetAutoExpressionState('default');

  assert.equal(
    stepPetAutoExpression(state, { dt: 20, enabled: true, paused: false, presets: singlePreset }),
    null
  );
  assert.equal(
    stepPetAutoExpression(state, { dt: 20, enabled: true, paused: false, presets: [] }),
    null
  );

  const manyPresets = makePresets(5);
  assert.equal(
    stepPetAutoExpression(state, { dt: Number.NaN, enabled: true, paused: false, presets: manyPresets }),
    null
  );
  assert.equal(
    stepPetAutoExpression(state, { dt: -5, enabled: true, paused: false, presets: manyPresets }),
    null
  );

  resetPetAutoExpressionState(state, 'default');
  assert.equal(state.currentId, 'default');
  assert.equal(state.autoApplied, false);
});

test('storage helpers safely survive throwing getItem/setItem (private mode / quota errors)', () => {
  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  assert.equal(readPetAutoExpressionEnabled(throwingStorage), true);
  assert.doesNotThrow(() => writePetAutoExpressionEnabled(false, throwingStorage));
});

test('restores manual baseline expression (not default) when disabled after auto-switching', () => {
  const presets = makePresets(5);
  const state = createPetAutoExpressionState('default');

  noteManualPetExpression(state, 'expr_2');
  // Advance past 25s manual cooldown; roll >= 0.65 triggers direct jump to another non-neutral
  const rolls = [0.8, 0.0, 0.0];
  let i = 0;
  const autoSwitched = stepPetAutoExpression(state, {
    dt: PET_AUTO_EXPRESSION_CONFIG.manualHoldSec + 1,
    enabled: true,
    paused: false,
    presets,
    rng: () => rolls[i++] ?? 0,
  });
  assert.ok(autoSwitched);
  assert.notEqual(autoSwitched.preset.id, 'expr_2');

  // Disabling auto-expression restores manual baseline 'expr_2'
  const restored = stepPetAutoExpression(state, {
    dt: 0.016,
    enabled: false,
    paused: false,
    presets,
    rng: () => 0,
  });
  assert.ok(restored);
  assert.equal(restored.isRestore, true);
  assert.equal(restored.preset.id, 'expr_2');
});

test('disabling auto-expression while paused defers restore until unpaused so it never fights active webcam/agent', () => {
  const presets = makePresets(5);
  const state = createPetAutoExpressionState('default');

  const switched = stepPetAutoExpression(state, {
    dt: PET_AUTO_EXPRESSION_CONFIG.neutralDwellMaxSec + 1,
    enabled: true,
    paused: false,
    presets,
    rng: () => 0,
  });
  assert.equal(switched?.preset.id, 'expr_1');

  // While paused (e.g. webcam or Agent Driver active), disabling must NOT restore yet
  assert.equal(
    stepPetAutoExpression(state, { dt: 0.016, enabled: false, paused: true, presets, rng: () => 0 }),
    null
  );

  // Once unpaused, restore fires cleanly once
  const restored = stepPetAutoExpression(state, {
    dt: 0.016,
    enabled: false,
    paused: false,
    presets,
    rng: () => 0,
  });
  assert.ok(restored);
  assert.equal(restored.isRestore, true);
  assert.equal(restored.preset.id, 'default');
});

test('2-preset pack (default + 1 non-neutral) smoothly returns to default even when direct-jump roll >= 0.65', () => {
  const twoPresets = makePresets(2); // default + expr_1
  const state = createPetAutoExpressionState('default');

  const toExpr1 = stepPetAutoExpression(state, {
    dt: PET_AUTO_EXPRESSION_CONFIG.neutralDwellMaxSec + 1,
    enabled: true,
    paused: false,
    presets: twoPresets,
    rng: () => 0,
  });
  assert.equal(toExpr1?.preset.id, 'expr_1');

  // Roll = 0.9 (>= 0.65 direct jump), but no other non-neutral exists -> falls back to default
  const backToDefault = stepPetAutoExpression(state, {
    dt: PET_AUTO_EXPRESSION_CONFIG.exprDwellMaxSec + 1,
    enabled: true,
    paused: false,
    presets: twoPresets,
    rng: () => 0.9,
  });
  assert.ok(backToDefault);
  assert.equal(backToDefault.preset.id, 'default');
  assert.equal(backToDefault.isRestore, false);
});
