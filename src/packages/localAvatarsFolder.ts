import { isRecord } from '../characters/packSpecParsers.ts';
import type { CharacterPack } from '../characters/types.ts';
import {
  browserCreateObjectUrl,
  parseLocalCharacterFiles,
  type LocalPackageFileEntry,
} from './localCharacterPack.ts';
import { concatChunks, LOCAL_PACK_LIMITS, LocalPackLimitError } from './localZipEntries.ts';
import { PACKAGE_LIMITS } from './packageProtocol.ts';

export interface LocalAvatarFolder {
  readonly name: string;
  /** Absolute folder URL ending in `/`, same origin as and nested under the index. */
  readonly url: string;
}

export interface LocalAvatarFailure {
  readonly folder: string;
  readonly reason: string;
}

export interface LocalAvatarsIndex {
  readonly folders: readonly LocalAvatarFolder[];
  readonly failures: readonly LocalAvatarFailure[];
}

export interface LocalAvatarsResult {
  readonly packs: readonly CharacterPack[];
  readonly failures: readonly LocalAvatarFailure[];
}

export type LocalAvatarsFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface LoadLocalAvatarsOptions {
  /** Absolute URL of `avatars/index.json`; every pack folder must resolve under its directory. */
  readonly indexUrl: string;
  /** Ids already registered (built-ins); an avatar pack with one of these ids is skipped. */
  readonly reservedIds: ReadonlySet<string>;
  readonly fetch?: LocalAvatarsFetch;
  readonly indexTimeoutMs?: number;
  readonly fileTimeoutMs?: number;
  /** Bytes received for all packs together, including files that end up rejected. */
  readonly maxTotalBytes?: number;
  readonly signal?: AbortSignal;
  readonly createObjectUrl?: (bytes: Uint8Array, mime: string) => string;
  readonly revokeObjectUrl?: (url: string) => void;
}

const INDEX_FILE = 'index.json';
const MAX_LOCAL_AVATAR_FOLDERS = 32;
const MAX_LOCAL_JSON_BYTES = 2 * 1024 * 1024;
const MAX_LOCAL_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_LOCAL_AVATAR_CANDIDATES = 8;
const MAX_CONCURRENT_IMAGE_FETCHES = 6;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const TEXTURE_RE = /\.(?:png|webp)$/i;

/** Resolves a relative path of safe segments under `baseUrl`, or null when it could escape it. */
function resolveInside(baseUrl: string, rel: string): string | null {
  if (rel.startsWith('/') || /[\\:?#%]/.test(rel)) return null;
  if (!rel.split('/').every((s) => SAFE_SEGMENT_RE.test(s))) return null;
  const base = new URL(baseUrl);
  const url = new URL(rel, base);
  return url.origin === base.origin && url.href.startsWith(base.href) ? url.href : null;
}

/**
 * Safe image paths a rig or avatar reference can point to, in the order the local pack parser looks
 * them up: the path as written, then the same path re-rooted at `parts/`.
 */
function imageRels(folderUrl: string, rawPath: string): string[] {
  const trimmed = rawPath.trim();
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.startsWith('/') ||
    /[\\:?#%\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return [];
  }
  const direct = trimmed.replace(/^(?:\.\/)+/, '');
  if (direct.startsWith('/') || !TEXTURE_RE.test(direct)) return [];
  const partsIdx = direct.lastIndexOf('/parts/');
  const rels = partsIdx >= 0 ? [direct, direct.slice(partsIdx + 1)] : [direct];
  return rels.filter((rel) => resolveInside(folderUrl, rel) !== null);
}

export function parseLocalAvatarsIndex(raw: unknown, indexUrl: string): LocalAvatarsIndex {
  if (!isRecord(raw) || !Array.isArray(raw.packs)) {
    return { folders: [], failures: [{ folder: INDEX_FILE, reason: 'expected { "packs": [...] }' }] };
  }
  const avatarsBase = new URL('./', indexUrl).href;
  const folders: LocalAvatarFolder[] = [];
  const failures: LocalAvatarFailure[] = [];
  const seen = new Set<string>();
  for (const entry of raw.packs) {
    const name = typeof entry === 'string' ? entry.trim().replace(/\/+$/, '') : '';
    const url = name ? resolveInside(avatarsBase, name) : null;
    if (!url) {
      failures.push({ folder: String(entry), reason: 'pack folder must be a relative path inside avatars/' });
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);
    if (folders.length >= MAX_LOCAL_AVATAR_FOLDERS) {
      failures.push({ folder: name, reason: `more than ${MAX_LOCAL_AVATAR_FOLDERS} pack folders` });
      continue;
    }
    folders.push({ name, url: `${url}/` });
  }
  return { folders, failures };
}

class AbsentFile extends Error {}
class AbortedFetch extends Error {}

interface ByteBudget {
  readonly max: number;
  /** Aborted once `received` passes `max`, which stops every running download of the load. */
  readonly exceeded: AbortController;
  received: number;
}

async function fetchBytes(
  fetchFn: LocalAvatarsFetch,
  url: string,
  kind: 'json' | 'image',
  timeoutMs: number,
  budget: ByteBudget,
  signal?: AbortSignal
): Promise<Uint8Array> {
  if (signal?.aborted) throw new AbortedFetch();
  if (budget.exceeded.signal.aborted) throw new LocalPackLimitError('totalBytes', budget.max, url);
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  budget.exceeded.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(onAbort, timeoutMs);
  try {
    const res = await fetchFn(url, { signal: ctrl.signal, redirect: 'error', credentials: 'same-origin' });
    ctrl.signal.throwIfAborted();
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    // Static hosts answer missing paths with the SPA's index.html and a 200 status.
    if (!res.ok || type.includes('text/html')) throw new AbsentFile(`missing ${url}`);
    if (kind === 'json' && !type.includes('json')) throw new Error(`${url} is not served as JSON`);
    const maxBytes = kind === 'json' ? MAX_LOCAL_JSON_BYTES : MAX_LOCAL_IMAGE_BYTES;
    const rawLen = res.headers.get('content-length');
    if (rawLen !== null) {
      const declared = Number(rawLen);
      if (Number.isFinite(declared) && declared > maxBytes) {
        void res.body?.cancel?.().catch(() => undefined);
        throw new Error(`${url} exceeds maximum allowed size (${maxBytes} bytes)`);
      }
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body?.getReader();
    // Aborting a fetch does not settle a pending read in every runtime, so the reader is cancelled too.
    ctrl.signal.addEventListener('abort', () => void reader?.cancel().catch(() => undefined), { once: true });
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      budget.received += value.length;
      // Checked first: a skipped avatar over its own limit must still stop the load once the total is crossed.
      if (budget.received > budget.max) budget.exceeded.abort();
      if (size > maxBytes) throw new Error(`${url} exceeds maximum allowed size (${maxBytes} bytes)`);
      chunks.push(value);
    }
    ctrl.signal.throwIfAborted();
    return concatChunks(chunks, size);
  } catch (err) {
    if (signal?.aborted) throw new AbortedFetch();
    if (budget.exceeded.signal.aborted) throw new LocalPackLimitError('totalBytes', budget.max, url);
    if (ctrl.signal.aborted) throw new Error(`timed out after ${timeoutMs} ms: ${url}`);
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    budget.exceeded.signal.removeEventListener('abort', onAbort);
    // Stops a response that was rejected before its body was read to the end.
    ctrl.abort();
  }
}

function decodeJson(bytes: Uint8Array, url: string): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new Error(`invalid JSON in ${url}`);
  }
}

function errorReason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function fetchFolderEntries(
  folder: LocalAvatarFolder,
  fetchFn: LocalAvatarsFetch,
  timeoutMs: number,
  usedIds: ReadonlySet<string>,
  budget: ByteBudget,
  signal?: AbortSignal
): Promise<LocalPackageFileEntry[]> {
  const inside = (rel: string): string => {
    const url = resolveInside(folder.url, rel);
    if (!url) throw new Error(`unsafe path "${rel}"`);
    return url;
  };
  const packUrl = inside('pack.json');
  const packBytes = await fetchBytes(fetchFn, packUrl, 'json', timeoutMs, budget, signal);
  const pack = decodeJson(packBytes, packUrl);
  if (!isRecord(pack)) throw new Error(`invalid ${packUrl}`);
  const normalizedId = typeof pack.id === 'string' ? pack.id.trim().toLowerCase() : '';
  if (normalizedId && usedIds.has(normalizedId)) {
    throw new Error(`duplicate character id "${normalizedId}"`);
  }

  const rawRigRef =
    typeof pack.rig === 'string' && pack.rig.trim()
      ? pack.rig.trim()
      : typeof pack.rigFile === 'string' && pack.rigFile.trim()
        ? pack.rigFile.trim()
        : 'rig.json';
  const rigRel = rawRigRef.replace(/^\.\//, '');
  const rigUrl = inside(rigRel);
  const rigBytes = await fetchBytes(fetchFn, rigUrl, 'json', timeoutMs, budget, signal);
  const rig = decodeJson(rigBytes, rigUrl);
  if (!isRecord(rig) || !Array.isArray(rig.parts)) throw new Error(`invalid ${rigUrl}`);
  if (rig.parts.length > PACKAGE_LIMITS.maxRemoteRigParts) {
    throw new Error(`${rigUrl} has more than ${PACKAGE_LIMITS.maxRemoteRigParts} parts`);
  }

  const textures: string[][] = [];
  for (const part of rig.parts) {
    if (!isRecord(part) || typeof part.src !== 'string') continue;
    const rels = imageRels(folder.url, part.src);
    if (rels.length === 0) throw new Error(`unsafe texture path "${part.src}"`);
    // Unlike avatars, the parser also looks a texture up by its file name.
    const fileName = rels[0].slice(rels[0].lastIndexOf('/') + 1);
    textures.push(rels.includes(fileName) ? rels : [...rels, fileName]);
  }
  const avatarCandidates =
    isRecord(pack.avatar) && Array.isArray(pack.avatar.candidates) ? pack.avatar.candidates : [];
  const avatars = new Map<string, string[]>();
  for (const candidate of avatarCandidates) {
    if (avatars.size >= MAX_LOCAL_AVATAR_CANDIDATES) break;
    const rels = typeof candidate === 'string' ? imageRels(folder.url, candidate) : [];
    if (rels.length > 0) avatars.set(rels[0], rels);
  }

  // Textures and avatars may name the same file, so each path is requested once.
  const requested = new Map<string, Promise<LocalPackageFileEntry>>();
  const fetchImage = (rel: string): Promise<LocalPackageFileEntry> => {
    let entry = requested.get(rel);
    if (!entry) {
      entry = fetchBytes(fetchFn, inside(rel), 'image', timeoutMs, budget, signal).then((bytes) => ({
        path: rel,
        bytes,
      }));
      requested.set(rel, entry);
    }
    return entry;
  };
  const fetchFirstPresent = async (rels: string[]): Promise<LocalPackageFileEntry> => {
    let missing: unknown;
    for (const rel of rels) {
      try {
        return await fetchImage(rel);
      } catch (err) {
        if (!(err instanceof AbsentFile)) throw err;
        missing ??= err;
      }
    }
    throw missing;
  };

  const entries: LocalPackageFileEntry[] = [
    { path: 'pack.json', bytes: packBytes },
    { path: rigRel, bytes: rigBytes },
  ];
  const queue = [
    ...textures.map((rels) => ({ rels, optional: false })),
    ...Array.from(avatars.values(), (rels) => ({ rels, optional: true })),
  ];
  let failure: unknown = null;
  const runLane = async (): Promise<void> => {
    for (let job = queue.shift(); job && !failure; job = queue.shift()) {
      try {
        entries.push(await fetchFirstPresent(job.rels));
      } catch (err) {
        const fatal = err instanceof AbortedFetch || err instanceof LocalPackLimitError;
        if (!job.optional || fatal) failure ??= err;
      }
    }
  };
  // Every lane settles before returning, so a rejected pack leaves no downloads running next to the next one.
  await Promise.all(Array.from({ length: MAX_CONCURRENT_IMAGE_FETCHES }, runLane));
  if (failure) throw failure;
  return entries;
}

/**
 * Loads the character packs listed in a same-origin `avatars/index.json`. Never throws: an absent
 * index yields no packs, and every other problem is returned as a failure next to the packs that loaded.
 */
export async function loadLocalAvatarPacks(opts: LoadLocalAvatarsOptions): Promise<LocalAvatarsResult> {
  if (opts.signal?.aborted) return { packs: [], failures: [] };
  const fetchFn = opts.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const fileTimeoutMs = opts.fileTimeoutMs ?? 15_000;
  const createObjectUrl = opts.createObjectUrl ?? browserCreateObjectUrl;
  const revokeObjectUrl = opts.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url));

  const budget: ByteBudget = {
    max: opts.maxTotalBytes ?? LOCAL_PACK_LIMITS.totalBytes,
    exceeded: new AbortController(),
    received: 0,
  };

  let index: LocalAvatarsIndex;
  try {
    const bytes = await fetchBytes(fetchFn, opts.indexUrl, 'json', opts.indexTimeoutMs ?? 3_000, budget, opts.signal);
    index = parseLocalAvatarsIndex(decodeJson(bytes, opts.indexUrl), opts.indexUrl);
  } catch (err) {
    if (err instanceof AbsentFile || err instanceof AbortedFetch || opts.signal?.aborted) {
      return { packs: [], failures: [] };
    }
    return { packs: [], failures: [{ folder: INDEX_FILE, reason: errorReason(err) }] };
  }

  const failures: LocalAvatarFailure[] = [...index.failures];
  const packs: CharacterPack[] = [];
  const usedIds = new Set(Array.from(opts.reservedIds, (id) => id.trim().toLowerCase()));
  for (const folder of index.folders) {
    if (opts.signal?.aborted) break;
    try {
      const entries = await fetchFolderEntries(folder, fetchFn, fileTimeoutMs, usedIds, budget, opts.signal);
      if (opts.signal?.aborted) break;
      const [pack] = parseLocalCharacterFiles(entries, {
        sourceId: `avatars:${folder.name}`,
        label: `avatars/${folder.name}`,
        createObjectUrl,
        revokeObjectUrl,
      });
      if (usedIds.has(pack.id)) {
        pack.localSource?.revoke();
        throw new Error(`duplicate character id "${pack.id}"`);
      }
      usedIds.add(pack.id);
      packs.push(pack);
    } catch (err) {
      if (err instanceof AbortedFetch || opts.signal?.aborted) break;
      failures.push({ folder: folder.name, reason: errorReason(err) });
    }
  }
  if (opts.signal?.aborted) {
    for (const pack of packs) pack.localSource?.revoke();
    return { packs: [], failures: [] };
  }
  return { packs, failures };
}
