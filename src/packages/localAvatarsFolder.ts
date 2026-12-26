import { isRecord } from '../characters/packSpecParsers.ts';
import type { CharacterPack } from '../characters/types.ts';
import {
  browserCreateObjectUrl,
  localImagePaths,
  parseLocalCharacterFiles,
  type LocalPackageFileEntry,
} from './localCharacterPack.ts';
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
  readonly signal?: AbortSignal;
  readonly createObjectUrl?: (bytes: Uint8Array, mime: string) => string;
  readonly revokeObjectUrl?: (url: string) => void;
}

const INDEX_FILE = 'index.json';
const MAX_LOCAL_AVATAR_FOLDERS = 32;
const MAX_LOCAL_JSON_BYTES = 2 * 1024 * 1024;
const MAX_LOCAL_IMAGE_BYTES = 20 * 1024 * 1024;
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

async function fetchBytes(
  fetchFn: LocalAvatarsFetch,
  url: string,
  kind: 'json' | 'image',
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Uint8Array> {
  if (signal?.aborted) throw new AbortedFetch();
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
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new Error(`${url} exceeds maximum allowed size (${maxBytes} bytes)`);
    }
    if (signal?.aborted) throw new AbortedFetch();
    return bytes;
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
  signal?: AbortSignal
): Promise<LocalPackageFileEntry[]> {
  const inside = (rel: string): string => {
    const url = resolveInside(folder.url, rel);
    if (!url) throw new Error(`unsafe path "${rel}"`);
    return url;
  };
  const packUrl = inside('pack.json');
  const packBytes = await fetchBytes(fetchFn, packUrl, 'json', timeoutMs, signal);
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
  const rigBytes = await fetchBytes(fetchFn, rigUrl, 'json', timeoutMs, signal);
  const rig = decodeJson(rigBytes, rigUrl);
  if (!isRecord(rig) || !Array.isArray(rig.parts)) throw new Error(`invalid ${rigUrl}`);
  if (rig.parts.length > PACKAGE_LIMITS.maxRemoteRigParts) {
    throw new Error(`${rigUrl} has more than ${PACKAGE_LIMITS.maxRemoteRigParts} parts`);
  }

  const textures: string[][] = [];
  for (const part of rig.parts) {
    if (!isRecord(part) || typeof part.src !== 'string') continue;
    const paths = localImagePaths(part.src);
    if (!paths.length) throw new Error(`unsafe texture path "${part.src}"`);
    textures.push(paths);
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
      const request = requests.get(path) ?? fetchBytes(fetchFn, url, 'image', timeoutMs, signal);
      requests.set(path, request);
      try {
        images.set(path, { path, bytes: await request });
        return;
      } catch (err) {
        if (err instanceof AbortedFetch || signal?.aborted) throw new AbortedFetch();
        if (err instanceof AbsentFile && path !== paths.at(-1)) continue;
        if (required) throw err;
        return;
      }
    }
    if (required) throw new Error(`unsafe texture path "${paths[0]}"`);
  };
  // Bound optional image requests even if the manifest contains an oversized candidate list.
  const avatars = avatarCandidates.slice(0, PACKAGE_LIMITS.maxRemoteRigParts)
    .flatMap(candidate => typeof candidate === 'string' ? [localImagePaths(candidate)] : []);
  await Promise.all([
    ...textures.map(paths => loadImage(paths, true)),
    ...avatars.map(paths => loadImage(paths, false)),
  ]);
  if (!avatars.some(paths => paths.some(path => images.has(path)))) {
    await Promise.all(['avatar.png', 'avatar.webp'].map(path => loadImage([path], false)));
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
  const fileTimeoutMs = opts.fileTimeoutMs ?? 15_000;
  const createObjectUrl = opts.createObjectUrl ?? browserCreateObjectUrl;
  const revokeObjectUrl = opts.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url));

  let index: LocalAvatarsIndex;
  try {
    const bytes = await fetchBytes(fetchFn, opts.indexUrl, 'json', opts.indexTimeoutMs ?? 3_000, opts.signal);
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
      const entries = await fetchFolderEntries(folder, fetchFn, fileTimeoutMs, usedIds, controller.signal);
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
      // Promise.all rejects on the first missing texture. Stop the remaining transfers before continuing.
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
