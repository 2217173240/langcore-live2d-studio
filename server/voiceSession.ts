import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { createCompanionMemoryStore, type CompanionMemoryStore } from './companionMemory.ts';
import { createMossWire, MAX_OUTPUT_BYTES, type Frame } from './mossWire.ts';
import { createVoiceLease, type VoiceLease } from './voiceLease.ts';
// @ts-expect-error 实验模块在 Node 中直接运行，没有单独的类型声明。
import { createAvatarToolDispatcher, createTaskController, inspectLocalRig } from '../scripts/experiments/task-controller.mjs';
// @ts-expect-error 模拟服务在开发环境内运行。
import { createMossLiveSimServer } from '../scripts/experiments/moss-live-sim-server.mjs';

export interface VoiceOptions {
  mode: 'sim' | 'moss-live';
  upstreamUrl?: string;
  apiKey?: string;
  maxDurationSec?: number;
  taggedV1?: boolean;
  agentOrigin?: string;
  voiceLease?: VoiceLease;
  getCapabilities?: () => { expressions: string[] } | null;
  simTaskADelayMs?: number;
  memory?: CompanionMemoryStore;
  memoryPath?: string | null;
  enableMemoryTools?: boolean;
}

const liveBase = 'wss://api.moss.cn/v1/realtime';
const liveUrl = liveBase + '?model=moss-live-1.1';
const path = '/ws/voice';
type ConnectionOptions = VoiceOptions & {
  avatarDispatch: 'server' | 'client';
  maxDurationSec: number;
  explicitLive: boolean;
};

function parseUrl(req: IncomingMessage) {
  try { return new URL(req.url ?? '', 'http://127.0.0.1'); }
  catch { return null; }
}

function connectionOptions(query: URLSearchParams, options: VoiceOptions): ConnectionOptions | null {
  for (const name of ['mode', 'maxDurationSec', 'avatarDispatch']) {
    if (query.getAll(name).length > 1) return null;
  }
  const mode = query.get('mode') ?? options.mode;
  const avatarDispatch = query.get('avatarDispatch') ?? 'server';
  const cap = options.maxDurationSec ?? 300;
  const seconds = Number(query.get('maxDurationSec') ?? cap);
  if ((mode !== 'sim' && mode !== 'moss-live') ||
      (options.upstreamUrl !== undefined && mode !== options.mode) ||
      (avatarDispatch !== 'server' && avatarDispatch !== 'client') ||
      !Number.isFinite(seconds) || seconds <= 0) return null;
  const limit = mode === 'sim' ? cap : Math.min(cap, 25);
  return { ...options, mode, avatarDispatch, maxDurationSec: Math.min(seconds, limit),
    explicitLive: query.get('mode') === 'moss-live' };
}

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

async function primaryExpressions(options: VoiceOptions, origin: string): Promise<string[] | undefined> {
  try {
    if (options.getCapabilities) return options.getCapabilities()?.expressions;
    const response = await fetch((options.agentOrigin ?? origin) + '/api/agent/capabilities', {
      redirect: 'error', signal: AbortSignal.timeout(500),
    });
    if (!response.ok) return;
    const primary = (await response.json()).clients?.find((c: { primary: boolean }) => c.primary);
    // 连接建立到首次 hello 之间，空能力占位不代表角色没有表情。
    if (Array.isArray(primary?.expressions) && (primary.characterId !== '' || primary.expressions.length)) {
      return primary.expressions;
    }
  } catch {
    // 独立语音服务可以在 Studio 尚未就绪时启动。
    return undefined;
  }
}

type MemorySession = {
  memory: CompanionMemoryStore;
  broadcastMemory: () => void;
  cancel?: (externalId: string) => void;
};

function executeMemoryTool(memory: CompanionMemoryStore, name: string, encoded: string) {
  const invalid = { ok: false as const, status: 422, error: 'INVALID_TOOL_ARGUMENTS' };
  let args;
  try { args = JSON.parse(encoded); } catch { return invalid; }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return invalid;
  if (name === 'memory_memorize') return memory.setPermanent({ text: args.text });
  if (typeof args.task_id !== 'string') return invalid;
  if (name === 'task_peek') return memory.peek({ taskId: args.task_id });
  if (args.action !== 'clear' && (args.action !== 'set' || typeof args.text !== 'string' || !args.text.trim())) {
    return invalid;
  }
  return memory.setTaskNote({ taskId: args.task_id, slot: args.slot, text: args.action === 'clear' ? null : args.text });
}

function connect(client: WebSocket, options: ConnectionOptions, origin: string, leaseEpoch: number,
  release: () => void, session: MemorySession) {
  const { memory, broadcastMemory } = session;
  const url = endpoint(options);
  const live = options.mode === 'moss-live';
  // 模拟端只使用一次性本地标识，绝不读取或转发生产凭据。
  const credential = live ? (options.apiKey ?? process.env.MOSS_API_KEY)?.trim() : randomUUID();
  if (!credential || /[^\x21-\x7e]/.test(credential)) {
    reject(client, 'MISSING_API_KEY');
    release();
    return;
  }
  if (live && !options.explicitLive) {
    reject(client, 'LIVE_MODE_REQUIRED');
    release();
    return;
  }
  const upstream = new WebSocket(url, {
    headers: { Authorization: 'Bearer ' + credential }, followRedirects: false, handshakeTimeout: 5000,
    maxPayload: MAX_OUTPUT_BYTES, perMessageDeflate: false,
  });
  const dispatch = options.avatarDispatch === 'server' ? createAvatarToolDispatcher(options.agentOrigin ?? origin) : null;
  let done = false;
  let closing: NodeJS.Timeout | undefined;
  let wire: ReturnType<typeof createMossWire> | undefined;
  let lateResults = 0;
  let pendingRevision: { from: string; objective: string; idempotencyKey: string } | undefined;
  const tasks = createTaskController({
    async execute(task: { taskId: string }, context: { signal: AbortSignal }) {
      if (!live && task.taskId === 'A') {
        await delay(options.simTaskADelayMs ?? 15_000, undefined, { signal: context.signal });
      }
      return inspectLocalRig(task, context);
    },
    onEvent({ type, task }: { type: string; task: { taskId: string; revision: number; objective: string; status: string } }) {
      if (done) return;
      const externalId = task.taskId;
      let change;
      if (type === 'task-proposed' || type === 'task-running') {
        change = memory.upsertTask({ externalId, title: task.objective.trim() || 'Inspect local rig',
          status: task.status === 'running' ? 'active' : 'queued' });
      } else if (type === 'task-settled') {
        change = memory.setTaskStatus({ externalId, status: task.status === 'succeeded' ? 'completed' : 'failed' });
      } else if (type === 'task-cancel-requested' && memory.getSnapshot().tasks.some(t =>
        t.externalId === externalId && ['queued', 'active', 'paused'].includes(t.status))) {
        change = memory.setTaskStatus({ externalId, status: 'cancelled' });
      }
      if (change?.ok) broadcastMemory();
      else if (change) transmit(client, { type: 'voice:error', code: change.error });
      if (type === 'task-late-result-ignored') lateResults++;
      transmit(client, { type: 'task:snapshot', event: type, task, lateResults });
      if (wire?.state !== 'live') return;
      if (type === 'task-running') {
        wire.append({ action: 'session.thinking.append', delegation_id: task.taskId, event_id: randomUUID(),
          content: 'Inspecting the default character rig.' });
      } else if (type === 'task-settled') tasks.deliver(task.taskId, task.revision, wire.append);
    },
  });
  session.cancel = externalId => {
    wire?.cancelDelegation(externalId);
    void tasks.cancelTask(externalId);
  };

  function finish(error?: string) {
    if (done) return;
    done = true;
    const paused = memory.pauseActiveTasks();
    if (!paused.ok) transmit(client, { type: 'voice:error', code: paused.error });
    else if (paused.pausedCount) broadcastMemory();
    tasks.cancelPending();
    clearTimeout(closing);
    if (error) transmit(client, { type: 'voice:error', code: error, usage: null });
    if (upstream.readyState !== WebSocket.CLOSED) upstream.terminate();
    client.close();
    release();
  }
  function close(reason: string) {
    if (done || closing) return;
    if (!wire || upstream.readyState !== WebSocket.OPEN) return finish('USAGE_UNKNOWN');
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
      if (frame.type === 'voice:ready') {
        transmit(client, { ...frame, leaseEpoch, mode: options.mode, maxDurationSec: options.maxDurationSec });
        return broadcastMemory();
      } else if (frame.type === 'voice:closing') {
        closing = setTimeout(() => finish('USAGE_UNKNOWN'), 5000);
      } else if (action === 'session.closed') {
        transmit(client, frame);
        finish();
        return;
      } else if (action === 'response.function_call_arguments.done' &&
          ['memory_memorize', 'task_note', 'task_peek'].includes(data.name)) {
        const output = executeMemoryTool(memory, data.name, data.arguments);
        wire?.toolResult(data.call_id, output);
        if (output.ok && data.name !== 'task_peek') broadcastMemory();
        return;
      } else if (action === 'response.function_call_arguments.done' && dispatch) {
        void dispatch(data).then(
          (output: unknown) => wire?.toolResult(data.call_id, output),
          () => wire?.toolResult(data.call_id, { error: 'AVATAR_ACTION_UNCONFIRMED' }),
        );
      } else if (action === 'session.delegation.created') {
        const taskId = data.delegation.id;
        let task;
        if (!live && pendingRevision && taskId === 'B') {
          const { from, objective, idempotencyKey } = pendingRevision;
          pendingRevision = undefined;
          task = tasks.reviseTask(from, { taskId, objective, idempotencyKey });
        } else {
          task = tasks.proposeTask({ taskId, objective: data.objective, idempotencyKey: data.event_id });
        }
        if (!live && task) tasks.approveTask(taskId, task.revision);
      } else if (action === 'session.delegation.cancelled') {
        void tasks.cancelTask(data.delegation_id);
      } else if (action === 'session.commentary.appended') tasks.acknowledge(data);
    }
    if (!closing && client.bufferedAmount > 192_000) return close('downlink_overflow');
    transmit(client, frame);
  }
  function control(m: Record<string, any>) {
    const cmd = m.type ?? m.action;
    if (cmd === 'session.close' || cmd === 'voice:close') return close('hangup');
    if (cmd === 'voice:start') {
      if (m.mode !== options.mode || (m.maxDurationSec !== undefined && m.maxDurationSec !== options.maxDurationSec)) {
        transmit(client, { type: 'voice:error', code: 'START_MISMATCH' });
      }
      return;
    }
    if (wire?.state !== 'live') {
      return transmit(client, { type: 'voice:error', code: 'NOT_LIVE', state: wire?.state ?? 'initial' });
    }
    if (cmd === 'playout:receipt' || cmd === 'playout:stopped') {
      const d = m.receipt ?? m.data ?? m;
      const action = cmd === 'playout:stopped' ? 'playback.stopped' :
        d.action ?? (d.type && d.type !== 'playout:receipt' ? d.type : 'playback.chunk.completed');
      wire.receipt({ ...d, action });
    } else if (cmd === 'session.thinking.append' || cmd === 'session.commentary.append') {
      transmit(client, { type: 'voice:error', code: 'RAW_APPEND_FORBIDDEN' });
    } else if (cmd === 'tool:result' && options.avatarDispatch === 'client') {
      wire.toolResult(m.call_id, m.output);
    } else if (cmd === 'task:revise' || (cmd === 'sim.control' && !live && m.cue === 'revise')) {
      const { taskId, objective, idempotencyKey } = cmd === 'task:revise' ? m : {
        taskId: 'A', objective: tasks.getTask('A')?.objective, idempotencyKey: randomUUID(),
      };
      const unavailable = () => transmit(client, { type: 'voice:error', code: 'TASK_UNAVAILABLE' });
      const task = tasks.getTask(taskId);
      if (!task || typeof objective !== 'string' || typeof idempotencyKey !== 'string' ||
          !idempotencyKey.trim() || idempotencyKey.length > 512) return unavailable();
      if (!live) {
        const revised = pendingRevision ?? tasks.getTask('B');
        if (taskId === 'A' && revised?.idempotencyKey === idempotencyKey && revised.objective === objective) return;
      }
      if (!['proposed', 'approved', 'running'].includes(task.status) || task.idempotencyKey === idempotencyKey) {
        return unavailable();
      }
      if (!live) {
        if (taskId !== 'A' || pendingRevision || tasks.getTask('B')) return unavailable();
        void tasks.cancelTask(taskId, task.revision);
        pendingRevision = { from: taskId, objective, idempotencyKey };
        send({ action: 'sim.control', cue: 'revise' });
      } else {
        try {
          if (!tasks.reviseTask(taskId, { taskId, objective, idempotencyKey })) return unavailable();
        } catch { return unavailable(); }
      }
    } else if (cmd === 'task:approve') {
      const handle = tasks.approveTask(m.taskId, m.revision);
      if (!handle) return transmit(client, { type: 'voice:error', code: 'TASK_UNAVAILABLE' });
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

  const expressions = primaryExpressions(options, origin);
  upstream.on('open', async () => {
    const presets = await expressions;
    if (done) return;
    wire = createMossWire({ send, emit, taggedV1: options.taggedV1, expressions: presets,
      enableMemoryTools: options.enableMemoryTools, memoryContext: memory.buildPromptContext() });
    wire.open();
  });
  upstream.on('message', (raw, binary) => {
    if (done) return;
    if (!wire) return close('invalid_upstream');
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
    if (done) return;
    if (binary) {
      if (!wire?.microphone(raw as Buffer)) transmit(client, { type: 'voice:error', code: 'INVALID_MIC_FRAME' });
      return;
    }
    try { control(JSON.parse(raw.toString())); }
    catch { transmit(client, { type: 'voice:error', code: 'INVALID_CONTROL' }); }
  });
  client.once('close', () => close('client_disconnected'));
  client.once('error', () => close('client_error'));
  return (reason = 'shutdown') => close(reason);
}

const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function authorized(req: IncomingMessage, server: Server, requireOrigin = true) {
  const addr = server.address();
  if (!addr || typeof addr === 'string' || !loopback.has(req.socket.remoteAddress ?? '') ||
      !loopback.has(req.socket.localAddress ?? '')) return false;
  const host = req.headers.host;
  if (req.headersDistinct.host?.length !== 1 ||
      (host !== '127.0.0.1:' + addr.port && host !== 'localhost:' + addr.port)) return false;
  if (!requireOrigin && req.headers.origin === undefined) return true;
  return req.headersDistinct.origin?.length === 1 && req.headers.origin === 'http://' + host;
}

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value));
}

async function readMemoryBody(req: IncomingMessage, res: ServerResponse) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 64 * 1024) {
      req.resume();
      json(res, 413, { ok: false, error: 'BODY_TOO_LARGE' });
      return;
    }
    chunks.push(chunk);
  }
  try {
    const body = bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  json(res, 400, { ok: false, error: 'INVALID_JSON' });
}

// 由本地开发进程显式安装。单连接独占，其他升级路径交回原有监听器。
export async function mountVoiceBridge(server: Server, options: VoiceOptions) {
  if (!['development', 'test', undefined].includes(process.env.NODE_ENV)) throw new Error('DEV_ONLY');
  const seconds = options.maxDurationSec ?? 300;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) throw new RangeError('INVALID_DURATION');
  if (options.agentOrigin !== undefined) createAvatarToolDispatcher(options.agentOrigin);
  // 自带上游的旧调用者可以显式传入 memoryPath: null 来启用内存协议。
  const memoryConfigured = options.upstreamUrl === undefined || options.memory !== undefined ||
    options.memoryPath !== undefined || options.enableMemoryTools !== undefined;
  const defaults = { ...options, maxDurationSec: seconds, enableMemoryTools: options.enableMemoryTools ?? memoryConfigured };
  const voiceLease = options.voiceLease ?? createVoiceLease();
  if (defaults.mode !== 'sim' || defaults.upstreamUrl !== undefined) endpoint(defaults);
  const memory = options.memory ?? createCompanionMemoryStore({ filePath: options.memoryPath ?? null });
  let activeClient: WebSocket | undefined;
  function broadcastMemory() {
    if (!activeClient) return;
    const snapshot = memory.getSnapshot();
    if (memoryConfigured || snapshot.revision > 0) transmit(activeClient, { type: 'memory:snapshot', memory: snapshot });
  }
  const session: MemorySession = { memory, broadcastMemory };
  let sim: { url: string; close(): Promise<void> } | undefined;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  let activeMode: VoiceOptions['mode'] | null = null;
  let settled = Promise.resolve();
  let shutdown: ((reason?: string) => void) | undefined;
  let disposed: Promise<void> | undefined;
  function handleHealth(req: IncomingMessage, res: ServerResponse) {
    if (parseUrl(req)?.pathname !== '/api/voice/health') return false;
    if (!authorized(req, server, false)) res.writeHead(403).end();
    else if (req.method !== 'GET') res.writeHead(405, { Allow: 'GET' }).end();
    else {
      const { revision, tasks } = memory.getSnapshot();
      json(res, 200, {
        ok: true, liveConfigured: Boolean((options.apiKey ?? process.env.MOSS_API_KEY)?.trim()),
        occupied: activeMode !== null, activeMode, maxLiveDurationSec: Math.min(25, defaults.maxDurationSec),
        maxSimDurationSec: defaults.maxDurationSec, explicitLiveRequired: true, lease: voiceLease.current() ?? null,
        ...((memoryConfigured || revision > 0) && { memoryRevision: revision,
          pausedTasks: tasks.filter(t => t.status === 'paused').length }),
      });
    }
    return true;
  }
  async function mutateMemory(req: IncomingMessage, res: ServerResponse, route: string, taskId?: string) {
    const body = await readMemoryBody(req, res);
    if (!body) return;
    const { baseRevision, updateId, text, slot, includePermanent } = body;
    const update = { baseRevision, updateId };
    let result;
    if (taskId) result = memory.dismissTask({ ...update, taskId });
    else if (route === '/permanent') result = memory.setPermanent({ ...update, text });
    else if (route === '/note') result = memory.setTaskNote({ ...update, taskId: body.taskId, slot, text });
    else result = memory.resetMemory({ ...update, includePermanent });
    if (result.ok && !result.replayed) {
      if (taskId) {
        const externalId = result.snapshot.tasks.find(t => t.taskId === taskId)?.externalId;
        if (externalId) session.cancel?.(externalId);
      }
      broadcastMemory();
    }
    json(res, result.status, result);
  }
  function handleHttp(req: IncomingMessage, res: ServerResponse) {
    if (handleHealth(req, res)) return true;
    const pathname = parseUrl(req)?.pathname;
    const prefix = '/api/voice/memory';
    if (!pathname?.startsWith(prefix)) return false;
    const route = pathname.slice(prefix.length);
    const dismiss = /^\/tasks\/([1-9]\d*)\/dismiss$/.exec(route);
    if (!authorized(req, server, false)) res.writeHead(403).end();
    else if (!route && req.method === 'GET') json(res, 200, memory.getSnapshot());
    else if (!route) res.writeHead(405, { Allow: 'GET' }).end();
    else if (!dismiss && !['/permanent', '/note', '/reset'].includes(route)) res.writeHead(404).end();
    else if (req.method !== 'POST' && !(req.method === 'PUT' && ['/permanent', '/note'].includes(route))) {
      res.writeHead(405, { Allow: dismiss || route === '/reset' ? 'POST' : 'POST, PUT' }).end();
    } else {
      void mutateMemory(req, res, route, dismiss?.[1]).catch(() => {
        if (!res.headersSent && !res.destroyed) json(res, 500, { ok: false, error: 'MEMORY_REQUEST_FAILED' });
      });
    }
    return true;
  }
  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const parsed = parseUrl(req);
    if (parsed && parsed.pathname !== path) return;
    const allowed = authorized(req, server);
    const config = parsed && connectionOptions(parsed.searchParams, defaults);
    if (!allowed || !config || activeMode !== null) {
      const status = !allowed ? '403 Forbidden' : !config ? '400 Bad Request' : '409 Conflict';
      socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, client => {
      client.on('error', () => client.terminate());
      const voiceClientId = randomUUID();
      const lease = voiceLease.acquire(voiceClientId, 'stream', {
        ttlMs: config.maxDurationSec * 1000,
        onCut(previous, reason) {
          transmit(client, { type: 'voice:lease_lost', leaseEpoch: previous.epoch, reason });
          shutdown?.(reason === 'expired' ? 'duration_limit' : 'lease_preempted');
        },
      });
      if (!lease) return reject(client, 'AUDIO_OUTPUT_BUSY');
      const leaseEpoch = lease.epoch;
      activeMode = config.mode;
      activeClient = client;
      settled = new Promise<void>(resolve => {
        function release() {
          voiceLease.release(voiceClientId, leaseEpoch);
          activeClient = undefined;
          session.cancel = undefined;
          activeMode = null;
          shutdown = undefined;
          resolve();
        }
        const origin = 'http://' + req.headers.host;
        if (config.mode !== 'sim' || config.upstreamUrl !== undefined || sim) {
          if (config.mode === 'sim' && sim) config.upstreamUrl = sim.url;
          shutdown = connect(client, config, origin, leaseEpoch, release, session);
          return;
        }
        // 建立本地服务期间保留浏览器在 open 时发送的首帧。
        client.pause();
        shutdown = () => {
          client.resume();
          client.close();
        };
        createMossLiveSimServer().then((local: NonNullable<typeof sim>) => {
          sim = local;
          if (client.readyState !== WebSocket.OPEN) return release();
          shutdown = connect(client, { ...config, upstreamUrl: local.url }, origin, leaseEpoch, release, session);
          client.resume();
        }, () => {
          reject(client, 'SIM_UNAVAILABLE');
          client.resume();
          release();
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
  return Object.assign(dispose, { handleHealth, handleHttp });
}

export async function createVoiceBridgeServer(options: VoiceOptions = { mode: 'sim' }) {
  const server = createServer((req, res) => {
    if (!dispose.handleHttp(req, res)) res.writeHead(404).end();
  });
  const dispose = await mountVoiceBridge(server, options);
  server.on('upgrade', (req, socket) => {
    const parsed = parseUrl(req);
    if (parsed && parsed.pathname !== path) socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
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
