import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composePartStates,
  computePartVisibilityPatch,
  initializeRigParts,
  resolveEffectivePartVisibility,
} from '../src/characters/partVisibility.ts';

test('restoring a rig keeps layer edits without replacing defaults or reviving removed layers', () => {
  const layers = [
    { id: 'bangs', visible: true, opacity: 0.8 },
    { id: 'hat', visible: false, opacity: 1 },
  ];
  const edits = {
    bangs: { visible: false, opacity: 0.25 },
    removed: { visible: true, opacity: 1 },
  };
  const { initialParts, initialDefaults, initialOpacities } = initializeRigParts(layers, edits);
  assert.deepEqual(initialParts, { bangs: edits.bangs, hat: { visible: false, opacity: 1 } });
  assert.deepEqual(initialDefaults, { bangs: true, hat: false });
  assert.deepEqual(initialOpacities, { bangs: 0.8, hat: 1 });
  assert.deepEqual(initializeRigParts(layers).initialParts.bangs, { visible: true, opacity: 0.8 });
});

const RIG_DEFAULTS = {
  arm_R: true,
  arm_L: true,
  sleeve_R_forearm: true,
  hand_R: true,
  hand_R_nails: true,
  hand_L: true,
  sleeve_R_pose_peace: false,
  hand_R_peace: false,
  prop_hand_phone_R: false,
  prop_hand_item_L: false,
  prop_head_halo: false,
  prop_shoulder_plush: false,
};

const PROPS = [
  {
    id: 'prop_hand_phone_R',
    attach: 'hand_R',
    hidesParts: ['hand_R', 'hand_R_nails'],
  },
  {
    id: 'prop_hand_item_L',
    attach: 'hand_L',
    hidesParts: ['hand_L'],
  },
  {
    id: 'prop_head_halo',
    attach: 'head',
  },
  {
    id: 'prop_shoulder_plush',
    attach: 'shoulder_L',
  },
];

const EXPRESSIONS = {
  default: undefined,
  wink_peace: {
    arm_R: false,
    sleeve_R_forearm: false,
    hand_R: false,
    hand_R_nails: false,
    sleeve_R_pose_peace: true,
    hand_R_peace: true,
  },
  left_pose: {
    arm_L: false,
    hand_L: false,
    prop_head_halo: true,
  },
};

function assertRightHandInvariant(effective, context) {
  const visibleRightHands = [
    effective.hand_R,
    effective.hand_R_peace,
    effective.prop_hand_phone_R,
  ].filter(Boolean).length;
  assert.equal(
    visibleRightHands,
    1,
    `Expected exactly 1 active right-hand representation (${context}), got ${visibleRightHands}: ${JSON.stringify(effective)}`
  );
  if (effective.arm_R === false) {
    assert.equal(
      effective.prop_hand_phone_R,
      false,
      `Right-hand prop must never float when arm_R is hidden (${context})`
    );
  }
}

test('resolveEffectivePartVisibility suppresses hand props when anchor arm is hidden and preserves non-hand props', () => {
  const effective = resolveEffectivePartVisibility({
    rigDefaults: RIG_DEFAULTS,
    baseVisibility: {
      ...RIG_DEFAULTS,
      prop_hand_phone_R: true,
      prop_head_halo: true,
      prop_shoulder_plush: true,
    },
    expressionVisibility: EXPRESSIONS.wink_peace,
    props: PROPS,
  });

  assert.equal(effective.arm_R, false);
  assert.equal(effective.hand_R, false);
  assert.equal(effective.hand_R_nails, false);
  assert.equal(effective.hand_R_peace, true);
  assert.equal(effective.prop_hand_phone_R, false);
  assert.equal(effective.prop_head_halo, true);
  assert.equal(effective.prop_shoulder_plush, true);
  assertRightHandInvariant(effective, 'phone ON + wink_peace');
});

test('resolveEffectivePartVisibility suppresses hand_L prop when arm_L is hidden', () => {
  const effective = resolveEffectivePartVisibility({
    rigDefaults: RIG_DEFAULTS,
    baseVisibility: {
      ...RIG_DEFAULTS,
      prop_hand_item_L: true,
    },
    expressionVisibility: EXPRESSIONS.left_pose,
    props: PROPS,
  });

  assert.equal(effective.arm_L, false);
  assert.equal(effective.hand_L, false);
  assert.equal(effective.prop_hand_item_L, false);
  assert.equal(effective.prop_head_halo, true);
});

test('a hidden arm suppresses equipped props temporarily without changing the user’s choices', () => {
  const base = composePartStates({}, RIG_DEFAULTS);
  const show = (partStates, expressionVisibility) => resolveEffectivePartVisibility({
    rigDefaults: RIG_DEFAULTS,
    baseVisibility: Object.fromEntries(Object.entries(partStates).map(([id, part]) => [id, part.visible])),
    expressionVisibility,
    props: PROPS,
  });
  const edit = (partStates, entries, expressionVisibility) => computePartVisibilityPatch({
    partStates, entries, expressionVisibility, exprPartOverrides: {},
  }).nextBase;

  // Equipping before or during the pose should leave the same choice when it ends.
  for (const expression of [EXPRESSIONS.default, EXPRESSIONS.wink_peace]) {
    const equipped = edit(base, { prop_hand_phone_R: true }, expression);
    const posing = show(equipped, EXPRESSIONS.wink_peace);
    assertRightHandInvariant(posing, 'pose');
    assert.equal(posing.hand_R_peace, true);
    const neutral = show(equipped);
    assertRightHandInvariant(neutral, 'neutral');
    assert.equal(neutral.prop_hand_phone_R, true);
    assert.equal(neutral.hand_R_nails, false);
    const removed = edit(equipped, { prop_hand_phone_R: false }, EXPRESSIONS.wink_peace);
    assert.deepEqual(show(removed), RIG_DEFAULTS);
  }

  const all = visible => Object.fromEntries(PROPS.map(prop => [prop.id, visible]));
  const equipped = edit(base, all(true), EXPRESSIONS.wink_peace);
  const posing = show(equipped, EXPRESSIONS.wink_peace);
  assertRightHandInvariant(posing, 'all equipped during pose');
  assert.equal(posing.prop_head_halo, true);
  assert.equal(posing.prop_shoulder_plush, true);
  const neutral = show(equipped);
  assert.equal(neutral.prop_hand_phone_R, true);
  assert.equal(neutral.prop_hand_item_L, true);
  assert.equal(neutral.hand_R, false);
  assert.equal(neutral.hand_L, false);
  const removed = edit(equipped, all(false), EXPRESSIONS.wink_peace);
  assert.deepEqual(show(removed), RIG_DEFAULTS);
});

test('composePartStates preserves per-part opacity while projecting effective visibility', () => {
  const base = {
    arm_R: { visible: true, opacity: 0.9 },
    hand_R: { visible: true, opacity: 0.75 },
    prop_hand_phone_R: { visible: true, opacity: 0.8 },
  };
  const effective = {
    arm_R: true,
    hand_R: false,
    prop_hand_phone_R: true,
    extra_part: false,
  };
  const composed = composePartStates(base, effective, { extra_part: 0.6 });
  assert.deepEqual(composed, {
    arm_R: { visible: true, opacity: 0.9 },
    hand_R: { visible: false, opacity: 0.75 },
    prop_hand_phone_R: { visible: true, opacity: 0.8 },
    extra_part: { visible: false, opacity: 0.6 },
  });
});

test('exprPartOverrides allows toggling off an expression-forced prop while still enforcing kinematic arm suppression', () => {
  // Expression forces prop_head_halo: true while base has prop_head_halo: false
  const withExprOnly = resolveEffectivePartVisibility({
    rigDefaults: RIG_DEFAULTS,
    baseVisibility: RIG_DEFAULTS,
    expressionVisibility: EXPRESSIONS.left_pose,
    props: PROPS,
  });
  assert.equal(withExprOnly.prop_head_halo, true);

  // User clicks the Halo chip to toggle it OFF while expression stays active -> exprPartOverrides wins over expressionVisibility
  const toggledOff = resolveEffectivePartVisibility({
    rigDefaults: RIG_DEFAULTS,
    baseVisibility: RIG_DEFAULTS,
    expressionVisibility: EXPRESSIONS.left_pose,
    exprPartOverrides: { prop_head_halo: false },
    props: PROPS,
  });
  assert.equal(toggledOff.prop_head_halo, false);
  assert.equal(toggledOff.arm_L, false);

  // Even if exprPartOverrides tries to force a hand_R prop ON while arm_R is hidden, Pass 4 still suppresses floating hand props
  const attemptedFloatingPhone = resolveEffectivePartVisibility({
    rigDefaults: RIG_DEFAULTS,
    baseVisibility: RIG_DEFAULTS,
    expressionVisibility: EXPRESSIONS.wink_peace,
    exprPartOverrides: { prop_hand_phone_R: true },
    props: PROPS,
  });
  assert.equal(attemptedFloatingPhone.arm_R, false);
  assert.equal(attemptedFloatingPhone.prop_hand_phone_R, false);
  assertRightHandInvariant(attemptedFloatingPhone, 'exprPartOverrides phone ON + wink_peace');
});
