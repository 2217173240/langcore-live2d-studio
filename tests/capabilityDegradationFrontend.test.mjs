import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { createServer } from 'vite';
import {
  ObsBridgeSocket,
  clearObsSentAccessoryCache,
  prepareAccessoriesForObsSync,
} from '../src/bridge/obsBridgeClient.ts';
import { MAX_OBS_ACCESSORY_DATA_URL_BYTES } from '../src/types/obsBridge.ts';
import { fetchGitHubPackage, fetchSandboxPluginSource } from '../src/packages/githubPackageRepo.ts';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { UPLOAD_EXPORT_TIMEOUT_MS } from '../src/types/agentDriver.ts';

const WORKSPACE = path.resolve(import.meta.dirname, '..');

async function withViteSsr(fn, define) {
  const vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    ...(define ? { define } : {}),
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
    this.sent.push(raw);
  }

  close() {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.emit('close');
  }
}

function installMockDocument(t) {
  const prevDoc = globalThis.document;
  const listeners = new Map();
  const doc = {
    hidden: false,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emit(type) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
  };
  globalThis.document = doc;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  });
  return doc;
}

function installMockWindow(t) {
  const prevWin = globalThis.window;
  globalThis.window = {
    location: { protocol: 'http:', host: '127.0.0.1:5173' },
  };
  t.after(() => {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  });
}

test('obsBridgeClient retries transient blob errors and caches deterministic oversize rejections', async (t) => {
  clearObsSentAccessoryCache();
  t.after(() => clearObsSentAccessoryCache());

  const prevFileReader = globalThis.FileReader;
  let readerResult = 'data:image/png;base64,AAAA';
  let readerShouldFail = false;
  globalThis.FileReader = class {
    readAsDataURL() {
      queueMicrotask(() => {
        if (readerShouldFail) {
          this.onerror?.();
        } else {
          this.result = readerResult;
          this.onload?.();
        }
      });
    }
  };
  t.after(() => {
    if (prevFileReader === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = prevFileReader;
  });

  const transientItem = { key: 'a', anchor: 'head', src: 'blob:transient-1', x: 0, y: 0, scale: 1 };
  let transientHits = 0;
  const oversizeItem = { key: 'b', anchor: 'head', src: 'blob:oversize-1', x: 0, y: 0, scale: 1 };
  let oversizeHits = 0;

  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === transientItem.src) {
      transientHits += 1;
      if (transientHits === 1) return new Response(null, { status: 503 });
      if (transientHits === 2) throw new Error('temporary read failure');
      if (transientHits === 3) {
        readerShouldFail = true;
        return new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
      }
      readerShouldFail = false;
      return new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
    }
    if (url === oversizeItem.src) {
      oversizeHits += 1;
      return new Response(
        new Blob([new Uint8Array(MAX_OBS_ACCESSORY_DATA_URL_BYTES + 1)], { type: 'image/png' })
      );
    }
    throw new Error(`unexpected url ${url}`);
  });

  assert.deepEqual(await prepareAccessoriesForObsSync([transientItem]), []);
  assert.deepEqual(await prepareAccessoriesForObsSync([transientItem]), []);
  assert.deepEqual(await prepareAccessoriesForObsSync([transientItem]), []);
  const recovered = await prepareAccessoriesForObsSync([transientItem]);
  assert.equal(transientHits, 4);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].src, readerResult);

  assert.deepEqual(await prepareAccessoriesForObsSync([oversizeItem]), []);
  assert.deepEqual(await prepareAccessoriesForObsSync([oversizeItem]), []);
  assert.equal(oversizeHits, 1, 'oversize blob rejection must be memoized');
});

test('petBridgeClient guards non-DEV POST helpers and recovers from sync WS throw with bounded cooldown', async (t) => {
  installMockWindow(t);
  const doc = installMockDocument(t);
  const fetchMock = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected fetch outside DEV'));

  await withViteSsr(
    async (vite) => {
      const { requestOpenPet, requestClosePet, requestPetCommand } = await vite.ssrLoadModule(
        '/src/bridge/petBridgeClient.ts'
      );
      assert.deepEqual(await requestOpenPet({}), { ok: false, error: 'DEV_ONLY' });
      assert.deepEqual(await requestClosePet(), { ok: false, error: 'DEV_ONLY' });
      assert.deepEqual(await requestPetCommand('toggle-lock'), { ok: false, error: 'DEV_ONLY' });
    },
    { 'import.meta.env.DEV': 'false' }
  );
  assert.equal(fetchMock.mock.callCount(), 0);

  await withViteSsr(async (vite) => {
    const { PetBridgeSocket } = await vite.ssrLoadModule('/src/bridge/petBridgeClient.ts');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const prevWs = globalThis.WebSocket;
    t.after(() => {
      globalThis.WebSocket = prevWs;
    });

    const attempts = [];
    let failSync = true;
    globalThis.WebSocket = class extends MockWebSocket {
      constructor(url) {
        super(url);
        attempts.push(this);
        if (failSync) {
          throw new Error('sync ws failure');
        }
      }
    };

    const connChanges = [];
    const sock = new PetBridgeSocket('studio', () => {}, (connected) => connChanges.push(connected));
    t.after(() => sock.dispose());

    assert.equal(attempts.length, 1);
    assert.deepEqual(connChanges, [false]);

    // Exhaust 6 scheduled retries; further timer ticks must pause instead of looping forever.
    for (let i = 0; i < 10; i++) {
      t.mock.timers.tick(5000);
    }
    assert.equal(attempts.length, 7, 'initial attempt + 6 bounded retries before pausing');

    // visibilitychange resumes reconnect after pause.
    failSync = false;
    doc.hidden = false;
    doc.emit('visibilitychange');
    assert.equal(attempts.length, 8);
    attempts[7].readyState = MockWebSocket.OPEN;
    attempts[7].emit('open');
    assert.equal(connChanges.at(-1), true);

    // A stale CLOSED socket followed by a sync throw in reconnect() clears this.ws so visibilitychange resumes.
    attempts[7].readyState = MockWebSocket.CLOSED;
    failSync = true;
    sock.reconnect();
    assert.equal(attempts.length, 9);
    for (let i = 0; i < 10; i++) {
      t.mock.timers.tick(5000);
    }
    assert.equal(attempts.length, 15, 'second burst pauses after 6 bounded retries');
    failSync = false;
    doc.hidden = false;
    doc.emit('visibilitychange');
    assert.equal(attempts.length, 16, 'visibilitychange resumes after stale CLOSED socket + sync throw');
  });
});

test('obsBridgeClient pauses reconnect after consecutive failures and resumes on visibilitychange', (t) => {
  installMockWindow(t);
  const doc = installMockDocument(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prevWs = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = prevWs;
  });

  const attempts = [];
  let refuse = true;
  globalThis.WebSocket = class extends MockWebSocket {
    constructor(url) {
      super(url);
      attempts.push(this);
      if (refuse) throw new Error('refused');
    }
  };

  const connections = [];
  const sock = new ObsBridgeSocket('obs', () => {}, connected => connections.push(connected));
  t.after(() => sock.dispose());
  assert.equal(connections.at(-1), false, 'an unavailable socket must release standalone OBS startup');

  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(6000);
  }
  assert.equal(attempts.length, 7, 'initial attempt + 6 bounded retries before pausing');

  refuse = false;
  doc.hidden = false;
  doc.emit('visibilitychange');
  assert.equal(attempts.length, 8, 'visibilitychange must resume paused reconnect');
  attempts[7].readyState = MockWebSocket.OPEN;
  attempts[7].emit('open');

  assert.equal(connections.at(-1), true);
  // Stale CLOSED socket + sync throw inside reconnect() must clear this.ws so visibilitychange resumes.
  attempts[7].readyState = MockWebSocket.CLOSED;
  refuse = true;
  sock.reconnect();
  assert.equal(connections.at(-1), false);
  assert.equal(attempts.length, 9);
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(6000);
  }
  assert.equal(attempts.length, 15, 'second burst pauses after 6 bounded retries');
  refuse = false;
  doc.hidden = false;
  doc.emit('visibilitychange');
  assert.equal(attempts.length, 16, 'visibilitychange resumes after stale CLOSED socket + sync throw');
});

test('ObsBridgeSocket and PetBridgeSocket ignore stale close events after reconnect replaces a CLOSING socket', async (t) => {
  installMockWindow(t);
  installMockDocument(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prevWs = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = prevWs;
  });

  // 1. ObsBridgeSocket
  const obsSockets = [];
  globalThis.WebSocket = class extends MockWebSocket {
    constructor(url) {
      super(url);
      obsSockets.push(this);
    }
  };
  const obsConnChanges = [];
  const obsSock = new ObsBridgeSocket('studio', () => {}, (c) => obsConnChanges.push(c));
  t.after(() => obsSock.dispose());

  obsSockets[0].readyState = MockWebSocket.CLOSING;
  obsSock.reconnect();
  assert.equal(obsSockets.length, 2);
  obsSockets[1].readyState = MockWebSocket.OPEN;
  obsSockets[1].emit('open');
  assert.deepEqual(obsConnChanges, [true]);

  // Stale close from the superseded CLOSING socket must not mark ws2 disconnected or schedule reconnect.
  obsSockets[0].readyState = MockWebSocket.CLOSED;
  obsSockets[0].emit('close');
  assert.deepEqual(obsConnChanges, [true]);
  assert.equal(obsSock.isOpen(), true);
  t.mock.timers.tick(10_000);
  assert.equal(obsSockets.length, 2, 'stale close must not schedule a duplicate ObsBridgeSocket connection');

  // 2. PetBridgeSocket
  await withViteSsr(async (vite) => {
    const { PetBridgeSocket } = await vite.ssrLoadModule('/src/bridge/petBridgeClient.ts');
    const petSockets = [];
    globalThis.WebSocket = class extends MockWebSocket {
      constructor(url) {
        super(url);
        petSockets.push(this);
      }
    };
    const petConnChanges = [];
    const petSock = new PetBridgeSocket('studio', () => {}, (c) => petConnChanges.push(c));
    t.after(() => petSock.dispose());

    petSockets[0].readyState = MockWebSocket.CLOSING;
    petSock.reconnect();
    assert.equal(petSockets.length, 2);
    petSockets[1].readyState = MockWebSocket.OPEN;
    petSockets[1].emit('open');
    assert.deepEqual(petConnChanges, [true]);

    petSockets[0].readyState = MockWebSocket.CLOSED;
    petSockets[0].emit('close');
    assert.deepEqual(petConnChanges, [true]);
    t.mock.timers.tick(10_000);
    assert.equal(petSockets.length, 2, 'stale close must not schedule a duplicate PetBridgeSocket connection');
  });
});

test('bridgeDiscovery clears transient HEAD failure instead of caching advertised([])', async (t) => {
  const { discoverBridges } = await import('../src/bridge/bridgeDiscovery.ts?transient-retry-test');
  const prevWin = globalThis.window;
  globalThis.window = { performance: { getEntriesByType: () => [{ serverTiming: undefined }] } };
  t.after(() => {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  });

  let callCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    callCount += 1;
    if (callCount === 1) throw new Error('network blip');
    return new Response(null, { headers: { 'Server-Timing': 'langcore-obs' } });
  });

  const flush = () => new Promise((resolve) => setImmediate(resolve));

  const firstReports = [];
  discoverBridges((result) => firstReports.push(result));
  await flush();
  assert.deepEqual(firstReports, [{ iphone: false, obs: false }]);
  assert.equal(callCount, 1, 'transient error must not storm an immediate second probe');

  const secondReports = [];
  discoverBridges((result) => secondReports.push(result));
  await flush();
  assert.equal(callCount, 2, 'subsequent discovery must retry after transient failure');
  assert.deepEqual(secondReports, [{ iphone: false, obs: true }]);
});

test('githubPackageRepo times out a hung mirror and falls over to the alternate CDN', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pinnedSpec = 'demo/pkg@1111111111111111111111111111111111111111';
  const requestedJsonUrls = [];
  const jsonFetch = (url, init) => {
    requestedJsonUrls.push(url);
    if (requestedJsonUrls.length === 1) {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    return Promise.resolve(
      new Response(JSON.stringify({ schema: 1, name: 'Demo Pkg' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
  };

  const pendingPkg = fetchGitHubPackage(pinnedSpec, jsonFetch);
  await Promise.resolve();
  assert.equal(requestedJsonUrls.length, 1);
  // Advance past the 15s per-attempt timeout so mirror #1 aborts and mirror #2 runs.
  t.mock.timers.tick(15_001);
  const pkg = await pendingPkg;
  assert.equal(requestedJsonUrls.length, 2);
  assert.equal(pkg.name, 'Demo Pkg');

  const requestedTextUrls = [];
  const textFetch = (url, init) => {
    requestedTextUrls.push(url);
    if (requestedTextUrls.length === 1) {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    return Promise.resolve(new Response('export default 1;', { status: 200 }));
  };

  const pendingText = fetchSandboxPluginSource(
    {
      kind: 'sandbox',
      id: 'demo-plugin',
      key: `${pinnedSpec}:plugin:demo-plugin`,
      name: 'Demo Plugin',
      names: {},
      description: '',
      repoSpec: pinnedSpec,
      repoUrl: 'https://github.com/demo/pkg',
      entryPath: 'plugin/index.js',
      entryUrl: 'https://cdn.jsdelivr.net/gh/demo/pkg@1111111111111111111111111111111111111111/plugin/index.js',
      sourceUrl: 'https://github.com/demo/pkg/blob/1111111111111111111111111111111111111111/plugin/index.js',
      uiMode: 'headless',
      widgetWidth: 280,
      widgetHeight: 180,
      permissions: [],
    },
    textFetch
  );
  await Promise.resolve();
  assert.equal(requestedTextUrls.length, 1);
  t.mock.timers.tick(15_001);
  const source = await pendingText;
  assert.equal(requestedTextUrls.length, 2);
  assert.equal(source, 'export default 1;');
});

test('a reconnected renderer reports recording failures for the correct playback and drops late results', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const doc = installMockDocument(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prevWs = globalThis.WebSocket;
  const prevRecorder = globalThis.MediaRecorder;
  t.after(() => {
    globalThis.WebSocket = prevWs;
    if (prevRecorder === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = prevRecorder;
  });

  const sockets = [];
  let refuseWs = true;
  globalThis.WebSocket = class extends MockWebSocket {
    constructor(url) {
      super(url);
      sockets.push(this);
      if (refuseWs) throw new Error('ws refused');
    }
  };
  const reconnectEngine = new AgentDriverEngine({
    role: 'studio',
    getCanvas: () => ({ captureStream: () => ({ getVideoTracks: () => [] }) }),
    getCapabilities: () => ({
      role: 'studio',
      characterId: 'demo',
      availableCharacters: ['demo'],
      expressions: ['default'],
      props: [],
      canRecord: true,
    }),
  });
  reconnectEngine.connect('ws://127.0.0.1:1/ws/agent-driver?role=studio');
  for (let i = 0; i < 12; i++) {
    t.mock.timers.tick(10_000);
  }
  assert.equal(sockets.length, 7, 'initial attempt + 6 bounded retries before pausing');
  refuseWs = false;
  doc.hidden = false;
  doc.emit('visibilitychange');
  assert.equal(sockets.length, 8, 'visibilitychange must resume agentDriver reconnect');
  const activeWs = sockets[7];
  activeWs.readyState = MockWebSocket.OPEN;
  activeWs.emit('open');

  let resolveLateFetch = null;
  const uploads = [];
  t.mock.method(globalThis, 'fetch', (url, init) => {
    const destination = new URL(url, 'http://localhost');
    uploads.push([destination.pathname, destination.searchParams.get('path'),
      destination.searchParams.get('playbackId'), init.body.size]);
    if (uploads.length === 2) {
      return new Promise((resolve) => {
        resolveLateFetch = resolve;
      });
    }
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  });

  let lastRecorder = null;
  let stopShouldThrow = false;
  globalThis.MediaRecorder = class {
    static isTypeSupported() {
      return true;
    }
    constructor() {
      this.state = 'inactive';
      this.mimeType = 'video/webm';
      this.ondataavailable = null;
      this.onerror = null;
      this.onstop = null;
      lastRecorder = this;
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      if (stopShouldThrow) throw new Error('stop boom');
      this.state = 'inactive';
      this.onstop?.();
    }
  };

  const sentEvents = () =>
    activeWs.sent.map((raw) => JSON.parse(raw)).filter((m) => m.type === 'event');

  const perform = async (requestId, encodeError = false) => {
    activeWs.emit('message', { data: JSON.stringify({
      type: 'perform', requestId, playbackId: 'take-' + requestId, mode: 'queue',
      allowAudio: true, allowRecord: true,
      payload: { durationSec: 0.25, record: { outputPath: requestId + '.webm' } },
    }) });
    assert.equal(lastRecorder.state, 'recording');
    lastRecorder.onstart?.();
    lastRecorder.ondataavailable({ data: new Blob([new Uint8Array([1, 2, 3])]) });
    if (encodeError) lastRecorder.onerror({ error: new Error('encoder died') });
    await new Promise(resolve => setImmediate(resolve));
    const done = () => sentEvents().some(e => e.event === 'done' && e.requestId === requestId);
    const frame = createDefaultParams();
    for (let i = 0; i < 30 && !done(); i++) {
      now += 1000 / 60;
      reconnectEngine.sample(frame, 1 / 60);
    }
    assert.ok(done());
  };
  const failures = () => sentEvents().filter(e => e.event === 'error' && e.component === 'recording')
    .map(e => [e.requestId, e.playbackId]);

  await perform('encode', true);
  assert.deepEqual(failures(), [['encode', 'take-encode']]);
  stopShouldThrow = true;
  await perform('stop');
  assert.deepEqual(failures(), [['encode', 'take-encode'], ['stop', 'take-stop']]);
  assert.deepEqual(uploads, [], 'failed recordings must never start an upload');

  stopShouldThrow = false;
  await perform('timeout');
  assert.deepEqual(uploads, [['/api/agent/upload-export', 'timeout.webm', 'take-timeout', 3]]);
  t.mock.timers.tick(UPLOAD_EXPORT_TIMEOUT_MS);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(failures().at(-1), ['timeout', 'take-timeout']);

  await perform('late');
  assert.deepEqual(uploads[1], ['/api/agent/upload-export', 'late.webm', 'take-late', 3]);
  const beforeDispose = sentEvents();
  reconnectEngine.dispose();
  resolveLateFetch(Response.json({ outputPath: 'late.webm' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sentEvents(), beforeDispose);
});
