import { parseCreator } from './creator';
import { PARAM_DEFINITIONS, type ParamValues } from '../types/live2d';
import type {
  CharacterExpressionSpec,
  CharacterId,
  CharacterPack,
  CharacterPackCopy,
  CharacterPropSpec,
  CharacterTransformSpec,
  PackLocale,
  PropAttachAnchor,
} from './types';

const VALID_PARAM_IDS = new Set<string>(PARAM_DEFINITIONS.map((d) => d.id));

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asNonEmptyString(v: unknown, field: string): string {
  if (typeof v !== 'string' || v.trim().length === 0) {
    throw new Error(`Invalid character pack field "${field}"`);
  }
  return v;
}

function asNumber(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`Invalid character pack numeric field "${field}"`);
  }
  return v;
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

const VALID_PROP_ANCHORS = new Set<PropAttachAnchor>([
  'head',
  'head_float',
  'hand_R',
  'hand_L',
  'shoulder_R',
  'shoulder_L',
]);

function parseKeywords(raw: unknown, fallback: string): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    const tokens = raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    if (tokens.length > 0) return tokens.join(' ');
  }
  return fallback;
}

function parsePropSpec(raw: unknown, field: string): CharacterPropSpec {
  if (!isRecord(raw)) throw new Error(`Invalid prop spec "${field}"`);
  const id = asNonEmptyString(raw.id, `${field}.id`);
  const icon = asNonEmptyString(raw.icon, `${field}.icon`);
  const attachRaw = asNonEmptyString(raw.attach, `${field}.attach`) as PropAttachAnchor;
  if (!VALID_PROP_ANCHORS.has(attachRaw)) {
    throw new Error(`Invalid prop attach "${attachRaw}" in ${field}`);
  }
  if (!isRecord(raw.label)) throw new Error(`Missing prop label in ${field}`);
  const label: Partial<Record<PackLocale, string>> & { 'zh-CN': string; en: string } = {
    'zh-CN': asNonEmptyString(raw.label['zh-CN'], `${field}.label.zh-CN`),
    en: asNonEmptyString(raw.label.en, `${field}.label.en`),
  };
  for (const loc of ['zh-TW', 'ja', 'ko'] as const) {
    if (typeof raw.label[loc] === 'string' && raw.label[loc].trim().length > 0) {
      label[loc] = raw.label[loc];
    }
  }
  const keywords = parseKeywords(raw.keywords, id);
  let hidesParts: string[] | undefined;
  if (raw.hidesParts !== undefined) {
    if (!Array.isArray(raw.hidesParts)) {
      throw new Error(`Invalid prop hidesParts in ${field}: expected string array`);
    }
    hidesParts = raw.hidesParts.map((s, idx) => asNonEmptyString(s, `${field}.hidesParts[${idx}]`));
  }
  return {
    id,
    icon,
    attach: attachRaw,
    label,
    keywords,
    ...(hidesParts && hidesParts.length > 0 ? { hidesParts } : {}),
  };
}

function parseTransformSpec(raw: unknown, field: string): CharacterTransformSpec {
  if (!isRecord(raw)) throw new Error(`Invalid transform spec "${field}"`);
  const rawTarget = raw.target !== undefined ? raw.target : raw.targetId;
  const target = asNonEmptyString(rawTarget, `${field}.target`);
  const icon = typeof raw.icon === 'string' && raw.icon.trim() ? raw.icon : '✨';
  if (!isRecord(raw.label)) throw new Error(`Missing transform label in ${field}`);
  const label: Partial<Record<PackLocale, string>> & { 'zh-CN': string; en: string } = {
    'zh-CN': asNonEmptyString(raw.label['zh-CN'], `${field}.label.zh-CN`),
    en: asNonEmptyString(raw.label.en, `${field}.label.en`),
  };
  for (const loc of ['zh-TW', 'ja', 'ko'] as const) {
    if (typeof raw.label[loc] === 'string' && raw.label[loc].trim().length > 0) {
      label[loc] = raw.label[loc];
    }
  }
  const keywords = parseKeywords(raw.keywords, target);
  const accent = typeof raw.accent === 'string' && raw.accent.trim() ? raw.accent.trim() : undefined;
  const flashColor =
    typeof raw.flashColor === 'string' && raw.flashColor.trim() ? raw.flashColor.trim() : undefined;
  return {
    target,
    icon,
    label,
    keywords,
    ...(accent ? { accent } : {}),
    ...(flashColor ? { flashColor } : {}),
  };
}

function parseExpressionSpec(raw: unknown, field: string): CharacterExpressionSpec {
  if (!isRecord(raw)) throw new Error(`Invalid expression spec "${field}"`);
  const id = asNonEmptyString(raw.id, `${field}.id`);
  const name = asNonEmptyString(raw.name, `${field}.name`);
  const nameZh = typeof raw.nameZh === 'string' && raw.nameZh.trim() ? raw.nameZh : name;
  const accent = typeof raw.accent === 'string' && raw.accent.trim() ? raw.accent.trim() : '#EC4899';
  const description = typeof raw.description === 'string' ? raw.description : nameZh;
  const params: Partial<ParamValues> = {};
  if (raw.params !== undefined) {
    if (!isRecord(raw.params)) {
      throw new Error(`Invalid expression params in ${field}`);
    }
    for (const [k, v] of Object.entries(raw.params)) {
      if (!VALID_PARAM_IDS.has(k)) {
        throw new Error(`Unknown ParamId "${k}" in ${field}.params`);
      }
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new Error(`Invalid numeric param "${k}" in ${field}.params`);
      }
      (params as Record<string, number>)[k] = v;
    }
  }
  let partVisibility: Record<string, boolean> | undefined;
  if (raw.partVisibility !== undefined) {
    if (!isRecord(raw.partVisibility)) {
      throw new Error(`Invalid expression partVisibility in ${field}`);
    }
    partVisibility = {};
    for (const [k, v] of Object.entries(raw.partVisibility)) {
      if (typeof v !== 'boolean') {
        throw new Error(`Invalid boolean partVisibility "${k}" in ${field}`);
      }
      partVisibility[k] = v;
    }
  }
  const keywords = raw.keywords !== undefined ? parseKeywords(raw.keywords, '') : undefined;
  return {
    id,
    name,
    nameZh,
    accent,
    description,
    params,
    ...(partVisibility && Object.keys(partVisibility).length > 0 ? { partVisibility } : {}),
    ...(keywords && keywords.length > 0 ? { keywords } : {}),
  };
}

function parseCharacterPack(raw: unknown, sourcePath: string): CharacterPack {
  if (!isRecord(raw)) {
    throw new Error(`Character pack ${sourcePath} must export an object`);
  }
  if (raw.schema !== 1) {
    throw new Error(`Unsupported character pack schema in ${sourcePath}`);
  }
  const id = asNonEmptyString(raw.id, `${sourcePath}.id`) as CharacterId;
  const order = asNumber(raw.order, `${sourcePath}.order`);
  const accent = asNonEmptyString(raw.accent, `${sourcePath}.accent`);
  const assetBase = asNonEmptyString(raw.assetBase, `${sourcePath}.assetBase`).replace(/\/+$/, '');
  const rigFile = typeof raw.rig === 'string' && raw.rig.length > 0 ? raw.rig : 'rig.json';
  const license = typeof raw.license === 'string' ? raw.license : 'All Rights Reserved';
  let collection: string | undefined;
  if (raw.collection !== undefined) {
    if (typeof raw.collection !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(raw.collection)) {
      throw new Error(`Invalid collection in ${sourcePath}`);
    }
    collection = raw.collection;
  }

  if (!isRecord(raw.avatar) || !Array.isArray(raw.avatar.candidates) || raw.avatar.candidates.length === 0) {
    throw new Error(`Invalid avatar config in ${sourcePath}`);
  }
  const candidates = raw.avatar.candidates.map((c, i) => {
    const rel = asNonEmptyString(c, `${sourcePath}.avatar.candidates[${i}]`);
    return rel.startsWith('./') || rel.startsWith('/') ? rel : `${assetBase}/${rel}`;
  });
  const badgeStyle = raw.avatar.badgeStyle === 'icon' ? 'icon' : 'portrait';

  if (!isRecord(raw.render) || !isRecord(raw.render.bangsShadow)) {
    throw new Error(`Invalid render.bangsShadow config in ${sourcePath}`);
  }
  const bangsShadow = {
    alpha: asNumber(raw.render.bangsShadow.alpha, `${sourcePath}.render.bangsShadow.alpha`),
    offsetY: asNumber(raw.render.bangsShadow.offsetY, `${sourcePath}.render.bangsShadow.offsetY`),
  };
  let eyeGaze: CharacterPack['render']['eyeGaze'];
  if (raw.render.eyeGaze !== undefined) {
    if (!isRecord(raw.render.eyeGaze)) {
      throw new Error(`Invalid render.eyeGaze config in ${sourcePath}`);
    }
    const gaze = raw.render.eyeGaze;
    eyeGaze = {
      irisX: asNumber(gaze.irisX, `${sourcePath}.render.eyeGaze.irisX`),
      irisUpY: asNumber(gaze.irisUpY, `${sourcePath}.render.eyeGaze.irisUpY`),
      irisDownY: asNumber(gaze.irisDownY, `${sourcePath}.render.eyeGaze.irisDownY`),
      pupilX: asNumber(gaze.pupilX, `${sourcePath}.render.eyeGaze.pupilX`),
      pupilUpY: asNumber(gaze.pupilUpY, `${sourcePath}.render.eyeGaze.pupilUpY`),
      pupilDownY: asNumber(gaze.pupilDownY, `${sourcePath}.render.eyeGaze.pupilDownY`),
      highlightMainX: asNumber(gaze.highlightMainX, `${sourcePath}.render.eyeGaze.highlightMainX`),
      highlightMainY: asNumber(gaze.highlightMainY, `${sourcePath}.render.eyeGaze.highlightMainY`),
      highlightSubX: asNumber(gaze.highlightSubX, `${sourcePath}.render.eyeGaze.highlightSubX`),
      highlightSubY: asNumber(gaze.highlightSubY, `${sourcePath}.render.eyeGaze.highlightSubY`),
    };
  }

  const collarTop =
    raw.render.collarTop === undefined
      ? undefined
      : asNumber(raw.render.collarTop, `${sourcePath}.render.collarTop`);
  const lashBend = raw.render.lashBend === true;
  const mouthLine = raw.render.mouthLine === true;
  if (collarTop !== undefined && !(collarTop > 0 && collarTop < 1)) {
    throw new Error(`Invalid render.collarTop in ${sourcePath}: expected a canvas fraction between 0 and 1`);
  }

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
  for (const loc of ['zh-TW', 'ja', 'ko'] as const) {
    if (raw.i18n[loc] !== undefined) {
      i18n[loc] = parseCopy(raw.i18n[loc], `${sourcePath}.i18n.${loc}`);
    }
  }

  const props: CharacterPropSpec[] = Array.isArray(raw.props)
    ? raw.props.map((item, idx) => parsePropSpec(item, `${sourcePath}.props[${idx}]`))
    : [];
  const transform =
    raw.transform !== undefined
      ? parseTransformSpec(raw.transform, `${sourcePath}.transform`)
      : undefined;
  const expressions: CharacterExpressionSpec[] | undefined =
    raw.expressions !== undefined
      ? (() => {
          if (!Array.isArray(raw.expressions)) {
            throw new Error(`Invalid expressions list in ${sourcePath}`);
          }
          const seenIds = new Set<string>();
          return raw.expressions.map((item, idx) => {
            const spec = parseExpressionSpec(item, `${sourcePath}.expressions[${idx}]`);
            if (seenIds.has(spec.id)) {
              throw new Error(`Duplicate expression id "${spec.id}" in ${sourcePath}`);
            }
            seenIds.add(spec.id);
            return spec;
          });
        })()
      : undefined;

  return {
    schema: 1,
    creator: parseCreator(raw.creator),
    id,
    order,
    disabled: raw.disabled === true,
    collection,
    accent,
    assetBase,
    rigUrl: `${assetBase}/${rigFile}`,
    avatar: { candidates, badgeStyle },
    render: {
      bangsShadow,
      eyeGaze,
      ...(collarTop !== undefined ? { collarTop } : {}),
      ...(lashBend ? { lashBend } : {}),
      ...(mouthLine ? { mouthLine } : {}),
    },
    props,
    ...(transform ? { transform } : {}),
    ...(expressions && expressions.length > 0 ? { expressions } : {}),
    license,
    i18n,
  };
}

const rawPackModules = import.meta.glob('./*/pack.json', {
  eager: true,
  import: 'default',
});

const parsedPacks: CharacterPack[] = Object.entries(rawPackModules)
  .map(([path, mod]) => parseCharacterPack(mod, path))
  .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

if (parsedPacks.length === 0) {
  throw new Error('No character packs found under src/characters/*/pack.json');
}

/** Vite inlines this at build time. Unset / any value other than true|1 hides Dafeiyu. */
function envFlagEnabled(value: string | boolean | undefined): boolean {
  return value === true || value === 'true' || value === '1';
}

function isPackEnabled(pack: CharacterPack): boolean {
  if (pack.disabled) return false;
  if (pack.id === 'dafeiyu') {
    return envFlagEnabled(import.meta.env.VITE_SHOW_DAFEIYU);
  }
  return true;
}

const visiblePacks = parsedPacks.filter(isPackEnabled);
if (visiblePacks.length === 0) {
  throw new Error('All character packs are disabled by environment flags');
}

const packById = new Map<CharacterId, CharacterPack>();
for (const pack of visiblePacks) {
  if (packById.has(pack.id)) {
    throw new Error(`Duplicate character pack id "${pack.id}"`);
  }
  packById.set(pack.id, pack);
}

const remotePackById = new Map<CharacterId, CharacterPack>();
const registryListeners = new Set<() => void>();
let cachedAllPacks: readonly CharacterPack[] = visiblePacks;

function rebuildAllPacksCache(): void {
  const remotes = Array.from(remotePackById.values()).sort(
    (a, b) => a.order - b.order || a.id.localeCompare(b.id)
  );
  cachedAllPacks = [...visiblePacks, ...remotes];
  for (const listener of registryListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors so registry stays consistent
    }
  }
}

export const CHARACTER_PACKS: readonly CharacterPack[] = visiblePacks;
export const DEFAULT_CHARACTER_ID: CharacterId = visiblePacks[0].id;

export function getAllCharacterPacks(): readonly CharacterPack[] {
  return cachedAllPacks;
}

export function registerRemoteCharacterPacks(packs: readonly CharacterPack[]): void {
  let changed = false;
  for (const pack of packs) {
    if (packById.has(pack.id)) continue; // Never shadow built-in character packs
    remotePackById.set(pack.id, pack);
    changed = true;
  }
  if (changed) rebuildAllPacksCache();
}

export function unregisterRemoteCharacterPacks(repoSpec: string): void {
  let changed = false;
  for (const [id, pack] of remotePackById.entries()) {
    if (pack.remoteSource?.repoSpec === repoSpec) {
      remotePackById.delete(id);
      changed = true;
    }
  }
  if (changed) rebuildAllPacksCache();
}

export function subscribeCharacterPacks(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

export function findCharacterPack(rawId: string | undefined): CharacterPack | undefined {
  if (!rawId) return undefined;
  return packById.get(rawId as CharacterId) ?? remotePackById.get(rawId as CharacterId);
}

export function getCharacterPack(id: CharacterId): CharacterPack {
  const found = packById.get(id) ?? remotePackById.get(id);
  if (!found) {
    throw new Error(`Unknown character pack id: ${id}`);
  }
  return found;
}

export function getNextCharacterId(current: CharacterId): CharacterId {
  const all = cachedAllPacks;
  const idx = all.findIndex((p) => p.id === current);
  return all[(idx + 1) % all.length].id;
}

export function resolvePackCopy(pack: CharacterPack, locale: PackLocale): CharacterPackCopy {
  return pack.i18n[locale] ?? pack.i18n.en ?? pack.i18n['zh-CN'];
}

export function resolvePropLabel(prop: CharacterPropSpec, locale: PackLocale): string {
  return prop.label[locale] ?? prop.label.en ?? prop.label['zh-CN'];
}

export function resolveTransformLabel(
  transform: CharacterTransformSpec,
  locale: PackLocale
): string {
  return transform.label[locale] ?? transform.label.en ?? transform.label['zh-CN'];
}
