import { clamp } from './numeric.ts';
/**
 * Parameter-driven eye overlay opacity helpers shared by the manifest parser and WebGL2 renderer.
 */

export function isClosedEyePartId(id: string): boolean {
  return id.startsWith('eye_L_closed') || id.startsWith('eye_R_closed');
}

export function isStarryEyePartId(id: string): boolean {
  return id.startsWith('eye_L_starry') || id.startsWith('eye_R_starry');
}

/**
 * Closed-eye and starry-eye overlays whose resting visibility is modulated dynamically by
 * `ParamEye*Open` / `ParamEyeStarry`.
 */
export function isParamDrivenEyeOverlayId(id: string): boolean {
  return isClosedEyePartId(id) || isStarryEyePartId(id);
}

/**
 * Legacy/community `rig.json` manifests may ship parameter-driven eye overlays with `"opacity": 0`
 * so static compositors hide them. Normalize that default to `1` once at manifest parse time so
 * both the Inspector slider and the WebGL2 renderer start consistently at 100% while still honoring
 * an explicit user override down to `0%`.
 */
export function normalizeManifestPartOpacity(id: string, rawOpacity: unknown): number {
  const numeric =
    typeof rawOpacity === 'number' && Number.isFinite(rawOpacity)
      ? clamp(rawOpacity)
      : 1;
  if (numeric <= 0.001 && isParamDrivenEyeOverlayId(id)) {
    return 1;
  }
  return numeric;
}

function coverage(value: number) {
  return Number.isFinite(value) ? clamp(value) : 0;
}

export function eyeAperture(open: number) {
  return open < 0.16 ? Math.max(0, (open - 0.04) / 0.12) : 1;
}

export function computeClosedEyeOpacity(baseOpacity: number, eyeClosedFactor: number) {
  return coverage(baseOpacity) * coverage(eyeClosedFactor);
}

export function computeStarryEyeOpacity(
  baseOpacity: number,
  starryParam: number,
  eyeClosedFactor: number,
  eyeOpenVal: number
): number {
  const closed = Number.isFinite(eyeClosedFactor) ? Math.max(0, eyeClosedFactor) : 0;
  const aperture = Number.isFinite(eyeOpenVal) ? eyeAperture(eyeOpenVal) : 0;
  return coverage(baseOpacity) * coverage(starryParam) * Math.max(0, 1 - closed * 1.2) * aperture;
}
