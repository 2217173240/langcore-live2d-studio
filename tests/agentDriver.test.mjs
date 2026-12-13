import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createAgentDriverCore,
  isAgentDriverWsPath,
  isAllowedOrigin,
  isAuthorizedLocalRequest,
  isLocalHostHeader,
  isLoopbackAddress,
  resolveSafeAudioPath,
  resolveSafeExportPath,
} from '../server/agentDriverCore.ts';
import {
  applyEase,
  evaluateAgentKeyframes,
  getKeyframesDurationSec,
  sampleSemanticStateMotion,
} from '../src/engine/agentTimeline.ts';
import {
  buildControlAvatarTool,
  buildSystemPrompt,
  normalizeModelName,
  pcm16ToWav,
} from '../scripts/agent-gemini-live.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

class MockWs extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
    this.sent = [];
    this.closed = false;
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  receive(obj) {
    this.emit('message', JSON.stringify(obj));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.emit('close');
  }
}

function makeMockReq({
  method = 'GET',
  url = '/api/agent/status',
  host = '127.0.0.1:5173',
  remoteAddress = '127.0.0.1',
  origin,
  range,
  body,
} = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host };
  if (origin !== undefined) req.headers.origin = origin;
  if (range !== undefined) req.headers.range = range;
  req.socket = { remoteAddress };

  queueMicrotask(() => {
    if (body !== undefined) {
      const buf = Buffer.isBuffer(body)
        ? body
        : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      req.emit('data', buf);
    }
    req.emit('end');
  });
  return req;
}

function makeMockRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.chunks = [];
  res.setHeader = (k, v) => {
    res.headers[k.toLowerCase()] = v;
  };
  res.write = (chunk) => {
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return true;
  };
  res.end = (chunk) => {
    if (chunk !== undefined) {
      res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    res.ended = true;
    res.emit('finish');
  };
  res.getBuffer = () => Buffer.concat(res.chunks);
  res.getJson = () => JSON.parse(res.getBuffer().toString('utf8'));
  return res;
}

test('WS path and local-first loopback security guards reject non-local traffic', () => {
  assert.equal(isAgentDriverWsPath('/ws/agent-driver'), true);
  assert.equal(isAgentDriverWsPath('/ws/agent-driver?role=pet'), true);
  assert.equal(isAgentDriverWsPath('/pet-ws?role=pet'), false);
  assert.equal(isAgentDriverWsPath('/ws/agent-driver/extra'), false);

  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.42'), false);
  assert.equal(isLoopbackAddress('10.0.0.5'), false);
  assert.equal(isLoopbackAddress(undefined), false);

  assert.equal(isLocalHostHeader('127.0.0.1:5173'), true);
  assert.equal(isLocalHostHeader('localhost:5173'), true);
  assert.equal(isLocalHostHeader('[::1]:5173'), true);
  assert.equal(isLocalHostHeader('192.168.1.42:5173'), false);

  assert.equal(isAllowedOrigin(undefined, false), true);
  assert.equal(isAllowedOrigin('http://localhost:5173', false), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:5173', false), true);
  assert.equal(isAllowedOrigin('https://evil.example.com', false), false);
  assert.equal(isAllowedOrigin('https://evil.example.com', true), true);

  assert.equal(
    isAuthorizedLocalRequest(
      { headers: { host: '127.0.0.1:5173' }, socket: { remoteAddress: '127.0.0.1' } },
      false
    ),
    true
  );
  assert.equal(
    isAuthorizedLocalRequest(
      { headers: { host: '127.0.0.1:5173' }, socket: { remoteAddress: '192.168.1.88' } },
      false
    ),
    false
  );
  assert.equal(
    isAuthorizedLocalRequest(
      {
        headers: { host: '127.0.0.1:5173', origin: 'https://attacker.test' },
        socket: { remoteAddress: '127.0.0.1' },
      },
      false
    ),
    false
  );
});

test('resolveSafeExportPath and resolveSafeAudioPath block traversal, bad extensions, and symlink escapes', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-sandbox-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-outside-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'exports', 'audio'), { recursive: true });
    fs.symlinkSync(outsideDir, path.join(tmpRoot, 'exports', 'escape-link'));

    const validExport = resolveSafeExportPath(tmpRoot, 'exports/takes/clip1.webm');
    assert.equal(validExport, path.join(tmpRoot, 'exports', 'takes', 'clip1.webm'));

    const validExportShort = resolveSafeExportPath(tmpRoot, 'clip2.webm');
    assert.equal(validExportShort, path.join(tmpRoot, 'exports', 'clip2.webm'));

    assert.throws(() => resolveSafeExportPath(tmpRoot, '../evil.webm'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, '/tmp/abs.webm'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, 'payload.html'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, 'script.sh'));
    assert.throws(() => resolveSafeExportPath(tmpRoot, 'escape-link/pwn.webm'));

    const validAudio = resolveSafeAudioPath(tmpRoot, 'line1.wav');
    assert.equal(validAudio, path.join(tmpRoot, 'exports', 'audio', 'line1.wav'));
    assert.throws(() => resolveSafeAudioPath(tmpRoot, '../clip1.webm'));
    assert.throws(() => resolveSafeAudioPath(tmpRoot, 'secret.txt'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('agentTimeline interpolates sparse multi-channel keyframes accurately and clamps bounds', () => {
  assert.equal(applyEase(0, 'easeInOut'), 0);
  assert.equal(applyEase(1, 'easeInOut'), 1);
  assert.equal(applyEase(0.5, 'linear'), 0.5);
  assert.ok(applyEase(0.5, 'easeOut') > 0.5);

  const keyframes = [
    { t: 2.0, ease: 'linear', params: { ParamAngleX: 20 } },
    { t: 0.0, params: { ParamAngleX: 0, ParamArmL: 0 } },
    { t: 1.0, ease: 'linear', params: { ParamArmL: 1 } },
  ];

  assert.equal(getKeyframesDurationSec(keyframes), 2.0);

  const mid = evaluateAgentKeyframes(keyframes, 0.5);
  assert.ok(Math.abs((mid.ParamAngleX ?? 0) - 5) < 1e-6);
  assert.ok(Math.abs((mid.ParamArmL ?? 0) - 0.5) < 1e-6);

  const pastEnd = evaluateAgentKeyframes(keyframes, 5.0);
  assert.equal(pastEnd.ParamAngleX, 20);
  assert.equal(pastEnd.ParamArmL, 1);

  assert.deepEqual(sampleSemanticStateMotion('idle', 1.2), {});
  const thinking = sampleSemanticStateMotion('thinking', 0.5);
  assert.equal(typeof thinking.ParamAngleZ, 'number');
  assert.equal(typeof thinking.ParamEyeBallY, 'number');
});

test('createAgentDriverCore enforces loopback, primary routing, capability discovery, state caching, and export/audio IO', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-core-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false, maxExportBytes: 64 });

  try {
    // 1. Non-local request must be rejected with 403
    const lanRes = makeMockRes();
    const handledLan = await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/status', remoteAddress: '192.168.1.99' }),
      lanRes
    );
    assert.equal(handledLan, true);
    assert.equal(lanRes.statusCode, 403);

    // 2. Perform with 0 connected clients fails honestly with 503
    const noClientRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/perform',
        body: { speech: { text: 'hello' } },
      }),
      noClientRes
    );
    assert.equal(noClientRes.statusCode, 503);
    assert.equal(noClientRes.getJson().error, 'NO_CONNECTED_CLIENT');

    // 3. State can be pre-configured before clients connect and synced on connect
    const preStateRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/state',
        body: { state: 'thinking', props: { prop_demo: true } },
      }),
      preStateRes
    );
    assert.equal(preStateRes.statusCode, 200);
    assert.equal(preStateRes.getJson().state, 'thinking');

    // 4. Connect studio first, then pet -> pet becomes primary
    const studioWs = new MockWs();
    const studioId = core.handleWsConnection(studioWs, 'studio');
    assert.equal(studioWs.sent[0].type, 'welcome');
    assert.equal(studioWs.sent[0].primary, true);
    assert.equal(studioWs.sent[1].type, 'state');
    assert.equal(studioWs.sent[1].payload.state, 'thinking');

    studioWs.receive({
      type: 'hello',
      capabilities: {
        role: 'studio',
        characterId: 'char-a',
        availableCharacters: ['char-a', 'char-b'],
        expressions: ['neutral', 'happy'],
        props: [{ id: 'prop_demo', label: 'Demo Prop', visible: true }],
        canRecord: true,
      },
    });

    const petWs = new MockWs();
    const petId = core.handleWsConnection(petWs, 'pet');
    assert.equal(petWs.sent[0].type, 'welcome');
    assert.equal(petWs.sent[0].primary, true);
    assert.equal(studioWs.sent.at(-1).type, 'role:primary');
    assert.equal(studioWs.sent.at(-1).primary, false);

    // 5. Status reports both clients and self-discovered capabilities
    const statusRes = makeMockRes();
    await core.handleHttpRequest(makeMockReq({ url: '/api/agent/status' }), statusRes);
    assert.equal(statusRes.statusCode, 200);
    const status = statusRes.getJson();
    assert.equal(status.connectedClients, 2);
    assert.equal(status.primaryClientId, petId);
    const studioInfo = status.clients.find((c) => c.clientId === studioId);
    assert.deepEqual(studioInfo.expressions, ['neutral', 'happy']);
    assert.equal(studioInfo.props[0].id, 'prop_demo');

    // 6. Perform with target: 'all' delivers to both clients but grants allowAudio ONLY to primary (no echo!)
    const performRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/perform',
        body: {
          requestId: 'req-1',
          target: 'all',
          mode: 'queue',
          speech: { text: 'test audio owner' },
        },
      }),
      performRes
    );
    assert.equal(performRes.statusCode, 200);
    assert.equal(performRes.getJson().deliveredTo, 2);
    assert.equal(performRes.getJson().audioOwnerClientId, petId);
    const petPerformMsg = petWs.sent.find((m) => m.type === 'perform' && m.requestId === 'req-1');
    const studioPerformMsg = studioWs.sent.find((m) => m.type === 'perform' && m.requestId === 'req-1');
    assert.equal(petPerformMsg.allowAudio, true);
    assert.equal(studioPerformMsg.allowAudio, false);

    // 7. Reject unsafe record.outputPath before dispatching
    const badRecordRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/perform',
        body: { record: { outputPath: '../escape.html' } },
      }),
      badRecordRes
    );
    assert.equal(badRecordRes.statusCode, 400);

    // 8. Interrupt resets active state and broadcasts to connected clients
    const intrRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/interrupt',
        body: { resetState: true },
      }),
      intrRes
    );
    assert.equal(intrRes.statusCode, 200);
    assert.equal(core.getStatus().state, 'idle');
    assert.equal(petWs.sent.at(-1).type, 'interrupt');
    assert.equal(petWs.sent.at(-1).resetState, true);

    // 9. Pet disconnect promotes studio back to primary
    petWs.close();
    assert.equal(core.getStatus().primaryClientId, studioId);

    // 10. Export upload writes .webm safely and rejects oversized payloads
    const uploadOkRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/upload-export?path=demo.webm',
        body: Buffer.from('WEBM_HEADER_BYTES'),
      }),
      uploadOkRes
    );
    assert.equal(uploadOkRes.statusCode, 200);
    assert.equal(fs.readFileSync(path.join(tmpRoot, 'exports', 'demo.webm'), 'utf8'), 'WEBM_HEADER_BYTES');

    const uploadTooBigRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/upload-export?path=huge.webm',
        body: Buffer.alloc(128, 1),
      }),
      uploadTooBigRes
    );
    assert.equal(uploadTooBigRes.statusCode, 413);

    // 11. Audio streaming supports 200 and Range 206, rejects traversal
    const audioDir = path.join(tmpRoot, 'exports', 'audio');
    fs.mkdirSync(audioDir, { recursive: true });
    fs.writeFileSync(path.join(audioDir, 'clip.wav'), '0123456789ABCDEF');

    const audioRangeRes = makeMockRes();
    const audioRangeDone = new Promise((resolve) => audioRangeRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/clip.wav', range: 'bytes=4-9' }),
      audioRangeRes
    );
    await audioRangeDone;
    assert.equal(audioRangeRes.statusCode, 206);
    assert.equal(audioRangeRes.headers['content-range'], 'bytes 4-9/16');
    assert.equal(audioRangeRes.getBuffer().toString('utf8'), '456789');

    const audioBadRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/..%2Fdemo.webm' }),
      audioBadRes
    );
    assert.equal(audioBadRes.statusCode, 400);
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('MCP stdio server lists standard tools and calls live agent driver HTTP bridge', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-mcp-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });

  const server = http.createServer((req, res) => {
    void core.handleHttpRequest(req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts', 'agent-mcp-server.mjs')], {
    env: { ...process.env, AGENT_DRIVER_URL: baseUrl },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const responses = [];
  let buf = '';
  const waiters = new Map();

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      responses.push(msg);
      const w = waiters.get(msg.id);
      if (w) {
        waiters.delete(msg.id);
        w(msg);
      }
    }
  });

  const rpc = (id, method, params) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP RPC timeout on ${method}`)), 5000);
      waiters.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const init = await rpc(1, 'initialize', {});
    assert.equal(init.result.serverInfo.name, 'langcore-live2d-agent-driver');

    const list = await rpc(2, 'tools/list', {});
    const toolNames = list.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('avatar_get_capabilities'));
    assert.ok(toolNames.includes('avatar_perform'));
    assert.ok(toolNames.includes('avatar_set_state'));
    assert.ok(toolNames.includes('avatar_toggle_props'));
    assert.ok(toolNames.includes('avatar_interrupt'));

    const cap = await rpc(3, 'tools/call', { name: 'avatar_get_capabilities', arguments: {} });
    assert.equal(cap.result.isError, false);
    const parsed = JSON.parse(cap.result.content[0].text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.connectedClients, 0);
  } finally {
    child.kill();
    await new Promise((resolve) => server.close(resolve));
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Gemini Live helper builds valid WAV headers, dynamic character-agnostic tool schemas, and supports --help', async () => {
  assert.equal(
    normalizeModelName('gemini-2.5-flash-native-audio-latest'),
    'models/gemini-2.5-flash-native-audio-latest'
  );
  assert.equal(normalizeModelName('models/custom-live'), 'models/custom-live');

  const pcm = Buffer.alloc(4800, 0);
  const wav = pcm16ToWav(pcm, 24000);
  assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), pcm.length);
  assert.equal(wav.length, 44 + pcm.length);

  // Character with props -> includes props schema dynamically
  const toolWithProps = buildControlAvatarTool({
    characterId: 'pack-a',
    expressions: ['default', 'happy'],
    props: [{ id: 'prop_badge', label: 'Badge', labelZh: '徽章', visible: false }],
  });
  const paramsWithProps = toolWithProps.functionDeclarations[0].parameters;
  assert.deepEqual(paramsWithProps.properties.expression.enum, ['default', 'happy']);
  assert.equal(paramsWithProps.properties.props.properties.prop_badge.type, 'BOOLEAN');

  // Character without props -> omits empty props object cleanly
  const toolNoProps = buildControlAvatarTool({
    characterId: 'pack-b',
    expressions: ['default'],
    props: [],
  });
  assert.equal(toolNoProps.functionDeclarations[0].parameters.properties.props, undefined);

  assert.equal(buildSystemPrompt({ characterId: 'pack-a', props: [] }, 'Custom persona'), 'Custom persona');
  assert.ok(buildSystemPrompt({ characterId: 'pack-a', props: [] }).includes('pack-a'));

  // CLI --help exits cleanly with 0 and never requires an API key
  const helpResult = await new Promise((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'agent-gemini-live.mjs'), '--help'],
      { env: { ...process.env, GEMINI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let out = '';
    proc.stdout.on('data', (c) => {
      out += c.toString('utf8');
    });
    proc.on('error', reject);
    proc.on('close', (code) => resolve({ code, out }));
  });
  assert.equal(helpResult.code, 0);
  assert.ok(helpResult.out.includes('GEMINI_API_KEY'));
});
// Issue #243 regression tests: agent driver queue/audio/Range/upload/state
// reliability fixes and Gemini Live zero-audio turn completion.
// ---------------------------------------------------------------------------

import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { WebSocketServer } from 'ws';

class FakeAudio {
  static instances = [];
  constructor(src) {
    this.src = src ?? '';
    this.paused = true;
    this.ended = false;
    this.error = null;
    this.currentTime = 0;
    this.duration = NaN;
    this.crossOrigin = undefined;
    this.preload = undefined;
    this._listeners = new Map();
    FakeAudio.instances.push(this);
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  emit(type) {
    for (const fn of this._listeners.get(type) ?? []) fn();
  }
  async play() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
}

class StubWebSocket extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    super();
    this.url = url;
    this.readyState = StubWebSocket.OPEN;
    this.sent = [];
    queueMicrotask(() => this.emit('open'));
  }
  addEventListener(type, fn) {
    this.on(type, fn);
  }
  removeEventListener(type, fn) {
    this.off(type, fn);
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.emit('close');
  }
  serverSend(frame) {
    this.emit('message', { data: JSON.stringify(frame) });
  }
}

function installBrowserStubs() {
  FakeAudio.instances.length = 0;
  const prev = {
    window: globalThis.window,
    Audio: globalThis.Audio,
    WebSocket: globalThis.WebSocket,
    URL: globalThis.URL,
  };
  let lastSocket = null;
  globalThis.window = {
    setTimeout: (fn, _ms) => setTimeout(fn, 0),
    clearTimeout: (id) => clearTimeout(id),
    location: { protocol: 'http:', host: '127.0.0.1:5173' },
  };
  globalThis.Audio = FakeAudio;
  globalThis.URL = class extends URL {
    static createObjectURL = () => 'blob:stub';
    static revokeObjectURL = () => {};
  };
  globalThis.WebSocket = class extends StubWebSocket {
    constructor(url) {
      super(url);
      lastSocket = this;
    }
  };
  return {
    socket: () => lastSocket,
    restore() {
      globalThis.window = prev.window;
      globalThis.Audio = prev.Audio;
      globalThis.WebSocket = prev.WebSocket;
      globalThis.URL = prev.URL;
    },
  };
}

function makeEngineHooks(extra = {}) {
  return {
    role: 'studio',
    getCanvas: () => null,
    getCapabilities: () => ({
      role: 'studio',
      characterId: 'char-a',
      expressions: ['neutral'],
      props: [],
    }),
    ...extra,
  };
}

async function waitFor(predicate, timeoutMs = 2000, stepMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return false;
}

test('startClip failure resets startingClip and drains the queue instead of deadlocking it', async () => {
  const stubs = installBrowserStubs();
  try {
    const engine = new AgentDriverEngine(
      makeEngineHooks({
        onCharacter: () => {
          throw new Error('boom: hook failure');
        },
      })
    );
    engine.connect('ws://stub');
    const ws = stubs.socket();
    await waitFor(() => ws.sent.length > 0);

    const keyframes = [{ t: 0.05, params: { ParamEyeLOpen: 0.5 } }];
    ws.serverSend({
      type: 'perform',
      requestId: 'clip-a',
      mode: 'queue',
      payload: { characterId: 'char-x' },
      allowAudio: false,
      allowRecord: false,
    });
    ws.serverSend({
      type: 'perform',
      requestId: 'clip-b',
      mode: 'queue',
      payload: { keyframes },
      allowAudio: false,
      allowRecord: false,
    });
    ws.serverSend({
      type: 'perform',
      requestId: 'clip-c',
      mode: 'queue',
      payload: { keyframes },
      allowAudio: false,
      allowRecord: false,
    });

    // Drive the frame loop until the queue drains past the failed clip.
    const drained = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'clip-c');
    });
    assert.ok(
      drained,
      'queue should drain past the failed clip; got events: ' +
        JSON.stringify(ws.sent.map((m) => m.event ?? m.type))
    );

    const errorA = ws.sent.find((m) => m.type === 'event' && m.event === 'error' && m.requestId === 'clip-a');
    assert.ok(errorA, 'failed clip should surface an error event');
    assert.ok(
      !ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-a'),
      'failed clip must not activate'
    );

    engine.dispose();
  } finally {
    stubs.restore();
  }
});

test('interrupt during startClip does not let a superseded call drop the newer clip', async () => {
  const stubs = installBrowserStubs();
  try {
    const engine = new AgentDriverEngine(makeEngineHooks());
    engine.connect('ws://stub');
    const ws = stubs.socket();
    await waitFor(() => ws.sent.length > 0);

    ws.serverSend({
      type: 'perform',
      requestId: 'clip-a',
      mode: 'queue',
      payload: { speech: { text: 'hello' } },
      allowAudio: false,
      allowRecord: false,
    });
    ws.serverSend({
      type: 'perform',
      requestId: 'clip-b',
      mode: 'interrupt',
      payload: { speech: { text: 'world' } },
      allowAudio: false,
      allowRecord: false,
    });
    ws.serverSend({
      type: 'perform',
      requestId: 'clip-d',
      mode: 'queue',
      payload: { keyframes: [{ t: 0.05, params: { ParamEyeLOpen: 0.5 } }] },
      allowAudio: false,
      allowRecord: false,
    });

    const drained = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'clip-d');
    });
    assert.ok(drained, 'queued clip-d should finish with done');
    assert.ok(
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'clip-b'),
      'newer clip-b must emit started instead of being silently dropped'
    );
    assert.ok(
      ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'clip-b'),
      'newer clip-b must finish with done'
    );

    engine.dispose();
  } finally {
    stubs.restore();
  }
});

test('non-finite durationSec no longer wedges the active clip forever', async () => {
  const stubs = installBrowserStubs();
  try {
    const engine = new AgentDriverEngine(makeEngineHooks());
    engine.connect('ws://stub');
    const ws = stubs.socket();
    await waitFor(() => ws.sent.length > 0);

    ws.serverSend({
      type: 'perform',
      requestId: 'nan-clip',
      mode: 'queue',
      payload: { speech: { text: 'hello', durationSec: 'oops' } },
      allowAudio: false,
      allowRecord: false,
    });

    const finished = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'nan-clip');
    }, 1500);
    assert.ok(finished, 'clip with non-finite duration must finish via the sanitized fallback duration');
    engine.dispose();
  } finally {
    stubs.restore();
  }
});

test('numeric string durationSec is honored like on main', async () => {
  const stubs = installBrowserStubs();
  try {
    const engine = new AgentDriverEngine(makeEngineHooks());
    engine.connect('ws://stub');
    const ws = stubs.socket();
    await waitFor(() => ws.sent.length > 0);

    ws.serverSend({
      type: 'perform',
      requestId: 'str-dur-clip',
      mode: 'queue',
      payload: { speech: { text: 'hi', durationSec: '1.2' } },
      allowAudio: false,
      allowRecord: false,
    });

    const started = await waitFor(() =>
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'str-dur-clip')
    );
    assert.ok(started, 'clip should start');

    let elapsed = 0;
    await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.05);
      elapsed += 0.05;
      return elapsed >= 0.55;
    }, 1500, 50);
    assert.equal(
      ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'str-dur-clip'),
      false,
      'numeric string durationSec="1.2" must not have finished after ~0.5s'
    );

    const finished = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.05);
      elapsed += 0.05;
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'str-dur-clip');
    }, 1500, 50);
    assert.ok(finished && elapsed <= 1.5, `clip should finish by ~1.4s (elapsed=${elapsed.toFixed(2)}s)`);
    engine.dispose();
  } finally {
    stubs.restore();
  }
});

test('audio element error and external pause let the active clip finish', async () => {
  const stubs = installBrowserStubs();
  try {
    const engine = new AgentDriverEngine(makeEngineHooks());
    engine.connect('ws://stub');
    const ws = stubs.socket();
    await waitFor(() => ws.sent.length > 0);

    // Case 1: audio stream/decode failure fires the 'error' event on the element.
    ws.serverSend({
      type: 'perform',
      requestId: 'err-clip',
      mode: 'queue',
      payload: { speech: { audioUrl: 'http://127.0.0.1:1/broken.wav' } },
      allowAudio: true,
      allowRecord: false,
    });
    await waitFor(() => FakeAudio.instances.length > 0);
    const broken = FakeAudio.instances[0];
    await waitFor(() => !broken.paused); // play() started
    broken.error = new Error('decode failure');
    broken.emit('error');

    const errDone = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'err-clip');
    }, 1500);
    assert.ok(errDone, 'clip must finish when the audio element errors');

    // Case 2: external pause must not hold the clip open forever.
    ws.serverSend({
      type: 'perform',
      requestId: 'paused-clip',
      mode: 'queue',
      payload: { speech: { audioUrl: 'http://127.0.0.1:1/paused.wav' } },
      allowAudio: true,
      allowRecord: false,
    });
    await waitFor(() => FakeAudio.instances.length > 1);
    const pausedEl = FakeAudio.instances[1];
    await waitFor(() => !pausedEl.paused);
    pausedEl.pause(); // someone else paused playback

    const pausedDone = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'paused-clip');
    }, 1500);
    assert.ok(pausedDone, 'clip must finish when playback is paused externally');

    // Case 3: mid-playback audio error emits an error event with media error detail and finishes the clip.
    ws.serverSend({
      type: 'perform',
      requestId: 'decode-err-clip',
      mode: 'queue',
      payload: {
        speech: {
          audioBase64: Buffer.from('RIFFstub').toString('base64'),
          audioMime: 'audio/wav',
        },
      },
      allowAudio: true,
      allowRecord: false,
    });
    await waitFor(() => FakeAudio.instances.length > 2);
    const decodeErrEl = FakeAudio.instances[2];
    await waitFor(() =>
      ws.sent.some((m) => m.type === 'event' && m.event === 'started' && m.requestId === 'decode-err-clip')
    );
    decodeErrEl.error = { message: 'DECODE_ERROR' };
    decodeErrEl.emit('error');

    const decodeErrEvent = ws.sent.find(
      (m) => m.type === 'event' && m.event === 'error' && m.requestId === 'decode-err-clip'
    );
    assert.ok(decodeErrEvent, 'mid-playback audio error must emit an error event');
    assert.ok(
      String(decodeErrEvent.detail).includes('DECODE_ERROR'),
      `error event detail should contain DECODE_ERROR; got: ${decodeErrEvent.detail}`
    );

    const decodeErrDone = await waitFor(() => {
      engine.sample({ ParamMouthOpenY: 0 }, 0.06);
      return ws.sent.some((m) => m.type === 'event' && m.event === 'done' && m.requestId === 'decode-err-clip');
    }, 1500);
    assert.ok(decodeErrDone, 'clip must still finish with done after mid-playback audio error');
    engine.dispose();
  } finally {
    stubs.restore();
  }
});

test('audio Range requests: suffix ranges, end clamping, 416 only for bad starts, 200 when unsupported/malformed', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-range-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    const audioDir = path.join(tmpRoot, 'exports', 'audio');
    fs.mkdirSync(audioDir, { recursive: true });
    fs.writeFileSync(path.join(audioDir, 'short.wav'), '0123456789'); // 10 bytes

    // Suffix range: last 4 bytes.
    const suffixRes = makeMockRes();
    const suffixDone = new Promise((resolve) => suffixRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=-4' }),
      suffixRes
    );
    await suffixDone;
    assert.equal(suffixRes.statusCode, 206);
    assert.equal(suffixRes.headers['content-range'], 'bytes 6-9/10');
    assert.equal(suffixRes.getBuffer().toString('utf8'), '6789');

    // Open-ended range past EOF clamps instead of 416.
    const clampRes = makeMockRes();
    const clampDone = new Promise((resolve) => clampRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=2-' }),
      clampRes
    );
    await clampDone;
    assert.equal(clampRes.statusCode, 206);
    assert.equal(clampRes.headers['content-range'], 'bytes 2-9/10');
    assert.equal(clampRes.getBuffer().toString('utf8'), '23456789');

    // Explicit end past EOF clamps (browser probes like bytes=0-65535).
    const probeRes = makeMockRes();
    const probeDone = new Promise((resolve) => probeRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=0-65535' }),
      probeRes
    );
    await probeDone;
    assert.equal(probeRes.statusCode, 206);
    assert.equal(probeRes.headers['content-range'], 'bytes 0-9/10');
    assert.equal(probeRes.getBuffer().toString('utf8'), '0123456789');

    // Suffix larger than the file returns the whole file.
    const wholeRes = makeMockRes();
    const wholeDone = new Promise((resolve) => wholeRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=-500' }),
      wholeRes
    );
    await wholeDone;
    assert.equal(wholeRes.statusCode, 206);
    assert.equal(wholeRes.headers['content-range'], 'bytes 0-9/10');
    assert.equal(wholeRes.getBuffer().toString('utf8'), '0123456789');

    // Unsatifiable start keeps 416 semantics.
    const unsatRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=42-43' }),
      unsatRes
    );
    assert.equal(unsatRes.statusCode, 416);
    assert.equal(unsatRes.headers['content-range'], 'bytes */10');

    // Valid single range still returns 206 partial.
    const partialRes = makeMockRes();
    const partialDone = new Promise((resolve) => partialRes.once('finish', resolve));
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/short.wav', range: 'bytes=2-5' }),
      partialRes
    );
    await partialDone;
    assert.equal(partialRes.statusCode, 206);
    assert.equal(partialRes.headers['content-range'], 'bytes 2-5/10');
    assert.equal(partialRes.getBuffer().toString('utf8'), '2345');

    // Unsupported or malformed Range headers are ignored per RFC 9110 §14.2 and served with 200 full body.
    for (const badRange of ['bytes=5-2', 'bytes=0-1,5-9', 'items=0-5', 'Bytes=0-5']) {
      const fullRes = makeMockRes();
      const fullDone = new Promise((resolve) => fullRes.once('finish', resolve));
      await core.handleHttpRequest(
        makeMockReq({ url: '/api/agent/audio/short.wav', range: badRange }),
        fullRes
      );
      await fullDone;
      assert.equal(fullRes.statusCode, 200, `Range ${badRange} should fall back to 200`);
      assert.equal(fullRes.getBuffer().toString('utf8'), '0123456789', `Range ${badRange} should return full body`);
    }
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('aborted export uploads clean up temp files and keep the server responsive', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-abort-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  const server = http.createServer((req, res) => {
    void core.handleHttpRequest(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();

  try {
    const req = http.request({
      host: '127.0.0.1',
      port: addr.port,
      method: 'POST',
      path: '/api/agent/upload-export?path=aborted.webm',
      headers: { host: '127.0.0.1', 'content-length': '1000' },
    });
    req.on('error', () => {}); // destroy() triggers a client-side error; expected
    req.write(Buffer.alloc(20, 7));
    req.destroy();
    await new Promise((resolve) => setTimeout(resolve, 250));

    const exportsDir = path.join(tmpRoot, 'exports');
    const leftovers = fs.existsSync(exportsDir)
      ? fs.readdirSync(exportsDir).filter((n) => n.startsWith('.tmp-') || n === 'aborted.webm')
      : [];
    assert.deepEqual(leftovers, [], 'aborted upload must not leave temp or partial files');

    // The request handler promise must have resolved: server still responsive.
    const followRes = makeMockRes();
    const handled = await core.handleHttpRequest(makeMockReq({ url: '/api/agent/status' }), followRes);
    assert.equal(handled, true);
    assert.equal(followRes.statusCode, 200);
  } finally {
    server.close();
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('export upload aborted before the write stream opens leaves no temp file', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-early-abort-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    const req = makeMockReq({ method: 'POST', url: '/api/agent/upload-export?path=early.webm' });
    const res = makeMockRes();
    const pending = core.handleHttpRequest(req, res);
    req.emit('aborted');
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 100));

    const exportsDir = path.join(tmpRoot, 'exports');
    const leftovers = fs.existsSync(exportsDir)
      ? fs.readdirSync(exportsDir).filter((n) => n.includes('.tmp-') || n === 'early.webm')
      : [];
    assert.deepEqual(leftovers, [], 'early-aborted upload must not leave any temp or partial file');
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('idle state transitions clear stale cached params for newly connected clients', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-idle-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    const thinkingRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/state',
        body: { state: 'thinking', params: { ParamAngleX: 20 } },
      }),
      thinkingRes
    );
    assert.equal(thinkingRes.statusCode, 200);

    const idleRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({ method: 'POST', url: '/api/agent/state', body: { state: 'idle' } }),
      idleRes
    );
    assert.equal(idleRes.statusCode, 200);

    const ws = new MockWs();
    core.handleWsConnection(ws, 'studio');
    const sync = ws.sent.find((m) => m.type === 'state');
    assert.ok(sync, 'new client must receive the cached state sync');
    assert.equal(sync.payload.state, 'idle');
    assert.equal(
      sync.payload.params,
      undefined,
      'stale params must not be re-applied to clients that connect after idle'
    );
    ws.close();
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('state cache replaces params like live clients instead of merging them', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-driver-state-replace-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });
  try {
    const firstRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/state',
        body: { state: 'thinking', params: { ParamAngleX: 20, ParamEyeLOpen: 0.3 } },
      }),
      firstRes
    );
    assert.equal(firstRes.statusCode, 200);

    const ws1 = new MockWs();
    core.handleWsConnection(ws1, 'studio');
    const sync1 = ws1.sent.find((m) => m.type === 'state');
    assert.ok(sync1, 'first client must receive cached state sync');
    assert.deepEqual(sync1.payload.params, { ParamAngleX: 20, ParamEyeLOpen: 0.3 });
    ws1.close();

    const secondRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/state',
        body: { params: { ParamAngleX: 5 } },
      }),
      secondRes
    );
    assert.equal(secondRes.statusCode, 200);

    const ws2 = new MockWs();
    core.handleWsConnection(ws2, 'studio');
    const sync2 = ws2.sent.find((m) => m.type === 'state');
    assert.ok(sync2, 'reconnecting client must receive cached state sync');
    assert.deepEqual(sync2.payload.params, { ParamAngleX: 5 });
    ws2.close();
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Gemini Live CLI finishes turns that end with no audio chunks (tool-call-only turns)', async () => {
  const bridge = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'GET' && pathname === '/api/agent/status') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          connectedClients: 1,
          clients: [
            {
              role: 'studio',
              primary: true,
              characterId: 'char-a',
              expressions: ['neutral'],
              props: [],
            },
          ],
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((resolve) => bridge.listen(0, '127.0.0.1', resolve));
  const bridgePort = bridge.address().port;

  const wss = new WebSocketServer({ port: 0 });
  await new Promise((resolve) => wss.once('listening', resolve));
  const wsPort = wss.address().port;

  const framesReceived = [];
  wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ setupComplete: {} }));
    socket.on('message', (data) => {
      let frame;
      try {
        frame = JSON.parse(String(data));
      } catch {
        return;
      }
      framesReceived.push(frame);
      // Emulate a backend that answers every user turn with turnComplete and no audio
      // (e.g. tool-call-only turns).
      if (frame.clientContent) {
        socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
      }
    });
  });

  const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'agent-gemini-live.mjs');
  const child = spawn(process.execPath, [scriptPath], {
    env: {
      ...process.env,
      GEMINI_API_KEY: 'stub-key',
      AGENT_DRIVER_URL: `http://127.0.0.1:${bridgePort}`,
      GEMINI_WS_BASE_URL: `ws://127.0.0.1:${wsPort}`,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => {
    stdout += c.toString('utf8');
  });
  child.stderr.on('data', (c) => {
    stderr += c.toString('utf8');
  });

  try {
    assert.ok(
      await waitFor(() => stdout.includes('[Live Ready]'), 5000, 20),
      'child should reach Live Ready after setupComplete; stderr: ' + stderr
    );

    child.stdin.write('hi\n');
    assert.ok(
      await waitFor(() => framesReceived.some((f) => f.clientContent), 3000, 20),
      'child should send the user turn over the Live socket'
    );

    // turnComplete with zero audio chunks must still finish the turn and re-prompt.
    const reprompted = await waitFor(
      () => stdout.split('You >').length - 1 >= 2,
      4000,
      20
    );
    assert.ok(reprompted, 'zero-audio turnComplete must finish the turn and return to the prompt');
  } finally {
    child.kill('SIGKILL');
    wss.close();
    bridge.close();
  }
});
