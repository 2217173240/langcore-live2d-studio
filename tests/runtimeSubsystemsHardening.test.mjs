import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { createServer } from 'vite';

import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { createServerContentProcessor } from '../scripts/agent-gemini-live.mjs';
import { createObsBridgeCore } from '../server/obsBridgeCore.ts';
import { readFileSync } from 'node:fs';
import {
  applyObsOfflineAccessoryFallback,
  applyObsSnapshotAccessories,
  clearObsReceivedAccessoryCache,
  restoreAccessoriesFromObsSync,
} from '../src/bridge/obsBridgeClient.ts';
import { openMiniStageWindow } from '../src/bridge/miniStagePip.ts';
import { applyPetRemoteLiveFrame } from '../src/bridge/petPlayback.ts';
import { createLiveParamStore } from '../src/engine/liveParamStore.ts';
import { zipSync } from 'fflate';
import { loadLocalCharacterZip } from '../src/packages/localCharacterPack.ts';
import { localCharacter } from './helpers/localCharacter.mjs';
import { loadCharacterRigWithFallback } from '../src/characters/remoteRigLoader.ts';
import { AGENT_QUEUE_CAPACITY } from '../src/types/agentDriver.ts';
import {
  accessoryPartId,
  generateLocalAccessoryKey,
} from '../src/accessories/userAccessories.ts';
import { loadLocalAvatarPacks } from '../src/packages/localAvatarsFolder.ts';

const WORKSPACE = path.resolve(import.meta.dirname, '..');

async function withViteSsr(fn) {
  const vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    return await fn(vite);
  } finally {
    await vite.close();
  }
}

class MockWebSocket extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    super();
    this.url = url;
    this.readyState = MockWebSocket.CONNECTING;
    this.sent = [];
  }
  addEventListener(type, listener) {
    this.on(type, listener);
  }
  removeEventListener(type, listener) {
    this.off(type, listener);
  }
  send(raw) {
    this.sent.push(JSON.parse(String(raw)));
  }
  close() {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.emit('close');
  }
}

class MockObsWs extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
    this.sent = [];
  }
  send(data) {
    this.sent.push(JSON.parse(String(data)));
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

function makeObsSnapshot(characterId) {
  return {
    characterId,
    packageRepos: [],
    activeExpressionId: 'default',
    partStates: {},
    physicsConfig: { enabled: true, hairElasticity: 1, bodySway: 1, eyeBlinkAuto: true },
    view: { zoom: 1, panX: 0, panY: 0 },
  };
}

function createAgentDriver(wsHolder) {
  const prevWs = globalThis.WebSocket;
  globalThis.WebSocket = class extends MockWebSocket {
    constructor(url) {
      super(url);
      wsHolder.push(this);
    }
  };
  const engine = new AgentDriverEngine({
    role: 'studio',
    getCanvas: () => null,
    getCapabilities: () => ({
      role: 'studio',
      characterId: 'demo',
      characters: ['demo'],
      expressions: ['default'],
      props: [],
      paused: false,
    }),
  });
  return {
    engine,
    restore: () => {
      engine.dispose();
      globalThis.WebSocket = prevWs;
    },
  };
}

test('AgentDriver emits active clip id on mode=interrupt and emits interrupted for dropped queue entries', async () => {
  const sockets = [];
  const { engine, restore } = createAgentDriver(sockets);
  try {
    engine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
    const ws = sockets[0];
    ws.readyState = MockWebSocket.OPEN;
    ws.emit('open');

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'clip-A',
        mode: 'queue',
        allowAudio: true,
        allowRecord: false,
        payload: { durationSec: 10 },
      }),
    });
    await new Promise((r) => setTimeout(r, 0));

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'clip-Q1',
        mode: 'queue',
        allowAudio: true,
        allowRecord: false,
        payload: { durationSec: 10 },
      }),
    });

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'clip-B',
        mode: 'interrupt',
        allowAudio: true,
        allowRecord: false,
        payload: { durationSec: 10 },
      }),
    });
    await new Promise((r) => setTimeout(r, 0));

    const interruptedIds = ws.sent
      .filter((m) => m.type === 'event' && m.event === 'interrupted')
      .map((m) => m.requestId);
    assert.deepEqual(interruptedIds, ['clip-A', 'clip-Q1']);
  } finally {
    restore();
  }
});

test('a late close from an old connection leaves the replacement accepting work', () => {
  const sockets = [];
  const { engine, restore } = createAgentDriver(sockets);
  try {
    const endpoint = 'ws://127.0.0.1:1/ws/agent-driver?role=studio';
    engine.connect(endpoint);
    const [old] = sockets;
    old.readyState = MockWebSocket.CLOSING;
    engine.connect(endpoint);
    const replacement = sockets[1];
    replacement.readyState = MockWebSocket.OPEN;
    replacement.emit('open');
    old.emit('close');
    for (const socket of [replacement, old]) {
      socket.emit('message', { data: JSON.stringify({
        type: 'state', requestId: 'listen', payload: { state: socket === old ? 'idle' : 'listening' },
      }) });
    }
    assert.equal(engine.getSemanticState(), 'listening');
    assert.deepEqual(replacement.sent.filter(m => m.type === 'event').map(m => m.state), ['listening']);
  } finally {
    restore();
  }
});

test('AgentDriver emits interrupted when playback queue overflows', async () => {
  const sockets = [];
  const { engine, restore } = createAgentDriver(sockets);
  try {
    engine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
    const ws = sockets[0];
    ws.readyState = MockWebSocket.OPEN;
    ws.emit('open');

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'active-0',
        mode: 'queue',
        allowAudio: true,
        allowRecord: false,
        payload: { durationSec: 10 },
      }),
    });
    await new Promise((r) => setTimeout(r, 0));

    for (let i = 1; i <= AGENT_QUEUE_CAPACITY + 1; i++) {
      ws.emit('message', {
        data: JSON.stringify({
          type: 'perform',
          requestId: `q-${i}`,
          mode: 'queue',
          allowAudio: true,
          allowRecord: false,
          payload: { durationSec: 10 },
        }),
      });
    }

    const overflowInterrupted = ws.sent
      .filter((m) => m.type === 'event' && m.event === 'interrupted')
      .map((m) => m.requestId);
    assert.deepEqual(overflowInterrupted, ['q-1']);
  } finally {
    restore();
  }
});

test('Gemini Live content processor bounds PCM and transcript buffers', async () => {
  let performed = null;
  let finished = 0;
  const warnings = [];
  const processor = createServerContentProcessor({
    maxPcmBytes: 10,
    maxTranscriptChars: 8,
    log: (msg) => warnings.push(msg),
    onFinishTurn: () => {
      finished += 1;
    },
    sendBridge: async (_method, pathname, body) => {
      if (pathname === '/api/agent/perform') performed = body;
      return { ok: true, status: 200, data: {} };
    },
  });

  await processor.handleServerContent({
    modelTurn: {
      parts: [{ inlineData: { data: Buffer.alloc(16, 1).toString('base64') } }],
    },
    outputTranscription: { text: '1234567890abcdef' },
    turnComplete: true,
  });

  assert.equal(finished, 1);
  assert.ok(performed);
  assert.equal(performed.speech.text, '12345678');
  const wavBuf = Buffer.from(performed.speech.audioBase64, 'base64');
  assert.equal(wavBuf.length, 44 + 10);
  assert.ok(warnings.some((w) => w.includes('PCM')));
  assert.ok(warnings.some((w) => w.includes('Transcript')));
});

test('obsBridgeCore clears cachedFrame whenever primaryStudio changes', () => {
  const core = createObsBridgeCore();
  const s1 = new MockObsWs();
  const s2 = new MockObsWs();
  const obs = new MockObsWs();

  core.handleWsConnection(s1, 'studio');
  s1.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-a') }));
  s1.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 100, params: [1, 2] } }));

  // Studio 2 connecting takes primary and clears studio 1's cached frame.
  core.handleWsConnection(s2, 'studio');
  s2.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-b') }));
  core.handleWsConnection(obs, 'obs');
  assert.equal(
    obs.sent.some((m) => m.type === 'frame:params'),
    false
  );

  // Studio 1 promotes itself via state:sync after studio 2 sent a frame.
  s2.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 200, params: [3, 4] } }));
  s1.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-a-2') }));
  const obs2 = new MockObsWs();
  core.handleWsConnection(obs2, 'obs');
  assert.equal(
    obs2.sent.some((m) => m.type === 'frame:params'),
    false
  );

  // Primary disconnects with fallback studio still connected -> clears cachedFrame.
  s1.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 300, params: [5, 6] } }));
  s1.close();
  const obs3 = new MockObsWs();
  core.handleWsConnection(obs3, 'obs');
  assert.equal(
    obs3.sent.some((m) => m.type === 'frame:params'),
    false
  );
  core.dispose();
});

test('restoreAccessoriesFromObsSync revokes blob URL when cache clears mid-await', async () => {
  const origFetch = globalThis.fetch;
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const revoked = [];
  let releaseFetch;
  const item = {
    key: '0123456789abcdef',
    libraryId: null,
    name: 'hat',
    anchor: 'head',
    placement: { x: 0, y: 0, size: 1 },
    src: 'data:image/png;base64,AAAA',
    width: 32,
    height: 32,
  };

  // Pre-createObjectURL clear returns empty without allocating or revoking a blob URL.
  globalThis.fetch = () =>
    new Promise((resolve) => {
      releaseFetch = () =>
        resolve({
          blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
        });
    });
  URL.createObjectURL = () => 'blob:stale-obs-accessory-pre';
  URL.revokeObjectURL = (url) => revoked.push(url);

  try {
    const pendingPre = restoreAccessoriesFromObsSync([item]);
    clearObsReceivedAccessoryCache();
    releaseFetch();
    assert.deepEqual(await pendingPre, []);
    assert.deepEqual(revoked, []);

    // Post-createObjectURL clear immediately revokes the newly minted blob URL.
    globalThis.fetch = async () => ({
      blob: async () => new Blob([new Uint8Array([4, 5, 6])], { type: 'image/png' }),
    });
    URL.createObjectURL = () => {
      clearObsReceivedAccessoryCache();
      return 'blob:stale-obs-accessory-post';
    };
    assert.deepEqual(await restoreAccessoriesFromObsSync([item]), []);
    assert.deepEqual(revoked, ['blob:stale-obs-accessory-post']);
  } finally {
    globalThis.fetch = origFetch;
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    clearObsReceivedAccessoryCache();
  }
});

function localAccessory(index) {
  const rig = JSON.parse(readFileSync(path.join(WORKSPACE, 'public/model/rig.json'), 'utf8'));
  const { id, src } = rig.parts[index];
  const png = readFileSync(path.join(WORKSPACE, 'public', src));
  return {
    key: generateLocalAccessoryKey(),
    libraryId: null,
    name: id,
    anchor: 'head',
    placement: { x: 0, y: 0, size: 1 },
    src: 'data:image/png;base64,' + png.toString('base64'),
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
  };
}

test('OBS restores share one live URL per image and release it when removed', async (t) => {
  t.after(clearObsReceivedAccessoryCache);
  const a = localAccessory(0);
  const b = localAccessory(1);
  const stale = restoreAccessoriesFromObsSync([a]);
  const newer = restoreAccessoriesFromObsSync([b]);
  assert.deepEqual(await stale, []);
  const [live] = await newer;
  assert.ok(resolveObjectURL(live.src));
  const pending = restoreAccessoriesFromObsSync([a]);
  const current = restoreAccessoriesFromObsSync([a, { ...a, key: generateLocalAccessoryKey() }]);
  assert.deepEqual(await pending, []);
  const [first, second] = await current;
  assert.equal(resolveObjectURL(live.src), undefined);
  assert.equal(first.src, second.src);
  assert.ok(resolveObjectURL(first.src));
  assert.equal((await restoreAccessoriesFromObsSync([a]))[0].src, first.src);
  await restoreAccessoriesFromObsSync([]);
  assert.equal(resolveObjectURL(first.src), undefined);
});

test('OBS ignores obsolete restores even when the newest snapshot reuses the displayed image', async (t) => {
  t.after(clearObsReceivedAccessoryCache);
  const a = localAccessory(0);
  const b = localAccessory(1);
  let worn = [];
  const target = {
    seqRef: { current: 0 },
    lastAppliedKeys: { accessories: null },
    onApply: next => { worn = next; },
  };
  const apply = accessories => applyObsSnapshotAccessories({
    ...target, accessories, seq: ++target.seqRef.current,
  });

  await apply([a]);
  const url = worn[0].src;
  const pending = apply([b]);
  assert.equal(await apply([{ ...a }]), 'skipped');
  assert.equal(await pending, 'stale');
  assert.ok(resolveObjectURL(url));
  assert.equal(worn[0].src, url);

  const disconnected = apply([b]);
  target.seqRef.current++;
  assert.equal(await disconnected, 'stale');
  assert.ok(resolveObjectURL(url));

  const delayed = apply([b]);
  applyObsOfflineAccessoryFallback({ ...target, fallback: [] });
  assert.equal(await delayed, 'stale');
  assert.deepEqual(worn, []);
  assert.equal(resolveObjectURL(url), undefined);
  assert.equal(await apply([a]), 'applied');
  assert.ok(resolveObjectURL(worn[0].src));

  // Clearing the list has no image to await. Its cache and applied state must still agree.
  const clearing = apply([]);
  const reconnect = apply([a]);
  await Promise.all([clearing, reconnect]);
  assert.equal(worn[0].key, a.key);
  assert.ok(resolveObjectURL(worn[0].src));
  assert.equal(await apply([]), 'applied');
  assert.deepEqual(worn, []);
});

test('AgentDriver emits interrupted for startingClipReq awaiting visemes', () => {
  const sockets = [];
  const { engine, restore } = createAgentDriver(sockets);
  try {
    engine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
    const ws = sockets[0];
    ws.readyState = MockWebSocket.OPEN;
    ws.emit('open');

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'starting-viseme-1',
        mode: 'queue',
        allowAudio: true,
        allowRecord: false,
        payload: { speech: { text: 'hello world' }, durationSec: 2 },
      }),
    });
    engine.interrupt(undefined, false);

    const interruptedIds = ws.sent
      .filter((m) => m.type === 'event' && m.event === 'interrupted')
      .map((m) => m.requestId);
    assert.deepEqual(interruptedIds, ['starting-viseme-1']);
  } finally {
    restore();
  }
});

test('sarWorkshopStore closes late IDBDatabase arriving after onblocked rejection', async () => {
  await withViteSsr(async (vite) => {
    const { listItems } = await vite.ssrLoadModule('/src/sarCard/sarWorkshopStore.ts');
    const origIdb = globalThis.indexedDB;
    let closed = false;
    let req;
    globalThis.indexedDB = {
      open: () => {
        req = {
          result: {
            objectStoreNames: { contains: () => true },
            close: () => {
              closed = true;
            },
          },
          onupgradeneeded: null,
          onblocked: null,
          onsuccess: null,
          onerror: null,
        };
        queueMicrotask(() => {
          req.onblocked?.();
          req.onsuccess?.();
        });
        return req;
      },
    };
    try {
      await assert.rejects(() => listItems(), /blocked/i);
      assert.equal(closed, true);
    } finally {
      globalThis.indexedDB = origIdb;
    }
  });
});

test('openMiniStageWindow closes pipWindow if setup throws after requestWindow resolves', async () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  let closed = false;

  const fakePipWindow = {
    closed: false,
    close() {
      closed = true;
      this.closed = true;
    },
    document: {
      head: { appendChild() {} },
      documentElement: {
        setAttribute() {
          throw new Error('setup boom');
        },
        style: {},
        lang: 'en',
      },
      body: { style: {} },
      createElement: () => ({}),
      title: '',
    },
  };

  globalThis.window = {
    documentPictureInPicture: {
      requestWindow: async () => fakePipWindow,
    },
  };
  globalThis.document = {
    title: 'Studio',
    head: { querySelectorAll: () => [] },
    documentElement: { lang: 'en' },
  };

  try {
    await assert.rejects(() => openMiniStageWindow({ theme: 'dark' }), /setup boom/);
    assert.equal(closed, true);
  } finally {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
  }
});

test('applyPetRemoteLiveFrame filters out non-finite values in mouthOnly and full modes', () => {
  const working = {
    ParamMouthOpenY: 0.25,
    ParamAngleX: 5,
    ParamEyeLOpen: 1,
  };
  applyPetRemoteLiveFrame(
    working,
    {
      ts: 1000,
      mouthOnly: true,
      params: { ParamMouthOpenY: Number.NaN, ParamMouthForm: Number.POSITIVE_INFINITY },
    },
    1050
  );
  assert.equal(working.ParamMouthOpenY, 0.25);
  assert.equal('ParamMouthForm' in working, false);

  applyPetRemoteLiveFrame(
    working,
    {
      ts: 1000,
      mouthOnly: false,
      params: {
        ParamAngleX: Number.NaN,
        ParamEyeLOpen: 0.4,
        ParamMouthOpenY: Number.NEGATIVE_INFINITY,
      },
    },
    1050
  );
  assert.equal(working.ParamAngleX, 5);
  assert.equal(working.ParamEyeLOpen, 0.4);
  assert.equal(working.ParamMouthOpenY, 0.25);
});

test('liveParamStore skips sibling listener unsubscribed during flush', () => {
  const store = createLiveParamStore({ ParamAngleX: 0 });
  const calls = [];
  let unsub2 = () => {};
  store.subscribe('ParamAngleX', () => {
    calls.push('l1');
    unsub2();
  });
  unsub2 = store.subscribe('ParamAngleX', () => {
    calls.push('l2');
  });

  store.patch({ ParamAngleX: 10 });
  assert.deepEqual(calls, ['l1']);
});

test('generateLocalAccessoryKey emits distinct valid 16-hex-char keys', () => {
  const k1 = generateLocalAccessoryKey();
  const k2 = generateLocalAccessoryKey();
  assert.match(k1, /^[0-9a-f]{16}$/);
  assert.match(k2, /^[0-9a-f]{16}$/);
  assert.notEqual(k1, k2);
  assert.equal(accessoryPartId('head', k1), `prop_user_hat_${k1}`);
  assert.notEqual(accessoryPartId('head', k1), accessoryPartId('head', k2));
});

test('loadLocalAvatarPacks normalizes reservedIds and enforces response byte caps', async () => {
  const resReserved = await loadLocalAvatarPacks({
    indexUrl: 'https://example.test/avatars/index.json',
    reservedIds: new Set(['DemoHero']),
    fetch: async (url) => {
      if (url.endsWith('/index.json')) {
        return new Response(JSON.stringify({ packs: ['hero'] }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/pack.json')) {
        return new Response(JSON.stringify({ id: 'demohero', name: 'Demo' }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`unexpected ${url}`);
    },
  });
  assert.equal(resReserved.packs.length, 0);
  assert.match(resReserved.failures[0].reason, /duplicate character id/i);

  const resOversized = await loadLocalAvatarPacks({
    indexUrl: 'https://example.test/avatars/index.json',
    reservedIds: new Set(),
    fetch: async () =>
      new Response('{}', {
        headers: {
          'content-type': 'application/json',
          'content-length': String(10 * 1024 * 1024),
        },
      }),
  });
  assert.equal(resOversized.packs.length, 0);
  assert.match(resOversized.failures[0].reason, /maximum allowed size/i);
});

test('obsBridgeCore ignores frames from a newly promoted primary until it sends state:sync', () => {
  const core = createObsBridgeCore();
  const s1 = new MockObsWs();
  const s2 = new MockObsWs();
  const obs = new MockObsWs();

  // Before any state:sync has ever been sent, frames from primary relay normally.
  core.handleWsConnection(obs, 'obs');
  core.handleWsConnection(s1, 'studio');
  s1.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 10, params: [1] } }));
  assert.deepEqual(obs.sent.at(-1), { type: 'frame:params', frame: { ts: 10, params: [1] } });

  // Once s1 publishes state:sync, connecting s2 must NOT let s2 stream onto s1's cachedState before syncing.
  s1.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-a') }));
  core.handleWsConnection(s2, 'studio');
  const countAfterConnect = obs.sent.length;
  s2.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 20, params: [2] } }));
  assert.equal(obs.sent.length, countAfterConnect);

  // After s2 sends state:sync, its frames relay normally.
  s2.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-b') }));
  s2.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 30, params: [3] } }));
  assert.deepEqual(obs.sent.at(-1), { type: 'frame:params', frame: { ts: 30, params: [3] } });

  // Closing s2 promotes s1 back; s1's frames stay blocked until s1 sends a fresh state:sync.
  s2.close();
  const countAfterPromote = obs.sent.length;
  s1.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 40, params: [4] } }));
  assert.equal(obs.sent.length, countAfterPromote);
  s1.emit('message', JSON.stringify({ type: 'state:sync', state: makeObsSnapshot('char-a') }));
  s1.emit('message', JSON.stringify({ type: 'frame:params', frame: { ts: 50, params: [5] } }));
  assert.deepEqual(obs.sent.at(-1), { type: 'frame:params', frame: { ts: 50, params: [5] } });
  core.dispose();
});

test('AgentDriver falls back to viseme-only when audioEl.play() hangs past the start timeout', async () => {
  const sockets = [];
  const { engine, restore } = createAgentDriver(sockets);
  const origAudio = globalThis.Audio;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const scheduled = [];
  let pausedCalls = 0;

  globalThis.Audio = class HangingAudio {
    constructor() {
      this.crossOrigin = '';
      this.preload = '';
      this.src = '';
      this.ended = false;
      this.paused = true;
      this.error = null;
      this.currentTime = 0;
      this.duration = 0.5;
    }
    addEventListener() {}
    removeEventListener() {}
    play() {
      return new Promise(() => {});
    }
    pause() {
      pausedCalls += 1;
    }
  };
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === 8000) {
      const handle = { id: scheduled.length + 1, fn, ms, cleared: false };
      scheduled.push(handle);
      return handle;
    }
    return origSetTimeout(fn, ms, ...args);
  };
  globalThis.clearTimeout = (handle) => {
    if (handle && typeof handle === 'object' && 'cleared' in handle) {
      handle.cleared = true;
      return;
    }
    return origClearTimeout(handle);
  };

  try {
    engine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
    const ws = sockets[0];
    ws.readyState = MockWebSocket.OPEN;
    ws.emit('open');

    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'hang-play-1',
        mode: 'queue',
        allowAudio: true,
        allowRecord: false,
        payload: {
          durationSec: 0.5,
          speech: { audioUrl: 'https://example.test/hang.wav', text: 'hi' },
        },
      }),
    });

    await new Promise((r) => origSetTimeout(r, 20));
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].ms, 8000);
    assert.equal(ws.sent.some((m) => m.type === 'event' && m.event === 'started'), false);

    scheduled[0].fn();
    await new Promise((r) => origSetTimeout(r, 20));

    const started = ws.sent.find((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'hang-play-1');
    assert.ok(started, 'clip should emit started after play() timeout fallback');
    assert.match(started.detail, /timed out/i);
    assert.ok(pausedCalls >= 1);

    // Second hanging clip interrupted before timeout must clear its timer cleanly.
    ws.emit('message', {
      data: JSON.stringify({
        type: 'perform',
        requestId: 'hang-play-2',
        mode: 'interrupt',
        allowAudio: true,
        allowRecord: false,
        payload: {
          durationSec: 0.5,
          speech: { audioUrl: 'https://example.test/hang2.wav', text: 'bye' },
        },
      }),
    });
    await new Promise((r) => origSetTimeout(r, 20));
    assert.equal(scheduled.length, 2);
    engine.interrupt(undefined, false);
    assert.equal(scheduled[1].cleared, true);
  } finally {
    globalThis.Audio = origAudio;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    restore();
  }
});

test('a local rig preparation failure is suppressed only when the load was cancelled', async t => {
  const [pack] = await loadLocalCharacterZip(new Blob([zipSync(localCharacter())]));
  t.after(() => pack.localSource.revoke());
  const failure = new Error('preparation failed');
  const run = cancel => {
    const controller = new AbortController();
    return loadCharacterRigWithFallback({
      pack,
      signal: controller.signal,
      prepareManifest() {
        if (cancel) controller.abort();
        throw failure;
      },
      loadIntoRenderer: () => assert.fail('failed preparation must never reach the renderer'),
    });
  };
  await assert.rejects(run(false), error => error === failure);
  assert.equal(await run(true), null);
});
