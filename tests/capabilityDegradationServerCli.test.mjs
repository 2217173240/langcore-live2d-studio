import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer as createViteServer } from 'vite';
import { agentDriverPlugin } from '../server/agentDriverPlugin.ts';
import {
  DEFAULT_BRIDGE_CAPABILITIES,
  formatBridgeToolResponse,
  normalizeBridgeCapabilities,
} from '../scripts/agent-gemini-live.mjs';
import { createTextureViewerServer } from '../scripts/texture-viewer/server.mjs';
import { vtsIphoneBridgePlugin } from '../scripts/vtsIphoneBridgePlugin.mjs';
import {
  AGENT_WS_MAX_PAYLOAD_BYTES,
  AGENT_WS_PATH,
  createAgentDriverCore,
} from '../server/agentDriverCore.ts';
import { createPetBridgeCore } from '../server/petBridgeCore.ts';
import { presenceDevPlugin } from '../server/presenceDevPlugin.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

async function waitFor(predicate, timeoutMs = 4000, stepMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return false;
}

function makeMockReq({
  method = 'GET',
  url = '/',
  host = '127.0.0.1:5179',
  headers = {},
  remoteAddress = '127.0.0.1',
  body,
  emitError,
  emitAbort,
  emitPrematureClose,
} = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host, ...headers };
  req.socket = { remoteAddress };
  req.complete = false;
  req.resume = () => {};
  req.pause = () => {};
  queueMicrotask(() => {
    if (body !== undefined) {
      const buf = Buffer.isBuffer(body)
        ? body
        : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      req.emit('data', buf);
    }
    if (emitError) {
      req.emit('error', emitError);
      return;
    }
    if (emitAbort) {
      req.emit('aborted');
      return;
    }
    if (emitPrematureClose) {
      req.emit('close');
      return;
    }
    req.complete = true;
    req.emit('end');
  });
  return req;
}

function makeMockRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.writableEnded = false;
  res.destroyed = false;
  res.chunks = [];
  res.setHeader = (k, v) => {
    res.headers[k.toLowerCase()] = v;
  };
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code;
    for (const [k, v] of Object.entries(hdrs)) {
      res.headers[k.toLowerCase()] = v;
    }
  };
  res.write = (chunk) => {
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return true;
  };
  res.end = (chunk, cb) => {
    if (chunk !== undefined) {
      res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    res.writableEnded = true;
    res.emit('finish');
    if (typeof cb === 'function') cb();
  };
  res.getText = () => Buffer.concat(res.chunks).toString('utf8');
  res.getJson = () => JSON.parse(res.getText());
  return res;
}

function makePng(width, height) {
  const png = new PNG({ width, height });
  png.data.fill(255);
  return PNG.sync.write(png);
}

test('MCP stdio server rejects non-object JSON with -32600 without crashing and includes HTTP status on errors', async (t) => {
  let mode = 'html-502';
  const bridge = http.createServer((_req, res) => {
    if (mode === 'html-502') {
      res.writeHead(502, { 'Content-Type': 'text/html' });
      res.end('<html>Bad Gateway</html>');
      return;
    }
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'BAD_PAYLOAD' }));
  });
  await new Promise((resolve) => bridge.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${bridge.address().port}`;

  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts', 'agent-mcp-server.mjs')], {
    env: { ...process.env, AGENT_DRIVER_URL: baseUrl },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  t.after(async () => {
    child.kill();
    await new Promise((resolve) => bridge.close(resolve));
  });

  const received = [];
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim()) received.push(JSON.parse(line));
    }
  });

  // Valid JSON values that are not JSON-RPC request objects must emit -32600 and keep process alive.
  for (const raw of ['null', '42', '"hello"', '[1,2]', 'true']) {
    child.stdin.write(`${raw}\n`);
  }
  assert.ok(await waitFor(() => received.length >= 5, 3000));
  for (let i = 0; i < 5; i++) {
    assert.equal(received[i].error?.code, -32600);
    assert.equal(received[i].id, null);
  }
  assert.equal(child.exitCode, null);

  // Process remains healthy and handles ping + HTML 502 error status propagation.
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'ping' })}\n`);
  assert.ok(await waitFor(() => received.some((m) => m.id === 10), 3000));
  assert.deepEqual(received.find((m) => m.id === 10).result, {});

  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'avatar_get_capabilities', arguments: {} },
    })}\n`
  );
  assert.ok(await waitFor(() => received.some((m) => m.id === 11), 3000));
  const htmlErr = received.find((m) => m.id === 11);
  assert.equal(htmlErr.result.isError, true);
  const htmlPayload = JSON.parse(htmlErr.result.content[0].text);
  assert.equal(htmlPayload.status, 502);
  assert.match(htmlPayload.raw, /Bad Gateway/);

  mode = 'json-400';
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'avatar_set_state', arguments: { state: 'invalid' } },
    })}\n`
  );
  assert.ok(await waitFor(() => received.some((m) => m.id === 12), 3000));
  const jsonErr = received.find((m) => m.id === 12);
  assert.equal(jsonErr.result.isError, true);
  const jsonPayload = JSON.parse(jsonErr.result.content[0].text);
  assert.equal(jsonPayload.status, 400);
  assert.equal(jsonPayload.error, 'BAD_PAYLOAD');
});

test('Gemini Live helpers preserve defaults and propagate bridge errors', () => {
  assert.deepEqual(DEFAULT_BRIDGE_CAPABILITIES.expressions, ['default', 'happy', 'surprised']);
  assert.deepEqual(normalizeBridgeCapabilities(null), {
    role: 'studio',
    characterId: 'avatar',
    expressions: ['default', 'happy', 'surprised'],
    props: [],
  });
  assert.deepEqual(
    formatBridgeToolResponse({ ok: true, status: 200, data: {} }),
    { ok: true, status: 200 }
  );
  assert.deepEqual(
    formatBridgeToolResponse({ ok: false, status: 400, data: { error: 'INVALID_EXPRESSION' } }),
    { ok: false, status: 400, error: 'INVALID_EXPRESSION' }
  );
  assert.deepEqual(
    formatBridgeToolResponse({ ok: false, status: 502, data: { raw: '<html>down</html>' } }),
    { ok: false, status: 502, error: '<html>down</html>' }
  );
  assert.deepEqual(
    formatBridgeToolResponse({ ok: false, status: 503, data: {} }),
    { ok: false, status: 503, error: 'Bridge returned HTTP 503' }
  );
  assert.deepEqual(
    formatBridgeToolResponse({ ok: false, status: 500, data: { error: '', raw: 'fallback raw' } }),
    { ok: false, status: 500, error: 'fallback raw' }
  );
  assert.deepEqual(
    formatBridgeToolResponse({ ok: false, status: 500, data: { error: '   ' } }),
    { ok: false, status: 500, error: 'Bridge returned HTTP 500' }
  );
});

test('Gemini Live CLI keeps GEMINI_API_KEY fail-fast, boots degraded without bridge, recovers via /refresh, survives thinking failure, and propagates tool errors', async (t) => {
  const scriptPath = path.join(REPO_ROOT, 'scripts', 'agent-gemini-live.mjs');

  // Missing GEMINI_API_KEY stays fail-fast.
  const noKeyExit = await new Promise((resolve) => {
    const proc = spawn(process.execPath, [scriptPath], {
      env: { ...process.env, GEMINI_API_KEY: '' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    proc.on('close', (code) => resolve(code));
  });
  assert.equal(noKeyExit, 1);

  let bridgeClients = [];
  let stateMode = 'fail-500';
  const bridge = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (req.method === 'GET' && pathname === '/api/agent/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          connectedClients: bridgeClients.length,
          clients: bridgeClients,
        })
      );
      return;
    }
    if (req.method === 'POST' && pathname === '/api/agent/state') {
      if (stateMode === 'fail-500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'BRIDGE_STATE_ERROR' }));
        return;
      }
      if (stateMode === 'tool-400') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'UNKNOWN_EXPR' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise((resolve) => bridge.listen(0, '127.0.0.1', resolve));
  const bridgePort = bridge.address().port;

  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => wss.once('listening', resolve));
  const wsPort = wss.address().port;

  const frames = [];
  let activeSocket = null;
  wss.on('connection', (socket) => {
    activeSocket = socket;
    socket.send(JSON.stringify({ setupComplete: {} }));
    socket.on('message', (data) => {
      const frame = JSON.parse(String(data));
      frames.push(frame);
      if (frame.clientContent) {
        if (stateMode === 'tool-400') {
          socket.send(
            JSON.stringify({
              toolCall: {
                functionCalls: [{ id: 'tc-1', name: 'control_avatar', args: { expression: 'bad' } }],
              },
            })
          );
          return;
        }
        socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
      }
      if (frame.toolResponse) {
        socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
      }
    });
  });

  const child = spawn(process.execPath, [scriptPath], {
    env: {
      ...process.env,
      GEMINI_API_KEY: 'stub-key',
      AGENT_DRIVER_URL: `http://127.0.0.1:${bridgePort}`,
      GEMINI_WS_BASE_URL: `ws://127.0.0.1:${wsPort}`,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  t.after(() => {
    child.kill('SIGKILL');
    wss.close();
    bridge.close();
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
  child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });

  // Boots degraded when connectedClients === 0 and sends default expression enum.
  assert.ok(await waitFor(() => stdout.includes('[Live Ready]'), 5000), `stderr: ${stderr}`);
  assert.match(stderr, /degraded audio\/text mode/);
  const setup = frames.find((f) => f.setup);
  assert.deepEqual(
    setup.setup.tools[0].functionDeclarations[0].parameters.properties.expression.enum,
    ['default', 'happy', 'surprised']
  );

  // Bridge connects later -> /refresh picks up live capabilities cleanly.
  bridgeClients = [
    {
      role: 'studio',
      primary: true,
      characterId: 'pack-live',
      expressions: ['neutral', 'smile'],
      props: [{ id: 'hat', label: 'Hat', visible: false }],
    },
  ];
  child.stdin.write('/refresh\n');
  assert.ok(await waitFor(() => stdout.includes('"characterId": "pack-live"'), 3000));

  // Thinking state HTTP 500 must NOT drop the Gemini turn.
  child.stdin.write('hello offline state\n');
  assert.ok(await waitFor(() => frames.some((f) => f.clientContent), 3000));
  assert.match(stderr, /Failed to set thinking state \(HTTP 500\)/);
  assert.ok(await waitFor(() => stdout.split('You >').length - 1 >= 3, 3000));

  // Tool call returning HTTP 400 preserves applied.data.error in toolResponse.
  stateMode = 'tool-400';
  child.stdin.write('trigger tool error\n');
  assert.ok(await waitFor(() => frames.some((f) => f.toolResponse), 3000));
  const toolResp = frames.find((f) => f.toolResponse).toolResponse.functionResponses[0];
  assert.equal(toolResp.response.ok, false);
  assert.equal(toolResp.response.status, 400);
  assert.equal(toolResp.response.error, 'UNKNOWN_EXPR');

  // This bridge has no interrupt endpoint. A rejected stop must not claim success.
  assert.ok(await waitFor(() => stdout.split('You >').length - 1 >= 4, 3000));
  child.stdin.write('/stop\n');
  assert.ok(await waitFor(() => stdout.split('You >').length - 1 >= 5, 3000));
  assert.doesNotMatch(stdout, /\[Interrupted\]/);
  assert.ok(await waitFor(() => stderr.includes('404'), 3000));

  // Closing the Live WS exits cleanly instead of hanging.
  activeSocket?.close();
  assert.ok(await waitFor(() => child.exitCode !== null, 3000));
});

test('presenceDevPlugin enforces 1024-byte POST limit (413) and handles req error (400)', async () => {
  const routes = new Map();
  presenceDevPlugin().configureServer({
    middlewares: {
      use(route, handler) {
        routes.set(route, handler);
      },
    },
  });
  const handler = routes.get('/api/presence');

  // Content-Length > 1024 -> 413
  const headerBigRes = makeMockRes();
  handler(
    makeMockReq({ method: 'POST', url: '/', headers: { 'content-length': '2048' }, body: '{}' }),
    headerBigRes
  );
  assert.equal(headerBigRes.statusCode, 413);

  // Streaming body > 1024 bytes without Content-Length -> 413
  const streamBigRes = makeMockRes();
  const streamDone = new Promise((resolve) => streamBigRes.once('finish', resolve));
  handler(
    makeMockReq({ method: 'POST', url: '/', body: JSON.stringify({ id: 'a'.repeat(1200) }) }),
    streamBigRes
  );
  await streamDone;
  assert.equal(streamBigRes.statusCode, 413);

  // Request stream error -> 400
  const errRes = makeMockRes();
  const errDone = new Promise((resolve) => errRes.once('finish', resolve));
  handler(
    makeMockReq({ method: 'POST', url: '/', emitError: new Error('socket reset') }),
    errRes
  );
  await errDone;
  assert.equal(errRes.statusCode, 400);

  // Request abort -> 400
  const abortRes = makeMockRes();
  const abortDone = new Promise((resolve) => abortRes.once('finish', resolve));
  handler(
    makeMockReq({ method: 'POST', url: '/', emitAbort: true }),
    abortRes
  );
  await abortDone;
  assert.equal(abortRes.statusCode, 400);

  // Request premature close (!complete) -> 400
  const closeRes = makeMockRes();
  const closeDone = new Promise((resolve) => closeRes.once('finish', resolve));
  handler(
    makeMockReq({ method: 'POST', url: '/', emitPrematureClose: true }),
    closeRes
  );
  await closeDone;
  assert.equal(closeRes.statusCode, 400);

  // Valid payload succeeds with 200
  const okRes = makeMockRes();
  const okDone = new Promise((resolve) => okRes.once('finish', resolve));
  handler(
    makeMockReq({ method: 'POST', url: '/', body: { id: 'valid-session-id-1234' } }),
    okRes
  );
  await okDone;
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.getJson().count, 1);
});

test('agentDriverCore guards malformed URLs and handles FS errors as JSON', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-srv-agent-'));
  const core = createAgentDriverCore({ projectRoot: tmpRoot, allowLan: false });

  try {
    // Malformed URL returns false instead of throwing.
    const badUrlRes = makeMockRes();
    const handledBad = await core.handleHttpRequest(
      makeMockReq({ url: 'http://[invalid' }),
      badUrlRes
    );
    assert.equal(handledBad, false);

    // FS mkdirSync failure returns structured 500 JSON (file exists where `exports` dir must be created).
    fs.writeFileSync(path.join(tmpRoot, 'exports'), 'not-a-directory');
    const uploadErrRes = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({
        method: 'POST',
        url: '/api/agent/upload-export?path=clip.webm',
        body: Buffer.from('WEBM'),
      }),
      uploadErrRes
    );
    assert.equal(uploadErrRes.statusCode, 500);
    assert.equal(uploadErrRes.getJson().ok, false);

    // Missing audio file returns structured 404 JSON.
    const audio404Res = makeMockRes();
    await core.handleHttpRequest(
      makeMockReq({ url: '/api/agent/audio/missing.wav' }),
      audio404Res
    );
    assert.equal(audio404Res.statusCode, 404);
    assert.equal(audio404Res.getJson().ok, false);
  } finally {
    await core.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('the Vite Agent bridge accepts a full-size capability update and closes an oversized frame', { timeout: 10000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-plugin-'));
  const vite = await createViteServer({
    root, configFile: false, envFile: false, plugins: [agentDriverPlugin()],
    server: { host: '127.0.0.1', port: 0, ws: false, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  let socket;
  t.after(async () => {
    socket?.terminate();
    await vite.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await vite.listen();
  const host = '127.0.0.1:' + vite.httpServer.address().port;
  socket = new WebSocket('ws://' + host + AGENT_WS_PATH + '?role=studio');
  await once(socket, 'message', { signal: t.signal });
  const update = JSON.stringify({ type: 'capabilities', capabilities: { characterId: 'studio-pack' } });
  const frame = update.padEnd(AGENT_WS_MAX_PAYLOAD_BYTES);
  const received = once(socket, 'pong', { signal: t.signal });
  socket.send(frame);
  socket.ping();
  await received;
  const status = await (await fetch('http://' + host + '/api/agent/status')).json();
  assert.equal(status.clients[0].characterId, 'studio-pack');
  const closed = once(socket, 'close', { signal: t.signal });
  socket.send(frame + ' ');
  assert.equal((await closed)[0], 1009);
});

test('petBridgeCore guards malformed URLs and rejects oversized/malformed/aborted JSON explicitly', async () => {
  const bridge = createPetBridgeCore({
    isElectronAvailable: () => true,
    isRunning: () => true,
    open: async () => {},
    close: async () => {},
    sendCommand: () => {},
  });

  // Malformed URL returns false without throwing.
  const badUrlRes = makeMockRes();
  assert.equal(
    await bridge.handleHttpRequest(makeMockReq({ url: 'http://[invalid' }), badUrlRes, 'http://127.0.0.1:5179'),
    false
  );

  // Oversized body (> 1 MB) -> 413 BODY_TOO_LARGE
  const bigRes = makeMockRes();
  await bridge.handleHttpRequest(
    makeMockReq({
      method: 'POST',
      url: '/api/pet/open',
      body: Buffer.alloc(1024 * 1024 + 16, 0x61),
    }),
    bigRes,
    'http://127.0.0.1:5179'
  );
  assert.equal(bigRes.statusCode, 413);
  assert.equal(bigRes.getJson().error, 'BODY_TOO_LARGE');

  // Malformed JSON -> 400 INVALID_JSON
  const badJsonRes = makeMockRes();
  await bridge.handleHttpRequest(
    makeMockReq({ method: 'POST', url: '/api/pet/command', body: '{broken' }),
    badJsonRes,
    'http://127.0.0.1:5179'
  );
  assert.equal(badJsonRes.statusCode, 400);
  assert.equal(badJsonRes.getJson().error, 'INVALID_JSON');

  // Non-object JSON array -> 400 INVALID_JSON
  const arrRes = makeMockRes();
  await bridge.handleHttpRequest(
    makeMockReq({ method: 'POST', url: '/api/pet/command', body: '["show"]' }),
    arrRes,
    'http://127.0.0.1:5179'
  );
  assert.equal(arrRes.statusCode, 400);
  assert.equal(arrRes.getJson().error, 'INVALID_JSON');

  // Aborted body -> 400 REQUEST_ABORTED
  const abortRes = makeMockRes();
  await bridge.handleHttpRequest(
    makeMockReq({ method: 'POST', url: '/api/pet/open', emitAbort: true }),
    abortRes,
    'http://127.0.0.1:5179'
  );
  assert.equal(abortRes.statusCode, 400);
  assert.equal(abortRes.getJson().error, 'REQUEST_ABORTED');
});

test('vtsIphoneBridgePlugin creates fresh controller per server reuse and rejects aborted bodies cleanly', async () => {
  const plugin = vtsIphoneBridgePlugin();
  const attach = () => {
    let middleware = null;
    const httpServer = new EventEmitter();
    plugin.configureServer({
      middlewares: {
        use(fn) {
          middleware = fn;
        },
      },
      httpServer,
    });
    return { middleware, httpServer };
  };

  const s1 = attach();
  s1.httpServer.emit('close');
  const closedRes = makeMockRes();
  s1.middleware(makeMockReq({ method: 'GET', url: '/api/iphone/stream' }), closedRes, () => {});
  assert.equal(closedRes.statusCode, 503);

  // Reconfiguring the same plugin instance must start fresh (not latched closed).
  const s2 = attach();
  const sseReq = makeMockReq({ method: 'GET', url: '/api/iphone/stream' });
  const sseRes = makeMockRes();
  s2.middleware(sseReq, sseRes, () => {});
  assert.equal(sseRes.statusCode, 200);
  assert.match(sseRes.headers['content-type'], /text\/event-stream/);
  s2.httpServer.emit('close');

  // Aborted and prematurely closed POST bodies reject cleanly with 400.
  const s3 = attach();
  const abortRes = makeMockRes();
  const abortDone = new Promise((resolve) => abortRes.once('finish', resolve));
  s3.middleware(
    makeMockReq({
      method: 'POST',
      url: '/api/iphone/control',
      body: '{"expressionId":"hap',
      emitAbort: true,
    }),
    abortRes,
    () => {}
  );
  await abortDone;
  assert.equal(abortRes.statusCode, 400);
  assert.equal(abortRes.getJson().error, 'REQUEST_ABORTED');

  const closeRes = makeMockRes();
  const closeDone = new Promise((resolve) => closeRes.once('finish', resolve));
  s3.middleware(
    makeMockReq({
      method: 'POST',
      url: '/api/iphone/control',
      body: '{"expressionId":"hap',
      emitPrematureClose: true,
    }),
    closeRes,
    () => {}
  );
  await closeDone;
  assert.equal(closeRes.statusCode, 400);
  assert.equal(closeRes.getJson().error, 'REQUEST_ABORTED');
  s3.httpServer.emit('close');
});

test('texture-viewer returns 400 on malformed asset encoding, handles aborted uploads, and reports EADDRINUSE cleanly', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-srv-tex-'));
  const publicDir = path.join(root, 'public');
  const charsSrcDir = path.join(root, 'src', 'characters');
  const partsDir = path.join(publicDir, 'model', 'parts');
  fs.mkdirSync(partsDir, { recursive: true });
  fs.mkdirSync(path.join(charsSrcDir, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(partsDir, 'face_base.png'), makePng(16, 16));
  fs.writeFileSync(
    path.join(charsSrcDir, 'demo', 'pack.json'),
    JSON.stringify({ id: 'demo', assetBase: './model', rig: 'rig.json' })
  );
  fs.writeFileSync(
    path.join(publicDir, 'model', 'rig.json'),
    JSON.stringify({
      schema: 1,
      canvasWidth: 64,
      canvasHeight: 64,
      parts: [{ id: 'face_base', zIndex: 1, src: './model/parts/face_base.png', bounds: { x: 0, y: 0, w: 16, h: 16 } }],
    })
  );

  const server = createTextureViewerServer({ repoRoot: root, publicDir, charsSrcDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  // Malformed percent-encoding -> 400 JSON (not 500).
  const badEncRes = await fetch(`${base}/assets/%E0%A4%A`);
  assert.equal(badEncRes.status, 400);
  const badEncJson = await badEncRes.json();
  assert.match(badEncJson.error, /Invalid URL encoding/);

  // Aborted POST upload leaves server healthy.
  await new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/api/save-part?char=demo&part=face_base',
      headers: {
        Host: `127.0.0.1:${port}`,
        'Content-Type': 'image/png',
        'Content-Length': '500',
      },
    });
    req.on('error', () => resolve());
    req.write(Buffer.alloc(16, 1));
    req.destroy();
    setTimeout(resolve, 100);
  });
  const packsRes = await fetch(`${base}/api/packs`);
  assert.equal(packsRes.status, 200);

  // CLI entrypoint handles EADDRINUSE cleanly with exitCode 1 and clear stderr message.
  const eaddr = await new Promise((resolve) => {
    const proc = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts', 'texture-viewer', 'server.mjs')], {
      env: { ...process.env, TEXTURE_VIEWER_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    proc.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    proc.on('close', (code) => resolve({ code, stderr }));
  });
  assert.equal(eaddr.code, 1);
  assert.match(eaddr.stderr, /already in use/);
});
