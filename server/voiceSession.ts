import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { createMossWire, MAX_OUTPUT_BYTES, type Frame } from './mossWire.ts';
// @ts-expect-error 实验模块在 Node 中直接运行，没有单独的类型声明。
import { createAvatarToolDispatcher, createTaskController } from '../scripts/experiments/task-controller.mjs';
// @ts-expect-error 模拟服务在开发环境内运行。
import { createMossLiveSimServer } from '../scripts/experiments/moss-live-sim-server.mjs';

export interface VoiceOptions {
  mode: 'sim' | 'moss-live';
  upstreamUrl?: string;
  apiKey?: string;
  maxDurationSec?: number;
  taggedV1?: boolean;
  agentOrigin?: string;
}

const liveBase = 'wss://api.moss.cn/v1/realtime';
const liveUrl = liveBase + '?model=moss-live-1.1';
const path = '/ws/voice';
function endpoint(options: VoiceOptions) {
  const { mode, upstreamUrl } = options;
  if (mode === 'moss-live' && (upstreamUrl === undefined || upstreamUrl === liveBase || upstreamUrl === liveUrl)) return liveUrl;
  if (mode === 'sim' && upstreamUrl && /^ws:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(upstreamUrl) &&
      Number(new URL(upstreamUrl).port || '80') <= 65535) return upstreamUrl;
  throw new RangeError('INVALID_UPSTREAM');
}
function transmit(ws: WebSocket, frame: Frame) {
  if (ws.readyState !== WebSocket.OPEN) return false;
  ws.send(frame instanceof Uint8Array ? frame : JSON.stringify(frame));
  return true;
}
function reject(ws: WebSocket, code: string) {
  transmit(ws, { type: 'voice:error', code });
  ws.close(1008);
}

function connect(client: WebSocket, options: VoiceOptions, origin: string, release: () => void) {
  const url = endpoint(options);
  const live = options.mode === 'moss-live';
  // 模拟端只使用一次性本地标识，绝不读取或转发生产凭据。
  const credential = live ? (options.apiKey ?? process.env.MOSS_API_KEY)?.trim() : randomUUID();
  if (!credential || /[^\x21-\x7e]/.test(credential)) {
    reject(client, 'MISSING_API_KEY');
    release();
    return;
  }
  const upstream = new WebSocket(url, {
    headers: { Authorization: 'Bearer ' + credential }, followRedirects: false, handshakeTimeout: 5000,
    maxPayload: MAX_OUTPUT_BYTES, perMessageDeflate: false,
  });
  const dispatch = createAvatarToolDispatcher(options.agentOrigin ?? origin);
  const tasks = createTaskController();
  let done = false;
  let closing: NodeJS.Timeout | undefined;
  const deadline = setTimeout(() => close('duration_limit'), (options.maxDurationSec ?? 300) * 1000);

  function finish(error?: string) {
    if (done) return;
    done = true;
    clearTimeout(deadline);
    clearTimeout(closing);
    if (error) transmit(client, { type: 'voice:error', code: error, usage: null });
    if (upstream.readyState !== WebSocket.CLOSED) upstream.terminate();
    client.close();
    release();
  }
  function close(reason: string) {
    if (done || closing) return;
    if (upstream.readyState !== WebSocket.OPEN) return finish('USAGE_UNKNOWN');
    wire.close(reason);
  }
  function send(frame: Frame) {
    const hangup = !(frame instanceof Uint8Array) && frame.action === 'session.close';
    if (done || (closing && !hangup)) return;
    if (upstream.bufferedAmount > 64 * 1024 && !hangup) {
      close('uplink_overflow');
      return;
    }
    if (!transmit(upstream, frame)) finish('UPSTREAM_DISCONNECTED');
  }
  function emit(frame: Frame) {
    if (done) return;
    if (!(frame instanceof Uint8Array)) {
      const { action, data } = frame;
      if (frame.type === 'voice:closing') {
        clearTimeout(deadline);
        closing = setTimeout(() => finish('USAGE_UNKNOWN'), 5000);
      } else if (action === 'session.closed') {
        transmit(client, frame);
        finish();
        return;
      } else if (action === 'response.function_call_arguments.done') {
        void dispatch(data).then(
          (output: unknown) => wire.toolResult(data.call_id, output),
          () => wire.toolResult(data.call_id, { error: 'AVATAR_ACTION_UNCONFIRMED' }),
        );
      } else if (action === 'session.delegation.created') {
        tasks.proposeTask({ taskId: data.delegation.id, objective: data.objective, idempotencyKey: data.event_id });
      } else if (action === 'session.delegation.cancelled') {
        void tasks.cancelTask(data.delegation_id);
      } else if (action === 'session.commentary.appended') tasks.acknowledge(data);
    }
    if (!closing && client.bufferedAmount > 192_000) return close('downlink_overflow');
    transmit(client, frame);
  }
  const wire = createMossWire({ send, emit, taggedV1: options.taggedV1 });
  function control(m: Record<string, any>) {
    const cmd = m.type ?? m.action;
    if (cmd === 'session.close' || cmd === 'voice:close') return close('hangup');
    if (wire.state !== 'live') return;
    if (cmd === 'playout:receipt' || cmd === 'playout:stopped') {
      const d = m.receipt ?? m.data ?? m;
      const action = cmd === 'playout:stopped' ? 'playback.stopped' :
        d.action ?? (d.type && d.type !== 'playout:receipt' ? d.type : 'playback.chunk.completed');
      wire.receipt({ ...d, action });
    } else if (cmd === 'session.thinking.append' || cmd === 'session.commentary.append') {
      if (!wire.append({ ...m, action: cmd })) transmit(client, { type: 'voice:error', code: 'APPEND_REJECTED' });
    } else if (cmd === 'task:approve') {
      const handle = tasks.approveTask(m.taskId, m.revision);
      if (!handle) return transmit(client, { type: 'voice:error', code: 'TASK_UNAVAILABLE' });
      void handle.done.then(({ accepted }: { accepted: boolean }) => {
        if (accepted && !done && wire.state === 'live') tasks.deliver(handle.taskId, handle.revision, wire.append);
      });
    } else if (cmd === 'task:cancel') {
      const task = tasks.getTask(m.taskId);
      if (task && (m.revision === undefined || m.revision === task.revision)) {
        wire.cancelDelegation(m.taskId);
        void tasks.cancelTask(m.taskId, task.revision);
      }
    } else if (cmd === 'sim.control' && !live && typeof m.cue === 'string') {
      send({ action: 'sim.control', cue: m.cue });
    } else transmit(client, { type: 'voice:error', code: 'UNSUPPORTED_CONTROL' });
  }

  upstream.on('open', () => wire.open());
  upstream.on('message', (raw, binary) => {
    if (done) return;
    try {
      if (binary) wire.receive(raw as Buffer);
      else {
        const text = raw.toString();
        if (live && text.includes(credential)) return close('invalid_upstream');
        wire.receive(JSON.parse(text));
      }
    } catch {
      close('invalid_upstream');
    }
  });
  upstream.on('error', () => finish('UPSTREAM_ERROR'));
  upstream.on('close', () => finish('USAGE_UNKNOWN'));
  client.on('message', (raw, binary) => {
    if (done || closing) return;
    if (binary) {
      if (!wire.microphone(raw as Buffer)) transmit(client, { type: 'voice:error', code: 'INVALID_MIC_FRAME' });
      return;
    }
    try { control(JSON.parse(raw.toString())); }
    catch { transmit(client, { type: 'voice:error', code: 'INVALID_CONTROL' }); }
  });
  client.once('close', () => close('client_disconnected'));
  client.once('error', () => close('client_error'));
  return () => close('shutdown');
}

function authorized(req: IncomingMessage, server: Server) {
  const addr = server.address();
  if (!addr || typeof addr === 'string' || addr.address !== '127.0.0.1' ||
      req.socket.remoteAddress !== '127.0.0.1' || req.socket.localAddress !== '127.0.0.1') return false;
  const host = '127.0.0.1:' + addr.port;
  return req.headers.host === host && req.headers.origin === 'http://' + host &&
    req.headersDistinct.host?.length === 1 && req.headersDistinct.origin?.length === 1;
}

// 由本地开发进程显式安装。单连接独占，其他升级路径交回原有监听器。
export async function mountVoiceBridge(server: Server, options: VoiceOptions) {
  if (!['development', 'test', undefined].includes(process.env.NODE_ENV)) throw new Error('DEV_ONLY');
  const seconds = options.maxDurationSec ?? 300;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) throw new RangeError('INVALID_DURATION');
  if (options.agentOrigin !== undefined) createAvatarToolDispatcher(options.agentOrigin);
  const sim = options.mode === 'sim' && options.upstreamUrl === undefined ? await createMossLiveSimServer() : null;
  const config = { ...options, upstreamUrl: sim?.url ?? options.upstreamUrl };
  endpoint(config);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  let occupied = false;
  let settled = Promise.resolve();
  let shutdown: (() => void) | undefined;
  let disposed: Promise<void> | undefined;
  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    if (req.url !== path) return;
    const allowed = authorized(req, server);
    if (!allowed || occupied) {
      const status = allowed ? '409 Conflict' : '403 Forbidden';
      socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, client => {
      occupied = true;
      client.on('error', () => client.terminate());
      settled = new Promise<void>(resolve => {
        shutdown = connect(client, config, 'http://' + req.headers.host, () => {
          occupied = false;
          shutdown = undefined;
          resolve();
        });
      });
    });
  }
  server.on('upgrade', upgrade);
  function dispose(): Promise<void> {
    if (!disposed) {
      server.off('upgrade', upgrade);
      shutdown?.();
      const detached = new Promise<void>(resolve => sockets.close(() => resolve()));
      disposed = Promise.all([settled, detached]).then(() => sim?.close());
    }
    return disposed;
  }
  server.once('close', dispose);
  return dispose;
}

export async function createVoiceBridgeServer(options: VoiceOptions = { mode: 'sim' }) {
  const server = createServer((_req, res) => res.writeHead(404).end());
  const dispose = await mountVoiceBridge(server, options);
  server.on('upgrade', (req, socket) => {
    if (req.url !== path) socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  });
  server.listen(0, '127.0.0.1');
  try { await once(server, 'listening'); } catch (error) {
    await dispose();
    throw error;
  }
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('LOOPBACK_UNAVAILABLE');
  const host = '127.0.0.1:' + addr.port;
  let stopped: Promise<void> | undefined;
  return {
    server, url: 'ws://' + host + path, origin: 'http://' + host,
    close() {
      stopped ??= dispose().then(() => new Promise<void>(resolve => server.close(() => resolve())));
      return stopped;
    },
  };
}
