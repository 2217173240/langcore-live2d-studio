export interface Vec2 {
  x: number;
  y: number;
}

/**
 * Evaluates a 4x4 Cubic Bezier Warp Deformer (16 control-point delta offsets in pixels)
 * at normalized local ArtMesh coordinates (u, v) in [0, 1]^2.
 *
 * V'(u, v) = V(u, v) + sum_{i=0..3} sum_{j=0..3} B_i(u) * B_j(v) * dP_{j,i}
 */
export function evalCubicWarpDelta(
  u: number,
  v: number,
  gridDx: Float32Array | number[], // length 16 (row-major 4x4: j*4 + i)
  gridDy: Float32Array | number[]  // length 16
): [number, number] {
  const out: [number, number] = [0, 0];
  evalCubicWarpDeltaInto(u, v, gridDx, gridDy, out);
  return out;
}

/**
 * Zero-GC variant of evalCubicWarpDelta that writes [dx, dy] into a preallocated output buffer.
 */
export function evalCubicWarpDeltaInto(
  u: number,
  v: number,
  gridDx: Float32Array | number[],
  gridDy: Float32Array | number[],
  out: Float32Array | [number, number]
): void {
  const su = 1 - u;
  const su2 = su * su;
  const u2 = u * u;
  const bu0 = su2 * su;
  const bu1 = 3 * su2 * u;
  const bu2 = 3 * su * u2;
  const bu3 = u2 * u;

  const sv = 1 - v;
  const sv2 = sv * sv;
  const v2 = v * v;
  const bv0 = sv2 * sv;
  const bv1 = 3 * sv2 * v;
  const bv2 = 3 * sv * v2;
  const bv3 = v2 * v;

  out[0] = evalGridAxis(gridDx, bu0, bu1, bu2, bu3, bv0, bv1, bv2, bv3);
  out[1] = evalGridAxis(gridDy, bu0, bu1, bu2, bu3, bv0, bv1, bv2, bv3);
}

function evalGridAxis(
  g: Float32Array | number[],
  bu0: number, bu1: number, bu2: number, bu3: number,
  bv0: number, bv1: number, bv2: number, bv3: number
): number {
  return (
    bv0 * (bu0 * g[0] + bu1 * g[1] + bu2 * g[2] + bu3 * g[3]) +
    bv1 * (bu0 * g[4] + bu1 * g[5] + bu2 * g[6] + bu3 * g[7]) +
    bv2 * (bu0 * g[8] + bu1 * g[9] + bu2 * g[10] + bu3 * g[11]) +
    bv3 * (bu0 * g[12] + bu1 * g[13] + bu2 * g[14] + bu3 * g[15])
  );
}

/**
 * Evaluates a 1D Cubic Bezier curve displacement along u in [0, 1].
 * Ideal for upper/lower eyelashes, double-eyelid creases, eyebrows, and AIUEO lips.
 */
export function evalBezierPath1D(
  u: number,
  p0: number,
  p1: number,
  p2: number,
  p3: number
): number {
  const s = 1 - u;
  const s2 = s * s;
  const t2 = u * u;
  return s2 * s * p0 + 3 * s2 * u * p1 + 3 * s * t2 * p2 + t2 * u * p3;
}

/** Root-to-tip chain. Each node inherits its parent's motion. */
export interface PendulumNodeConfig {
  length: number;       // effective segment length (longer = slower, wider arc)
  reaction: number;     // responsiveness to input/parent impulse
  damping: number;      // air resistance / convergence speed
  stiffness: number;    // gravity/restoring stiffness
  scale: number;        // output multiplier
}

export class Pendulum {
  angle = 0;
  vel = 0;
  k = 0;
  decay = 1;
  readonly config: PendulumNodeConfig;

  constructor(config: PendulumNodeConfig) { this.config = config; }

  reset(): void {
    this.angle = this.vel = 0;
  }

  tune(dt: number, stiffness: number, damping: number): void {
    this.k = this.config.stiffness * stiffness / Math.max(0.35, this.config.length);
    this.decay = Math.exp(-this.config.damping * damping * dt);
  }

  tick(dt: number, target: number, impulse: number): void {
    const force = (target - this.angle) * this.k + impulse * this.config.reaction;
    this.vel = (this.vel + force * dt) * this.decay;
    this.angle += this.vel * dt;
    if (Math.abs(this.angle) > 1.35) {
      this.angle = Math.sign(this.angle) * 1.35;
      this.vel = 0;
    }
  }

  sample(offset: number, limit = 1.2): number {
    return Math.max(-limit, Math.min(limit, (this.angle + this.vel * offset) * this.config.scale));
  }
}

export class MultiPendulumChain {
  private readonly nodes: Pendulum[];

  constructor(configs: PendulumNodeConfig[]) {
    this.nodes = configs.map(config => new Pendulum(config));
  }

  public reset(): void {
    for (const n of this.nodes) n.angle = n.vel = 0;
  }

  /** Advance the chain and return its root-to-tip displacements. */
  public step(
    dt: number,
    targetAngle: number,
    rootImpulse: number,
    stiffnessMult = 1,
    dampingMult = 1
  ): number[] {
    this.advance(dt, targetAngle, rootImpulse, stiffnessMult, dampingMult);
    return this.getOutputs();
  }

  public stepInto(
    dt: number,
    targetAngle: number,
    rootImpulse: number,
    stiffnessMult = 1,
    dampingMult = 1,
    out: Float32Array | number[]
  ): void {
    this.advance(dt, targetAngle, rootImpulse, stiffnessMult, dampingMult);
    for (let i = 0; i < this.nodes.length; i++) out[i] = this.sample(0, i, 1.25);
  }

  /** Integrate one simulation interval without publishing an intermediate frame. */
  public advance(dt: number, targetAngle: number, rootImpulse: number, stiffnessMult: number, dampingMult: number): void {
    this.tune(dt, stiffnessMult, dampingMult);
    this.tick(dt, targetAngle, rootImpulse);
  }

  public tune(dt: number, stiffnessMult: number, dampingMult: number): void {
    for (const node of this.nodes) node.tune(dt, stiffnessMult, dampingMult);
  }

  public tick(dt: number, targetAngle: number, rootImpulse: number): void {
    let parentAccel = rootImpulse;
    let parentAngle = targetAngle;

    for (let i = 0; i < this.nodes.length; i++) {
      const st = this.nodes[i];
      const before = st.angle;
      st.tick(dt, parentAngle, parentAccel);
      if (i + 1 < this.nodes.length) {
        const segVel = (st.angle - before) / Math.max(0.001, dt);
        parentAccel = parentAccel * 0.45 + segVel * 0.95;
        parentAngle = st.angle * 0.85 + targetAngle * 0.15;
      }
    }
  }

  /** Model channels use ±1.2. Raw step/getOutputs callers retain the legacy ±1.25 range. */
  public sample(offset: number, index = 0, limit = 1.2): number {
    return this.nodes[index].sample(offset, limit);
  }

  public getOutputs(): number[] {
    return this.nodes.map((_, i) => this.sample(0, i, 1.25));
  }
}

/** One-Euro adaptive low-pass filter (Casiez et al., CHI 2012). */
export class OneEuroFilter {
  private xPrev: number | null = null;
  private dxPrev = 0;
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;

  constructor(minCutoff = 1.6, beta = 0.06, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  public setParams(minCutoff: number, beta: number): void {
    this.minCutoff = minCutoff;
    this.beta = beta;
  }

  public reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
  }

  public filter(x: number, dt: number): number {
    if (this.xPrev === null) {
      this.xPrev = x;
      return x;
    }
    dt = Math.max(0.001, dt);
    const dx = (x - this.xPrev) / dt;
    const ad = this.alpha(this.dCutoff, dt);
    const dxHat = ad * dx + (1 - ad) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = this.alpha(cutoff, dt);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}
