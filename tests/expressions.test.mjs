import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTrackedPose, expressionLabel, expressionPose, expressionsFor, findExpression } from '../src/characters/expressions.ts';
import { actorControl, easeExpression } from '../src/engine/controlFrame.ts';
import { ARTICULATION_DEFAULTS, EXPRESSION_PRESETS, PARAM_DEFINITIONS, VOWEL_PRESETS, createDefaultParams, createPoseBuffer } from '../src/types/live2d.ts';

const all = expressionsFor(true);
const neutral = all[0].params;

test('the legacy gallery and hotkeys stay in order, every extended face is bounded and localized', () => {
  assert.equal(expressionsFor(false), EXPRESSION_PRESETS);
  assert.equal(EXPRESSION_PRESETS.length, 8);
  assert.deepEqual(all.slice(0, 8), EXPRESSION_PRESETS);
  assert.equal(all.length, 26);
  assert.equal(new Set(all.map(e => e.id)).size, all.length);
  assert.equal(new Set(all.map(e => JSON.stringify(e.params))).size, all.length);
  assert.equal(findExpression('missing'), undefined);
  for (const e of all) {
    assert.equal(findExpression(e.id), e);
    assert.deepEqual(Object.keys(e.params).sort(), Object.keys(neutral).sort());
    for (const [key, value] of Object.entries(e.params)) {
      const def = PARAM_DEFINITIONS.find(d => d.id === key);
      assert.ok(def && value >= def.min && value <= def.max, e.id + ' ' + key);
    }
    for (const locale of ['zh-CN','zh-TW','en','ja','ko']) {
      assert.ok(expressionLabel(e, locale, {}).length);
      assert.equal(expressionLabel(e, locale, { [e.id]: 'translated' }), 'translated');
    }
  }
});

test('intensity blends all 24 channels from neutral and clamps bad input without mutating a preset', () => {
  for (const e of all) {
    for (const amount of [0, -1]) assert.deepEqual(expressionPose(e, amount), neutral);
    for (const amount of [1, 1.1, NaN, undefined]) assert.deepEqual(expressionPose(e, amount), e.params);
    const half = expressionPose(e, 0.5);
    for (const key in neutral) assert.ok(Math.abs(half[key] - (e.params[key] + neutral[key]) / 2) < 1e-12);
    const copy = expressionPose(e);
    copy.ParamCheek = 99;
    assert.notEqual(e.params.ParamCheek, 99);
  }
});

test('every ordered expression transition converges exactly without changing gaze or head pose', () => {
  const preserved = { ParamEyeBallX: 0.7, ParamAngleY: -18 };
  for (const from of all) for (const to of all) {
    const p = { ...createDefaultParams(), ...from.params, ...preserved };
    for (let frame = 0; frame < 90; frame++) {
      if (easeExpression(p, to.params, 1 / 120)) break;
    }
    assert.deepEqual(p, { ...createDefaultParams(), ...to.params, ...preserved }, from.id + ' → ' + to.id);
  }
  for (const e of [...all, ...VOWEL_PRESETS]) {
    for (const key in ARTICULATION_DEFAULTS) assert.ok(key in e.params, e.id + ' ' + key);
  }
});

test('interrupting an expression a thousand times leaves no residue after the final release', () => {
  const pose = createPoseBuffer();
  for (let i = 1; i <= 1000; ++i) {
    const target = expressionPose(all[1 + (i * 17) % 25], (i % 101) / 100);
    for (let j = 0; j < 1 + (i % 8); j++) easeExpression(pose, target, 1 / 120);
  }
  for (let i = 0; i < 100; ++i) easeExpression(pose, neutral, 1 / 120);
  assert.deepEqual({ ...pose }, { ...createDefaultParams(), ...neutral });
});

test('linked actors share one live input and keep independent mirrored, held and legacy poses', () => {
  const source = Object.assign(createPoseBuffer(), findExpression('winkRight').params);
  const { ParamMouthSmileR, ...before } = { ...source };
  const held = createPoseBuffer();
  const actor = { offsetX: 0.3, mirror: true, linked: true };
  assert.equal(actorControl(source, held, actor, 1), held);
  assert.equal(held.ParamEyeLOpen, 0);
  assert.equal(held.ParamMouthSmileL, 1);
  assert.ok(held.ParamAngleX > 0);
  const saved = { ...held };
  actor.linked = false;
  actorControl(createPoseBuffer(), held, actor, 1.3);
  assert.deepEqual({ ...held }, saved);
  actor.linked = true;
  actorControl(before, held, actor, 0);
  assert.equal(held.ParamMouthSmileL, 0);
  assert.deepEqual({ ...source }, { ...before, ParamMouthSmileR });
});

test('live gaze, jaw and blink survive wink, smile and frown overlays, with a classic passthrough', () => {
  const tracked = {
    ParamEyeLOpen: 0, ParamEyeROpen: 1, ParamEyeBallY: -0.4, ParamAngleX: 17,
    ParamMouthOpenY: 0.83, ParamMouthForm: 0.7, ParamCheek: 0.04, ParamBrowLAngle: 0.1,
  };
  for (const e of all) {
    const p = { ...createDefaultParams(), ...e.params };
    assert.deepEqual(applyTrackedPose({ ...p }, tracked, false), { ...p, ...tracked });
    applyTrackedPose(p, tracked, true);
    for (const id of ['ParamEyeLOpen','ParamMouthOpenY','ParamAngleX','ParamEyeBallY']) assert.equal(p[id], tracked[id]);
    assert.ok(p.ParamMouthForm >= -1 && p.ParamMouthForm <= 1);
    assert.ok(p.ParamCheek >= tracked.ParamCheek);
    if (e.id === 'winkRight') assert.equal(p.ParamEyeROpen, 0);
    if (e.id === 'cross') assert.ok(p.ParamMouthForm < 0);
    if (e.id === 'default') assert.equal(p.ParamMouthForm, tracked.ParamMouthForm);
  }
});
