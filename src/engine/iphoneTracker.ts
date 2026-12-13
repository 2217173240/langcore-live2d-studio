import type {
  FaceTrackingConfig,
  IPhoneBridgeStatus,
  ParamId,
  ParamValues,
  SharedStudioControl,
  TrackingTelemetry,
} from '../types/live2d.ts';
import { OneEuroFilter } from './bezierWarp.ts';

export interface IPhoneRawPacket {
  timestamp: number;
  hotkey: number;
  faceFound: boolean;
  rotation: { x: number; y: number; z: number };
  position: { x: number; y: number; z: number };
  eyeLeft: { x: number; y: number; z: number };
  eyeRight: { x: number; y: number; z: number };
  blendShapes: Record<string, number>;
  pps?: number;
}

interface CalibrationOffsets {
  yaw: number;
  pitch: number;
  roll: number;
  posX: number;
  posY: number;
  posZ: number;
  jawOpen: number;
}

function clamp(v: number, lo: number, hi: number): number {
  const clamped = Math.max(lo, Math.min(hi, v));
  return clamped === 0 ? 0 : clamped;
}

function applyDeadzone(delta: number, dz: number): number {
  if (!Number.isFinite(delta)) return 0;
  const abs = Math.abs(delta);
  if (abs <= dz) return 0;
  return Math.sign(delta) * (abs - dz);
}

export interface IPhoneBodyPosition {
  posX: number;
  posY: number;
  posZ: number;
}

/**
 * Maps calibrated VTube Studio iOS UDP 3D head position to normalized 6DoF body parameters
 * (`ParamBodyPosX`: +1 screen-right, `ParamBodyPosY`: +1 up, `ParamBodyPosZ`: +1 lean forward).
 *
 * Official VTS iOS UDP convention (DenchiSoft VTubeStudioReceiveDataExample.cs:
 * `new Vector3(-Position.x, Position.y, Position.z)` in Unity +Z-away camera space):
 * - Shifting toward screen-right -> Position.x < 0
 * - Moving up                    -> Position.y > 0
 * - Leaning closer / forward     -> Position.z < 0
 */
export function mapIphoneBodyPosition(
  raw: { x: number; y: number; z: number },
  calibration: { posX: number; posY: number; posZ: number },
  headSensitivity: number,
  mirror: boolean
): IPhoneBodyPosition {
  const cx = Number.isFinite(calibration.posX) ? calibration.posX : 0;
  const cy = Number.isFinite(calibration.posY) ? calibration.posY : 0;
  const cz = Number.isFinite(calibration.posZ) ? calibration.posZ : 0;
  const rx = Number.isFinite(raw.x) ? raw.x : cx;
  const ry = Number.isFinite(raw.y) ? raw.y : cy;
  const rz = Number.isFinite(raw.z) ? raw.z : cz;

  const mirrorSign = mirror ? -1 : 1;
  const sens = Number.isFinite(headSensitivity) ? clamp(headSensitivity, 0.25, 2.5) : 1;
  const sensGain = 0.55 + 0.45 * sens;

  const dx = applyDeadzone((rx - cx) * mirrorSign, 0.25);
  const dy = applyDeadzone(ry - cy, 0.25);
  const dz = applyDeadzone(-(rz - cz), 0.25);

  return {
    posX: clamp(Math.tanh((dx / 6.0) * sensGain), -1, 1),
    posY: clamp(Math.tanh((dy / 5.0) * sensGain), -1, 1),
    posZ: clamp(Math.tanh((dz / 5.0) * sensGain), -1, 1),
  };
}

export interface IPhoneHeadAngles {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

/**
 * Wraps an angular difference (in degrees) into [-180, 180) so crossing 0/360 deg
 * or +/-180 deg never introduces discontinuous jumps.
 */
export function wrapAngleDeltaDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180;
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Maps calibrated VTube Studio iOS UDP Euler angles (deg) to Live2D head parameters
 * (+X screen-right, +Y up, +Z clockwise/screen-right tilt).
 *
 * Official VTS iOS UDP convention (DenchiSoft VTubeStudioReceiveDataExample.cs:
 * `Quaternion.Euler(-Rotation.y, -Rotation.x, Rotation.z)`):
 * - Turning head toward screen-right -> Rotation.x > 0
 * - Looking up                       -> Rotation.y < 0
 * - Tilting toward right shoulder    -> Rotation.z < 0
 */
export function mapIphoneHeadAngles(
  raw: { yaw: number; pitch: number; roll: number },
  calibration: { yaw: number; pitch: number; roll: number },
  headSensitivity: number,
  mirror: boolean
): IPhoneHeadAngles {
  const mirrorSign = mirror ? -1 : 1;
  const screenRightSign = mirror ? 1 : -1;
  return {
    yawDeg: clamp(
      wrapAngleDeltaDeg(raw.yaw - calibration.yaw) * 1.05 * headSensitivity * screenRightSign,
      -30,
      30
    ),
    pitchDeg: clamp(
      -wrapAngleDeltaDeg(raw.pitch - calibration.pitch) * 1.05 * headSensitivity,
      -30,
      30
    ),
    rollDeg: clamp(
      wrapAngleDeltaDeg(raw.roll - calibration.roll) * 1.0 * headSensitivity * mirrorSign,
      -30,
      30
    ),
  };
}

export interface IPhoneStreamCallbacks {
  onStatus?: (status: IPhoneBridgeStatus) => void;
  onControl?: (control: SharedStudioControl) => void;
  onHotkey?: (hotkey: number) => void;
}

/**
 * Direct Apple ARKit 52 face tracker consuming 60-FPS UDP packets from the
 * VTube Studio iOS app via the local Vite UDP-to-SSE bridge.
 */
export class IPhoneVtsTracker {
  private es: EventSource | null = null;
  private latestPacket: IPhoneRawPacket | null = null;
  private lastPacketMs = 0;
  private lastStepMs = performance.now();
  private lastHotkey = -1;
  private lastHotkeyMs = 0;
  private bridgeAvailable = false;

  private calibration: CalibrationOffsets = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    jawOpen: 0,
  };
  private lastRawPose: CalibrationOffsets = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    jawOpen: 0,
  };
  private filters = new Map<ParamId, OneEuroFilter>();
  private smoothed: Partial<ParamValues> = {};
  private hasPoseSample = false;
  private status: IPhoneBridgeStatus = {
    connected: false,
    receiving: false,
    iphoneIp: '',
    iphonePort: 21412,
    listenPort: 11125,
    pps: 0,
    pcIps: [],
    lastError: null,
  };

  /**
   * Probes whether the local Vite UDP bridge middleware is active.
   * Returns null silently on static-only hosts (e.g. Cloudflare Workers).
   */
  public async probeBridge(): Promise<IPhoneBridgeStatus | null> {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') return null;
    try {
      const res = await fetch('/api/iphone/status', { cache: 'no-store' });
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !contentType.includes('application/json')) {
        this.bridgeAvailable = false;
        return null;
      }
      const data = (await res.json()) as IPhoneBridgeStatus;
      if (typeof data.connected !== 'boolean') {
        this.bridgeAvailable = false;
        return null;
      }
      this.bridgeAvailable = true;
      this.status = data;
      return data;
    } catch {
      this.bridgeAvailable = false;
      return null;
    }
  }

  public isBridgeAvailable(): boolean {
    return this.bridgeAvailable;
  }

  public subscribe(callbacks: IPhoneStreamCallbacks): void {
    this.unsubscribe();
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;

    const es = new EventSource('/api/iphone/stream');
    this.es = es;

    es.addEventListener('status', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as IPhoneBridgeStatus;
        this.bridgeAvailable = true;
        this.status = parsed;
        if (!parsed.connected) {
          this.resetLiveState();
        }
        callbacks.onStatus?.(parsed);
      } catch {
        // ignore parse errors
      }
    });

    es.addEventListener('control', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as SharedStudioControl;
        callbacks.onControl?.(parsed);
      } catch {
        // ignore parse errors
      }
    });

    es.addEventListener('tracking', (ev) => {
      try {
        const pkt = JSON.parse((ev as MessageEvent).data) as IPhoneRawPacket;
        this.latestPacket = pkt;
        this.lastPacketMs = performance.now();
        if (!this.status.connected) {
          this.status = { ...this.status, connected: true, receiving: true };
        }
        if (pkt.hotkey >= 1 && pkt.hotkey <= 8) {
          const now = performance.now();
          if (pkt.hotkey !== this.lastHotkey || now - this.lastHotkeyMs > 450) {
            this.lastHotkey = pkt.hotkey;
            this.lastHotkeyMs = now;
            callbacks.onHotkey?.(pkt.hotkey);
          }
        } else if (pkt.hotkey === -1) {
          this.lastHotkey = -1;
        }
      } catch {
        // ignore parse errors
      }
    });
  }

  private resetLiveState(): void {
    this.latestPacket = null;
    this.filters.clear();
    this.smoothed = {};
    this.hasPoseSample = false;
    this.lastRawPose = { ...this.calibration };
  }

  public unsubscribe(): void {
    if (this.es) {
      this.es.close();
      this.es = null;
    }
    this.resetLiveState();
  }

  public async connectPhone(ip: string, port = 21412): Promise<IPhoneBridgeStatus> {
    const res = await fetch('/api/iphone/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip: ip.trim(), port }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error('BRIDGE_UNAVAILABLE');
    }
    const data = (await res.json()) as { ok: boolean; status?: IPhoneBridgeStatus; error?: string };
    if (!res.ok || !data.ok || !data.status) {
      throw new Error(data.error || 'CONNECT_FAILED');
    }
    this.resetLiveState();
    this.bridgeAvailable = true;
    this.status = data.status;
    return data.status;
  }

  public async disconnectPhone(): Promise<IPhoneBridgeStatus> {
    const res = await fetch('/api/iphone/disconnect', { method: 'POST' });
    this.resetLiveState();
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = (await res.json()) as { ok: boolean; status?: IPhoneBridgeStatus };
      if (data.status) {
        this.status = data.status;
      }
    }
    return this.status;
  }

  public async pushControl(patch: Partial<SharedStudioControl>): Promise<void> {
    if (!this.bridgeAvailable) return;
    try {
      await fetch('/api/iphone/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
    } catch {
      // ignore if local bridge server is stopped
    }
  }

  public calibrateNeutral(): void {
    if (!this.hasPoseSample) return;
    this.calibration = { ...this.lastRawPose };
  }

  public isReceiving(): boolean {
    return (
      this.status.connected &&
      this.latestPacket !== null &&
      performance.now() - this.lastPacketMs < 1500
    );
  }

  public getStatus(): IPhoneBridgeStatus {
    return this.status;
  }

  public step(
    config: FaceTrackingConfig
  ): { params: Partial<ParamValues> | null; telemetry: TrackingTelemetry } {
    const now = performance.now();
    const fresh = this.latestPacket !== null && now - this.lastPacketMs < 1500;
    const active = this.status.connected || fresh;

    if (!fresh || !this.latestPacket || !this.latestPacket.faceFound) {
      return {
        params: null,
        telemetry: {
          active,
          fps: fresh ? this.status.pps || this.latestPacket?.pps || 60 : 0,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
          error: this.status.lastError ?? undefined,
        },
      };
    }

    const dt = Math.min(Math.max((now - this.lastStepMs) / 1000, 0.004), 0.1);
    this.lastStepMs = now;

    const pkt = this.latestPacket;
    const bs = pkt.blendShapes;

    // Official VTube Studio iOS UDP convention (DenchiSoft VTubeStudioReceiveDataExample.cs):
    // Rotation.x = Yaw (>0 screen-right), Rotation.y = Pitch (<0 up), Rotation.z = Roll (<0 screen-right tilt),
    // Position.x = Horizontal shift (<0 screen-right), Position.y = Vertical (>0 up), Position.z = Depth (<0 closer).
    const rawYaw = Number.isFinite(pkt.rotation?.x) ? pkt.rotation.x : this.lastRawPose.yaw;
    const rawPitch = Number.isFinite(pkt.rotation?.y) ? pkt.rotation.y : this.lastRawPose.pitch;
    const rawRoll = Number.isFinite(pkt.rotation?.z) ? pkt.rotation.z : this.lastRawPose.roll;
    const rawPosX = Number.isFinite(pkt.position?.x) ? pkt.position.x : this.lastRawPose.posX;
    const rawPosY = Number.isFinite(pkt.position?.y) ? pkt.position.y : this.lastRawPose.posY;
    const rawPosZ = Number.isFinite(pkt.position?.z) ? pkt.position.z : this.lastRawPose.posZ;
    const rawJaw = Number.isFinite(bs.jawOpen) ? bs.jawOpen : 0;

    this.lastRawPose = {
      yaw: rawYaw,
      pitch: rawPitch,
      roll: rawRoll,
      posX: rawPosX,
      posY: rawPosY,
      posZ: rawPosZ,
      jawOpen: rawJaw,
    };
    this.hasPoseSample = true;

    const mirrorSign = config.mirror ? -1 : 1;
    const screenRightSign = config.mirror ? 1 : -1;
    const headSens = config.headSensitivity;
    const eyeSens = config.eyeSensitivity;
    const mouthSens = config.mouthSensitivity;

    const { yawDeg, pitchDeg, rollDeg } = mapIphoneHeadAngles(
      { yaw: rawYaw, pitch: rawPitch, roll: rawRoll },
      this.calibration,
      headSens,
      config.mirror
    );
    const { posX: bodyPosX, posY: bodyPosY, posZ: bodyPosZ } = mapIphoneBodyPosition(
      { x: rawPosX, y: rawPosY, z: rawPosZ },
      this.calibration,
      headSens,
      config.mirror
    );
    const posLeanX = clamp((rawPosX - this.calibration.posX) * 0.9 * mirrorSign, -8, 8);

    // Eyes (Apple TrueDepth ARKit 52 via VTube Studio iOS UDP)
    // VTS iOS emits front-camera/image-side *Left/*Right blendshape names (swapped relative to
    // user anatomy: winking the user's right eye / screen-right drives EyeBlinkLeft).
    // Studio rigs place _L parts on screen-right and _R parts on screen-left, so mirror=true
    // maps L -> L and R -> R directly while mirror=false swaps L <-> R.
    const vtsBlinkL = bs.eyeBlinkLeft ?? 0;
    const vtsBlinkR = bs.eyeBlinkRight ?? 0;
    const wideL = bs.eyeWideLeft ?? 0;
    const wideR = bs.eyeWideRight ?? 0;
    const squintL = bs.eyeSquintLeft ?? 0;
    const squintR = bs.eyeSquintRight ?? 0;

    const rawEyeOpenL = clamp(1 - vtsBlinkL * 1.28 * eyeSens + wideL * 0.24, 0, 1.15);
    const rawEyeOpenR = clamp(1 - vtsBlinkR * 1.28 * eyeSens + wideR * 0.24, 0, 1.15);
    const mappedEyeLOpen = config.mirror ? rawEyeOpenL : rawEyeOpenR;
    const mappedEyeROpen = config.mirror ? rawEyeOpenR : rawEyeOpenL;

    const smileScoreL = clamp(((bs.mouthSmileLeft ?? 0) * 0.45 + squintL * 0.4) * 0.85, 0, 0.65);
    const smileScoreR = clamp(((bs.mouthSmileRight ?? 0) * 0.45 + squintR * 0.4) * 0.85, 0, 0.65);

    // Gaze (under VTS iOS swapped L/R naming, glancing screen-right drives EyeLookOutLeft + EyeLookInRight)
    const lookOutL = bs.eyeLookOutLeft ?? 0;
    const lookInL = bs.eyeLookInLeft ?? 0;
    const lookOutR = bs.eyeLookOutRight ?? 0;
    const lookInR = bs.eyeLookInRight ?? 0;
    const gazeX = clamp(((lookOutL - lookInL) + (lookInR - lookOutR)) * 0.9 * eyeSens * screenRightSign, -1, 1);
    const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
    const lookDown = ((bs.eyeLookDownLeft ?? 0) + (bs.eyeLookDownRight ?? 0)) * 0.5;
    const gazeY = clamp((lookUp - lookDown) * 1.25 * eyeSens, -1, 1);

    // Eyebrows
    const browUpInner = bs.browInnerUp ?? 0;
    const browUpL = bs.browOuterUpLeft ?? 0;
    const browUpR = bs.browOuterUpRight ?? 0;
    const browDownL = bs.browDownLeft ?? 0;
    const browDownR = bs.browDownRight ?? 0;
    const rawBrowLY = clamp((browUpL * 0.65 + browUpInner * 0.45 - browDownL * 1.05) * 1.15, -1, 1);
    const rawBrowRY = clamp((browUpR * 0.65 + browUpInner * 0.45 - browDownR * 1.05) * 1.15, -1, 1);
    const rawBrowLAngle = clamp((browUpInner - browDownL) * 0.8, -1, 1);
    const rawBrowRAngle = clamp((browUpInner - browDownR) * 0.8, -1, 1);
    const rawBrowLForm = clamp((browUpL + browUpInner * 0.45 - browDownL) * 0.75, -1, 1);
    const rawBrowRForm = clamp((browUpR + browUpInner * 0.45 - browDownR) * 0.75, -1, 1);

    // Mouth with clean closed-smile deadzone
    const mouthClose = bs.mouthClose ?? 0;
    const effectiveJaw = Math.max(0, rawJaw - this.calibration.jawOpen * 0.6 - mouthClose * 0.45);
    const mouthOpenY = effectiveJaw < 0.055 ? 0 : clamp((effectiveJaw - 0.055) * 1.65 * mouthSens, 0, 1);
    const smileAvg = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
    const frownAvg = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
    const pucker = clamp((bs.mouthPucker ?? 0) * 1.35 * mouthSens, 0, 1);
    const funnel = clamp((bs.mouthFunnel ?? 0) * 1.4 * mouthSens, 0, 1);
    // Under VTS iOS swapped L/R naming, shifting the mouth toward screen-right drives MouthLeft.
    const mouthSide = ((bs.mouthLeft ?? 0) - (bs.mouthRight ?? 0)) * 1.1 * screenRightSign;
    const mouthForm = clamp(0.12 + smileAvg * 1.25 - frownAvg * 1.05 - pucker * 0.5, -1, 1);
    const cheekPuff = clamp((bs.cheekPuff ?? 0) * 1.4, 0, 1);
    const cheek = clamp(0.2 + smileAvg * 0.45 + cheekPuff * 0.35, 0, 0.85);

    const target: Partial<ParamValues> = {
      ParamAngleX: yawDeg,
      ParamAngleY: pitchDeg,
      ParamAngleZ: rollDeg,
      ParamBodyAngleX: clamp(yawDeg * 0.38 + posLeanX * 0.5, -15, 15),
      ParamBodyAngleY: clamp(pitchDeg * 0.24, -10, 10),
      ParamBodyAngleZ: clamp(rollDeg * 0.44 + posLeanX * 0.35, -12, 12),
      ParamBodyPosX: bodyPosX,
      ParamBodyPosY: bodyPosY,
      ParamBodyPosZ: bodyPosZ,
      ParamEyeLOpen: mappedEyeLOpen,
      ParamEyeROpen: mappedEyeROpen,
      ParamEyeLSmile: config.mirror ? smileScoreL : smileScoreR,
      ParamEyeRSmile: config.mirror ? smileScoreR : smileScoreL,
      ParamEyeBallX: gazeX,
      ParamEyeBallY: gazeY,
      ParamBrowLY: config.mirror ? rawBrowLY : rawBrowRY,
      ParamBrowRY: config.mirror ? rawBrowRY : rawBrowLY,
      ParamBrowLAngle: config.mirror ? rawBrowLAngle : rawBrowRAngle,
      ParamBrowRAngle: config.mirror ? rawBrowRAngle : rawBrowLAngle,
      ParamBrowLForm: config.mirror ? rawBrowLForm : rawBrowRForm,
      ParamBrowRForm: config.mirror ? rawBrowRForm : rawBrowLForm,
      ParamMouthOpenY: mouthOpenY,
      ParamMouthForm: mouthForm,
      ParamMouthFunnel: funnel,
      ParamMouthPucker: pucker,
      ParamMouthX: clamp(mouthSide, -1, 1),
      ParamCheekPuff: cheekPuff,
      ParamCheek: cheek,
    };

    const baseMinCutoff = 0.85 + (1 - config.smoothing) * 4.2;
    const baseBeta = 0.03 + (1 - config.smoothing) * 0.16;

    for (const key of Object.keys(target) as ParamId[]) {
      const val = target[key]!;
      let f = this.filters.get(key);
      const isSnappy = key.includes('Eye') || key.includes('Mouth');
      const isPos = key.startsWith('ParamBodyPos');
      const minC = isSnappy ? baseMinCutoff * 1.75 : isPos ? baseMinCutoff * 0.78 : baseMinCutoff;
      const beta = isSnappy ? baseBeta * 1.9 : isPos ? baseBeta * 0.72 : baseBeta;
      if (!f) {
        f = new OneEuroFilter(minC, beta);
        this.filters.set(key, f);
      } else {
        f.setParams(minC, beta);
      }
      this.smoothed[key] = f.filter(val, dt);
    }

    return {
      params: this.smoothed,
      telemetry: {
        active: true,
        fps: this.status.pps || pkt.pps || 60,
        faceDetected: true,
        confidence: 0.99,
        headYaw: yawDeg,
        headPitch: pitchDeg,
        headRoll: rollDeg,
        jawOpen: mouthOpenY,
        // Telemetry reports anatomical left/right blinks (matching WebcamFaceTracker's fresh-frame path).
        eyeBlinkL: vtsBlinkR,
        eyeBlinkR: vtsBlinkL,
      },
    };
  }
}
