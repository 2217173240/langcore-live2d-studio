import type { PartRect, RigManifest } from '../types/live2d.ts';
import { PartRole } from './partRole.ts';
import { HAIR_GRID, HAIR_KEYFORMS, hairKeyformOffset, type HairKind } from './hairKeyforms.ts';

// Orthographic head in the illustration's eye-line coordinate frame.
// The shared cap is the rest surface for ear sockets, crown and hair roots.
// Distance from eye line to the lower face silhouette in interocular units.
// Measured from the alpha boundary in each bundled illustration's local axes.

// Head yaw at ParamAngleX = 30. The far eye of reference rigs keeps about half its width.
export const TURN_RAD = 0.66;

// Outline of a turned face, measured on a hand-rigged reference model: how far
// each edge moves when the head turns, relative to the same pitch without the
// turn, at the heights in TURN_ROWS (forehead -> chin tip), in units of the front
// face width. Rows: AngleY -30, -15, 0, 15, 30, each at AngleX 15 then 30. Level,
// the near side flattens into the side of the head and the jaw becomes one
// diagonal; looking up the turn barely reshapes the face, looking down it does so
// more. The chin tip swings about 27% of the face width at every pitch, but over
// the last few percent of the height only, so the rows thicken toward the chin:
// spread over a coarser step the swing shears the jaw into a jutting wedge.
export const TURN_ROWS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.94, 0.97, 0.99, 1] as const;
export const TURN_NEAR: readonly (readonly number[])[] = [
  [0.172, 0.173, 0.176, 0.166, 0.134, 0.109, 0.101, 0.097, 0.094, 0.092, 0.088, 0.097, 0.111, 0.128, 0.133], // AngleX 15, AngleY -30
  [0.268, 0.33, 0.34, 0.331, 0.286, 0.228, 0.205, 0.198, 0.189, 0.188, 0.179, 0.199, 0.232, 0.257, 0.275], // AngleX 30, AngleY -30
  [0.117, 0.143, 0.151, 0.149, 0.13, 0.108, 0.09, 0.081, 0.083, 0.087, 0.09, 0.105, 0.113, 0.13, 0.136], // AngleX 15, AngleY -15
  [0.182, 0.276, 0.298, 0.294, 0.268, 0.219, 0.181, 0.163, 0.169, 0.177, 0.181, 0.206, 0.23, 0.263, 0.282], // AngleX 30, AngleY -15
  [0.055, 0.114, 0.13, 0.131, 0.124, 0.107, 0.082, 0.063, 0.072, 0.08, 0.092, 0.104, 0.119, 0.131, 0.145], // AngleX 15, AngleY 0
  [0.111, 0.228, 0.26, 0.262, 0.251, 0.214, 0.163, 0.127, 0.143, 0.158, 0.179, 0.205, 0.231, 0.265, 0.282], // AngleX 30, AngleY 0
  [0.013, 0.065, 0.082, 0.087, 0.087, 0.073, 0.058, 0.046, 0.053, 0.06, 0.069, 0.078, 0.099, 0.126, 0.139], // AngleX 15, AngleY 15
  [0.009, 0.124, 0.163, 0.175, 0.175, 0.153, 0.121, 0.095, 0.099, 0.109, 0.119, 0.133, 0.175, 0.233, 0.273], // AngleX 30, AngleY 15
  [-0.056, 0.016, 0.038, 0.048, 0.049, 0.042, 0.034, 0.034, 0.038, 0.043, 0.046, 0.048, 0.081, 0.125, 0.14], // AngleX 15, AngleY 30
  [-0.108, 0.03, 0.07, 0.096, 0.102, 0.096, 0.076, 0.068, 0.064, 0.067, 0.07, 0.057, 0.073, 0.163, 0.226], // AngleX 30, AngleY 30
];
export const TURN_FAR: readonly (readonly number[])[] = [
  [0.13, 0.056, 0.025, 0.012, 0.007, 0.012, 0.017, 0.041, 0.062, 0.072, 0.081, 0.091, 0.108, 0.121, 0.127], // AngleX 15, AngleY -30
  [0.216, 0.115, 0.08, 0.065, 0.062, 0.067, 0.071, 0.114, 0.148, 0.159, 0.177, 0.196, 0.225, 0.249, 0.264], // AngleX 30, AngleY -30
  [0.054, 0.034, 0.011, 0.002, 0.002, 0.005, 0.01, 0.033, 0.056, 0.063, 0.072, 0.084, 0.107, 0.121, 0.13], // AngleX 15, AngleY -15
  [0.126, 0.08, 0.056, 0.049, 0.05, 0.057, 0.06, 0.097, 0.136, 0.143, 0.163, 0.185, 0.22, 0.248, 0.266], // AngleX 30, AngleY -15
  [0.037, 0.006, -0.005, -0.006, -0.004, 0.002, 0.007, 0.023, 0.05, 0.056, 0.061, 0.081, 0.104, 0.121, 0.129], // AngleX 15, AngleY 0
  [0.081, 0.033, 0.028, 0.032, 0.037, 0.048, 0.051, 0.08, 0.125, 0.131, 0.139, 0.173, 0.213, 0.251, 0.266], // AngleX 30, AngleY 0
  [-0.022, -0.042, -0.048, -0.048, -0.039, -0.034, -0.021, 0.004, 0.034, 0.039, 0.041, 0.063, 0.096, 0.117, 0.129], // AngleX 15, AngleY 15
  [-0.029, -0.061, -0.059, -0.049, -0.032, -0.022, -0.005, 0.049, 0.093, 0.097, 0.11, 0.15, 0.208, 0.249, 0.267], // AngleX 30, AngleY 15
  [-0.038, -0.079, -0.086, -0.083, -0.067, -0.063, -0.046, -0.017, 0.015, 0.024, 0.03, 0.048, 0.078, 0.113, 0.132], // AngleX 15, AngleY 30
  [-0.088, -0.141, -0.133, -0.116, -0.09, -0.077, -0.046, 0.02, 0.06, 0.067, 0.087, 0.13, 0.192, 0.248, 0.272], // AngleX 30, AngleY 30
];

export function sampleRows(t: readonly number[], f: number): number {
  f = Math.max(0, Math.min(1, f));
  let i = 0;
  while (i < TURN_ROWS.length - 2 && TURN_ROWS[i + 1] < f) i++;
  const g0 = TURN_ROWS[i], g1 = TURN_ROWS[i + 1];
  return t[i] + (t[i + 1] - t[i]) * (f - g0) / (g1 - g0);
}

function turnRow(t: readonly (readonly number[])[], row: number, a: number, f: number): number {
  const half = sampleRows(t[row * 2], f);
  return a <= 0.5 ? half * a * 2 : half + (sampleRows(t[row * 2 + 1], f) - half) * (a * 2 - 1);
}

/** Edge shift toward the turn at height f, for |yaw| and pitch in [-1, 1]. */
export function turnShift(t: readonly (readonly number[])[], yaw: number, pitch: number, f: number): number {
  const a = Math.min(1, Math.abs(yaw));
  const pt = (Math.max(-1, Math.min(1, pitch)) + 1) * 2;
  const pi = Math.min(3, Math.floor(pt)), pf = pt - pi;
  const lo = turnRow(t, pi, a, f);
  return lo + (turnRow(t, pi + 1, a, f) - lo) * pf;
}

// How far painted features swing with the turn, by pitch (AngleY -30 ... 30),
// relative to a level head. Looking up, the face plane tips back and the features
// travel a shorter arc; looking down they travel a longer one.
export const EYE_SWAY = [1.11, 1.02, 0.955, 0.79, 0.63] as const;
export const NOSE_SWAY = [1.13, 1.05, 0.99, 0.88, 0.79] as const;
export const MOUTH_SWAY = [1.08, 1.04, 0.99, 0.93, 0.875] as const;

// Tilt of the eye line per unit turn and pitch when the head is turned and tipped at
// once. A rigid ball would mirror it between up and down; the reference rig instead
// lifts the far side in both, barely when looking up and steeply when looking down.
export const TILT_UP = 0.154;
export const TILT_DOWN = 0.906;

// How the upper body of a shoulder rig follows the body angles, in eye spans, measured
// on the reference rig. A sideways lean swings it about half as far as the generic rig
// does and sinks it a little; leaning forward it sinks like a bow while leaning back
// barely lifts it, and the chest moves a little further than the head above it.
export const BODY_ROLL_SWING = 0.54;
export const BODY_ROLL_SINK = 0.0041; // per degree of sideways lean
export const BODY_BOW_SINK = 0.43; // at full forward lean
export const BODY_BACK_RISE = 0.10; // at full backward lean
export const BODY_PITCH_NECK = 0.04; // head against chest, at full lean either way
export const BODY_UPPER = 0.8; // part of the upper span, up from the hips, over which the lean builds

// Vertical squeeze of the eyes about the eye line, per unit of pitch, after the reference
// rig: looking up they hold their height, looking down the lids narrow them.
export const EYE_OPEN_UP = -0.016;
export const EYE_OPEN_DOWN = 0.111;
// Added on a full turn, for the eye turning away and the one turning toward the viewer.
export const EYE_FAR_UP = 0.064;
export const EYE_FAR_DOWN = 0.075;
export const EYE_NEAR_DOWN = 0.032;

// Width of a fully turned face relative to the front view. The turn foreshortens
// linearly with the angle, the way a rig blends its front and side keyframes: half
// way round the face is already half as narrowed, so even a small turn reads as one.
export const TURN_SQUEEZE = 0.717;
// How far above its root, in spans, a cat ear meets the crown it moves with.
export const CAT_EAR_SEAT = 0.5;

// Bounds of the reference short-hair keyform grid in eye-span coordinates (see hairKeyforms.ts).
// Back and side hair extending past this envelope attenuates smoothly toward zero so long hair
// below the chin never suffers hard-clamped shear distortion while short hair stays bit-identical.
// Below the chin the hair has left the skull: over one skull radius (half the grid's height) it
// hands off from the keyform to the neck's carry alone, the head's rigid motion.
export const HAIR_GRID_MAX_ABS_U = 2.4;
export const HAIR_GRID_MAX_V = 1.6;
export const HAIR_ATTEN_END_ABS_U = 4.2;
export const HAIR_ATTEN_END_V = HAIR_GRID_MAX_V + HAIR_GRID.height / 2;

/**
 * Hair and headwear move by the reference rig's hair keyforms. Cat ears stand on the
 * fringe's crown; other headwear follows the reference's headdress.
 */
export function hairKindOf(role: PartRole): HairKind | null {
  switch (role) {
    case PartRole.HAIR_BANGS:
    case PartRole.CAT_EAR: return 'bangs';
    case PartRole.HAIR_SIDE: return 'side';
    case PartRole.BACK_HAIR_WARP:
    case PartRole.HAIR_BACK_STRAND: return 'back';
    case PartRole.AHOGE:
    case PartRole.HEAD_FIN:
    case PartRole.MAID_HEADDRESS:
    case PartRole.PROP_HEAD: return 'headwear';
    default: return null;
  }
}

export interface AlphaMap {
  w: number;
  h: number;
  data: Uint8Array;
}

/** Front-view face outline in the eye-line frame (interocular span units). */
export interface FaceProfile {
  v0: number;
  step: number;
  L: Float32Array;
  R: Float32Array;
  top: number;
  bot: number;
  width: number;
  /** Outermost left and right edges over all rows. */
  left: number;
  right: number;
}

export type SkullManifest = Pick<RigManifest, 'eyeLCenter' | 'eyeRCenter' | 'mouthCenter'> & {
  faceTurn?: RigManifest['faceTurn'];
};

export function readAlpha(img: HTMLImageElement): AlphaMap | null {
  try {
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h || typeof document === 'undefined') return null;
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, w, h).data;
    const a = new Uint8Array(w * h);
    for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
    return { w, h, data: a };
  } catch {
    return null;
  }
}

/**
 * For every vertex, the signed distance (canvas px, + inside) to an alpha map's half-alpha
 * contour and the contour's inward normal at the nearest point, as [d, nx, ny] triples.
 */
export function outlineDistances(alpha: AlphaMap, bounds: PartRect, verts: Float32Array): Float32Array {
  const { w, h, data } = alpha;
  const sx = bounds.w / w, sy = bounds.h / h;
  const at = (i: number, j: number) =>
    data[Math.max(0, Math.min(h - 1, j)) * w + Math.max(0, Math.min(w - 1, i))];
  const pts: number[] = [];
  const push = (fi: number, fj: number, i: number, j: number) => {
    // Inward normal: up the alpha gradient, in canvas units.
    let gx = (at(i + 1, j) - at(i - 1, j)) / sx;
    let gy = (at(i, j + 1) - at(i, j - 1)) / sy;
    const g = Math.hypot(gx, gy);
    if (g < 1e-6) return;
    gx /= g;
    gy /= g;
    pts.push(bounds.x + (fi + 0.5) * sx, bounds.y + (fj + 0.5) * sy, gx, gy);
  };
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const a = data[j * w + i] - 127.5;
      if (i + 1 < w) {
        const b = data[j * w + i + 1] - 127.5;
        if ((a < 0) !== (b < 0)) push(i + a / (a - b), j, a > b ? i : i + 1, j);
      }
      if (j + 1 < h) {
        const b = data[(j + 1) * w + i] - 127.5;
        if ((a < 0) !== (b < 0)) push(i, j + a / (a - b), i, a > b ? j : j + 1);
      }
    }
  }
  const out = new Float32Array((verts.length / 2) * 3);
  for (let v = 0, o = 0; v < verts.length; v += 2, o += 3) {
    const x = verts[v], y = verts[v + 1];
    let best = Infinity, k = -1;
    for (let q = 0; q < pts.length; q += 4) {
      const dd = (x - pts[q]) ** 2 + (y - pts[q + 1]) ** 2;
      if (dd < best) {
        best = dd;
        k = q;
      }
    }
    if (k < 0) {
      out[o] = 1e9;
      continue;
    }
    out[o] = (x - pts[k]) * pts[k + 2] + (y - pts[k + 1]) * pts[k + 3];
    out[o + 1] = pts[k + 2];
    out[o + 2] = pts[k + 3];
  }
  return out;
}

export function sampleTable(t: readonly number[], f: number): number {
  const x = Math.max(0, Math.min(1, f)) * (t.length - 1);
  const i = Math.min(t.length - 2, Math.floor(x));
  return t[i] + (t[i + 1] - t[i]) * (x - i);
}

export class SkullSurface {
  chin = 1;
  mouth = 0.6;
  eyeAngle = 0;
  active = false;
  x = 0;
  y = 0;
  private cx = 0;
  private cy = 0;
  private c = 1;
  private s = 0;
  private size = 1;
  private sinX = 0;
  private cosX = 1;
  private sinY = 0;
  private cosY = 1;
  private yaw = 0;
  private pitch = 0;
  private du = 0;
  private dv = 0;
  profile: FaceProfile | null = null;
  /** Sideways shift of the face toward the turn, in span units. */
  pivotU = 0;
  /** Sideways shift the neck gives the whole head, in span units. */
  neckU = 0;
  /** Vertical shift the neck gives the whole head when it pitches, in span units. */
  neckV = 0;
  private readonly hair = { du: 0, dv: 0 };
  private readonly edgeBuf = new Float32Array(2);
  /** Where a rigid part takes its offset, in span units; NaN to offset each point. */
  private anchorU = NaN;
  private anchorV = NaN;

  /** Moves a rigid part as one piece with the hair at a canvas point, raised by lift spans. */
  anchorAt(x: number, y: number, lift: number): void {
    this.anchorU = ((x - this.cx) * this.c + (y - this.cy) * this.s) / this.size;
    this.anchorV = (-(x - this.cx) * this.s + (y - this.cy) * this.c) / this.size - lift;
  }

  clearAnchor(): void {
    this.anchorU = this.anchorV = NaN;
  }

  /** Traces the front-view face outline row by row in the eye-line frame. */
  buildProfile(a: AlphaMap, b: { x: number; y: number; w: number; h: number }): FaceProfile | null {
    if (!this.active) return null;
    const corners = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]];
    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
    for (const [x, y] of corners) {
      const u = ((x - this.cx) * this.c + (y - this.cy) * this.s) / this.size;
      const v = (-(x - this.cx) * this.s + (y - this.cy) * this.c) / this.size;
      uMin = Math.min(uMin, u); uMax = Math.max(uMax, u);
      vMin = Math.min(vMin, v); vMax = Math.max(vMax, v);
    }
    const step = 0.02, du = 0.008;
    const n = Math.ceil((vMax - vMin) / step) + 1;
    const L = new Float32Array(n).fill(NaN), R = new Float32Array(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      const v = vMin + i * step;
      for (let u = uMin; u <= uMax; u += du) {
        const x = this.cx + (u * this.c - v * this.s) * this.size;
        const y = this.cy + (u * this.s + v * this.c) * this.size;
        const px = Math.floor((x - b.x) / b.w * a.w), py = Math.floor((y - b.y) / b.h * a.h);
        if (px < 0 || py < 0 || px >= a.w || py >= a.h || a.data[py * a.w + px] < 128) continue;
        if (Number.isNaN(L[i])) L[i] = u;
        R[i] = u;
      }
    }
    let first = -1, last = -1;
    for (let i = 0; i < n; i++) if (!Number.isNaN(L[i])) { if (first < 0) first = i; last = i; }
    if (first < 0 || last - first < 10) return null;
    const m = last - first + 1;
    const pl = new Float32Array(m), pr = new Float32Array(m);
    let width = 0, left = Infinity, right = -Infinity;
    for (let i = 0; i < m; i++) {
      const k = first + i;
      pl[i] = Number.isNaN(L[k]) ? pl[i - 1] : L[k];
      pr[i] = Number.isNaN(R[k]) ? pr[i - 1] : R[k];
      width = Math.max(width, pr[i] - pl[i]);
      left = Math.min(left, pl[i]);
      right = Math.max(right, pr[i]);
    }
    const v0 = vMin + first * step;
    return { v0, step, L: pl, R: pr, top: v0, bot: v0 + (m - 1) * step, width, left, right };
  }

  /** Zero-allocation front-view outline edges at height v, written as [left, right] at out[offset..offset+1]. */
  edgesAtInto(v: number, out: Float32Array, offset = 0): void {
    const p = this.profile!;
    const t = Math.max(0, Math.min(p.L.length - 1, (v - p.v0) / p.step));
    const i = Math.min(p.L.length - 2, Math.floor(t)), f = t - i;
    out[offset] = p.L[i] + (p.L[i + 1] - p.L[i]) * f;
    out[offset + 1] = p.R[i] + (p.R[i + 1] - p.R[i]) * f;
  }

  /** Front-view outline edges at height v. */
  edgesAt(v: number): [number, number] {
    this.edgesAtInto(v, this.edgeBuf);
    return [this.edgeBuf[0], this.edgeBuf[1]];
  }

  prepare(m: SkullManifest, span: number, yaw: number, pitch: number): void {
    this.active = span > 0;
    if (!this.active) return;
    const [a, b] = m.eyeLCenter, [d, e] = m.eyeRCenter;
    this.cx = (a + d) / 2;
    this.cy = (b + e) / 2;
    this.size = span;
    const angle = Math.atan2(b - e, a - d);
    this.c = Math.cos(angle);
    this.s = Math.sin(angle);
    this.chin = m.faceTurn?.chinHeight ?? 1;
    this.mouth = Math.max(
      0.35,
      ((m.mouthCenter[1] - this.cy) * this.c - (m.mouthCenter[0] - this.cx) * this.s) / span
    );
    this.eyeAngle = angle;
    this.yaw = yaw;
    this.pitch = pitch;
    const lift = pitch * 0.295;
    const turn = Math.min(1, Math.abs(yaw));
    this.sinX = Math.sin(TURN_RAD) * Math.sign(yaw) * turn;
    this.cosX = 1 - (1 - TURN_SQUEEZE) * turn;
    this.sinY = Math.sin(lift);
    this.cosY = Math.cos(lift);
  }

  private smooth(t: number): number {
    t = Math.max(0, Math.min(1, t));
    return t * t * (3 - 2 * t);
  }

  strandWeight(x: number, y: number): number {
    return this.smooth(((-(x - this.cx) * this.s + (y - this.cy) * this.c) / this.size + 0.55) / 1.4);
  }

  project(x: number, y: number, role: PartRole, feature: boolean, depthOverride = NaN): void {
    if (!this.yaw && !this.pitch) { this.x = x; this.y = y; return; }
    const u = ((x - this.cx) * this.c + (y - this.cy) * this.s) / this.size;
    const v = (-(x - this.cx) * this.s + (y - this.cy) * this.c) / this.size;
    this.offset(u, v, role, feature, depthOverride);
    let du = this.du;
    const dv = this.dv;
    const p = this.profile;
    // Blush is paint on the cheek: it narrows with the face instead of spilling past it.
    const faceRole = role === PartRole.FACE_BASE || role === PartRole.FACE_EXTRA || role === PartRole.BLUSH;
    if (Number.isNaN(depthOverride) && p && this.yaw && (faceRole || role === PartRole.EAR)) {
      // Rotation alone slides a front-view face sideways. Reshape its outline row by
      // row into the turned silhouette and carry the interior along with each edge.
      this.edgesAtInto(v, this.edgeBuf);
      const l0 = this.edgeBuf[0];
      const r0 = this.edgeBuf[1];
      const f = (v - p.top) / (p.bot - p.top);
      const yaw = this.yaw, w = p.width * Math.sign(yaw);
      const near = turnShift(TURN_NEAR, yaw, this.pitch, f);
      const far = turnShift(TURN_FAR, yaw, this.pitch, f);
      // Targets are relative to the same pitch without the turn.
      this.offsetLevel(l0, v, role);
      let targetL = this.du + w * (yaw > 0 ? near : far) - this.pivotU;
      this.offsetLevel(r0, v, role);
      let targetR = this.du + w * (yaw > 0 ? far : near) - this.pivotU;
      // A turn narrows a row but never folds it. At the chin tip the rows are a few
      // pixels wide, less than the measured difference between their edge shifts.
      const w0 = r0 - l0;
      const fold = 0.35 * w0 - (w0 + targetR - targetL);
      if (fold > 0) {
        targetL -= fold / 2;
        targetR += fold / 2;
      }
      this.offset(l0, v, role, false);
      const cL = targetL - this.du;
      this.offset(r0, v, role, false);
      const cR = targetR - this.du;
      // Wide rows: the edges reshape the silhouette while the middle of the face keeps
      // its rotation. Narrow rows toward the chin move as one piece between their
      // edges; otherwise the middle of the chin tip lags a few pixels behind both
      // edges and the line art there pinches into a notch.
      const t = (u - l0) / Math.max(1e-3, w0);
      let corr = cL * (1 - this.smooth(t / 0.65)) + cR * this.smooth((t - 0.35) / 0.65);
      const narrow = 1 - this.smooth((w0 / p.width - 0.25) / 0.45);
      if (narrow > 0) {
        const tu = (u - (l0 + r0) / 2) / Math.max(w0, 0.12 * p.width) + 0.5;
        corr += (cL + (cR - cL) * this.smooth(tu) - corr) * narrow;
      }
      if (!faceRole) {
        const outside = Math.max(l0 - u, u - r0, 0);
        corr *= (1 - this.smooth(outside / 0.6)) * (1 - this.smooth((v - p.bot) / 0.5));
      }
      du += corr;
    }
    this.x = x + (du * this.c - dv * this.s) * this.size;
    this.y = y + (du * this.s + dv * this.c) * this.size;
  }

  /** offset() for the same pitch with the head facing forward. */
  private offsetLevel(u: number, v: number, role: PartRole): void {
    const { sinX, cosX, yaw } = this;
    this.sinX = 0;
    this.cosX = 1;
    this.yaw = 0;
    this.offset(u, v, role, false);
    this.sinX = sinX;
    this.cosX = cosX;
    this.yaw = yaw;
  }

  private offset(u: number, v: number, role: PartRole, feature: boolean, depthOverride = NaN): void {
    const hasDepthOverride = !Number.isNaN(depthOverride);
    const kind = hasDepthOverride ? null : hairKindOf(role);
    if (kind) {
      const anchored = !Number.isNaN(this.anchorU);
      if (anchored) {
        u = this.anchorU;
        v = this.anchorV;
      }
      // Offsets are measured on the canvas; the neck has already carried the head. An anchored
      // part stands on the edge of the crown: its band runs down the side of the head, so
      // turning it with the middle of the crown would swing that band out past the fringe.
      hairKeyformOffset(HAIR_KEYFORMS[kind], u, v, this.yaw, this.pitch, this.hair, anchored);
      let du = this.hair.du - this.neckU;
      let dv = this.hair.dv - this.neckV;
      if ((kind === 'back' || kind === 'side') && (Math.abs(u) > HAIR_GRID_MAX_ABS_U || v > HAIR_GRID_MAX_V)) {
        const absU = Math.abs(u);
        const uAtten = absU > HAIR_GRID_MAX_ABS_U
          ? 1 - this.smooth((absU - HAIR_GRID_MAX_ABS_U) / (HAIR_ATTEN_END_ABS_U - HAIR_GRID_MAX_ABS_U))
          : 1;
        if (v > HAIR_GRID_MAX_V) {
          // Cubic Hermite from the edge row, keeping its slope, so the strand bends without a crease.
          hairKeyformOffset(HAIR_KEYFORMS[kind], u, HAIR_GRID_MAX_V - HAIR_GRID.step, this.yaw, this.pitch,
            this.hair, anchored);
          const len = HAIR_ATTEN_END_V - HAIR_GRID_MAX_V;
          const t = Math.min(1, (v - HAIR_GRID_MAX_V) / len);
          const keep = 1 - this.smooth(t), lean = len * t * (1 - t) * (1 - t) / HAIR_GRID.step;
          du = du * keep + (du - this.hair.du + this.neckU) * lean;
          dv = dv * keep + (dv - this.hair.dv + this.neckV) * lean;
        }
        du *= uAtten;
        dv *= uAtten;
      }
      this.du = du;
      this.dv = dv;
      return;
    }
    const cap = 1 - this.smooth((v + 1.0) / 0.85);
    const side = Math.min(1.24, Math.abs(u));
    const rim = this.smooth((side - 0.56) / 0.53);
    const jaw = this.smooth((v - 0.18) / 0.83);
    const shell = 0.32 - 0.12 * side * side;
    const temple = 0.28 + 0.06 * jaw;
    const cheek = temple + (1 - rim) * (0.43 - 0.28 * jaw);
    let z = temple;
    let curvature = 0;
    if (hasDepthOverride) {
      z = depthOverride;
    } else {
      if (feature || role === PartRole.BLUSH) {
        const lipsZ =
          (role >= PartRole.MOUTH_CLOSED && role <= PartRole.MOUTH_GENERIC) ||
          role === PartRole.MOUTH_TONGUE_OUT;
        z = 0.83 - 0.42 * side * side - 0.12 * jaw
          + (role === PartRole.NOSE ? 0.12 : lipsZ ? 0.07 : 0);
        curvature = 1;
      } else if (role === PartRole.FACE_BASE || role === PartRole.FACE_EXTRA) {
        z = cheek;
        curvature = 0.6;
      } else if (role === PartRole.EAR) {
        z = cheek;
      } else {
        z = 0.39;
      }
      z += (shell - z) * cap;
    }
    // Rotate around the skull, retaining volume at the silhouette.
    const h = v + 0.34;
    const dz = z * this.cosY + h * this.sinY * 0.24;
    // Painted features foreshorten as a whole; only the face silhouette keeps its rim.
    const flatten = !hasDepthOverride && (feature || role === PartRole.BLUSH) ? 1
      : 0.42 + 0.58 * curvature * (1 - rim) * (1 - cap);
    let du = u * (this.cosX - 1) * flatten + dz * this.sinX + this.pivotU;
    // Lean of the face's horizontal lines; positive lowers the side toward +u.
    const tilt = -this.sinX * (TILT_UP * Math.max(0, this.sinY) + TILT_DOWN * Math.max(0, -this.sinY));
    let dv = h * (this.cosY - 1) * 0.65 - z * this.sinY + tilt * u * 0.74;
    // Correct the silhouette separately from the rotation of the visible features.
    if (!hasDepthOverride) {
    const up = Math.max(0, this.pitch), down = Math.max(0, -this.pitch);
    const depth = this.chin;
    const lower = this.smooth((v / depth - 0.25) / 0.73);
    const turn = this.yaw;
    const cross = tilt * u;
    // Looking up while turned, the jaw is seen from below as a shallow flat curve:
    // the chin lifts instead of sliding down toward the turn.
    const a = Math.min(1, Math.abs(turn));
    const chinLift = depth * up * a * (1.6 - 0.6 * a) * lower;
    if (feature || role === PartRole.BLUSH) {
      const nose = role === PartRole.NOSE;
      const lips =
        (role >= PartRole.MOUTH_CLOSED && role <= PartRole.MOUTH_GENERIC) ||
        role === PartRole.MOUTH_TONGUE_OUT;
      if (feature) {
        const sway = sampleTable(nose ? NOSE_SWAY : lips ? MOUTH_SWAY : EYE_SWAY, (this.pitch + 1) / 2);
        du += dz * this.sinX * (sway - 1);
      }
      const center = lips ? this.mouth : nose ? this.mouth * 0.5 : 0;
      // The eyes keep their opening looking up and narrow looking down, as the lids close
      // over the eyeball; the rest of the face foreshortens both ways. Turned, the far eye
      // narrows looking up and keeps more of its opening looking down than the near one.
      const eye = role >= PartRole.EYE_SCLERA && role <= PartRole.EYE_GENERIC;
      const farEye = this.smooth((u * Math.sign(this.yaw) + 0.2) / 0.4);
      const turned = Math.min(1, Math.abs(this.yaw));
      const eyeOpen = EYE_OPEN_UP * up + EYE_OPEN_DOWN * down
        + turned * (farEye * (EYE_FAR_UP * up - EYE_FAR_DOWN * down) + (1 - farEye) * EYE_NEAR_DOWN * down);
      const foreshorten = (v - center) * (eye ? eyeOpen : 0.11 * up * up + 0.095 * down * down);
      // Preserve the contour of each eye; arc the entire eye line around the skull.
      const arc = Math.min(1, side * side);
      const rise = nose ? 0.16 : lips ? 0.145 : 0.125;
      const fall = nose ? 0.23 : lips ? 0.20 : 0.225;
      dv = depth * ((fall - 0.066 * arc) * down - (rise - 0.095 * arc) * up)
        - foreshorten + cross - 0.07 * chinLift;
      if (role >= PartRole.EYE_IRIS && role <= PartRole.EYE_STARRY) {
        dv += depth * (0.022 * down - 0.012 * up);
      }
      du += turn * (nose ? 0.058 : lips ? 0.04 : 0.01);
      du -= u * (0.035 * up * up + 0.018 * down * down);
    } else if (role === PartRole.FACE_BASE || role === PartRole.FACE_EXTRA || role === PartRole.EAR) {
      const cheekBand = this.smooth((v / depth + 0.26) / 0.70);
      const contour = this.smooth((v / depth - 0.55) / 0.45);
      const faceWeight = (1 - cap) * (1 - this.smooth((side - 1.06) / 0.34))
        * (1 - this.smooth((v / depth - 0.96) / 0.42));
      // Looking up, the chin stays nearly put while the features rise, so the
      // mouth-to-chin span opens.
      const jawY = depth * (down * (0.17 - 0.115 * lower) - up * (0.20 - 0.235 * lower))
        * (1 - 0.8 * rim) + (this.sinY > 0 ? cross * (1 - lower) : cross * (1 - 0.6 * lower)) - 0.09 * chinLift;
      dv += faceWeight * (jawY - dv);
      // Looking up shows the underside of the jaw: from the cheeks down, the face rounds
      // out from a V into a U. Kept narrow there, it reads as a face looking down.
      const eyeBand = this.smooth((v / depth + 0.45) / 0.45) * (1 - this.smooth((v / depth - 0.3) / 0.4));
      const underJaw = this.smooth((v / depth - 0.2) / 0.45);
      du += faceWeight * (u * (0.085 * up * eyeBand + 0.145 * up * underJaw + 0.06 * up * contour
        - 0.035 * down * cheekBand) + turn * (0.14 * contour - 0.038 * rim));
      // Far side of a turned face: the cheek under the eye tucks in toward the
      // cheekbone while the temple above it stays out, so the contour breaks.
      const far = this.smooth((u * Math.sign(turn) - 0.45) / 0.5);
      const under = this.smooth((v / depth - 0.05) / 0.3) * (1 - this.smooth((v / depth - 0.62) / 0.3));
      du -= faceWeight * turn * far * (0.075 * under - 0.03 * (1 - this.smooth((v / depth + 0.1) / 0.3)));
    }
    if (role === PartRole.FACE_BASE || role === PartRole.FACE_EXTRA) {
      // The top of the forehead lies under the fringe: it goes where the fringe goes,
      // so it never shows past the crown.
      const under = this.smooth((-0.95 - v) / 0.65);
      if (under > 0) {
        hairKeyformOffset(HAIR_KEYFORMS.bangs, u, v, this.yaw, this.pitch, this.hair);
        du += (this.hair.du - this.neckU - du) * under;
        dv += (this.hair.dv - this.neckV - dv) * under;
      }
    }
    }
    this.du = du;
    this.dv = dv;
  }
}
