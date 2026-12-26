import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  applySarLostPointerCapture,
  applySarPointerCancel,
  applySarPointerDown,
  applySarPointerLeave,
  applySarPointerMove,
  applySarPointerUp,
  buildEffectCoverConfig,
  canGenerateSarCovers,
  collectMissingEffectCovers,
  createSarPointerState,
  effectCoverSignature,
  resetSarPointerState,
  resolveSarKeyAction,
  runSarVideoExport,
  sameSarFrame,
  sarFrameInputs,
  settleSarSpring,
  shouldApplyInitialSarItem,
} from '../src/sarCard/sarCardInteraction.ts';
import { BUILTIN_EFFECTS } from '../src/sarCard/sarPresets.ts';

const restingSpring = (pose = {}) => ({
  yaw: 0, pitch: 0, pull: 0, px: 0, py: 0, scale: 1,
  vYaw: 0, vPitch: 0, vPull: 0, vPx: 0, vPy: 0, vScale: 0,
  ...pose,
});

test('settleSarSpring lands on the goal once at rest and leaves a moving spring alone', () => {
  const goal = { yaw: 13.4, pitch: -7.5, pull: 0.24, px: 0.022, py: -0.016, scale: 1.015 };

  // Every channel keeps the spring awake on its own, by distance or by speed (crossing the goal).
  for (const key of Object.keys(restingSpring())) {
    const s = restingSpring(goal);
    s[key] += 0.001;
    const before = { ...s };
    settleSarSpring(s, goal);
    assert.deepEqual(s, before, `${key} must keep the spring moving`);
  }

  const near = restingSpring({ ...goal, yaw: goal.yaw + 1e-6, vPull: -1e-6 });
  settleSarSpring(near, goal);
  assert.deepEqual(near, restingSpring(goal));
});

test('sameSarFrame repeats only for identical inputs', () => {
  const cfg = { holo: 100 };
  const effect = BUILTIN_EFFECTS[0];
  const pose = restingSpring({ yaw: 3 });
  const drawn = sarFrameInputs(0.25, pose, 0, cfg, effect);

  assert.equal(sameSarFrame(null, drawn), false, 'changed card art always redraws');
  assert.equal(sameSarFrame(drawn, sarFrameInputs(0.25, { ...pose }, 0, cfg, effect)), true);

  // The loop mutates one spring object in place, so the drawn inputs must not alias it.
  for (const key of ['yaw', 'pitch', 'pull', 'px', 'py', 'scale']) {
    const value = pose[key];
    pose[key] += 0.01;
    assert.equal(sameSarFrame(drawn, sarFrameInputs(0.25, pose, 0, cfg, effect)), false, key);
    pose[key] = value;
  }
  assert.equal(sameSarFrame(drawn, sarFrameInputs(0.26, pose, 0, cfg, effect)), false, 'progress');
  assert.equal(sameSarFrame(drawn, sarFrameInputs(0.25, pose, 0.5, cfg, effect)), false, 'wink');
  assert.equal(sameSarFrame(drawn, sarFrameInputs(0.25, pose, 0, { ...cfg }, effect)), false, 'settings');
  assert.equal(sameSarFrame(drawn, sarFrameInputs(0.25, pose, 0, cfg, { ...effect })), false, 'effect');
});

test('pointercancel, lostpointercapture, and resetSarPointerState clear stuck drag state while normal mouse up preserves hover', () => {
  const state = createSarPointerState();

  // Non-primary mouse clicks (e.g. right-click context menu) must not enter drag mode.
  assert.equal(applySarPointerDown(state, 5, 100, 120, 900, 'mouse', 2), false);
  assert.equal(state.dragging, false);

  assert.equal(applySarPointerDown(state, 7, 100, 120, 1000, 'mouse', 0), true);
  assert.equal(state.dragging, true);
  assert.equal(state.hovering, true);
  assert.equal(state.pointerId, 7);

  // Secondary pointer does not hijack or cancel active drag.
  assert.equal(applySarPointerDown(state, 9, 200, 220, 1010), false);
  assert.equal(applySarPointerMove(state, 9, 'touch'), false);
  assert.equal(applySarPointerCancel(state, 9), false);
  assert.equal(state.dragging, true);

  // pointercancel on active pointer clears drag + hover completely.
  assert.equal(applySarPointerCancel(state, 7), true);
  assert.equal(state.dragging, false);
  assert.equal(state.hovering, false);
  assert.equal(state.pointerId, null);
  assert.equal(state.down, null);

  // lostpointercapture while dragging also recovers.
  applySarPointerDown(state, 11, 50, 50, 2000);
  assert.equal(applySarLostPointerCapture(state, 11), true);
  assert.equal(state.dragging, false);
  assert.equal(state.hovering, false);

  // window blur reset clears active drag + hover unconditionally.
  applySarPointerDown(state, 14, 40, 40, 2500);
  resetSarPointerState(state);
  assert.equal(state.dragging, false);
  assert.equal(state.hovering, false);
  assert.equal(state.pointerId, null);

  // Quick mouse tap keeps hovering until pointerleave, and subsequent lostpointercapture is a no-op.
  applySarPointerDown(state, 12, 80, 90, 3000);
  const up = applySarPointerUp(state, 12, 'mouse', 82, 91, 3100);
  assert.deepEqual(up, { handled: true, isTap: true });
  assert.equal(state.dragging, false);
  assert.equal(state.hovering, true);
  assert.equal(applySarLostPointerCapture(state, 12), false);
  assert.equal(state.hovering, true);
  applySarPointerLeave(state);
  assert.equal(state.hovering, false);

  // Touch up clears hovering immediately.
  applySarPointerDown(state, 13, 10, 10, 4000);
  const touchUp = applySarPointerUp(state, 13, 'touch', 60, 60, 4500);
  assert.deepEqual(touchUp, { handled: true, isTap: false });
  assert.equal(state.hovering, false);
});

test('SAR shortcuts respect editing, repeat, modal and busy states', () => {
  const escape = {
    key: 'Escape', code: 'Escape', busy: false, hasVideo: false,
    hasPanel: false, isClean: false, isStageKeyTarget: true,
  };
  const space = { ...escape, key: ' ', code: 'Space' };
  for (const key of [escape, space]) {
    for (const patch of [{ isComposing: true }, { keyCode: 229 }, { hasNestedDialog: true, busy: true }]) {
      assert.equal(resolveSarKeyAction({ ...key, ...patch }), 'ignore');
    }
    for (const patch of [{ busy: true }, { repeat: true }]) {
      assert.equal(resolveSarKeyAction({ ...key, ...patch }), 'block');
    }
  }

  const drawer = { ...escape, hasNarrowLibrary: true };
  const editor = { ...drawer, hasPanel: true };
  const clean = { ...editor, isClean: true };
  assert.equal(resolveSarKeyAction({ ...clean, hasVideo: true }), 'close-video');
  assert.equal(resolveSarKeyAction(clean), 'exit-clean');
  assert.equal(resolveSarKeyAction(editor), 'cancel-panel');
  assert.equal(resolveSarKeyAction(drawer), 'close-library');
  assert.equal(resolveSarKeyAction(escape), 'close-stage');

  assert.equal(resolveSarKeyAction(space), 'toggle-play');
  assert.equal(resolveSarKeyAction({ ...space, hasModifier: true }), 'ignore');
  assert.equal(resolveSarKeyAction({ ...space, hasVideo: true }), 'block');
  assert.equal(resolveSarKeyAction({ ...space, isStageKeyTarget: false }), 'ignore');
});

test('shouldApplyInitialSarItem runs once per openItemId so remoteItems updates do not overwrite edits', () => {
  assert.equal(shouldApplyInitialSarItem({ ready: false, openItemId: 'a', appliedItemId: null }), false);
  assert.equal(shouldApplyInitialSarItem({ ready: true, openItemId: undefined, appliedItemId: null }), false);
  assert.equal(shouldApplyInitialSarItem({ ready: true, openItemId: 'a', appliedItemId: null }), true);
  assert.equal(shouldApplyInitialSarItem({ ready: true, openItemId: 'a', appliedItemId: 'a' }), false);
  assert.equal(shouldApplyInitialSarItem({ ready: true, openItemId: 'b', appliedItemId: 'a' }), true);
});

test('SAR reports a failed encoder import once and unlocks even when already cancelled', async () => {
  for (const cancelled of [false, true]) {
    const busy = [];
    const errors = [];
    let finished = 0;
    const outcome = await runSarVideoExport({
      isAborted: () => cancelled,
      labels: { preparing: 'start', rendering: String, muxing: 'finish' },
      startSession: () => import('./unavailable-encoder.mjs'),
      renderFrame: () => assert.fail('render without an encoder'),
      createObjectUrl: () => assert.fail('created a broken video URL'),
      onBusy: label => busy.push(label),
      onComplete: () => assert.fail('preview without a video'),
      onError: error => errors.push(error.code),
      onFinally: () => finished++,
    });
    assert.equal(outcome, cancelled ? 'aborted' : 'failed');
    assert.deepEqual(busy, cancelled ? [] : ['start']);
    assert.deepEqual(errors, cancelled ? [] : ['ERR_MODULE_NOT_FOUND']);
    assert.equal(finished, 1);
  }
});

test('buildEffectCoverConfig preserves non-gain defaults and applies clamped per-effect gains', () => {
  const base = { back: 0, angle: 14, motion: 80, speed: 100, holo: 100, glass: 100, sand: 100, depth: 100 };
  const custom = buildEffectCoverConfig(base, { holo: 0, glass: 165, sand: 200, depth: 35 });

  assert.deepEqual(custom, {
    back: 0,
    angle: 14,
    motion: 80,
    speed: 100,
    holo: 0,
    glass: 165,
    sand: 200,
    depth: 35,
  });
  // Base object is never mutated.
  assert.equal(base.holo, 100);

  // Out-of-range and non-finite gains clamp or fall back safely.
  const sanitized = buildEffectCoverConfig(base, {
    holo: -25,
    glass: 999,
    sand: Number.NaN,
    depth: Number.POSITIVE_INFINITY,
  });
  assert.deepEqual(
    { holo: sanitized.holo, glass: sanitized.glass, sand: sanitized.sand, depth: sanitized.depth },
    { holo: 0, glass: 200, sand: 100, depth: 100 }
  );
});

test('canGenerateSarCovers defers cover rendering whenever renderer is unready, exporting, or showing video preview', () => {
  assert.equal(canGenerateSarCovers({ ready: true, busy: false, hasVideo: false, exporting: false }), true);
  assert.equal(canGenerateSarCovers({ ready: false, busy: false, hasVideo: false, exporting: false }), false);
  assert.equal(canGenerateSarCovers({ ready: true, busy: true, hasVideo: false, exporting: false }), false);
  assert.equal(canGenerateSarCovers({ ready: true, busy: false, hasVideo: true, exporting: false }), false);
  assert.equal(canGenerateSarCovers({ ready: true, busy: false, hasVideo: false, exporting: true }), false);
});

test('effectCoverSignature invalidates cached covers when gains, finish, or colors change', () => {
  const base = BUILTIN_EFFECTS[0];
  const baseSig = effectCoverSignature(base);
  assert.equal(effectCoverSignature({ ...base, colors: { ...base.colors, sequins: [...base.colors.sequins] } }), baseSig);

  // Changing any gain, shader selector, color, or sequin invalidates the signature
  assert.notEqual(effectCoverSignature({ ...base, holo: 40 }), baseSig);
  assert.notEqual(effectCoverSignature({ ...base, sand: 180 }), baseSig);
  assert.notEqual(effectCoverSignature({ ...base, depth: 0 }), baseSig);
  assert.notEqual(effectCoverSignature({ ...base, pattern: 4 }), baseSig);
  assert.notEqual(
    effectCoverSignature({ ...base, colors: { ...base.colors, metalTint: '#ffaa00' } }),
    baseSig
  );
  assert.notEqual(
    effectCoverSignature({
      ...base,
      colors: { ...base.colors, sequins: ['#000000', base.colors.sequins[1], base.colors.sequins[2], base.colors.sequins[3]] },
    }),
    baseSig
  );

  // Out-of-range and non-finite gains normalize consistently with buildEffectCoverConfig
  assert.equal(
    effectCoverSignature({ ...base, holo: Number.NaN, sand: 999, depth: -10 }),
    effectCoverSignature({ ...base, holo: 100, sand: 200, depth: 0 })
  );
});

test('collectMissingEffectCovers deduplicates with first-seen priority and re-queues items whose effect signature changed', () => {
  const effA = { ...BUILTIN_EFFECTS[0], holo: 25 };
  const effAUpdated = { ...BUILTIN_EFFECTS[0], holo: 185 };
  const effB = { ...BUILTIN_EFFECTS[1], sand: 160 };
  const cached = {
    'unchanged-id': { sig: effectCoverSignature(effB), url: 'data:image/webp;base64,ok' },
    'updated-id': { sig: effectCoverSignature(effA), url: 'data:image/webp;base64,old' },
  };
  const items = [
    // Local item with same id takes precedence over later remote duplicate
    { id: 'dup-id', kind: 'effect', name: 'Local', createdAt: 1, effect: effA },
    { id: 'dup-id', kind: 'effect', name: 'Remote Dup', createdAt: 2, effect: effB },
    // Already covered or non-effect items are skipped
    { id: 'covered-id', kind: 'effect', name: 'Covered', createdAt: 3, cover: 'data:image/png;base64,aa', effect: effA },
    { id: 'card-id', kind: 'card', name: 'Card', createdAt: 4, effect: effA },
    // Cached with matching signature is skipped
    { id: 'unchanged-id', kind: 'effect', name: 'Same', createdAt: 5, effect: effB },
    // Cached with stale signature is re-queued for regeneration
    { id: 'updated-id', kind: 'effect', name: 'Updated', createdAt: 6, effect: effAUpdated },
  ];

  const missing = collectMissingEffectCovers(items, cached);
  assert.deepEqual(
    missing.map((m) => ({ id: m.id, holo: m.effect.holo, sig: m.sig })),
    [
      { id: 'dup-id', holo: 25, sig: effectCoverSignature(effA) },
      { id: 'updated-id', holo: 185, sig: effectCoverSignature(effAUpdated) },
    ]
  );
});
