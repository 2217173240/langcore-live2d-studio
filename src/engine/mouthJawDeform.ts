import { isPartDrawnInMainPass } from './bangsPassPlan.ts';
import { evaluateAngleOpacity, type PartAngleOpacity } from './head9Axis.ts';

export interface MouthPartVisibilityLike {
  readonly meta: {
    readonly visible: boolean;
    readonly opacity: number;
    readonly angleOpacity?: PartAngleOpacity;
    readonly clipBy?: string;
  };
}

/**
 * How much of the open mouth the `mouth_pout` layers replace at this pose, in `[0, 1]`:
 * the strongest drawn layer's opacity times its angle fade. A clipped layer counts only while
 * `canClip` reports its mask as drawn.
 */
export function mouthPoutCoverage(
  mouthPoutParts: readonly MouthPartVisibilityLike[],
  angleX = 0,
  angleY = 0,
  active9Axis = true,
  canClip?: (id: string) => boolean
): number {
  let coverage = 0;
  for (let i = 0; i < mouthPoutParts.length; i++) {
    const { meta } = mouthPoutParts[i];
    if (meta.clipBy && canClip && !canClip(meta.clipBy)) continue;
    const fade = meta.angleOpacity ? evaluateAngleOpacity(meta.angleOpacity, angleX, angleY, active9Axis) : 1;
    const drawn = meta.opacity * fade;
    if (!isPartDrawnInMainPass(meta.visible, drawn)) continue;
    if (drawn >= 1) return 1;
    if (drawn > coverage) coverage = drawn;
  }
  return coverage;
}

/**
 * Mixes the value used with a fully drawn pout and the single-topology value used without one.
 * Each endpoint is returned as is, so full or zero coverage reproduces that path exactly.
 */
export function blendPoutCoverage(withPout: number, withoutPout: number, coverage: number): number {
  if (coverage >= 1) return withPout;
  if (coverage <= 0) return withoutPout;
  return withoutPout + (withPout - withoutPout) * coverage;
}
