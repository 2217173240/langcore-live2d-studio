import type {
  FaceTrackingConfig,
  IPhoneBridgeStatus,
  SharedStudioControl,
} from '../types/live2d.ts';
import { clamp, FacePose, missingFace, type TrackingFrame } from './facePose.ts';

interface Vector { x: number; y: number; z: number }

export interface IPhoneRawPacket {
  timestamp: number;
  hotkey: number;
  faceFound: boolean;
  rotation: Vector;
  position: Vector;
  eyeLeft: Vector;
  eyeRight: Vector;
  blendShapes: Record<string, number>;
  pps?: number;
}

interface CalibrationOffsets {
  yaw: number;
  pitch: number;
  roll: number;
  posX: number;
  jawOpen: number;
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

  private calibration: CalibrationOffsets = { yaw: 0, pitch: 0, roll: 0, posX: 0, jawOpen: 0 };
  private lastRawPose: CalibrationOffsets = this.calibration;
  private filters = new FacePose('iphone');
  private previousPacket: IPhoneRawPacket | null = null;
  private previousConfig: FaceTrackingConfig | null = null;
  private frame: TrackingFrame = missingFace(false, 0);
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
    let status: IPhoneBridgeStatus | undefined;
    try {
      const res = await fetch('/api/iphone/status', { cache: 'no-store' });
      if (res.ok && res.headers.get('content-type')?.includes('application/json')) status = await res.json();
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof SyntaxError)) throw error;
    }
    this.bridgeAvailable = typeof status?.connected === 'boolean';
    if (!this.bridgeAvailable || !status) return null;
    this.status = status;
    return status;
  }

  public isBridgeAvailable(): boolean {
    return this.bridgeAvailable;
  }

  public subscribe(callbacks: IPhoneStreamCallbacks): void {
    this.unsubscribe();
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;

    const es = new EventSource('/api/iphone/stream');
    this.es = es;

    function listen<T>(event: string, consume: (value: T) => void) {
      es.addEventListener(event, (ev) => {
        let value: T;
        try {
          value = JSON.parse((ev as MessageEvent).data);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          console.warn('Invalid iPhone bridge event:', event);
          return;
        }
        consume(value);
      });
    }
    listen<IPhoneBridgeStatus>('status', status => {
      this.bridgeAvailable = true;
      this.status = status;
      if (!status.connected) this.resetStream();
      callbacks.onStatus?.(status);
    });
    listen<SharedStudioControl>('control', control => callbacks.onControl?.(control));
    listen<IPhoneRawPacket>('tracking', pkt => {
      const now = performance.now();
      if (now - this.lastPacketMs >= 1500) this.filters.clear();
      this.latestPacket = pkt;
      this.lastPacketMs = now;
      if (!this.status.connected) this.status = { ...this.status, connected: true, receiving: true };
      if (pkt.hotkey === -1) this.lastHotkey = -1;
      if (pkt.hotkey >= 1 && pkt.hotkey <= 8 && (pkt.hotkey !== this.lastHotkey || now - this.lastHotkeyMs > 450)) {
        this.lastHotkey = pkt.hotkey;
        this.lastHotkeyMs = now;
        callbacks.onHotkey?.(pkt.hotkey);
      }
    });
  }

  private resetStream(): void {
    this.latestPacket = this.previousPacket = null;
    this.lastHotkey = -1;
    this.filters.clear();
  }

  public unsubscribe(): void {
    this.es?.close();
    this.es = null;
    this.resetStream();
  }

  public connectPhone(ip: string, port = 21412): Promise<IPhoneBridgeStatus> {
    return this.changeConnection({ ip: ip.trim(), port });
  }

  public disconnectPhone(): Promise<IPhoneBridgeStatus> {
    return this.changeConnection();
  }

  private async changeConnection(phone?: { ip: string; port: number }): Promise<IPhoneBridgeStatus> {
    const res = await fetch(phone ? '/api/iphone/connect' : '/api/iphone/disconnect', {
      method: 'POST',
      headers: phone && { 'Content-Type': 'application/json' },
      body: JSON.stringify(phone),
    });
    if (!phone) this.resetStream();
    if (!res.headers.get('content-type')?.includes('application/json')) {
      if (phone) throw new Error('BRIDGE_UNAVAILABLE');
      return this.status;
    }
    if (!phone && !res.ok) return this.status;
    const data = await res.json();
    if (phone && (!res.ok || !data.ok || !data.status)) throw new Error(data.error || 'CONNECT_FAILED');
    if (phone) this.bridgeAvailable = true;
    if (data.status) this.status = data.status;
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
    } catch (error) {
      // The local bridge can disappear while Studio is still running.
      if (!(error instanceof TypeError)) throw error;
    }
  }

  public calibrateNeutral(): void {
    this.calibration = { ...this.lastRawPose };
    this.previousPacket = null;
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

  public step(config: FaceTrackingConfig): TrackingFrame {
    const now = performance.now();
    const pkt = this.latestPacket;
    const fresh = pkt !== null && now - this.lastPacketMs < 1500;
    // The bridge reports packet frequency after its first complete sampling window.
    const fps = fresh ? this.status.pps || pkt.pps || 0 : 0;

    if (!fresh || !pkt.faceFound) {
      if (this.previousPacket) {
        this.previousPacket = null;
        this.filters.clear();
      }
      return missingFace(fresh || this.status.connected, fps, this.status.lastError ?? undefined);
    }

    const dt = clamp((now - this.lastStepMs) / 1000, 0.004, 0.1);
    this.lastStepMs = now;
    // The stream publishes one immutable packet per sample. Keep integrating the filter at render rate.
    if (this.previousPacket !== pkt || this.previousConfig !== config || this.frame.telemetry.fps !== fps) {
      this.previousPacket = pkt;
      this.previousConfig = config;
      this.mapPacket(pkt, config, fps);
    }
    this.frame.params = this.filters.advance(config.smoothing, dt);
    return this.frame;
  }

  private mapPacket(pkt: IPhoneRawPacket, config: FaceTrackingConfig, fps: number): void {
    // VTS iOS rotation axes are yaw, pitch, roll. Their signs differ from webcam Euler angles.
    const { x: yaw, y: pitch, z: roll } = pkt.rotation;
    const posX = pkt.position.x;
    const bs = pkt.blendShapes;
    const rawJaw = bs.jawOpen ?? 0;
    this.lastRawPose = { yaw, pitch, roll, posX, jawOpen: rawJaw };
    const { mirror, headSensitivity, eyeSensitivity, mouthSensitivity } = config;
    const sign = mirror ? -1 : 1;
    const cal = this.calibration;
    const headYaw = clamp((yaw - cal.yaw) * 1.05 * headSensitivity * sign, -30, 30);
    const headPitch = clamp((pitch - cal.pitch) * 1.05 * headSensitivity, -30, 30);
    const headRoll = clamp((roll - cal.roll) * headSensitivity * sign, -30, 30);
    const leanX = clamp((posX - cal.posX) * 0.9 * sign, -8, 8);
    const eyeBlinkL = bs.eyeBlinkLeft ?? 0;
    const eyeBlinkR = bs.eyeBlinkRight ?? 0;
    const openL = clamp(1 - eyeBlinkL * 1.28 * eyeSensitivity + (bs.eyeWideLeft ?? 0) * 0.24, 0, 1.15);
    const openR = clamp(1 - eyeBlinkR * 1.28 * eyeSensitivity + (bs.eyeWideRight ?? 0) * 0.24, 0, 1.15);
    const right = (bs.eyeLookOutRight ?? 0) - (bs.eyeLookInRight ?? 0);
    const left = (bs.eyeLookInLeft ?? 0) - (bs.eyeLookOutLeft ?? 0);
    const up = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
    const down = ((bs.eyeLookDownLeft ?? 0) + (bs.eyeLookDownRight ?? 0)) * 0.5;
    const jaw = rawJaw - cal.jawOpen * 0.6 - (bs.mouthClose ?? 0) * 0.45;
    const jawOpen = clamp((jaw - 0.055) * 1.65 * mouthSensitivity, 0, 1);
    this.filters.setTarget(bs, config, headYaw, headPitch, headRoll, jawOpen, {
      eyeLOpen: mirror ? openR : openL,
      eyeROpen: mirror ? openL : openR,
      gazeX: clamp((right + left) * 0.9 * eyeSensitivity * -sign, -1, 1),
      gazeY: clamp((up - down) * 1.25 * eyeSensitivity, -1, 1),
    }, leanX);
    this.frame = {
      params: null,
      telemetry: { active: true, fps, faceDetected: true, confidence: 0.99, headYaw, headPitch, headRoll, jawOpen, eyeBlinkL, eyeBlinkR },
    };
  }
}
