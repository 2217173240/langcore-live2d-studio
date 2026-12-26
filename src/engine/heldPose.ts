import type { ParamId, ParamValues } from '../types/live2d.ts';

// Head, body, gaze and brows. Eyelids and mouth are left out: freezing them mid-blink or mid-word looks broken.
const HELD_PARAMS = [
  'ParamAngleX',
  'ParamAngleY',
  'ParamAngleZ',
  'ParamBodyAngleX',
  'ParamBodyAngleY',
  'ParamBodyAngleZ',
  'ParamBodyPosX',
  'ParamBodyPosY',
  'ParamBodyPosZ',
  'ParamEyeBallX',
  'ParamEyeBallY',
  'ParamEyeBallDiffX',
  'ParamEyeBallDiffY',
  'ParamBrowLY',
  'ParamBrowRY',
  'ParamBrowLAngle',
  'ParamBrowRAngle',
  'ParamBrowLForm',
  'ParamBrowRForm',
] as const satisfies readonly ParamId[];

export interface HeldPose {
  key: string | null;
  params: Partial<ParamValues> | null;
}

export function createHeldPose(): HeldPose {
  return { key: null, params: null };
}

export function clearHeldPose(held: HeldPose): void {
  held.key = null;
  held.params = null;
}

/**
 * Call once per frame with the tracked parameters, or null when no face is found.
 * `key` names the running source and character, and is null when nothing may be held; any change drops the pose.
 * Returns true when the last tracked pose was written into `working`.
 */
export function stepHeldPose(
  held: HeldPose,
  key: string | null,
  tracked: Partial<ParamValues> | null,
  working: ParamValues
): boolean {
  if (key !== held.key) {
    held.key = key;
    held.params = null;
  }
  if (key === null) return false;
  if (tracked) {
    held.params ??= {};
    for (const id of HELD_PARAMS) {
      const value = tracked[id];
      if (value !== undefined) held.params[id] = value;
    }
    return false;
  }
  if (!held.params) return false;
  Object.assign(working, held.params);
  return true;
}
