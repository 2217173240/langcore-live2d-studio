import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createDefaultPhysicsConfig } from 'banana-live2d-player';
import { createDefaultTrackingConfig } from 'banana-live2d-player/tracking';
import {
  BRIDGE_SYNC_THROTTLE_MS,
  createBridgeSyncThrottle,
  createPetStateSync,
  dispatchBridgeSync,
  petSyncSnapshot,
} from '../src/bridge/bridgeSyncThrottle.ts';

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

  return {
    now: () => nowMs,
    schedule(cb, delayMs) {
      const id = nextId++;
      timers.set(id, { cb, dueAt: nowMs + delayMs });
      return id;
    },
    cancel(id) {
      timers.delete(id);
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

test('a quick expression toggle sends both transitions and supersedes a pending slider update', () => {
  const timer = createManualTimerHarness();
  const sent = [];
  let state = initialPetState();
  const throttle = createBridgeSyncThrottle(() => {
    sent.push([state.activeExpressionId, state.partStates.hair_bangs.opacity]);
  }, undefined, timer.schedule, timer.cancel, timer.now);
  let previous = null;
  const edit = (opacity, activeExpressionId) => {
    state = { ...state, activeExpressionId, partStates: { hair_bangs: { visible: true, opacity } } };
    const next = petSyncSnapshot(state);
    dispatchBridgeSync(throttle, previous, next);
    previous = next;
  };

  edit(1, 'default');
  timer.advance(40);
  edit(0.6, 'default');
  timer.advance(3);
  edit(0.45, 'default');
  assert.deepEqual(sent, [['default', 1], ['default', 0.6]]);
  timer.advance(2);
  edit(0.45, 'happy');
  assert.deepEqual(sent.at(-1), ['happy', 0.45]);
  timer.advance(10);
  edit(0.45, 'default');
  assert.deepEqual(sent.at(-1), ['default', 0.45]);
  timer.advance(100);
  assert.equal(sent.length, 4, 'the slider must not repeat after a discrete send');
});

test('numeric slider edits coalesce while visibility and switch changes take effect immediately', () => {
  const state = { ...initialPetState(), partStates: { hat: { visible: true, opacity: 1 } } };
  const before = petSyncSnapshot(state);
  for (const [key, patch, immediate] of [
    ['partStates', { hat: { visible: false, opacity: 1 } }, true],
    ['physicsConfig', { enabled: !state.physicsConfig.enabled }, true],
    ['trackingConfig', { mirror: !state.trackingConfig.mirror }, true],
    ['physicsConfig', { hairStiffness: state.physicsConfig.hairStiffness + 0.1 }, false],
    ['trackingConfig', { headSensitivity: state.trackingConfig.headSensitivity + 0.1 }, false],
  ]) {
    const timer = createManualTimerHarness();
    let sends = 0;
    const throttle = createBridgeSyncThrottle(() => sends++, undefined, timer.schedule, timer.cancel, timer.now);
    dispatchBridgeSync(throttle, null, before);
    const after = petSyncSnapshot({ ...state, [key]: { ...state[key], ...patch } });
    dispatchBridgeSync(throttle, before, after);
    assert.equal(sends, immediate ? 2 : 1, key);
    timer.advance(40);
    assert.equal(sends, 2, key);
  }
});

test('a 125 Hz drag delivers updates near 30 Hz, including the final resting value', () => {
  const timer = createManualTimerHarness();
  const sent = [];
  let latest = 0;
  const throttle = createBridgeSyncThrottle(() => sent.push(latest), undefined, timer.schedule, timer.cancel, timer.now);
  for (let i = 1; i <= 125; i++) {
    if (i > 1) timer.advance(8);
    latest = i;
    throttle.trigger();
  }
  // The controller should keep sending intermediate samples throughout the drag.
  assert.ok(sent.length >= 25 && sent.length <= 31, `received ${sent.length} updates in one second`);
  timer.advance(40);
  assert.equal(sent[0], 1);
  assert.equal(sent.at(-1), 125);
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

test('each Pet preference change sends immediately and repeating the state sends nothing', () => {
  let state = initialPetState();
  let sends = 0;
  const sync = createPetStateSync(() => sends++);
  const update = () => sync.update(state.characterId, state.characterId, petSyncSnapshot(state));
  update();
  for (const patch of [
    { locale: 'ja' },
    { holdLastPose: true },
    { holdLastPose: false },
    { cursorEyesOnly: true },
    { head9AxisEnabled: false },
    { trackingMode: 'manual' },
    { characterId: 'idunn' },
  ]) {
    const before = sends;
    state = { ...state, ...patch };
    update();
    assert.equal(sends, before + 1, JSON.stringify(patch));
    update();
    assert.equal(sends, before + 1, 'unchanged preferences should not send a duplicate');
  }
  sync.close();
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
