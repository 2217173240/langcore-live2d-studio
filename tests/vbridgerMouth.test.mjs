import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseRigManifest } from 'banana-live2d-player';
import { setTimeout as wait } from 'node:timers/promises';
import { buildVisemeTimeline } from 'banana-live2d-player/lipsync';
import { fineMouthFromTracking } from 'banana-live2d-player/tracking';
import {
  createDefaultParams,
  EXPRESSION_PRESETS,
  VOWEL_PRESETS,
} from '../src/types/live2d.ts';
import { mirrorParams } from '../src/stage/castCore.ts';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { buildRiggingPrompt } from '../src/export/cubismRiggingPrompt.ts';

test('webcam suppresses jaw and pucker leakage while iPhone keeps independent lip controls', () => {
  const lips = {
    mouthPressLeft: 0.6, mouthPressRight: 0.6, mouthRollUpper: 0.5, mouthRollLower: 0.5,
    mouthShrugLower: 0.65,
  };
  for (const source of ['iphone', 'webcam']) {
    const zero = fineMouthFromTracking({}, source, 1, 1);
    assert.equal(zero.mouthPress, 0);
    assert.equal(zero.mouthShrug, 0);
    assert.equal(zero.mouthUpperUp, 0);
    assert.equal(zero.mouthLowerDown, 0);
    assert.equal(zero.noseSneer, 0);

    const base = fineMouthFromTracking(lips, source, 1, 1);
    const open = fineMouthFromTracking({ ...lips, jawOpen: 0.9 }, source, 1, 1);
    const pucker = fineMouthFromTracking({ ...lips, mouthPucker: 0.9 }, source, 1, 1);
    assert.ok(base.mouthPress > 0 && base.mouthPress <= 1);
    assert.ok(base.mouthShrug > 0 && base.mouthShrug <= 1);
    if (source === 'iphone') {
      assert.equal(open.mouthPress, base.mouthPress);
      assert.equal(pucker.mouthShrug, base.mouthShrug);
    } else {
      assert.ok(open.mouthPress < base.mouthPress);
      assert.ok(pucker.mouthShrug < base.mouthShrug);
    }
  }
});

test('defaults, vowel/expression presets, and mirrorParams handle the 5 fine mouth/nose parameters coherently', () => {
  const defaults = createDefaultParams();
  assert.equal(defaults.ParamMouthPress, 0);
  assert.equal(defaults.ParamMouthShrug, 0);
  assert.equal(defaults.ParamMouthUpperUp, 0);
  assert.equal(defaults.ParamMouthLowerDown, 0);
  assert.equal(defaults.ParamNoseSneer, 0);

  for (const vowel of VOWEL_PRESETS) {
    assert.equal(vowel.params.ParamMouthPress, 0, `vowel ${vowel.id} should reset ParamMouthPress`);
    assert.equal(vowel.params.ParamMouthShrug, 0, `vowel ${vowel.id} should reset ParamMouthShrug`);
    assert.equal(vowel.params.ParamMouthUpperUp, 0, `vowel ${vowel.id} should reset ParamMouthUpperUp`);
    assert.equal(vowel.params.ParamMouthLowerDown, 0, `vowel ${vowel.id} should reset ParamMouthLowerDown`);
  }

  for (const expr of EXPRESSION_PRESETS) {
    assert.equal(expr.params.ParamMouthPress, 0, `expression ${expr.id} should reset ParamMouthPress`);
    assert.equal(expr.params.ParamMouthShrug, 0, `expression ${expr.id} should reset ParamMouthShrug`);
    assert.equal(expr.params.ParamMouthUpperUp, 0, `expression ${expr.id} should reset ParamMouthUpperUp`);
    assert.equal(expr.params.ParamMouthLowerDown, 0, `expression ${expr.id} should reset ParamMouthLowerDown`);
    assert.equal(expr.params.ParamNoseSneer, 0, `expression ${expr.id} should reset ParamNoseSneer`);
  }

  const src = createDefaultParams();
  src.ParamMouthPress = 0.6;
  src.ParamMouthShrug = 0.5;
  src.ParamMouthUpperUp = 0.7;
  src.ParamMouthLowerDown = 0.4;
  src.ParamNoseSneer = 0.8;
  src.ParamMouthX = 0.35;
  const mirrored = mirrorParams(src, createDefaultParams());
  assert.equal(mirrored.ParamMouthPress, 0.6);
  assert.equal(mirrored.ParamMouthShrug, 0.5);
  assert.equal(mirrored.ParamMouthUpperUp, 0.7);
  assert.equal(mirrored.ParamMouthLowerDown, 0.4);
  assert.equal(mirrored.ParamNoseSneer, 0.8);
  assert.equal(mirrored.ParamMouthX, -0.35);
});

test('AgentDriverEngine clears unkeyframed fine mouth params during speech lip-sync, preserves explicit keyframes, and blends out cleanly', async () => {
  const driver = new AgentDriverEngine({
    role: 'studio',
    getCanvas: () => null,
    getCapabilities: () => ({
      role: 'studio',
      characterId: 'langcore',
      availableCharacters: ['langcore'],
      expressions: ['default'],
      props: [],
      canRecord: false,
    }),
  });

  await driver.startClip({
    requestId: 'req-speech-fine',
    allowAudio: false,
    allowRecord: false,
    payload: {
      durationSec: 1.0,
      speech: { text: 'hello' },
      keyframes: [{ t: 0, params: { ParamMouthUpperUp: 0.72 } }],
    },
  });

  const working = createDefaultParams();
  working.ParamMouthPress = 0.85;
  working.ParamMouthShrug = 0.65;
  working.ParamMouthUpperUp = 0.2;
  working.ParamMouthLowerDown = 0.55;
  working.ParamNoseSneer = 0.7;

  assert.equal(driver.sample(working, 0.016), true);
  assert.equal(working.ParamMouthPress, 0);
  assert.equal(working.ParamMouthShrug, 0);
  assert.equal(working.ParamMouthLowerDown, 0);
  assert.equal(working.ParamMouthUpperUp, 0.72);
  assert.equal(working.ParamNoseSneer, 0.7);

  driver.interrupt('req-speech-fine');
  const postWorking = createDefaultParams();
  postWorking.ParamMouthPress = 0.8;
  postWorking.ParamMouthUpperUp = 0.0;
  assert.equal(driver.sample(postWorking, 0.05), true);
  assert.ok(
    postWorking.ParamMouthPress > 0 && postWorking.ParamMouthPress < 0.8,
    `expected smooth blend-out on ParamMouthPress, got ${postWorking.ParamMouthPress}`
  );
  assert.ok(
    postWorking.ParamMouthUpperUp > 0 && postWorking.ParamMouthUpperUp < 0.72,
    `expected smooth blend-out on ParamMouthUpperUp, got ${postWorking.ParamMouthUpperUp}`
  );

  driver.dispose();
});

test('manual rigging instructions cover fine controls and reference only available mouth layers', () => {
  for (const stem of ['langcore', 'seria', 'xiongmaoren']) {
    const folder = stem === 'langcore' ? 'model' : 'characters/' + stem;
    const path = new URL('../public/' + folder + '/rig.json', import.meta.url);
    if (stem !== 'langcore' && !existsSync(path)) continue;
    const rig = parseRigManifest(JSON.parse(readFileSync(path)), stem);
    const ids = new Set(rig.parts.map(p => p.id));
    for (const locale of ['zh-CN', 'en']) {
      const guide = buildRiggingPrompt({
        characterName: rig.modelName, stem, locale, scale: 1,
        canvas: { width: rig.canvasWidth, height: rig.canvasHeight },
        parts: rig.parts.map((part, order) => ({ ...part, order })),
        params: [], expressions: [],
      });
      assert.match(guide, /ParamMouthPress \/ Shrug \/ UpperUp \/ LowerDown/);
      assert.match(guide, /ParamNoseSneer/);
      const mentioned = new Set([...guide.matchAll(/`(mouth_[a-zA-Z0-9_]+)`/g)].map(m => m[1]));
      assert.deepEqual(mentioned, new Set([...ids].filter(id => id.startsWith('mouth_'))), stem + ':' + locale);
    }
  }
});

test('a resumed gesture releases the final vowel when its text has finished', async (t) => {
  const driver = new AgentDriverEngine({ role: 'studio' });
  t.after(() => driver.dispose());
  const speech = { text: '랑코어', rate: 2.5 };
  const timeline = await buildVisemeTimeline(speech.text, speech.rate);
  await driver.startClip({
    requestId: 'gesture',
    allowAudio: false,
    allowRecord: false,
    payload: { speech, keyframes: [{ t: 3, params: { ParamAngleX: 14 } }] },
  });

  const pose = createDefaultParams();
  driver.sample(pose, 0.1);
  assert.ok(pose.ParamMouthOpenY > 0.5);
  driver.setFrameLoopSuspended(true);
  await wait(timeline.totalMs + 20);
  driver.setFrameLoopSuspended(false);
  driver.sample(pose, 0.016);
  assert.equal(pose.ParamAngleX, 14);
  assert.equal(pose.ParamMouthOpenY, 0);
  assert.equal(pose.ParamMouthForm, 0.25);
  assert.equal(pose.ParamMouthFunnel, 0);
  assert.equal(pose.ParamMouthPucker, 0);
});
