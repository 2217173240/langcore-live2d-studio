import { parseRigManifest } from 'banana-live2d-player';
import { parseCreator } from '../characters/creator.ts';
import {
  isRecord,
  parseExpressionSpec,
  parseExtraOutfitAccessoryIds,
  parsePropSpec,
  parseRenderConfig,
  parseTransformSpec,
  retargetSiblingTransforms,
} from '../characters/packSpecParsers.ts';
import type {
  CharacterExpressionSpec,
  CharacterId,
  CharacterLocalSource,
  CharacterPack,
  CharacterPackCopy,
  CharacterPropSpec,
  CharacterTransformSpec,
  PackLocale,
  ParsedRigManifest,
} from '../characters/types.ts';
import type { Live2DPartMeta } from '../types/live2d.ts';
import { resolvePartDownloadHref } from '../utils/optimizedPartSrc.ts';
import { PACKAGE_LIMITS } from './packageProtocol.ts';
import {
  extractLocalZipEntries,
  isRuntimeAssetPath,
  LOCAL_PACK_LIMITS,
  LocalPackLimitError,
  normalizeEntryPath,
  type LocalPackageFileEntry,
} from './localZipEntries.ts';

export type { LocalPackageFileEntry } from './localZipEntries.ts';

export interface LocalCharacterParseOptions {
  readonly sourceId: string;
  readonly label: string;
  readonly reservedIds?: ReadonlySet<string>;
  readonly createObjectUrl: (bytes: Uint8Array, mime: string) => string;
  readonly revokeObjectUrl?: (url: string) => void;
}

const MAX_LOCAL_CHARACTERS_PER_IMPORT = PACKAGE_LIMITS.maxCharactersPerRepo;
const SAFE_PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/i;
const OPTIONAL_LOCALES: readonly PackLocale[] = ['zh-TW', 'ja', 'ko'];

const LOCAL_SAFE_PART_PATH_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.(?:png|webp)$/i;

function resolveLocalPartSrc(rawSrc: string, localAssetUrls: ReadonlyMap<string, string>): string {
  const trimmed = rawSrc.trim();
  if (
    trimmed.includes('..') ||
    /[\\:?#%\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    throw new Error(`Unsafe local part path: "${rawSrc}"`);
  }
  if (trimmed.startsWith('/')) {
    throw new Error(`Absolute path not allowed in local rig: "${rawSrc}"`);
  }
  const stripped = trimmed.replace(/^(?:\.\/)+/, '');
  let rel = stripped;
  if (rel.startsWith('/')) {
    throw new Error(`Absolute path not allowed in local rig: "${rawSrc}"`);
  }
  const partsIdx = rel.lastIndexOf('/parts/');
  if (partsIdx >= 0) {
    rel = rel.slice(partsIdx + 1);
  }
  if (!LOCAL_SAFE_PART_PATH_RE.test(rel)) {
    throw new Error(`Invalid local part asset path: "${rawSrc}"`);
  }
  if (LOCAL_SAFE_PART_PATH_RE.test(stripped)) {
    const direct = localAssetUrls.get(stripped) ?? localAssetUrls.get(stripped.toLowerCase());
    if (direct) return direct;
  }
  const byRel = localAssetUrls.get(rel) ?? localAssetUrls.get(rel.toLowerCase());
  if (byRel) return byRel;
  const slashIdx = rel.lastIndexOf('/');
  const baseName = slashIdx >= 0 ? rel.slice(slashIdx + 1) : rel;
  const byName = localAssetUrls.get(baseName) ?? localAssetUrls.get(baseName.toLowerCase());
  if (byName) return byName;
  throw new Error(`Missing local part texture for "${rawSrc}"`);
}

/**
 * Rewrites part `src` paths in a raw rig.json object to client-side `blob:` URLs
 * before handing the payload to `banana-live2d-player`'s `parseRigManifest`.
 */
export function resolveLocalRigAssets(
  rawRig: unknown,
  localAssetUrls: ReadonlyMap<string, string>
): unknown {
  if (!isRecord(rawRig) || !Array.isArray(rawRig.parts)) return rawRig;
  const parts = rawRig.parts.map((entry) => {
    if (!isRecord(entry) || typeof entry.src !== 'string') return entry;
    return {
      ...entry,
      src: resolveLocalPartSrc(entry.src, localAssetUrls),
    };
  });
  return { ...rawRig, parts };
}

/** Undo local texture resolution for export without replacing edited part metadata. */
function restoreLocalRigPartSources(
  parts: readonly Live2DPartMeta[],
  { rigJson, assetUrls }: CharacterLocalSource
): Live2DPartMeta[] {
  const sources = new Map<string, string>();
  if (isRecord(rigJson) && Array.isArray(rigJson.parts)) {
    for (const part of rigJson.parts) {
      if (isRecord(part) && typeof part.id === 'string' && typeof part.src === 'string') {
        sources.set(part.id, part.src);
      }
    }
  }
  return parts.map((part) => {
    const src = sources.get(part.id);
    return src && resolveLocalPartSrc(src, assetUrls) === part.src ? { ...part, src } : part;
  });
}

/** The player expands keyed targets into dense arrays. Key zero is implicit in rig.json. */
function exportBlend(blend: ParsedRigManifest['blends'][number], deformerIds: readonly string[]) {
  const { id, param, keys, parts, deformers } = blend;
  if (blend.mirrorOf) return { id, mirrorOf: blend.mirrorOf };
  return {
    id, param, keys,
    parts: Object.fromEntries(parts.map(({ part, opacity, shapes, meshHash }) => {
      const targets: Record<string, unknown> = {};
      if (meshHash) targets.mesh = meshHash;
      for (let i = 1; i < keys.length; i++) {
        const shape = shapes?.[i];
        targets[i] = {
          opacity: opacity[i],
          ...(shape?.brushes.length ? { brushes: shape.brushes } : {}),
          ...shape?.offsets,
        };
      }
      return [part, targets];
    })),
    deformers: Object.fromEntries(deformers.map(({ deformer, keyforms }) => [
      deformerIds[deformer],
      Object.fromEntries(keyforms.forms.flatMap((form, i) => i && form ? [[i, form]] : [])),
    ])),
  };
}

export function prepareRigExport(
  pack: CharacterPack,
  manifest: ParsedRigManifest,
  base: ParsedRigManifest | null
) {
  const source = pack.localSource ? base : manifest;
  if (!source || (pack.localSource && source.packId !== pack.id)) return null;
  // Cache identity includes session URLs. The player recomputes it and capabilities on load.
  const { contentHash, capabilities, parts, glue, blends, physics, physicsFps, bust, head9Axis, ...rig } = source;
  const raw = pack.localSource?.rigJson;
  const authored = isRecord(raw) ? raw : undefined;
  const deformerIds = head9Axis?.deformers?.map(d => d.id) ?? [];
  const textures = pack.localSource
    ? restoreLocalRigPartSources(parts, pack.localSource)
    : parts.filter(p => !p.src.startsWith('blob:')).map(part => {
        const src = resolvePartDownloadHref(part.src);
        return src === part.src ? part : { ...part, src };
      });
  return {
    ...rig,
    parts: textures,
    bust: bust?.explicit === false ? undefined : bust,
    physics: physics && { chains: physics, fps: physicsFps ?? undefined },
    glue: glue?.map(({ within, mirrorOf, ...seam }) => {
      if (mirrorOf) return { id: seam.id, mirrorOf };
      return within ? { ...seam, within: [within.x, within.y, within.w, within.h] } : seam;
    }),
    // Retain authored control grids, mirrors and overrides when the local source is available.
    mirrorAxisX: authored?.mirrorAxisX,
    head9Axis: authored ? authored.head9Axis : head9Axis && { parallaxScale: head9Axis.parallaxScale },
    deformers: authored ? authored.deformers : head9Axis?.deformers?.map(
      ({ id, name, parent, parts, bounds, lattice, type, origin, keyforms }) => ({
        id, name, parent, parts, bounds, lattice, type, origin,
        keyforms: keyforms && {
          axes: keyforms.axes, keys: keyforms.keys, forms: keyforms.forms, interpolation: keyforms.interpolation,
        },
      })
    ),
    blends: authored?.blends ?? blends?.map(blend => exportBlend(blend, deformerIds)),
  };
}

function asNonEmptyString(v: unknown, field: string): string {
  if (typeof v !== 'string' || v.trim().length === 0) {
    throw new Error(`Invalid character pack field "${field}"`);
  }
  return v.trim();
}

function asOptionalString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function asSafeId(v: string, field: string): string {
  if (!SAFE_PACK_ID_RE.test(v)) {
    throw new Error(`Invalid character pack id "${v}" in "${field}"`);
  }
  return v.toLowerCase();
}

function parseCopy(raw: unknown, field: string): CharacterPackCopy {
  if (!isRecord(raw)) throw new Error(`Invalid i18n block "${field}"`);
  return {
    name: asNonEmptyString(raw.name, `${field}.name`),
    studioTitle: asNonEmptyString(raw.studioTitle, `${field}.studioTitle`),
    tagline: asNonEmptyString(raw.tagline, `${field}.tagline`),
    featureHint: asNonEmptyString(raw.featureHint, `${field}.featureHint`),
    keywords: asNonEmptyString(raw.keywords, `${field}.keywords`),
  };
}

function mimeForImagePath(path: string): string {
  return path.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/png';
}

function dirOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(0, idx) : '';
}

function joinDir(dir: string, rel: string): string {
  return dir ? `${dir}/${rel}` : rel;
}

function decodeUtf8Json(bytes: Uint8Array, label: string): unknown {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    throw new Error(`Invalid JSON in "${label}": ${err instanceof Error ? err.message : String(err)}`);
  }
}

function resolveLocalAvatarUrls(
  rawPack: Record<string, unknown>,
  assetUrls: ReadonlyMap<string, string>,
  fallbackAvatarUrls: readonly string[]
): string[] {
  const rawAvatar = isRecord(rawPack.avatar) ? rawPack.avatar : null;
  const rawCandidates = rawAvatar && Array.isArray(rawAvatar.candidates) ? rawAvatar.candidates : [];
  const resolved: string[] = [];

  for (const candidate of rawCandidates) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (
      !trimmed ||
      trimmed.startsWith('/') ||
      trimmed.includes('..') ||
      /[\\:?#%\u0000-\u001f\u007f]/.test(trimmed)
    ) {
      continue;
    }
    const stripped = trimmed.replace(/^(?:\.\/)+/, '');
    if (!stripped || stripped.startsWith('/')) continue;
    let url: string | undefined;
    if (LOCAL_SAFE_PART_PATH_RE.test(stripped)) {
      url = assetUrls.get(stripped) ?? assetUrls.get(stripped.toLowerCase());
    }
    if (!url) {
      const partsIdx = stripped.lastIndexOf('/parts/');
      if (partsIdx >= 0) {
        const rel = stripped.slice(partsIdx + 1);
        if (LOCAL_SAFE_PART_PATH_RE.test(rel)) {
          url = assetUrls.get(rel) ?? assetUrls.get(rel.toLowerCase());
        }
      }
    }
    if (url && !resolved.includes(url)) {
      resolved.push(url);
    }
  }

  return resolved.length > 0 ? resolved : [...fallbackAvatarUrls];
}

function parseLocalPackSpec(
  raw: unknown,
  sourcePath: string,
  packId: CharacterId,
  avatarUrls: readonly string[]
): Omit<CharacterPack, 'localSource'> {
  if (!isRecord(raw)) {
    throw new Error(`Invalid pack.json at "${sourcePath}": expected object`);
  }
  const schema = raw.schema;
  if (schema !== 1) {
    throw new Error(`Unsupported pack.json schema "${String(schema)}" at "${sourcePath}"`);
  }
  const order = typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : 900;
  const accentRaw = asOptionalString(raw.accent);
  const accent = accentRaw && /^#[0-9a-fA-F]{6}$/.test(accentRaw) ? accentRaw : '#0284C7';
  const license = asOptionalString(raw.license) ?? 'Local Private Asset';
  const collection = asOptionalString(raw.collection);

  const rawAvatar = isRecord(raw.avatar) ? raw.avatar : {};
  const badgeStyle = rawAvatar.badgeStyle === 'icon' ? 'icon' : 'portrait';
  const render = parseRenderConfig(raw.render, sourcePath);

  const props: CharacterPropSpec[] = Array.isArray(raw.props)
    ? raw.props.map((item, idx) => parsePropSpec(item, `${sourcePath}.props[${idx}]`))
    : [];
  const extraOutfitAccessoryIds =
    raw.extraOutfitAccessoryIds !== undefined
      ? parseExtraOutfitAccessoryIds(raw.extraOutfitAccessoryIds, `${sourcePath}.extraOutfitAccessoryIds`)
      : undefined;
  const transform: CharacterTransformSpec | undefined =
    raw.transform !== undefined ? parseTransformSpec(raw.transform, `${sourcePath}.transform`) : undefined;
  const expressions: CharacterExpressionSpec[] | undefined = Array.isArray(raw.expressions)
    ? raw.expressions.map((item, idx) => parseExpressionSpec(item, `${sourcePath}.expressions[${idx}]`))
    : undefined;

  if (!isRecord(raw.i18n)) {
    throw new Error(`Missing i18n map in ${sourcePath}`);
  }
  const i18n: Partial<Record<PackLocale, CharacterPackCopy>> & {
    'zh-CN': CharacterPackCopy;
    en: CharacterPackCopy;
  } = {
    'zh-CN': parseCopy(raw.i18n['zh-CN'], `${sourcePath}.i18n.zh-CN`),
    en: parseCopy(raw.i18n.en, `${sourcePath}.i18n.en`),
  };
  for (const loc of OPTIONAL_LOCALES) {
    if (raw.i18n[loc] !== undefined) {
      i18n[loc] = parseCopy(raw.i18n[loc], `${sourcePath}.i18n.${loc}`);
    }
  }

  return {
    schema: 1,
    creator: parseCreator(raw.creator),
    id: packId,
    order,
    ...(collection ? { collection } : {}),
    accent,
    assetBase: `local://${packId}`,
    rigUrl: `local://${packId}/rig.json`,
    avatar: {
      candidates: avatarUrls,
      badgeStyle,
    },
    render,
    props,
    ...(extraOutfitAccessoryIds && extraOutfitAccessoryIds.length > 0 ? { extraOutfitAccessoryIds } : {}),
    ...(transform ? { transform } : {}),
    ...(expressions && expressions.length > 0 ? { expressions } : {}),
    license,
    i18n,
  };
}

/**
 * Pure boundary parser for local character pack archives or folder selections.
 * Discovers every directory containing both `pack.json` and `rig.json`, validates both at the
 * boundary, allocates `blob:` URLs only for runtime textures/avatars, and guarantees zero URL
 * leaks on failure.
 */
export function parseLocalCharacterFiles(
  entries: readonly LocalPackageFileEntry[],
  opts: LocalCharacterParseOptions
): CharacterPack[] {
  const byPath = new Map<string, Uint8Array>();
  for (const entry of entries) {
    const norm = normalizeEntryPath(entry.path);
    if (!norm || !isRuntimeAssetPath(norm)) continue;
    if (entry.bytes.byteLength > LOCAL_PACK_LIMITS.fileBytes) continue;
    byPath.set(norm, entry.bytes);
  }

  // Discover candidate character directories containing pack.json + rig.json (or `rig` / `rigFile` from pack.json).
  const packPaths = Array.from(byPath.keys())
    .filter((p) => p === 'pack.json' || p.endsWith('/pack.json'))
    .sort();

  if (packPaths.length === 0) {
    throw new Error('No pack.json found in local character package');
  }

  // Only the nearest pack may claim a texture or register a filename alias for it.
  const imagesByDir = new Map<string, LocalPackageFileEntry[]>();
  for (const [path, bytes] of byPath) {
    if (!/\.(?:png|webp)$/i.test(path)) continue;
    let owner = dirOf(path);
    while (owner && !byPath.has(joinDir(owner, 'pack.json'))) owner = dirOf(owner);
    const images = imagesByDir.get(owner) ?? [];
    images.push({ path: owner ? path.slice(owner.length + 1) : path, bytes });
    imagesByDir.set(owner, images);
  }

  const allocatedAll: string[] = [];
  const revokeList = (urls: readonly string[]) => {
    if (!opts.revokeObjectUrl) return;
    for (const u of urls) {
      try {
        opts.revokeObjectUrl(u);
      } catch {
        // Ignore teardown revoke errors
      }
    }
  };

  const usedIds = new Set<string>(opts.reservedIds ?? []);
  const packs: CharacterPack[] = [];

  try {
    for (const packPath of packPaths) {
      if (packs.length >= MAX_LOCAL_CHARACTERS_PER_IMPORT) break;
      const baseDir = dirOf(packPath);
      const rawPack = decodeUtf8Json(byPath.get(packPath)!, packPath);
      if (!isRecord(rawPack)) {
        throw new Error(`Invalid pack.json at "${packPath}"`);
      }

      const rawId = asSafeId(asNonEmptyString(rawPack.id, 'id'), `${packPath}:id`);
      const rigFile = asOptionalString(rawPack.rig) ?? asOptionalString(rawPack.rigFile) ?? 'rig.json';
      const rigPath = joinDir(baseDir, rigFile.replace(/^\.\//, ''));
      const rigBytes = byPath.get(rigPath);
      if (!rigBytes) continue;

      const rawRig = decodeUtf8Json(rigBytes, rigPath);
      let rawPackId = rawId;
      if (usedIds.has(rawPackId)) {
        rawPackId = `local:${rawId}`;
        let suffix = 2;
        while (usedIds.has(rawPackId)) {
          rawPackId = `local:${rawId}-${suffix++}`;
        }
      }
      usedIds.add(rawPackId);
      const packId = rawPackId as CharacterId;

      const packAllocated: string[] = [];
      const assetUrls = new Map<string, string>();
      const avatarUrls: string[] = [];

      for (const { path: rel, bytes } of imagesByDir.get(baseDir) ?? []) {
        const blobUrl = opts.createObjectUrl(bytes, mimeForImagePath(rel));
        packAllocated.push(blobUrl);
        allocatedAll.push(blobUrl);

        const relLower = rel.toLowerCase();
        if (relLower === 'avatar.png' || relLower === 'avatar.webp') {
          avatarUrls.push(blobUrl);
        }
        assetUrls.set(rel, blobUrl);
        assetUrls.set(rel.toLowerCase(), blobUrl);
        const slashIdx = rel.lastIndexOf('/');
        if (slashIdx >= 0) {
          const baseName = rel.slice(slashIdx + 1);
          if (!assetUrls.has(baseName)) {
            assetUrls.set(baseName, blobUrl);
            assetUrls.set(baseName.toLowerCase(), blobUrl);
          }
        }
      }

      // Eager boundary validation of rig.json against local asset map so broken archives fail fast.
      parseRigManifest(resolveLocalRigAssets(rawRig, assetUrls), packId, {
        maxParts: PACKAGE_LIMITS.maxRemoteRigParts,
        maxCanvasDim: PACKAGE_LIMITS.maxRemoteCanvasDim,
      });

      const resolvedAvatarUrls = resolveLocalAvatarUrls(rawPack, assetUrls, avatarUrls);
      const basePack = parseLocalPackSpec(rawPack, packPath, packId, resolvedAvatarUrls);
      packs.push({
        ...basePack,
        localSource: {
          sourceId: `${opts.sourceId}:${packId}`,
          label: opts.label,
          rigJson: rawRig,
          declared: {
            id: asNonEmptyString(rawPack.id, 'id'),
            transformTarget: basePack.transform?.target,
          },
          assetUrls,
          revoke: () => revokeList(packAllocated),
        },
      });
    }

    if (packs.length === 0) {
      throw new Error('Found pack.json but no matching rig.json in local character package');
    }

    return retargetSiblingTransforms(packs);
  } catch (err) {
    revokeList(allocatedAll);
    throw err;
  }
}

export function browserCreateObjectUrl(bytes: Uint8Array, mime: string): string {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return URL.createObjectURL(new Blob([copy], { type: mime }));
}

function browserRevokeObjectUrl(url: string): void {
  URL.revokeObjectURL(url);
}

interface LocalZipWorkerReply {
  readonly entries?: LocalPackageFileEntry[];
  readonly limit?: { kind: LocalPackLimitError['kind']; limit: number; path?: string };
  readonly message?: string;
}

/** Inflates the archive in a dedicated worker so a hostile ZIP cannot block the page. */
function extractLocalZipEntriesInWorker(file: Blob): Promise<LocalPackageFileEntry[]> {
  let worker: Worker;
  try {
    worker = new Worker(new URL('./localZipWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return extractLocalZipEntries(file);
  }
  return new Promise<LocalPackageFileEntry[]>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<LocalZipWorkerReply>) => {
      const { entries, limit, message } = e.data ?? {};
      if (entries) resolve(entries);
      else if (limit) reject(new LocalPackLimitError(limit.kind, limit.limit, limit.path));
      else reject(new Error(message ?? 'Failed to read local character ZIP'));
    };
    worker.onerror = (e) => {
      e.preventDefault();
      reject(new Error(e.message || 'Failed to read local character ZIP'));
    };
    worker.onmessageerror = () => {
      reject(new Error('Failed to decode local character ZIP worker response'));
    };
    worker.postMessage(file);
  }).finally(() => worker.terminate());
}

/**
 * Loads one or more character packs from a local `.zip` file completely client-side (zero upload).
 * Only runtime files (`.json` / `.png` / `.webp`) are inflated, off the main thread, under
 * `LOCAL_PACK_LIMITS`; non-runtime files (e.g. `.psd`, `.mp4`, `__MACOSX`) are skipped.
 */
export async function loadLocalCharacterZip(
  file: Blob & { name?: string },
  reservedIds?: ReadonlySet<string>
): Promise<CharacterPack[]> {
  const entries =
    typeof Worker === 'undefined'
      ? await extractLocalZipEntries(file)
      : await extractLocalZipEntriesInWorker(file);
  const label = file.name || 'local-character.zip';
  return parseLocalCharacterFiles(entries, {
    sourceId: `zip:${label}:${Date.now()}`,
    label,
    reservedIds,
    createObjectUrl: browserCreateObjectUrl,
    revokeObjectUrl: browserRevokeObjectUrl,
  });
}

/**
 * Loads one or more character packs from a local folder (`<input webkitdirectory>` or file list)
 * completely client-side (zero upload).
 */
export async function loadLocalCharacterFolder(
  files: FileList | readonly File[],
  reservedIds?: ReadonlySet<string>
): Promise<CharacterPack[]> {
  const picked: { path: string; file: File }[] = [];
  let totalBytes = 0;
  let label = 'local-folder';
  for (const f of Array.from(files)) {
    const relPath = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    if (label === 'local-folder' && relPath.includes('/')) {
      label = relPath.split('/')[0] || label;
    }
    const norm = normalizeEntryPath(relPath);
    if (!norm || !isRuntimeAssetPath(norm)) continue;
    if (f.size > LOCAL_PACK_LIMITS.fileBytes) continue;
    if (picked.length >= LOCAL_PACK_LIMITS.entries) {
      throw new LocalPackLimitError('entries', LOCAL_PACK_LIMITS.entries);
    }
    totalBytes += f.size;
    if (totalBytes > LOCAL_PACK_LIMITS.totalBytes) {
      throw new LocalPackLimitError('totalBytes', LOCAL_PACK_LIMITS.totalBytes);
    }
    picked.push({ path: norm, file: f });
  }
  const entries: LocalPackageFileEntry[] = [];
  for (const { path, file } of picked) {
    entries.push({ path, bytes: new Uint8Array(await file.arrayBuffer()) });
  }
  return parseLocalCharacterFiles(entries, {
    sourceId: `folder:${label}:${Date.now()}`,
    label,
    reservedIds,
    createObjectUrl: browserCreateObjectUrl,
    revokeObjectUrl: browserRevokeObjectUrl,
  });
}
