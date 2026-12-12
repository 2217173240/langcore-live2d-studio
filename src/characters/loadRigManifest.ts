import { PACKAGE_LIMITS } from '../packages/packageProtocol.ts';
import { parseRigManifest } from './parseRig.ts';
import type { CharacterPack, ParsedRigManifest } from './types';

interface LoadedRig {
  manifest: ParsedRigManifest;
  fallback?: () => ParsedRigManifest;
}

async function fetchRig(pack: CharacterPack, url: string, signal?: AbortSignal): Promise<LoadedRig> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const raw: unknown = await response.json();
  const remote = pack.remoteSource;
  if (!remote) return { manifest: parseRigManifest(raw, pack.id) };
  const parse = (assetBaseUrl: string) => parseRigManifest(raw, pack.id, {
    assetBaseUrl,
    maxParts: PACKAGE_LIMITS.maxRemoteRigParts,
    maxCanvasDim: PACKAGE_LIMITS.maxRemoteCanvasDim,
  });
  const fallback = remote.fallbackAssetBaseUrl;
  return { manifest: parse(remote.assetBaseUrl), fallback: fallback ? () => parse(fallback) : undefined };
}

// Parsed manifests are plain trees. Each renderer owns its editable copy of part state.
function freezeRig<T>(value: T): T {
  if (value && typeof value === 'object') {
    if (Array.isArray(value)) value.forEach(freezeRig);
    else for (const key in value) freezeRig(value[key]);
    Object.freeze(value);
  }
  return value;
}

interface Read {
  controller: AbortController;
  result: Promise<LoadedRig>;
  readers: number;
  loaded?: LoadedRig;
}

// Registry identity keeps each packaged revision separate. Never retain remote or development files.
const packaged = new WeakMap<CharacterPack, Read>();

export async function loadRigManifest(pack: CharacterPack, signal?: AbortSignal, url = pack.rigUrl): Promise<LoadedRig> {
  signal?.throwIfAborted();
  if (pack.remoteSource || import.meta.hot || url !== pack.rigUrl) return fetchRig(pack, url, signal);

  let read = packaged.get(pack);
  if (read?.loaded) return read.loaded;
  if (!read) {
    const controller = new AbortController();
    const result = fetchRig(pack, url, controller.signal).then(freezeRig);
    read = { controller, result, readers: 0 };
    packaged.set(pack, read);
  }

  read.readers++;
  let abort: (() => void) | undefined;
  try {
    const { result } = read;
    const data = signal ? await new Promise<LoadedRig>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      result.then(resolve, reject);
    }) : await result;
    signal?.throwIfAborted();
    return read.loaded = data;
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    if (!--read.readers && !read.loaded) {
      packaged.delete(pack);
      read.controller.abort();
    }
  }
}
