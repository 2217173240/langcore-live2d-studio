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

/**
 * Fetches `rig.json`, parses it, optionally augments/transforms it, and uploads it into a renderer,
 * retrying the paired fallback CDN origin if either the manifest fetch or texture loading fails.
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
  let lastError: unknown = new Error('No rig load sources available');

  for (let i = 0; i < sources.length; i++) {
    if (isAborted()) return null;
    const source = sources[i];
    try {
      let rawJson: unknown;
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
      if (isAborted()) return null;

      const baseData = parseRigManifest(rawJson, pack.id, source.parseOptions);
      const manifest = prepareManifest
        ? await prepareManifest(baseData)
        : (baseData as TManifest);
      if (isAborted()) return null;

      await loadIntoRenderer(manifest);
      if (isAborted()) return null;

      return { baseData, manifest };
    } catch (err) {
      if (isAborted()) return null;
      lastError = err;
    }
  }

  throw lastError;
}
