import { randomUUID } from 'node:crypto';
import {
  createReadStream as fsCreateReadStream,
  createWriteStream as fsCreateWriteStream,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  statSync,
} from 'node:fs';
import { unlink } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { PARAM_DEFINITIONS } from 'banana-live2d-player';
import { createAgentOperations } from './agentOperations.ts';
import { createVoiceLease, type VoiceLease } from './voiceLease.ts';
import { AGENT_QUEUE_CAPACITY, UPLOAD_EXPORT_TIMEOUT_MS } from '../src/types/agentDriver.ts';
import type {
  AgentClientCapabilities,
  AgentClientInfo,
  AgentClientRole,
  AgentDriverClientMessage,
  AgentDriverServerMessage,
  AgentInterruptRequest,
  AgentPerformMode,
  AgentPerformRequest,
  AgentRecordingResult,
  AgentRuntimeEvent,
  AgentSemanticState,
  AgentStateRequest,
  AgentStatusResponse,
  AgentTarget,
} from '../src/types/agentDriver.ts';

import {
  isAllowedObsOrigin,
  isAuthorizedObsRequest,
  isLocalHostHeader,
  isLoopbackAddress,
  type ObsWsLike,
} from './obsBridgeCore.ts';

export type AgentWsLike = ObsWsLike;
export {
  isAllowedObsOrigin as isAllowedOrigin,
  isAuthorizedObsRequest as isAuthorizedLocalRequest,
  isLocalHostHeader,
  isLoopbackAddress,
};

export interface AgentDriverCoreOptions {
  projectRoot: string;
  /** A detachable external body must never inherit a previous incarnation's pose. */
  replayState?: boolean;
  /** Bind mutations to the renderer present at admission, including during body reads. */
  expectedClient?: (req: IncomingMessage) => string | undefined;
  voiceLease?: VoiceLease;
  /** Optional authenticated identity supplied by the embedding host. */
  principal?: (req: IncomingMessage) => string;
  /** Explicitly opt in to non-loopback LAN clients (`AGENT_DRIVER_ALLOW_LAN=1`). Default false. */
  allowLan?: boolean;
  /** Maximum uploaded `.webm` export size in bytes (default 128 MB). */
  maxExportBytes?: number;
  /** Maximum JSON request body size in bytes (default 16 MB). */
  maxJsonBytes?: number;
  /** Optional stream factories (defaults to `node:fs`; injectable for deterministic error tests). */
  createReadStream?: typeof fsCreateReadStream;
  createWriteStream?: typeof fsCreateWriteStream;
}

export interface AgentDriverCore {
  readonly voiceLease: VoiceLease;
  getStatus(): AgentStatusResponse;
  handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  handleWsConnection(ws: AgentWsLike, role: AgentClientRole): string;
  dispose(): Promise<void>;
}

const WS_OPEN = 1;
const DEFAULT_MAX_EXPORT_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_JSON_BYTES = 16 * 1024 * 1024;

export const AGENT_WS_PATH = '/ws/agent-driver';
export const AGENT_WS_MAX_PAYLOAD_BYTES = 6 * 1024 * 1024;

const ALLOWED_EXPORT_EXTS = new Set(['.webm']);
const AUDIO_MIME_BY_EXT: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
};

const VALID_SEMANTIC_STATES = new Set<AgentSemanticState>([
  'idle',
  'listening',
  'thinking',
  'speaking',
  'working',
  'error',
]);

const VALID_TARGETS = new Set<AgentTarget>(['primary', 'studio', 'pet', 'all']);

export function isAgentDriverWsPath(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url, 'http://localhost');
    return parsed.pathname === AGENT_WS_PATH;
  } catch {
    return false;
  }
}

function canonicalizePath(targetPath: string): string {
  const abs = path.resolve(targetPath);
  const tail: string[] = [];
  let cursor = abs;
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    tail.unshift(path.basename(cursor));
    cursor = parent;
  }
  const realBase = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
}

function assertWithinRealRoot(rootDir: string, resolvedTarget: string): void {
  const realRoot = canonicalizePath(rootDir);
  const realTarget = canonicalizePath(resolvedTarget);
  const rel = path.relative(realRoot, realTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Resolved path escapes sandbox directory via symlink');
  }
}

function resolveConfinedPath(
  rootDir: string,
  rawRelPath: string,
  allowedExts: Set<string>,
  label: string
): string {
  const trimmed = rawRelPath.trim();
  if (!trimmed) {
    throw new Error(`${label} path is empty`);
  }
  if (trimmed.includes('\0')) {
    throw new Error(`${label} path contains null byte`);
  }
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
    throw new Error(`${label} path must be relative`);
  }

  const normalizedRel = path.normalize(trimmed).replace(/\\/g, '/');
  if (
    normalizedRel === '.' ||
    normalizedRel === '..' ||
    normalizedRel.startsWith('../') ||
    normalizedRel.startsWith('/')
  ) {
    throw new Error(`${label} path must stay inside sandbox directory`);
  }

  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(absRoot, normalizedRel);
  const relCheck = path.relative(absRoot, absTarget);
  if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    throw new Error(`${label} path escapes sandbox directory`);
  }

  const ext = path.extname(absTarget).toLowerCase();
  if (!allowedExts.has(ext)) {
    throw new Error(
      `${label} file extension "${ext || '(none)'}" is not allowed (permitted: ${Array.from(allowedExts).join(', ')})`
    );
  }

  assertWithinRealRoot(absRoot, absTarget);
  return absTarget;
}

export function resolveSafeExportPath(projectRoot: string, rawOutputPath: string): string {
  const exportsRoot = path.resolve(projectRoot, 'exports');
  // Strip an optional leading `exports/` prefix so both `demo.webm` and `exports/demo.webm` work cleanly
  const cleaned = rawOutputPath.trim().replace(/^(\.\/)?exports[\\/]+/, '');
  return resolveConfinedPath(exportsRoot, cleaned, ALLOWED_EXPORT_EXTS, 'Export');
}

export function resolveSafeAudioPath(projectRoot: string, rawRelPath: string): string {
  const audioRoot = path.resolve(projectRoot, 'exports', 'audio');
  return resolveConfinedPath(
    audioRoot,
    rawRelPath,
    new Set(Object.keys(AUDIO_MIME_BY_EXT)),
    'Audio'
  );
}

type ParsedByteRange =
  | { kind: 'ignore' }
  | { kind: 'unsatisfiable' }
  | { kind: 'range'; start: number; end: number };

/**
 * Parses a single HTTP `Range: bytes=...` header per RFC 9110 §14.1.2.
 * Clamps explicit end offsets past EOF to `totalSize - 1`, and resolves suffix
 * ranges (`bytes=-N`) to the final `N` bytes of the representation.
 */
function parseByteRange(rangeHeader: string | undefined, totalSize: number): ParsedByteRange {
  if (!rangeHeader) return { kind: 'ignore' };
  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return { kind: 'ignore' };

  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return { kind: 'ignore' };
  if (!Number.isFinite(totalSize) || totalSize <= 0) return { kind: 'unsatisfiable' };

  // Suffix byte range: `bytes=-N` -> last N bytes
  if (!startStr) {
    const suffixLen = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return { kind: 'unsatisfiable' };
    const start = Math.max(0, totalSize - suffixLen);
    return { kind: 'range', start, end: totalSize - 1 };
  }

  const start = Number.parseInt(startStr, 10);
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) {
    return { kind: 'unsatisfiable' };
  }

  // Open-ended range: `bytes=start-`
  if (!endStr) {
    return { kind: 'range', start, end: totalSize - 1 };
  }

  const rawEnd = Number.parseInt(endStr, 10);
  if (!Number.isFinite(rawEnd) || rawEnd < start) {
    return { kind: 'unsatisfiable' };
  }

  return { kind: 'range', start, end: Math.min(rawEnd, totalSize - 1) };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

const paramBounds = new Map<string, typeof PARAM_DEFINITIONS[number]>(
  PARAM_DEFINITIONS.map(def => [def.id, def])
);
const commandFields = new Set([
  'version', 'idempotencyKey', 'requestId', 'target', 'producerId', 'seq', 'ttlMs', 'track', 'scope', 'operationId',
]);
const actionFields = {
  perform: new Set(['mode', 'blendMode', 'characterId', 'expression', 'props', 'speech', 'keyframes', 'durationSec', 'record']),
  state: new Set(['state', 'characterId', 'expression', 'props', 'params']),
  interrupt: new Set(['resetState']),
};

function validateCommand(
  data: Record<string, unknown>, action: keyof typeof actionFields, warnings: string[]
): string | undefined {
  const strict = data.version !== undefined;
  if (strict && data.version !== 1) return 'version';
  if (strict) {
    for (const field of Object.keys(data)) {
      if (!commandFields.has(field) && !actionFields[action].has(field)) return field;
    }
    if (data.target !== undefined && !VALID_TARGETS.has(data.target as AgentTarget)) return 'target';
    if (data.track !== undefined && data.track !== 'performance' && data.track !== 'gesture') return 'track';
    if (data.mode !== undefined && data.mode !== 'queue' && data.mode !== 'interrupt') return 'mode';
    if (data.blendMode !== undefined && data.blendMode !== 'set' && data.blendMode !== 'add') return 'blendMode';
    if (data.resetState !== undefined && typeof data.resetState !== 'boolean') return 'resetState';
    if (data.ttlMs !== undefined && (typeof data.ttlMs !== 'number' || !(data.ttlMs > 0 && data.ttlMs <= 30_000))) return 'ttlMs';
    if (data.track === 'gesture' && action === 'perform' && (data.record || data.speech || data.characterId)) return 'track';
    if (action === 'interrupt' && data.track && data.scope !== data.track) return 'scope';
    if (data.scope !== undefined && action !== 'interrupt') return 'scope';
  }
  if (data.scope !== undefined && !['all', 'performance', 'gesture', 'speech'].includes(data.scope as string)) return 'scope';
  for (const key of ['producerId', 'idempotencyKey', 'operationId']) {
    const value = data[key];
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 256)) return key;
  }
  if (data.seq !== undefined || data.producerId !== undefined) {
    if (!data.producerId || !Number.isSafeInteger(data.seq) || Number(data.seq) < 0) return 'seq';
  }
  function params(value: unknown, path: string) {
    if (!isPlainRecord(value)) return strict ? path : undefined;
    for (const [key, number] of Object.entries(value)) {
      const def = paramBounds.get(key);
      if (!def || def.readOnlyPhysics || typeof number !== 'number' || !Number.isFinite(number)) {
        if (strict) return path + '.' + key;
        delete value[key];
      } else if (number < def.min || number > def.max) {
        if (strict) return path + '.' + key;
        value[key] = Math.max(def.min, Math.min(def.max, number));
      } else continue;
      warnings.push(path + '.' + key);
    }
  }
  if (action === 'state' && data.params !== undefined && data.params !== null) return params(data.params, 'params');
  if (action === 'perform' && data.keyframes !== undefined) {
    if (!Array.isArray(data.keyframes)) return strict ? 'keyframes' : undefined;
    for (const [i, frame] of data.keyframes.entries()) {
      if (!isPlainRecord(frame)) {
        if (strict) return 'keyframes[' + i + ']';
        continue;
      }
      if (strict && (typeof frame.t !== 'number' || !Number.isFinite(frame.t) || frame.t < 0)) return 'keyframes[' + i + '].t';
      const invalid = params(frame.params, 'keyframes[' + i + '].params');
      if (invalid) return invalid;
    }
  }
}

export function mergeCachedStatePatch(
  prev: AgentStateRequest | null,
  payload: AgentStateRequest,
  requestId: string
): AgentStateRequest {
  // A different rig starts with its own appearance, just as it does on a live client.
  if (prev?.characterId && payload.characterId && payload.characterId !== prev.characterId) {
    prev = { state: prev.state, params: prev.params };
  }
  const next: AgentStateRequest = {
    ...prev,
    ...payload,
    requestId,
  };

  if (isPlainRecord(payload.props)) {
    next.props = { ...(prev?.props ?? {}), ...(payload.props as Record<string, boolean>) };
  } else if (prev?.props) {
    next.props = { ...prev.props };
  } else {
    delete next.props;
  }

  if (payload.params === null) {
    delete next.params;
  } else if (isPlainRecord(payload.params)) {
    next.params = { ...(payload.params as NonNullable<AgentStateRequest['params']>) };
  } else if (payload.state === 'idle') {
    delete next.params;
  } else if (isPlainRecord(prev?.params)) {
    next.params = { ...prev.params };
  } else {
    delete next.params;
  }

  return next;
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  if (res.writableEnded || res.destroyed || Boolean((res as { ended?: boolean }).ended)) {
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function readJsonBody(
  req: IncomingMessage,
  maxBytes: number
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    let settled = false;
    let ended = false;
    const finish = (
      result: { ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }
    ) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on('data', (chunk: Buffer | string) => {
      if (tooLarge || settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += buf.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      ended = true;
      if (tooLarge) {
        finish({ ok: false, status: 413, error: `Payload exceeds limit (${maxBytes} bytes)` });
        return;
      }
      if (!chunks.length) {
        finish({ ok: true, data: {} });
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finish({ ok: false, status: 400, error: 'Request body must be a JSON object' });
          return;
        }
        finish({ ok: true, data: parsed as Record<string, unknown> });
      } catch {
        finish({ ok: false, status: 400, error: 'Malformed JSON body' });
      }
    });
    req.on('aborted', () => {
      finish({ ok: false, status: 400, error: 'Request aborted' });
    });
    req.on('close', () => {
      if (!ended && !req.complete) {
        finish({ ok: false, status: 400, error: 'Request closed prematurely' });
      }
    });
    req.on('error', () => {
      finish({ ok: false, status: 400, error: 'Failed to read request body' });
    });
  });
}

function safeSend(ws: AgentWsLike, msg: AgentDriverServerMessage): boolean {
  if (ws.readyState !== WS_OPEN) return false;
  try {
    ws.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

interface ConnectedClient {
  clientId: string;
  role: AgentClientRole;
  ws: AgentWsLike;
  connectedAt: number;
  capabilities: AgentClientCapabilities;
}

interface ReplayState {
  patch: AgentStateRequest;
  paramsExpireAt?: number;
  // Shared only by snapshots of the same character command. A caller may
  // reuse both the character and request ID for an independent role.
  selection?: WeakSet<ConnectedClient>;
}

interface Playback {
  operationId: string;
  track: 'performance' | 'gesture';
  epoch?: number;
  owner: ConnectedClient;
  requestId: string;
  target: AgentTarget;
  hasAudio: boolean;
  phase: 'sent' | 'queued' | 'started' | 'uploading' | 'stopping';
  state?: AgentSemanticState;
  outputPath?: string;
  committed?: boolean;
  expiry?: NodeJS.Timeout;
}

function makeDefaultCapabilities(role: AgentClientRole): AgentClientCapabilities {
  return {
    role,
    characterId: '',
    availableCharacters: [],
    expressions: [],
    props: [],
    canRecord: false,
  };
}

function sanitizeCapabilities(
  role: AgentClientRole,
  raw: unknown
): AgentClientCapabilities {
  const base = makeDefaultCapabilities(role);
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;
  const characterId = typeof obj.characterId === 'string' ? obj.characterId : '';
  const availableCharacters = Array.isArray(obj.availableCharacters)
    ? obj.availableCharacters.filter((x): x is string => typeof x === 'string')
    : [];
  const expressions = Array.isArray(obj.expressions)
    ? obj.expressions.filter((x): x is string => typeof x === 'string')
    : [];
  const props = Array.isArray(obj.props)
    ? obj.props
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
        .map((p) => ({
          id: typeof p.id === 'string' ? p.id : '',
          label: typeof p.label === 'string' ? p.label : '',
          labelZh: typeof p.labelZh === 'string' ? p.labelZh : undefined,
          visible: Boolean(p.visible),
        }))
        .filter((p) => p.id.length > 0)
    : [];
  return {
    role,
    characterId,
    availableCharacters,
    expressions,
    props,
    ...(typeof obj.rigRevision === 'number' && Number.isSafeInteger(obj.rigRevision) && obj.rigRevision >= 0
      ? { rigRevision: obj.rigRevision } : {}),
    supportsPlaybackId: obj.supportsPlaybackId === true,
    ...(obj.supportsScopedInterrupt === true ? { supportsScopedInterrupt: true } : {}),
    ...(obj.supportsParallelGesture === true ? { supportsParallelGesture: true } : {}),
    canRecord: Boolean(obj.canRecord) && obj.supportsPlaybackId === true,
    ...(obj.paused === true ? { paused: true } : {}),
  };
}

export function createAgentDriverCore(options: AgentDriverCoreOptions): AgentDriverCore {
  const operations = createAgentOperations();
  const voiceLease = options.voiceLease ?? createVoiceLease();
  const projectRoot = path.resolve(options.projectRoot);
  const allowLan = Boolean(options.allowLan);
  const maxExportBytes = options.maxExportBytes ?? DEFAULT_MAX_EXPORT_BYTES;
  const maxJsonBytes = options.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES;
  const openReadStream = options.createReadStream ?? fsCreateReadStream;
  const openWriteStream = options.createWriteStream ?? fsCreateWriteStream;

  const clients = new Map<string, ConnectedClient>();
  let clientSeq = 0;
  let requestSeq = 0;
  let primaryClientId: string | null = null;

  let currentState: AgentSemanticState = 'idle';
  const stateByRole: Partial<Record<AgentClientRole, ReplayState>> = {};
  // A caller may reuse requestId. Each delivery has one owner through the final file commit.
  const playbacks = new Map<string, Playback>();
  // Only live, standalone HTTP uploads need a separate claim. A new recording
  // retires that claim even if it finishes before the older request body does.
  const directUploads = new Map<string, IncomingMessage>();
  let lastEvent: AgentRuntimeEvent | null = null;
  // Keep one result, keyed internally by the delivery rather than a reusable request ID.
  let recordingId: string | undefined;
  let latestRecording: AgentStatusResponse['latestRecording'];

  function settleRecording(id: string, result: AgentRecordingResult): void {
    const p = playbacks.get(id);
    if (p?.outputPath) {
      operations.update(id, result.state === 'exported'
        ? { recording: 'exported', outputPath: result.outputPath }
        : { recording: result.state === 'error' ? 'failed' : 'interrupted' });
      if (p.phase === 'uploading') operations.finish(p.operationId);
    }
    if (recordingId !== id || !latestRecording) return;
    latestRecording = { requestId: latestRecording.requestId, ...result };
    recordingId = undefined;
  }

  function endAudio(p: Playback): void {
    p.hasAudio = false;
    if (p.epoch === undefined) return;
    for (const other of playbacks.values()) {
      if (other.hasAudio && other.epoch === p.epoch) return;
    }
    voiceLease.release(p.owner.clientId, p.epoch);
  }

  function forgetPlayback(id: string): void {
    const p = playbacks.get(id);
    if (!p) return;
    endAudio(p);
    operations.update(id, { status: 'interrupted', audio: 'cut' });
    settleRecording(id, { state: 'interrupted' });
    operations.finish(p.operationId);
    clearTimeout(p.expiry);
    playbacks.delete(id);
  }

  // A renderer may stay connected after reporting done without ever uploading.
  // Keep the same grace period for a real transfer and for socket handoff.
  function awaitUpload(id: string, p: Playback): void {
    if (p.expiry) {
      p.expiry.refresh();
      return;
    }
    p.expiry = setTimeout(() => {
      if (clients.has(p.owner.clientId)) {
        settleRecording(id, { state: 'error', detail: 'Recording upload timed out' });
      }
      forgetPlayback(id);
    }, UPLOAD_EXPORT_TIMEOUT_MS).unref();
  }

  function nextRequestId(prefix: string, explicit?: unknown): string {
    if (typeof explicit === 'string' && explicit.trim().length > 0) {
      return explicit.trim();
    }
    requestSeq += 1;
    return `${prefix}-${Date.now()}-${requestSeq}`;
  }

  function pickPrimaryClientId(): string | null {
    // Prefer Desktop Pet when open (Studio pauses rendering when Pet is active),
    // otherwise pick the most recently connected non-paused Studio client.
    let latestPet: ConnectedClient | null = null;
    let latestStudio: ConnectedClient | null = null;
    for (const c of clients.values()) {
      if (c.ws.readyState !== WS_OPEN || c.capabilities.paused) continue;
      if (c.role === 'pet') latestPet = c;
      else latestStudio = c;
    }
    return latestPet?.clientId ?? latestStudio?.clientId ?? null;
  }

  function reconcilePrimary(skipNotifyClientId?: string): void {
    const nextPrimary = pickPrimaryClientId();
    if (nextPrimary === primaryClientId) return;
    const prevPrimary = primaryClientId;
    primaryClientId = nextPrimary;
    if (prevPrimary && prevPrimary !== skipNotifyClientId) {
      const prev = clients.get(prevPrimary);
      if (prev) safeSend(prev.ws, { type: 'role:primary', primary: false });
    }
    if (nextPrimary && nextPrimary !== skipNotifyClientId) {
      const next = clients.get(nextPrimary);
      if (next) safeSend(next.ws, { type: 'role:primary', primary: true });
    }
  }

  function resolveTargets(target: AgentTarget): ConnectedClient[] {
    const openClients = Array.from(clients.values()).filter((c) => c.ws.readyState === WS_OPEN);
    if (openClients.length === 0) return [];
    if (target === 'all') return openClients;
    if (target === 'pet') return openClients.filter((c) => c.role === 'pet');
    if (target === 'studio') return openClients.filter((c) => c.role === 'studio');
    // default 'primary'
    reconcilePrimary();
    if (!primaryClientId) return [];
    const primary = clients.get(primaryClientId);
    return primary && primary.ws.readyState === WS_OPEN ? [primary] : [];
  }

  function replayRoles(target: AgentTarget): AgentClientRole[] {
    // Primary is elected on connection. Keep its existing handoff behavior, but
    // never fold a Studio-only patch into Pet's snapshot or vice versa.
    return target === 'studio' || target === 'pet' ? [target] : ['studio', 'pet'];
  }

  function retirePreviousLook(entry: ConnectedClient, previous: string): void {
    const next = entry.capabilities.characterId;
    if (!previous || !next || previous === next) return;
    const current = stateByRole[entry.role];
    // Only a recipient leaving an installed character invalidates its look.
    // A pending load or an unrelated window may still report another rig.
    const selection = current?.selection;
    if (current?.patch.characterId !== previous || !selection?.has(entry)) return;
    for (const snapshot of Object.values(stateByRole)) {
      if (snapshot.selection !== selection) continue;
      delete snapshot.selection;
      delete snapshot.patch.characterId;
      delete snapshot.patch.expression;
      delete snapshot.patch.props;
    }
  }

  function interruptPlaybacks(
    target: AgentTarget,
    targets: ConnectedClient[],
    requestId: string,
    replacementPath?: string,
    scope: AgentInterruptRequest['scope'] = 'all',
    operationId?: string
  ): void {
    const formerOwners = new Set<ConnectedClient>();
    for (const [id, p] of playbacks) {
      if (operationId && p.operationId !== operationId) continue;
      if (scope !== 'all' && scope !== 'speech' && p.track !== scope) continue;
      const direct = targets.includes(p.owner);
      if (!direct && !(target === 'primary' && p.target === 'primary')) continue;
      if (p.phase === 'uploading') {
        // Stopping playback leaves finished recordings alone unless replacing the file.
        if (replacementPath && p.outputPath === replacementPath) forgetPlayback(id);
        continue;
      }
      if (scope === 'speech') {
        if (!p.hasAudio) continue;
        endAudio(p);
        operations.update(id, { audio: 'cut' });
      } else {
        settleRecording(id, { state: 'interrupted' });
        operations.update(id, { status: 'interrupted', audio: 'cut' });
        endAudio(p);
        p.phase = 'stopping';
        p.outputPath = undefined;
      }
      if (!direct) formerOwners.add(p.owner);
    }
    for (const owner of formerOwners) {
      safeSend(owner.ws, { type: 'interrupt', requestId, resetState: false, primaryOnly: true, scope, operationId });
    }
  }

  function getStatus(): AgentStatusResponse {
    reconcilePrimary();
    const list: AgentClientInfo[] = [];
    for (const c of clients.values()) {
      if (c.ws.readyState !== WS_OPEN) continue;
      list.push({
        clientId: c.clientId,
        primary: c.clientId === primaryClientId,
        connectedAt: c.connectedAt,
        ...c.capabilities,
      });
    }
    let active: Playback | undefined;
    let queueLength = 0;
    let hasPendingAudio = false;
    for (const p of playbacks.values()) {
      // A closing socket has already left the client list. Its completed
      // upload can still be valid, but it cannot own live playback.
      if (p.owner.ws.readyState !== WS_OPEN) continue;
      // Pending audio includes reservations for queued clips.
      // A finished recording can still be uploading long after playback ended.
      if (p.hasAudio && p.phase !== 'uploading') hasPendingAudio = true;
      if (p.phase === 'queued') queueLength++;
      if (p.phase === 'started' && (!active || p.owner.clientId === primaryClientId)) active = p;
    }
    return {
      ok: true,
      connectedClients: list.length,
      primaryClientId,
      clients: list,
      voiceLease: voiceLease.current() ?? null,
      state: active?.state ?? currentState,
      activeRequestId: active?.requestId ?? null,
      hasPendingAudio,
      queueLength,
      lastEvent,
      latestRecording,
    };
  }

  function handleWsConnection(ws: AgentWsLike, role: AgentClientRole): string {
    clientSeq += 1;
    const clientId = `${role}-${clientSeq}`;
    const entry: ConnectedClient = {
      clientId,
      role,
      ws,
      connectedAt: Date.now(),
      capabilities: makeDefaultCapabilities(role),
    };
    clients.set(clientId, entry);
    reconcilePrimary(clientId);

    safeSend(ws, {
      type: 'welcome',
      clientId,
      primary: clientId === primaryClientId,
    });

    const saved = options.replayState === false ? undefined : stateByRole[role];
    if (saved?.paramsExpireAt !== undefined) {
      const remaining = saved.paramsExpireAt - performance.now();
      if (remaining > 0) saved.patch.ttlMs = Math.ceil(remaining);
      else {
        delete saved.patch.params;
        delete saved.patch.ttlMs;
        delete saved.paramsExpireAt;
      }
    }
    if (saved && safeSend(ws, {
      type: 'state',
      requestId: saved.patch.requestId ?? nextRequestId('sync'),
      payload: saved.patch,
    })) {
      saved.selection?.add(entry);
    }

    ws.on('message', (raw) => {
      let msg: AgentDriverClientMessage;
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        msg = JSON.parse(text) as AgentDriverClientMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'hello' || msg.type === 'capabilities') {
        const previous = entry.capabilities.characterId;
        entry.capabilities = sanitizeCapabilities(entry.role, msg.capabilities);
        retirePreviousLook(entry, previous);
        reconcilePrimary();
        return;
      }

      // The same delivery can keep animating or recording after its sound ends.
      // Do not retire it, advance the queue, or replace the last performance event.
      if (msg.type === 'audio-ended') {
        const p = playbacks.get(msg.playbackId);
        if (p?.owner === entry && p.requestId === msg.requestId && p.phase === 'started') {
          endAudio(p);
          operations.update(msg.playbackId, { audio: 'ended' });
        }
        return;
      }

      if (msg.type === 'event') {
        let playbackId = msg.playbackId;
        if (!playbackId && !entry.capabilities.supportsPlaybackId && msg.event !== 'state') {
          // Older renderers only echo requestId. Dispatch enforces uniqueness per owner.
          for (const [id, p] of playbacks) {
            if (p.owner === entry && p.requestId === msg.requestId) {
              playbackId = id;
              break;
            }
          }
        }
        if (playbackId) {
          const p = playbacks.get(playbackId);
          // Mirrored windows can finish much earlier than the window playing the audio.
          if (!p) {
            if (msg.event === 'queued' || msg.event === 'started' || msg.event === 'done' || msg.event === 'interrupted') {
              operations.reportMirror(playbackId, clientId, msg.requestId, msg.event);
            }
            return;
          }
          if (p.owner !== entry || p.requestId !== msg.requestId) return;
          // Late playback receipts cannot reopen a finished take or renew its deadline.
          if (p.phase === 'uploading' && (msg.event === 'started' || msg.event === 'queued' || msg.event === 'done')) return;
          if (p.phase === 'stopping' && msg.event !== 'interrupted') {
            if (msg.event === 'done' || msg.event === 'error') forgetPlayback(playbackId);
            return;
          }
          if (msg.event === 'error' && msg.component !== 'audio') {
            settleRecording(playbackId, { state: 'error', detail: msg.detail });
          }
          if (msg.event === 'started' || msg.event === 'queued') {
            if (p.phase === 'started' && msg.event === 'queued') return;
            operations.update(playbackId, { status: msg.event,
              ...(p.hasAudio && msg.event === 'started' && { audio: 'playing' as const }) });
            p.phase = msg.event;
            if (msg.state && VALID_SEMANTIC_STATES.has(msg.state)) p.state = msg.state;
          } else if (msg.event === 'done' && p.outputPath) {
            endAudio(p);
            operations.update(playbackId, { status: 'done', audio: 'ended', recording: 'uploading' });
            p.phase = 'uploading';
            if (p.committed) operations.finish(p.operationId);
            awaitUpload(playbackId, p);
          } else if (msg.event === 'error' && msg.component && p.phase !== 'uploading') {
            if (msg.component === 'recording') p.outputPath = undefined;
            if (msg.component === 'audio') {
              endAudio(p);
              operations.update(playbackId, { audio: 'failed' });
            }
          } else {
            if (msg.event === 'done') operations.update(playbackId, { status: 'done', audio: 'ended' });
            if (msg.event === 'error') operations.update(playbackId, { status: 'failed', audio: 'failed' });
            forgetPlayback(playbackId);
          }
        } else if (msg.event !== 'state' && msg.event !== 'interrupted') {
          return;
        }
        const evt: AgentRuntimeEvent = {
          clientId,
          role: entry.role,
          event: msg.event,
          component: msg.component,
          requestId: msg.requestId,
          queueLength: typeof msg.queueLength === 'number' ? msg.queueLength : undefined,
          state: msg.state,
          outputPath: msg.outputPath,
          detail: msg.detail,
          ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
        };
        lastEvent = evt;
        if (msg.event === 'state' && msg.state && VALID_SEMANTIC_STATES.has(msg.state)) {
          currentState = msg.state;
        }
      }
    });

    const cleanup = () => {
      if (!clients.delete(clientId)) return;
      const lease = voiceLease.current();
      if (lease?.clientId === clientId && lease.kind === 'stream') voiceLease.revoke('disconnected');
      // HTTP can outlive its socket. Only the newest completed take for a path
      // keeps its existing upload permission, bounded by the renderer's timeout.
      const newerPaths = new Set<string>();
      for (const [id, p] of Array.from(playbacks).reverse()) {
        if (p.owner === entry) {
          if (p.phase === 'uploading' && p.outputPath && !p.committed && !newerPaths.has(p.outputPath)) {
            awaitUpload(id, p);
          } else {
            forgetPlayback(id);
          }
        }
        if (p.outputPath) newerPaths.add(p.outputPath);
      }
      reconcilePrimary();
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);

    return clientId;
  }

  async function handleExportUpload(
    req: IncomingMessage,
    res: ServerResponse,
    parsedUrl: URL
  ): Promise<void> {
    const rawPath = parsedUrl.searchParams.get('path') ?? '';
    let absTarget: string;
    try {
      absTarget = resolveSafeExportPath(projectRoot, rawPath);
    } catch (err) {
      sendJson(res, 400, {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid export path',
      });
      return;
    }

    const playbackId = parsedUrl.searchParams.get('playbackId');
    const canPublish = () => {
      if (playbackId === null) {
        // Standalone local uploads must not replace a managed recording.
        for (const p of playbacks.values()) if (p.outputPath === absTarget) return false;
        return true;
      }
      const p = playbacks.get(playbackId);
      return p?.outputPath === absTarget && !p.committed;
    };
    if (!canPublish()) {
      sendJson(res, 409, { ok: false, error: 'EXPORT_SUPERSEDED' });
      return;
    }
    if (playbackId !== null) {
      const p = playbacks.get(playbackId);
      if (p && clients.has(p.owner.clientId)) p.expiry?.refresh();
    }

    try {
      mkdirSync(path.dirname(absTarget), { recursive: true });
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to create export directory',
      });
      return;
    }
    const tmpTarget = `${absTarget}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    let bytesWritten = 0;
    let settled = false;
    let reqEnded = false;
    let finalized = false;

    if (playbackId === null) directUploads.set(absTarget, req);
    await new Promise<void>((resolve) => {
      const wsStream = openWriteStream(tmpTarget);

      const closeWriteStream = () =>
        new Promise<void>((done) => {
          if (wsStream.closed) {
            done();
            return;
          }
          wsStream.once('close', () => done());
          if (!wsStream.destroyed) {
            wsStream.destroy();
          }
        });

      const cleanupTempFile = async () => {
        try {
          await unlink(tmpTarget);
        } catch {
          // ignore cleanup failure
        }
      };

      const fail = async (status: number | null, message?: string) => {
        if (settled) return;
        settled = true;
        await closeWriteStream();
        await cleanupTempFile();
        if (status !== null) {
          sendJson(res, status, { ok: false, error: message ?? 'Upload failed' });
        }
        resolve();
      };

      req.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        bytesWritten += buf.length;
        if (bytesWritten > maxExportBytes) {
          void fail(413, `Export exceeds maximum allowed size (${maxExportBytes} bytes)`);
          return;
        }
        wsStream.write(buf);
      });

      req.on('end', () => {
        reqEnded = true;
        if (settled) return;
        wsStream.end(async (endErr?: Error | null) => {
          if (settled) return;
          const writeErr = endErr ?? wsStream.errored;
          if (writeErr) {
            await fail(500, writeErr.message || 'Failed to write export file');
            return;
          }
          if (!canPublish() || (playbackId === null && directUploads.get(absTarget) !== req)) {
            await fail(409, 'EXPORT_SUPERSEDED');
            return;
          }
          settled = true;
          finalized = true;
          try {
            // Do not yield between the ownership check and the atomic replacement.
            renameSync(tmpTarget, absTarget);
            if (playbackId !== null) {
              // Dispatch order matters even when different role queues finish out of order.
              for (const [id, p] of playbacks) {
                if (id === playbackId) {
                  p.committed = true;
                  break;
                }
                if (p.outputPath === absTarget) {
                  operations.update(id, { reason: 'EXPORT_SUPERSEDED' });
                  settleRecording(id, { state: 'interrupted' });
                  p.outputPath = undefined;
                }
              }
            }
            const relOutput = path.relative(projectRoot, absTarget).replace(/\\/g, '/');
            if (playbackId !== null) settleRecording(playbackId, { state: 'exported', outputPath: relOutput });
            sendJson(res, 200, {
              ok: true,
              outputPath: relOutput,
              bytes: bytesWritten,
            });
          } catch (err) {
            await cleanupTempFile();
            sendJson(res, 500, {
              ok: false,
              error: err instanceof Error ? err.message : 'Failed to finalize export file',
            });
          }
          resolve();
        });
      });

      req.on('aborted', () => {
        void fail(null);
      });
      req.on('close', () => {
        if (!reqEnded && !req.complete && !finalized) {
          void fail(null);
        }
      });
      res.on('close', () => {
        const resEnded = res.writableEnded || Boolean((res as { ended?: boolean }).ended);
        if (!finalized && !resEnded) {
          void fail(null);
        }
      });
      req.on('error', () => {
        void fail(400, 'Upload stream interrupted');
      });
      wsStream.on('error', (err) => {
        void fail(500, err.message);
      });
    }).finally(() => {
      if (directUploads.get(absTarget) === req) directUploads.delete(absTarget);
      if (playbackId) {
        const p = playbacks.get(playbackId);
        if (p && !clients.has(p.owner.clientId)) forgetPlayback(playbackId);
      }
    });
  }

  function handleAudioStream(
    req: IncomingMessage,
    res: ServerResponse,
    relAudioPath: string
  ): void {
    let decodedRel: string;
    try {
      decodedRel = decodeURIComponent(relAudioPath);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid URL encoding in audio path' });
      return;
    }

    let absFile: string;
    try {
      absFile = resolveSafeAudioPath(projectRoot, decodedRel);
    } catch (err) {
      sendJson(res, 400, {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid audio path',
      });
      return;
    }

    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(absFile);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        sendJson(res, 404, { ok: false, error: 'Audio file not found' });
      } else {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to stat audio file',
        });
      }
      return;
    }
    if (!stat.isFile()) {
      sendJson(res, 404, { ok: false, error: 'Audio path is not a file' });
      return;
    }

    const ext = path.extname(absFile).toLowerCase();
    const mime = AUDIO_MIME_BY_EXT[ext] ?? 'application/octet-stream';
    const rangeHeader = req.headers.range;

    res.setHeader('Content-Type', mime);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');

    const parsedRange = parseByteRange(rangeHeader, stat.size);
    if (parsedRange.kind === 'unsatisfiable') {
      res.statusCode = 416;
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      res.end();
      return;
    }

    const pipeAudio = (stream: ReturnType<typeof fsCreateReadStream>) => {
      res.on('close', () => {
        if (!res.writableEnded) stream.destroy();
      });
      stream.on('error', () => {
        stream.unpipe(res);
        if (res.writableEnded || res.destroyed) return;
        if (!res.headersSent) {
          if (typeof res.removeHeader === 'function') {
            res.removeHeader('Content-Length');
            res.removeHeader('Content-Range');
            res.removeHeader('Accept-Ranges');
          }
          sendJson(res, 500, { ok: false, error: 'Failed to read audio stream' });
        } else if (typeof res.destroy === 'function') {
          res.destroy();
        } else {
          res.end();
        }
      });
      stream.pipe(res);
    };

    if (parsedRange.kind === 'range') {
      const { start, end } = parsedRange;
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      res.setHeader('Content-Length', String(end - start + 1));
      pipeAudio(openReadStream(absFile, { start, end }));
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Length', String(stat.size));
    pipeAudio(openReadStream(absFile));
  }

  async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    if (!req.url) return false;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url, 'http://localhost');
    } catch {
      return false;
    }
    const pathname = parsedUrl.pathname;
    if (!pathname.startsWith('/api/agent')) {
      return false;
    }

    if (!isAuthorizedObsRequest(req, allowLan)) {
      sendJson(res, 403, {
        ok: false,
        error: 'FORBIDDEN_NON_LOCAL: Agent driver bridge only accepts loopback requests by default.',
      });
      return true;
    }

    const method = (req.method || 'GET').toUpperCase();
    const principal = options.principal?.(req) ?? (isLoopbackAddress(req.socket?.remoteAddress)
      ? 'local' : req.socket?.remoteAddress ?? 'remote');

    if (method === 'GET' && pathname.startsWith('/api/agent/operations/')) {
      const receipt = operations.getOperation(pathname.slice('/api/agent/operations/'.length), principal);
      if (!receipt) sendJson(res, 404, { ok: false, error: 'OPERATION_UNKNOWN' });
      else sendJson(res, 200, receipt);
      return true;
    }

    if (method === 'GET' && (pathname === '/api/agent/status' || pathname === '/api/agent/capabilities')) {
      sendJson(res, 200, getStatus());
      return true;
    }

    if (method === 'GET' && pathname.startsWith('/api/agent/audio/')) {
      const relPath = pathname.slice('/api/agent/audio/'.length);
      handleAudioStream(req, res, relPath);
      return true;
    }

    if (method === 'POST' && pathname === '/api/agent/upload-export') {
      await handleExportUpload(req, res, parsedUrl);
      return true;
    }

    const action = pathname === '/api/agent/perform' ? 'perform'
      : pathname === '/api/agent/state' ? 'state'
      : pathname === '/api/agent/interrupt' || pathname === '/api/agent/stop' ? 'interrupt' : undefined;
    if (method !== 'POST' || !action) {
      sendJson(res, 404, { ok: false, error: `Unknown agent driver endpoint: ${method} ${pathname}` });
      return true;
    }
    const ticket = operations.begin();
    const bodyResult = await readJsonBody(req, maxJsonBytes);
    if (!bodyResult.ok) {
      sendJson(res, bodyResult.status, { ok: false, error: bodyResult.error });
      return true;
    }
    const warnings: string[] = [];
    const invalid = validateCommand(bodyResult.data, action, warnings);
    if (invalid !== undefined) {
      const status = action === 'perform' && invalid === 'blendMode' ? 422 : 400;
      sendJson(res, status, { ok: false, error: 'INVALID_COMMAND', path: invalid });
      return true;
    }
    const data = bodyResult.data as AgentPerformRequest & AgentStateRequest & AgentInterruptRequest;
    const target = data.target && VALID_TARGETS.has(data.target) ? data.target : action === 'perform' ? 'primary' : 'all';
    const mode: AgentPerformMode = data.mode === 'interrupt' ? 'interrupt' : 'queue';
    const requestId = nextRequestId(action, data.requestId);
    const targets = resolveTargets(target).filter(c => action !== 'perform' || !c.capabilities.paused);
    if (options.expectedClient && (targets.length !== 1 || targets[0].clientId !== options.expectedClient(req))) {
      sendJson(res, 409, { ok: false, error: 'STALE_RENDERER' });
      return true;
    }
    const command = { ...data, target,
      ...(action === 'perform' && { mode, track: data.track ?? 'performance' }),
      ...(action === 'interrupt' && { scope: data.scope ?? 'all', resetState: Boolean(data.resetState) }),
    };
    const admission = operations.prepare(principal, action, command, targets, ticket);
    if (admission.error) {
      sendJson(res, 409, { ok: false, error: admission.error, deliveredTo: 0 });
      return true;
    }
    if (admission.replay) {
      sendJson(res, 200, { ok: true, ...admission.replay, replayed: true });
      return true;
    }
    if (action !== 'interrupt') {
      if (!targets.length && Array.from(clients.values()).some(c => c.ws.readyState === WS_OPEN &&
          c.capabilities.paused && (target === 'all' || target === 'primary' || target === c.role))) {
        sendJson(res, 409, { ok: false, error: 'CLIENT_PAUSED', requestId, deliveredTo: 0 });
        return true;
      }
      if (data.version === 1) {
        for (const { capabilities: caps } of targets) {
          const switching = data.characterId !== undefined && data.characterId !== caps.characterId;
          if (data.characterId !== undefined && caps.availableCharacters.length &&
              !caps.availableCharacters.includes(data.characterId)) {
            sendJson(res, 422, { ok: false, error: 'INVALID_CHARACTER', field: 'characterId' });
            return true;
          }
          if (switching) continue;
          if (data.expression !== undefined && caps.expressions.length && !caps.expressions.includes(data.expression)) {
            sendJson(res, 422, { ok: false, error: 'INVALID_EXPRESSION', field: 'expression' });
            return true;
          }
          if (caps.characterId && data.props) {
            const invalidProp = Object.keys(data.props).find(id => !caps.props.some(prop => prop.id === id));
            if (invalidProp !== undefined) {
              sendJson(res, 422, { ok: false, error: 'INVALID_PROP', field: 'props.' + invalidProp });
              return true;
            }
          }
        }
      }
    }
    function respond(operationId: string, deliveredTo: number, extra: object) {
      const failed = deliveredTo === 0 && (action === 'perform' || (data.version === 1 && targets.length > 0));
      sendJson(res, failed ? 503 : data.version === 1 ? 202 : 200, {
        ok: !failed, ...(failed && { error: 'DELIVERY_FAILED' }),
        ...operations.getOperation(operationId), target, deliveredTo, ...extra,
        ...(warnings.length > 0 && { warnings }),
      });
    }

    if (action === 'perform') {
      const payload: AgentPerformRequest = data;

      let outputPath: string | undefined;
      if (payload.record) {
        try {
          outputPath = resolveSafeExportPath(projectRoot, payload.record.outputPath);
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : 'Invalid record.outputPath',
          });
          return true;
        }
      }

      if (targets.length === 0) {
        sendJson(res, 503, {
          ok: false,
          error: 'NO_CONNECTED_CLIENT',
          requestId,
          deliveredTo: 0,
          connectedClients: getStatus().connectedClients,
        });
        return true;
      }

      // Guarantee single audio/recording owner even when targeting `'all'` or multiple clients
      const owner = targets.find((c) => c.clientId === primaryClientId) ?? targets[0];
      if (outputPath && !owner.capabilities.supportsPlaybackId) {
        // A path-only upload cannot be distinguished from a superseded recording.
        sendJson(res, 409, {
          ok: false, error: 'RECORDING_REQUIRES_PLAYBACK_ID', requestId, deliveredTo: 0,
          detail: 'Reload Studio or update the renderer before recording.',
        });
        return true;
      }
      const capacity = AGENT_QUEUE_CAPACITY + 1;
      let pending = 0;
      // A responsive renderer can hold one active clip and a full FIFO while
      // it accepts a replacement. Credit only that many identified receipts.
      let acknowledgedSlots = owner.capabilities.supportsPlaybackId ? capacity : 0;
      for (const p of playbacks.values()) {
        if (p.owner === owner && p.phase !== 'uploading') {
          if (acknowledgedSlots > 0 && (p.phase === 'started' || p.phase === 'queued')) acknowledgedSlots--;
          else pending++;
        }
        if (!p.owner.capabilities.supportsPlaybackId && p.requestId === requestId && targets.includes(p.owner)) {
          sendJson(res, 409, { ok: false, error: 'REQUEST_ID_IN_USE', requestId, deliveredTo: 0 });
          return true;
        }
      }
      // Both newly sent clips and interrupts awaiting retirement use the same window.
      if (pending >= capacity) {
        sendJson(res, 429, { ok: false, error: 'CLIENT_QUEUE_FULL', requestId, deliveredTo: 0 });
        return true;
      }

      const hasAudio = [payload.speech?.audioUrl, payload.speech?.audioBase64]
        .some(value => typeof value === 'string' && value.trim().length > 0);
      const old = voiceLease.current();
      const needsIndependentTrack = payload.version === 1 && payload.track === 'gesture' &&
        (mode === 'interrupt' || old?.kind === 'stream');
      if (needsIndependentTrack && targets.some(c => !c.capabilities.supportsScopedInterrupt)) {
        sendJson(res, 422, { ok: false, error: 'UNSUPPORTED_FEATURE', deliveredTo: 0 });
        return true;
      }
      const replacing = mode === 'interrupt' && payload.track !== 'gesture';
      const sameQueue = old?.kind === 'finite' && old.clientId === owner.clientId;
      const canReplace = replacing && old && (old.kind === 'stream' ||
        targets.some(c => c.clientId === old.clientId) || (target === 'primary' &&
          Array.from(playbacks.values()).every(p => p.epoch !== old.epoch || !p.hasAudio || p.target === 'primary')));
      if (hasAudio && old && !sameQueue && !canReplace) {
        sendJson(res, 409, { ok: false, error: 'AUDIO_OUTPUT_BUSY', deliveredTo: 0 });
        return true;
      }
      if (mode === 'interrupt') {
        // Parallel renderers replace only this FIFO. Keep their other track's
        // receipt live, while preserving the legacy single-queue contract.
        const scope = payload.track === 'gesture' ? 'gesture'
          : payload.track === 'performance' && targets.every(c => c.capabilities.supportsParallelGesture)
            ? 'performance' : 'all';
        interruptPlaybacks(target, targets, requestId, outputPath, scope);
        if (hasAudio && old?.kind === 'stream') voiceLease.revoke('interrupted');
      }
      const lease = hasAudio ? voiceLease.current() ?? voiceLease.acquire(owner.clientId, 'finite', {
        onCut: (expired) => {
          // Legacy clients only have one FIFO and require a full cut on lease loss.
          safeSend(owner.ws, { type: 'interrupt', requestId, resetState: false,
            ...(owner.capabilities.supportsScopedInterrupt && { scope: 'speech' as const }) });
          for (const [id, p] of playbacks) {
            if (p.epoch !== expired.epoch) continue;
            p.hasAudio = false;
            operations.update(id, { audio: 'cut' });
          }
        },
      }) : undefined;
      if (hasAudio && (!lease || lease.clientId !== owner.clientId || lease.kind !== 'finite')) {
        sendJson(res, 409, { ok: false, error: 'AUDIO_OUTPUT_BUSY', deliveredTo: 0 });
        return true;
      }
      const operation = admission.commit(requestId);
      let deliveredTo = 0;
      let ownerSent = false;
      for (const client of targets) {
        const isOwner = client === owner;
        const playbackId = randomUUID();
        const ok = safeSend(client.ws, {
          type: 'perform',
          requestId,
          playbackId,
          operationId: operation.operationId,
          deliveryRole: { reportingOwner: isOwner, audibleOwner: isOwner && hasAudio },
          ...(isOwner && lease && { outputLease: lease }),
          mode,
          payload: { ...payload, requestId, mode, target },
          allowAudio: isOwner,
          allowRecord: isOwner && Boolean(payload.record),
        });
        operation.deliver({
          clientId: client.clientId, status: ok ? 'sent' : 'failed',
          audio: isOwner && hasAudio ? (ok ? 'pending' : 'failed') : 'none',
          ...(isOwner && outputPath && { recording: ok ? 'pending' as const : 'failed' as const }),
        }, ok ? playbackId : undefined);
        if (ok && isOwner) {
          ownerSent = true;
          if (outputPath) {
            recordingId = playbackId;
            latestRecording = { requestId, state: 'pending' };
            directUploads.delete(outputPath);
            for (const [id, p] of playbacks) {
              if (p.outputPath === outputPath && !clients.has(p.owner.clientId)) forgetPlayback(id);
            }
          }
          playbacks.set(playbackId, { owner: client, requestId, target, hasAudio, phase: 'sent', outputPath,
            operationId: operation.operationId, epoch: lease?.epoch, track: payload.track ?? 'performance' });
          // An explicit role can receive speech without the primary seeing
          // the perform message. Preempt its preview, not its queued clips.
          if (hasAudio && primaryClientId && primaryClientId !== owner.clientId) {
            const primary = clients.get(primaryClientId);
            if (primary) safeSend(primary.ws, { type: 'audio:claimed' });
          }
        } else if (!ok && isOwner) {
          if (lease && lease !== old) voiceLease.release(owner.clientId, lease.epoch);
        }
        if (ok) deliveredTo += 1;
      }

      if (!ownerSent) operations.finish(operation.operationId);
      respond(operation.operationId, deliveredTo, { mode, audioOwnerClientId: ownerSent ? owner.clientId : null });
      return true;
    }

    if (action === 'state') {
      const payload: AgentStateRequest = data;
      if (payload.state !== undefined && !VALID_SEMANTIC_STATES.has(payload.state)) {
        sendJson(res, 400, {
          ok: false,
          error: `Invalid semantic state "${String(payload.state)}"`,
        });
        return true;
      }

      const operation = admission.commit(requestId);

      if (payload.state) {
        currentState = payload.state;
      }
      const patch = { ...payload, requestId, target };
      if (payload.version === 1 && payload.params) patch.ttlMs ??= 2000;
      const selection = payload.characterId ? new WeakSet<ConnectedClient>() : undefined;
      for (const role of replayRoles(target)) {
        const prev = stateByRole[role];
        stateByRole[role] = {
          patch: mergeCachedStatePatch(prev?.patch ?? null, patch, requestId),
          paramsExpireAt: patch.params && patch.ttlMs ? performance.now() + patch.ttlMs
            : patch.params === undefined && patch.state !== 'idle' ? prev?.paramsExpireAt : undefined,
          selection: selection ?? prev?.selection,
        };
      }

      let deliveredTo = 0;
      for (const client of targets) {
        const sent = safeSend(client.ws, { type: 'state', requestId, payload: patch });
        operation.deliver({ clientId: client.clientId, status: sent ? 'sent' : 'failed' });
        if (sent) {
          selection?.add(client);
          deliveredTo += 1;
        }
      }

      operations.finish(operation.operationId);
      respond(operation.operationId, deliveredTo, {
        state: target === 'studio' || target === 'pet' ? stateByRole[target]?.patch.state ?? 'idle' : currentState,
      });
      return true;
    }

    {
      const { scope, operationId } = data;
      const resetState = Boolean(data.resetState);
      if (operationId && !operations.getOperation(operationId, principal)) {
        sendJson(res, 404, { ok: false, error: 'OPERATION_UNKNOWN' });
        return true;
      }
      if ((operationId || (scope && scope !== 'all')) && (targets.some(c => !c.capabilities.supportsScopedInterrupt) ||
        (target === 'primary' && Array.from(playbacks.values()).some(p => p.target === 'primary' && !p.owner.capabilities.supportsScopedInterrupt)))) {
        sendJson(res, 422, { ok: false, error: 'UNSUPPORTED_FEATURE', deliveredTo: 0 });
        return true;
      }
      const operation = admission.commit(requestId);

      if (resetState) {
        currentState = 'idle';
        // An engine reconnecting after a lost socket still holds its previous pose.
        for (const role of replayRoles(target)) {
          stateByRole[role] = { patch: { requestId, target, state: 'idle' } };
        }
      }

      interruptPlaybacks(target, targets, requestId, undefined, scope, operationId);
      const lease = voiceLease.current();
      if (lease?.kind === 'stream' && !operationId && (!scope || scope === 'speech' || scope === 'all') &&
        (target === 'all' || targets.some(c => c.clientId === lease.clientId))) voiceLease.revoke('interrupted');
      let deliveredTo = 0;
      for (const client of targets) {
        const sent = safeSend(client.ws, { type: 'interrupt', requestId, resetState, scope, operationId });
        operation.deliver({ clientId: client.clientId, status: sent ? 'sent' : 'failed' });
        if (sent) deliveredTo += 1;
      }

      operations.finish(operation.operationId);
      respond(operation.operationId, deliveredTo, { resetState });
      return true;
    }

  }

  async function dispose(): Promise<void> {
    const lease = voiceLease.current();
    if (lease?.kind === 'stream' && clients.has(lease.clientId)) voiceLease.revoke('disposed');
    for (const c of clients.values()) {
      try {
        c.ws.close?.();
      } catch {
        // ignore close errors during shutdown
      }
    }
    clients.clear();
    primaryClientId = null;
    for (const id of playbacks.keys()) forgetPlayback(id);
    directUploads.clear();
  }

  return {
    voiceLease,
    getStatus,
    handleHttpRequest,
    handleWsConnection,
    dispose,
  };
}
