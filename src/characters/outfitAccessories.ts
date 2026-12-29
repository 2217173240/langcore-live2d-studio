import { Role, resolveRole, type Live2DPartMeta } from 'banana-live2d-player';

export interface OutfitAccessoryRig {
  readonly neckPivot: readonly [number, number];
  readonly parts: readonly Pick<
    Live2DPartMeta,
    'id' | 'group' | 'bounds' | 'visible' | 'role' | 'roleAs'
  >[];
}

/**
 * Lists the accessory layers worn on the outfit (straps, ribbons, pouches, charms …), derived
 * purely from the rig so no character is hardcoded:
 * `accessory` group, shown by default, not a declared prop, not an anatomy feature, and sitting
 * below the neck pivot (head-worn pieces such as bows and headdresses stay on).
 * Order follows the rig's part order.
 *
 * `extraIds` lets a pack opt specific head-area accessory ids (e.g. removable ribbons or
 * headdresses) into the one-tap toggle, overriding the neck-height cutoff while still
 * excluding props, tails and anatomy features.
 */
export function resolveOutfitAccessoryIds(
  rig: OutfitAccessoryRig,
  propIds: Iterable<string> = [],
  extraIds: Iterable<string> = []
): string[] {
  const props = new Set(propIds);
  const extras = new Set(extraIds);
  const neckY = rig.neckPivot[1];
  const out: string[] = [];
  for (const part of rig.parts) {
    if (part.group !== 'accessory') continue;
    if (!part.visible) continue;
    if (props.has(part.id) || part.id.startsWith('prop_')) continue;
    const { role, named } = resolveRole(part);
    if (role === Role.WHALE_TAIL || role === Role.CAT_EAR || role === Role.HEAD_FIN) continue;
    // Older packs also use unsided ear/fin ids and the short tail prefix.
    if (named && /^(?:cat_ear|head_fin|tail(?:_|$))/.test(part.id)) continue;
    const centerY = part.bounds.y + part.bounds.h * 0.5;
    if (centerY <= neckY && !extras.has(part.id)) continue;
    out.push(part.id);
  }
  return out;
}

/** How many of the given outfit accessories are currently worn (missing state = rig default on). */
export function countWornOutfitAccessories(
  ids: readonly string[],
  partStates: Readonly<Record<string, { visible: boolean } | undefined>>
): number {
  let worn = 0;
  for (const id of ids) {
    if (partStates[id]?.visible ?? true) worn++;
  }
  return worn;
}
