import { isRecord } from '../characters/packSpecParsers.ts';
import type { CharacterPack } from '../characters/types.ts';
import {
  browserCreateObjectUrl,
  localImagePaths,
  parseLocalCharacterFiles,
  type LocalPackageFileEntry,
} from './localCharacterPack.ts';
import { PACKAGE_LIMITS } from './packageProtocol.ts';
import { concatChunks, LOCAL_PACK_LIMITS, LocalPackLimitError } from './localZipEntries.ts';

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
  /** Decoded response bytes for the entire index, including incomplete packs. */
  readonly maxTotalBytes?: number;
  readonly signal?: AbortSignal;
  readonly createObjectUrl?: (bytes: Uint8Array, mime: string) => string;
  readonly revokeObjectUrl?: (url: string) => void;
}

const INDEX_FILE = 'index.json';
const MAX_LOCAL_AVATAR_FOLDERS = 32;
const MAX_LOCAL_JSON_BYTES = 2 * 1024 * 1024;
const MAX_LOCAL_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_PORTRAITS = 8;
const IMAGE_CONCURRENCY = 6;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/** Resolves a relative path of safe segments under `baseUrl`, or null when it could escape it. */
function resolveInside(baseUrl: string, rel: string): string | null {
  if (rel.startsWith('/') || /[\\:?#%]/.test(rel)) return null;
  if (!rel.split('/').every((s) => SAFE_SEGMENT_RE.test(s))) return null;
  const base = new URL(baseUrl);
  const url = new URL(rel, base);
  return url.origin === base.origin && url.href.startsWith(base.href) ? url.href : null;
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
interface TransferBudget {
  limit: number;
  received: number;
}

async function fetchBytes(
  fetchFn: LocalAvatarsFetch,
  url: string,
  kind: 'json' | 'image',
  timeoutMs: number,
  budget: TransferBudget,
  signal?: AbortSignal
): Promise<Uint8Array> {
  if (signal?.aborted) throw new AbortedFetch();
  if (budget.received >= budget.limit) throw new LocalPackLimitError('totalBytes', budget.limit, url);
  const ctrl = new AbortController();
  let timedOut = false;
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  try {
    const res = await fetchFn(url, { signal: ctrl.signal, redirect: 'error', credentials: 'same-origin' });
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    // Static hosts answer missing paths with the SPA's index.html and a 200 status.
    const absent = res.status === 404 || res.status === 410 || (res.ok && type.includes('text/html'));
    if (!res.ok || absent || (kind === 'json' && !type.includes('json'))) {
      void res.body?.cancel().catch(() => undefined);
      if (absent) throw new AbsentFile(`missing ${url}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
      throw new Error(`${url} is not served as JSON`);
    }
    const maxBytes = kind === 'json' ? MAX_LOCAL_JSON_BYTES : MAX_LOCAL_IMAGE_BYTES;
    const rawLen = res.headers.get('content-length');
    if (rawLen !== null) {
      const declared = Number(rawLen);
      if (Number.isFinite(declared) && declared > maxBytes) {
        void res.body?.cancel?.().catch(() => undefined);
        throw new Error(`${url} exceeds maximum allowed size (${maxBytes} bytes)`);
      }
    }
    // Content-Length can be absent or describe compressed data. Stop at the crossing chunk.
    ctrl.signal.throwIfAborted();
    if (!res.body) return new Uint8Array();
    const reader = res.body.getReader();
    // A fetch adapter can give us a stream independently of the request's signal.
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    ctrl.signal.addEventListener('abort', cancel, { once: true });
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        ctrl.signal.throwIfAborted();
        if (done) break;
        size += value.byteLength;
        budget.received += value.byteLength;
        if (budget.received > budget.limit) throw new LocalPackLimitError('totalBytes', budget.limit, url);
        if (size > maxBytes) throw new Error(`${url} exceeds maximum allowed size (${maxBytes} bytes)`);
        chunks.push(value);
      }
      return concatChunks(chunks, size);
    } catch (error) {
      if (!ctrl.signal.aborted) cancel();
      throw error;
    } finally {
      ctrl.signal.removeEventListener('abort', cancel);
      reader.releaseLock();
    }
  } catch (err) {
    if (signal?.aborted || err instanceof AbortedFetch) throw new AbortedFetch();
    if (timedOut || ctrl.signal.aborted) throw new Error(`timed out after ${timeoutMs} ms: ${url}`);
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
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
  budget: TransferBudget,
  controller: AbortController
): Promise<LocalPackageFileEntry[]> {
  const { signal } = controller;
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

  const textures = new Map<string, string[]>();
  for (const part of rig.parts) {
    if (!isRecord(part) || typeof part.src !== 'string') continue;
    const paths = localImagePaths(part.src);
    if (!paths.length) throw new Error(`unsafe texture path "${part.src}"`);
    // Like ZIP and folder import, prefer authored and parts/ paths over the flat file.
    const filename = paths[0].slice(paths[0].lastIndexOf('/') + 1);
    if (filename !== paths[0]) paths.push(filename);
    textures.set(paths[0], paths);
  }
  const avatarCandidates =
    isRecord(pack.avatar) && Array.isArray(pack.avatar.candidates) ? pack.avatar.candidates : [];
  // Share requests across portraits, repeated parts and paths that fall back to the same file.
  const requests = new Map<string, Promise<Uint8Array>>();
  const images = new Map<string, LocalPackageFileEntry>();
  const loadImage = async (paths: string[], required: boolean) => {
    for (const path of paths) {
      const url = resolveInside(folder.url, path);
      if (!url) continue;
      const request = requests.get(path) ?? fetchBytes(fetchFn, url, 'image', timeoutMs, budget, signal);
      requests.set(path, request);
      try {
        images.set(path, { path, bytes: await request });
        return;
      } catch (err) {
        if (err instanceof AbortedFetch || signal?.aborted) throw new AbortedFetch();
        if (err instanceof AbsentFile && path !== paths.at(-1)) continue;
        if (required || err instanceof LocalPackLimitError) throw err;
        return;
      }
    }
    if (required) throw new Error(`unsafe texture path "${paths[0]}"`);
  };
  // Load the rig before optional portraits. A large badge must not evict a complete rig.
  const fetchImages = async (queue: string[][], required: boolean) => {
    let next = 0;
    const workers = Array.from({ length: Math.min(IMAGE_CONCURRENCY, queue.length) }, async () => {
      while (next < queue.length && !signal.aborted) await loadImage(queue[next++], required);
    });
    try {
      await Promise.all(workers);
    } catch (err) {
      controller.abort();
      await Promise.allSettled(workers);
      if (required || !(err instanceof LocalPackLimitError)) throw err;
    }
  };
  await fetchImages([...textures.values()], true);
  const portraits = new Map<string, string[]>();
  let hasPortrait = false;
  for (const candidate of avatarCandidates) {
    if (typeof candidate !== 'string') continue;
    const paths = localImagePaths(candidate);
    if (!paths.length || !resolveInside(folder.url, paths[0])) continue;
    // A texture may have loaded from parts/ after its authored path was absent.
    if (requests.has(paths[0])) {
      if (paths.some(path => images.has(path))) hasPortrait = true;
    } else if (portraits.size < MAX_PORTRAITS) portraits.set(paths[0], paths);
  }
  const candidates = [...portraits.values()];
  if (budget.received < budget.limit) await fetchImages(candidates, false);
  if (budget.received < budget.limit && !hasPortrait && !candidates.some(paths => paths.some(path => images.has(path)))) {
    await fetchImages([['avatar.png'], ['avatar.webp']], false);
  }
  return [
    { path: 'pack.json', bytes: packBytes },
    { path: rigRel, bytes: rigBytes },
    ...images.values(),
  ];
}

/**
 * Loads the character packs listed in a same-origin `avatars/index.json`. Never throws: an absent
 * index yields no packs, and every other problem is returned as a failure next to the packs that loaded.
 */
export async function loadLocalAvatarPacks(opts: LoadLocalAvatarsOptions): Promise<LocalAvatarsResult> {
  if (opts.signal?.aborted) return { packs: [], failures: [] };
  const fetchFn = opts.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const budget = { limit: opts.maxTotalBytes ?? LOCAL_PACK_LIMITS.totalBytes, received: 0 };
  if (!Number.isSafeInteger(budget.limit) || budget.limit < 0) {
    return { packs: [], failures: [{ folder: INDEX_FILE, reason: 'Invalid totalBytes limit' }] };
  }
  const fileTimeoutMs = opts.fileTimeoutMs ?? 15_000;
  const createObjectUrl = opts.createObjectUrl ?? browserCreateObjectUrl;
  const revokeObjectUrl = opts.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url));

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
    const controller = new AbortController();
    const abortFolder = () => controller.abort();
    opts.signal?.addEventListener('abort', abortFolder, { once: true });
    try {
      const entries = await fetchFolderEntries(folder, fetchFn, fileTimeoutMs, usedIds, budget, controller);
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
    } finally {
      abortFolder();
      opts.signal?.removeEventListener('abort', abortFolder);
    }
  }
  if (opts.signal?.aborted) {
    for (const pack of packs) pack.localSource?.revoke();
    return { packs: [], failures: [] };
  }
  return { packs, failures };
}
