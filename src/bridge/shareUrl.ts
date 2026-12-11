import type { CharacterId } from '../characters/types.ts';
import type { RenderOptions, TrackingMode } from '../types/live2d.ts';

export interface StudioShareUrlInput {
  baseHref: string;
  characterId: CharacterId;
  trackingMode: TrackingMode;
  zoom: number;
  panX: number;
  panY: number;
  backgroundStyle: RenderOptions['backgroundStyle'];
  encodedCast?: string | null;
  loadedPackageSpecs?: readonly string[];
  activeAccessoryRepo?: string | null;
  holoCardOpen?: boolean;
}

/**
 * Builds the Studio share URL from the current stage, cast, package, and showcase state.
 * Strips existing query parameters and hash fragments so stale URL state never leaks forward.
 */
export function buildStudioShareUrl(input: StudioShareUrlInput): string {
  const url = new URL(input.baseHref);
  url.search = '';
  url.hash = '';
  url.searchParams.set('char', input.characterId);
  url.searchParams.set('mode', input.trackingMode);
  url.searchParams.set('zoom', input.zoom.toFixed(2));
  url.searchParams.set('panX', input.panX.toFixed(2));
  url.searchParams.set('panY', input.panY.toFixed(2));
  if (input.backgroundStyle !== 'studio' && input.backgroundStyle !== 'image') {
    url.searchParams.set('bg', input.backgroundStyle);
  }
  if (input.encodedCast) {
    url.searchParams.set('cast', input.encodedCast);
  }

  const packageSpecs: string[] = [];
  if (input.loadedPackageSpecs) {
    for (const rawSpec of input.loadedPackageSpecs) {
      const trimmed = rawSpec.trim();
      if (trimmed && !packageSpecs.includes(trimmed)) {
        packageSpecs.push(trimmed);
      }
    }
  }

  if (packageSpecs.length > 0) {
    url.searchParams.set('pkg', packageSpecs.join(','));
  } else {
    const legacyRepo = input.activeAccessoryRepo?.trim();
    if (legacyRepo) {
      url.searchParams.set('accessories', legacyRepo);
    }
  }

  if (input.holoCardOpen) {
    url.searchParams.set('card', '1');
  }
  return url.toString();
}

/**
 * Clears the legacy `activeAccessoryRepo` pointer if it matches a repository the user just unloaded,
 * so unloading the last package does not resurrect it as `?accessories=` in the share link.
 */
export function resolveAccessoryRepoAfterUnload(
  activeAccessoryRepo: string,
  unloadedRepoSpec: string
): string {
  return activeAccessoryRepo === unloadedRepoSpec ? '' : activeAccessoryRepo;
}

export interface MinimalKeyValueStorage {
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

/**
 * Removes a legacy persisted accessory repo from storage when it matches the repository being
 * unloaded, preventing a reload from resurrecting an explicitly unloaded repo in `?accessories=`.
 */
export function clearStoredAccessoryRepoOnUnload(
  storage: MinimalKeyValueStorage | null | undefined,
  storageKey: string,
  unloadedRepoSpec: string,
  normalizeSpec: (raw: string | null) => string | null = (raw) => raw?.trim() || null
): boolean {
  if (!storage) return false;
  try {
    const saved = normalizeSpec(storage.getItem(storageKey));
    if (saved === unloadedRepoSpec) {
      storage.removeItem(storageKey);
      return true;
    }
  } catch {
    // Ignore storage access errors (e.g. restricted private contexts)
  }
  return false;
}
