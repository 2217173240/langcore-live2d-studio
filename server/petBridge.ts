// SPDX-License-Identifier: AGPL-3.0-only
// Optional stdio MCP transport for a single externally voiced body.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import type { Observation } from '../src/types/duplexPrimitives.ts';
import { createAgentDriverCore } from './agentDriverCore.ts';

type Result = { ok: boolean; status: number; data: unknown };
const fail = (error: string, status = 422): Result => ({ ok: false, status, data: { error } });
const ok = (data: unknown): Result => ({ ok: true, status: 200, data });
const bounded = (n: number, min: number, max: number) => Number.isFinite(n) && n >= min && n <= max;
const isRecord = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const only = (record: object, keys: string[]) => Object.keys(record).every(k => keys.includes(k));

function valid(o: Observation, now: number) {
  if (!isRecord(o) || !only(o, ['id','source','silent','atMs','ttlMs','viewRev','data']) || o.silent !== true || !Number.isSafeInteger(o.atMs) ||
      !bounded(o.atMs, now - 10000, now) || !bounded(o.ttlMs, 1, 10000) || o.atMs + o.ttlMs <= now ||
      typeof o.id !== 'string' || !/^[\w-]{1,64}$/.test(o.id) || !isRecord(o.data) ||
      (o.viewRev !== undefined && (!Number.isSafeInteger(o.viewRev) || o.viewRev < 0)) ||
      Buffer.byteLength(JSON.stringify(o)) > 640) return false;
  const d = o.data;
  if (d.kind === 'contact') return only(d, ['kind','phase','uv','region','dtMs']) && o.source === 'pet-contact' && d.phase === 'up' &&
    Array.isArray(d.uv) && d.uv.length === 2 && d.uv.every(v => bounded(v, 0, 1)) &&
    bounded(d.dtMs, 0, 60000) && ['upper', 'middle', 'lower'].includes(d.region ?? '');
  if (d.kind !== 'fact' || !only(d,['kind','key','value'])) return false;
  const v = d.value;
  if (o.source === 'pet') {
    if (d.key === 'feedback') return v === 'tap' || v === 'yield';
    if (!isRecord(v) || o.viewRev === undefined) return false;
    if (d.key === 'gaze') return only(v,['x','y']) && bounded(v.x, -1, 1) && bounded(v.y, -1, 1);
    return d.key === 'environment' && only(v,['width','height','visible','reduced']) && bounded(v.width, 1, 65536) && bounded(v.height, 1, 65536) &&
      typeof v.visible === 'boolean' && typeof v.reduced === 'boolean';
  }
  if (o.source !== 'host' || !isRecord(v)) return false;
  if (d.key === 'floor') return only(v,['phase','generation','rms','playedMs','turn','cut']) &&
    (v.turn === undefined || Number.isSafeInteger(v.turn)) && (v.cut === undefined || typeof v.cut === 'boolean') &&
    v.generation >= 0 && ['idle','following','listening','muted','playing','interrupted','connecting','thinking','error'].includes(v.phase) &&
    Number.isSafeInteger(v.generation) && bounded(v.rms, 0, 1) && bounded(v.playedMs, 0, 86400000);
  return d.key === 'action' && only(v,['running','pendingPermission','result','activity']) &&
    (v.activity === undefined || ['progress','tool_call','tool_result','control'].includes(v.activity)) &&
    (v.result === undefined || ['done','failed','cancelled'].includes(v.result)) && Number.isSafeInteger(v.running) && v.running >= 0 && typeof v.pendingPermission === 'boolean';
}

/** A bounded, non-persistent MCP context window. No transcript, PCM, screen or task contents. */
export function createPetContext(now = Date.now) {
  let recent: Observation[] = [];
  const ids = new Map<string, number>();
  let revision = -1;
  function prune(t: number) {
    recent = recent.filter(o => o.atMs + o.ttlMs > t);
    for (const [id, expiry] of ids) if (expiry <= t) ids.delete(id);
  }
  function add(o: Observation) {
    const t = now();
    prune(t);
    if (!valid(o, t) || ids.has(o.id) || ids.size >= 256) return false;
    if (o.viewRev !== undefined && o.viewRev < revision) return false;
    if (o.viewRev !== undefined && o.viewRev > revision) {
      revision = o.viewRev;
      recent = recent.filter(e => e.viewRev === undefined);
    }
    const d = o.data;
    const same = (e: Observation) => e.data.kind === 'fact'
      ? d.kind === 'fact' && e.data.key === d.key : e.data.kind === d.kind;
    const previous = recent.find(same);
    if (previous && previous.atMs > o.atMs) return false;
    if (d.kind === 'fact' && d.key === 'floor' && previous?.data.kind === 'fact' &&
        isRecord(previous.data.value) && isRecord(d.value) &&
        previous.data.value.generation > d.value.generation) return false;
    recent = recent.filter(e => !same(e));
    ids.set(o.id, o.atMs + o.ttlMs);
    recent.unshift(o);
    recent.length = Math.min(recent.length, 32);
    return true;
  }
  function read(connected: boolean) {
    prune(now());
    const observations: Observation[] = [];
    const result: Record<string, unknown> = { connected, observations };
    if (!connected) return result;
    for (const { data } of recent) {
      if (data.kind === 'fact' && (data.key === 'floor' || data.key === 'action')) result[data.key] = data.value;
    }
    // Keep the serialized tool response inside Brain's 2048-byte result limit.
    for (const key of ['contact','environment','gaze','feedback']) {
      for (const e of recent) {
        if ((e.data.kind === 'fact' ? e.data.key : e.data.kind) !== key) continue;
        observations.push(e);
        if (Buffer.byteLength(JSON.stringify(result)) > 1950) observations.pop();
        break;
      }
    }
    return result;
  }
  return { add, read };
}

export async function startPetBridge(port: number, origin: string) {
  if (!Number.isSafeInteger(port) || !bounded(port, 1024, 65535) ||
      !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin) || new URL(origin).origin !== origin) {
    throw Error('Expected a loopback pet origin and port');
  }
  const token = randomUUID();
  const core = createAgentDriverCore({
    projectRoot: process.cwd(), replayState: false, maxJsonBytes: 65536,
    expectedClient: req => String(req.headers['x-body-client']),
  });
  // HTTP only serves the in-process stdio bridge. Browser clients get no HTTP control plane.
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token || req.headers.origin) {
      res.writeHead(403).end();
      return;
    }
    void core.handleHttpRequest(req, res).then(handled => {
      if (!handled) res.writeHead(404).end();
    }).catch(() => res.destroy());
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 32768 });
  let current: WebSocket | undefined;
  let context = createPetContext();
  let pending: { id: string; finish: (result: Result) => void } | undefined;
  server.on('upgrade', (req, socket, head) => {
    if (req.headers.host !== '127.0.0.1:' + port || req.headers.origin !== origin ||
        req.url !== '/ws/agent-driver?role=pet' || current) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => {
      current = ws;
      core.handleWsConnection(ws, 'pet');
      ws.on('message', raw => {
        if (current !== ws) return;
        try {
          const msg = JSON.parse(raw.toString());
          if (msg?.type === 'observation') context.add(msg.observation);
          if (msg?.type === 'focus.receipt' && pending && msg.requestId === pending.id) {
            pending.finish(msg.accepted === true ? ok({ accepted: true }) : fail('FOCUS_YIELDED', 409));
          }
        } catch { /* Ignore malformed, untrusted renderer frames. */ }
      });
      ws.on('close', () => {
        if (current !== ws) return;
        current = undefined;
        context = createPetContext();
        pending?.finish(fail('DISCONNECTED', 503));
      });
    });
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  function client() {
    const renderer = core.getStatus().clients[0];
    return current?.readyState === WebSocket.OPEN && renderer?.characterId && !renderer.paused ? renderer.clientId : undefined;
  }
  function focus(args: Record<string, any>): Promise<Result> | Result {
    if (!current || !client()) return fail('DISCONNECTED', 503);
    const { x, y, viewRevision, eyesOnly, clear } = args;
    const ttlMs = args.ttlMs ?? 1500;
    if (!Number.isInteger(ttlMs) || !bounded(ttlMs, 1, 5000) ||
        (clear !== undefined && typeof clear !== 'boolean') || (clear !== true && (!Number.isSafeInteger(viewRevision) || viewRevision < 0 ||
        !Number.isFinite(x) || !Number.isFinite(y) || (eyesOnly !== undefined && typeof eyesOnly !== 'boolean')))) {
      return fail('INVALID_FOCUS');
    }
    pending?.finish(fail('SUPERSEDED', 409));
    const id = randomUUID();
    const point = clear === true ? null : { x, y, viewRevision, eyesOnly, space: 'client-css', ttlMs };
    return new Promise(resolve => {
      const timer = setTimeout(() => pending?.finish(fail('NO_RECEIPT', 504)), ttlMs);
      pending = { id, finish(result) { clearTimeout(timer); pending = undefined; resolve(result); } };
      current?.send(JSON.stringify({ type: 'focus', requestId: id, point, expiresAt: Date.now() + ttlMs }));
    });
  }
  return {
    url: 'http://127.0.0.1:' + port, token, client, focus,
    observe: () => ok(context.read(Boolean(client()))),
    async close() {
      current?.terminate();
      server.close();
      server.closeAllConnections();
      sockets.close();
      await core.dispose();
    },
  };
}
