import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  BRIDGE_SYNC_THROTTLE_MS,
  classifyBridgeSyncChange,
  createBridgeSyncThrottle,
  dispatchBridgeSync,
} from '../src/bridge/bridgeSyncThrottle.ts';

function createManualTimerHarness() {
  let nowMs = 0;
  let nextId = 1;
  const timers = new Map();
  let canceled = 0;

  return {
    get nowMs() {
      return nowMs;
    },
    get activeCount() {
      return timers.size;
    },
    get canceledCount() {
      return canceled;
    },
    now: () => nowMs,
    schedule(cb, delayMs) {
      const id = nextId++;
      timers.set(id, { cb, dueAt: nowMs + delayMs });
      return id;
    },
    cancel(id) {
      if (timers.delete(id)) canceled++;
    },
    advance(ms) {
      nowMs += ms;
      const ready = [];
      for (const [id, entry] of timers) {
        if (entry.dueAt <= nowMs) {
          ready.push([id, entry]);
        }
      }
      ready.sort((a, b) => a[1].dueAt - b[1].dueAt);
      for (const [id, entry] of ready) {
        if (timers.delete(id)) {
          entry.cb();
        }
      }
    },
  };
}

const EMPTY_OVERRIDES = {};

function makeSnapshot(overrides = {}) {
  return {
    discreteTokens: overrides.discreteTokens ?? ['default', false, EMPTY_OVERRIDES, true, 'cursor'],
    partStates: overrides.partStates ?? {
      hair_bangs: { visible: true, opacity: 1 },
      glasses: { visible: true, opacity: 1 },
    },
    physicsConfig: overrides.physicsConfig ?? {
      enabled: true,
      autoBreath: true,
      hairStiffness: 1.0,
      eyeJellyIntensity: 1.15,
    },
    trackingConfig: overrides.trackingConfig ?? {
      mirror: true,
      privacyMode: true,
      headSensitivity: 1.15,
      smoothing: 0.35,
    },
  };
}

test('discrete toggle 5ms after a slider send delivers immediately at 0ms and toggle-back delivers both transitions without coalescing', () => {
  const harness = createManualTimerHarness();
  const sent = [];
  let current = makeSnapshot();

  const throttle = createBridgeSyncThrottle(
    () => sent.push({ at: harness.nowMs, snapshot: current }),
    BRIDGE_SYNC_THROTTLE_MS,
    harness.schedule,
    harness.cancel,
    harness.now
  );

  // Initial state -> discrete immediate send at t=0
  let prev = null;
  assert.equal(dispatchBridgeSync(throttle, prev, current), 'discrete');
  prev = current;
  assert.equal(sent.length, 1);

  // Slider move at t=40ms -> leading continuous send
  harness.advance(40);
  current = makeSnapshot({
    partStates: {
      hair_bangs: { visible: true, opacity: 0.6 },
      glasses: { visible: true, opacity: 1 },
    },
  });
  assert.equal(dispatchBridgeSync(throttle, prev, current), 'continuous');
  prev = current;
  assert.equal(sent.length, 2);

  // Second slider move at t=43ms -> queued (within 33ms window)
  harness.advance(3);
  current = makeSnapshot({
    partStates: {
      hair_bangs: { visible: true, opacity: 0.45 },
      glasses: { visible: true, opacity: 1 },
    },
  });
  assert.equal(dispatchBridgeSync(throttle, prev, current), 'continuous');
  prev = current;
  assert.equal(sent.length, 2);
  assert.equal(harness.activeCount, 1);

  // Discrete expression toggle only 2ms later (5ms after leading slider send) -> MUST deliver immediately at 0ms!
  harness.advance(2);
  current = makeSnapshot({
    discreteTokens: ['happy', false, EMPTY_OVERRIDES, true, 'cursor'],
    partStates: {
      hair_bangs: { visible: true, opacity: 0.45 },
      glasses: { visible: true, opacity: 1 },
    },
  });
  assert.equal(dispatchBridgeSync(throttle, prev, current), 'discrete');
  prev = current;
  assert.equal(sent.length, 3);
  assert.equal(sent[2].at, 45);
  assert.equal(sent[2].snapshot.discreteTokens[0], 'happy');
  assert.equal(harness.activeCount, 0, 'pending continuous timer cleared by immediate discrete sync');

  // Quick toggle back within 10ms -> MUST also deliver immediately without coalescing away 'happy'!
  harness.advance(10);
  current = makeSnapshot({
    discreteTokens: ['default', false, EMPTY_OVERRIDES, true, 'cursor'],
    partStates: {
      hair_bangs: { visible: true, opacity: 0.45 },
      glasses: { visible: true, opacity: 1 },
    },
  });
  assert.equal(dispatchBridgeSync(throttle, prev, current), 'discrete');
  prev = current;
  assert.equal(sent.length, 4);
  assert.equal(sent[3].at, 55);
  assert.deepEqual(
    sent.map((e) => e.snapshot.discreteTokens[0]),
    ['default', 'default', 'happy', 'default']
  );

  // Visibility toggle and boolean physics/tracking toggles also classify as discrete
  const visToggle = makeSnapshot({
    partStates: {
      hair_bangs: { visible: false, opacity: 0.45 },
      glasses: { visible: true, opacity: 1 },
    },
  });
  assert.equal(classifyBridgeSyncChange(prev, visToggle), 'discrete');

  const physBool = makeSnapshot({
    physicsConfig: { enabled: false, autoBreath: true, hairStiffness: 1.0, eyeJellyIntensity: 1.15 },
  });
  assert.equal(classifyBridgeSyncChange(prev, physBool), 'discrete');

  const trackBool = makeSnapshot({
    trackingConfig: { mirror: false, privacyMode: true, headSensitivity: 1.15, smoothing: 0.35 },
  });
  assert.equal(classifyBridgeSyncChange(prev, trackBool), 'discrete');

  // Numeric-only physics/tracking changes classify as continuous
  const physSlider = makeSnapshot({
    partStates: prev.partStates,
    physicsConfig: { enabled: true, autoBreath: true, hairStiffness: 1.4, eyeJellyIntensity: 1.15 },
  });
  assert.equal(classifyBridgeSyncChange(prev, physSlider), 'continuous');

  const trackSlider = makeSnapshot({
    partStates: prev.partStates,
    trackingConfig: { mirror: true, privacyMode: true, headSensitivity: 1.6, smoothing: 0.35 },
  });
  assert.equal(classifyBridgeSyncChange(prev, trackSlider), 'continuous');
});

test('continuous 125Hz slider stream caps at ~30Hz while guaranteeing final resting value', () => {
  const harness = createManualTimerHarness();
  let latestValue = 0;
  const sent = [];
  const throttle = createBridgeSyncThrottle(
    () => sent.push(latestValue),
    BRIDGE_SYNC_THROTTLE_MS,
    harness.schedule,
    harness.cancel,
    harness.now
  );

  for (let i = 1; i <= 12; i++) {
    if (i > 1) harness.advance(8);
    latestValue = i;
    throttle.trigger();
  }
  harness.advance(BRIDGE_SYNC_THROTTLE_MS);

  assert.equal(sent[0], 1);
  assert.equal(sent[sent.length - 1], 12);
  assert.ok(sent.length <= 4, `expected <= 4 throttled emissions across 88ms, got ${sent.length}`);
});

test('reconnect and suppressNextCharSync cancel pending trailing slider sends and reset baseline cleanly', () => {
  const harness = createManualTimerHarness();
  const sent = [];
  let petOpen = true;
  let suppressNext = false;
  let current = makeSnapshot();
  let prev = null;

  const throttle = createBridgeSyncThrottle(
    () => {
      if (!petOpen) return;
      sent.push(current);
    },
    BRIDGE_SYNC_THROTTLE_MS,
    harness.schedule,
    harness.cancel,
    harness.now
  );

  // Initial sync + leading slider send + queued trailing slider send
  dispatchBridgeSync(throttle, prev, current);
  prev = current;
  harness.advance(40);
  current = makeSnapshot({
    partStates: { hair_bangs: { visible: true, opacity: 0.7 }, glasses: { visible: true, opacity: 1 } },
  });
  dispatchBridgeSync(throttle, prev, current);
  prev = current;
  harness.advance(5);
  current = makeSnapshot({
    partStates: { hair_bangs: { visible: true, opacity: 0.3 }, glasses: { visible: true, opacity: 1 } },
  });
  dispatchBridgeSync(throttle, prev, current);
  prev = current;
  assert.equal(harness.activeCount, 1);
  assert.equal(sent.length, 2);

  // Character switch sets suppressNextCharSync -> cancels queued trailing send and resets prev
  suppressNext = true;
  if (suppressNext) {
    suppressNext = false;
    throttle.cancel();
    prev = null;
  }
  harness.advance(50);
  assert.equal(sent.length, 2, 'suppressed trailing timer must not fire after character switch');

  // Reconnect flow (close -> reopen): close cancels any pending timer and clears prev
  current = makeSnapshot({
    partStates: { hair_bangs: { visible: true, opacity: 0.9 }, glasses: { visible: true, opacity: 1 } },
  });
  dispatchBridgeSync(throttle, prev, current);
  prev = current;
  harness.advance(5);
  current = makeSnapshot({
    partStates: { hair_bangs: { visible: true, opacity: 0.5 }, glasses: { visible: true, opacity: 1 } },
  });
  dispatchBridgeSync(throttle, prev, current);
  prev = current;
  assert.equal(harness.activeCount, 1);

  petOpen = false;
  throttle.cancel();
  prev = null;
  harness.advance(50);
  assert.equal(sent.length, 3, 'closed pet must not emit stale trailing state');

  // Reopened pet delivers fresh post-reconnect state immediately (even if opacity-only diff vs pre-close)
  petOpen = true;
  assert.equal(dispatchBridgeSync(throttle, prev, current), 'discrete');
  assert.equal(sent.length, 4);
  assert.equal(sent[3].partStates.hair_bangs.opacity, 0.5);
});

test('async OBS accessory snapshot sequencing drops stale out-of-order resolves behind a newer discrete update', async () => {
  const harness = createManualTimerHarness();
  let obsSeq = 0;
  let activeSocket = { id: 'sock-1', sent: [] };
  const pendingResolvers = [];

  let state = {
    wornAccessories: ['hat-a'],
    opacity: 1,
  };

  async function pushObsSnapshot() {
    const sock = activeSocket;
    if (!sock) return;
    const seq = ++obsSeq;
    const snapAccessories = [...state.wornAccessories];
    const snapOpacity = state.opacity;
    const resolved = await new Promise((resolve) => {
      pendingResolvers.push({ seq, resolve: () => resolve(snapAccessories) });
    });
    if (seq !== obsSeq || activeSocket !== sock) return;
    sock.sent.push({ seq, accessories: resolved, opacity: snapOpacity });
  }

  const throttle = createBridgeSyncThrottle(
    () => {
      void pushObsSnapshot();
    },
    BRIDGE_SYNC_THROTTLE_MS,
    harness.schedule,
    harness.cancel,
    harness.now
  );

  // 1. Leading continuous slider move triggers async OBS snapshot (seq 1)
  state = { wornAccessories: ['hat-a'], opacity: 0.7 };
  throttle.trigger();
  assert.equal(pendingResolvers.length, 1);
  assert.equal(pendingResolvers[0].seq, 1);

  // 2. 5ms later, discrete accessory change fires immediately (seq 2) while seq 1 is still awaiting prepareAccessories
  harness.advance(5);
  state = { wornAccessories: ['hat-a', 'ribbon-b'], opacity: 0.7 };
  throttle.immediate();
  assert.equal(pendingResolvers.length, 2);
  assert.equal(pendingResolvers[1].seq, 2);

  // 3. seq 2 resolves FIRST, then stale seq 1 resolves AFTER -> seq 1 MUST be dropped!
  pendingResolvers[1].resolve();
  await Promise.resolve();
  pendingResolvers[0].resolve();
  await Promise.resolve();

  assert.deepEqual(activeSocket.sent, [
    { seq: 2, accessories: ['hat-a', 'ribbon-b'], opacity: 0.7 },
  ]);

  // 4. Disconnect mid-flight invalidates seq 3 even if its promise resolves later
  harness.advance(40);
  state = { wornAccessories: ['hat-a'], opacity: 0.5 };
  throttle.immediate();
  assert.equal(pendingResolvers.length, 3);
  const oldSock = activeSocket;
  activeSocket = null;
  throttle.cancel();
  obsSeq += 1;
  pendingResolvers[2].resolve();
  await Promise.resolve();
  assert.equal(oldSock.sent.length, 1, 'disconnected socket must not receive stale async snapshot');
});

test('App.tsx wires discrete/continuous dispatchBridgeSync and socket/seq guards for Pet and OBS', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /dispatchBridgeSync\(petStateSyncThrottleRef\.current,\s*prevPetSyncSnapshotRef\.current,\s*nextSnapshot\)/);
  assert.match(app, /dispatchBridgeSync\(obsStateSyncThrottleRef\.current,\s*prevObsSyncSnapshotRef\.current,\s*nextSnapshot\)/);
  assert.match(app, /if \(seq !== obsStateSyncSeqRef\.current \|\| obsSocketRef\.current !== sock\) return;/);
  assert.match(app, /obsStateSyncSeqRef\.current \+= 1;/);
});
