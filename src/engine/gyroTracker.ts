import type { ParamValues, PhysicsExternalForce } from '../types/live2d';

export interface GyroTiltAngles {
  /** Forward/back screen-space tilt in degrees (+ = tilted top-away / looking up). */
  pitchDeg: number;
  /** Left/right screen-space tilt in degrees (+ = tilted right). */
  rollDeg: number;
}

export interface GyroMapInput extends GyroTiltAngles {
  /** High-pass lateral linear acceleration in m/s² (screen-space +X = right). */
  accelX?: number;
  /** High-pass vertical linear acceleration in m/s² (screen-space +Y = down). */
  accelY?: number;
  /** User sensitivity multiplier (default 1.0). */
  sensitivity?: number;
}

export interface GyroStepResult {
  params: Pick<
    ParamValues,
    | 'ParamAngleX'
    | 'ParamAngleY'
    | 'ParamAngleZ'
    | 'ParamBodyAngleX'
    | 'ParamBodyAngleY'
    | 'ParamBodyAngleZ'
    | 'ParamEyeBallX'
    | 'ParamEyeBallY'
    | 'ParamArmL'
    | 'ParamArmR'
  >;
  externalForce: PhysicsExternalForce;
}

export type GyroStartResult =
  | { ok: true }
  | { ok: false; reason: 'insecure_context' | 'unsupported' | 'denied' };

interface DeviceEventWithPermission {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function finite(value: unknown): value is number {
  return Number.isFinite(value);
}

// Remove hand tremor before scaling. A zero deadzone preserves the full linear shake signal.
function response(value: number | undefined, sensitivity: number, scale: number, deadzone = 0): number {
  if (!finite(value) || Math.abs(value) <= deadzone) return 0;
  const scaled = (value - Math.sign(value) * deadzone) * sensitivity;
  return finite(scaled) && scale > 0 ? Math.tanh(scaled / scale) : 0;
}

/**
 * Wraps an angular difference (in degrees) into [-180, 180] so crossing +/-180 deg
 * never introduces discontinuous 360-degree jumps.
 */
export function wrapAngleDelta(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((((deg + 180) % 360) + 360) % 360) - 180;
}

/**
 * Rotates raw device beta (front-back pitch) and gamma (left-right roll) into
 * the current screen orientation so tilting left/right always matches screen X/Y.
 */
export function projectTiltToScreen(
  rawPitchDeg: number,
  rawRollDeg: number,
  screenAngleDeg: number
): GyroTiltAngles {
  const rad = (screenAngleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  // Matches standard mobile screen rotation (0=portrait, 90=landscape-left, -90/270=landscape-right)
  const rollDeg = rawRollDeg * cosA - rawPitchDeg * sinA;
  const pitchDeg = rawPitchDeg * cosA + rawRollDeg * sinA;
  return { pitchDeg, rollDeg };
}

/**
 * Computes stable pitch/roll tilt angles (in degrees) from DeviceMotionEvent
 * `accelerationIncludingGravity` as a fallback when DeviceOrientationEvent is unavailable.
 */
export function computeGravityTiltFromAccel(
  ax: number | null | undefined,
  ay: number | null | undefined,
  az: number | null | undefined
): GyroTiltAngles | null {
  if (!finite(ax) || !finite(ay) || !finite(az) || Math.hypot(ax, ay, az) < 1) return null;
  const pitchDeg = (Math.atan2(-ay, Math.hypot(ax, az)) * 180) / Math.PI;
  const rollDeg = (Math.atan2(ax, -az) * 180) / Math.PI;
  return { pitchDeg, rollDeg };
}

/**
 * Projects linear acceleration (m/s^2) into screen-space (+X right, +Y down).
 */
export function projectAccelToScreen(
  ax: number,
  ay: number,
  screenAngleDeg: number
): { x: number; y: number } {
  const { rollDeg, pitchDeg } = projectTiltToScreen(ay, ax, screenAngleDeg);
  return { x: rollDeg, y: -pitchDeg };
}

/**
 * Maps calibrated screen-space gyroscope/gravity tilt and linear acceleration
 * into natural Live2D head/body/eye parameters plus clamped Physics3 gravity/shake forces.
 */
export function mapGyroTiltToLive2DParams(input: GyroMapInput): GyroStepResult {
  const sens = finite(input.sensitivity) ? clamp(input.sensitivity, 0.35, 2.2) : 1;
  // tanh bounds each normalized component to [-1, 1]. Even the two-axis arm sum is at most 0.24.
  const nx = response(input.rollDeg, sens, 30, 0.8);
  const ny = response(input.pitchDeg, -sens, 26, 0.8);

  return {
    params: {
      ParamAngleX: nx * 24,
      ParamAngleY: ny * 18,
      ParamAngleZ: nx * -10.5,
      ParamBodyAngleX: nx * 9.5,
      ParamBodyAngleY: ny * 4.5,
      ParamBodyAngleZ: nx * -6.5,
      ParamEyeBallX: nx * 0.85,
      ParamEyeBallY: ny * 0.72,
      ParamArmL: -nx * 0.16 + ny * 0.08,
      ParamArmR: nx * 0.16 + ny * 0.08,
    },
    externalForce: {
      gravityX: nx,
      gravityY: -ny * 0.5,
      impulseX: response(input.accelX, sens, 7.5),
      impulseY: response(input.accelY, sens, 7.5),
    },
  };
}

function getScreenOrientationAngle(): number {
  if (typeof window === 'undefined') return 0;
  const angle = window.screen?.orientation?.angle;
  if (finite(angle)) return angle;
  return finite(window.orientation) ? window.orientation : 0;
}

type XY = { x: number; y: number };

function hasXY(a: DeviceMotionEventAcceleration | null): a is DeviceMotionEventAcceleration & XY {
  return finite(a?.x) && finite(a?.y);
}

/**
 * Browser DeviceOrientation + DeviceMotion tracker with:
 * - iOS 13+ synchronous-in-gesture permission request
 * - Automatic gravity-vector fallback when DeviceOrientation is absent
 * - Screen orientation compensation (portrait / landscape)
 * - Automatic neutral posture calibration + on-demand recenter
 * - Exponential smoothing + linear shake impulse decay
 * - Desktop / sensorless watchdog timeout
 */
export class DeviceGyroTracker {
  private generation = 0;
  private running = false;
  private orientationSeen = false;
  private origin?: GyroTiltAngles;
  private latest?: GyroTiltAngles;
  private targetPitch = 0;
  private targetRoll = 0;
  private smoothPitch = 0;
  private smoothRoll = 0;
  private impulseX = 0;
  private impulseY = 0;
  private previousGravity?: XY;
  private watchdog?: number;
  private onFirstReading?: () => void;

  public isRunning(): boolean {
    return this.running;
  }

  public hasSensorReading(): boolean {
    return this.latest !== undefined;
  }

  /**
   * Must be invoked directly inside a user click/tap handler so iOS Safari
   * permits `requestPermission()` without throwing a gesture error.
   */
  public async start(callbacks?: {
    onUnavailable?: () => void;
    onFirstReading?: () => void;
    timeoutMs?: number;
  }): Promise<GyroStartResult> {
    if (typeof window === 'undefined') {
      return { ok: false, reason: 'unsupported' };
    }
    if (window.isSecureContext === false) {
      return { ok: false, reason: 'insecure_context' };
    }

    const sensors = [window.DeviceOrientationEvent, window.DeviceMotionEvent] as DeviceEventWithPermission[];
    if (!sensors.some(Boolean)) return { ok: false, reason: 'unsupported' };

    // Both prompts must run in the original gesture, even if one fails synchronously.
    const generation = ++this.generation;
    const requests = sensors.filter(sensor => typeof sensor?.requestPermission === 'function')
      .map(async sensor => sensor.requestPermission!());
    if (requests.length) {
      const results = await Promise.allSettled(requests);
      if (generation !== this.generation || !results.some(r => r.status === 'fulfilled' && r.value === 'granted')) {
        return { ok: false, reason: 'denied' };
      }
    }

    this.stop();
    this.running = true;
    this.onFirstReading = callbacks?.onFirstReading;
    this.listeners('addEventListener');
    this.watchdog = window.setTimeout(() => {
      if (!this.running || this.latest) return;
      this.stop();
      callbacks?.onUnavailable?.();
    }, callbacks?.timeoutMs ?? 1800);
    return { ok: true };
  }

  private listeners(method: 'addEventListener' | 'removeEventListener'): void {
    const listen: typeof window.addEventListener = window[method].bind(window);
    listen('deviceorientation', this.handleOrientation);
    listen('devicemotion', this.handleMotion);
    listen('orientationchange', this.handleScreenOrientationChange);
    window.screen?.orientation?.[method]?.('change', this.handleScreenOrientationChange);
  }

  private clearWatchdog(): void {
    if (this.watchdog !== undefined) window.clearTimeout(this.watchdog);
    this.watchdog = undefined;
  }

  public stop(): void {
    this.generation++;
    if (this.running && typeof window !== 'undefined') {
      this.listeners('removeEventListener');
      this.clearWatchdog();
    }
    this.running = this.orientationSeen = false;
    this.origin = this.latest = undefined;
    this.targetPitch = this.targetRoll = 0;
    this.smoothPitch = this.smoothRoll = 0;
    this.impulseX = this.impulseY = 0;
    this.previousGravity = undefined;
    this.onFirstReading = undefined;
  }

  public calibrateNeutral(): void {
    this.origin = this.latest;
    this.targetPitch = this.targetRoll = 0;
  }

  public step(dtRaw: number, sensitivity = 1.0): GyroStepResult {
    const dt = clamp(dtRaw, 0.001, 0.05);
    const alpha = 1 - Math.exp(-10.5 * dt);
    this.smoothPitch += (this.targetPitch - this.smoothPitch) * alpha;
    this.smoothRoll += (this.targetRoll - this.smoothRoll) * alpha;

    // Rapidly decay linear shake impulses so jiggles settle naturally
    const impulseDecay = Math.exp(-8.0 * dt);
    this.impulseX *= impulseDecay;
    this.impulseY *= impulseDecay;

    return mapGyroTiltToLive2DParams({
      rollDeg: this.smoothRoll,
      pitchDeg: this.smoothPitch,
      accelX: this.impulseX,
      accelY: this.impulseY,
      sensitivity,
    });
  }

  private applyRawOrientation(pitchDeg: number, rollDeg: number): void {
    const first = !this.latest;
    this.latest = { pitchDeg, rollDeg };
    this.origin ??= this.latest;
    const tilt = projectTiltToScreen(
      wrapAngleDelta(pitchDeg - this.origin.pitchDeg),
      wrapAngleDelta(rollDeg - this.origin.rollDeg),
      getScreenOrientationAngle()
    );
    this.targetPitch = clamp(tilt.pitchDeg, -65, 65);
    this.targetRoll = clamp(tilt.rollDeg, -65, 65);
    if (first) {
      this.clearWatchdog();
      this.onFirstReading?.();
    }
  }

  private handleOrientation = ({ beta, gamma }: DeviceOrientationEvent): void => {
    if (!this.running || document.hidden || !finite(beta) || !finite(gamma)) return;
    this.orientationSeen = true;
    this.applyRawOrientation(beta, gamma);
  };

  private addImpulse(x: number, y: number, gain: number): void {
    const acceleration = projectAccelToScreen(x, y, getScreenOrientationAngle());
    this.impulseX = clamp(this.impulseX + acceleration.x * gain, -14, 14);
    this.impulseY = clamp(this.impulseY + acceleration.y * gain, -14, 14);
  }

  private handleMotion = ({ acceleration, accelerationIncludingGravity: gravity }: DeviceMotionEvent): void => {
    if (!this.running || document.hidden) return;
    if (hasXY(acceleration)) {
      this.addImpulse(acceleration.x, acceleration.y, 0.45);
    } else if (hasXY(gravity)) {
      const prev = this.previousGravity;
      if (prev) this.addImpulse(gravity.x - prev.x, gravity.y - prev.y, 0.4);
      this.previousGravity = gravity;
    }
    if (!this.orientationSeen && gravity) {
      const tilt = computeGravityTiltFromAccel(gravity.x, gravity.y, gravity.z);
      if (tilt) this.applyRawOrientation(tilt.pitchDeg, tilt.rollDeg);
    }
  };

  private handleScreenOrientationChange = (): void => {
    this.origin = undefined;
    this.previousGravity = undefined;
  };
}
