import {
  copyParams,
  createPoseBuffer,
  type ParamValues,
  type PhysicsConfig,
  type PhysicsExternalForce,
} from '../types/live2d.ts';
import { MultiPendulumChain, Pendulum, type PendulumNodeConfig } from './bezierWarp.ts';

export const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = {
  enabled: true,
  hairStiffness: 1.0,
  hairDamping: 0.72,
  eyeJellyIntensity: 1.15,
  clothIntensity: 1.15,
  earBounce: 1.1,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: true,
  breathSpeed: 1.0,
  breathAmp: 1.0,
  autoBlink: true,
  blinkInterval: 3.4,
  ledPulse: true,
};

const STEP = 1 / 120;
const chain = (...nodes: PendulumNodeConfig[]) => new MultiPendulumChain(nodes);

function bounded(value: number | undefined, limit: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(-limit, Math.min(limit, value)) : 0;
}

export class Live2DPhysicsEngine {
  private readonly chains = {
    front: new Pendulum({ length: 0.8, reaction: 0.95, damping: 6.4, stiffness: 52, scale: 1 }),
    side: chain(
      { length: 0.95, reaction: 1, damping: 5.5, stiffness: 46, scale: 0.85 },
      { length: 1.25, reaction: 1.15, damping: 4.4, stiffness: 36, scale: 1.15 },
    ),
    back: chain(
      { length: 1.15, reaction: 0.92, damping: 5, stiffness: 38, scale: 0.85 },
      { length: 1.45, reaction: 1.1, damping: 4, stiffness: 30, scale: 1.15 },
    ),
    ahoge: new Pendulum({ length: 0.65, reaction: 1.45, damping: 3.6, stiffness: 68, scale: 1.15 }),
    ear: new Pendulum({ length: 0.6, reaction: 1.25, damping: 5.4, stiffness: 88, scale: 1 }),
    eyeX: new Pendulum({ length: 0.55, reaction: 1.35, damping: 4.2, stiffness: 95, scale: 1 }),
    eyeY: new Pendulum({ length: 0.55, reaction: 1.45, damping: 4, stiffness: 98, scale: 1 }),
    lash: new Pendulum({ length: 0.45, reaction: 1.5, damping: 5.8, stiffness: 120, scale: 1 }),
    skirt: new Pendulum({ length: 1.45, reaction: 0.95, damping: 4.3, stiffness: 32, scale: 1.05 }),
    ribbon: chain(
      { length: 1.1, reaction: 1.15, damping: 3.8, stiffness: 34, scale: 0.85 },
      { length: 1.4, reaction: 1.35, damping: 3.1, stiffness: 26, scale: 1.2 },
    ),
    tail: chain(
      { length: 1.05, reaction: 0.9, damping: 3.4, stiffness: 28, scale: 0.85 },
      { length: 1.35, reaction: 1.15, damping: 2.8, stiffness: 22, scale: 1.05 },
      { length: 1.65, reaction: 1.35, damping: 2.3, stiffness: 17, scale: 1.2 },
    ),
  };
  private readonly out = createPoseBuffer();
  private readonly previous = { x: 0, y: 0, z: 0, bx: 0, by: 0, bz: 0, breath: 0, gazeX: 0, gazeY: 0, open: 0 };
  private initialized = false;
  private pending = 0;
  private bustX = 0;
  private bustVX = 0;
  private bustY = 0;
  private bustVY = 0;
  private elapsed = 0;
  private breathPhase = 0;
  private expressiveRig = false;
  private expressive = false;
  private blinkTimer = 2.4;
  private blinkPhase = -1;

  /** Per-actor rig option. Changing it does not restart the breath or overwrite user controls. */
  public setExpressive(enabled: boolean): void {
    this.expressiveRig = enabled;
  }

  private clearMotion(): void {
    for (const item of Object.values(this.chains)) item.reset();
    this.bustX = this.bustVX = this.bustY = this.bustVY = 0;
    this.initialized = false;
    this.pending = 0;
  }

  public reset(): void {
    this.clearMotion();
    this.blinkPhase = -1;
    this.blinkTimer = 2.2;
  }

  public update(
    dtRaw: number,
    input: ParamValues,
    config: PhysicsConfig,
    allowAutoBlink: boolean,
    externalForce?: PhysicsExternalForce
  ): ParamValues {
    const out = copyParams(this.out, input, config.enabled);
    this.expressive = this.expressiveRig && config.expressive !== false;

    const dt = Number.isFinite(dtRaw) ? Math.max(0, Math.min(dtRaw, 0.05)) : 0;
    this.elapsed += dt;
    // Inhale slightly faster than exhale. Vary the rate rather than displacing the chest on toggle.
    const tempo = this.expressive ? 1 + 0.18 * Math.cos(this.breathPhase) + 0.05 * Math.sin(this.elapsed * 0.65) : 1;
    this.breathPhase += dt * 1.82 * config.breathSpeed * tempo;
    if (config.breathEnabled) {
      const wave = 0.5 + 0.5 * Math.sin(this.breathPhase);
      out.ParamBreath = Math.min(1, Math.max(0, wave * Math.min(1.4, config.breathAmp)));
    }
    if (config.ledPulse) {
      const pulse = 0.09 * Math.sin(this.elapsed * 2.55) + 0.03 * Math.sin(this.elapsed * 5.2);
      out.ParamCatEarGlow = Math.max(0, Math.min(1.5, out.ParamCatEarGlow + pulse));
    }
    if (config.autoBlink && allowAutoBlink) this.blink(dt, config.blinkInterval);
    else this.blinkPhase = -1;

    if (!config.enabled) {
      if (this.initialized || this.pending) this.clearMotion();
      out.ParamBustX = out.ParamBustY = 0;
      return out;
    }

    // Accumulate fractional frames. All input-driven controls remain live above 120 Hz.
    const interval = this.pending + dt;
    const steps = Math.floor(interval / STEP + 1e-9);
    this.pending = Math.max(0, interval - steps * STEP);
    if (steps) this.simulate(steps, this.initialized && dtRaw <= 0.05 ? 1 / interval : 0, config, externalForce);

    // Display clocks rarely divide 120 Hz exactly. Sample the remaining fraction
    // once so rounded timestamps do not alternate a held pose with a double step.
    const chain = this.chains, offset = this.pending;
    out.ParamHairFront = chain.front.sample(offset);
    out.ParamHairSide1 = chain.side.sample(offset);
    out.ParamHairSide2 = chain.side.sample(offset, 1);
    out.ParamHairBack1 = chain.back.sample(offset);
    out.ParamHairBack2 = chain.back.sample(offset, 1);
    out.ParamAhoge = chain.ahoge.sample(offset);
    out.ParamCatEarBounce = chain.ear.sample(offset);
    out.ParamEyeJellyX = chain.eyeX.sample(offset);
    out.ParamEyeJellyY = chain.eyeY.sample(offset);
    out.ParamLashWiggle = chain.lash.sample(offset);
    out.ParamSkirtSway = chain.skirt.sample(offset);
    out.ParamRibbonSway = chain.ribbon.sample(offset, 1);
    out.ParamTailSway = chain.tail.sample(offset, 2);
    const intensity = Number.isFinite(config.bustIntensity) ? Math.max(0, config.bustIntensity) : 1;
    const x = this.bustX + this.bustVX * offset;
    const y = this.bustY + this.bustVY * offset;
    out.ParamBustX = Math.tanh(x * intensity);
    out.ParamBustY = Math.tanh((y - 0.12 * x * x) * intensity);
    return out;
  }

  private blink(dt: number, interval: number): void {
    if (this.blinkPhase < 0) {
      this.blinkTimer -= dt;
      if (this.blinkTimer > 0) return;
      this.blinkPhase = -this.blinkTimer / 0.19;
      this.blinkTimer = Math.random() < 0.16 ? 0.28 : Math.max(1.2, interval * (0.65 + Math.random() * 0.7));
    } else {
      this.blinkPhase += dt / 0.19;
    }
    const phase = this.blinkPhase;
    if (phase >= 1) {
      this.blinkPhase = -1;
      return;
    }
    const closed = phase < 0.36
      ? Math.sin(phase / 0.36 * (Math.PI / 2))
      : Math.cos((phase - 0.36) / 0.64 * (Math.PI / 2));
    this.out.ParamEyeLOpen *= 1 - closed;
    this.out.ParamEyeROpen *= 1 - closed;
  }

  private lastStiffness = NaN;
  private lastDamping = NaN;
  private lastExpressive = false;

  private tune(k: number, d: number): void {
    if (this.lastStiffness === k && this.lastDamping === d && this.lastExpressive === this.expressive) return;
    this.lastStiffness = k;
    this.lastDamping = d;
    this.lastExpressive = this.expressive;
    const chain = this.chains;
    const bangsDamping = this.expressive ? d * 1.4 : d;
    const longDamping = this.expressive ? d * 1.7 : d;
    const accentDamping = this.expressive ? d * 2.25 : d;
    const eyeDamping = this.expressive ? 1.7 : 0.85;
    chain.front.tune(STEP, k, bangsDamping);
    chain.side.tune(STEP, k, longDamping);
    chain.back.tune(STEP, k, longDamping);
    chain.ahoge.tune(STEP, k, accentDamping);
    chain.ear.tune(STEP, k, longDamping);
    chain.eyeX.tune(STEP, 1, eyeDamping);
    chain.eyeY.tune(STEP, 1, eyeDamping);
    chain.lash.tune(STEP, 1, 1);
    chain.skirt.tune(STEP, k * 0.9, longDamping);
    chain.ribbon.tune(STEP, k * 0.85, accentDamping * 0.92);
    chain.tail.tune(STEP, k * 0.78, d * 0.82);
  }

  private simulate(steps: number, rate: number, config: PhysicsConfig, external?: PhysicsExternalForce): void {
    const out = this.out, prev = this.previous, chain = this.chains;
    const open = (out.ParamEyeLOpen + out.ParamEyeROpen) * 0.5;
    const vx = (out.ParamAngleX - prev.x) * rate;
    const vy = (out.ParamAngleY - prev.y) * rate;
    const vz = (out.ParamAngleZ - prev.z) * rate;
    const vbx = (out.ParamBodyAngleX - prev.bx) * rate;
    const vby = (out.ParamBodyAngleY - prev.by) * rate;
    const vbz = (out.ParamBodyAngleZ - prev.bz) * rate;
    const vBreath = (out.ParamBreath - prev.breath) * rate;
    const vgx = (out.ParamEyeBallX - prev.gazeX) * rate;
    const vgy = (out.ParamEyeBallY - prev.gazeY) * rate;
    const vEyeOpen = (open - prev.open) * rate;
    const gx = bounded(external?.gravityX, 1.2), gy = bounded(external?.gravityY, 1.2);
    const ix = bounded(external?.impulseX, 1.5), iy = bounded(external?.impulseY, 1.5);
    const { hairStiffness: k, hairDamping: d, clothIntensity: cloth, earBounce, eyeJellyIntensity: jelly } = config;
    this.tune(k, d);
    const hair = (-vx * 0.017 - vz * 0.025 - vbz * 0.032) * 16 - ix * 14;
    const ahoge = (-vx * 0.024 - vz * 0.038 + vy * 0.022) * 18 - ix * 16 + iy * 14;
    const perk = (out.ParamEyeLSmile + out.ParamEyeRSmile) * 0.1 + out.ParamEyeStarry * 0.28;
    const ear = ((-vy * 0.036 + Math.abs(vz) * 0.014) * 20 + iy * 14) * earBounce;
    const eyeX = ((-vgx * 0.95 - vx * 0.016 - vz * 0.018) * 18 - ix * 12) * jelly;
    const eyeY = ((-vgy * 0.95 + vy * 0.018 + vEyeOpen * 0.55) * 18 + iy * 12) * jelly;
    const lash = (vEyeOpen * 0.72 - vz * 0.018) * 16 * jelly;
    const skirt = ((-vbx * 0.042 - vbz * 0.055 - vx * 0.008) * 18 - ix * 16) * cloth;
    const tail = ((-vbx * 0.048 - vbz * 0.052) * 16 - ix * 14) * cloth;
    const fx = -vbx * 1.45 - vbz * 1.8 - vx * 0.25 - ix * 18;
    const fy = vby * 2.7 + vBreath * 13 + vy * 0.3 + iy * 22;

    // Linearly sample the support at each tick. Derivatives span the actual input interval.
    for (let i = steps - 1; i >= 0; i--) {
      const age = this.pending + i * STEP;
      const t = this.elapsed - age;
      prev.x = out.ParamAngleX - vx * age;
      prev.z = out.ParamAngleZ - vz * age;
      prev.bx = out.ParamBodyAngleX - vbx * age;
      prev.bz = out.ParamBodyAngleZ - vbz * age;
      prev.breath = out.ParamBreath - vBreath * age;
      const breeze = Math.sin(t * 1.45) * 0.042 + Math.sin(t * 2.7) * 0.014;
      const gust = Math.sin(t * 1.2 + 0.8) * 0.05;
      const lift = this.expressive ? (prev.breath - 0.5) * 0.04 : 0;
      const headTilt = prev.z / 30 * 0.72 + prev.bz / 15 * 0.35 + gx * 0.72;
      const bodyTilt = prev.bz / 12 * 0.52 - prev.bx / 15 * 0.25 + gx * 0.68;

      chain.front.tick(STEP, headTilt * 0.68 + breeze * 0.75, hair * 0.85);
      chain.side.tick(STEP, headTilt + breeze + lift, hair * 1.15);
      chain.back.tick(STEP, headTilt * 0.92 - prev.x / 30 * 0.25 + gust + lift, hair * 0.95);
      chain.ahoge.tick(STEP, headTilt * 0.85 + breeze * 1.6 + perk, ahoge);
      chain.ear.tick(STEP, ((prev.breath - 0.5) * 0.14 + gy * 0.16) * earBounce, ear);
      chain.eyeX.tick(STEP, 0, eyeX);
      chain.eyeY.tick(STEP, 0, eyeY);
      chain.lash.tick(STEP, 0, lash);
      chain.skirt.tick(STEP, (bodyTilt + gust * 0.65) * cloth, skirt);
      chain.ribbon.tick(STEP, (bodyTilt * 1.15 + breeze * 1.25 + lift * 2) * cloth, skirt * 1.32);

      const wave = Math.sin(t * 1.35) * 0.14 + Math.sin(t * 0.68 + 1.1) * 0.06 + (prev.breath - 0.5) * 0.12;
      const tailTilt = (prev.bz / 12 * 0.48 - prev.bx / 15 * 0.25 + gx * 0.65) * cloth + wave * (0.65 + 0.35 * cloth);
      chain.tail.tick(STEP, tailTilt, tail);
      this.stepBust(config, fx, fy, prev.bz / 12 * 0.22 + gx * 0.26, gy * 0.16);
    }
    prev.y = out.ParamAngleY - vy * this.pending;
    prev.by = out.ParamBodyAngleY - vby * this.pending;
    prev.gazeX = out.ParamEyeBallX - vgx * this.pending;
    prev.gazeY = out.ParamEyeBallY - vgy * this.pending;
    prev.open = open - vEyeOpen * this.pending;
    this.initialized = true;
  }

  private stepBust(config: PhysicsConfig, fx: number, fy: number, x: number, y: number): void {
    if (config.bustIntensity <= 0.0001) {
      this.bustX = this.bustVX = this.bustY = this.bustVY = 0;
      return;
    }
    const soft = Number.isFinite(config.bustSoftness) ? Math.max(0.4, Math.min(2, config.bustSoftness)) : 1;
    const ky = 150 / (soft * soft), kx = 118 / (soft * soft);
    const decay = Math.exp(-5.2 / soft * STEP);
    this.bustVY = (this.bustVY + (bounded(fy, ky * 1.4) + (y - this.bustY) * ky) * STEP) * decay;
    this.bustVX = (this.bustVX + (bounded(fx, kx * 1.4) + (x - this.bustX) * kx) * STEP) * decay;
    this.bustY += this.bustVY * STEP;
    this.bustX += this.bustVX * STEP;
    if (Math.abs(this.bustY) > 1.6) { this.bustY = bounded(this.bustY, 1.6); this.bustVY *= -0.3; }
    if (Math.abs(this.bustX) > 1.6) { this.bustX = bounded(this.bustX, 1.6); this.bustVX *= -0.3; }
  }
}
