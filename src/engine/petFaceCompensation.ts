import type { FaceTrackingConfig, TrackingSource } from '../types/live2d.ts';
import { clamp } from './facePose.ts';

export interface EyeCalibration {
  gazeX?: number;
  gazeY?: number;
  blinkL?: number;
  blinkR?: number;
}

export interface EyeGazeRawInput {
  blinkL: number;
  blinkR: number;
  wideL: number;
  wideR: number;
  lookOutL: number;
  lookInL: number;
  lookOutR: number;
  lookInR: number;
  lookUp: number;
  lookDown: number;
  lookDownL?: number;
  lookDownR?: number;
  eyeSensitivity: number;
  mirror: boolean;
  petMode: boolean;
  calibrationGazeX?: number;
  calibrationGazeY?: number;
  calibrationBlink?: number;
  calibrationBlinkL?: number;
  calibrationBlinkR?: number;
}

export interface EyeGazeOutput {
  eyeLOpen: number;
  eyeROpen: number;
  gazeX: number;
  gazeY: number;
  rawGazeX: number;
  rawGazeY: number;
}

/** Adapt ARKit input without assuming an unavailable channel is active. */
export function trackedEyes(
  bs: Record<string, number>,
  { eyeSensitivity, mirror }: FaceTrackingConfig,
  source: TrackingSource,
  pet?: EyeCalibration
): EyeGazeOutput {
  const lookDownL = bs.eyeLookDownLeft ?? 0;
  const lookDownR = bs.eyeLookDownRight ?? 0;
  return computeEyeAndGazeParams({
    blinkL: bs.eyeBlinkLeft ?? 0,
    blinkR: bs.eyeBlinkRight ?? 0,
    wideL: bs.eyeWideLeft ?? 0,
    wideR: bs.eyeWideRight ?? 0,
    lookOutL: bs.eyeLookOutLeft ?? 0,
    lookInL: bs.eyeLookInLeft ?? 0,
    lookOutR: bs.eyeLookOutRight ?? 0,
    lookInR: bs.eyeLookInRight ?? 0,
    lookUp: ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5,
    lookDown: (lookDownL + lookDownR) * 0.5,
    lookDownL,
    lookDownR,
    eyeSensitivity,
    mirror,
    petMode: !!pet,
    calibrationGazeX: pet?.gazeX,
    calibrationGazeY: pet?.gazeY,
    calibrationBlinkL: pet?.blinkL,
    calibrationBlinkR: pet?.blinkR,
  }, source);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function petBlink(blink: number, down: number, resting: number = 0): number {
  const floor = clamp(0.16 + down * 0.2 + clamp(resting, 0, 0.28) * 0.35, 0.16, 0.36);
  return clamp((blink - floor) / (0.58 - floor), 0, 1);
}

// Keep 14% sensitivity inside the central 24%, then smoothly reach full deflection.
function petGaze(value: number): number {
  const magnitude = Math.min(1, Math.abs(value));
  if (magnitude <= 0.24) return value * 0.14;
  return Math.sign(value) * lerp(0.24 * 0.14, 1, (magnitude - 0.24) / (1 - 0.24));
}

export function computeEyeAndGazeParams(input: EyeGazeRawInput, source: TrackingSource = 'webcam'): EyeGazeOutput {
  const phone = source === 'iphone';
  const { eyeSensitivity, mirror, petMode } = input;
  const rawGazeX = ((input.lookOutR - input.lookInR) + (input.lookInL - input.lookOutL)) * (phone ? 0.9 : 0.95);
  const rawGazeY = (input.lookUp - input.lookDown) * (phone ? 1.25 : 1.35);
  let { blinkL, blinkR } = input;
  let horizontal = rawGazeX * eyeSensitivity;
  let vertical = rawGazeY * eyeSensitivity;

  if (petMode) {
    blinkL = petBlink(blinkL, input.lookDownL ?? input.lookDown, input.calibrationBlinkL ?? input.calibrationBlink);
    blinkR = petBlink(blinkR, input.lookDownR ?? input.lookDown, input.calibrationBlinkR ?? input.calibrationBlink);
    // Synchronize minor squint differences without suppressing an intentional wink.
    const sync = 1 - clamp((Math.abs(blinkL - blinkR) - 0.22) / 0.24, 0, 1);
    if (sync > 0) {
      const high = Math.max(blinkL, blinkR);
      const target = lerp(Math.min(blinkL, blinkR), high, clamp((high - 0.22) / 0.35, 0, 1));
      blinkL = lerp(blinkL, target, sync);
      blinkR = lerp(blinkR, target, sync);
    }
    horizontal = petGaze((rawGazeX - (input.calibrationGazeX ?? 0)) * 0.85 * eyeSensitivity);
    vertical = petGaze((rawGazeY - (input.calibrationGazeY ?? -0.36)) * 0.82 * eyeSensitivity);
  }

  const blinkScale = petMode ? 1.15 : phone ? 1.28 : 1.38;
  const wideScale = petMode ? 0.34 : phone ? 0.24 : 0.42;
  const limit = petMode ? 1.2 : phone ? 1.15 : 1.25;
  const left = clamp(1 - blinkL * blinkScale * eyeSensitivity + input.wideL * wideScale, 0, limit);
  const right = clamp(1 - blinkR * blinkScale * eyeSensitivity + input.wideR * wideScale, 0, limit);
  return {
    eyeLOpen: mirror ? right : left,
    eyeROpen: mirror ? left : right,
    gazeX: clamp(mirror ? horizontal : -horizontal, -1, 1),
    gazeY: clamp(vertical, -1, 1),
    rawGazeX,
    rawGazeY,
  };
}
