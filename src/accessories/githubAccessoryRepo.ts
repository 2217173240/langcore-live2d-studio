import type { Locale } from '../i18n/translations.tsx';
import type { DeclaredPartRole, PartZAnchor, PartZShiftByAngleX } from '../types/live2d.ts';
import {
  ACCESSORY_LAYER_ID_PATTERN,
  ACCESSORY_LIMITS,
  MAX_LAYERS_PER_ACCESSORY,
  normalizePlacement,
  parseAccessoryAnchor,
  parseAccessoryCalibration,
  parseAccessoryDepth,
  parseAccessoryGripMode,
  parseAccessoryPhysicsScale,
  parseAccessoryRole,
  parseAccessoryZAnchor,
  parseAccessoryZShiftByAngleX,
  sanitizeAccessoryName,
  type AccessoryAnchor,
  type AccessoryGripMode,
  type AccessoryLayerSpec,
  type AccessoryPlacement,
} from './accessoryProtocol.ts';
import type { WornAccessory } from './userAccessories.ts';

export const TEMPLATE_REPO_SPEC = 'Misakago/langcore-live2d-accessories-template';
export const TEMPLATE_REPO_URL = 'https://github.com/Misakago/langcore-live2d-accessories-template';
export const ACCESSORY_REPO_STORAGE_KEY = 'live2d-studio-accessory-repo';
export const MAX_REPO_ITEMS = 60;

const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const GITHUB_REF_RE = /^[A-Za-z0-9._/-]{1,80}$/;
const SAFE_PNG_PATH_RE = /^assets\/[A-Za-z0-9._/-]+\.png$/i;

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  ref: string;
  /** Canonical short spec: `owner/repo` when ref is `main`, otherwise `owner/repo@ref`. */
  spec: string;
  repoUrl: string;
}

export interface RepoAccessoryLayerSpec {
  id: string;
  src: string;
  width?: number;
  height?: number;
  anchor?: AccessoryAnchor;
  role?: DeclaredPartRole;
  depth?: number;
  zAnchor?: PartZAnchor;
  zShiftByAngleX?: PartZShiftByAngleX;
  physicsScale?: number;
  calibrate?: AccessoryLayerSpec['calibrate'];
  gripMode?: AccessoryGripMode;
}

export interface RepoAccessoryItem {
  /** Deterministic 16-char lowercase hex key derived from repo + item id. */
  key: string;
  id: string;
  name: string;
  names: Partial<Record<Locale, string>>;
  anchor: AccessoryAnchor;
  placement: AccessoryPlacement;
  src: string;
  repoSpec: string;
  role?: DeclaredPartRole;
  depth?: number;
  zAnchor?: PartZAnchor;
  zShiftByAngleX?: PartZShiftByAngleX;
  physicsScale?: number;
  calibrate?: AccessoryLayerSpec['calibrate'];
  gripMode?: AccessoryGripMode;
  layers?: readonly RepoAccessoryLayerSpec[];
}

export interface LoadedAccessoryRepo {
  repo: ParsedGitHubRepo;
  name: string;
  description: string;
  author: string;
  license: string;
  items: RepoAccessoryItem[];
}

function fnv1aHex64(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')).slice(0, 16);
}

/**
 * Parses `owner/repo`, `owner/repo@ref`, `https://github.com/owner/repo`, or
 * `https://github.com/owner/repo/tree/ref`. Rejects non-GitHub URLs and unsafe characters.
 */
export function parseGitHubRepoSpec(rawInput: string | null | undefined): ParsedGitHubRepo | null {
  if (typeof rawInput !== 'string') return null;
  let trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 260) return null;

  let owner = '';
  let repo = '';
  let ref = 'main';

  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:' || (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com')) {
      return null;
    }
    const segs = parsed.pathname.split('/').filter(Boolean);
    if (segs.length < 2) return null;
    owner = segs[0];
    repo = segs[1].replace(/\.git$/i, '');
    if (segs[2] === 'tree' && segs.length >= 4) {
      ref = segs.slice(3).join('/');
    }
  } else {
    trimmed = trimmed.replace(/^\/+|\/+$/g, '');
    const atIdx = trimmed.indexOf('@');
    const repoPart = atIdx >= 0 ? trimmed.slice(0, atIdx) : trimmed;
    if (atIdx >= 0) {
      ref = trimmed.slice(atIdx + 1).trim();
    }
    const segs = repoPart.split('/');
    if (segs.length !== 2) return null;
    owner = segs[0];
    repo = segs[1].replace(/\.git$/i, '');
  }

  if (
    !GITHUB_OWNER_RE.test(owner) ||
    !GITHUB_REPO_RE.test(repo) ||
    repo === '.' ||
    repo === '..' ||
    !GITHUB_REF_RE.test(ref) ||
    ref.includes('..') ||
    ref.startsWith('/') ||
    ref.endsWith('/')
  ) {
    return null;
  }

  const spec = ref === 'main' ? `${owner}/${repo}` : `${owner}/${repo}@${ref}`;
  return {
    owner,
    repo,
    ref,
    spec,
    repoUrl: `https://github.com/${owner}/${repo}`,
  };
}

export function isAllowedRemoteAccessoryUrl(rawUrl: string): boolean {
  if (rawUrl.includes('..') || rawUrl.includes('\\')) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.hostname !== 'raw.githubusercontent.com' && parsed.hostname !== 'cdn.jsdelivr.net') {
    return false;
  }
  const pathname = parsed.pathname;
  if (pathname.includes('..') || pathname.includes('\\')) return false;
  if (!/\.png$/i.test(pathname)) return false;
  if (parsed.hostname === 'cdn.jsdelivr.net' && !pathname.startsWith('/gh/')) return false;
  return true;
}

export function isSafeAccessoryAssetPath(filePath: unknown): filePath is string {
  if (typeof filePath !== 'string') return false;
  const trimmed = filePath.trim();
  if (!SAFE_PNG_PATH_RE.test(trimmed)) return false;
  if (trimmed.includes('..') || trimmed.includes('//') || trimmed.includes('\\')) return false;
  return true;
}

export function buildRepoBaseUrls(repo: ParsedGitHubRepo): [string, string] {
  const rawBase = `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${repo.ref}`;
  const jsdelivrBase = `https://cdn.jsdelivr.net/gh/${repo.owner}/${repo.repo}@${repo.ref}`;
  return [rawBase, jsdelivrBase];
}

function parseLocalizedNames(raw: unknown): { fallback: string; names: Partial<Record<Locale, string>> } | null {
  if (typeof raw === 'string') {
    const clean = sanitizeAccessoryName(raw);
    return clean ? { fallback: clean, names: {} } : null;
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const names: Partial<Record<Locale, string>> = {};
    const locales: Locale[] = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko'];
    for (const loc of locales) {
      const clean = sanitizeAccessoryName(rec[loc]);
      if (clean) names[loc] = clean;
    }
    const fallback = names.en || names['zh-CN'] || names['zh-TW'] || names.ja || names.ko;
    return fallback ? { fallback, names } : null;
  }
  return null;
}

export function resolveRepoAccessoryName(item: Pick<RepoAccessoryItem, 'name' | 'names'>, locale: Locale): string {
  return item.names[locale] || item.name;
}

interface ParsedAccessoryOptionals {
  role?: DeclaredPartRole;
  depth?: number;
  zAnchor?: PartZAnchor;
  zShiftByAngleX?: PartZShiftByAngleX;
  physicsScale?: number;
  calibrate?: AccessoryLayerSpec['calibrate'];
  gripMode?: AccessoryGripMode;
}

function parseOptionalAccessoryFields(rec: Record<string, unknown>): ParsedAccessoryOptionals | null {
  const out: ParsedAccessoryOptionals = {};
  if (rec.role !== undefined) {
    const role = parseAccessoryRole(rec.role);
    if (role === null) return null;
    out.role = role;
  }
  if (rec.depth !== undefined) {
    const depth = parseAccessoryDepth(rec.depth);
    if (depth === null) return null;
    out.depth = depth;
  }
  if (rec.zAnchor !== undefined) {
    const zAnchor = parseAccessoryZAnchor(rec.zAnchor);
    if (zAnchor === null) return null;
    out.zAnchor = zAnchor;
  }
  if (rec.zShiftByAngleX !== undefined) {
    const zShiftByAngleX = parseAccessoryZShiftByAngleX(rec.zShiftByAngleX);
    if (zShiftByAngleX === null) return null;
    out.zShiftByAngleX = zShiftByAngleX;
  }
  if (rec.physicsScale !== undefined) {
    const physicsScale = parseAccessoryPhysicsScale(rec.physicsScale);
    if (physicsScale === null) return null;
    out.physicsScale = physicsScale;
  }
  if (rec.calibrate !== undefined) {
    const calibrate = parseAccessoryCalibration(rec.calibrate);
    if (calibrate === null) return null;
    out.calibrate = calibrate;
  }
  if (rec.gripMode !== undefined) {
    const gripMode = parseAccessoryGripMode(rec.gripMode);
    if (gripMode === null) return null;
    out.gripMode = gripMode;
  }
  return out;
}

function parseRepoAccessoryLayers(
  rawLayers: unknown,
  base: string
): RepoAccessoryLayerSpec[] | null {
  if (!Array.isArray(rawLayers) || rawLayers.length === 0 || rawLayers.length > MAX_LAYERS_PER_ACCESSORY) {
    return null;
  }
  const seenLayerIds = new Set<string>();
  const layers: RepoAccessoryLayerSpec[] = [];
  for (const rawLayer of rawLayers) {
    if (typeof rawLayer !== 'object' || rawLayer === null || Array.isArray(rawLayer)) return null;
    const rec = rawLayer as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!ACCESSORY_LAYER_ID_PATTERN.test(id) || seenLayerIds.has(id)) return null;
    if (!isSafeAccessoryAssetPath(rec.file)) return null;
    const src = `${base}/${rec.file.trim()}`;
    if (!isAllowedRemoteAccessoryUrl(src)) return null;

    let anchor: AccessoryAnchor | undefined;
    if (rec.anchor !== undefined) {
      const parsedAnchor = parseAccessoryAnchor(rec.anchor);
      if (parsedAnchor === null) return null;
      anchor = parsedAnchor;
    }

    let width: number | undefined;
    if (rec.width !== undefined) {
      if (
        typeof rec.width !== 'number' ||
        !Number.isInteger(rec.width) ||
        rec.width < ACCESSORY_LIMITS.minDimension ||
        rec.width > ACCESSORY_LIMITS.maxDimension
      ) {
        return null;
      }
      width = rec.width;
    }

    let height: number | undefined;
    if (rec.height !== undefined) {
      if (
        typeof rec.height !== 'number' ||
        !Number.isInteger(rec.height) ||
        rec.height < ACCESSORY_LIMITS.minDimension ||
        rec.height > ACCESSORY_LIMITS.maxDimension
      ) {
        return null;
      }
      height = rec.height;
    }

    const opt = parseOptionalAccessoryFields(rec);
    if (!opt) return null;

    seenLayerIds.add(id);
    layers.push({
      id,
      src,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(anchor !== undefined ? { anchor } : {}),
      ...opt,
    });
  }
  return layers;
}

export function parseAccessoriesManifest(
  raw: unknown,
  repo: ParsedGitHubRepo,
  assetBaseUrl: string
): LoadedAccessoryRepo {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Invalid accessories.json: expected JSON object');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== 1) {
    throw new Error('Unsupported accessories.json schema (expected schema: 1)');
  }
  if (!Array.isArray(obj.items)) {
    throw new Error('Invalid accessories.json: missing items array');
  }

  const base = assetBaseUrl.replace(/\/+$/, '');
  const seenKeys = new Set<string>();
  const items: RepoAccessoryItem[] = [];

  for (const entry of obj.items) {
    if (items.length >= MAX_REPO_ITEMS) break;
    if (typeof entry !== 'object' || entry === null) continue;
    const rec = entry as Record<string, unknown>;
    const rawId = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!rawId || !/^[A-Za-z0-9._-]{1,64}$/.test(rawId)) continue;

    let layers: RepoAccessoryLayerSpec[] | undefined;
    if (rec.layers !== undefined) {
      const parsedLayers = parseRepoAccessoryLayers(rec.layers, base);
      if (!parsedLayers) continue;
      layers = parsedLayers;
    }

    let src: string;
    if (rec.file !== undefined) {
      if (!isSafeAccessoryAssetPath(rec.file)) continue;
      src = `${base}/${rec.file.trim()}`;
      if (!isAllowedRemoteAccessoryUrl(src)) continue;
    } else if (layers && layers.length > 0) {
      src = layers[0].src;
    } else {
      continue;
    }

    const opt = parseOptionalAccessoryFields(rec);
    if (!opt) continue;

    const anchor: AccessoryAnchor = parseAccessoryAnchor(rec.anchor) ?? 'head';
    const parsedName = parseLocalizedNames(rec.name) ?? { fallback: rawId, names: {} };

    const placement = normalizePlacement({
      x: typeof rec.x === 'number' ? rec.x : 0,
      y: typeof rec.y === 'number' ? rec.y : 0,
      size: typeof rec.scale === 'number' ? rec.scale : typeof rec.size === 'number' ? rec.size : 1.0,
    });

    const key = fnv1aHex64(`${repo.spec}:${rawId}`);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    items.push({
      key,
      id: rawId,
      name: parsedName.fallback,
      names: parsedName.names,
      anchor,
      placement,
      src,
      repoSpec: repo.spec,
      ...opt,
      ...(layers ? { layers } : {}),
    });
  }

  return {
    repo,
    name: sanitizeAccessoryName(obj.name) || repo.repo,
    description: typeof obj.description === 'string' ? obj.description.trim().slice(0, 180) : '',
    author: sanitizeAccessoryName(obj.author) || repo.owner,
    license: typeof obj.license === 'string' ? obj.license.trim().slice(0, 48) : '',
    items,
  };
}

export async function fetchGitHubAccessoryRepo(
  rawSpec: string,
  signal?: AbortSignal
): Promise<LoadedAccessoryRepo> {
  const repo = parseGitHubRepoSpec(rawSpec);
  if (!repo) {
    throw new Error('Invalid GitHub repository (use owner/repo or https://github.com/owner/repo)');
  }

  const bases = buildRepoBaseUrls(repo);
  let lastError: Error | null = null;

  for (const base of bases) {
    try {
      const res = await fetch(`${base}/accessories.json`, {
        signal,
        headers: { accept: 'application/json' },
      });
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status} loading accessories.json`);
        continue;
      }
      const data: unknown = await res.json();
      return parseAccessoriesManifest(data, repo, base);
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError ?? new Error('Failed to load accessories.json from GitHub');
}

export function probeImageDimensions(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      } else {
        reject(new Error('Invalid image dimensions'));
      }
    };
    img.onerror = () => reject(new Error('Failed to load accessory PNG'));
    img.src = url;
  });
}

/**
 * Maps a validated GitHub raw accessory PNG URL to its jsDelivr mirror (and vice versa)
 * so transient rate limits (HTTP 429) or CDN hiccups on one host never falsely expire a worn accessory.
 */
export function getAlternateGitHubAccessoryUrl(rawUrl: string): string | null {
  if (!isAllowedRemoteAccessoryUrl(rawUrl)) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  const segs = parsed.pathname.split('/').filter(Boolean);

  let owner = '';
  let repo = '';
  let ref = '';
  let relPath = '';
  let targetHost: 'raw' | 'jsdelivr' | null = null;

  if (parsed.hostname === 'raw.githubusercontent.com') {
    // /<owner>/<repo>/<ref...>/assets/<file>.png — search after owner/repo/ref[0] so owner/repo named "assets" still parses
    const assetsSegIdx = segs.findIndex((s, i) => i >= 3 && s.toLowerCase() === 'assets');
    if (assetsSegIdx < 3) return null;
    owner = segs[0];
    repo = segs[1];
    ref = segs.slice(2, assetsSegIdx).join('/');
    relPath = segs.slice(assetsSegIdx).join('/');
    targetHost = 'jsdelivr';
  } else if (parsed.hostname === 'cdn.jsdelivr.net' && segs[0] === 'gh' && segs.length >= 4) {
    // /gh/<owner>/<repo>@<ref...>/assets/<file>.png
    owner = segs[1];
    const atIdx = segs[2].indexOf('@');
    if (atIdx <= 0) return null;
    const assetsSegIdx = segs.findIndex((s, i) => i >= 3 && s.toLowerCase() === 'assets');
    if (assetsSegIdx < 3) return null;
    repo = segs[2].slice(0, atIdx);
    const refFirst = segs[2].slice(atIdx + 1);
    ref = [refFirst, ...segs.slice(3, assetsSegIdx)].filter(Boolean).join('/');
    relPath = segs.slice(assetsSegIdx).join('/');
    targetHost = 'raw';
  } else {
    return null;
  }

  if (
    !GITHUB_OWNER_RE.test(owner) ||
    !GITHUB_REPO_RE.test(repo) ||
    repo === '.' ||
    repo === '..' ||
    !GITHUB_REF_RE.test(ref) ||
    ref.includes('..') ||
    ref.includes('//') ||
    ref.startsWith('/') ||
    ref.endsWith('/') ||
    !isSafeAccessoryAssetPath(relPath)
  ) {
    return null;
  }

  const candidate =
    targetHost === 'jsdelivr'
      ? `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${ref}/${relPath}`
      : `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${relPath}`;

  return isAllowedRemoteAccessoryUrl(candidate) ? candidate : null;
}

/**
 * Probes an accessory image's natural dimensions, falling back to the alternate GitHub CDN mirror
 * (`raw` <-> `jsDelivr`) when the primary host fails (e.g. anonymous `raw` HTTP 429).
 * Returns the actual URL that loaded so callers persist the working CDN URL.
 */
export async function probeAccessoryImageWithFallback(
  src: string,
  deps?: {
    probeImpl?: (url: string) => Promise<{ width: number; height: number }>;
  }
): Promise<{ src: string; width: number; height: number }> {
  const probeImpl = deps?.probeImpl ?? probeImageDimensions;
  try {
    const { width, height } = await probeImpl(src);
    return { src, width, height };
  } catch (primaryErr) {
    const mirror = getAlternateGitHubAccessoryUrl(src);
    if (!mirror) throw primaryErr;
    const { width, height } = await probeImpl(mirror);
    return { src: mirror, width, height };
  }
}

/**
 * Probes a repository accessory item (including every layer PNG when multi-layer) and returns a
 * ready-to-wear `WornAccessory` with calibrated/layered metadata intact.
 */
export async function resolveRepoAccessoryToWorn(
  item: RepoAccessoryItem,
  name: string,
  deps?: {
    probeImpl?: (url: string) => Promise<{ width: number; height: number }>;
  }
): Promise<WornAccessory> {
  const clampDim = (n: number) => Math.min(n, ACCESSORY_LIMITS.maxDimension);
  if (item.layers && item.layers.length > 0) {
    const resolvedLayers: AccessoryLayerSpec[] = [];
    for (const layer of item.layers) {
      const probed = await probeAccessoryImageWithFallback(layer.src, deps);
      resolvedLayers.push({
        id: layer.id,
        src: probed.src,
        width: clampDim(layer.width ?? probed.width),
        height: clampDim(layer.height ?? probed.height),
        ...(layer.anchor !== undefined ? { anchor: layer.anchor } : {}),
        ...(layer.role !== undefined ? { role: layer.role } : {}),
        ...(layer.depth !== undefined ? { depth: layer.depth } : {}),
        ...(layer.zAnchor !== undefined ? { zAnchor: layer.zAnchor } : {}),
        ...(layer.zShiftByAngleX !== undefined ? { zShiftByAngleX: layer.zShiftByAngleX } : {}),
        ...(layer.physicsScale !== undefined ? { physicsScale: layer.physicsScale } : {}),
        ...(layer.calibrate !== undefined ? { calibrate: layer.calibrate } : {}),
        ...(layer.gripMode !== undefined ? { gripMode: layer.gripMode } : {}),
      });
    }
    const primary = resolvedLayers[0];
    return {
      key: item.key,
      libraryId: null,
      name,
      anchor: item.anchor,
      placement: { ...item.placement },
      src: primary.src,
      width: primary.width,
      height: primary.height,
      ...(item.role !== undefined ? { role: item.role } : {}),
      ...(item.depth !== undefined ? { depth: item.depth } : {}),
      ...(item.zAnchor !== undefined ? { zAnchor: item.zAnchor } : {}),
      ...(item.zShiftByAngleX !== undefined ? { zShiftByAngleX: item.zShiftByAngleX } : {}),
      ...(item.physicsScale !== undefined ? { physicsScale: item.physicsScale } : {}),
      ...(item.calibrate !== undefined ? { calibrate: item.calibrate } : {}),
      ...(item.gripMode !== undefined ? { gripMode: item.gripMode } : {}),
      layers: resolvedLayers,
    };
  }
  const { src: resolvedSrc, width, height } = await probeAccessoryImageWithFallback(item.src, deps);
  return {
    key: item.key,
    libraryId: null,
    name,
    anchor: item.anchor,
    placement: { ...item.placement },
    src: resolvedSrc,
    width: clampDim(width),
    height: clampDim(height),
    ...(item.role !== undefined ? { role: item.role } : {}),
    ...(item.depth !== undefined ? { depth: item.depth } : {}),
    ...(item.zAnchor !== undefined ? { zAnchor: item.zAnchor } : {}),
    ...(item.zShiftByAngleX !== undefined ? { zShiftByAngleX: item.zShiftByAngleX } : {}),
    ...(item.physicsScale !== undefined ? { physicsScale: item.physicsScale } : {}),
    ...(item.calibrate !== undefined ? { calibrate: item.calibrate } : {}),
    ...(item.gripMode !== undefined ? { gripMode: item.gripMode } : {}),
  };
}

type AccessoryReachability = 'ok' | 'transient' | 'expired';

async function checkAccessoryUrlReachability(
  url: string,
  fetchImpl: typeof fetch,
  probeImpl: (src: string) => Promise<{ width: number; height: number }>,
  signal?: AbortSignal
): Promise<AccessoryReachability> {
  if (signal?.aborted) return 'transient';
  let headStatus: number | null = null;
  try {
    const init: RequestInit = signal ? { method: 'HEAD', signal } : { method: 'HEAD' };
    const res = await fetchImpl(url, init);
    if (res.ok) return 'ok';
    headStatus = res.status;
    // Do not retry the same host with an Image GET when explicitly rate-limited, timed out, or server-errored
    if (res.status === 408 || res.status === 429 || res.status >= 500) return 'transient';
  } catch {
    if (signal?.aborted) return 'transient';
    // Fallback to image probe if HEAD is blocked by CORS or hit a transient network error
  }
  if (signal?.aborted) return 'transient';
  try {
    await probeImpl(url);
    return 'ok';
  } catch {
    if (signal?.aborted) return 'transient';
    // Only confirmed gone/invalid client responses count as expired; 403/405/network errors stay transient
    if (
      headStatus === 400 ||
      headStatus === 404 ||
      headStatus === 410 ||
      headStatus === 451
    ) {
      return 'expired';
    }
    return 'transient';
  }
}

export interface AccessoryLoadCheckResult {
  /** Accessories verified loadable right now (with mirror `src` applied when recovered). */
  readonly wearable: WornAccessory[];
  /** Keys confirmed permanently invalid or missing (404/410/disallowed URL) — safe to drop from persisted state. */
  readonly expiredKeys: string[];
  /** Keys skipped for this render due to transient 429/5xx/network failures — keep in persisted state. */
  readonly transientKeys: string[];
}

async function resolveReachableUrl(
  src: string,
  fetchImpl: typeof fetch,
  probeImpl: (url: string) => Promise<{ width: number; height: number }>,
  signal?: AbortSignal
): Promise<{ status: AccessoryReachability; src: string }> {
  if (src.startsWith('blob:')) return { status: 'ok', src };
  if (!isAllowedRemoteAccessoryUrl(src)) return { status: 'expired', src };
  if (signal?.aborted) return { status: 'transient', src };
  const primaryStatus = await checkAccessoryUrlReachability(src, fetchImpl, probeImpl, signal);
  if (primaryStatus === 'ok') {
    return { status: 'ok', src };
  }
  if (signal?.aborted) return { status: 'transient', src };
  const mirror = getAlternateGitHubAccessoryUrl(src);
  if (mirror) {
    const mirrorStatus = await checkAccessoryUrlReachability(mirror, fetchImpl, probeImpl, signal);
    if (mirrorStatus === 'ok') {
      return { status: 'ok', src: mirror };
    }
    if (primaryStatus === 'transient' || mirrorStatus === 'transient') {
      return { status: 'transient', src };
    }
    return { status: 'expired', src };
  }
  return { status: primaryStatus, src };
}

/**
 * Probes worn accessories and separates confirmed missing/invalid items (`expiredKeys`) from
 * transient CDN/rate-limit outages (`transientKeys`) so a temporary 429 on both CDNs never wipes
 * persisted worn accessories or flashes a false "expired" toast.
 */
export async function inspectLoadableAccessories(
  worn: readonly WornAccessory[],
  deps?: {
    fetchImpl?: typeof fetch;
    probeImpl?: (src: string) => Promise<{ width: number; height: number }>;
    signal?: AbortSignal;
  }
): Promise<AccessoryLoadCheckResult> {
  if (worn.length === 0) {
    return { wearable: [], expiredKeys: [], transientKeys: [] };
  }
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const probeImpl = deps?.probeImpl ?? probeImageDimensions;
  const signal = deps?.signal;
  const outcomes = await Promise.all(
    worn.map(async (item): Promise<{ status: AccessoryReachability; item: WornAccessory }> => {
      if (item.layers && item.layers.length > 0) {
        const layerResults = await Promise.all(
          item.layers.map((layer) => resolveReachableUrl(layer.src, fetchImpl, probeImpl, signal))
        );
        if (layerResults.some((r) => r.status === 'expired')) {
          return { status: 'expired', item };
        }
        if (layerResults.some((r) => r.status === 'transient')) {
          return { status: 'transient', item };
        }
        const updatedLayers = item.layers.map((layer, idx) =>
          layerResults[idx].src === layer.src ? layer : { ...layer, src: layerResults[idx].src }
        );
        const primarySrc = updatedLayers[0]?.src ?? item.src;
        return {
          status: 'ok',
          item: { ...item, src: primarySrc, layers: updatedLayers },
        };
      }
      const res = await resolveReachableUrl(item.src, fetchImpl, probeImpl, signal);
      if (res.status !== 'ok') return { status: res.status, item };
      return {
        status: 'ok',
        item: res.src === item.src ? item : { ...item, src: res.src },
      };
    })
  );

  const wearable: WornAccessory[] = [];
  const expiredKeys: string[] = [];
  const transientKeys: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.status === 'ok') {
      wearable.push(outcome.item);
    } else if (outcome.status === 'expired') {
      expiredKeys.push(outcome.item.key);
    } else {
      transientKeys.push(outcome.item.key);
    }
  }
  return { wearable, expiredKeys, transientKeys };
}

/** Filters out remote accessories whose PNG URL is currently unreachable so a broken repo never breaks Studio. */
export async function filterLoadableAccessories(
  worn: readonly WornAccessory[],
  deps?: {
    fetchImpl?: typeof fetch;
    probeImpl?: (src: string) => Promise<{ width: number; height: number }>;
    signal?: AbortSignal;
  }
): Promise<WornAccessory[]> {
  return (await inspectLoadableAccessories(worn, deps)).wearable;
}
