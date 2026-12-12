import {
  PARAM_DEFINITIONS,
  type CharacterRenderConfig,
  type Live2DPartMeta,
  type ParamValues,
  type PartRect,
  type RenderOptions,
  type RigManifest,
} from '../types/live2d';
import type { RigBustConfig } from '../characters/types';
import { resolveCanvasPixelCoords } from '../types/petBridge';
import { readPackedLayers } from './layerChunks';
import { evalBezierPath1D, evalCubicWarpDeltaInto } from './bezierWarp';
import {
  CROWN_DEPTH_X, CROWN_DEPTH_Y, CROWN_PERSPECTIVE,
  hairRootBand, hairRootWeight,
} from './hairRoots';
import { applyGripOffsetInPlace, gripAxisBreaks, sampleGridInto, type GripGridMesh } from './gripBinding';
import {
  computeClosedEyeOpacity,
  computeStarryEyeOpacity,
} from './eyeLayerOpacity';
import {
  createBangsPassPlan,
  isBangsEffectActive,
  isPartDrawnInMainPass,
  resolveBangsPassPlanInto,
  type BangsPassPlan,
} from './bangsPassPlan';
import {
  resolveEyeGazeConfig,
  resolveStarryEyeGazeX,
  resolveStarryEyeGazeY,
} from './eyeGazeConfig';

declare const __STUDIO_LAYER_CHUNKS__: false | Record<string, {count: number; urls: string[]}>;

const enum PartRole {
  BODY_INNER = 0,
  BODY_GENERIC = 1,
  JACKET_TORSO = 2,
  SKIRT_PLEATED = 3,
  CLOTH_SWAY = 4,
  STRAP = 5,
  HIP_POUCH = 6,
  WAIST_RIBBON = 7,
  RIBBON = 8,
  WHALE_TAIL = 9,
  ARM_LIMB = 10,
  LOWER_BODY = 11,
  CHEST_ACCESSORY = 12,
  NECK_SHADOW = 13,
  TWINTAIL = 14,
  BUTTERFLY = 15,
  BACK_HAIR_WARP = 16,
  HAIR_BACK_STRAND = 17,
  CAT_EAR = 18,
  HEAD_FIN = 19,
  MAID_HEADDRESS = 20,
  GLASSES = 52,
  EAR = 21,
  FACE_BASE = 22,
  FACE_EXTRA = 23,
  BLUSH = 24,
  NOSE = 25,
  EYE_SCLERA = 26,
  EYE_IRIS = 27,
  EYE_PUPIL = 28,
  EYE_HIGHLIGHT_MAIN = 29,
  EYE_HIGHLIGHT_SUB = 30,
  EYE_STARRY = 31,
  EYE_LASHES_UPPER = 32,
  EYE_LASHES_LOWER = 33,
  EYE_CREASE = 34,
  EYE_CLOSED = 35,
  EYE_GENERIC = 36,
  BROW = 37,
  MOUTH_CLOSED = 38,
  MOUTH_POUT = 39,
  MOUTH_CAVITY = 40,
  MOUTH_TEETH = 41,
  MOUTH_TONGUE = 42,
  MOUTH_GENERIC = 43,
  HAIR_SIDE = 44,
  HAIR_BANGS = 45,
  AHOGE = 46,
  PROP_HEAD = 47,
  PROP_HAND = 48,
  PROP_FLOAT = 49,
  FALLBACK_HEAD = 50,
  FALLBACK_BODY = 51,
}

// Narrow invalidation only for local controls. New or shared transforms affect the entire rig.
const enum Change { Eyes = 1, Mouth = 2, Brows = 4, All = 15 }
const CHANNELS = PARAM_DEFINITIONS.map(({ id, group }) => ({
  id, mask: group === 'eyes' ? Change.Eyes : group === 'mouth' ? Change.Mouth :
    group === 'brows' ? Change.Brows : Change.All,
}));

function localChanges(role: PartRole) {
  if (role === PartRole.BROW) return Change.Brows;
  if ((role >= PartRole.EYE_SCLERA && role <= PartRole.EYE_GENERIC) ||
      role === PartRole.CAT_EAR || role === PartRole.HEAD_FIN || role === PartRole.BUTTERFLY) return Change.Eyes;
  if ((role >= PartRole.MOUTH_CLOSED && role <= PartRole.MOUTH_GENERIC) ||
      role === PartRole.FACE_BASE || role === PartRole.BLUSH || role === PartRole.FACE_EXTRA) return Change.Mouth;
  return 0;
}

const DEFAULT_RENDER_CONFIG: CharacterRenderConfig = {
  bangsShadow: { alpha: 0.2, offsetY: 11 },
};

interface TailSpineMetrics {
  rootX: number;
  rootY: number;
  dirX: number;
  dirY: number;
  perpX: number;
  perpY: number;
  maxProj: number;
}

type UnifiedRigAnchors = ReturnType<typeof computeUnifiedAnchors>;

const enum BustMode {
  NONE = 0,
  /** Soft cloth/skin: every vertex samples the shared bust field (zero-seam across layers). */
  SOFT = 1,
  /** Rigid trinket resting on the chest: translates as one piece by the field at its anchor. */
  RIGID = 2,
}

interface LoadedPart {
  meta: Live2DPartMeta;
  role: PartRole;
  bustMode: BustMode;
  bustAnchorX: number;
  bustAnchorY: number;
  sideSign: number; // +1 = L, -1 = R, 0 = neutral
  changes: number;
  isBowHead: boolean;
  isNeckSubPart: boolean;
  isIrisGlow: boolean;
  isTailGlow: boolean;
  isSkirtPanel: boolean;
  isSkirtRibbon: boolean;
  isBackLayer: boolean;
  hashPhase: number; // [-1, 1] deterministic phase offset for multi-strand hair/panels
  rootX: number; // Resolved canvas-pixel pivot X
  rootY: number; // Resolved canvas-pixel pivot Y
  texture: WebGLTexture;
  indexOffset: number;
  wireOffset: number;
  indexCount: number;
  wireIndexCount: number;
  basePositions: Float32Array;
  deformedPositions: Float32Array;
  uvs: Float32Array;
  tailWeights?: Float64Array;
  /** Grid layout for point sampling (grip bindings). */
  grid: GripGridMesh;
  // Live per-frame shader outputs stored in-place (zero object/Map allocation)
  liveOpacity: number;
  liveLedGlow: number;
  liveCheekBlush: number;
  liveSparkleBoost: number;
}

interface CachedRigEntry {
  key: string;
  mesh: RigMesh;
  texturePixels: number;
  renderConfig: CharacterRenderConfig;
  parts: LoadedPart[];
  partMap: Map<string, LoadedPart>;
  allBangsParts: LoadedPart[];
  exactBangsPart: LoadedPart | null;
  lashThroughParts: LoadedPart[];
  browParts: LoadedPart[];
  hasIndependentPupilsL: boolean;
  hasIndependentPupilsR: boolean;
  anchors: UnifiedRigAnchors;
}

// Keep at most two large rigs (about 128 MiB with mips) or four small rigs within half that budget.
const CACHE_PIXELS = 24 * 1024 * 1024;

/** All parts of one character share a vertex stream and a single index space. */
class RigMesh {
  readonly vao: WebGLVertexArrayObject;
  readonly vertex: WebGLBuffer;
  readonly uv: WebGLBuffer;
  readonly index: WebGLBuffer;
  readonly type: number;

  constructor(private readonly gl: WebGL2RenderingContext, readonly positions: Float32Array, uvs: Float32Array, elements: Uint16Array | Uint32Array) {
    this.type = elements instanceof Uint16Array ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
    this.vao = gl.createVertexArray()!;
    this.vertex = gl.createBuffer()!;
    this.uv = gl.createBuffer()!;
    this.index = gl.createBuffer()!;
    if (!this.vao || !this.vertex || !this.uv || !this.index) {
      this.dispose();
      throw new Error('WebGL could not allocate rig geometry');
    }
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertex);
    gl.bufferData(gl.ARRAY_BUFFER, this.positions.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uv);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, elements, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
  }

  dispose() {
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteBuffer(this.vertex);
    this.gl.deleteBuffer(this.uv);
    this.gl.deleteBuffer(this.index);
  }
}

// All tail layers measure distance from the same rest-pose spine. Keep full precision for shared edges.
function tailWeights(base: Float32Array, spine: TailSpineMetrics) {
  const out = new Float64Array(base.length / 2 * 3);
  for (let i = 0, j = 0; i < base.length; i += 2) {
    const projection = (base[i] - spine.rootX) * spine.dirX + (base[i + 1] - spine.rootY) * spine.dirY;
    const s = Math.max(0, Math.min(1, projection / spine.maxProj));
    out[j++] = s;
    out[j++] = Math.sin(s * Math.PI * 1.15);
    out[j++] = Math.pow(s, 1.55);
  }
  return out;
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0 || 1e-6)));
  return t * t * (3 - 2 * t);
}

function lidClosure(open: number, smile: number, expressive: boolean): number {
  if (expressive) return Math.max(
    1 - smoothstep01(0.04, 0.32, open),
    smoothstep01(0.76, 1, smile) * (1 - smoothstep01(0.24, 0.5, open))
  );
  return Math.max(0, (0.32 - open) / 0.32, open < 0.45 ? (smile - 0.76) / 0.24 : 0);
}

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;

uniform vec2 u_canvasSize;
uniform vec2 u_viewportSize;
uniform float u_zoom;
uniform vec2 u_pan;
uniform vec2 u_offsetPx;

out vec2 v_uv;

void main() {
  v_uv = a_uv;
  float modelAspect = u_canvasSize.x / u_canvasSize.y;
  float viewAspect = u_viewportSize.x / u_viewportSize.y;

  float scaleX = 1.0;
  float scaleY = 1.0;
  if (viewAspect > modelAspect) {
    scaleX = modelAspect / viewAspect;
  } else {
    scaleY = viewAspect / modelAspect;
  }

  vec2 norm = ((a_pos + u_offsetPx) / u_canvasSize) * 2.0 - 1.0;
  norm.y = -norm.y;

  vec2 fitted = vec2(norm.x * scaleX, norm.y * scaleY) * u_zoom + u_pan;
  gl_Position = vec4(fitted, 0.0, 1.0);
}
`;

// Textures are uploaded with UNPACK_PREMULTIPLY_ALPHA_WEBGL = true so bilinear/mipmap
// sampling across transparent (0,0,0,0) borders produces zero dark-fringe halos.
const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;

uniform sampler2D u_tex;
uniform vec4 u_material;
uniform int u_mode; // 0 = normal, 1 = wireframe, 2 = stencil-mask, 3 = cast-shadow

out vec4 outColor;

void main() {
  if (u_mode == 1) {
    outColor = vec4(0.32, 0.78, 1.0, 0.44);
    return;
  }

  vec4 c = texture(u_tex, v_uv);
  if (u_mode == 2) {
    if (c.a < 0.32) discard;
    outColor = vec4(1.0);
    return;
  }

  if (c.a <= 0.002) discard;
  float u_opacity = u_material.x, u_ledGlow = u_material.y;
  float u_cheekBlush = u_material.z, u_sparkleBoost = u_material.w;

  // Dynamic anime bangs cast shadow (soft cool-violet skin tint)
  if (u_mode == 3) {
    float sa = c.a * u_opacity;
    vec3 shadowCol = vec3(0.24, 0.19, 0.42);
    outColor = vec4(shadowCol * sa, sa);
    return;
  }

  if (u_ledGlow > 0.001 || u_sparkleBoost > 0.001 || u_cheekBlush > 0.001) {
    vec3 rgb = clamp(c.rgb / c.a, 0.0, 1.0);

    // Cybernetic cat-ear cyan/neon-lime LED emissive glow
    if (u_ledGlow > 0.001) {
      float cyanMask = smoothstep(0.34, 0.85, rgb.b) * smoothstep(0.24, 0.75, rgb.g);
      float limeMask = smoothstep(0.42, 0.85, rgb.g) * (1.0 - smoothstep(0.35, 0.75, rgb.r * 0.5));
      rgb += vec3(0.08, 0.30, 0.45) * cyanMask * u_ledGlow * 0.7;
      rgb += vec3(0.20, 0.46, 0.09) * limeMask * u_ledGlow * 0.7;
      rgb = min(rgb, vec3(1.0));
    }

    // Glossy Eye Jelly, Iris Glow & LangCore Starry specular boost
    if (u_sparkleBoost > 0.001) {
      rgb = min(vec3(1.0), rgb * (1.0 + u_sparkleBoost * 0.32));
    }

    // Dynamic rosy cheek blush on earless face_base
    if (u_cheekBlush > 0.001) {
      vec2 leftCheek = vec2(0.23, 0.69);
      vec2 rightCheek = vec2(0.77, 0.69);
      float dL = length((v_uv - leftCheek) * vec2(1.0, 1.55));
      float dR = length((v_uv - rightCheek) * vec2(1.0, 1.55));
      float blush = (smoothstep(-0.24, -0.02, -dL) + smoothstep(-0.24, -0.02, -dR)) * u_cheekBlush * 0.38;
      rgb = mix(rgb, vec3(1.0, 0.44, 0.54), clamp(blush, 0.0, 0.48));
    }

    c.rgb = rgb * c.a;
  }

  outColor = vec4(c.rgb * u_opacity, c.a * u_opacity);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('Failed to create shader');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${log}`);
  }
  return sh;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function loadImage(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const stop = () => {
      img.removeAttribute('src');
      reject(signal.reason);
    };
    signal.addEventListener('abort', stop, { once: true });
    img.crossOrigin = 'anonymous';
    img.onload = async () => {
      if (img.decode) await img.decode().catch(() => undefined); // Some browsers reject decode after a valid load.
      signal.removeEventListener('abort', stop);
      if (!img.naturalWidth || !img.naturalHeight) reject(new Error(`Empty image: ${url}`));
      else resolve(img);
    };
    img.onerror = () => {
      signal.removeEventListener('abort', stop);
      reject(new Error(`Failed to load ${url}`));
    };
    img.src = url;
  });
}

function hashIdToPhase(id: string): number {
  // Strip _upper / _lower suffix so paired hair strand segments share one seamless column phase
  const key = id.replace(/_(upper|lower)$/, '');
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 500 - 1; // [-1, 1)
}

function detectSideSign(id: string): number {
  if (/(?:^|_)L(?:_|\d|$)/.test(id)) return 1;
  if (/(?:^|_)R(?:_|\d|$)/.test(id)) return -1;
  return 0;
}

const eyeParts: readonly [string, PartRole][] = [
  ['closed', PartRole.EYE_CLOSED], ['sclera', PartRole.EYE_SCLERA],
  ['iris', PartRole.EYE_IRIS], ['starry', PartRole.EYE_STARRY],
  ['highlight_main', PartRole.EYE_HIGHLIGHT_MAIN], ['highlight_sub', PartRole.EYE_HIGHLIGHT_SUB],
  ['lashes_upper', PartRole.EYE_LASHES_UPPER], ['lashes_lower', PartRole.EYE_LASHES_LOWER],
  ['crease', PartRole.EYE_CREASE],
];
const pairedParts: readonly [string, PartRole][] = [
  ['brow', PartRole.BROW], ['ear', PartRole.EAR], ['cat_ear', PartRole.CAT_EAR],
  ['twintail', PartRole.TWINTAIL], ['hair_side', PartRole.HAIR_SIDE], ['butterfly', PartRole.BUTTERFLY],
];

function classifyPartRole({ id, group }: Live2DPartMeta) {
  const sign = detectSideSign(id);
  const part = (role: PartRole, isExactId = false, sideSign = sign) => ({ role, sideSign, isExactId });
  if (id.startsWith('prop_')) {
    if (/hat|helmet/.test(id)) return part(PartRole.PROP_HEAD, true, 0);
    return part(/rice|basin|hand/.test(id) ? PartRole.PROP_HAND : PartRole.PROP_FLOAT);
  }
  if (/^eye_[LR]_/.test(id)) {
    const side = id[4] === 'L' ? 1 : -1;
    const name = id.slice(6);
    // The pupil may be named iris_pupil. Match that before generic iris variants.
    if (/^(iris_)?pupil(_|$)/.test(name)) {
      return part(PartRole.EYE_PUPIL, name === 'pupil' || name === 'iris_pupil', side);
    }
    for (const [stem, role] of eyeParts) if (name.startsWith(stem)) return part(role, name === stem, side);
    return part(PartRole.EYE_GENERIC, false, side);
  }
  if (id.startsWith('mouth_')) {
    const name = id.slice(6);
    if (/^(closed|corner_shadow)/.test(name)) return part(PartRole.MOUTH_CLOSED, name === 'closed', 0);
    if (/^(cavity|lip_open)/.test(name)) return part(PartRole.MOUTH_CAVITY, name === 'cavity' || name === 'lip_open', 0);
    if (name.startsWith('pout')) return part(PartRole.MOUTH_POUT, name === 'pout', 0);
    if (name.startsWith('teeth')) return part(PartRole.MOUTH_TEETH, name === 'teeth', 0);
    if (name.startsWith('tongue')) return part(PartRole.MOUTH_TONGUE, name === 'tongue', 0);
    return part(PartRole.MOUTH_GENERIC, false, 0);
  }
  for (const [stem, role] of pairedParts) {
    if (!id.startsWith(stem + '_')) continue;
    const side = id[stem.length + 1];
    if (side === 'L' || side === 'R') return part(role, id.length === stem.length + 2, side === 'L' ? 1 : -1);
  }
  if (id.startsWith('nose')) return part(PartRole.NOSE, id === 'nose', 0);
  if (id === 'face_base') return part(PartRole.FACE_BASE, true);
  if (id.startsWith('face_')) return part(PartRole.FACE_EXTRA);
  if (id.startsWith('blush')) return part(PartRole.BLUSH, id === 'blush');
  if (/^(head_)?fin_[LR]/.test(id)) return part(PartRole.HEAD_FIN, /^head_fin_[LR]$/.test(id), id.includes('_L') ? 1 : -1);
  if (/^glasses(_|$)/.test(id)) return part(PartRole.GLASSES, id === 'glasses', 0);
  if (/^(maid_headdress|headdress_|bow_head_)/.test(id)) {
    return part(PartRole.MAID_HEADDRESS, id === 'maid_headdress' || id === 'maid_headdress_base');
  }
  if (id === 'back_hair') return part(PartRole.BACK_HAIR_WARP, true);
  if (/^(hair_back_|back_hair_)/.test(id)) return part(PartRole.HAIR_BACK_STRAND, /^hair_back_(core|sheen)$/.test(id));
  if (id.startsWith('hair_bangs')) return part(PartRole.HAIR_BANGS, id === 'hair_bangs');
  if (id.startsWith('ahoge')) return part(PartRole.AHOGE, id === 'ahoge');
  if (id.startsWith('whale_tail')) return part(PartRole.WHALE_TAIL, id === 'whale_tail' || id === 'whale_tail_base');
  if (id === 'body_inner') return part(PartRole.BODY_INNER, true);
  if (id.startsWith('neck_shadow')) return part(PartRole.NECK_SHADOW, id === 'neck_shadow');
  if (id.startsWith('body_')) return part(PartRole.BODY_GENERIC);
  if (id.startsWith('jacket_torso')) return part(PartRole.JACKET_TORSO, id === 'jacket_torso');
  if (id === 'skirt_pleated') return part(PartRole.SKIRT_PLEATED, true);
  if (/^(skirt_|apron_|lace_)/.test(id)) return part(PartRole.CLOTH_SWAY);
  if (id.startsWith('strap_')) return part(PartRole.STRAP, /^strap_[LR]$/.test(id), sign || (id.includes('_L') ? 1 : -1));
  if (id.startsWith('hip_pouch_')) return part(PartRole.HIP_POUCH, id === 'hip_pouch_ribbon_L');
  if (/^(waist_ribbon|bow_waist_)/.test(id)) return part(PartRole.WAIST_RIBBON, id === 'waist_ribbon');
  if (id.startsWith('ribbon_')) return part(PartRole.RIBBON, id === 'ribbon_R');
  if (/^(arm_[LR]|sleeve_|hand_)/.test(id)) {
    return part(PartRole.ARM_LIMB, /^arm_[LR]$/.test(id), sign || (!id.includes('left') && id.includes('right') ? -1 : 1));
  }
  if (/^(leg_|shoe_)/.test(id)) return part(PartRole.LOWER_BODY);
  if (/^(bodice_|collar_|brooch|badge_|shoulder_lace_)/.test(id)) return part(PartRole.CHEST_ACCESSORY);
  return part(group === 'head' || group === 'face' || group === 'hair' ? PartRole.FALLBACK_HEAD : PartRole.FALLBACK_BODY);
}

/** Which torso layers ride the bust field, and how. Arms, skirts and legs never do. */
function classifyBustMode(role: PartRole, meta: Live2DPartMeta, bust: RigBustConfig | null): BustMode {
  if (!bust || bust.amount <= 0) return BustMode.NONE;
  const b = meta.bounds;
  const x0 = Math.min(bust.left[0], bust.right[0]) - bust.radius[0];
  const x1 = Math.max(bust.left[0], bust.right[0]) + bust.radius[0];
  const y0 = Math.min(bust.left[1], bust.right[1]) - bust.radius[1];
  const y1 = Math.max(bust.left[1], bust.right[1]) + bust.radius[1];
  if (b.x > x1 || b.x + b.w < x0 || b.y > y1 || b.y + b.h < y0) return BustMode.NONE;
  switch (role) {
    case PartRole.BODY_INNER:
    case PartRole.BODY_GENERIC:
    case PartRole.JACKET_TORSO:
    case PartRole.STRAP:
      return BustMode.SOFT;
    case PartRole.CHEST_ACCESSORY: {
      const id = meta.id;
      return id.startsWith('bodice_') || id.startsWith('shoulder_lace_') ? BustMode.SOFT : BustMode.RIGID;
    }
    case PartRole.FALLBACK_BODY:
      return meta.group === 'body' ? BustMode.SOFT : BustMode.RIGID;
    default:
      return BustMode.NONE;
  }
}

/**
 * Normalized mesh breakpoints along one axis: the authored uniform grid, with every coarse cell
 * that overlaps [bandLo, bandHi] split down to ~fineStep. Keeps the original breakpoints, so
 * vertices outside the chest band are exactly where they were.
 */
function buildAxisBreaks(
  start: number,
  len: number,
  baseCount: number,
  bandLo: number,
  bandHi: number,
  fineStep: number
): number[] {
  const out: number[] = [0];
  const coarse = len / baseCount;
  for (let i = 0; i < baseCount; i++) {
    const a = start + i * coarse;
    const bEnd = a + coarse;
    const overlaps = fineStep > 0 && bEnd > bandLo && a < bandHi;
    const subdiv = overlaps ? Math.max(1, Math.ceil(coarse / fineStep)) : 1;
    for (let k = 1; k <= subdiv; k++) {
      out.push((i + k / subdiv) / baseCount);
    }
  }
  out[out.length - 1] = 1;
  return out;
}

function computeUnifiedAnchors(
  manifest: RigManifest,
  parts: LoadedPart[],
  partMap: Map<string, LoadedPart>
) {
  const W = manifest.canvasWidth;
  const H = manifest.canvasHeight;

  // Unified Whale Tail Spine across all whale_tail* segments (0.00px seam!)
  const tailParts = parts.filter((p) => p.role === PartRole.WHALE_TAIL);
  let tailSpine: TailSpineMetrics = {
    rootX: W * 0.5,
    rootY: H * 0.7,
    dirX: 0,
    dirY: 1,
    perpX: 1,
    perpY: 0,
    maxProj: 1,
  };
  if (tailParts.length > 0) {
    const rootPart =
      partMap.get('whale_tail') ??
      partMap.get('whale_tail_base') ??
      tailParts[0];
    const rX = rootPart.rootX;
    const rY = rootPart.rootY;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const tp of tailParts) {
      const b = tp.meta.bounds;
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.x + b.w > maxX) maxX = b.x + b.w;
      if (b.y + b.h > maxY) maxY = b.y + b.h;
    }
    const spX = (minX + maxX) * 0.5 - rX;
    const spY = (minY + maxY) * 0.5 - rY;
    const spLen = Math.hypot(spX, spY);
    const dirX = spLen >= 4 ? spX / spLen : 0;
    const dirY = spLen >= 4 ? spY / spLen : 1;
    // Choose the perpendicular with +X screen-right polarity when the tail hangs downward (dirY > 0)
    // so positive ParamTailSway moves toward +X consistently with hair, skirt, ribbons, and bust.
    const perpX = dirY;
    const perpY = -dirX;
    const maxProj = Math.max(24,
      ((dirX >= 0 ? maxX : minX) - rX) * dirX + ((dirY >= 0 ? maxY : minY) - rY) * dirY
    );
    tailSpine = { rootX: rX, rootY: rY, dirX, dirY, perpX, perpY, maxProj };
  }

  const skirt = partMap.get('skirt_pleated')?.meta.bounds;
  const back = (partMap.get('hair_back_core') ?? partMap.get('back_hair'))?.meta.bounds;
  const bangs = partMap.get('hair_bangs')?.meta.bounds;
  const left = partMap.get('eye_L_sclera')?.meta.bounds;
  const right = partMap.get('eye_R_sclera')?.meta.bounds;
  const w = ((left?.w ?? right?.w ?? 64) + (right?.w ?? left?.w ?? 64)) / 2;
  const h = ((left?.h ?? right?.h ?? 48) + (right?.h ?? left?.h ?? 48)) / 2;
  const side = (name: string) => ({
    arm: partMap.get('arm_' + name),
    sideHair: partMap.get('hair_side_' + name),
    fin: partMap.get('head_fin_' + name),
  });
  return {
    tailSpine, skirt, back, bangs, left: side('L'), right: side('R'),
    headdress: partMap.get('maid_headdress_base') ?? partMap.get('maid_headdress'),
    hairRoots: hairRootBand(bangs, back, (manifest.eyeLCenter[1] + manifest.eyeRCenter[1]) / 2),
    eyeGazeScaleX: Math.max(0.48, Math.min(1, w / 64)),
    eyeGazeScaleY: Math.max(0.45, Math.min(1, h / 48)),
    eyeBlinkScale: Math.max(0.55, Math.min(1, h / 48)),
  };
}

export class Live2DWebGLRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private manifest: RigManifest | null = null;
  private renderConfig: CharacterRenderConfig = DEFAULT_RENDER_CONFIG;
  private expressive = false;
  private hasIndependentPupilsL = false;
  private hasIndependentPupilsR = false;
  private parts: LoadedPart[] = [];
  private partMap = new Map<string, LoadedPart>();
  private allBangsParts: LoadedPart[] = [];
  private exactBangsPart: LoadedPart | null = null;
  private readonly frameBangsPlan: BangsPassPlan = createBangsPassPlan();
  private lashThroughParts: LoadedPart[] = [];
  private browParts: LoadedPart[] = [];
  private anchors: UnifiedRigAnchors | null = null;
  private rigCache: CachedRigEntry[] = [];
  private disposed = false;
  private contextLost = false;
  private hasVisibleAnimatedProp = false;
  private onContextRestoredCallback: (() => void) | null = null;
  private loading?: AbortController;

  // Preallocated Zero-GC scratch buffers
  private faceWarpDx = new Float32Array(16);
  private faceWarpDy = new Float32Array(16);
  private backHairWarpDx = new Float32Array(16);
  private backHairWarpDy = new Float32Array(16);
  private skirtWarpDx = new Float32Array(16);
  private skirtWarpDy = new Float32Array(16);
  private warpOut = new Float32Array(2);
  private tmpX = 0;
  private tmpY = 0;
  private lastParams = new Float64Array(CHANNELS.length);
  private lastParamsValid = false;
  private lastWireframe = false;
  private hitPixel = new Uint8Array(4);

  // Hoisted frame-constant kinematics (computed ONCE per frame — zero closures!)
  private fAx = 0;
  private fAy = 0;
  private fAzRad = 0;
  private fBx = 0;
  private fBy = 0;
  private fBzRad = 0;
  private fBreath = 0;
  private fBodyPivotX = 0;
  private fBodyPivotY = 0;
  private fNeckBase0X = 0;
  private fNeckBase0Y = 0;
  private fNeckCollarY = 0;
  private fNeckSpan = 24;
  private fHeadBase0X = 0;
  private fHeadBase0Y = 0;
  private fUpperSpan = 1;
  private fLiveNeckBaseX = 0;
  private fLiveNeckBaseY = 0;
  private fLiveBodyRollAtNeck = 0;
  private fNeckRoll = 0;
  private fNeckFollowX = 0;
  private fLiveHeadPivotX = 0;
  private fLiveHeadPivotY = 0;
  private fCosHeadRoll = 1;
  private fSinHeadRoll = 0;
  private fOpenL = 1;
  private fOpenR = 1;
  private fSmileL = 0;
  private fSmileR = 0;
  private fStarry = 0;
  private fMouthOpen = 0;
  private fMouthForm = 0;
  private fMouthFunnel = 0;
  private fMouthPucker = 0;
  private fMouthX = 0;
  private fCheekPuff = 0;
  private fClosedFactorL = 0;
  private fClosedFactorR = 0;
  private fPoutBlend = 0;
  private fOpenAlpha = 0;
  private fClosedMouthAlpha = 1;
  private fMouthScaleX = 1;
  private fMouthScaleY = 1;
  private fMouthShiftX = 0;
  private fTailTravelActive = false;
  private fTimeSec = 0;
  private fBustActive = false;
  private fBustDX = 0;
  private fBustDY = 0;
  private fBustSquash = 0;
  private fBustLX = 0;
  private fBustLY = 0;
  private fBustRX = 0;
  private fBustRY = 0;
  private fBustInvRx = 1;
  private fBustInvRy = 1;
  private fBustRx = 1;
  private fBustRy = 1;

  // Uniform locations
  private uCanvasSize: WebGLUniformLocation | null = null;
  private uViewportSize: WebGLUniformLocation | null = null;
  private uZoom: WebGLUniformLocation | null = null;
  private uPan: WebGLUniformLocation | null = null;
  private uOffsetPx: WebGLUniformLocation | null = null;
  private uMaterial: WebGLUniformLocation | null = null;
  private uMode: WebGLUniformLocation | null = null;

  // WebGL2 state cache
  private cachedProgram: WebGLProgram | null = null;
  private mesh: RigMesh | null = null;
  private cachedBoundTexture: WebGLTexture | null = null;
  private cachedBlendEnabled: boolean | null = null;
  private cachedBlendSrc = -1;
  private cachedBlendDst = -1;
  private cachedStencilTest: boolean | null = null;
  private readonly masks: Array<LoadedPart | LoadedPart[]> = [];
  private cachedColorMask: boolean | null = null;
  private cachedMode = -1;
  private cachedOpacity = NaN;
  private cachedLedGlow = NaN;
  private cachedCheekBlush = NaN;
  private cachedSparkleBoost = NaN;
  private cachedOffsetX = NaN;
  private cachedOffsetY = NaN;
  private cachedCanvasW = NaN;
  private cachedCanvasH = NaN;
  private cachedViewportW = NaN;
  private cachedViewportH = NaN;
  private cachedZoom = NaN;
  private cachedPanX = NaN;
  private cachedPanY = NaN;

  private readonly handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
    this.loading?.abort();
    this.rigCache = [];
    this.mesh = null;
    this.masks.length = 0;
    this.parts = [];
    this.partMap.clear();
    this.allBangsParts = [];
    this.exactBangsPart = null;
    this.lashThroughParts = [];
    this.browParts = [];
    this.anchors = null;
    this.resetGlStateCache();
  };

  private readonly handleContextRestored = (): void => {
    if (this.disposed) return;
    this.contextLost = false;
    this.initProgramAndUniforms();
    this.onContextRestoredCallback?.();
  };

  constructor(canvas: HTMLCanvasElement, options?: { onContextRestored?: () => void }) {
    this.canvas = canvas;
    this.onContextRestoredCallback = options?.onContextRestored ?? null;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      stencil: true,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error('WebGL2 is not supported in this browser.');
    this.gl = gl;
    this.program = createProgram(gl);
    this.bindUniformLocations();
    this.resetGlStateCache();

    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
  }

  private initProgramAndUniforms(): void {
    this.program = createProgram(this.gl);
    this.bindUniformLocations();
    this.resetGlStateCache();
  }

  private bindUniformLocations(): void {
    const gl = this.gl;
    this.uCanvasSize = gl.getUniformLocation(this.program, 'u_canvasSize');
    this.uViewportSize = gl.getUniformLocation(this.program, 'u_viewportSize');
    this.uZoom = gl.getUniformLocation(this.program, 'u_zoom');
    this.uPan = gl.getUniformLocation(this.program, 'u_pan');
    this.uOffsetPx = gl.getUniformLocation(this.program, 'u_offsetPx');
    this.uMaterial = gl.getUniformLocation(this.program, 'u_material');
    gl.activeTexture(gl.TEXTURE0);
    this.uMode = gl.getUniformLocation(this.program, 'u_mode');
  }

  private resetGlStateCache(): void {
    this.cachedProgram = null;
    this.cachedBoundTexture = null;
    this.cachedBlendEnabled = null;
    this.cachedBlendSrc = -1;
    this.cachedBlendDst = -1;
    this.cachedStencilTest = null;
    this.cachedColorMask = null;
    this.cachedMode = -1;
    this.cachedOpacity = NaN;
    this.cachedLedGlow = NaN;
    this.cachedCheekBlush = NaN;
    this.cachedSparkleBoost = NaN;
    this.cachedOffsetX = NaN;
    this.cachedOffsetY = NaN;
    this.cachedCanvasW = NaN;
    this.cachedCanvasH = NaN;
    this.cachedViewportW = NaN;
    this.cachedViewportH = NaN;
    this.cachedZoom = NaN;
    this.cachedPanX = NaN;
    this.cachedPanY = NaN;
  }

  private getRigCacheKey(manifest: RigManifest): string {
    return `${manifest.packId}::${manifest.contentHash}`;
  }

  private releaseRig(entry: CachedRigEntry): void {
    for (const part of entry.parts) this.gl.deleteTexture(part.texture);
    entry.mesh.dispose();
  }

  private activateRigEntry(entry: CachedRigEntry, incomingManifest: RigManifest): void {
    const incomingMap = new Map<string, Live2DPartMeta>();
    for (const m of incomingManifest.parts) {
      incomingMap.set(m.id, m);
    }
    for (const p of entry.parts) {
      const m = incomingMap.get(p.meta.id);
      if (m) {
        p.meta.visible = m.visible;
        p.meta.opacity = m.opacity;
      }
    }
    this.manifest = incomingManifest;
    this.mesh = entry.mesh;
    this.renderConfig = entry.renderConfig;
    this.setExpressive(true);
    this.hasIndependentPupilsL = entry.hasIndependentPupilsL;
    this.hasIndependentPupilsR = entry.hasIndependentPupilsR;
    this.parts = entry.parts;
    this.partMap = entry.partMap;
    this.allBangsParts = entry.allBangsParts;
    this.exactBangsPart = entry.exactBangsPart;
    this.lashThroughParts = entry.lashThroughParts;
    this.browParts = entry.browParts;
    this.anchors = entry.anchors;
    this.hasVisibleAnimatedProp = entry.parts.some(
      (p) => p.meta.visible && (p.role === PartRole.PROP_FLOAT || p.role === PartRole.PROP_HAND)
    );
    this.lastParamsValid = false;
    this.resetGlStateCache();
  }

  // Cancel immediately on a new selection, even before its manifest has arrived.
  public cancelPendingLoad(): void {
    this.loading?.abort();
    this.loading = undefined;
  }

  public async loadRig(
    manifest: RigManifest,
    renderConfig: CharacterRenderConfig = DEFAULT_RENDER_CONFIG
  ): Promise<void> {
    if (this.contextLost || this.disposed) return;
    this.cancelPendingLoad();
    const gl = this.gl;
    const cacheKey = this.getRigCacheKey(manifest);

    // 0ms zero-latency hot-swap when switching back to a recently cached character
    const cachedIdx = this.rigCache.findIndex((c) => c.key === cacheKey);
    if (cachedIdx >= 0) {
      const [entry] = this.rigCache.splice(cachedIdx, 1);
      entry.renderConfig = renderConfig;
      this.rigCache.unshift(entry);
      this.activateRigEntry(entry, manifest);
      return;
    }

    const sorted = [...manifest.parts].sort((a, b) => a.zIndex - b.zIndex);
    const controller = this.loading = new AbortController();
    const { signal } = controller;

    let vertexCount = 0, cellCount = 0;
    const layouts = sorted.map(meta => {
      const { x, y, w, h } = meta.bounds;
      const classified = classifyPartRole(meta);
      const bust = manifest.bust;
      const bustMode = classifyBustMode(classified.role, meta, bust);
      const baseCols = Math.max(2, meta.meshCols), baseRows = Math.max(2, meta.meshRows);
      // Reject oversized authored grids before refining either axis.
      if ((baseCols + 1) * (baseRows + 1) > 65535) {
        throw new Error(`Mesh exceeds the WebGL index limit for "${meta.id}"`);
      }
      let uBreaks: number[] | null = null;
      let vBreaks: number[] | null = null;
      if (bustMode === BustMode.SOFT && bust) {
        const { left, right, radius } = bust;
        const fine = Math.max(4, Math.min(...radius) / 5);
        const refine = (axis: 0 | 1, origin: number, size: number, cells: number) => buildAxisBreaks(
          origin, size, cells, Math.min(left[axis], right[axis]) - radius[axis],
          Math.max(left[axis], right[axis]) + radius[axis], fine
        );
        const ub = refine(0, x, w, baseCols), vb = refine(1, y, h, baseRows);
        const extra = meta.grip ? 2 : 0;
        if ((ub.length + extra) * (vb.length + extra) <= 65535) {
          uBreaks = ub;
          vBreaks = vb;
        }
      }
      if (meta.grip) {
        uBreaks = gripAxisBreaks(uBreaks, baseCols, x, w, meta.pivot[0], meta.grip.at[0]);
        vBreaks = gripAxisBreaks(vBreaks, baseRows, y, h, meta.pivot[1], meta.grip.at[1]);
      }
      const cols = uBreaks ? uBreaks.length - 1 : baseCols;
      const rows = vBreaks ? vBreaks.length - 1 : baseRows;
      const count = (cols + 1) * (rows + 1);
      if (count > 65535) throw new Error(`Mesh exceeds the WebGL index limit for "${meta.id}"`);
      vertexCount += count;
      cellCount += cols * rows;
      return { meta, classified, bustMode, uBreaks, vBreaks, cols, rows, first: 0, count };
    });

    // Keep dense regions together in memory without reordering draws or changing z-order.
    let firstVisible = 0;
    for (const layout of [...layouts].sort((a, b) => Number(b.meta.visible) - Number(a.meta.visible)
      || localChanges(a.classified.role) - localChanges(b.classified.role))) {
      layout.first = firstVisible;
      firstVisible += layout.count;
    }
    const positions = new Float32Array(vertexCount * 2);
    const texcoords = new Float32Array(positions.length);
    const Index = vertexCount > 65535 ? Uint32Array : Uint16Array;
    const indices = new Index(cellCount * 16);
    const newParts: LoadedPart[] = [];
    const groups = typeof __STUDIO_LAYER_CHUNKS__ !== 'undefined' && __STUDIO_LAYER_CHUNKS__;
    const group = groups && groups[manifest.packId];
    const packed = group && group.count === sorted.length && typeof createImageBitmap === 'function'
      ? await readPackedLayers(gl, group.urls, sorted, signal, () => { this.cachedBoundTexture = null; })
      : undefined;
    if (signal.aborted) return packed?.release();
    let images: HTMLImageElement[] | undefined;
    if (!packed) {
      try {
        images = await Promise.all(sorted.map(p => loadImage(p.src, signal)));
      } catch (error) {
        if (signal.aborted) return;
        this.cancelPendingLoad();
        throw error;
      }
    }
    if (signal.aborted) return packed?.release();
    this.loading = undefined;
    let cursor = 0, texturePixels = packed?.pixels ?? 0;
    let mesh: RigMesh;
    try {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      for (const [i, layout] of layouts.entries()) {
        const { meta, classified, bustMode, uBreaks, vBreaks, cols, rows, first, count } = layout;
        const basePositions = new Float32Array(count * 2);
        const deformedPositions = positions.subarray(first * 2, (first + count) * 2);
        const uvs = texcoords.subarray(first * 2, (first + count) * 2);
        const indexOffset = cursor * Index.BYTES_PER_ELEMENT;
        const indexCount = rows * cols * 6;
        const wireOffset = (cursor + indexCount) * Index.BYTES_PER_ELEMENT;
        let vi = 0, wire = cursor + indexCount;
        for (let r = 0; r <= rows; r++) {
          const v = vBreaks ? vBreaks[r] : r / rows;
          for (let c = 0; c <= cols; c++) {
            const u = uBreaks ? uBreaks[c] : c / cols;
            uvs[vi] = u;
            basePositions[vi++] = meta.bounds.x + u * meta.bounds.w;
            uvs[vi] = v;
            basePositions[vi++] = meta.bounds.y + v * meta.bounds.h;
            if (r === rows || c === cols) continue;
            const tl = first + r * (cols + 1) + c, tr = tl + 1, bl = tl + cols + 1, br = bl + 1;
            indices.set([tl, bl, tr, tr, bl, br], cursor);
            indices.set([tl, tr, tr, br, br, bl, bl, tl, tr, bl], wire);
            cursor += 6;
            wire += 10;
          }
        }
        cursor = wire;
        deformedPositions.set(basePositions);
        const texture = packed?.textures[i] ?? gl.createTexture();
        if (!texture) throw new Error(`WebGL could not allocate texture for "${meta.id}"`);
        newParts.push({
          meta: { ...meta }, role: classified.role, sideSign: classified.sideSign,
          bustMode, bustAnchorX: meta.bounds.x + meta.bounds.w * 0.5, bustAnchorY: meta.bounds.y + meta.bounds.h * 0.75,
          changes: localChanges(classified.role),
          isBowHead: meta.id.startsWith('bow_head_'),
          isNeckSubPart: meta.id.includes('neck'),
          isIrisGlow: meta.id.includes('iris_glow'),
          isTailGlow: meta.id.includes('whale_tail_glow'),
          isSkirtPanel: meta.id.startsWith('skirt_panel_'),
          isSkirtRibbon: meta.id.startsWith('skirt_ribbon_'),
          isBackLayer: meta.id.endsWith('_back'),
          hashPhase: classified.isExactId ? 0 : hashIdToPhase(meta.id),
          rootX: meta.pivot[0], rootY: meta.pivot[1],
          texture, indexOffset, wireOffset, indexCount, wireIndexCount: rows * cols * 10,
          basePositions, deformedPositions, uvs,
          grid: { positions: deformedPositions, cols, rows, uBreaks, vBreaks, ...meta.bounds },
          liveOpacity: meta.opacity, liveLedGlow: 0, liveCheekBlush: 0, liveSparkleBoost: 0,
        });
        if (!images) continue;
        const img = images[i];
        texturePixels += img.naturalWidth * img.naturalHeight;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      mesh = new RigMesh(gl, positions, texcoords, indices);
    } catch (error) {
      if (packed) packed.release();
      else for (const part of newParts) gl.deleteTexture(part.texture);
      throw error;
    } finally {
      gl.bindTexture(gl.TEXTURE_2D, null);
      this.cachedBoundTexture = null;
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }

    const newPartMap = new Map(newParts.map(part => [part.meta.id, part]));

    // Track all bangs layers in z-order (plus exact `hair_bangs` when present) so Pass 1 avoids
    // shadow alpha stacking while Pass 2 dynamically triggers after the last visible bangs layer.
    const allBangsParts = newParts.filter((p) => p.role === PartRole.HAIR_BANGS);
    const exactBangsPart = newPartMap.get('hair_bangs') ?? null;
    const lashThroughParts = newParts.filter(
      (p) =>
        p.role === PartRole.EYE_LASHES_UPPER ||
        p.role === PartRole.EYE_CREASE ||
        p.role === PartRole.EYE_CLOSED
    );
    const browParts = newParts.filter((p) => p.role === PartRole.BROW);
    const hasIndependentPupilsL = newParts.some(
      (p) => p.role === PartRole.EYE_PUPIL && p.sideSign > 0
    );
    const hasIndependentPupilsR = newParts.some(
      (p) => p.role === PartRole.EYE_PUPIL && p.sideSign < 0
    );
    const anchors = computeUnifiedAnchors(manifest, newParts, newPartMap);

    const newEntry: CachedRigEntry = {
      key: cacheKey,
      mesh, texturePixels,
      renderConfig,
      parts: newParts,
      partMap: newPartMap,
      allBangsParts,
      exactBangsPart,
      lashThroughParts,
      browParts,
      hasIndependentPupilsL,
      hasIndependentPupilsR,
      anchors,
    };

    this.rigCache.unshift(newEntry);
    let pixels = this.rigCache.reduce((sum, entry) => sum + entry.texturePixels, 0);
    while (this.rigCache.length > 1) {
      const count = this.rigCache.length;
      if (count <= 4 && pixels <= (count === 2 ? CACHE_PIXELS : CACHE_PIXELS / 2)) break;
      const evicted = this.rigCache.pop()!;
      pixels -= evicted.texturePixels;
      this.releaseRig(evicted);
    }

    this.activateRigEntry(newEntry, manifest);
  }

  /**
   * Moves / resizes one loaded part in place (no texture reload): rebuilds its rest-pose grid from
   * the stored UVs and re-roots its pivot. Used for live placement of user-attached accessories.
   */
  /** Rest and deformed mesh vertices of a loaded part, in rig pixels (read-only views, updated by render()). */
  public getPartPositions(partId: string): { base: Float32Array; deformed: Float32Array } | null {
    const part = this.partMap.get(partId);
    return part ? { base: part.basePositions, deformed: part.deformedPositions } : null;
  }

  public updatePartGeometry(partId: string, bounds: PartRect, pivot: readonly [number, number]): boolean {
    const part = this.partMap.get(partId);
    if (!part) return false;
    part.meta.bounds = { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h };
    part.grid = { ...part.grid, ...part.meta.bounds };
    part.tailWeights = undefined;
    part.meta.pivot = [pivot[0], pivot[1]];
    part.rootX = pivot[0];
    part.rootY = pivot[1];
    const base = part.basePositions;
    const uvs = part.uvs;
    for (let i = 0; i < base.length; i += 2) {
      base[i] = bounds.x + uvs[i] * bounds.w;
      base[i + 1] = bounds.y + uvs[i + 1] * bounds.h;
    }
    part.bustAnchorX = bounds.x + bounds.w * 0.5;
    part.bustAnchorY = bounds.y + bounds.h * 0.75;
    const bustMode = classifyBustMode(part.role, part.meta, this.manifest?.bust ?? null);
    part.bustMode = bustMode === BustMode.SOFT ? BustMode.RIGID : bustMode;
    this.lastParamsValid = false;
    return true;
  }

  public updatePartState(partStates: Record<string, { visible: boolean; opacity: number }>): void {
    let anyAnimProp = false;
    for (const p of this.parts) {
      const st = partStates[p.meta.id];
      if (st && (p.meta.visible !== st.visible || p.meta.opacity !== st.opacity)) {
        p.meta.visible = st.visible;
        p.meta.opacity = st.opacity;
        this.lastParamsValid = false;
      }
      if (p.meta.visible && (p.role === PartRole.PROP_FLOAT || p.role === PartRole.PROP_HAND)) {
        anyAnimProp = true;
      }
    }
    this.hasVisibleAnimatedProp = anyAnimProp;
  }

  private changedChannels(p: ParamValues): number {
    let changed = this.lastParamsValid ? 0 : Change.All;
    for (let i = 0; i < CHANNELS.length; i++) {
      const { id, mask } = CHANNELS[i];
      const value = p[id] ?? 0;
      if (value !== this.lastParams[i]) {
        this.lastParams[i] = value;
        changed |= mask;
      }
    }
    this.lastParamsValid = true;
    if (this.hasVisibleAnimatedProp || Math.abs(p.ParamTailSway) > 0.002) return Change.All;
    if (p.ParamEyeStarry > 0.001) changed |= Change.Eyes;
    return changed;
  }

  public setExpressive(enabled: boolean): void {
    const next = enabled && this.renderConfig.expressive === true;
    if (this.expressive === next) return;
    this.expressive = next;
    this.lastParamsValid = false;
  }

  private rotate2DInPlace(x: number, y: number, px: number, py: number, rad: number): void {
    const dx = x - px;
    const dy = y - py;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    this.tmpX = px + dx * c - dy * s;
    this.tmpY = py + dx * s + dy * c;
  }

  /**
   * Local bust mesh-deformation field, evaluated in rest-pose canvas space.
   *
   * Two elliptical soft-body regions (L/R) with a C1 (1 − d²)² falloff that reaches exactly zero
   * at the rim, so the deformed patch stays welded to the untouched torso. Each region:
   *  - translates by the physics offset, weighted toward the lower curve (the upper slope is
   *    tethered to the rib cage), and
   *  - squashes/stretches about its centre with ~constant area (sag = taller & narrower).
   * Every torso layer samples this same field, so shirt, jacket, straps and skin move as one.
   */
  private applyBustFieldInPlace(x: number, y: number): void {
    let sdx = 0;
    let sdy = 0;
    let wsum = 0;
    for (let side = 0; side < 2; side++) {
      const cx = side === 0 ? this.fBustLX : this.fBustRX;
      const cy = side === 0 ? this.fBustLY : this.fBustRY;
      const lx = (x - cx) * this.fBustInvRx;
      const ly = (y - cy) * this.fBustInvRy;
      const d2 = lx * lx + ly * ly;
      if (d2 >= 1) continue;
      const f = 1 - d2;
      const w = f * f;
      const tRaw = (ly + 1) / 1.6;
      const t = tRaw <= 0 ? 0 : tRaw >= 1 ? 1 : tRaw;
      const hang = 0.35 + 0.65 * t * t * (3 - 2 * t);
      const wh = w * hang;
      sdx += this.fBustDX * wh - lx * this.fBustRx * this.fBustSquash * 0.5 * wh;
      sdy += this.fBustDY * wh + ly * this.fBustRy * this.fBustSquash * wh;
      wsum += w;
    }
    if (wsum > 1) {
      sdx /= wsum;
      sdy /= wsum;
    }
    this.tmpX = x + sdx;
    this.tmpY = y + sdy;
  }

  private evalBodyPointInPlace(
    xIn: number,
    yIn: number,
    depthParallax: number,
    applyBreathLift: boolean
  ): void {
    const uwRaw = (this.fBodyPivotY - yIn) / this.fUpperSpan;
    const uw = uwRaw < 0 ? 0 : uwRaw > 1.05 ? 1.05 : uwRaw;
    let nx = xIn + this.fBx * 16 * uw * depthParallax;
    const ny =
      yIn -
      this.fBy * 8.5 * uw * depthParallax -
      (applyBreathLift ? this.fBreath * 7.2 * uw : 0);
    nx = this.fBodyPivotX + (nx - this.fBodyPivotX) * (1 - Math.abs(this.fBx) * 0.05 * uw);
    const uwRoll = 0.32 + 0.68 * uw;
    const rollTheta = this.fBzRad * 0.52 * (uwRoll < 1 ? uwRoll : 1);
    this.rotate2DInPlace(nx, ny, this.fBodyPivotX, this.fBodyPivotY, rollTheta);
  }

  private applyHeadTransformInPlace(
    x: number,
    y: number,
    depthParallaxX: number,
    depthParallaxY: number,
    perspScale: number
  ): void {
    let rx = x - this.fHeadBase0X + this.fAx * 14.5 * depthParallaxX;
    let ry = y - this.fHeadBase0Y - this.fAy * 10.5 * depthParallaxY;
    const shrinkX = 1 - Math.abs(this.fAx) * perspScale;
    const rxNorm = rx / 180;
    const symCurveY = -(rxNorm * rxNorm) * this.fAy * 2.2 * depthParallaxX;
    rx *= shrinkX;
    ry += symCurveY;
    this.tmpX = this.fLiveHeadPivotX + rx * this.fCosHeadRoll - ry * this.fSinHeadRoll;
    this.tmpY = this.fLiveHeadPivotY + rx * this.fSinHeadRoll + ry * this.fCosHeadRoll;
  }

  private applyHairTransformInPlace(
    x: number, y: number, rootWeight: number,
    depthX: number, depthY: number, perspective: number,
  ): void {
    this.applyHeadTransformInPlace(
      x, y,
      depthX + (CROWN_DEPTH_X - depthX) * rootWeight,
      depthY + (CROWN_DEPTH_Y - depthY) * rootWeight,
      perspective + (CROWN_PERSPECTIVE - perspective) * rootWeight,
    );
  }

  private applyNeckDeformInPlace(xIn: number, yIn: number): void {
    const neckT = Math.max(0, Math.min(1.4, (this.fNeckCollarY - yIn) / this.fNeckSpan));
    if (neckT <= 0.0001) {
      this.evalBodyPointInPlace(xIn, yIn, 1.0, true);
      return;
    }
    const clampedT = neckT < 1 ? neckT : 1;
    const smoothW = clampedT * clampedT * (3 - 2 * clampedT);
    const overTab = neckT > 1 ? neckT - 1 : 0;

    let lx = xIn - this.fNeckBase0X;
    let ly = yIn - this.fNeckBase0Y;
    lx *= 1 - overTab * (0.14 + Math.abs(this.fAx) * 0.16);
    ly *= 1 + this.fAy * 0.14 * clampedT;
    lx += this.fNeckFollowX * smoothW;

    const localBend = this.fNeckRoll * smoothW + this.fAzRad * 0.36 * overTab;
    this.rotate2DInPlace(lx, ly, 0, 0, localBend);
    const bxLocal = this.tmpX;
    const byLocal = this.tmpY;

    this.rotate2DInPlace(bxLocal, byLocal, 0, 0, this.fLiveBodyRollAtNeck);
    this.tmpX += this.fLiveNeckBaseX;
    this.tmpY += this.fLiveNeckBaseY;
  }

  /**
   * Computes all frame-constant FK pivots, expression scalars, and shared 4x4 Bezier warp grids
   * ONCE per frame instead of 117x per frame — zero closures, zero allocations.
   */
  private prepareFrameKinematics(
    p: ParamValues,
    manifest: RigManifest,
    anchors: UnifiedRigAnchors,
    timeSec: number
  ): void {
    const W = manifest.canvasWidth;
    const H = manifest.canvasHeight;

    this.fTimeSec = timeSec;
    this.fAx = p.ParamAngleX / 30;
    this.fAy = p.ParamAngleY / 30;
    this.fAzRad = (p.ParamAngleZ * Math.PI) / 180;
    this.fBx = p.ParamBodyAngleX / 15;
    this.fBy = p.ParamBodyAngleY / 10;
    this.fBzRad = (p.ParamBodyAngleZ * Math.PI) / 180;
    this.fBreath = p.ParamBreath;

    this.fBodyPivotX = W * 0.5;
    this.fBodyPivotY = H * 0.88;
    this.fNeckBase0X = manifest.neckPivot[0];
    this.fNeckBase0Y = manifest.neckPivot[1];
    this.fNeckCollarY = manifest.neckPivot[1] + 8;
    this.fHeadBase0X = manifest.headPivot[0];
    this.fHeadBase0Y = manifest.headPivot[1];
    this.fNeckSpan = Math.max(24, this.fNeckCollarY - this.fHeadBase0Y);
    this.fUpperSpan = Math.max(1, this.fBodyPivotY - this.fHeadBase0Y);

    // 1. Live Neck Base & Body Roll
    this.evalBodyPointInPlace(this.fNeckBase0X, this.fNeckBase0Y, 1.0, true);
    this.fLiveNeckBaseX = this.tmpX;
    this.fLiveNeckBaseY = this.tmpY;
    const neckBaseUWRaw = (this.fBodyPivotY - this.fNeckBase0Y) / this.fUpperSpan;
    const neckBaseUW = neckBaseUWRaw < 0 ? 0 : neckBaseUWRaw > 1.05 ? 1.05 : neckBaseUWRaw;
    const neckRollW = 0.32 + 0.68 * neckBaseUW;
    this.fLiveBodyRollAtNeck = this.fBzRad * 0.52 * (neckRollW < 1 ? neckRollW : 1);

    // 2. Live Head Joint at top of neck (0.00px disconnect!)
    this.fNeckRoll = this.fAzRad * 0.32;
    this.fNeckFollowX = this.fAx * 6.5;
    const neckLenScale = 1 + this.fAy * 0.14;
    const neckVecX = this.fHeadBase0X - this.fNeckBase0X + this.fNeckFollowX;
    const neckVecY = (this.fHeadBase0Y - this.fNeckBase0Y) * neckLenScale;
    this.rotate2DInPlace(
      this.fLiveNeckBaseX + neckVecX,
      this.fLiveNeckBaseY + neckVecY,
      this.fLiveNeckBaseX,
      this.fLiveNeckBaseY,
      this.fLiveBodyRollAtNeck + this.fNeckRoll
    );
    this.fLiveHeadPivotX = this.tmpX;
    this.fLiveHeadPivotY = this.tmpY;
    const totalHeadRoll = this.fLiveBodyRollAtNeck + this.fAzRad * 0.78;
    this.fCosHeadRoll = Math.cos(totalHeadRoll);
    this.fSinHeadRoll = Math.sin(totalHeadRoll);

    // 3. Shared expression scalars
    this.fOpenL = Math.max(0, Math.min(1.25, p.ParamEyeLOpen));
    this.fOpenR = Math.max(0, Math.min(1.25, p.ParamEyeROpen));
    this.fSmileL = Math.max(0, Math.min(1, p.ParamEyeLSmile));
    this.fSmileR = Math.max(0, Math.min(1, p.ParamEyeRSmile));
    this.fStarry = Math.max(0, Math.min(1, p.ParamEyeStarry));
    this.fMouthOpen = Math.max(0, Math.min(1, p.ParamMouthOpenY));
    this.fMouthForm = Math.max(-1, Math.min(1, p.ParamMouthForm));
    this.fMouthFunnel = Math.max(0, Math.min(1, p.ParamMouthFunnel));
    this.fMouthPucker = Math.max(0, Math.min(1, p.ParamMouthPucker));
    this.fMouthX = Math.max(-1, Math.min(1, p.ParamMouthX));
    this.fCheekPuff = Math.max(0, Math.min(1, p.ParamCheekPuff));

    this.fClosedFactorL = lidClosure(this.fOpenL, this.fSmileL, this.expressive);
    this.fClosedFactorR = lidClosure(this.fOpenR, this.fSmileR, this.expressive);

    if (this.expressive) this.fMouthOpen *= 1 - 0.96 * (p.ParamLipPress ?? 0);
    const openT = this.expressive ? smoothstep01(0.045, 0.145, this.fMouthOpen) : smoothstep01(0.10, 0.16, this.fMouthOpen);
    this.fOpenAlpha = openT;
    this.fClosedMouthAlpha = 1 - openT;
    const poutDriver = Math.max(this.fMouthPucker, this.fMouthFunnel);
    this.fPoutBlend = this.expressive
      ? smoothstep01(0.66, 0.90, this.fMouthPucker) * (1 - smoothstep01(0.40, 0.75, this.fMouthOpen))
      : smoothstep01(0.36, 0.50, poutDriver);
    this.fMouthScaleX =
      0.86 + this.fMouthForm * 0.28 - this.fMouthFunnel * 0.32 - this.fMouthPucker * 0.38;
    this.fMouthScaleY =
      0.24 + this.fMouthOpen * 0.92 + this.fMouthFunnel * 0.24 - this.fMouthPucker * 0.16;
    this.fMouthShiftX = this.fMouthX * 7.5;
    this.fTailTravelActive = Math.abs(p.ParamTailSway) > 0.002;

    // Bust field (amplitudes in px, scaled by the rig's own amount)
    const bust = manifest.bust;
    const bustX = p.ParamBustX || 0;
    const bustY = p.ParamBustY || 0;
    if (bust && bust.amount > 0 && Math.abs(bustX) + Math.abs(bustY) > 1e-4) {
      // Capped so the displacement gradient stays < 1 (no triangle fold-over).
      const amt = Math.min(1.5, bust.amount);
      this.fBustActive = true;
      this.fBustLX = bust.left[0];
      this.fBustLY = bust.left[1];
      this.fBustRX = bust.right[0];
      this.fBustRY = bust.right[1];
      this.fBustRx = bust.radius[0];
      this.fBustRy = bust.radius[1];
      this.fBustInvRx = 1 / bust.radius[0];
      this.fBustInvRy = 1 / bust.radius[1];
      this.fBustDX = bustX * bust.radius[0] * 0.2 * amt;
      this.fBustDY = bustY * bust.radius[1] * 0.26 * amt;
      this.fBustSquash = bustY * 0.09 * amt;
    } else {
      this.fBustActive = false;
    }

    // 4. Shared 4x4 Bezier Warp Grids (computed once per deformed frame)
    this.faceWarpDx.fill(0);
    this.faceWarpDy.fill(0);
    const puffX = this.fCheekPuff * 12.0;
    const jawDrop = this.fMouthOpen * 5.8;
    const turnCheek = this.fAx * (this.expressive ? 11 : 6.2);
    this.faceWarpDx[8] = -puffX + turnCheek * 0.65;
    this.faceWarpDx[9] = -puffX * 0.3 + turnCheek;
    this.faceWarpDx[10] = puffX * 0.3 + turnCheek;
    this.faceWarpDx[11] = puffX + turnCheek * 0.65;
    this.faceWarpDy[8] = this.fCheekPuff * 2.5;
    this.faceWarpDy[11] = this.fCheekPuff * 2.5;
    this.faceWarpDx[12] = -puffX * 0.4 + turnCheek * 0.22;
    this.faceWarpDx[13] = this.faceWarpDx[14] = turnCheek * (this.expressive ? 1.18 : 0.18);
    this.faceWarpDx[15] = puffX * 0.4 + turnCheek * 0.22;
    this.faceWarpDy[13] = jawDrop;
    this.faceWarpDy[14] = jawDrop;

    this.backHairWarpDx.fill(0);
    this.backHairWarpDy.fill(0);
    const s1 = p.ParamHairBack1 * 19;
    const s2 = p.ParamHairBack2 * 36;
    const breathSpread = this.fBreath * 5.2;
    for (let c = 0; c < 4; c++) {
      const side = (c - 1.5) / 1.5;
      this.backHairWarpDx[4 + c] = s1 * 0.5;
      this.backHairWarpDx[8 + c] = s1 * 0.95 + side * breathSpread * 0.5;
      this.backHairWarpDx[12 + c] = s2 + side * breathSpread;
      this.backHairWarpDy[8 + c] = -Math.abs(s1) * 0.14;
      this.backHairWarpDy[12 + c] = -Math.abs(s2) * 0.19;
    }

    this.skirtWarpDx.fill(0);
    this.skirtWarpDy.fill(0);
    const sway1 = p.ParamSkirtSway * 16;
    const sway2 = p.ParamSkirtSway * 34;
    const flare = Math.abs(p.ParamSkirtSway) * 15 + this.fBreath * 4.0;
    for (let c = 0; c < 4; c++) {
      const side = (c - 1.5) / 1.5;
      this.skirtWarpDx[4 + c] = sway1 * 0.45 + side * flare * 0.25;
      this.skirtWarpDx[8 + c] = sway1 * 0.95 + side * flare * 0.65;
      this.skirtWarpDx[12 + c] = sway2 + side * flare;
      this.skirtWarpDy[8 + c] = -Math.abs(sway1) * 0.12 - side * p.ParamSkirtSway * 3.5;
      this.skirtWarpDy[12 + c] = -Math.abs(sway2) * 0.18 - side * p.ParamSkirtSway * 6.0;
    }
  }

  private readonly gripTarget = new Float32Array(2);
  private readonly gripSelf = new Float32Array(2);

  /**
   * Rig-declared grip bindings (`grip: { part, at }`): after every part has been deformed this
   * frame, pull each gripping part so its `at` point lands exactly where the same rest-pose point
   * of the target part now is (e.g. a hand holding up a skirt follows the skirt sway).
   */
  private applyGripBindings(): void {
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      const grip = part.meta.grip;
      if (!grip || !part.meta.visible) continue;
      const target = this.partMap.get(grip.part);
      if (!target || !target.meta.visible) continue;
      const [gx, gy] = grip.at;
      sampleGridInto(target.grid, gx, gy, this.gripTarget);
      sampleGridInto(part.grid, gx, gy, this.gripSelf);
      applyGripOffsetInPlace(
        part.deformedPositions,
        part.basePositions,
        part.rootX,
        part.rootY,
        gx,
        gy,
        this.gripTarget[0] - this.gripSelf[0],
        this.gripTarget[1] - this.gripSelf[1]
      );
    }
  }

  /** A layer's gaze, scale and projection are constant across the mesh. */
  private deformEye(part: LoadedPart, p: ParamValues, a: UnifiedRigAnchors): void {
    const { role, basePositions: base, deformedPositions: dst, uvs } = part;
    const left = part.sideSign >= 0, side = left ? 1 : -1;
    const open = left ? this.fOpenL : this.fOpenR, smile = left ? this.fSmileL : this.fSmileR;
    const b = part.meta.bounds, cx = b.x + b.w * 0.5, cy = b.y + b.h * 0.5;
    const separate = left ? this.hasIndependentPupilsL : this.hasIndependentPupilsR;
    const custom = this.renderConfig.expressive && !this.expressive ? undefined : this.renderConfig.eyeGaze;
    const gaze = resolveEyeGazeConfig(custom, separate);
    const anchor = left ? this.manifest!.eyeLCenter : this.manifest!.eyeRCenter;
    const turn = this.fAx * side;
    const far = Math.max(0, turn);
    const isIris = role === PartRole.EYE_IRIS, isPupil = role === PartRole.EYE_PUPIL;
    const moving = role >= PartRole.EYE_IRIS && role <= PartRole.EYE_STARRY;
    const center = this.expressive ? anchor[0] : cx;
    const width = this.expressive ? 1 - 0.16 * far * far - 0.025 * turn * turn :
      role === PartRole.BROW ? 1 : 1 - Math.max(0, -turn) * (moving ? 0.09 : 0.1);
    const squeeze = Math.max(0, 1 - open), wide = Math.max(0, open - 1);
    let dx = 0, dy = 0, sx = 1, sy = 1, angle = 0, depth = 0.73, vertical = 0.69;
    const jx = p.ParamEyeJellyX, jy = p.ParamEyeJellyY;
    if (moving) {
      let travelX: number, travelY: number, wobbleX: number, wobbleY: number;
      if (isIris || isPupil) {
        const up = p.ParamEyeBallY >= 0;
        travelX = isPupil ? gaze.pupilX : gaze.irisX;
        travelY = isPupil ? (up ? gaze.pupilUpY : gaze.pupilDownY) : (up ? gaze.irisUpY : gaze.irisDownY);
        wobbleX = isPupil ? 1.5 : separate ? 0.9 : 1.2;
        wobbleY = isPupil ? 1.25 : separate ? 0.8 : 1;
        const scale = 1 - Math.max(0, open - 1.02) * (isPupil ? 0.24 : 0.20);
        const shear = isPupil ? 0.030 : separate ? 0.024 : 0.028;
        sx = scale * (isPupil ? 1 - Math.abs(p.ParamEyeBallX) * 0.08 : 1) *
          (1 + jx * (isPupil ? 0.042 : separate ? 0.032 : 0.038) - jy * shear);
        sy = scale * (isPupil ? 1 - Math.abs(p.ParamEyeBallY) * 0.06 : 1) *
          (1 - jx * shear + jy * (isPupil ? 0.046 : separate ? 0.036 : 0.042));
        depth = 0.74;
      } else if (role === PartRole.EYE_HIGHLIGHT_MAIN) {
        travelX = gaze.highlightMainX; travelY = gaze.highlightMainY;
        wobbleX = this.expressive ? 1.75 : 3.6; wobbleY = this.expressive ? 1.55 : 3;
        sx = 1 + squeeze * 0.18; sy = 0.68 + Math.min(1, open) * 0.32;
        depth = 0.76; vertical = 0.70;
      } else if (role === PartRole.EYE_HIGHLIGHT_SUB) {
        travelX = gaze.highlightSubX; travelY = gaze.highlightSubY;
        wobbleX = -1.8; wobbleY = 2.2;
        depth = 0.75; vertical = 0.70;
      } else {
        travelX = resolveStarryEyeGazeX(custom, separate); travelY = resolveStarryEyeGazeY(custom, separate);
        wobbleX = 3; wobbleY = 2.6;
        sx = sy = 0.62 + 0.08 * Math.sin(this.fTimeSec * 5.2 + (left ? 0.8 : 0));
        angle = Math.sin(this.fTimeSec * 2.4 + (left ? 0.5 : 0)) * 0.07;
        depth = 0.76; vertical = 0.70;
      }
      dx = p.ParamEyeBallX * travelX * a.eyeGazeScaleX + jx * wobbleX * Math.max(0.55, a.eyeGazeScaleX);
      dy = -p.ParamEyeBallY * travelY * a.eyeGazeScaleY + jy * wobbleY * Math.max(0.55, a.eyeGazeScaleY);
    } else if (role === PartRole.EYE_SCLERA || role === PartRole.EYE_LASHES_LOWER) {
      depth = 0.72; vertical = 0.68;
    } else if (role === PartRole.EYE_CREASE) {
      depth = 0.74; vertical = 0.70;
    } else if (role === PartRole.BROW) {
      // Tracking reports positive inner-brow lift. The character's left brow is on screen right.
      angle = (left ? p.ParamBrowLAngle : p.ParamBrowRAngle) * side * (this.expressive ? 0.31 : -0.22);
      dy = -(left ? p.ParamBrowLY : p.ParamBrowRY) * 10.5;
      depth = 0.76; vertical = 0.74;
    }

    // Both eyelids, iris and glints pivot around the same eyeball during a turn.
    if (this.expressive) {
      depth = 1.35 - far * 0.12;
      vertical = 1.03;
    }
    const pupilFlex = this.expressive && isIris && !separate ?
      smile * 0.12 - wide * 0.45 - Math.abs(jx) * 0.07 : 0;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    for (let i = 0; i < base.length; i += 2) {
      const u = uvs[i], v = uvs[i + 1];
      let x = base[i], y = base[i + 1];
      if (moving) {
        if (pupilFlex) {
          const px = x - anchor[0], py = y - anchor[1];
          const falloff = Math.max(0, 1 - (px * px + py * py) / (b.w * b.h * 0.095));
          x += px * falloff * falloff * pupilFlex;
          y += py * falloff * falloff * pupilFlex;
        }
        x = cx + (x - cx) * sx;
        y = cy + (y - cy) * sy;
      } else if (role === PartRole.EYE_SCLERA) {
        const pivot = b.y + b.h * 0.58;
        y = pivot + (y - pivot) * (0.05 + Math.max(0.04, open) * 0.95);
        if (smile > 0.01 && v > 0.5) y -= smile * (this.expressive ? 7 : 4.2) * evalBezierPath1D(u, 0, 1, 1, 0) * (2 * v - 1);
      } else if (role === PartRole.EYE_LASHES_UPPER) {
        const drop = evalBezierPath1D(u, 0.55, 1.12, 1.12, 0.55);
        y += (squeeze * 18 * drop - wide * 4.5 * drop) * a.eyeBlinkScale;
        if (smile > 0.01) y += smile * 3.2 * evalBezierPath1D(u, 0.15, -0.45, -0.45, 0.15);
        const wing = Math.pow(left ? u : 1 - u, 2.2);
        y += p.ParamLashWiggle * 3 * wing;
        x += p.ParamLashWiggle * 1.1 * wing * side;
      } else if (role === PartRole.EYE_LASHES_LOWER) {
        y -= smile * (this.expressive ? 7 : 4.2) * evalBezierPath1D(u, 0.1, 1, 1, 0.1);
      } else if (role === PartRole.EYE_CREASE) {
        const curve = evalBezierPath1D(u, 0.5, 1.08, 1.08, 0.5);
        y += (squeeze * 11 * curve - wide * 5 * curve) * a.eyeBlinkScale - smile * 1.8 * curve;
      } else if (role === PartRole.EYE_CLOSED) {
        y += (0.55 - smile) * 6 * evalBezierPath1D(u, 0.1, 1.1, 1.1, 0.1);
      } else if (role === PartRole.BROW) {
        y -= (left ? p.ParamBrowLForm : p.ParamBrowRForm) * 3.8 * evalBezierPath1D(u, -0.3, 1, 1, -0.3);
      } else y = cy + (y - cy) * (0.25 + Math.max(0.05, open) * 0.75);
      if (angle) {
        const px = x - cx, py = y - cy;
        x = cx + px * cos - py * sin;
        y = cy + px * sin + py * cos;
      }
      x = center + (x + dx - center) * width;
      this.applyHeadTransformInPlace(x, y + dy, depth, vertical, 0.05);
      dst[i] = this.tmpX; dst[i + 1] = this.tmpY;
    }
  }

  private deformMouth(part: LoadedPart, p: ParamValues): void {
    const { role, basePositions: base, deformedPositions: dst, uvs } = part;
    const b = part.meta.bounds, cx = b.x + b.w * 0.5, cy = b.y + b.h * 0.5;
    const open = this.fMouthOpen, form = this.fMouthForm, side = this.fMouthX;
    const pucker = this.fMouthPucker, funnel = this.fMouthFunnel, shift = this.fMouthShiftX;
    const [mx, my] = this.manifest!.mouthCenter;
    const press = p.ParamLipPress ?? 0, bite = p.ParamLowerBite ?? 0;
    const liftL = p.ParamMouthSmileL ?? 0, liftR = p.ParamMouthSmileR ?? 0;
    const pout = role === PartRole.MOUTH_POUT, closed = role === PartRole.MOUTH_CLOSED;
    const top = my - 4 - open * 6.5;
    const height = 0.06 + open * (1.01 + funnel * 0.08 - pucker * 0.05);
    const width = Math.max(0.43, 0.9 + form * 0.22 - funnel * 0.31 - pucker * 0.26);
    for (let i = 0; i < base.length; i += 2) {
      const u = uvs[i], v = uvs[i + 1];
      let x = base[i], y = base[i + 1];
      if (closed) {
        const curve = evalBezierPath1D(u, 1, -0.15, -0.15, 1);
        x = cx + (x - cx) * Math.max(0.45, 0.92 + form * 0.22 - pucker * 0.36) + shift;
        // The resting stroke already curves upward. A frown has to counter that arc first.
        y -= form * (this.expressive && form < 0 ? 14 : 5) * curve;
        y -= side * (u - 0.5) * 6;
        if (this.expressive) {
          x += (mx - x) * press * 0.15;
          y += (my - 3 - y) * press * 0.52;
        }
      } else if (pout) {
        x = cx + (x - cx) * (0.72 + funnel * 0.40 - pucker * 0.20) + shift * 0.85;
        y = cy + (y - cy) * (0.52 + open * 0.68 + funnel * 0.16 - pucker * 0.14);
      } else if (this.expressive) {
        // Cavity, lips, tongue and teeth share the same hinge, measured on the source canvas.
        const relative = (x - mx) / 20;
        const fromTop = y - (my - 11);
        const corners = Math.min(1.2, relative * relative);
        y = top + fromTop * height;
        if (role === PartRole.MOUTH_TEETH) {
          y = top + fromTop * (0.82 + open * 0.24 + bite * 0.82) + bite * 0.35 + funnel * open * 0.9;
        } else if (role === PartRole.MOUTH_TONGUE) {
          y += height * (2.4 * open - (p.ParamTongueUp ?? 0) * 5.8 * (1 - corners));
        }
        // The source tapers from ±20 to ±8 px. Expand its lower half to round O without hiding tongue or teeth.
        const round = 1 + funnel * (1.1 * smoothstep01(-1, 26, fromTop) - 0.2);
        x = mx + (x - mx) * width * round + shift;
        y += (top + height * 13 - y) * (0.12 * funnel * corners);
        y -= form * 3.4 * corners * (1 - funnel) + side * relative * 2.0;
      } else if (role === PartRole.MOUTH_CAVITY) {
        const pivot = b.y + b.h * 0.24;
        const corner = evalBezierPath1D(u, 1, 0, 0, 1) * (1 - v * 0.65);
        x = cx + (x - cx) * Math.max(0.42, this.fMouthScaleX) + shift;
        y = pivot + (y - pivot) * this.fMouthScaleY - form * 4.2 * corner;
        y -= side * (u - 0.5) * 4.8;
      } else if (role === PartRole.MOUTH_TEETH || role === PartRole.MOUTH_TONGUE) {
        const teeth = role === PartRole.MOUTH_TEETH;
        const pivot = b.y + b.h * (teeth ? 0.22 : 0.15);
        const scale = teeth ? Math.max(0.55, this.fMouthScaleX * 0.94) : Math.max(0.5, this.fMouthScaleX * 0.95);
        x = cx + (x - cx) * scale + shift * 0.96;
        y = teeth ? pivot + (y - pivot) * (0.55 + open * 0.45) - form * 1.5
          : pivot + (y - pivot) * (0.38 + open * 0.8) + open * 3.2 + pucker * 2.2;
        y -= side * (u - 0.5) * 3.6;
      } else {
        x = cx + (x - cx) * Math.max(0.5, this.fMouthScaleX) + shift;
        y = cy + (y - cy) * (0.4 + open * 0.65);
      }
      if (this.expressive) {
        const across = (base[i] - mx) / 20;
        const lift = (across > 0 ? liftL : liftR) - 0.6 * Math.min(liftL, liftR);
        y -= Math.min(1, across * across) * lift * 4.4;
        x += (x - mx) * (-0.10 * this.fAx * this.fAx - 0.065 * this.fAx * across);
        y += this.fAy * across * across * 1.3;
        this.applyHeadTransformInPlace(x, y, 1.51, 1.1, 0.05);
      } else this.applyHeadTransformInPlace(x, y, pout ? 0.77 : 0.76, pout ? 0.71 : 0.70, 0.05);
      dst[i] = this.tmpX; dst[i + 1] = this.tmpY;
    }
  }

  /** Evaluate each horizontal Bezier curve just once per grid column. Panels sample the parent field. */
  private deformSkirt(part: LoadedPart, p: ParamValues, skirt?: PartRect): void {
    const { basePositions: base, deformedPositions: dst, uvs } = part;
    const stride = (part.grid.cols + 1) * 2, { bounds } = part.meta;
    const hem = skirt ? skirt.y + Math.max(1, skirt.h) : 0;
    const mult = part.isSkirtPanel ? 1 + part.hashPhase * 0.14 * 0.35 : 1;
    const dx = this.skirtWarpDx, dy = this.skirtWarpDy;
    for (let c = 0; c < stride; c += 2) {
      const u = skirt ? Math.max(0, Math.min(1, (base[c] - skirt.x) / Math.max(1, skirt.w))) : uvs[c];
      // The waist is fixed, and the second row moves only horizontally.
      const x1 = evalBezierPath1D(u, dx[4], dx[5], dx[6], dx[7]);
      const x2 = evalBezierPath1D(u, dx[8], dx[9], dx[10], dx[11]);
      const x3 = evalBezierPath1D(u, dx[12], dx[13], dx[14], dx[15]);
      const y2 = evalBezierPath1D(u, dy[8], dy[9], dy[10], dy[11]);
      const y3 = evalBezierPath1D(u, dy[12], dy[13], dy[14], dy[15]);
      for (let i = c; i < base.length; i += stride) {
        const local = uvs[i + 1];
        const v = skirt ? Math.max(0, Math.min(1, (base[i + 1] - skirt.y) / Math.max(1, skirt.h))) : local;
        let x = base[i] + Math.fround(evalBezierPath1D(v, 0, x1, x2, x3)) * mult;
        let y = base[i + 1] + Math.fround(evalBezierPath1D(v, 0, 0, y2, y3));
        if (part.isBackLayer) {
          const extra = Math.max(0, (base[i + 1] - hem) / Math.max(1, bounds.y + bounds.h - hem));
          x += p.ParamSkirtSway * 14 * extra;
          y -= Math.abs(p.ParamSkirtSway) * 3.5 * extra;
        }
        if (part.isSkirtRibbon) {
          const tip = local * Math.sqrt(local);
          x += p.ParamRibbonSway * 10 * tip;
          y -= Math.abs(p.ParamRibbonSway) * 2.5 * tip;
        }
        this.evalBodyPointInPlace(x, y, part.isBackLayer ? 0.94 : 1.05, true);
        dst[i] = this.tmpX;
        dst[i + 1] = this.tmpY;
      }
    }
  }

  private deformPart(part: LoadedPart, p: ParamValues, anchors: UnifiedRigAnchors): void {
    const role = part.role;
    const base = part.basePositions;
    const dst = part.deformedPositions;
    const uvs = part.uvs;
    const ax = this.fAx;
    const ay = this.fAy;
    const bx = this.fBx;
    const breath = this.fBreath;
    const openL = this.fOpenL;
    const openR = this.fOpenR;
    const smileL = this.fSmileL;
    const smileR = this.fSmileR;
    const starry = this.fStarry;
    const mouthFunnel = this.fMouthFunnel;
    const mouthPucker = this.fMouthPucker;
    const cheekPuff = this.fCheekPuff;
    const timeSec = this.fTimeSec;

    let opacity = part.meta.opacity;
    let ledGlow = 0;
    let cheekBlush = 0;
    let sparkleBoost = 0;

    const isLeftPart = part.sideSign >= 0;
    const eyeClosedF = isLeftPart ? this.fClosedFactorL : this.fClosedFactorR;

    if (role === PartRole.EYE_CLOSED) {
      opacity = computeClosedEyeOpacity(part.meta.opacity, eyeClosedF);
    } else if (
      role === PartRole.EYE_SCLERA ||
      role === PartRole.EYE_IRIS ||
      role === PartRole.EYE_PUPIL ||
      role === PartRole.EYE_HIGHLIGHT_MAIN ||
      role === PartRole.EYE_HIGHLIGHT_SUB ||
      role === PartRole.EYE_LASHES_UPPER ||
      role === PartRole.EYE_LASHES_LOWER ||
      role === PartRole.EYE_GENERIC
    ) {
      const eyeOpenVal = isLeftPart ? openL : openR;
      const closeFade = eyeOpenVal < 0.16 ? Math.max(0, (eyeOpenVal - 0.04) / 0.12) : 1;
      opacity *= Math.max(0, 1 - eyeClosedF * 1.15) * closeFade;
    } else if (role === PartRole.EYE_STARRY) {
      const eyeOpenVal = isLeftPart ? openL : openR;
      opacity = computeStarryEyeOpacity(part.meta.opacity, starry, eyeClosedF, eyeOpenVal);
    } else if (role === PartRole.EYE_CREASE) {
      opacity *= Math.max(0.28, 1 - eyeClosedF * 0.7);
    }

    if (role === PartRole.MOUTH_CLOSED) {
      opacity *= this.fClosedMouthAlpha;
    } else if (role === PartRole.MOUTH_POUT) {
      opacity *= this.fOpenAlpha * this.fPoutBlend;
    } else if (role === PartRole.MOUTH_CAVITY || role === PartRole.MOUTH_TONGUE) {
      opacity *= this.fOpenAlpha * (1 - this.fPoutBlend);
      if (this.expressive && role === PartRole.MOUTH_TONGUE) opacity *= 1 - 0.75 * (p.ParamLowerBite ?? 0);
    } else if (role === PartRole.MOUTH_TEETH) {
      opacity *=
        this.fOpenAlpha *
        (1 - this.fPoutBlend) *
        Math.max(0.18, 1 - mouthPucker * 0.65 - mouthFunnel * 0.35);
    } else if (role === PartRole.MOUTH_GENERIC) {
      opacity *= Math.max(0.15, this.fOpenAlpha);
    }

    // STRICT: Only LangCore's cybernetic cat ears trigger LED glow (Dafeiyu head_fin_L/R never do)
    if (role === PartRole.CAT_EAR) {
      ledGlow = this.expressive
        ? Math.max(0, p.ParamCatEarGlow) * 0.475 + Math.max(0, p.ParamCatEarGlow - 0.9) * 0.475
        : Math.max(0, (p.ParamCatEarGlow - 0.45) * 0.95);
    }
    if (role === PartRole.BUTTERFLY) {
      sparkleBoost = 0.25 + (smileL + smileR) * 0.2 + Math.abs(p.ParamCatEarBounce) * 0.35;
    }
    if (role === PartRole.FACE_BASE) {
      // Avoid double-stacking shader cheek blush on rigs that already provide dedicated blush_L/R parts
      const hasDedicatedBlush = this.partMap.has('blush_L') || this.partMap.has('blush_R');
      cheekBlush = hasDedicatedBlush ? 0 : Math.max(0, p.ParamCheek);
    }
    if (role === PartRole.BLUSH) {
      opacity *= Math.max(0.15, Math.min(0.88, 0.2 + p.ParamCheek * 0.68));
    }
    if (
      role === PartRole.EYE_HIGHLIGHT_MAIN ||
      role === PartRole.EYE_HIGHLIGHT_SUB ||
      role === PartRole.EYE_STARRY
    ) {
      sparkleBoost = 0.7 + (this.expressive ? (isLeftPart ? smileL : smileR) * 0.7 : (smileL + smileR) * 0.35) + starry * 0.45;
    } else if (part.isIrisGlow) {
      sparkleBoost = 0.42 + (smileL + smileR) * 0.25 + starry * 0.35;
    } else if (part.isTailGlow) {
      sparkleBoost = 0.22 + Math.abs(p.ParamTailSway) * 0.25;
    }
    if (role === PartRole.NECK_SHADOW) {
      opacity *= Math.max(0.35, Math.min(1.0, 0.72 - ay * 0.35));
    }

    part.liveOpacity = opacity;
    part.liveLedGlow = ledGlow;
    part.liveCheekBlush = cheekBlush;
    part.liveSparkleBoost = sparkleBoost;
    if (role >= PartRole.EYE_SCLERA && role <= PartRole.BROW) {
      this.deformEye(part, p, anchors);
      return;
    }
    if (role >= PartRole.MOUTH_CLOSED && role <= PartRole.MOUTH_GENERIC) {
      this.deformMouth(part, p);
      return;
    }
    const rootX = part.rootX;
    const rootY = part.rootY;
    const strandLag = part.hashPhase * 0.14;
    if (role === PartRole.SKIRT_PLEATED || (role === PartRole.CLOTH_SWAY && anchors.skirt)) {
      this.deformSkirt(part, p, role === PartRole.CLOTH_SWAY ? anchors.skirt : undefined);
      return;
    }
    if (role === PartRole.FACE_EXTRA) {
      for (let i = 0; i < base.length; i += 2) {
        this.applyHeadTransformInPlace(base[i], base[i + 1], 0.45, 0.38, 0.05);
        dst[i] = this.tmpX;
        dst[i + 1] = this.tmpY;
      }
      return;
    }
    if (role === PartRole.WHALE_TAIL) {
      const spine = anchors.tailSpine;
      const weights = part.tailWeights ??= tailWeights(base, spine);
      const sway = p.ParamTailSway;
      const mid = sway * 22 + bx * 8, tip = sway * 40 - bx * 10;
      const rotation = -sway * 0.14 + bx * 0.06;
      const amplitude = 2.6 + Math.abs(sway) * 5.5;
      for (let i = 0, j = 0; i < base.length; i += 2) {
        const s = weights[j++], wave = weights[j++], falloff = weights[j++];
        const travel = this.fTailTravelActive ? Math.sin(s * Math.PI * 1.75 - timeSec * 2.1) * amplitude * s : 0;
        const across = mid * wave + tip * falloff + travel;
        const along = -Math.abs(sway) * 6.5 * falloff + (breath - 0.5) * 3.5 * s;
        const x = base[i] + (spine.perpX * across + spine.dirX * along);
        const y = base[i + 1] + (spine.perpY * across + spine.dirY * along);
        this.rotate2DInPlace(x, y, spine.rootX, spine.rootY, rotation * Math.min(1, s * 1.35));
        this.evalBodyPointInPlace(this.tmpX, this.tmpY, 0.92, true);
        dst[i] = this.tmpX;
        dst[i + 1] = this.tmpY;
      }
      return;
    }

    const side = isLeftPart ? anchors.left : anchors.right;
    const stride = (part.grid.cols + 1) * 2;
    // Shared row coordinates give every vertex on the strand the same flex and root weight.
    if (role === PartRole.HAIR_BACK_STRAND || role === PartRole.HAIR_BANGS) {
      const back = role === PartRole.HAIR_BACK_STRAND;
      const parent = back ? anchors.back : anchors.bangs;
      const phase = 1 + strandLag * (back ? 0.55 : 0.4);
      const sway = p.ParamHairBack2 * 36 * phase;
      for (let row = 0; row < base.length; row += stride) {
        const y = base[row + 1];
        const v = parent ? Math.max(0, Math.min(1, (y - parent.y) / Math.max(1, parent.h))) : uvs[row + 1];
        const root = hairRootWeight(anchors.hairRoots, y, v);
        const tip = back ? Math.pow(v, 1.6) : Math.pow(Math.max(0, (v - 0.18) / 0.82), 1.65);
        const dx = back
          ? p.ParamHairBack1 * 18 * phase * Math.sin(v * Math.PI * 0.88) + sway * tip
          : p.ParamHairFront * 15 * tip * phase;
        const lift = back ? Math.abs(sway) * 0.15 * tip : Math.abs(p.ParamHairFront) * 2.8 * tip;
        for (let i = row; i < row + stride; i += 2) {
          const spread = back ? (base[i] - this.fHeadBase0X) / 220 * breath * 5 * tip : 0;
          this.applyHairTransformInPlace(base[i] + (dx + spread), y - lift, root,
            back ? -0.45 : 0.88, back ? -0.32 : 0.82, back ? 0.04 : 0.05);
          dst[i] = this.tmpX;
          dst[i + 1] = this.tmpY;
        }
      }
      return;
    }
    if (role === PartRole.ARM_LIMB) {
      const arm = side.arm ?? part;
      const { rootX: sx, rootY: sy } = arm;
      const { y: top, h } = arm.meta.bounds;
      this.evalBodyPointInPlace(sx, sy, 1, true);
      // All sleeve and hand meshes rotate about the same live shoulder.
      const shoulder = Math.max(0, (this.fBodyPivotY - sy) / this.fUpperSpan);
      const roll = this.fBzRad * 0.52 * Math.min(1, 0.32 + 0.68 * shoulder);
      const swing = (breath - 0.5) * 0.048 + (isLeftPart ? p.ParamArmL : p.ParamArmR) * 0.25;
      const angle = roll - p.ParamSkirtSway * 0.058 + (isLeftPart ? -swing : swing);
      const cos = Math.cos(angle), sin = Math.sin(angle);
      for (let row = 0; row < base.length; row += stride) {
        const v = Math.max(0, Math.min(1, (base[row + 1] - top) / Math.max(1, h)));
        const offset = p.ParamRibbonSway * 9.5 * Math.pow(v, 1.65);
        const y = base[row + 1] - sy;
        for (let i = row; i < row + stride; i += 2) {
          const x = base[i] + offset - sx;
          dst[i] = this.tmpX + x * cos - y * sin;
          dst[i + 1] = this.tmpY + x * sin + y * cos;
        }
      }
      return;
    }
    const hair = side.sideHair ?? part;
    const sideParentTopY = hair.meta.bounds.y, sideParentH = Math.max(1, hair.meta.bounds.h);
    const fin = role === PartRole.HEAD_FIN && side.fin ? side.fin : part;
    const hat = !part.isBowHead && anchors.headdress ? anchors.headdress : part;

    const bustSoft = this.fBustActive && part.bustMode === BustMode.SOFT;
    let bustRigidDx = 0;
    let bustRigidDy = 0;
    if (this.fBustActive && part.bustMode === BustMode.RIGID) {
      this.applyBustFieldInPlace(part.bustAnchorX, part.bustAnchorY);
      bustRigidDx = (this.tmpX - part.bustAnchorX) * 0.8;
      bustRigidDy = (this.tmpY - part.bustAnchorY) * 0.8;
    }

    for (let i = 0; i < base.length; i += 2) {
      const bx0 = base[i];
      const by0 = base[i + 1];
      const u = uvs[i];
      const v = uvs[i + 1];

      let x = bx0;
      let y = by0;
      if (bustSoft) {
        this.applyBustFieldInPlace(bx0, by0);
        x = this.tmpX;
        y = this.tmpY;
      } else {
        x += bustRigidDx;
        y += bustRigidDy;
      }

      // Each branch writes its final projected point to tmpX/tmpY.
      switch (role) {
        case PartRole.BODY_INNER:
        case PartRole.BODY_GENERIC: {
          const inner = role === PartRole.BODY_INNER;
          if ((inner || part.isNeckSubPart) && by0 < this.fNeckCollarY) this.applyNeckDeformInPlace(x, y);
          else {
            const height = inner ? (by0 - this.fNeckCollarY) / 240 : v;
            const chestBell = Math.sin(Math.min(1, Math.max(0, height)) * Math.PI);
            x += (u - 0.5) * chestBell * breath * (inner ? 4.8 : 3.8);
            this.evalBodyPointInPlace(x, y, 1, true);
          }
          break;
        }
        case PartRole.JACKET_TORSO: {
          const lapelSpread =
            (u - 0.5) * (breath * 7.8 + Math.abs(bx) * 3.5) * (0.35 + v * 0.65);
          const hemFloat = p.ParamSkirtSway * 7.0 * v * Math.sqrt(v);
          x += lapelSpread + hemFloat;
          this.evalBodyPointInPlace(x, y, 1.1, true);
          break;
        }
        case PartRole.CLOTH_SWAY: {
          const tip = v * Math.sqrt(v);
          x += p.ParamSkirtSway * (18 * Math.sin(v * Math.PI * 0.85) + 26 * tip) + p.ParamRibbonSway * 8 * tip;
          y -= Math.abs(p.ParamSkirtSway) * 5.2 * tip;
          this.evalBodyPointInPlace(x, y, part.isBackLayer ? 0.94 : 1.05, true);
          break;
        }
        case PartRole.STRAP: {
          const isLeft = part.sideSign >= 0;
          const tipPow = Math.pow(v, 1.55);
          x += p.ParamRibbonSway * 22 * tipPow + (isLeft ? 1 : -1) * breath * 2.2 * tipPow;
          y -= Math.abs(p.ParamRibbonSway) * 4.5 * tipPow;
          // Negative angle rotates downward-hanging tips (dy > 0) toward +X in +Y-down canvas space.
          this.rotate2DInPlace(x, y, rootX, rootY, -p.ParamRibbonSway * 0.05);
          this.evalBodyPointInPlace(this.tmpX, this.tmpY, 1.14, true);
          break;
        }
        case PartRole.HIP_POUCH: {
          const pouchWeight = Math.min(1, v / 0.42);
          const ribbonExtra = Math.pow(Math.max(0, (v - 0.32) / 0.68), 1.45);
          x += p.ParamSkirtSway * 14 * pouchWeight + p.ParamRibbonSway * 32 * ribbonExtra;
          y -= Math.abs(p.ParamRibbonSway) * 5.5 * ribbonExtra;
          this.rotate2DInPlace(
            x,
            y,
            rootX,
            rootY,
            -(p.ParamSkirtSway * 0.03 + p.ParamRibbonSway * 0.04)
          );
          this.evalBodyPointInPlace(this.tmpX, this.tmpY, 1.12, true);
          break;
        }
        case PartRole.WAIST_RIBBON: {
          const midW = Math.sin(v * Math.PI * 0.85);
          const tipPow = Math.pow(Math.max(0, (v - 0.16) / 0.84), 1.45);
          x +=
            (p.ParamSkirtSway * 16 * midW + p.ParamRibbonSway * 38 * tipPow + breath * 3.0 * tipPow) *
            (1 + strandLag * 0.25);
          y -= Math.abs(p.ParamRibbonSway) * 7.5 * tipPow;
          this.rotate2DInPlace(
            x,
            y,
            rootX,
            rootY,
            -(p.ParamSkirtSway * 0.03 + p.ParamRibbonSway * 0.05)
          );
          this.evalBodyPointInPlace(this.tmpX, this.tmpY, 1.09, true);
          break;
        }
        case PartRole.RIBBON: {
          const tipPow = Math.pow(v, 1.35);
          x +=
            (Math.sin(v * Math.PI) * p.ParamSkirtSway * 10 + p.ParamRibbonSway * 34 * tipPow) *
            (1 + strandLag * 0.25);
          y -= Math.abs(p.ParamRibbonSway) * 6.5 * tipPow;
          this.rotate2DInPlace(x, y, rootX, rootY, -p.ParamRibbonSway * 0.06);
          this.evalBodyPointInPlace(this.tmpX, this.tmpY, 0.96, true);
          break;
        }
        case PartRole.LOWER_BODY: {
          this.evalBodyPointInPlace(x, y, 0.98, false);
          break;
        }
        case PartRole.CHEST_ACCESSORY: {
          x += (u - 0.5) * breath * 2.8;
          const depthScale = part.isBackLayer ? 0.94 : 1.04;
          this.evalBodyPointInPlace(x, y, depthScale, true);
          break;
        }
        case PartRole.NECK_SHADOW: {
          this.applyNeckDeformInPlace(x + ax * 4.5, y - ay * 4.5);
          break;
        }
        case PartRole.TWINTAIL: {
          const sideSign = isLeftPart ? 1 : -1;
          const midW = Math.sin(v * Math.PI * 0.9);
          const tipW = Math.pow(v, 1.65);
          const asym = (isLeftPart ? 1.06 : 0.94) * (1 + strandLag * 0.25);
          const sway1 = (p.ParamHairBack1 * 22 + p.ParamHairSide1 * 10) * asym;
          const sway2 = (p.ParamHairBack2 * 48 + p.ParamHairSide2 * 18) * asym;
          const outwardBreath =
            sideSign * (breath * 5.5 + Math.abs(p.ParamHairBack2) * 8.0) * tipW;
          x += sway1 * midW + sway2 * tipW + outwardBreath;
          y -= Math.abs(sway2) * 0.14 * tipW;
          this.rotate2DInPlace(x, y, rootX, rootY, -p.ParamHairBack1 * 0.11);
          const parallaxX = -0.34 + ax * sideSign * 0.08 + part.hashPhase * 0.03;
          this.applyHeadTransformInPlace(this.tmpX, this.tmpY, parallaxX, -0.22, 0.045);
          break;
        }
        case PartRole.BUTTERFLY: {
          const sideSign = isLeftPart ? 1 : -1;
          const flutter =
            ((smileL + smileR) * 0.5 * 0.1 + p.ParamCatEarBounce * 0.19) * sideSign;
          const wingStretch = 1 + p.ParamCatEarBounce * 0.06;
          x = rootX + (x - rootX) * wingStretch;
          y = rootY + (y - rootY) * (1 + Math.abs(p.ParamCatEarBounce) * 0.04);
          this.rotate2DInPlace(x, y, rootX, rootY, flutter);
          this.applyHeadTransformInPlace(this.tmpX, this.tmpY, -0.22, 0.06, 0.05);
          break;
        }
        case PartRole.BACK_HAIR_WARP: {
          evalCubicWarpDeltaInto(u, v, this.backHairWarpDx, this.backHairWarpDy, this.warpOut);
          x += this.warpOut[0];
          y += this.warpOut[1];
          this.applyHairTransformInPlace(x, y, hairRootWeight(anchors.hairRoots, by0, v), -0.45, -0.32, 0.04);
          break;
        }
        case PartRole.CAT_EAR:
        case PartRole.HEAD_FIN: {
          const sideSign = isLeftPart ? 1 : -1;
          const perk =
            ((smileL + smileR) * 0.5 * 0.12 + p.ParamCatEarBounce * 0.17) * sideSign;
          const squash = 1 + p.ParamCatEarBounce * 0.055;
          y = fin.rootY + (y - fin.rootY) * squash;
          this.rotate2DInPlace(x, y, fin.rootX, fin.rootY, perk);
          x = fin.rootX + (this.tmpX - fin.rootX) * (1 + ax * sideSign * 0.09);
          y = this.tmpY;
          this.applyHeadTransformInPlace(x, y, -0.14, 0.1, 0.05);
          break;
        }
        case PartRole.MAID_HEADDRESS: {
          const edgeFlex = Math.pow(Math.abs(u - 0.5) * 2, 1.4);
          if (part.isBowHead) {
            const wingSide = part.sideSign !== 0 ? part.sideSign : u < 0.5 ? -1 : 1;
            x = rootX + (x - rootX) * (1 + p.ParamCatEarBounce * 0.045);
            y += p.ParamCatEarBounce * 2.6 * edgeFlex;
            this.rotate2DInPlace(x, y, rootX, rootY, p.ParamCatEarBounce * 0.08 * wingSide);
          } else {
            y += p.ParamCatEarBounce * 2.0 * edgeFlex - breath * 1.0 * (1 - v);
            this.rotate2DInPlace(x, y, hat.rootX, hat.rootY, p.ParamCatEarBounce * 0.025);
          }
          this.applyHeadTransformInPlace(this.tmpX, this.tmpY, CROWN_DEPTH_X, CROWN_DEPTH_Y, CROWN_PERSPECTIVE);
          break;
        }
        case PartRole.EAR: {
          const sideSign = isLeftPart ? 1 : -1;
          x = rootX + (x - rootX) * Math.max(0.62, 1 + ax * sideSign * (this.expressive ? -0.2 : 0.2));
          this.applyHeadTransformInPlace(x, y, -0.32, -0.18, 0.04);
          break;
        }
        case PartRole.FACE_BASE: {
          evalCubicWarpDeltaInto(u, v, this.faceWarpDx, this.faceWarpDy, this.warpOut);
          x += this.warpOut[0];
          y += this.warpOut[1];
          const chinLock = 1 - Math.pow(Math.max(0, (v - 0.58) / 0.42), 1.5) * 0.68;
          this.applyHeadTransformInPlace(x, y, 0.42 * chinLock, 0.36 * chinLock, 0.055);
          break;
        }
        case PartRole.BLUSH: {
          x += (u - 0.5) * cheekPuff * 4.5;
          this.applyHeadTransformInPlace(x, y, 0.58, 0.52, 0.052);
          break;
        }
        case PartRole.NOSE: {
          this.applyHeadTransformInPlace(x, y, this.expressive ? 1.84 : 0.88, this.expressive ? 1.28 : 0.78, 0.04);
          break;
        }
        case PartRole.GLASSES: {
          this.applyHeadTransformInPlace(x, y, 0.84, 0.76, 0.045);
          break;
        }
        case PartRole.HAIR_SIDE: {
          // Sub-segments (_mid / _tip) share parent hair_side_L/R root & continuous gv -> zero seam!
          const gv = Math.max(0, Math.min(1, (by0 - sideParentTopY) / sideParentH));
          const midW = Math.sin(gv * Math.PI * 0.85);
          const tipW = Math.pow(gv, 1.75);
          const asym = (isLeftPart ? 1.05 : 0.95) * (1 + strandLag * 0.35);
          const swayX = (p.ParamHairSide1 * 15 * midW + p.ParamHairSide2 * 30 * tipW) * asym;
          const liftY = -Math.abs(p.ParamHairSide2) * 6.0 * tipW;
          x += swayX;
          y += liftY;
          this.rotate2DInPlace(x, y, hair.rootX, hair.rootY, -p.ParamHairSide1 * 0.05);
          const sideSign = isLeftPart ? 1 : -1;
          const parallaxX = 0.76 + ax * sideSign * 0.12;
          const rootWeight = hairRootWeight(anchors.hairRoots, by0, side.sideHair ? gv : 0);
          this.applyHairTransformInPlace(this.tmpX, this.tmpY, rootWeight, parallaxX, 0.76, 0.05);
          break;
        }
        case PartRole.AHOGE: {
          const tipFlex = 1 - v;
          y = rootY + (y - rootY) * (1 + p.ParamCatEarBounce * 0.085);
          x += p.ParamAhoge * 11 * tipFlex * tipFlex;
          this.rotate2DInPlace(x, y, rootX, rootY, p.ParamAhoge * 0.36);
          this.applyHeadTransformInPlace(this.tmpX, this.tmpY, 0.72, 0.88, 0.04);
          break;
        }
        case PartRole.PROP_HEAD: {
          // Head-mounted props (e.g. defensive-coding iron basin helmet) follow head tilt & bounce cleanly
          y -= p.ParamCatEarBounce * 5.2;
          this.rotate2DInPlace(x, y, rootX, rootY, p.ParamAhoge * 0.045);
          this.applyHeadTransformInPlace(this.tmpX, this.tmpY, 0.92, 0.94, 0.06);
          break;
        }
        case PartRole.PROP_HAND: {
          // Held props (steaming rice bowl, stainless-steel rice basin) follow arm sway + breathing bob
          const isRightHand = rootX < this.fHeadBase0X;
          const armSwing = isRightHand ? p.ParamArmR : p.ParamArmL;
          const bob = Math.sin(timeSec * 2.2 + part.hashPhase * 3.1) * 3.4 - this.fBreath * 3.2;
          const sway = Math.cos(timeSec * 1.5 + part.hashPhase * 2.4) * 2.2 + p.ParamRibbonSway * 5.0;
          this.rotate2DInPlace(x, y, rootX, rootY, armSwing * 0.14 + Math.sin(timeSec * 1.8 + part.hashPhase * 3.0) * 0.028);
          this.evalBodyPointInPlace(this.tmpX + sway + armSwing * 10, this.tmpY + bob - Math.abs(armSwing) * 4, 0.45, true);
          break;
        }
        case PartRole.PROP_FLOAT: {
          // Floating meme badges & plushie (Server Busy, DeepThink, Blue Whale plushie)
          const bob = Math.sin(timeSec * 2.4 + part.hashPhase * 4.2) * 5.2;
          const drift = Math.cos(timeSec * 1.6 + part.hashPhase * 2.8) * 2.4;
          const tilt = Math.sin(timeSec * 1.9 + part.hashPhase * 3.5) * 0.042 + (this.fAzRad * 0.25);
          this.rotate2DInPlace(x, y, rootX, rootY, tilt);
          this.tmpX += drift + this.fAx * 0.26;
          this.tmpY += bob + this.fAy * 0.16;
          break;
        }
        case PartRole.FALLBACK_HEAD: {
          this.applyHeadTransformInPlace(x, y, 0.35, 0.35, 0.05);
          break;
        }
        case PartRole.FALLBACK_BODY:
        default: {
          this.evalBodyPointInPlace(x, y, 1.0, true);
          break;
        }
      }

      dst[i] = this.tmpX;
      dst[i + 1] = this.tmpY;
    }
  }

  private setStencilTest(enabled: boolean): void {
    if (this.cachedStencilTest !== enabled) {
      if (enabled) this.gl.enable(this.gl.STENCIL_TEST);
      else this.gl.disable(this.gl.STENCIL_TEST);
      this.cachedStencilTest = enabled;
    }
  }

  private setColorMask(writeColor: boolean): void {
    if (this.cachedColorMask !== writeColor) {
      this.gl.colorMask(writeColor, writeColor, writeColor, writeColor);
      this.cachedColorMask = writeColor;
    }
  }

  /** One stencil bit per mask, reused even when left and right eyes alternate in draw order. */
  private clipTo(mask: LoadedPart | LoadedPart[]): void {
    const gl = this.gl;
    this.setStencilTest(true);
    let index = this.masks.indexOf(mask);
    if (index < 0) {
      if (this.masks.length === 8) {
        gl.clear(gl.STENCIL_BUFFER_BIT);
        this.masks.length = 0;
      }
      index = this.masks.push(mask) - 1;
      const bit = 1 << index;
      gl.stencilMask(bit);
      gl.stencilFunc(gl.ALWAYS, bit, bit);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
      this.setColorMask(false);
      if (Array.isArray(mask)) {
        for (const part of mask) {
          if (isBangsEffectActive(part.meta.visible, part.liveOpacity)) this.drawPartMesh(part, 1, 0, 0, 0, 2);
        }
      } else this.drawPartMesh(mask, 1, 0, 0, 0, 2);
      this.setColorMask(true);
      gl.stencilMask(0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    }
    gl.stencilFunc(gl.EQUAL, 1 << index, 1 << index);
  }

  private setBlend(enabled: boolean, src: number, dst: number): void {
    if (this.cachedBlendEnabled !== enabled) {
      if (enabled) this.gl.enable(this.gl.BLEND);
      else this.gl.disable(this.gl.BLEND);
      this.cachedBlendEnabled = enabled;
    }
    if (enabled && (this.cachedBlendSrc !== src || this.cachedBlendDst !== dst)) {
      this.gl.blendFunc(src, dst);
      this.cachedBlendSrc = src;
      this.cachedBlendDst = dst;
    }
  }

  private drawPartMesh(
    part: LoadedPart,
    opacity: number,
    ledGlow: number,
    cheekBlush: number,
    sparkleBoost: number,
    mode: 0 | 1 | 2 | 3,
    offsetX = 0,
    offsetY = 0
  ): void {
    const gl = this.gl;

    if (mode !== 1 && this.cachedBoundTexture !== part.texture) {
      gl.bindTexture(gl.TEXTURE_2D, part.texture);
      this.cachedBoundTexture = part.texture;
    }

    if (this.cachedOffsetX !== offsetX || this.cachedOffsetY !== offsetY) {
      gl.uniform2f(this.uOffsetPx, offsetX, offsetY);
      this.cachedOffsetX = offsetX;
      this.cachedOffsetY = offsetY;
    }
    if (mode !== 1 && mode !== 2 && (this.cachedOpacity !== opacity || this.cachedLedGlow !== ledGlow ||
        this.cachedCheekBlush !== cheekBlush || this.cachedSparkleBoost !== sparkleBoost)) {
      gl.uniform4f(this.uMaterial, opacity, ledGlow, cheekBlush, sparkleBoost);
      this.cachedOpacity = opacity;
      this.cachedLedGlow = ledGlow;
      this.cachedCheekBlush = cheekBlush;
      this.cachedSparkleBoost = sparkleBoost;
    }
    if (this.cachedMode !== mode) {
      gl.uniform1i(this.uMode, mode);
      this.cachedMode = mode;
    }

    if (mode === 1) {
      gl.drawElements(gl.LINES, part.wireIndexCount, this.mesh!.type, part.wireOffset);
    } else {
      gl.drawElements(gl.TRIANGLES, part.indexCount, this.mesh!.type, part.indexOffset);
    }
  }

  public render(params: ParamValues, options: RenderOptions, forcePresent = false): void {
    if (this.contextLost) return;
    const gl = this.gl;
    const manifest = this.manifest;
    const anchors = this.anchors;
    const mesh = this.mesh;
    if (!manifest || !anchors || !mesh || this.parts.length === 0) return;

    const dpr = Math.min(this.canvas.ownerDocument.defaultView?.devicePixelRatio || window.devicePixelRatio || 1, 2);
    const displayW = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const displayH = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    const changed = this.changedChannels(params);
    const resized = this.canvas.width !== displayW || this.canvas.height !== displayH;
    // A retained frame is valid for display. CanvasCaptureMediaStream still needs a new presentation.
    if (!forcePresent && !changed && !resized && this.cachedViewportW === displayW && this.cachedViewportH === displayH &&
        this.cachedZoom === options.zoom && this.cachedPanX === options.panX && this.cachedPanY === options.panY &&
        this.lastWireframe === options.showMeshWireframe) return;
    this.lastWireframe = options.showMeshWireframe;
    if (resized) {
      this.canvas.width = displayW;
      this.canvas.height = displayH;
    }

    this.setStencilTest(false);
    this.setColorMask(true);
    this.masks.length = 0;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    if (this.cachedProgram !== this.program) {
      gl.useProgram(this.program);
      this.cachedProgram = this.program;
    }

    if (this.cachedCanvasW !== manifest.canvasWidth || this.cachedCanvasH !== manifest.canvasHeight) {
      gl.uniform2f(this.uCanvasSize, manifest.canvasWidth, manifest.canvasHeight);
      this.cachedCanvasW = manifest.canvasWidth;
      this.cachedCanvasH = manifest.canvasHeight;
    }
    if (this.cachedViewportW !== displayW || this.cachedViewportH !== displayH) {
      gl.viewport(0, 0, displayW, displayH);
      gl.uniform2f(this.uViewportSize, displayW, displayH);
      this.cachedViewportW = displayW;
      this.cachedViewportH = displayH;
    }
    if (this.cachedZoom !== options.zoom) {
      gl.uniform1f(this.uZoom, options.zoom);
      this.cachedZoom = options.zoom;
    }
    if (this.cachedPanX !== options.panX || this.cachedPanY !== options.panY) {
      gl.uniform2f(this.uPan, options.panX, options.panY);
      this.cachedPanX = options.panX;
      this.cachedPanY = options.panY;
    }

    this.setBlend(true, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.bindVertexArray(mesh.vao);
    if (changed) {
      this.prepareFrameKinematics(params, manifest, anchors, performance.now() / 1000);
      let start = mesh.positions.length, end = 0;
      for (const part of this.parts) {
        if (part.meta.visible && (changed === Change.All || (part.changes & changed) || part.meta.grip)) {
          this.deformPart(part, params, anchors);
          const offset = part.deformedPositions.byteOffset / Float32Array.BYTES_PER_ELEMENT;
          start = Math.min(start, offset);
          end = Math.max(end, offset + part.deformedPositions.length);
        }
      }
      this.applyGripBindings();
      if (end > start) {
        gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vertex);
        gl.bufferSubData(gl.ARRAY_BUFFER, start * Float32Array.BYTES_PER_ELEMENT, mesh.positions, start, end - start);
      }
    }

    const axNorm = params.ParamAngleX / 30;
    const bangsPlan = resolveBangsPassPlanInto(this.allBangsParts, this.frameBangsPlan);

    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      if (!isPartDrawnInMainPass(part.meta.visible, part.liveOpacity)) continue;

      const clip = part.meta.clipBy;
      const mask = clip && this.partMap.get(clip);
      if (!clip || (mask && mask.meta.visible && mask.liveOpacity > 0.01)) {
        if (mask) this.clipTo(mask);
        else this.setStencilTest(false);
        this.drawPartMesh(part, part.liveOpacity, part.liveLedGlow, part.liveCheekBlush, part.liveSparkleBoost, 0);
      }

      if (part.role === PartRole.FACE_BASE && bangsPlan.hasVisibleBangs && this.renderConfig.bangsShadow.alpha > 0) {
        this.clipTo(part);
        const { alpha, offsetY } = this.renderConfig.bangsShadow;
        for (const strand of this.allBangsParts) {
          if (bangsPlan.useExactBangsForShadow && strand !== this.exactBangsPart) continue;
          if (isBangsEffectActive(strand.meta.visible, strand.liveOpacity)) {
            this.drawPartMesh(strand, alpha * strand.meta.opacity, 0, 0, 0, 3, -axNorm * 4.5, offsetY);
          }
        }
      }
      if (part.meta.id === bangsPlan.overBangsTriggerPartId) {
        this.clipTo(this.allBangsParts);
        for (const lash of this.lashThroughParts) {
          if (isBangsEffectActive(lash.meta.visible, lash.liveOpacity)) {
            this.drawPartMesh(lash, lash.liveOpacity * 0.28, 0, 0, 0, 0);
          }
        }
        for (const brow of this.browParts) {
          if (isBangsEffectActive(brow.meta.visible, brow.liveOpacity)) {
            this.drawPartMesh(brow, brow.liveOpacity * 0.68, 0, 0, 0, 0);
          }
        }
      }
    }

    this.setStencilTest(false);
    if (options.showMeshWireframe) {
      this.setBlend(true, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (let i = 0; i < this.parts.length; i++) {
        const part = this.parts[i];
        if (!part.meta.visible || part.liveOpacity <= 0.05) continue;
        this.drawPartMesh(part, 0.45, 0, 0, 0, 1);
      }
    }

    // Leave no dangling VAO bound after frame completion
    gl.bindVertexArray(null);
  }

  public isOpaqueAtClientPoint(
    clientX: number,
    clientY: number,
    alphaThreshold = 12
  ): boolean {
    if (this.disposed || this.gl.isContextLost()) return false;
    const rect = this.canvas.getBoundingClientRect();
    const coords = resolveCanvasPixelCoords(
      clientX,
      clientY,
      rect,
      this.canvas.width,
      this.canvas.height
    );
    if (!coords) return false;
    this.hitPixel[3] = 0;
    this.gl.readPixels(
      coords.glX,
      coords.glY,
      1,
      1,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      this.hitPixel
    );
    return this.hitPixel[3] >= alphaThreshold;
  }

  public captureSnapshot(): string {
    return this.canvas.toDataURL('image/png');
  }

  public dispose(): void {
    this.loading?.abort();
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    const gl = this.gl;

    if (!this.contextLost) {
      for (const entry of this.rigCache) {
        this.releaseRig(entry);
      }
      gl.bindVertexArray(null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
      gl.deleteProgram(this.program);
    }
    this.rigCache = [];
    this.parts = [];
    this.partMap.clear();
    this.allBangsParts = [];
    this.exactBangsPart = null;
    this.lashThroughParts = [];
    this.browParts = [];
    this.anchors = null;
    this.manifest = null;
    this.mesh = null;
    this.masks.length = 0;
    this.resetGlStateCache();
  }
}
