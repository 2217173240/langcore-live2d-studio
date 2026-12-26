import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createDefaultPhysicsConfig } from 'banana-live2d-player';
import { createDefaultTrackingConfig } from 'banana-live2d-player/tracking';
import {
  BRIDGE_SYNC_THROTTLE_MS,
  classifyBridgeSyncChange,
  createBridgeSyncThrottle,
  createPetStateSync,
  dispatchBridgeSync,
  petSyncSnapshot,
} from '../src/bridge/bridgeSyncThrottle.ts';
import { createPetBridgeCore } from '../server/petBridgeCore.ts';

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

function initialPetState() {
  return {
    characterId: 'langcore', locale: 'en', activeExpressionId: 'default',
    cursorEyesOnly: false, holdLastPose: false, trackingMode: 'cursor',
    partStates: {}, physicsConfig: createDefaultPhysicsConfig(), trackingConfig: createDefaultTrackingConfig(),
  };
}

test('a Pet selection invalidates an old slider tail and pauses sends until Studio has the rig', async () => {
  const sent = [];
  let active = 'langcore';
  const sync = createPetStateSync(() => sent.push(active));
  const state = { ...initialPetState(), partStates: { hair_bangs: { visible: true, opacity: 1 } } };
  const original = petSyncSnapshot(state);
  const edited = petSyncSnapshot({ ...state, partStates: { hair_bangs: { visible: true, opacity: 0.5 } } });
  sync.update(active, active, original);
  sync.update(active, active, edited);
  const beforeSelection = sent.length;
  sync.select('idunn', active);
  sync.update('idunn', active, edited);
  await new Promise((resolve) => setTimeout(resolve, BRIDGE_SYNC_THROTTLE_MS));
  assert.equal(sent.length, beforeSelection, 'no pending or intermediate old-rig sends');

  active = 'idunn';
  sync.update(active, active, petSyncSnapshot({ ...state, characterId: active, activeExpressionId: 'happy' }));
  assert.equal(sent.length, beforeSelection, 'loading the Pet selection does not echo it');
  sync.update(active, active, petSyncSnapshot({ ...state, characterId: active, locale: 'ja' }));
  assert.equal(sent.at(-1), 'idunn', 'the next Studio edit still goes through');
  sync.close();
});

test('only preferences changed during a Pet switch need a fresh snapshot when the rig loads', () => {
  for (const setting of ['holdLastPose', 'headSensitivity']) {
    const sent = [];
    let state = initialPetState();
    const sync = createPetStateSync(() => sent.push(state));
    sync.update('langcore', 'langcore', petSyncSnapshot(state));
    sync.select('idunn', 'langcore');
    sync.update('idunn', 'langcore', petSyncSnapshot(state));
    state = setting === 'holdLastPose'
      ? { ...state, holdLastPose: true }
      : { ...state, trackingConfig: { ...state.trackingConfig, headSensitivity: 1.55 } };
    sync.update('idunn', 'langcore', petSyncSnapshot(state));
    assert.equal(sent.length, 1);
    state = { ...state, characterId: 'idunn' };
    sync.update('idunn', 'idunn', petSyncSnapshot(state));
    sync.update('idunn', 'idunn', petSyncSnapshot(state));
    assert.deepEqual(sent.slice(1), [state], setting);
    sync.close();
  }
});

test('reconnect while loading refreshes only the final rig, including a cancelled selection', () => {
  const sent = [];
  const sync = createPetStateSync(() => sent.push(active));
  let active = 'langcore';
  sync.select('idunn', active);
  sync.cancel();
  sync.refresh();
  const state = initialPetState();
  sync.update('idunn', active, petSyncSnapshot(state));
  assert.deepEqual(sent, []);
  active = 'idunn';
  const loaded = petSyncSnapshot({ ...state, characterId: active });
  sync.update(active, active, loaded);
  assert.deepEqual(sent, ['idunn']);

  sync.select('langcore', active);
  sync.update('langcore', active, loaded);
  sync.update(active, active, loaded);
  assert.deepEqual(sent, ['idunn', 'idunn'], 'returning to the visible rig overrides the Pet choice');
  sync.close();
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
    holdLastPose: false,
    cursorEyesOnly: false,
    exprPartOverrides: EMPTY_OVERRIDES,
    head9AxisEnabled: true,
    trackingMode: 'cursor',
    partStates: { hair_bangs: { visible: true, opacity: 1 } },
    physicsConfig: { enabled: true, hairStiffness: 1.0 },
    trackingConfig: { mirror: true, headSensitivity: 1.15 },
  };

  const sendPetState = () => {
    studioWs.emit(
      'message',
      JSON.stringify({
        type: 'state:sync',
        state: {
          ...state,
          characters: [
            {
              id: 'langcore',
              name: state.locale === 'en' ? 'LangCore' : '语核酱',
              rigUrl: './model/rig.json',
            },
          ],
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
    const next = petSyncSnapshot(state);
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

  for (const holdLastPose of [true, false]) {
    state = { ...state, holdLastPose };
    assert.equal(sync(), 'discrete');
    assert.equal(petSyncMessages().at(-1).state.holdLastPose, holdLastPose);
    assert.equal(sync(), 'none');
  }
  assert.equal(petSyncMessages().length, 6);

  throttle.cancel();
  studioWs.close();
  petWs.close();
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
