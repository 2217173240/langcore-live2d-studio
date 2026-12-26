import { deriveRigCapabilities, parseRigManifest } from 'banana-live2d-player';
import { listExpressionPresets } from './expressions.ts';
import type { CharacterPack, ParsedRigManifest } from './types.ts';

/** The player sees rig.json presets at parse time. Studio also drives the pack and built-in presets. */
export function parseStudioRig(
  raw: unknown,
  pack: Pick<CharacterPack, 'id' | 'expressions'>,
  options?: Parameters<typeof parseRigManifest>[2]
): ParsedRigManifest {
  const rig = parseRigManifest(raw, pack.id, options);
  if (!rig.capabilities.catEars || rig.capabilities.ledGlow) return rig;
  const capabilities = deriveRigCapabilities(
    rig.parts, rig.bust, rig.head9Axis, listExpressionPresets(pack), rig.blends
  );
  return { ...rig, capabilities };
}
