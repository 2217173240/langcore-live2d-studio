import test from 'node:test';
import assert from 'node:assert/strict';

import { createDefaultParams } from '../src/types/live2d.ts';
import {
  applyDemoMotionParams,
  applySandboxParamOverrides,
  applySpeechMouthOverride,
  createDefaultRenderOptions,
  fillHoloCardRenderOptions,
  HostRenderFrame,
  stepAgentDriverInto,
  stepCursorGazeInto,
  stepExpressionTarget,
  stepMobileSheetRenderOptions,
  stepPluginMotionInto,
  stepStudioUiSyncState,
} from '../src/hooks/renderLoopCore.ts';
import { applyPetRemoteLiveFrame } from '../src/bridge/petPlayback.ts';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';

test('Studio TTS wins over agent and plugin mouths without suppressing their pose or leaking into the next frame', () => {
  const frame = new HostRenderFrame();
  const driver = new AgentDriverEngine({ role: 'studio' });
  driver.handleRawServerMessage(JSON.stringify({
    type: 'perform', mode: 'interrupt', payload: { track: 'gesture', durationSec: 10,
      keyframes: [{ t: 0, params: { ParamAngleX: 13, ParamMouthOpenY: 0.2 } }] },
  }));
  const working = createDefaultParams();
  const manual = Object.freeze({ ...working, ParamMouthPress: 0.7 });
  const plugins = new Map([['pose', { ParamEyeLOpen: 0.4, ParamMouthOpenY: 1, ParamMouthPucker: 1 }]]);
  frame.begin(working, manual, 0, 0.016, [], false, false);
  frame.studioFrame({ open: 0.6, form: 0.2, funnel: 0.3, pucker: 0.1 }, null, plugins, 0.016);
  assert.equal(stepAgentDriverInto(working, driver, 0.016, frame), true);
  assert.equal(working.ParamAngleX, 13);
  assert.equal(working.ParamEyeLOpen, 0.4);
  assert.equal(working.ParamMouthOpenY, 0.6);
  assert.equal(working.ParamMouthPucker, 0.1);
  assert.equal(working.ParamMouthPress, 0);
  plugins.clear();
  frame.begin(working, manual, 16, 0.016, [], false, false);
  frame.studioFrame(null, null, plugins, 0.016);
  assert.equal(stepAgentDriverInto(working, driver, 0.016, frame), false);
  assert.equal(working.ParamMouthOpenY, 0.2);
  assert.equal(working.ParamMouthPucker, 0);
  driver.dispose();
});

test('takeover releases the mouth immediately and eases the cheek back to the saved pose', () => {
  const frame = new HostRenderFrame();
  const manual = Object.freeze({ ...createDefaultParams(), ParamCheek: 0.12 });
  const working = createDefaultParams();
  const presets = [{ id: 'default', params: {} }, { id: 'smile', params: { ParamCheek: 0.8, ParamMouthOpenY: 0.7 } }];
  frame.begin(working, manual, 11000, 11, presets, true, false);
  stepAgentDriverInto(working, null, 11, frame);
  assert.ok(working.ParamCheek > 0.7);
  assert.ok(working.ParamMouthOpenY > 0.6);
  assert.equal(manual.ParamCheek, 0.12);
  for (let i = 1; i <= 60; i++) {
    const before = working.ParamCheek;
    frame.begin(working, manual, 11000 + i * 16, 0.016, presets, true, i === 1);
    stepAgentDriverInto(working, null, 0.016, frame);
    assert.equal(working.ParamMouthOpenY, manual.ParamMouthOpenY);
    assert.ok(working.ParamCheek >= manual.ParamCheek && working.ParamCheek <= before);
    if (before > manual.ParamCheek) assert.ok(before - working.ParamCheek > 0 && before - working.ParamCheek < 0.08);
  }
  assert.deepEqual(working, manual);
});

test('stepExpressionTarget exponentially blends targeted keys and snaps once settled', () => {
  const manual = createDefaultParams();
  manual.ParamAngleX = 12;
  const target = {
    ParamMouthForm: 1.0,
    ParamCheek: 0.8,
    ParamEyeLOpen: undefined,
  };

  const settledEarly = stepExpressionTarget(manual, target, 1 / 60);
  assert.equal(settledEarly, false);
  assert.ok(manual.ParamMouthForm > 0 && manual.ParamMouthForm < 1);
  assert.ok(manual.ParamCheek > 0 && manual.ParamCheek < 0.8);
  // Untargeted channels remain untouched
  assert.equal(manual.ParamAngleX, 12);

  let settled = false;
  for (let i = 0; i < 60 && !settled; i++) {
    settled = stepExpressionTarget(manual, target, 1 / 60);
  }
  assert.equal(settled, true);
  assert.equal(manual.ParamMouthForm, 1.0);
  assert.equal(manual.ParamCheek, 0.8);
  assert.equal(manual.ParamAngleX, 12);
});

test('demo speech opens the mouth five times per second and preserves stronger manual input', () => {
  const manual = createDefaultParams();
  manual.ParamMouthOpenY = 0.9;
  manual.ParamMouthFunnel = 0.7;
  const openings = [];
  const turns = [];
  // Sample one second in the speaking portion of the demo, starting with a closed mouth.
  for (let ms = 1150; ms <= 2150; ms += 10) {
    const neutral = createDefaultParams();
    applyDemoMotionParams(neutral, ms);
    openings.push(neutral.ParamMouthOpenY);
    turns.push(neutral.ParamAngleX);
    applyDemoMotionParams(manual, ms);
    assert.equal(manual.ParamMouthOpenY, 0.9);
    assert.equal(manual.ParamMouthFunnel, 0.7);
  }
  const peaks = openings.filter((value, i) => value > openings[i - 1] && value >= openings[i + 1]);
  assert.equal(peaks.length, 5);
  assert.ok(peaks.every(value => value > 0.5));
  assert.ok(Math.min(...openings) < 0.01);
  assert.ok(Math.max(...turns) - Math.min(...turns) > 1);
});

test('stepCursorGazeInto updates smoothers in-place and respects eyesOnly', () => {
  const working = createDefaultParams();
  const eyeSmooth = { x: 0, y: 0 };
  const headSmooth = { x: 0, y: 0 };

  stepCursorGazeInto(
    working,
    {
      cursorTarget: { x: 1, y: 0.5 },
      pointerClient: null,
      eyeAnchor: null,
      eyesOnly: true,
    },
    eyeSmooth,
    headSmooth,
    0.05
  );

  assert.ok(working.ParamEyeBallX > 0.2);
  assert.equal(working.ParamAngleX, 0);
  assert.equal(working.ParamBodyAngleX, 0);

  // With eyesOnly false, head and body follow cursor target
  stepCursorGazeInto(
    working,
    {
      cursorTarget: { x: 1, y: 0.5 },
      pointerClient: null,
      eyeAnchor: null,
      eyesOnly: false,
    },
    eyeSmooth,
    headSmooth,
    0.05
  );
  assert.ok(working.ParamAngleX > 1);
  assert.ok(working.ParamBodyAngleX > 0.5);
});

test('applySpeechMouthOverride writes viseme channels and clears fine mouth params', () => {
  const working = createDefaultParams();
  working.ParamMouthTongueOut = 0.8;
  working.ParamMouthPress = 0.6;
  working.ParamMouthShrug = 0.5;
  working.ParamMouthUpperUp = 0.4;
  working.ParamMouthLowerDown = 0.3;

  applySpeechMouthOverride(working, { open: 0.75, form: -0.2, funnel: 0.4, pucker: 0.15 });

  assert.equal(working.ParamMouthOpenY, 0.75);
  assert.equal(working.ParamMouthForm, -0.2);
  assert.equal(working.ParamMouthFunnel, 0.4);
  assert.equal(working.ParamMouthPucker, 0.15);
  assert.equal(working.ParamMouthTongueOut, 0);
  assert.equal(working.ParamMouthPress, 0);
  assert.equal(working.ParamMouthShrug, 0);
  assert.equal(working.ParamMouthUpperUp, 0);
  assert.equal(working.ParamMouthLowerDown, 0);
});

test('applyPetRemoteLiveFrame enforces 250ms TTL and mouthOnly parameter mask', () => {
  const working = createDefaultParams();
  working.ParamAngleX = 14;

  // Expired frame (> 250ms) is ignored
  const appliedExpired = applyPetRemoteLiveFrame(
    working,
    { ts: 1000, mouthOnly: false, params: { ParamAngleX: -10, ParamMouthOpenY: 0.9 } },
    1251
  );
  assert.equal(appliedExpired, false);
  assert.equal(working.ParamAngleX, 14);
  assert.equal(working.ParamMouthOpenY, 0);

  // Fresh mouthOnly frame overwrites only numeric mouth channels and leaves head angle intact
  const appliedMouth = applyPetRemoteLiveFrame(
    working,
    {
      ts: 1100,
      mouthOnly: true,
      params: {
        ParamAngleX: -20,
        ParamMouthOpenY: 0.8,
        ParamMouthPucker: 0.35,
        ParamMouthForm: undefined,
      },
    },
    1350
  );
  assert.equal(appliedMouth, true);
  assert.equal(working.ParamAngleX, 14);
  assert.equal(working.ParamMouthOpenY, 0.8);
  assert.equal(working.ParamMouthPucker, 0.35);

  // Fresh full frame overwrites non-mouth params too
  const appliedFull = applyPetRemoteLiveFrame(
    working,
    { ts: 1300, mouthOnly: false, params: { ParamAngleX: -15 } },
    1350
  );
  assert.equal(appliedFull, true);
  assert.equal(working.ParamAngleX, -15);
});

test('stepPluginMotionInto handles one-shot completion and looping, and applySandboxParamOverrides layers patches', () => {
  const working = createDefaultParams();
  const oneShot = {
    key: 'wave',
    keyframes: [
      { t: 0, params: { ParamArmL: 0 } },
      { t: 1, params: { ParamArmL: 1 } },
    ],
    durationSec: 1,
    loop: false,
    elapsed: 0,
  };

  assert.equal(stepPluginMotionInto(working, oneShot, 0.5), false);
  assert.ok(Math.abs(working.ParamArmL - 0.5) < 1e-6);

  assert.equal(stepPluginMotionInto(working, oneShot, 0.5), true);
  assert.ok(Math.abs(working.ParamArmL - 1.0) < 1e-6);

  const looping = { ...oneShot, loop: true, elapsed: 0.75 };
  assert.equal(stepPluginMotionInto(working, looping, 0.5), false);
  assert.ok(working.ParamArmL > 0 && working.ParamArmL < 0.5);

  const overrides = new Map([
    ['plugin-a', { ParamCheek: 0.4, ParamAngleZ: 6 }],
    ['plugin-b', { ParamAngleZ: -4 }],
  ]);
  applySandboxParamOverrides(working, overrides);
  assert.equal(working.ParamCheek, 0.4);
  assert.equal(working.ParamAngleZ, -4);
});

test('stepStudioUiSyncState throttles live params to 0.066s while immediately emitting face detection edges', () => {
  const state = { accum: 0, lastDetected: false, hadLiveTelemetry: false };
  const action = { syncLiveParams: false, telemetryAction: 'none' };
  const detectedTel = {
    active: true,
    fps: 30,
    faceDetected: true,
    confidence: 0.9,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    jawOpen: 0,
    eyeBlinkL: 0,
    eyeBlinkR: 0,
  };

  // Immediate emit on faceDetected false -> true without triggering liveParam sync yet
  stepStudioUiSyncState(state, 0.016, detectedTel, action);
  assert.equal(action.syncLiveParams, false);
  assert.equal(action.telemetryAction, 'set');

  // Quiet frame before 0.066s threshold emits nothing
  stepStudioUiSyncState(state, 0.016, detectedTel, action);
  assert.equal(action.syncLiveParams, false);
  assert.equal(action.telemetryAction, 'none');

  // Crossing 0.066s triggers both liveParam sync and telemetry refresh
  stepStudioUiSyncState(state, 0.04, detectedTel, action);
  assert.equal(action.syncLiveParams, true);
  assert.equal(action.telemetryAction, 'set');

  stepStudioUiSyncState(state, 0.016, { ...detectedTel, faceDetected: false }, action);
  assert.equal(action.syncLiveParams, false);
  assert.equal(action.telemetryAction, 'set');

  // Dropping telemetry to null emits 'clear' once, then stays 'none'
  stepStudioUiSyncState(state, 0.016, null, action);
  assert.equal(action.telemetryAction, 'clear');

  stepStudioUiSyncState(state, 0.016, null, action);
  assert.equal(action.telemetryAction, 'none');
});

test('stepMobileSheetRenderOptions and fillHoloCardRenderOptions reuse scratch buffers without leaking stale optional fields', () => {
  const scratch = createDefaultRenderOptions('studio');
  const baseWithOptionals = {
    ...createDefaultRenderOptions('md3'),
    timeSec: 12.5,
    backgroundColorId: 'mint',
    backgroundImageUrl: 'blob:bg',
    zoom: 1.2,
    panX: 0.1,
    panY: 0.05,
  };
  const sheetOffset = { panY: 0 };

  // Closed & settled returns baseOpts directly (zero copy)
  const settled = stepMobileSheetRenderOptions(
    baseWithOptionals,
    false,
    0,
    sheetOffset,
    0.016,
    scratch
  );
  assert.equal(settled, baseWithOptionals);

  // Open sheet fills scratch with smoothed panY offset and copies optional fields including timeSec
  const openOpts = stepMobileSheetRenderOptions(
    baseWithOptionals,
    true,
    0.1,
    sheetOffset,
    0.05,
    scratch
  );
  assert.equal(openOpts, scratch);
  assert.ok(openOpts.panY > baseWithOptionals.panY);
  assert.equal(openOpts.zoom, baseWithOptionals.zoom);
  assert.equal(openOpts.backgroundColorId, 'mint');
  assert.equal(openOpts.timeSec, 12.5);

  // Next frame with omitted optional fields clears stale values on scratch
  const plainBase = createDefaultRenderOptions('dark');
  const openPlain = stepMobileSheetRenderOptions(plainBase, true, 0.1, sheetOffset, 0.05, scratch);
  assert.equal(openPlain, scratch);
  assert.equal(openPlain.backgroundColorId, undefined);
  assert.equal(openPlain.timeSec, undefined);
  assert.equal(openPlain.backgroundImageUrl, undefined);

  // Holo Card framing overrides background/zoom/pan in-place while preserving wireframe/head9Axis/timeSec
  const holoScratch = createDefaultRenderOptions('transparent');
  const cardOpts = fillHoloCardRenderOptions(
    { ...baseWithOptionals, showMeshWireframe: true, head9AxisEnabled: false },
    holoScratch
  );
  assert.equal(cardOpts, holoScratch);
  assert.equal(cardOpts.backgroundStyle, 'transparent');
  assert.equal(cardOpts.zoom, 0.94);
  assert.equal(cardOpts.panX, 0);
  assert.equal(cardOpts.panY, 0);
  assert.equal(cardOpts.showMeshWireframe, true);
  assert.equal(cardOpts.head9AxisEnabled, false);
  assert.equal(cardOpts.timeSec, 12.5);
});
