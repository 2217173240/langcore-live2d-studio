import test from 'node:test';
import assert from 'node:assert/strict';
import { PARAM_DEFINITIONS } from 'banana-live2d-player';
import { computePartVisibilityPatch, resolveEffectivePartVisibility } from '../src/characters/partVisibility.ts';
import {
  MAX_LOOK_BYTES,
  fitLookToRig,
  parsePreset,
  serializePreset,
} from '../src/engine/lookPresetIo.ts';

function makePreset() {
  return {
    label: 'My look',
    params: { ParamAngleX: 12.5, ParamEyeLOpen: 1, ParamMouthOpenY: 0 },
    activeExpressionId: 'smile',
    activeVowelId: 'A',
    partStates: {
      'hair_01': { visible: true, opacity: 1 },
      'cat_ear_l': { visible: false, opacity: 0.5 },
    },
    physicsConfig: {
      enabled: true,
      hairStiffness: 0.6,
      hairDamping: 0.5,
      eyeJellyIntensity: 0.5,
      clothIntensity: 0.5,
      earBounce: 0.5,
      bustIntensity: 0.5,
      bustSoftness: 0.5,
      breathEnabled: true,
      breathSpeed: 1,
      breathAmp: 0.25,
      autoBlink: true,
      blinkInterval: 4,
      ledPulse: false,
    },
  };
}

test('round-trip: serialize then parse preserves all fields', () => {
  const preset = makePreset();
  const parsed = parsePreset(serializePreset(preset));
  assert.deepEqual(parsed, preset);
});

test('version 1 look files preserve manual overrides of expression-controlled layers', async () => {
  const current = makePreset();
  const expressionVisibility = { hair_01: true };
  const { nextBase, nextOverrides } = computePartVisibilityPatch({
    partStates: current.partStates, entries: { hair_01: false }, expressionVisibility, exprPartOverrides: {},
  });
  const saved = { ...current, partStates: nextBase, exprPartOverrides: nextOverrides };
  const file = new File([serializePreset(saved)], 'look.json', { type: 'application/json' });
  const text = await file.text();
  assert.deepEqual(JSON.parse(text), { version: 1, preset: saved });
  const apply = (look) => {
    const { preset } = fitLookToRig(look, current, PARAM_DEFINITIONS);
    return resolveEffectivePartVisibility({
      rigDefaults: { hair_01: true }, baseVisibility: { hair_01: preset.partStates.hair_01.visible },
      expressionVisibility, exprPartOverrides: preset.exprPartOverrides,
    }).hair_01;
  };
  assert.equal(apply(parsePreset(text)), false);
  assert.equal(apply(parsePreset(JSON.stringify({ version: 1, preset: current }))), true);
  assert.throws(() => parsePreset(JSON.stringify({
    version: 1, preset: { ...saved, exprPartOverrides: { hair_01: 'off' } },
  })), /exprPartOverrides/);
});

test('parses a preset with null vowel and empty label falls back to Untitled', () => {
  const preset = { ...makePreset(), activeVowelId: null, label: '   ' };
  const parsed = parsePreset(serializePreset(preset));
  assert.equal(parsed.activeVowelId, null);
  assert.equal(parsed.label, 'Untitled');
});

test('rejects non-string input and invalid JSON', () => {
  assert.throws(() => parsePreset(null), /must be text/);
  assert.throws(() => parsePreset('{ not json'), /not valid JSON/);
  assert.throws(() => parsePreset('[]'), /root must be an object/);
});

test('rejects wrong or missing version', () => {
  const json = JSON.parse(serializePreset(makePreset()));
  json.version = 999;
  assert.throws(() => parsePreset(JSON.stringify(json)), /Unsupported preset version/);
  delete json.version;
  assert.throws(() => parsePreset(JSON.stringify(json)), /Unsupported preset version/);
});

test('rejects malformed preset payload and fields', () => {
  const json = JSON.parse(serializePreset(makePreset()));
  delete json.preset;
  assert.throws(() => parsePreset(JSON.stringify(json)), /payload is missing/);

  json.preset = makePreset();
  json.preset.params = null;
  assert.throws(() => parsePreset(JSON.stringify(json)), /params must be an object/);

  json.preset = makePreset();
  json.preset.partStates['x'] = { visible: 'yes', opacity: 1 };
  assert.throws(() => parsePreset(JSON.stringify(json)), /visible must be a boolean/);

  json.preset = makePreset();
  json.preset.activeVowelId = 'XX';
  assert.throws(() => parsePreset(JSON.stringify(json)), /activeVowelId/);
});

test('rejects NaN / Infinity and clamps numeric ranges', () => {
  const json = JSON.parse(serializePreset(makePreset()));
  json.preset.params.ParamAngleX = null; // JSON turns Infinity/NaN into null
  assert.throws(() => parsePreset(JSON.stringify(json)), /finite number/);

  json.preset = makePreset();
  json.preset.params.ParamAngleX = 99999;
  json.preset.partStates['hair_01'].opacity = 5;
  const parsed = parsePreset(JSON.stringify(json));
  assert.equal(parsed.params.ParamAngleX, 1000);
  assert.equal(parsed.partStates['hair_01'].opacity, 1);
});

test('rejects oversized files', () => {
  assert.throws(() => parsePreset('x'.repeat(MAX_LOOK_BYTES + 1)), /too large/);
});

test('cross-character import only updates common layers and supported parameters within rig limits', () => {
  const current = makePreset();
  const incoming = {
    ...makePreset(),
    params: { ParamAngleX: -130, ParamEyeLOpen: 2, unknown: 100 },
    exprPartOverrides: { hair_01: false, hat: true },
    partStates: { hair_01: { visible: false, opacity: 0.4 }, hat: { visible: true, opacity: 1 } },
  };
  const { preset, adapted } = fitLookToRig(incoming, current, PARAM_DEFINITIONS);
  assert.equal(adapted, true);
  assert.deepEqual(preset.params, { ParamAngleX: -30, ParamEyeLOpen: 1.25, ParamMouthOpenY: 0 });
  assert.deepEqual(preset.exprPartOverrides, { hair_01: false });
  assert.deepEqual(preset.partStates, { hair_01: incoming.partStates.hair_01, cat_ear_l: current.partStates.cat_ear_l });
  assert.deepEqual(current, makePreset());
  assert.equal(fitLookToRig(current, current, PARAM_DEFINITIONS).adapted, false);
});

test('an import keeps manual visibility on a target-only layer for the current expression', () => {
  const look = makePreset();
  const current = {
    ...look,
    partStates: {
      ...look.partStates,
      pin: { visible: false, opacity: 0.7 },
      ribbon: { visible: false, opacity: 1 },
    },
    exprPartOverrides: { pin: false },
  };
  const fitted = fitLookToRig(look, current, PARAM_DEFINITIONS);
  assert.equal(fitted.changed, false);
  assert.deepEqual(fitted.preset.exprPartOverrides, { pin: false });
  const { pin, ribbon } = resolveEffectivePartVisibility({
    rigDefaults: { pin: false, ribbon: false }, baseVisibility: {},
    expressionVisibility: { pin: true, ribbon: true },
    exprPartOverrides: fitted.preset.exprPartOverrides,
  });
  assert.equal(pin, false);
  assert.equal(ribbon, true);
  const other = fitLookToRig({ ...look, activeExpressionId: 'default' }, current, PARAM_DEFINITIONS);
  assert.deepEqual(other.preset.exprPartOverrides, {});
});

test('only effective changes in fitted looks count as edits, irrespective of file labels and field order', () => {
  const current = makePreset();
  const changed = (patch) => fitLookToRig({ ...current, ...patch }, current, PARAM_DEFINITIONS).changed;
  assert.equal(changed({
    label: 'Renamed', params: { ...current.params, unsupported: 42 },
    partStates: { cat_ear_l: { opacity: 0.5, visible: false }, hair_01: { opacity: 1, visible: true } },
    exprPartOverrides: { missing: true },
  }), false);
  assert.equal(changed({ activeExpressionId: 'default' }), true);
  assert.equal(changed({ activeVowelId: null }), true);
  assert.equal(changed({ params: { ParamAngleX: 3 } }), true);
  assert.equal(changed({ physicsConfig: { ...current.physicsConfig, enabled: false } }), true);
  assert.equal(changed({ partStates: { hair_01: { visible: true, opacity: 0.4 } } }), true);
  assert.equal(changed({ exprPartOverrides: { cat_ear_l: false } }), true);
  const overridden = { ...current, exprPartOverrides: { cat_ear_l: false } };
  assert.equal(fitLookToRig(current, overridden, PARAM_DEFINITIONS).changed, true);
});
