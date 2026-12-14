import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createBridgeController } from '../scripts/vtsIphoneBridgePlugin.mjs';
import { IPhoneVtsTracker } from '../src/engine/iphoneTracker.ts';
import { DEFAULT_FACE_TRACKING_CONFIG } from '../src/types/live2d.ts';

function createFakeTimers() {
  let nextId = 1;
  const active = new Map();
  return {
    active,
    setInterval(fn, ms) {
      const id = nextId++;
      active.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      active.delete(id);
    },
    tickAll() {
      for (const entry of [...active.values()]) {
        entry.fn();
      }
    },
  };
}

function createMockUdpSocket({ deferBind = false, port = 11125 } = {}) {
  const sock = new EventEmitter();
  sock.closed = false;
  sock.sent = [];
  let pendingBind = null;

  sock.bind = (_port, _host, cb) => {
    const complete = () => {
      cb?.();
    };
    if (deferBind) {
      pendingBind = complete;
    } else {
      queueMicrotask(complete);
    }
  };
  sock.completeBind = () => {
    const fn = pendingBind;
    pendingBind = null;
    fn?.();
  };
  sock.address = () => ({ port });
  sock.send = (buf, offset, length, targetPort, targetIp, cb) => {
    sock.sent.push({
      payload: buf.subarray(offset, offset + length).toString('utf8'),
      targetPort,
      targetIp,
    });
    cb?.(null);
  };
  sock.close = () => {
    sock.closed = true;
  };
  return sock;
}

function createMockSseClient(bridge) {
  const req = new EventEmitter();
  req.url = '/api/iphone/stream';
  req.method = 'GET';
  req.socket = { setNoDelay() {} };

  const events = [];
  const res = {
    ended: false,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v;
    },
    writeHead(_status, headers) {
      Object.assign(this.headers, headers);
    },
    flushHeaders() {},
    write(chunk) {
      const text = String(chunk);
      const match = /^event:\s*(\S+)\ndata:\s*(.+)\n\n$/s.exec(text);
      if (match) {
        events.push({ event: match[1], data: JSON.parse(match[2]) });
      }
    },
    end() {
      this.ended = true;
    },
  };

  bridge.middleware(req, res, () => {
    throw new Error('SSE request should be handled by middleware');
  });
  return { req, res, events };
}

function sampleVtsUdpBuffer(overrides = {}) {
  return Buffer.from(
    JSON.stringify({
      Timestamp: Date.now(),
      Hotkey: -1,
      FaceFound: true,
      Rotation: { x: 12, y: -4, z: 3 },
      Position: { x: 0, y: 0, z: -20 },
      EyeLeft: { x: 0, y: 0, z: 0 },
      EyeRight: { x: 0, y: 0, z: 0 },
      BlendShapes: [{ k: 'JawOpen', v: 0.45 }],
      ...overrides,
    }),
    'utf8'
  );
}

class MockEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = MockEventSource.OPEN;
    this.closed = false;
    this.listeners = new Map();
    MockEventSource.instances.push(this);
  }

  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  emit(type, payload) {
    const list = this.listeners.get(type) ?? [];
    const ev =
      type === 'error'
        ? { type: 'error' }
        : { type, data: typeof payload === 'string' ? payload : JSON.stringify(payload) };
    for (const fn of [...list]) {
      fn(ev);
    }
  }

  close() {
    this.closed = true;
    this.readyState = MockEventSource.CLOSED;
  }
}

function makeStatus(overrides = {}) {
  return {
    connected: false,
    receiving: false,
    iphoneIp: '192.168.1.42',
    iphonePort: 21412,
    listenPort: 11125,
    pps: 0,
    pcIps: ['192.168.1.10'],
    lastError: null,
    ...overrides,
  };
}

function sampleRawPacket(overrides = {}) {
  return {
    timestamp: Date.now(),
    hotkey: -1,
    faceFound: true,
    rotation: { x: 14, y: -6, z: 2 },
    position: { x: 0, y: 0, z: -20 },
    eyeLeft: { x: 0, y: 0, z: 0 },
    eyeRight: { x: 0, y: 0, z: 0 },
    blendShapes: { jawOpen: 0.5 },
    pps: 60,
    ...overrides,
  };
}

async function withMockBrowserGlobals(fetchImpl, fn) {
  const prevWindow = globalThis.window;
  const prevEventSource = globalThis.EventSource;
  const prevFetch = globalThis.fetch;
  MockEventSource.instances = [];

  globalThis.window = {};
  globalThis.EventSource = MockEventSource;
  if (fetchImpl !== undefined) {
    globalThis.fetch = fetchImpl;
  }
  try {
    return await fn();
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevEventSource === undefined) delete globalThis.EventSource;
    else globalThis.EventSource = prevEventSource;
    if (prevFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = prevFetch;
  }
}

test('bridge controller drops in-flight UDP packets and stops status/keepalive timers after disconnect', async () => {
  const timers = createFakeTimers();
  const sock = createMockUdpSocket();
  let clock = 10_000;

  const bridge = createBridgeController({
    createSocket: () => sock,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    now: () => clock,
    getLocalLanIps: () => ['192.168.1.10'],
  });

  const sse = createMockSseClient(bridge);
  sse.events.length = 0;

  await bridge.connect('192.168.1.42', 21412);
  assert.equal(bridge.getStatus().connected, true);
  // keepalive (1s), status (1s), and SSE heartbeat (15s)
  assert.equal(timers.active.size, 3);

  // Packet while connected is forwarded
  clock += 16;
  sock.emit('message', sampleVtsUdpBuffer());
  assert.equal(sse.events.filter((e) => e.event === 'tracking').length, 1);
  assert.equal(bridge.getStatus().receiving, true);

  // Disconnect clears keepalive & status timers and broadcasts one disconnected status
  sse.events.length = 0;
  const disconnected = bridge.disconnect();
  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.receiving, false);
  assert.equal(disconnected.pps, 0);
  // Only the SSE client's 15s heartbeat remains active
  assert.equal(timers.active.size, 1);
  assert.equal(sse.events.length, 1);
  assert.equal(sse.events[0].event, 'status');
  assert.equal(sse.events[0].data.connected, false);

  // Simulate VTube Studio iOS continuing to send UDP packets for the remaining 4.5s lease
  for (let i = 0; i < 10; i++) {
    clock += 16;
    sock.emit('message', sampleVtsUdpBuffer({ Hotkey: 2 }));
  }
  assert.equal(sse.events.filter((e) => e.event === 'tracking').length, 0);
  assert.equal(bridge.getStatus().connected, false);
  assert.equal(bridge.getStatus().receiving, false);
  assert.equal(bridge.getStatus().pps, 0);

  // Ticking remaining timers must NOT emit idle status updates or UDP keepalives
  const sentBefore = sock.sent.length;
  const statusEventsBefore = sse.events.filter((e) => e.event === 'status').length;
  timers.tickAll();
  assert.equal(sock.sent.length, sentBefore);
  assert.equal(sse.events.filter((e) => e.event === 'status').length, statusEventsBefore);

  // Reconnecting restores both timers and resumes UDP forwarding cleanly
  await bridge.connect('192.168.1.42', 21412);
  assert.equal(timers.active.size, 3);
  clock += 16;
  sock.emit('message', sampleVtsUdpBuffer());
  assert.equal(sse.events.filter((e) => e.event === 'tracking').length, 1);

  bridge.close();
  assert.equal(sock.closed, true);
  assert.equal(sse.res.ended, true);
  assert.equal(timers.active.size, 0);
});

test('bridge controller prevents an in-flight connect() from activating after disconnect()', async () => {
  const timers = createFakeTimers();
  const sock = createMockUdpSocket({ deferBind: true });
  const bridge = createBridgeController({
    createSocket: () => sock,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    getLocalLanIps: () => ['192.168.1.10'],
  });

  const connectPromise = bridge.connect('192.168.1.42', 21412);
  bridge.disconnect();
  sock.completeBind();

  const status = await connectPromise;
  assert.equal(status.connected, false);
  assert.equal(timers.active.size, 0);
  assert.equal(sock.sent.length, 0);

  bridge.close();
});

test('IPhoneVtsTracker ignores stray tracking packets and hotkeys while disconnected', async () => {
  await withMockBrowserGlobals(undefined, () => {
    const tracker = new IPhoneVtsTracker();
    const statuses = [];
    const hotkeys = [];

    tracker.subscribe({
      onStatus: (st) => statuses.push(st),
      onHotkey: (hk) => hotkeys.push(hk),
    });

    const es = MockEventSource.instances[0];
    assert.ok(es);

    // Connect and receive a valid frame + hotkey
    es.emit('status', makeStatus({ connected: true, receiving: false }));
    es.emit('tracking', sampleRawPacket({ hotkey: 3 }));
    assert.equal(tracker.isReceiving(), true);
    assert.deepEqual(hotkeys, [3]);
    const activeStep = tracker.step(DEFAULT_FACE_TRACKING_CONFIG);
    assert.ok(activeStep.params !== null);
    assert.equal(activeStep.telemetry.active, true);
    assert.equal(activeStep.telemetry.faceDetected, true);

    // Server broadcasts disconnected status
    es.emit('status', makeStatus({ connected: false, receiving: false, pps: 0 }));
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.isReceiving(), false);

    // Stray in-flight tracking packets must NOT flip connected/receiving back to true or fire hotkeys
    es.emit('tracking', sampleRawPacket({ hotkey: 4 }));
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.getStatus().receiving, false);
    assert.equal(tracker.isReceiving(), false);
    assert.deepEqual(hotkeys, [3]);

    const disconnectedStep = tracker.step(DEFAULT_FACE_TRACKING_CONFIG);
    assert.equal(disconnectedStep.params, null);
    assert.equal(disconnectedStep.telemetry.active, false);
    assert.equal(disconnectedStep.telemetry.faceDetected, false);
    assert.equal(statuses.at(-1)?.connected, false);

    tracker.unsubscribe();
  });
});

test('IPhoneVtsTracker transitions to disconnected on EventSource error without spamming callbacks', async () => {
  await withMockBrowserGlobals(undefined, () => {
    const tracker = new IPhoneVtsTracker();
    const statuses = [];

    tracker.subscribe({
      onStatus: (st) => statuses.push(st),
    });

    const es = MockEventSource.instances[0];
    es.emit('status', makeStatus({ connected: true, receiving: true, pps: 60 }));
    es.emit('tracking', sampleRawPacket());
    assert.equal(tracker.isReceiving(), true);
    assert.equal(tracker.isBridgeAvailable(), true);
    assert.equal(statuses.length, 1);

    // Simulate Vite bridge shutting down while EventSource enters CONNECTING retry state
    es.readyState = MockEventSource.CONNECTING;
    es.emit('error');

    assert.equal(statuses.length, 2);
    assert.equal(statuses[1].connected, false);
    assert.equal(statuses[1].receiving, false);
    assert.equal(statuses[1].pps, 0);
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.isReceiving(), false);
    const afterDrop = tracker.step(DEFAULT_FACE_TRACKING_CONFIG);
    assert.equal(afterDrop.params, null);
    assert.equal(afterDrop.telemetry.active, false);

    // Repeated retry errors must not spam onStatus
    es.emit('error');
    assert.equal(statuses.length, 2);

    // Permanent stream closure marks bridge unavailable until a fresh status event arrives
    es.readyState = MockEventSource.CLOSED;
    es.emit('error');
    assert.equal(tracker.isBridgeAvailable(), false);
    assert.equal(statuses.length, 2);

    // Subsequent status event after bridge restart restores availability
    es.readyState = MockEventSource.OPEN;
    es.emit('status', makeStatus({ connected: false, receiving: false, pps: 0 }));
    assert.equal(tracker.isBridgeAvailable(), true);
    assert.equal(statuses.length, 3);

    tracker.unsubscribe();
  });
});

test('disconnectPhone() resets local state even when bridge is offline or returns non-JSON, and ignores stale connected status during disconnect', async () => {
  let resolveFetch;
  const pendingFetch = () =>
    new Promise((resolve) => {
      resolveFetch = resolve;
    });

  // Case A: stale SSE status { connected: true } arriving mid-disconnect is ignored
  await withMockBrowserGlobals(pendingFetch, async () => {
    const tracker = new IPhoneVtsTracker();
    const statuses = [];
    tracker.subscribe({ onStatus: (st) => statuses.push(st) });
    const es = MockEventSource.instances[0];

    es.emit('status', makeStatus({ connected: true, receiving: true, pps: 60 }));
    es.emit('tracking', sampleRawPacket());
    assert.equal(tracker.isReceiving(), true);

    const disconnectPromise = tracker.disconnectPhone();
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.isReceiving(), false);

    // Older queued status + tracking arrive before POST /api/iphone/disconnect returns
    es.emit('status', makeStatus({ connected: true, receiving: true, pps: 60 }));
    es.emit('tracking', sampleRawPacket());
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.isReceiving(), false);
    assert.equal(statuses.length, 1);

    // Simulate non-JSON 502 response from stopped/restarting server
    resolveFetch({
      ok: false,
      status: 502,
      headers: { get: () => 'text/html' },
    });

    const result = await disconnectPromise;
    assert.equal(result.connected, false);
    assert.equal(result.receiving, false);
    assert.equal(result.pps, 0);
    assert.equal(tracker.step(DEFAULT_FACE_TRACKING_CONFIG).telemetry.active, false);

    tracker.unsubscribe();
  });

  // Case B: fetch throws TypeError (bridge stopped / connection refused)
  await withMockBrowserGlobals(
    async () => {
      throw new TypeError('Failed to fetch');
    },
    async () => {
      const tracker = new IPhoneVtsTracker();
      tracker.subscribe({});
      const es = MockEventSource.instances[0];

      es.emit('status', makeStatus({ connected: true, receiving: true, pps: 60 }));
      es.emit('tracking', sampleRawPacket());
      assert.equal(tracker.isReceiving(), true);

      const result = await tracker.disconnectPhone();
      assert.equal(result.connected, false);
      assert.equal(result.receiving, false);
      assert.equal(result.pps, 0);
      assert.equal(tracker.isBridgeAvailable(), false);
      assert.equal(tracker.isReceiving(), false);
      assert.equal(tracker.step(DEFAULT_FACE_TRACKING_CONFIG).telemetry.active, false);

      tracker.unsubscribe();
    }
  );
});

test('bridge controller cleans up heartbeat on initial SSE write failure, deduplicates concurrent binds, and closes pending sockets on shutdown', async () => {
  const timers = createFakeTimers();
  const createdSockets = [];
  const bridge = createBridgeController({
    createSocket: () => {
      const s = createMockUdpSocket({ deferBind: true });
      createdSockets.push(s);
      return s;
    },
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    getLocalLanIps: () => ['192.168.1.10'],
  });

  // Failing initial SSE write must not leak the 15s heartbeat timer
  const badReq = new EventEmitter();
  badReq.url = '/api/iphone/stream';
  badReq.method = 'GET';
  badReq.socket = { setNoDelay() {} };
  const badRes = {
    setHeader() {},
    writeHead() {},
    flushHeaders() {},
    write() {
      throw new Error('EPIPE');
    },
    end() {},
  };
  bridge.middleware(badReq, badRes, () => {});
  assert.equal(timers.active.size, 0);

  // Two concurrent connect() calls share a single UDP socket bind
  const c1 = bridge.connect('192.168.1.41', 21412);
  const c2 = bridge.connect('192.168.1.42', 21412);
  assert.equal(createdSockets.length, 1);

  // Closing the bridge while bind is pending must close the socket once bind completes
  bridge.close();
  createdSockets[0].completeBind();
  await assert.rejects(c1, /BRIDGE_CLOSED/);
  await assert.rejects(c2, /BRIDGE_CLOSED/);
  assert.equal(createdSockets[0].closed, true);
  assert.equal(timers.active.size, 0);

  // SSE stream requests after close() must be rejected with 503 without creating timers
  const lateReq = new EventEmitter();
  lateReq.url = '/api/iphone/stream';
  lateReq.method = 'GET';
  const lateRes = {
    statusCode: 200,
    setHeader() {},
    end(body) {
      this.body = body;
    },
  };
  bridge.middleware(lateReq, lateRes, () => {});
  assert.equal(lateRes.statusCode, 503);
  assert.equal(timers.active.size, 0);
});

test('bridge controller closes failed unbound UDP socket on non-EADDRINUSE bind error', async () => {
  const timers = createFakeTimers();
  let createdSock = null;
  const bridge = createBridgeController({
    createSocket: () => {
      createdSock = createMockUdpSocket({ deferBind: true });
      return createdSock;
    },
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    getLocalLanIps: () => ['192.168.1.10'],
  });

  const connectPromise = bridge.connect('192.168.1.42', 21412);
  createdSock.emit('error', Object.assign(new Error('permission denied'), { code: 'EACCES' }));

  await assert.rejects(connectPromise, /permission denied/);
  assert.equal(createdSock.closed, true);
  assert.equal(bridge.getStatus().connected, false);
  assert.equal(timers.active.size, 0);

  bridge.close();
});

test('bridge HTTP middleware connect/disconnect/status flow suppresses post-disconnect packets', async () => {
  const timers = createFakeTimers();
  const sock = createMockUdpSocket();
  const bridge = createBridgeController({
    createSocket: () => sock,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    getLocalLanIps: () => ['192.168.1.10'],
  });

  const sse = createMockSseClient(bridge);
  sse.events.length = 0;

  function invokeHttp(method, url, body) {
    return new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = method;
      req.url = url;
      const res = {
        statusCode: 200,
        headers: {},
        setHeader(k, v) {
          this.headers[k] = v;
        },
        end(chunk = '') {
          resolve({ statusCode: this.statusCode, body: String(chunk) });
        },
      };
      bridge.middleware(req, res, () => resolve({ statusCode: 404, body: 'next' }));
      if (body !== undefined) {
        queueMicrotask(() => {
          req.emit('data', JSON.stringify(body));
          req.emit('end');
        });
      }
    });
  }

  const connRes = await invokeHttp('POST', '/api/iphone/connect', { ip: '192.168.1.42', port: 21412 });
  assert.equal(connRes.statusCode, 200);
  assert.equal(JSON.parse(connRes.body).status.connected, true);

  sock.emit('message', sampleVtsUdpBuffer());
  assert.equal(sse.events.filter((e) => e.event === 'tracking').length, 1);

  const discRes = await invokeHttp('POST', '/api/iphone/disconnect');
  assert.equal(discRes.statusCode, 200);
  assert.equal(JSON.parse(discRes.body).status.connected, false);

  sock.emit('message', sampleVtsUdpBuffer());
  assert.equal(sse.events.filter((e) => e.event === 'tracking').length, 1);

  const statusRes = await invokeHttp('GET', '/api/iphone/status');
  const statusJson = JSON.parse(statusRes.body);
  assert.equal(statusJson.connected, false);
  assert.equal(statusJson.receiving, false);

  bridge.close();
  assert.equal(timers.active.size, 0);
});

test('connectPhone() re-subscribes SSE automatically after a prior EventSource reached CLOSED', async () => {
  const connectedStatus = makeStatus({ connected: true, receiving: false, pps: 0 });
  const mockFetch = async () => ({
    ok: true,
    headers: { get: () => 'application/json; charset=utf-8' },
    json: async () => ({ ok: true, status: connectedStatus }),
  });

  await withMockBrowserGlobals(mockFetch, async () => {
    const tracker = new IPhoneVtsTracker();
    const statuses = [];
    tracker.subscribe({ onStatus: (st) => statuses.push(st) });
    assert.equal(MockEventSource.instances.length, 1);

    const firstEs = MockEventSource.instances[0];
    firstEs.emit('status', makeStatus({ connected: true, receiving: true, pps: 60, lastError: 'EHOSTUNREACH' }));
    firstEs.readyState = MockEventSource.CLOSED;
    firstEs.emit('error');
    assert.equal(tracker.isBridgeAvailable(), false);
    assert.equal(tracker.getStatus().connected, false);
    assert.equal(tracker.getStatus().lastError, null);

    // Bridge comes back and user clicks Connect -> a fresh EventSource is opened automatically
    const st = await tracker.connectPhone('192.168.1.42', 21412);
    assert.equal(st.connected, true);
    assert.equal(MockEventSource.instances.length, 2);
    const secondEs = MockEventSource.instances[1];
    assert.equal(secondEs.closed, false);

    secondEs.emit('tracking', sampleRawPacket());
    assert.equal(tracker.isReceiving(), true);
    assert.equal(tracker.step(DEFAULT_FACE_TRACKING_CONFIG).telemetry.active, true);

    tracker.unsubscribe();
  });
});
