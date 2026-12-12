import { augmentRigManifest, type WornAccessory } from '../accessories/userAccessories.ts';
import { readPngSize } from '../accessories/accessoryProtocol.ts';
import { isAllowedRemoteAccessoryUrl } from '../accessories/githubAccessoryRepo.ts';
import { parseRigManifest } from '../characters/parseRig.ts';
import type { ParsedRigManifest } from '../characters/types.ts';

async function pinLocalImage(src: string) {
  const response = await fetch(src, { redirect: 'error' });
  if (!response.ok) throw new Error('Accessory image unavailable');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!readPngSize(bytes)) throw new Error('Expected a PNG accessory');
  // Three-byte boundaries avoid padding within a larger PNG and keep spread arguments bounded.
  const stride = 3 * 8192;
  let url = 'data:image/png;base64,';
  for (let i = 0; i < bytes.length; i += stride) {
    url += btoa(String.fromCharCode(...bytes.subarray(i, i + stride)));
  }
  return url;
}

/** Capture live placement before awaiting. The renderer cache key deliberately ignores slider changes. */
export async function snapshotRig(
  base: ParsedRigManifest | null, displayed: ParsedRigManifest, worn: readonly WornAccessory[],
) {
  if (!base || base.packId !== displayed.packId) throw new Error('Character is still loading');
  const snapshot = augmentRigManifest(base, worn);
  if (snapshot.contentHash !== displayed.contentHash || snapshot.parts.length !== base.parts.length + worn.length) {
    throw new Error('Accessory selection is still loading');
  }
  if (!worn.length) return displayed;
  const extra = await Promise.all(snapshot.parts.slice(base.parts.length).map(async part => {
    const src = part.src;
    if (src.startsWith('blob:') || /^\/api\/accessories\/[a-f0-9]{16}\/image$/.test(src)) {
      return { ...part, src: await pinLocalImage(src) };
    }
    if (!isAllowedRemoteAccessoryUrl(src)) throw new Error('Invalid accessory source');
    return part;
  }));
  return parseRigManifest({ ...base, parts: [...base.parts, ...extra] }, base.packId);
}
