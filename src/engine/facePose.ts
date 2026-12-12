import { clamp } from './numeric.ts';
import type { FaceTrackingConfig, ParamId, ParamValues, TrackingSource, TrackingTelemetry } from '../types/live2d.ts';
import { OneEuroFilter } from './bezierWarp.ts';

export { clamp };
export const MAX_SAMPLE_AGE_MS = 1500;

function optionalWeight(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) ? clamp(value) : undefined;
}

export interface TrackingFrame {
  /** Renderable pose. A one-sample hold never counts as a detection in telemetry. */
  params: Partial<ParamValues> | null;
  telemetry: TrackingTelemetry;
}

export function missingFace(active: boolean, fps: number, error?: string): TrackingFrame {
  return {
    params: null,
    telemetry: {
      active, fps, faceDetected: false, confidence: 0,
      headYaw: 0, headPitch: 0, headRoll: 0, jawOpen: 0, eyeBlinkL: 0, eyeBlinkR: 0, error,
    },
  };
}

/** The two trackers share anatomical left/right, but have different response curves. */
export class FacePose {
  frame: TrackingFrame = missingFace(false, 0);
  private readonly phone: boolean;
  private readonly channels: { id: ParamId; fast: boolean; filter: OneEuroFilter }[] = [];
  private readonly smoothed: Partial<ParamValues> = {};
  private smoothing = NaN;
  private readonly target: Partial<ParamValues> = {};

  constructor(source: TrackingSource) {
    this.phone = source === 'iphone';
  }

  clear(): void {
    for (const channel of this.channels) channel.filter.reset();
  }

  lost(active: boolean, fps: number, error?: string, hold = false): TrackingFrame {
    const { params, telemetry: previous } = this.frame;
    const carry = active && hold && previous.faceDetected;
    if (params && !carry) this.clear();
    if (params || previous.active !== active || previous.fps !== fps || previous.error !== error) {
      this.frame = missingFace(active, fps, error);
      if (carry) this.frame.params = params;
    }
    return this.frame;
  }

  setTarget(
    bs: Record<string, number>,
    config: FaceTrackingConfig,
    yaw: number, pitch: number, roll: number, jawOpen: number,
    eyes: { eyeLOpen: number; eyeROpen: number; gazeX: number; gazeY: number },
    leanX = 0,
    fps = 0
  ): void {
    const phone = this.phone;
    const { mirror, mouthSensitivity } = config;
    const smileL = bs.mouthSmileLeft ?? 0;
    const smileR = bs.mouthSmileRight ?? 0;
    const smile = (smileL + smileR) * 0.5;
    const frown = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
    const pucker = clamp((bs.mouthPucker ?? 0) * (phone ? 1.35 : 1.45) * mouthSensitivity);
    const puff = clamp((bs.cheekPuff ?? 0) * (phone ? 1.4 : 1.5));
    const side = ((bs.mouthRight ?? 0) - (bs.mouthLeft ?? 0)) * (phone ? 1.1 : 1.5);
    const inner = bs.browInnerUp ?? 0;
    const eyeSmile = (corner: number, squint = 0) => phone
      ? clamp((corner * 0.45 + squint * 0.4) * 0.85, 0, 0.65)
      : clamp(corner * 0.72 + squint * 0.65);
    const left = eyeSmile(smileL, bs.eyeSquintLeft);
    const right = eyeSmile(smileR, bs.eyeSquintRight);
    const upL = (mirror ? bs.browOuterUpRight : bs.browOuterUpLeft) ?? 0;
    const upR = (mirror ? bs.browOuterUpLeft : bs.browOuterUpRight) ?? 0;
    const downL = (mirror ? bs.browDownRight : bs.browDownLeft) ?? 0;
    const downR = (mirror ? bs.browDownLeft : bs.browDownRight) ?? 0;
    const browHeight = (up: number, down: number) => clamp(phone
      ? (up * 0.65 + inner * 0.45 - down * 1.05) * 1.15
      : (up * 0.72 + inner * 0.52 - down * 1.15) * 1.28, -1, 1);
    const browForm = (up: number, down: number) => clamp((up + inner * (phone ? 0.45 : 0.5) - down) * (phone ? 0.75 : 0.85), -1, 1);

    const p = this.target;
    p.ParamAngleX = yaw;
    p.ParamAngleY = pitch;
    p.ParamAngleZ = roll;
    p.ParamBodyAngleX = clamp(yaw * (phone ? 0.38 : 0.36) + leanX * 0.5, -15, 15);
    p.ParamBodyAngleY = clamp(pitch * (phone ? 0.24 : 0.22), -10, 10);
    p.ParamBodyAngleZ = clamp(roll * (phone ? 0.44 : 0.4) + leanX * 0.35, -12, 12);
    p.ParamEyeLOpen = eyes.eyeLOpen;
    p.ParamEyeROpen = eyes.eyeROpen;
    p.ParamEyeLSmile = mirror ? right : left;
    p.ParamEyeRSmile = mirror ? left : right;
    p.ParamEyeBallX = eyes.gazeX;
    p.ParamEyeBallY = eyes.gazeY;
    p.ParamBrowLY = browHeight(upL, downL);
    p.ParamBrowRY = browHeight(upR, downR);
    p.ParamBrowLAngle = clamp((inner - downL) * (phone ? 0.8 : 0.95), -1, 1);
    p.ParamBrowRAngle = clamp((inner - downR) * (phone ? 0.8 : 0.95), -1, 1);
    p.ParamBrowLForm = browForm(upL, downL);
    p.ParamBrowRForm = browForm(upR, downR);
    p.ParamMouthOpenY = jawOpen;
    p.ParamMouthForm = clamp(phone
      ? 0.12 + smile * 1.25 - frown * 1.05 - pucker * 0.5
      : smile * 1.4 - frown * 1.15 - pucker * 0.55, -1, 1);
    p.ParamMouthFunnel = clamp((bs.mouthFunnel ?? 0) * (phone ? 1.4 : 1.55) * mouthSensitivity);
    p.ParamMouthPucker = pucker;
    p.ParamMouthX = clamp(mirror ? side : -side, -1, 1);
    p.ParamCheekPuff = puff;
    p.ParamCheek = phone
      ? clamp(0.2 + smile * 0.45 + puff * 0.35, 0, 0.85)
      : clamp(0.2 + smile * 0.72 + puff * 0.35 + (bs.cheekSquintLeft ?? 0) * 0.25);

    // Older sources may omit individual signals. Leave those channels under expression control.
    const { mouthPressLeft, mouthPressRight } = bs;
    const press = mouthPressLeft == null || mouthPressRight == null
      ? mouthPressLeft ?? mouthPressRight
      : (mouthPressLeft + mouthPressRight) * 0.5;
    p.ParamLowerBite = optionalWeight(bs.lowerBite ?? bs.mouthRollLower);
    p.ParamTongueUp = optionalWeight(bs.tongueUp ?? bs.tongueOut);
    p.ParamLipPress = optionalWeight(bs.mouthPress ?? press);
    p.ParamMouthSmileL = optionalWeight(mirror ? bs.mouthSmileRight : bs.mouthSmileLeft);
    p.ParamMouthSmileR = optionalWeight(mirror ? bs.mouthSmileLeft : bs.mouthSmileRight);
    this.frame = {
      params: this.smoothed,
      telemetry: {
        active: true, fps, faceDetected: true, confidence: phone ? 0.99 : 0.97,
        headYaw: yaw, headPitch: pitch, headRoll: roll, jawOpen,
        eyeBlinkL: bs.eyeBlinkLeft ?? 0, eyeBlinkR: bs.eyeBlinkRight ?? 0,
      },
    };
  }

  /** New samples change the target. An iPhone can render several filter steps per sample. */
  advance(smoothing: number, dt: number): Partial<ParamValues> {
    if (!this.channels.length) {
      for (const id of Object.keys(this.target) as ParamId[]) {
        const fast = /^(ParamEye|ParamMouth|ParamLowerBite|ParamTongueUp|ParamLipPress)/.test(id);
        this.channels.push({ id, fast, filter: new OneEuroFilter() });
      }
    }
    if (smoothing !== this.smoothing) {
      this.smoothing = smoothing;
      const cutoff = this.phone ? 0.85 + (1 - smoothing) * 4.2 : 0.65 + (1 - smoothing) * 3.8;
      const beta = this.phone ? 0.03 + (1 - smoothing) * 0.16 : 0.02 + (1 - smoothing) * 0.14;
      for (const { fast, filter } of this.channels) {
        if (fast) filter.setParams(cutoff * (this.phone ? 1.75 : 1.65), beta * (this.phone ? 1.9 : 1.8));
        else filter.setParams(cutoff, beta);
      }
    }
    for (const { id, filter } of this.channels) {
      const value = this.target[id];
      if (value !== undefined) this.smoothed[id] = filter.filter(value, dt);
      else if (this.smoothed[id] !== undefined) {
        delete this.smoothed[id];
        filter.reset();
      }
    }
    return this.smoothed;
  }
}
