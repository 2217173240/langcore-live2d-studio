import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePartVisibilityPatch,
  resolveEffectivePartVisibility,
} from '../src/characters/partVisibility.ts';
import { SPEECH_LABELS } from '../src/components/speechLabels.ts';
import { REGION_FEEDBACK_BUTTON_LABEL } from '../src/components/regionFeedbackLabels.ts';
import { LOCAL_PACK_TOAST_COPY } from '../src/packages/packageToastCopy.ts';
import {
  consumeObsMirrorPhysicsReset,
  resolveObsPrimaryEpochTransition,
  syncObsMirrorEpoch,
} from '../src/hooks/renderLoopCore.ts';

const LOCALES = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko'];

test('computePartVisibilityPatch records exprPartOverrides for outfit accessories controlled by active expression', () => {
  const rigDefaults = { body: true, glasses: true, ribbon: true, mic: false };
  const partStates = {
    body: { visible: true, opacity: 1 },
    glasses: { visible: true, opacity: 0.75 },
    ribbon: { visible: true, opacity: 0.5 },
  };
  const expressionVisibility = { glasses: true, mic: true };

  // Simulate toggling outfit accessories off while the active expression keeps `glasses` forced on.
  const patched = computePartVisibilityPatch({
    partStates,
    entries: { glasses: false, ribbon: false },
    expressionVisibility,
    exprPartOverrides: {},
  });

  assert.equal(patched.overridesChanged, true);
  assert.deepEqual(patched.nextOverrides, { glasses: false });
  assert.equal(patched.nextBase.glasses.visible, false);
  assert.equal(patched.nextBase.glasses.opacity, 0.75);
  assert.equal(patched.nextBase.ribbon.visible, false);
  assert.equal(patched.nextBase.ribbon.opacity, 0.5);
  // Original state objects must remain unmutated.
  assert.equal(partStates.glasses.visible, true);

  const effective = resolveEffectivePartVisibility({
    rigDefaults,
    baseVisibility: Object.fromEntries(
      Object.entries(patched.nextBase).map(([k, v]) => [k, v.visible])
    ),
    expressionVisibility,
    exprPartOverrides: patched.nextOverrides,
  });

  assert.equal(effective.glasses, false, 'manual outfit toggle must override active expression visibility');
  assert.equal(effective.ribbon, false);
  assert.equal(effective.mic, true, 'unrelated expression-controlled part must stay active');
});

test('visibility and opacity edits skip unsafe keys and leave unrelated expression overrides intact', () => {
  const existingOverrides = { glasses: false };
  const parsedEntries = JSON.parse(
    '{"prop_a": true, "toString": false, "__proto__": false, "constructor": true, "prototype": false}'
  );
  const result = computePartVisibilityPatch({
    partStates: {},
    entries: parsedEntries,
    expressionVisibility: JSON.parse('{"glasses": true, "__proto__": true}'),
    exprPartOverrides: existingOverrides,
    opacity: 0.35,
  });

  assert.equal(result.overridesChanged, false);
  assert.deepEqual(result.nextOverrides, { glasses: false });
  assert.deepEqual(result.nextBase.prop_a, { visible: true, opacity: 0.35 });
  assert.deepEqual(result.nextBase.toString, { visible: false, opacity: 0.35 });
  assert.equal(Object.getPrototypeOf(result.nextBase), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(result.nextBase, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result.nextBase, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result.nextBase, 'prototype'), false);
});

test('extracted label helpers cover all 5 Studio locales', () => {
  for (const locale of LOCALES) {
    assert.ok(SPEECH_LABELS[locale]?.tab.length > 0, `missing SPEECH_LABELS.tab for ${locale}`);
    assert.ok(SPEECH_LABELS[locale]?.title.length > 0, `missing SPEECH_LABELS.title for ${locale}`);
    assert.ok(REGION_FEEDBACK_BUTTON_LABEL[locale]?.length > 0, `missing REGION_FEEDBACK_BUTTON_LABEL for ${locale}`);
    assert.ok(
      LOCAL_PACK_TOAST_COPY[locale]?.localPackLoadedToast('Demo').includes('Demo'),
      `missing localPackLoadedToast for ${locale}`
    );
    assert.ok(
      LOCAL_PACK_TOAST_COPY[locale]?.localAvatarsFailedToast('Demo').includes('Demo'),
      `missing localAvatarsFailedToast for ${locale}`
    );
  }
});

test('resolveObsPrimaryEpochTransition detects same-character failover and ignores missing/non-finite epochs', () => {
  assert.deepEqual(
    resolveObsPrimaryEpochTransition({ prevEpoch: null, nextEpoch: undefined }),
    { nextEpoch: null, changed: false }
  );
  assert.deepEqual(
    resolveObsPrimaryEpochTransition({ prevEpoch: 2, nextEpoch: Number.NaN }),
    { nextEpoch: 2, changed: false }
  );
  assert.deepEqual(
    resolveObsPrimaryEpochTransition({ prevEpoch: null, nextEpoch: 1 }),
    { nextEpoch: 1, changed: true }
  );
  assert.deepEqual(
    resolveObsPrimaryEpochTransition({ prevEpoch: 1, nextEpoch: 1 }),
    { nextEpoch: 1, changed: false }
  );
  assert.deepEqual(
    resolveObsPrimaryEpochTransition({ prevEpoch: 1, nextEpoch: 2 }),
    { nextEpoch: 2, changed: true }
  );
});

test('an OBS primary handoff resets mirror physics once, even if the new reset counter starts lower', () => {
  const state = {
    appliedMirrorEpoch: 1,
    mirrorResetSeq: 99,
    mirrorNeedsPhysicsReset: false,
  };

  syncObsMirrorEpoch(state, 1);
  assert.equal(state.mirrorResetSeq, 99);
  assert.equal(consumeObsMirrorPhysicsReset(state, false), false);

  syncObsMirrorEpoch(state, 2);
  assert.equal(state.mirrorResetSeq, 0);
  assert.equal(consumeObsMirrorPhysicsReset(state, false), true);
  syncObsMirrorEpoch(state, 2);
  assert.equal(consumeObsMirrorPhysicsReset(state, false), false);
  assert.equal(consumeObsMirrorPhysicsReset(state, true), true);
});
