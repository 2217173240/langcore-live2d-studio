import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  OBS_FRAME_BACKLOG_BYTES,
  OBS_MIRROR_STALE_MS,
  OBS_STATUS_PATH,
  OBS_WS_PATH,
  isObsView,
  type ObsBridgeMessage,
  type ObsBridgeRole,
  type ObsBridgeStatus,
  type ObsLiveFrame,
  type ObsStageSnapshot,
} from '../src/types/obsBridge.ts';

export interface ObsWsLike {
  readyState: number;
  readonly bufferedAmount?: number;
  send(data: string): void;
  on(event: 'message', cb: (data: Buffer | string) => void): void;
  on(event: 'close', cb: () => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  close?: () => void;
}

export interface ObsBridgeCoreOptions {
  allowLan?: boolean;
  maxPayloadBytes?: number;
}

export interface ObsBridgeCore {
  getStatus(): ObsBridgeStatus;
  handleHttpRequest(req: IncomingMessage, res: ServerResponse): boolean;
  handleWsConnection(ws: ObsWsLike, role: ObsBridgeRole, viewPatch?: boolean): void;
  dispose(): void;
}

const WS_OPEN = 1;
const DEFAULT_MAX_PAYLOAD_BYTES = 6 * 1024 * 1024;

export function isObsWsUpgradePath(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url, 'http://localhost');
    return parsed.pathname === OBS_WS_PATH;
  } catch {
    return false;
  }
}

export function isLocalHostHeader(host: string | undefined): boolean {
  if (!host) return false;
  const lower = host.trim().toLowerCase();
  return (
    lower === 'localhost' ||
    lower.startsWith('localhost:') ||
    lower === '127.0.0.1' ||
    lower.startsWith('127.0.0.1:') ||
    lower === '[::1]' ||
    lower.startsWith('[::1]:')
  );
}

export function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  const normalized = remoteAddress.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1' ||
    normalized === 'localhost'
  );
}

export function isAllowedObsOrigin(origin: string | undefined, allowLan = false): boolean {
  if (!origin) return true;
  if (allowLan) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function isAuthorizedObsRequest(
  req: Pick<IncomingMessage, 'headers' | 'socket'>,
  allowLan = false
): boolean {
  if (allowLan) return true;
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return false;
  if (!isLocalHostHeader(req.headers.host)) return false;
  const originHeader = Array.isArray(req.headers.origin)
    ? req.headers.origin[0]
    : req.headers.origin;
  return isAllowedObsOrigin(originHeader, false);
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function safeSendRaw(ws: ObsWsLike, encoded: string): void {
  if (ws.readyState !== WS_OPEN) return;
  try {
    ws.send(encoded);
  } catch {
    // Ignore transient closed-socket write errors
  }
}

function safeSend(ws: ObsWsLike, msg: ObsBridgeMessage): void {
  if (ws.readyState !== WS_OPEN) return;
  safeSendRaw(ws, JSON.stringify(msg));
}

function isValidLiveFrame(value: unknown): value is ObsLiveFrame {
  if (!value || typeof value !== 'object') return false;
  const frame = value as Record<string, unknown>;
  return Array.isArray(frame.params) && typeof frame.ts === 'number' && Number.isFinite(frame.ts);
}

function isValidStageSnapshot(value: unknown): value is ObsStageSnapshot {
  if (!value || typeof value !== 'object') return false;
  const state = value as Record<string, unknown>;
  if (typeof state.characterId !== 'string' || !state.characterId) return false;
  return isObsView(state.view);
}

export function createObsBridgeCore(options: ObsBridgeCoreOptions = {}): ObsBridgeCore {
  const allowLan = Boolean(options.allowLan);
  const maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;

  const studioClients = new Set<ObsWsLike>();
  const obsClients = new Set<ObsWsLike>();

  let primaryStudio: ObsWsLike | null = null;
  const viewClients = new WeakSet<ObsWsLike>();
  const deferred = new Set<ObsWsLike>();
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let cachedState: ObsStageSnapshot | null = null;
  let full: string | undefined;
  let view: string | undefined;
  let cachedFrame: string | null = null;
  let frameAt = 0;

  function latestSnapshot() {
    return full ??= JSON.stringify({ type: 'state:sync', state: cachedState });
  }

  function clearView() {
    clearTimeout(drainTimer);
    drainTimer = undefined;
    view = undefined;
    deferred.clear();
  }

  // Retain only the latest framing for each slow client, including the final drag position.
  function flushView() {
    if (!view) return;
    for (const client of deferred) {
      if ((client.bufferedAmount ?? 0) > OBS_FRAME_BACKLOG_BYTES) continue;
      safeSendRaw(client, viewClients.has(client) ? view : latestSnapshot());
      deferred.delete(client);
    }
    if (deferred.size && !drainTimer) {
      drainTimer = setTimeout(() => { drainTimer = undefined; flushView(); }, 33);
    }
  }

  function selectStudio(client: ObsWsLike | null) {
    primaryStudio = client;
    cachedFrame = null;
    if (client) {
      clearView();
      cachedState = null;
      full = undefined;
    }
  }

  function getStatus(): ObsBridgeStatus {
    return {
      available: true,
      studioCount: studioClients.size,
      obsCount: obsClients.size,
    };
  }

  function broadcast(encoded: string, live = false): void {
    for (const client of obsClients) {
      if (live && (client.bufferedAmount ?? 0) > OBS_FRAME_BACKLOG_BYTES) continue;
      safeSendRaw(client, encoded);
    }
  }

  function broadcastStatusToStudios(): void {
    if (studioClients.size === 0) return;
    const base = getStatus();
    for (const client of studioClients) {
      safeSend(client, {
        type: 'obs:status',
        status: { ...base, isPrimary: client === primaryStudio, ...(viewClients.has(client) && { viewPatch: true }) },
      });
    }
  }

  function handleWsConnection(ws: ObsWsLike, role: ObsBridgeRole, viewPatch = false): void {
    if (viewPatch) viewClients.add(ws);
    if (role === 'studio') {
      const wasEmpty = studioClients.size === 0;
      studioClients.add(ws);
      selectStudio(ws);
      broadcastStatusToStudios();
      if (wasEmpty) {
        broadcast(JSON.stringify({ type: 'studio:connection', connected: true }));
      }
    } else {
      obsClients.add(ws);
      safeSend(ws, { type: 'studio:connection', connected: studioClients.size > 0 });
      if (cachedState) safeSendRaw(ws, latestSnapshot());
      if (cachedFrame && performance.now() - frameAt <= OBS_MIRROR_STALE_MS) safeSendRaw(ws, cachedFrame);
      broadcastStatusToStudios();
    }

    ws.on('message', (raw: Buffer | string) => {
      if (!studioClients.has(ws)) return;
      const byteLen = typeof raw === 'string' ? Buffer.byteLength(raw, 'utf8') : raw.length;
      if (byteLen > maxPayloadBytes) return;

      let msg: ObsBridgeMessage;
      const encoded = typeof raw === 'string' ? raw : raw.toString('utf8');
      try {
        msg = JSON.parse(encoded);
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'state:sync') {
        if (!isValidStageSnapshot(msg.state)) return;
        if (primaryStudio !== ws) {
          selectStudio(ws);
          broadcastStatusToStudios();
        }
        clearView();
        if (cachedState && cachedState.characterId !== msg.state.characterId) cachedFrame = null;
        cachedState = msg.state;
        full = encoded;
        broadcast(encoded);
        return;
      }

      if (msg.type === 'view:sync') {
        if (!viewPatch || ws !== primaryStudio || !cachedState ||
            msg.characterId !== cachedState.characterId || !isObsView(msg.view)) return;
        const { zoom, panX, panY } = msg.view;
        cachedState.view = { zoom, panX, panY };
        cachedState.updatedAt = Date.now();
        full = undefined;
        view = JSON.stringify({ type: msg.type, characterId: msg.characterId, view: cachedState.view });
        for (const client of obsClients) deferred.add(client);
        flushView();
        return;
      }

      if (msg.type === 'frame:params' && primaryStudio === ws && isValidLiveFrame(msg.frame)) {
        cachedFrame = encoded;
        frameAt = performance.now();
        broadcast(encoded, true);
      }
    });

    const onDisconnect = () => {
      if (!studioClients.delete(ws) && !obsClients.delete(ws)) return;
      deferred.delete(ws);
      if (primaryStudio === ws) {
        selectStudio(Array.from(studioClients).at(-1) ?? null);
        if (!primaryStudio) broadcast(JSON.stringify({ type: 'studio:connection', connected: false }));
      }
      broadcastStatusToStudios();
    };

    ws.on('close', onDisconnect);
    ws.on('error', onDisconnect);
  }

  function handleHttpRequest(req: IncomingMessage, res: ServerResponse): boolean {
    const method = (req.method || 'GET').toUpperCase();
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      return false;
    }

    if (pathname !== OBS_STATUS_PATH) {
      return false;
    }

    if (!isAuthorizedObsRequest(req, allowLan)) {
      sendJson(res, 403, { error: 'LOCALHOST_ONLY' });
      return true;
    }

    if (method === 'GET') {
      sendJson(res, 200, getStatus());
      return true;
    }

    sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    return true;
  }

  function dispose(): void {
    for (const ws of studioClients) {
      ws.close?.();
    }
    for (const ws of obsClients) {
      ws.close?.();
    }
    studioClients.clear();
    obsClients.clear();
    primaryStudio = null;
    clearView();
    full = undefined;
    cachedState = null;
    cachedFrame = null;
  }

  return {
    getStatus,
    handleHttpRequest,
    handleWsConnection,
    dispose,
  };
}
