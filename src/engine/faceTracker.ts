import type { FaceInference } from './faceInference.ts';
import type { FaceTrackingConfig } from '../types/live2d.ts';
import { clamp, FacePose, missingFace, type TrackingFrame } from './facePose.ts';
import { computeEyeAndGazeParams } from './petFaceCompensation.ts';

const MAX_SAMPLE_AGE_MS = 1500;

interface Angles { yaw: number; pitch: number; roll: number }

interface CalibrationOffsets extends Angles {
  mouthOpen: number;
  gazeX?: number;
  gazeY?: number;
  blinkL?: number;
  blinkR?: number;
}

/**
 * Extract ZYX Euler angles (in degrees) from MediaPipe's 4x4 column-major
 * facial transformation matrix (+X image-right, +Y image-up, +Z toward camera).
 */
export function matrixToEulerDeg(m: Float32Array | number[]): Angles {
  const sy = Math.sqrt(m[0] * m[0] + m[1] * m[1]);
  const singular = sy < 1e-6;
  const degrees = 180 / Math.PI;
  return {
    yaw: Math.atan2(-m[2], sy) * degrees,
    pitch: (singular ? Math.atan2(-m[9], m[5]) : Math.atan2(m[6], m[10])) * degrees,
    roll: singular ? 0 : Math.atan2(m[1], m[0]) * degrees,
  };
}

export interface WebcamHeadAngles {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

/**
 * Maps calibrated MediaPipe Euler angles (deg, unflipped webcam frame, OpenGL +X right / +Y up / +Z out)
 * to Live2D head parameters (+X screen-right, +Y up, +Z clockwise/screen-right tilt).
 */
export function mapWebcamHeadAngles(
  raw: Angles,
  calibration: Angles,
  headSensitivity: number,
  mirror: boolean
): WebcamHeadAngles {
  // Unflipped raw camera: turning head screen-right yields rawYaw < 0, while tilting head
  // toward right shoulder (top toward image-left / CCW in +Y-up space) yields rawRoll > 0.
  const mirrorSign = mirror ? -1 : 1;
  const screenRightSign = mirror ? 1 : -1;
  return {
    yawDeg: clamp((raw.yaw - calibration.yaw) * 1.18 * headSensitivity * mirrorSign, -30, 30),
    pitchDeg: clamp(-(raw.pitch - calibration.pitch) * 1.28 * headSensitivity, -30, 30),
    rollDeg: clamp((raw.roll - calibration.roll) * 1.08 * headSensitivity * screenRightSign, -30, 30),
  };
}

/** An ended track or cancelled permission request may belong to a previous session. */
class MediaCapture {
  protected stream: MediaStream | null = null;
  protected sessionSeq = 0;

  protected async acquire(constraints: MediaStreamConstraints, onEnded?: () => void) {
    const session = this.sessionSeq;
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    if (session !== this.sessionSeq) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    this.stream = stream;
    const end = () => {
      if (session !== this.sessionSeq) return;
      this.stop();
      onEnded?.();
    };
    for (const track of stream.getTracks()) track.addEventListener('ended', end, { once: true });
    return { stream, end };
  }

  stop(): void {
    this.sessionSeq++;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
  }
}

export class WebcamFaceTracker extends MediaCapture {
  private landmarker: FaceInference | null = null;
  private video: HTMLVideoElement | null = null;
  private lastVideoTime = -1;
  private submittedAt = -Infinity;
  private lastStepMs = performance.now();
  private frameCounter = 0;
  private fpsTimestamp = performance.now();
  private currentFps = 0;

  private calibration: CalibrationOffsets = { yaw: 0, pitch: 0, roll: 0, mouthOpen: 0 };
  private lastRawPose: CalibrationOffsets = this.calibration;
  private filters = new FacePose('webcam');
  private frame: TrackingFrame = missingFace(false, 0);
  private latestLandmarks: Array<{ x: number; y: number; z: number }> = [];

  public async start(
    videoEl: HTMLVideoElement,
    unsupportedMessage = 'Camera access is unavailable.',
    onEnded?: () => void
  ): Promise<void> {
    this.stop();
    const session = this.sessionSeq;
    this.video = videoEl;

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(unsupportedMessage);
      }

      const input = await this.acquire({
        video: {
          width: { ideal: 640 }, height: { ideal: 480 },
          facingMode: 'user', frameRate: { ideal: 30 },
        },
      }, onEnded);
      if (!input || input.stream !== this.stream) return;
      await this.attachVideo(this.video);
      if (session !== this.sessionSeq) return;

      const { createFaceInference } = await import('./faceInference.ts');
      if (session !== this.sessionSeq) return;
      const detector = await createFaceInference(input.end);
      if (session !== this.sessionSeq) {
        detector.close();
        return;
      }
      this.landmarker = detector;
      this.frame = missingFace(true, 0);
      this.lastStepMs = performance.now();
      this.fpsTimestamp = this.lastStepMs;
      this.frameCounter = 0;
      this.currentFps = 0;
    } catch (err) {
      if (session !== this.sessionSeq) return;
      this.stop();
      throw err;
    }
  }

  public async attachVideo(videoEl: HTMLVideoElement): Promise<void> {
    const stream = this.stream;
    if (this.video === videoEl && videoEl.srcObject === stream) return;
    if (this.video && this.video !== videoEl) this.video.srcObject = null;
    this.video = videoEl;
    this.invalidateSource();
    if (!stream || videoEl.srcObject === stream) return;
    videoEl.srcObject = stream;
    try {
      await videoEl.play();
    } catch (err) {
      // Detaching a video during a stop or layout switch can interrupt play().
      if (this.video === videoEl && this.stream === stream) throw err;
    }
  }

  private invalidateSource(): void {
    this.lastVideoTime = -1;
    this.submittedAt = -Infinity;
    if (this.landmarker) {
      this.landmarker.completed = undefined;
      this.lostFace(0);
    }
  }

  public override stop(): void {
    super.stop();
    this.latestLandmarks = [];
    this.lastVideoTime = -1;
    this.currentFps = 0;
    this.frame = missingFace(false, 0);
    this.filters.clear();
    if (this.video) this.video.srcObject = null;
    this.video = null;
    this.landmarker?.close();
    this.landmarker = null;
  }

  public calibrateNeutral(): void {
    this.calibration = { ...this.lastRawPose };
  }

  public getLandmarks(): Array<{ x: number; y: number; z: number }> {
    return this.latestLandmarks;
  }

  public isRunning(): boolean {
    return this.landmarker !== null;
  }

  public step(
    config: FaceTrackingConfig,
    options?: { petEyeCompensation?: boolean }
  ): TrackingFrame {
    if (!this.video || !this.landmarker) return this.frame;
    if (this.video.readyState < 2) {
      this.invalidateSource();
      return this.frame;
    }
    const task = this.landmarker;
    const time = this.video.currentTime;
    const now = performance.now();
    // Only one job can be in flight. Check its submission time before accepting a result
    // or sampling the new frame, even when a previous tab or video has stopped updating.
    let result = now - this.submittedAt < MAX_SAMPLE_AGE_MS ? task.completed : undefined;
    if (task.completed) task.completed = undefined;
    if (!task.busy && time !== this.lastVideoTime) {
      result = task.detectForVideo(this.video, now) ?? result;
      this.lastVideoTime = time;
      this.submittedAt = now;
    }
    if (!result) return now - this.lastStepMs < MAX_SAMPLE_AGE_MS ? this.frame : this.lostFace(0);
    const dt = clamp((now - this.lastStepMs) / 1000, 0.004, 0.1);
    this.lastStepMs = now;
    this.frameCounter++;
    if (now - this.fpsTimestamp >= 1000) {
      this.currentFps = Math.round((this.frameCounter * 1000) / (now - this.fpsTimestamp));
      this.frameCounter = 0;
      this.fpsTimestamp = now;
    }

    if (!result.faceLandmarks.length) return this.lostFace(this.currentFps);
    this.latestLandmarks = result.faceLandmarks[0];

    const bs: Record<string, number> = {};
    for (const cat of result.faceBlendshapes[0]?.categories ?? []) bs[cat.categoryName] = cat.score;
    const matrix = result.facialTransformationMatrixes[0];
    const raw = matrix ? matrixToEulerDeg(matrix.data) : { yaw: 0, pitch: 0, roll: 0 };
    const rawJaw = bs.jawOpen ?? 0;
    const { yawDeg, pitchDeg, rollDeg } = mapWebcamHeadAngles(
      raw, this.calibration, config.headSensitivity, config.mirror
    );

    // Desktop pets compensate for downward gaze without losing intentional winks.
    const blinkL = bs.eyeBlinkLeft ?? 0;
    const blinkR = bs.eyeBlinkRight ?? 0;
    const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
    const lookDownL = bs.eyeLookDownLeft ?? 0;
    const lookDownR = bs.eyeLookDownRight ?? 0;
    const lookDown = (lookDownL + lookDownR) * 0.5;

    const eyeGaze = computeEyeAndGazeParams({
      blinkL,
      blinkR,
      wideL: bs.eyeWideLeft ?? 0, wideR: bs.eyeWideRight ?? 0,
      lookOutL: bs.eyeLookOutLeft ?? 0, lookInL: bs.eyeLookInLeft ?? 0,
      lookOutR: bs.eyeLookOutRight ?? 0, lookInR: bs.eyeLookInRight ?? 0,
      lookUp,
      lookDown,
      lookDownL,
      lookDownR,
      eyeSensitivity: config.eyeSensitivity,
      mirror: config.mirror,
      petMode: Boolean(options?.petEyeCompensation),
      calibrationGazeX: this.calibration.gazeX,
      calibrationGazeY: this.calibration.gazeY,
      calibrationBlinkL: this.calibration.blinkL,
      calibrationBlinkR: this.calibration.blinkR,
    });

    this.lastRawPose = {
      ...raw, mouthOpen: rawJaw, gazeX: eyeGaze.rawGazeX, gazeY: eyeGaze.rawGazeY, blinkL, blinkR,
    };

    const jawOpen = clamp((rawJaw - this.calibration.mouthOpen * 0.5) * 1.78 * config.mouthSensitivity, 0, 1);
    this.filters.setTarget(bs, config, yawDeg, pitchDeg, rollDeg, jawOpen, eyeGaze);
    this.frame = {
      params: this.filters.advance(config.smoothing, dt),
      telemetry: {
        active: true, fps: this.currentFps, faceDetected: true, confidence: 0.97,
        headYaw: yawDeg, headPitch: pitchDeg, headRoll: rollDeg, jawOpen,
        eyeBlinkL: blinkL, eyeBlinkR: blinkR,
      },
    };
    return this.frame;
  }

  private lostFace(fps: number): TrackingFrame {
    if (this.latestLandmarks.length) {
      this.latestLandmarks = [];
      this.filters.clear();
    }
    if (this.frame.params || !this.frame.telemetry.active || this.frame.telemetry.fps !== fps) {
      this.frame = missingFace(true, fps);
    }
    return this.frame;
  }
}

export class AudioLipSyncAnalyzer extends MediaCapture {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private data: Uint8Array<ArrayBuffer> | null = null;
  private smoothVol = 0;

  public async start(onEnded?: () => void): Promise<void> {
    this.stop();
    const input = await this.acquire({ audio: true }, onEnded);
    if (!input || input.stream !== this.stream) return;
    try {
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.ctx.createMediaStreamSource(input.stream).connect(this.analyser);
      this.data = new Uint8Array(this.analyser.frequencyBinCount);
    } catch (err) {
      this.stop();
      throw err;
    }
  }

  public isRunning(): boolean {
    return this.stream !== null && this.analyser !== null;
  }

  public override stop(): void {
    super.stop();
    void this.ctx?.close();
    this.ctx = null;
    this.analyser = null;
    this.data = null;
    this.smoothVol = 0;
  }

  public getMouthOpen(): number {
    if (!this.analyser || !this.data) return 0;
    this.analyser.getByteTimeDomainData(this.data);
    let sum = 0;
    for (let i = 0; i < this.data.length; i++) {
      const n = (this.data[i] - 128) / 128;
      sum += n * n;
    }
    const rms = Math.sqrt(sum / this.data.length);
    const raw = clamp((rms - 0.018) * 6.5, 0, 1);
    this.smoothVol += (raw - this.smoothVol) * 0.38;
    return this.smoothVol;
  }
}
