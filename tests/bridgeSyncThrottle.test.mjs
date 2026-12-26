import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import {
  BRIDGE_SYNC_THROTTLE_MS,
  classifyBridgeSyncChange,
  createBridgeSyncThrottle,
  dispatchBridgeSync,
} from '../src/bridge/bridgeSyncThrottle.ts';
import { createPetBridgeCore } from '../server/petBridgeCore.ts';
import { createObsBridgeCore } from '../server/obsBridgeCore.ts';

class MockWs extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
    this.sent = [];
  }
  send(data) {
    this.sent.push(JSON.parse(String(data)));
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
}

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

test('App.tsx wires discrete/continuous dispatchBridgeSync including locale and activePack.id plus socket/seq guards', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(
    app,
    /discreteTokens:\s*\[\s*activePack\.id,\s*locale,\s*activeExpressionId,\s*cursorEyesOnly,\s*exprPartOverrides,\s*renderOptions\.head9AxisEnabled,\s*trackingMode,?\s*\]/
  );
  assert.match(app, /dispatchBridgeSync\(petStateSyncThrottleRef\.current,\s*prevPetSyncSnapshotRef\.current,\s*nextSnapshot\)/);
  assert.match(app, /dispatchBridgeSync\(obsStateSyncThrottleRef\.current,\s*prevObsSyncSnapshotRef\.current,\s*nextSnapshot\)/);
  assert.match(app, /if \(seq !== obsStateSyncSeqRef\.current \|\| obsSocketRef\.current !== sock\) return;/);
  assert.match(app, /obsStateSyncSeqRef\.current \+= 1;/);
  // Pet & OBS socket replacement / reconnect lifecycle wiring
  assert.match(app, /if \(cancelled \|\| petSocketRef\.current !== sock\) return;/);
  assert.match(app, /if \(petOpenRef\.current\) \{[^}]*petSocketRef\.current\?\.clearPendingState\(\);\s*petStateSyncThrottleRef\.current\.immediate\(\);/);
  assert.match(app, /if \(cancelled \|\| obsSocketRef\.current !== sock\) return;/);
  assert.match(app, /obsStateSyncThrottleRef\.current\.immediate\(\);/);
  assert.match(app, /obsStateSyncThrottleRef\.current\.cancel\(\);/);
});

test('Pet bridge core integration: locale-only and character-only changes deliver immediately over WebSocket while opacity drags coalesce at 30Hz', () => {
  const harness = createManualTimerHarness();
  const launcher = {
    isElectronAvailable: () => true,
    isRunning: () => true,
    open: async () => {},
    close: async () => {},
    sendCommand: () => {},
  };
  const bridge = createPetBridgeCore(launcher);
  const studioWs = new MockWs();
  const petWs = new MockWs();
  bridge.handleWsConnection(studioWs, 'studio');
  bridge.handleWsConnection(petWs, 'pet');

  let state = {
    characterId: 'langcore',
    locale: 'zh-CN',
    activeExpressionId: 'default',
    cursorEyesOnly: false,
    exprPartOverrides: EMPTY_OVERRIDES,
    head9AxisEnabled: true,
    trackingMode: 'cursor',
    partStates: { hair_bangs: { visible: true, opacity: 1 } },
    physicsConfig: { enabled: true, hairStiffness: 1.0 },
    trackingConfig: { mirror: true, headSensitivity: 1.15 },
  };

  const toSyncSnapshot = () => ({
    discreteTokens: [
      state.characterId,
      state.locale,
      state.activeExpressionId,
      state.cursorEyesOnly,
      state.exprPartOverrides,
      state.head9AxisEnabled,
      state.trackingMode,
    ],
    partStates: state.partStates,
    physicsConfig: state.physicsConfig,
    trackingConfig: state.trackingConfig,
  });

  const sendPetState = () => {
    studioWs.emit(
      'message',
      JSON.stringify({
        type: 'state:sync',
        state: {
          characterId: state.characterId,
          characters: [
            {
              id: 'langcore',
              name: state.locale === 'en' ? 'LangCore' : '语核酱',
              rigUrl: './model/rig.json',
            },
          ],
          activeExpressionId: state.activeExpressionId,
          partStates: state.partStates,
          physicsConfig: state.physicsConfig,
          trackingConfig: state.trackingConfig,
        },
      })
    );
  };

  const throttle = createBridgeSyncThrottle(
    sendPetState,
    BRIDGE_SYNC_THROTTLE_MS,
    harness.schedule,
    harness.cancel,
    harness.now
  );

  let prev = null;
  const sync = () => {
    const next = toSyncSnapshot();
    const kind = dispatchBridgeSync(throttle, prev, next);
    prev = next;
    return kind;
  };

  // Initial sync
  assert.equal(sync(), 'discrete');
  const petSyncMessages = () => petWs.sent.filter((m) => m.type === 'state:sync');
  assert.equal(petSyncMessages().length, 1);

  // Continuous opacity drag burst: leading send + queued trailing send
  harness.advance(40);
  state = { ...state, partStates: { hair_bangs: { visible: true, opacity: 0.7 } } };
  assert.equal(sync(), 'continuous');
  assert.equal(petSyncMessages().length, 2);

  harness.advance(5);
  state = { ...state, partStates: { hair_bangs: { visible: true, opacity: 0.4 } } };
  assert.equal(sync(), 'continuous');
  assert.equal(petSyncMessages().length, 2, 'second intra-window opacity edit is queued');

  // Locale-only change 5ms later -> MUST dispatch immediately with localized English character name!
  harness.advance(5);
  state = { ...state, locale: 'en' };
  assert.equal(sync(), 'discrete');
  assert.equal(petSyncMessages().length, 3);
  assert.equal(petSyncMessages().at(-1).state.characters[0].name, 'LangCore');
  assert.equal(petSyncMessages().at(-1).state.partStates.hair_bangs.opacity, 0.4);

  // Character-only change 5ms later -> MUST dispatch immediately with updated characterId!
  harness.advance(5);
  state = { ...state, characterId: 'idunn' };
  assert.equal(sync(), 'discrete');
  assert.equal(petSyncMessages().length, 4);
  assert.equal(petSyncMessages().at(-1).state.characterId, 'idunn');

  throttle.cancel();
  studioWs.close();
  petWs.close();
});

test('OBS bridge core integration: discrete accessory toggle bypasses active slider throttle and drops stale async resolve', async () => {
  const harness = createManualTimerHarness();
  const core = createObsBridgeCore();
  const studioWs = new MockWs();
  const obsWs = new MockWs();
  core.handleWsConnection(studioWs, 'studio');
  core.handleWsConnection(obsWs, 'obs');

  let obsSeq = 0;
  const resolvers = [];
  let state = {
    characterId: 'langcore',
    activeExpressionId: 'default',
    wornAccessories: ['hat-a'],
    partStates: { hair_bangs: { visible: true, opacity: 1 } },
    physicsConfig: { enabled: true, hairStiffness: 1.0 },
    trackingConfig: { mirror: true, headSensitivity: 1.15 },
  };

  const pushObsSnapshot = async () => {
    const sock = studioWs;
    const seq = ++obsSeq;
    const snapAccessories = [...state.wornAccessories];
    const snapExpr = state.activeExpressionId;
    const snapParts = { ...state.partStates };
    await new Promise((resolve) => {
      resolvers.push({ seq, resolve });
    });
    if (seq !== obsSeq || sock.readyState !== 1) return;
    sock.emit(
      'message',
      JSON.stringify({
        type: 'state:sync',
        state: {
          characterId: state.characterId,
          packageRepos: [],
          activeExpressionId: snapExpr,
          wornAccessories: snapAccessories,
          partStates: snapParts,
          physicsConfig: state.physicsConfig,
          trackingConfig: state.trackingConfig,
          view: { zoom: 1, panX: 0, panY: 0 },
          updatedAt: harness.nowMs,
        },
      })
    );
  };

  const throttle = createBridgeSyncThrottle(
    () => {
      void pushObsSnapshot();
    },
    BRIDGE_SYNC_THROTTLE_MS,
    harness.schedule,
    harness.cancel,
    harness.now
  );

  let prev = null;
  const sync = () => {
    const next = {
      discreteTokens: [state.characterId, state.activeExpressionId, state.wornAccessories],
      partStates: state.partStates,
      physicsConfig: state.physicsConfig,
      trackingConfig: state.trackingConfig,
    };
    const kind = dispatchBridgeSync(throttle, prev, next);
    prev = next;
    return kind;
  };

  // Leading continuous slider edit starts async seq 1
  sync();
  resolvers.shift().resolve();
  await Promise.resolve();

  harness.advance(40);
  state = { ...state, partStates: { hair_bangs: { visible: true, opacity: 0.65 } } };
  assert.equal(sync(), 'continuous');
  assert.equal(resolvers.length, 1);
  const staleSliderResolver = resolvers[0];

  // 5ms later, discrete accessory + expression toggle starts async seq 3 immediately
  harness.advance(5);
  state = { ...state, activeExpressionId: 'happy', wornAccessories: ['hat-a', 'ribbon-b'] };
  assert.equal(sync(), 'discrete');
  assert.equal(resolvers.length, 2);
  const discreteResolver = resolvers[1];

  // Discrete resolves first, then stale slider resolves after -> OBS client keeps discrete snapshot
  discreteResolver.resolve();
  await Promise.resolve();
  staleSliderResolver.resolve();
  await Promise.resolve();

  const obsSyncs = obsWs.sent.filter((m) => m.type === 'state:sync');
  assert.equal(obsSyncs.at(-1).state.activeExpressionId, 'happy');
  assert.deepEqual(obsSyncs.at(-1).state.wornAccessories, ['hat-a', 'ribbon-b']);
  assert.equal(obsSyncs.at(-1).state.partStates.hair_bangs.opacity, 0.65);

  throttle.cancel();
  core.dispose();
});

test('Pet bridge socket replacement and reconnect mid-33ms trailing send while Pet stays open delivers latest state on new socket with zero stale sends', () => {
  const harness = createManualTimerHarness();
  const launcher = {
    isElectronAvailable: () => true,
    isRunning: () => true,
    open: async () => {},
    close: async () => {},
    sendCommand: () => {},
  };
  const bridge = createPetBridgeCore(launcher);
  const petWs = new MockWs();
  bridge.handleWsConnection(petWs, 'pet');

  let activeStudioWs = new MockWs();
  let studio1Disposed = false;
  let flushAttemptsWhileDisposed = 0;
  const studioWs1 = activeStudioWs;
  bridge.handleWsConnection(studioWs1, 'studio');

  let state = {
    characterId: 'langcore',
    locale: 'zh-CN',
    partStates: { hair_bangs: { visible: true, opacity: 1 } },
    physicsConfig: { enabled: true, hairStiffness: 1.0 },
    trackingConfig: { mirror: true, headSensitivity: 1.15 },
  };
  let prev = null;

  const throttle = createBridgeSyncThrottle(
    () => {
      if (studio1Disposed && !activeStudioWs) flushAttemptsWhileDisposed++;
      const sock = activeStudioWs;
      if (!sock || sock.readyState !== 1) return;
      sock.emit(
        'message',
        JSON.stringify({
          type: 'state:sync',
          state: {
            characterId: state.characterId,
            characters: [{ id: 'langcore', name: '语核酱', rigUrl: './model/rig.json' }],
            activeExpressionId: 'default',
            partStates: state.partStates,
            physicsConfig: state.physicsConfig,
            trackingConfig: state.trackingConfig,
          },
        })
      );
    },
    BRIDGE_SYNC_THROTTLE_MS,
    harness.schedule,
    harness.cancel,
    harness.now
  );

  const sync = () => {
    const next = {
      discreteTokens: [state.characterId, state.locale],
      partStates: state.partStates,
      physicsConfig: state.physicsConfig,
      trackingConfig: state.trackingConfig,
    };
    dispatchBridgeSync(throttle, prev, next);
    prev = next;
  };

  // Initial sync + leading slider opacity 0.7 + queued 33ms trailing opacity 0.35
  sync();
  harness.advance(40);
  state = { ...state, partStates: { hair_bangs: { visible: true, opacity: 0.7 } } };
  sync();
  harness.advance(5);
  state = { ...state, partStates: { hair_bangs: { visible: true, opacity: 0.35 } } };
  sync();
  assert.equal(harness.activeCount, 1, '33ms trailing timer is pending');

  const petSyncs = () => petWs.sent.filter((m) => m.type === 'state:sync');
  assert.equal(petSyncs().length, 2);
  assert.equal(petSyncs().at(-1).state.partStates.hair_bangs.opacity, 0.7);

  // Studio socket is replaced mid-33ms trailing window WHILE pet remains open!
  throttle.cancel();
  prev = null;
  studio1Disposed = true;
  studioWs1.close();
  activeStudioWs = null;

  // Advancing 50ms while socket is swapping must emit nothing stale
  harness.advance(50);
  assert.equal(petSyncs().length, 2);
  assert.equal(flushAttemptsWhileDisposed, 0, 'canceled trailing timer must never invoke flush callback while disposed');

  // New Studio WS #2 opens -> onConnectionChange(true) calls throttle.immediate()
  const studioWs2 = new MockWs();
  activeStudioWs = studioWs2;
  bridge.handleWsConnection(studioWs2, 'studio');
  throttle.immediate();

  assert.equal(petSyncs().length, 3, 'replaced Studio socket delivers latest pending slider value immediately');
  assert.equal(petSyncs().at(-1).state.partStates.hair_bangs.opacity, 0.35);

  // Advancing further produces no duplicate trailing send
  harness.advance(50);
  assert.equal(petSyncs().length, 3);

  // Now simulate WS reconnect drop mid-33ms trailing send (opacity 0.2 queued)
  harness.advance(40);
  state = { ...state, partStates: { hair_bangs: { visible: true, opacity: 0.5 } } };
  sync();
  harness.advance(5);
  state = { ...state, partStates: { hair_bangs: { visible: true, opacity: 0.2 } } };
  sync();
  assert.equal(harness.activeCount, 1);

  // Disconnect callback cancels pending timer & clears baseline
  throttle.cancel();
  prev = null;
  studioWs2.close();
  activeStudioWs = null;
  harness.advance(50);
  assert.equal(petSyncs().length, 4);

  // Reconnect opens Studio WS #3 -> immediate() flushes exact latest opacity 0.2
  const studioWs3 = new MockWs();
  activeStudioWs = studioWs3;
  bridge.handleWsConnection(studioWs3, 'studio');
  throttle.immediate();
  assert.equal(petSyncs().length, 5);
  assert.equal(petSyncs().at(-1).state.partStates.hair_bangs.opacity, 0.2);

  throttle.cancel();
  studioWs3.close();
  petWs.close();
});

test('OBS bridge Studio socket replacement and reconnect mid-33ms trailing send invalidates stale async work and delivers latest snapshot once', async () => {
  const harness = createManualTimerHarness();
  const core = createObsBridgeCore();
  const obsWs = new MockWs();
  core.handleWsConnection(obsWs, 'obs');

  let activeStudioWs = new MockWs();
  core.handleWsConnection(activeStudioWs, 'studio');

  let obsSeq = 0;
  const resolvers = [];
  let state = {
    characterId: 'langcore',
    activeExpressionId: 'default',
    partStates: { hair_bangs: { visible: true, opacity: 1 } },
    physicsConfig: { enabled: true, hairStiffness: 1.0 },
    trackingConfig: { mirror: true, headSensitivity: 1.15 },
  };
  let prev = null;

  const pushObsSnapshot = async () => {
    const sock = activeStudioWs;
    if (!sock || sock.readyState !== 1) return;
    const seq = ++obsSeq;
    const snapParts = { ...state.partStates };
    await new Promise((resolve) => resolvers.push({ seq, sock, resolve }));
    if (seq !== obsSeq || activeStudioWs !== sock || sock.readyState !== 1) return;
    sock.emit(
      'message',
      JSON.stringify({
        type: 'state:sync',
        state: {
          characterId: state.characterId,
          packageRepos: [],
          activeExpressionId: state.activeExpressionId,
          partStates: snapParts,
          physicsConfig: state.physicsConfig,
          trackingConfig: state.trackingConfig,
          view: { zoom: 1, panX: 0, panY: 0 },
          updatedAt: harness.nowMs,
        },
      })
    );
  };

  const throttle = createBridgeSyncThrottle(
    () => {
      void pushObsSnapshot();
    },
    BRIDGE_SYNC_THROTTLE_MS,
    harness.schedule,
    harness.cancel,
    harness.now
  );

  const sync = () => {
    const next = {
      discreteTokens: [state.characterId, state.activeExpressionId],
      partStates: state.partStates,
      physicsConfig: state.physicsConfig,
      trackingConfig: state.trackingConfig,
    };
    dispatchBridgeSync(throttle, prev, next);
    prev = next;
  };

  // Leading opacity 0.8 (async seq 1 in flight), then 5ms later opacity 0.3 queues 33ms trailing timer
  state = { ...state, partStates: { hair_bangs: { visible: true, opacity: 0.8 } } };
  sync();
  harness.advance(5);
  state = { ...state, partStates: { hair_bangs: { visible: true, opacity: 0.3 } } };
  sync();
  assert.equal(harness.activeCount, 1);
  assert.equal(resolvers.length, 1);

  // Studio socket drops/is replaced mid-33ms trailing window -> cancel + bump seq + clear prev
  const oldSock = activeStudioWs;
  throttle.cancel();
  obsSeq += 1;
  prev = null;
  oldSock.close();
  activeStudioWs = null;

  // Stale async seq 1 resolves after disconnect -> dropped!
  resolvers.shift().resolve();
  await Promise.resolve();
  harness.advance(50);
  const obsSyncs = () => obsWs.sent.filter((m) => m.type === 'state:sync');
  assert.equal(obsSyncs().length, 0);

  // Replaced Studio WS #2 connects -> onConnectionChange(true) calls throttle.immediate()
  const studioWs2 = new MockWs();
  activeStudioWs = studioWs2;
  core.handleWsConnection(studioWs2, 'studio');
  throttle.immediate();
  assert.equal(resolvers.length, 1);
  resolvers.shift().resolve();
  await Promise.resolve();

  assert.equal(obsSyncs().length, 1);
  assert.equal(obsSyncs()[0].state.partStates.hair_bangs.opacity, 0.3);

  // No duplicate trailing sends after 50ms
  harness.advance(50);
  assert.equal(obsSyncs().length, 1);

  throttle.cancel();
  core.dispose();
});

/** Loads the real PetBridgeSocket on a mock transport; `sockets` collects every connection. */
async function loadPetBridgeSocket(t) {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  const prev = { WebSocket: globalThis.WebSocket, window: globalThis.window };
  t.after(async () => {
    globalThis.WebSocket = prev.WebSocket;
    globalThis.window = prev.window;
    await vite.close();
  });
  const sockets = [];
  globalThis.window = { location: { protocol: 'http:', host: '127.0.0.1:5179' } };
  globalThis.WebSocket = class extends MockWs {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor() {
      super();
      this.readyState = 0;
      sockets.push(this);
    }
    addEventListener(type, cb) {
      this.on(type, cb);
    }
  };

  const { PetBridgeSocket } = await vite.ssrLoadModule('/src/bridge/petBridgeClient.ts');
  return { PetBridgeSocket, sockets };
}

test('Pet reconnect: snapshots queued while offline never overwrite the fresh one', async (t) => {
  const { PetBridgeSocket, sockets } = await loadPetBridgeSocket(t);
  const timer = createManualTimerHarness();
  let value = 0;
  let sock = null;
  const throttle = createBridgeSyncThrottle(
    () => sock.send({ type: 'state:sync', state: { physicsConfig: { hairStiffness: value } } }),
    BRIDGE_SYNC_THROTTLE_MS,
    timer.schedule,
    timer.cancel,
    timer.now
  );
  // Same order as the Studio connection callback in App.tsx.
  sock = new PetBridgeSocket('studio', () => {}, (connected) => {
    if (!connected) return;
    sock.clearPendingState();
    throttle.immediate();
  });
  t.after(() => sock.dispose());

  value = 0.1;
  throttle.trigger();
  sock.send({ type: 'tracking:command', action: 'stop-webcam' });
  timer.advance(10);
  value = 0.9;
  throttle.trigger();
  const [ws] = sockets;
  ws.readyState = 1;
  ws.emit('open');
  timer.advance(100);

  assert.deepEqual(
    ws.sent.map((msg) => (msg.type === 'state:sync' ? msg.state.physicsConfig.hairStiffness : msg.action)),
    [0.9, 'stop-webcam'],
    'only the fresh snapshot is sent and queued commands survive'
  );
});

test('Pet reconnect: a queued command survives more than 16 offline snapshots', async (t) => {
  const { PetBridgeSocket, sockets } = await loadPetBridgeSocket(t);
  const sock = new PetBridgeSocket('studio', () => {});
  t.after(() => sock.dispose());

  sock.send({ type: 'state:sync', state: { seq: 0 } });
  sock.send({ type: 'tracking:command', action: 'calibrate', calibrationId: 'cal-1' });
  for (let seq = 1; seq <= 40; seq++) sock.send({ type: 'state:sync', state: { seq } });

  const [ws] = sockets;
  ws.readyState = 1;
  ws.emit('open');
  assert.deepEqual(ws.sent, [
    { type: 'tracking:command', action: 'calibrate', calibrationId: 'cal-1' },
    { type: 'state:sync', state: { seq: 40 } },
  ]);
});

test('PetBridgeSocket reports a synchronous WebSocket failure from its constructor and keeps queueing', async (t) => {
  const { PetBridgeSocket, sockets } = await loadPetBridgeSocket(t);
  const WorkingWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = class {
    constructor() {
      throw new Error('blocked');
    }
  };
  const seen = [];
  let sock = null;
  sock = new PetBridgeSocket('studio', () => {}, (connected) => seen.push([connected, sock === null]));
  t.after(() => sock.dispose());
  assert.deepEqual(seen, [[false, true]], 'the callback runs before the constructor returns');

  sock.send({ type: 'tracking:command', action: 'stop-webcam' });
  globalThis.WebSocket = WorkingWebSocket;
  sock.reconnect();
  const [ws] = sockets;
  ws.readyState = 1;
  ws.emit('open');
  assert.deepEqual(ws.sent, [{ type: 'tracking:command', action: 'stop-webcam' }]);
  assert.deepEqual(seen.at(-1), [true, false]);
});

test('App.tsx: a synchronous WebSocket failure can reach the Pet connection callback', () => {
  const appSrc = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  // `const sock = new PetBridgeSocket(...)` is still uninitialized when the constructor calls back.
  assert.match(appSrc, /let sock: PetBridgeSocket \| null = null;\s*sock = new PetBridgeSocket\(/);
  assert.doesNotMatch(appSrc, /const sock = new PetBridgeSocket\(/);
});
