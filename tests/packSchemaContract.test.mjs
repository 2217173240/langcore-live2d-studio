import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRigManifest } from 'banana-live2d-player';
import { parseStudioRig } from '../src/characters/studioRig.ts';
import {
  formatExpressionLabel,
  listExpressionPresets,
  resolveExpressionPreset,
} from '../src/characters/expressions.ts';

function createSyntheticRig() {
  return {
    schema: 2,
    modelName: 'Synthetic Contract Rig',
    version: '1.0.0',
    canvasWidth: 1024,
    canvasHeight: 1536,
    headPivot: [512, 540],
    neckPivot: [512, 590],
    eyeLCenter: [576, 448],
    eyeRCenter: [448, 448],
    mouthCenter: [512, 520],
    parts: [
      {
        id: 'cat_ear_R',
        name: 'Right Ear',
        nameZh: '右耳',
        group: 'accessory',
        src: './parts/cat_ear_R.png',
        zIndex: 50,
        pivot: [440, 260],
        bounds: { x: 380, y: 200, w: 120, h: 120 },
        meshCols: 4,
        meshRows: 4,
        visible: true,
        opacity: 1,
      },
    ],
  };
}

test('Studio presets enable undeclared ear glow and respect an explicit opt-out', () => {
  const raw = createSyntheticRig();
  assert.equal(parseStudioRig(raw, { id: 'synthetic' }).capabilities.ledGlow, true);
  raw.parts[0].ledGlow = false;
  assert.equal(parseStudioRig(raw, { id: 'synthetic' }).capabilities.ledGlow, false);
});

test('mutating rig.json ledGlow or faceTurn updates contentHash and capabilities', () => {
  const base = parseRigManifest(createSyntheticRig(), 'synthetic');
  assert.equal(base.capabilities.ledGlow, false);

  const glowingRig = createSyntheticRig();
  glowingRig.parts[0].ledGlow = true;
  const glowing = parseRigManifest(glowingRig, 'synthetic');
  assert.equal(glowing.capabilities.ledGlow, true);
  assert.notEqual(glowing.contentHash, base.contentHash);

  const turnedRig = createSyntheticRig();
  turnedRig.faceTurn = { chinHeight: 1.0 };
  const turned = parseRigManifest(turnedRig, 'synthetic');
  assert.notEqual(turned.contentHash, base.contentHash);
});

test('pack expressions retain built-in hotkey slots, append new presets and localize labels', () => {
  const builtIn = listExpressionPresets(null);

  const syntheticPack = {
    expressions: [
      { id: 'happy', name: 'Wide smile', nameZh: '笑脸', params: { ParamMouthForm: 0.85 } },
      {
        id: 'pack_wink_peace',
        name: 'Wink + Peace',
        nameZh: '招牌 Wink',
        accent: '#F472B6',
        description: 'Synthetic pack expression',
        params: { ParamEyeROpen: 0, ParamMouthOpenY: 0.7 },
        partVisibility: { arm_R: false, hand_R_peace: true },
        keywords: 'wink peace',
      },
    ],
  };

  const combined = listExpressionPresets(syntheticPack);
  assert.deepEqual(combined.map(p => p.id), [...builtIn.map(p => p.id), 'pack_wink_peace']);
  assert.equal(resolveExpressionPreset('pack_wink_peace', syntheticPack)?.name, 'Wink + Peace');
  assert.equal(resolveExpressionPreset('pack_wink_peace', null), undefined);
  assert.equal(resolveExpressionPreset('happy', syntheticPack)?.name, 'Wide smile');
  assert.notEqual(resolveExpressionPreset('happy', null)?.name, 'Wide smile');

  const packExpr = resolveExpressionPreset('pack_wink_peace', syntheticPack);
  assert.equal(formatExpressionLabel(packExpr, 'en', {}), 'Wink + Peace');
  assert.equal(formatExpressionLabel(packExpr, 'zh-CN', {}), '招牌 Wink');
  assert.equal(formatExpressionLabel(packExpr, 'en', { pack_wink_peace: 'Custom' }), 'Custom');
});

test('expression gateway normalizes sparse pack expression params onto neutral defaults and resets pack-touched pose channels', () => {
  const syntheticPack = {
    expressions: [
      {
        id: 'pack_wink_tilt',
        name: 'Wink Tilt',
        nameZh: '歪头 Wink',
        accent: '#F472B6',
        description: 'Sparse wink expression with head roll',
        params: { ParamEyeROpen: 0, ParamMouthOpenY: 0.72, ParamAngleZ: 6.5 },
      },
    ],
  };

  const wink = resolveExpressionPreset('pack_wink_tilt', syntheticPack);
  assert.ok(wink);
  assert.equal(wink.params.ParamEyeLOpen, 1);
  assert.equal(wink.params.ParamEyeROpen, 0);
  assert.equal(wink.params.ParamMouthOpenY, 0.72);
  assert.equal(wink.params.ParamCheekPuff, 0);
  assert.equal(wink.params.ParamMouthPucker, 0);
  assert.equal(wink.params.ParamAngleZ, 6.5);

  const neutralForPack = resolveExpressionPreset('default', syntheticPack);
  assert.equal(neutralForPack?.params.ParamAngleZ, 0);
  const happyForPack = resolveExpressionPreset('happy', syntheticPack);
  assert.equal(happyForPack?.params.ParamAngleZ, 0);

  const plainNeutral = resolveExpressionPreset('default', null);
  assert.equal(plainNeutral?.params.ParamAngleZ, undefined);
});
