import { PACKAGE_LIMITS } from '../packages/packageProtocol.ts';
import { parseRigManifest, type ParseRigOptions } from './parseRig.ts';
import type { CharacterPack, ParsedRigManifest } from './types.ts';

export interface RigLoadAttemptSource {
  readonly rigUrl: string;
  readonly parseOptions?: ParseRigOptions;
  readonly fetchCache?: RequestCache;
}

/**
 * Builds the ordered list of origin-coherent `(rigUrl, parseOptions)` sources for loading a
 * character pack. For remote GitHub packs, primary and fallback each pair `rig.json` with
 * part textures from the same CDN origin so a fallback never mixes manifests and PNGs across CDNs.
 */
export function buildRigLoadSources(pack: CharacterPack): RigLoadAttemptSource[] {
  const remote = pack.remoteSource;
  if (!remote) {
    return [{ rigUrl: pack.rigUrl }];
  }
  const isFloating = Boolean(remote.isFloatingRef);
  const fetchCache: RequestCache | undefined = isFloating ? 'no-cache' : undefined;
  const sources: RigLoadAttemptSource[] = [
    {
      rigUrl: pack.rigUrl,
      fetchCache,
      parseOptions: {
        assetBaseUrl: remote.assetBaseUrl,
        maxParts: PACKAGE_LIMITS.maxRemoteRigParts,
        maxCanvasDim: PACKAGE_LIMITS.maxRemoteCanvasDim,
        cacheTagByRigHash: isFloating,
      },
    },
  ];
  const fallbackRigUrl = remote.fallbackRigUrl ?? pack.rigUrl;
  const hasDistinctFallback =
    Boolean(remote.fallbackAssetBaseUrl) &&
    (remote.fallbackAssetBaseUrl !== remote.assetBaseUrl || fallbackRigUrl !== pack.rigUrl);
  if (hasDistinctFallback && remote.fallbackAssetBaseUrl) {
    sources.push({
      rigUrl: fallbackRigUrl,
      fetchCache,
      parseOptions: {
        assetBaseUrl: remote.fallbackAssetBaseUrl,
        maxParts: PACKAGE_LIMITS.maxRemoteRigParts,
        maxCanvasDim: PACKAGE_LIMITS.maxRemoteCanvasDim,
        cacheTagByRigHash: isFloating,
      },
    });
  }
  return sources;
}

function formatErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isDeterministicRendererError(err: unknown): boolean {
  return err instanceof Error && /Mesh exceeds the WebGL index limit/i.test(err.message);
}

/**
 * Fetches `rig.json`, parses it, optionally augments/transforms it, and uploads it into a renderer,
 * retrying the paired fallback CDN origin only on fetch/decode or texture load failures.
 * Deterministic `parseRigManifest` / `prepareManifest` / mesh-limit errors are rethrown immediately
 * so invalid manifests never silently fall back to an older cached CDN snapshot or have their
 * error overwritten by a fallback network error.
 */
export async function loadCharacterRigWithFallback<
  TManifest extends ParsedRigManifest = ParsedRigManifest,
>(opts: {
  pack: CharacterPack;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  prepareManifest?: (baseData: ParsedRigManifest) => Promise<TManifest> | TManifest;
  loadIntoRenderer: (manifest: TManifest) => Promise<void>;
  shouldAbort?: () => boolean;
}): Promise<{ baseData: ParsedRigManifest; manifest: TManifest } | null> {
  const { pack, signal, fetchImpl = fetch, prepareManifest, loadIntoRenderer, shouldAbort } = opts;
  const isAborted = () => Boolean(signal?.aborted || shouldAbort?.());
  const sources = buildRigLoadSources(pack);
  let lastRawJson: { url: string; json: unknown } | null = null;
  const errors: unknown[] = [];

  for (let i = 0; i < sources.length; i++) {
    if (isAborted()) return null;
    const source = sources[i];

    // 1. Fetch & decode JSON (recoverable across CDN origins)
    let rawJson: unknown;
    try {
      if (lastRawJson && lastRawJson.url === source.rigUrl) {
        rawJson = lastRawJson.json;
      } else {
        const init: RequestInit = {};
        if (signal) init.signal = signal;
        if (source.fetchCache) init.cache = source.fetchCache;
        const res = await fetchImpl(source.rigUrl, init);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        rawJson = (await res.json()) as unknown;
        lastRawJson = { url: source.rigUrl, json: rawJson };
      }
    } catch (err) {
      if (isAborted()) return null;
      errors.push(err);
      continue;
    }
    if (isAborted()) return null;

    // 2. Deterministic rig parsing & validation — throw immediately without switching CDNs
    const baseData = parseRigManifest(rawJson, pack.id, source.parseOptions);
    let manifest: TManifest;
    try {
      manifest = prepareManifest
        ? await prepareManifest(baseData)
        : (baseData as TManifest);
    } catch (err) {
      if (isAborted()) return null;
      throw err;
    }
    if (isAborted()) return null;

    // 3. Texture loading & WebGL upload (recoverable across CDN origins)
    try {
      await loadIntoRenderer(manifest);
    } catch (err) {
      if (isAborted()) return null;
      if (isDeterministicRendererError(err)) throw err;
      errors.push(err);
      continue;
    }
    if (isAborted()) return null;

    return { baseData, manifest };
  }

  if (errors.length === 0) {
    throw new Error('No rig load sources available');
  }
  if (errors.length === 1) {
    throw errors[0];
  }
  const primaryMsg = formatErrorMessage(errors[0]);
  const fallbackMsg = formatErrorMessage(errors[errors.length - 1]);
  if (fallbackMsg === primaryMsg) {
    throw errors[0];
  }
  throw new Error(`${primaryMsg} (fallback failed: ${fallbackMsg})`);
}
