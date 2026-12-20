import type { CharacterPack } from '../characters/types.ts';
import { parseLocalCharacterFiles, type LocalPackageFileEntry } from './localCharacterPack.ts';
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
  readonly createObjectUrl?: (bytes: Uint8Array, mime: string) => string;
  readonly revokeObjectUrl?: (url: string) => void;
}

const INDEX_FILE = 'index.json';
const MAX_LOCAL_AVATAR_FOLDERS = 32;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const TEXTURE_RE = /\.(?:png|webp)$/i;
const AVATAR_FILES = new Set(['avatar.png', 'avatar.webp']);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Resolves a relative path of safe segments under `baseUrl`, or null when it could escape it. */
function resolveInside(baseUrl: string, rel: string): string | null {
  if (rel.startsWith('/') || /[\\:?#%]/.test(rel)) return null;
  if (!rel.split('/').every((s) => SAFE_SEGMENT_RE.test(s))) return null;
  const base = new URL(baseUrl);
  const url = new URL(rel, base);
  return url.origin === base.origin && url.href.startsWith(base.href) ? url.href : null;
}

/** Same `./` stripping and `parts/` re-rooting as the local rig parser applies to `parts[].src`. */
function textureRel(rawSrc: string): string | null {
  const trimmed = rawSrc.trim();
  if (trimmed.includes('..')) return null;
  let rel = trimmed.replace(/^\.\//, '');
  const partsIdx = rel.indexOf('parts/');
  if (partsIdx > 0) rel = rel.slice(partsIdx);
  return TEXTURE_RE.test(rel) ? rel : null;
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

async function fetchBytes(
  fetchFn: LocalAvatarsFetch,
  url: string,
  kind: 'json' | 'image',
  timeoutMs: number
): Promise<Uint8Array> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { signal: ctrl.signal, redirect: 'error', credentials: 'same-origin' });
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    // Static hosts answer missing paths with the SPA's index.html and a 200 status.
    if (!res.ok || type.includes('text/html')) throw new AbsentFile(`missing ${url}`);
    if (kind === 'json' && !type.includes('json')) throw new Error(`${url} is not served as JSON`);
    return new Uint8Array(await res.arrayBuffer());
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error(`timed out after ${timeoutMs} ms: ${url}`);
    throw err;
  } finally {
    clearTimeout(timer);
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
  timeoutMs: number
): Promise<LocalPackageFileEntry[]> {
  const inside = (rel: string): string => {
    const url = resolveInside(folder.url, rel);
    if (!url) throw new Error(`unsafe path "${rel}"`);
    return url;
  };
  const packUrl = inside('pack.json');
  const packBytes = await fetchBytes(fetchFn, packUrl, 'json', timeoutMs);
  const pack = decodeJson(packBytes, packUrl);
  if (!isRecord(pack)) throw new Error(`invalid ${packUrl}`);

  const rawRigRef =
    typeof pack.rig === 'string' && pack.rig.trim()
      ? pack.rig.trim()
      : typeof pack.rigFile === 'string' && pack.rigFile.trim()
        ? pack.rigFile.trim()
        : 'rig.json';
  const rigRel = rawRigRef.replace(/^\.\//, '');
  const rigUrl = inside(rigRel);
  const rigBytes = await fetchBytes(fetchFn, rigUrl, 'json', timeoutMs);
  const rig = decodeJson(rigBytes, rigUrl);
  if (!isRecord(rig) || !Array.isArray(rig.parts)) throw new Error(`invalid ${rigUrl}`);
  if (rig.parts.length > PACKAGE_LIMITS.maxRemoteRigParts) {
    throw new Error(`${rigUrl} has more than ${PACKAGE_LIMITS.maxRemoteRigParts} parts`);
  }

  const textures = new Set<string>();
  for (const part of rig.parts) {
    if (!isRecord(part) || typeof part.src !== 'string') continue;
    const rel = textureRel(part.src);
    if (!rel) throw new Error(`unsafe texture path "${part.src}"`);
    textures.add(rel);
  }
  const avatarCandidates =
    isRecord(pack.avatar) && Array.isArray(pack.avatar.candidates) ? pack.avatar.candidates : [];
  const avatars = avatarCandidates
    .filter((c): c is string => typeof c === 'string')
    .map((c) => c.trim().replace(/^\.\//, ''))
    .filter((c) => AVATAR_FILES.has(c) && !textures.has(c));

  const required = Promise.all(
    [...textures].map(async (rel) => ({ path: rel, bytes: await fetchBytes(fetchFn, inside(rel), 'image', timeoutMs) }))
  );
  const optional = Promise.all(
    [...new Set(avatars)].map((rel) =>
      fetchBytes(fetchFn, inside(rel), 'image', timeoutMs).then(
        (bytes) => ({ path: rel, bytes }),
        () => null
      )
    )
  );
  const [images, avatarImages] = await Promise.all([required, optional]);
  return [
    { path: 'pack.json', bytes: packBytes },
    { path: rigRel, bytes: rigBytes },
    ...images,
    ...avatarImages.filter((e): e is LocalPackageFileEntry => e !== null),
  ];
}

function browserCreateObjectUrl(bytes: Uint8Array, mime: string): string {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return URL.createObjectURL(new Blob([copy], { type: mime }));
}

/**
 * Loads the character packs listed in a same-origin `avatars/index.json`. Never throws: an absent
 * index yields no packs, and every other problem is returned as a failure next to the packs that loaded.
 */
export async function loadLocalAvatarPacks(opts: LoadLocalAvatarsOptions): Promise<LocalAvatarsResult> {
  const fetchFn = opts.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const fileTimeoutMs = opts.fileTimeoutMs ?? 15_000;
  const createObjectUrl = opts.createObjectUrl ?? browserCreateObjectUrl;
  const revokeObjectUrl = opts.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url));

  let index: LocalAvatarsIndex;
  try {
    const bytes = await fetchBytes(fetchFn, opts.indexUrl, 'json', opts.indexTimeoutMs ?? 3_000);
    index = parseLocalAvatarsIndex(decodeJson(bytes, opts.indexUrl), opts.indexUrl);
  } catch (err) {
    if (err instanceof AbsentFile) return { packs: [], failures: [] };
    return { packs: [], failures: [{ folder: INDEX_FILE, reason: errorReason(err) }] };
  }

  const failures: LocalAvatarFailure[] = [...index.failures];
  const packs: CharacterPack[] = [];
  const usedIds = new Set(opts.reservedIds);
  for (const folder of index.folders) {
    try {
      const entries = await fetchFolderEntries(folder, fetchFn, fileTimeoutMs);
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
      failures.push({ folder: folder.name, reason: errorReason(err) });
    }
  }
  return { packs, failures };
}
