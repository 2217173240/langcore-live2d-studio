import {
  PARAM_DEFINITIONS,
  type CharacterRenderConfig,
  type Live2DPartMeta,
  type ParamId,
  type ParamValues,
  type PartGripMode,
  type PartRect,
  type RenderOptions,
  type RigManifest,
} from '../types/live2d';
import type { EyeGazeConfig } from '../characters/types';
import { resolveCanvasPixelCoords } from '../types/petBridge';
import type { EyeGazeAnchor } from './cursorGaze';
import { evalBezierPath1D, evalCubicWarpDeltaInto } from './bezierWarp';
import {
  createArticulatedArmFrame,
  evalArticulatedArmFromFrameInto,
  evalHandFromFrameInto,
  prepareArticulatedArmFrameInto,
  resolveUpperArmWorldAngle,
  type ArticulatedArmFrame,
} from './armKinematics';
import {
  createHangingSleeveFrame,
  evalHangingSleeveFromFrameInto,
  evalSkirtClothDeltaInto,
  fillSkirtBezierGrid,
  prepareHangingSleeveFrameInto,
  type HangingSleeveFrame,
  type SkirtClothFrame,
  type SkirtLayerClothOpts,
} from './clothPhysics';
import {
  CROWN_DEPTH_X, CROWN_DEPTH_Y, CROWN_PERSPECTIVE,
  hairRootWeight,
} from './hairRoots';
import {
  applyGripOffsetInPlace,
  applyRigidGripOffsetInPlace,
  applySimilarityGripFromRestInPlace,
  evalPendantSwingAngle,
  gripAxisBreaks,
  resolveEffectiveGripMode,
  resolveGripOrder,
  sampleGridInto,
  type GripGridMesh,
} from './gripBinding';
import {
  deformExpressionLidPoint,
  deformExpressionMouthPoint,
  expressionFrame,
  isExpressionLidRole,
  isExpressionMouthRole,
} from './expressionFrame';
import {
  computeClosedEyeOpacity,
  computeStarryEyeOpacity,
} from './eyeLayerOpacity';
import {
  computeBangsShadowOpacity,
  createBangsPassPlan,
  isBangsEffectActive,
  isPartDrawnInMainPass,
  MAIN_PASS_MIN_OPACITY,
  resolveBangsPassPlanInto,
  type BangsPassPlan,
} from './bangsPassPlan';
import {
  applyTongueProtrusionDeltaInto,
  computeInnerTongueOpacity,
  computeTongueFallbackPassOpacity,
  computeTongueOutPartOpacity,
  computeTonguePoutDamping,
  coupleMouthOpenWithTongueOut,
  createTonguePassPlan,
  deformTongueVertexInto,
  hasDrawnMouthCavityPart,
  hasVisibleDedicatedTongueOutPart,
  isCavityTonguePartId,
  resolveTonguePassPlanInto,
  type TonguePassPlan,
} from './tongueOut';
import {
  resolveEyeGazeConfig,
  resolveSideEyeGaze,
  resolveStarryEyeGazeX,
  resolveStarryEyeGazeY,
} from './eyeGazeConfig';
import {
  PartRole,
  isHead9AxisEligiblePart,
  isHeadAttachedRole,
  resolvePartClassification,
} from './partRole';
import {
  HEAD_9_AXIS_GROUP_IDS,
  computeHead9AxisBounds,
  evaluateAngleOpacity,
  interpolateHead9AxisGridInto,
  isHead9AxisActive,
  sortDrawOrderInPlace,
  type Head9AxisGridSet,
  type Head9AxisGroupId,
} from './head9Axis';
import {
  createBody6DofFrame,
  prepareBody6DofFrame,
  projectBody6DofPoint,
  type Body6DofFrame,
} from './body6Dof';
import { blendPoutCoverage, mouthPoutCoverage } from './mouthJawDeform';
import { resolveMouthProfile, type ResolvedMouthProfile } from './mouthProfile';
import {
  computeFineMouthCavityDeltaY,
  computeFineMouthScaleY,
  computeMouthPressOpacityScale,
  computeMouthTeethOpacityFactor,
  computeNoseSneerLocalInPlace,
  computeNoseSneerTipLiftY,
} from './vbridgerMouth';
import { createProgram } from './webglShaders';
import {
  BODY_BACK_RISE,
  BODY_BOW_SINK,
  BODY_PITCH_NECK,
  BODY_ROLL_SINK,
  BODY_ROLL_SWING,
  BODY_UPPER,
  CAT_EAR_SEAT,
  SkullSurface,
  outlineDistances,
  readAlpha,
  type AlphaMap,
  type FaceProfile,
} from './skullSurface';
import {
  BustMode,
  buildAxisBreaks,
  classifyBustMode,
  computeUnifiedAnchors,
  hashIdToPhase,
  refineAxisBreaks,
  type UnifiedRigAnchors,
} from './rigAnchors';


const PARAM_KEYS: readonly ParamId[] = PARAM_DEFINITIONS.map((d) => d.id);
const PARAM_DEFAULTS = new Float32Array(PARAM_DEFINITIONS.map((d) => d.defaultValue));

const DEFAULT_RENDER_CONFIG: CharacterRenderConfig = {};
const DEFAULT_BANGS_SHADOW = { alpha: 0.2, offsetY: 11 };

const DEFAULT_WIREFRAME_DARK = '#52c7ff';
const DEFAULT_WIREFRAME_LIGHT = '#1d4ed8';

function parseHexRgbInto(hex: string, out: Float32Array): void {
  const s = hex.startsWith('#') ? hex.slice(1) : hex;
  if (s.length === 6) {
    const n = Number.parseInt(s, 16);
    if (Number.isFinite(n)) {
      out[0] = ((n >> 16) & 0xff) / 255;
      out[1] = ((n >> 8) & 0xff) / 255;
      out[2] = (n & 0xff) / 255;
      return;
    }
  } else if (s.length === 3) {
    const r = Number.parseInt(s[0], 16);
    const g = Number.parseInt(s[1], 16);
    const b = Number.parseInt(s[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      out[0] = (r * 17) / 255;
      out[1] = (g * 17) / 255;
      out[2] = (b * 17) / 255;
      return;
    }
  }
  out[0] = 0x52 / 255;
  out[1] = 0xc7 / 255;
  out[2] = 0xff / 255;
}

interface LoadedHead9AxisGroup {
  group: Head9AxisGroupId;
  bounds: PartRect;
  invW: number;
  invH: number;
  gridSet: Head9AxisGridSet;
  liveDx: Float32Array;
  liveDy: Float32Array;
  active: boolean;
}

interface LoadedPart {
  meta: Live2DPartMeta;
  baseOrderIndex: number;
  head9AxisPartGrid: Head9AxisGridSet | null;
  head9AxisGroupIndex: number;
  role: PartRole;
  bustMode: BustMode;
  bustAnchorX: number;
  bustAnchorY: number;
  sideSign: number; // +1 = L, -1 = R, 0 = neutral
  isExactId: boolean;
  isBowHead: boolean;
  isNeckSubPart: boolean;
  isIrisGlow: boolean;
  isTailGlow: boolean;
  isGlowOverlay: boolean;
  glowPhase: number;
  isSkirtPanel: boolean;
  isSkirtRibbon: boolean;
  isPrimarySkirt: boolean;
  isBackLayer: boolean;
  isHangingSleeve: boolean;
  gripMode: PartGripMode | null;
  pendantTargetIsHead: boolean;
  hashPhase: number; // [-1, 1] deterministic phase offset for multi-strand hair/panels
  rootX: number; // Resolved canvas-pixel pivot X
  rootY: number; // Resolved canvas-pixel pivot Y
  maxRootDist: number; // Max radial distance from pivot to part corners (cantilever tuft / ear flex)
  tuftRotSign: number; // +1 for upward-pointing tufts, -1 for downward-pointing tufts (+sway -> +X tip arc)
  texture: WebGLTexture;
  vertexBuffer: WebGLBuffer;
  uvBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  wireIndexBuffer: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  wireVao: WebGLVertexArrayObject;
  indexCount: number;
  wireIndexCount: number;
  basePositions: Float32Array;
  deformedPositions: Float32Array;
  uvs: Float32Array;
  /** Grid layout for point sampling (grip bindings). */
  grid: GripGridMesh;
  /** Alpha of the face base, used to trace its outline for head turns. */
  alpha: AlphaMap | null;
  /**
   * Per vertex: rest distance to the mouth outline (canvas px, + inside) and the outline's
   * inward normal there, [d, nx, ny]; set when render.mouthLine keeps the line's width.
   */
  lineDist: Float32Array | null;
  // Live per-frame shader outputs stored in-place (zero object/Map allocation)
  liveOpacity: number;
  liveLedGlow: number;
  liveCheekBlush: number;
  liveSparkleBoost: number;
  needsDeform: boolean;
  bufferDirty: boolean;
  lastMetaOpacity: number;
}

interface CachedRigEntry {
  key: string;
  manifest: RigManifest;
  renderConfig: CharacterRenderConfig;
  parts: LoadedPart[];
  partMap: Map<string, LoadedPart>;
  allBangsParts: LoadedPart[];
  exactBangsPart: LoadedPart | null;
  faceBasePart: LoadedPart | null;
  hasDeclaredBlush: boolean;
  lashThroughParts: LoadedPart[];
  browParts: LoadedPart[];
  head9AxisGroups: LoadedHead9AxisGroup[];
  hasBoundHead9AxisGrids: boolean;
  hasDynamicZShift: boolean;
  hasBangsZShift: boolean;
  drawOrderParts: LoadedPart[];
  drawOrderBangsParts: LoadedPart[];
  drawOrderZScratch: Float64Array;
  drawOrderBangsZScratch: Float64Array;
  mouthCavityParts: LoadedPart[];
  mouthTongueParts: LoadedPart[];
  mouthTongueOutParts: LoadedPart[];
  mouthPoutParts: LoadedPart[];
  gripParts: LoadedPart[];
  hasIndependentPupilsL: boolean;
  hasIndependentPupilsR: boolean;
  lidEdgesL: LidEdges | null;
  lidEdgesR: LidEdges | null;
  anchors: UnifiedRigAnchors;
}

/** An eye white's smoothed top and bottom alpha edges, per texture column (render.lashBend). */
interface LidEdges {
  part: LoadedPart;
  top: Float32Array;
  bot: Float32Array;
  i0: number;
  i1: number;
}

function getLoadedPartBaseZ(part: LoadedPart): number {
  return part.meta.zIndex;
}

function getLoadedPartZShift(part: LoadedPart) {
  return part.meta.zShiftByAngleX;
}

function getLoadedPartBaseOrder(part: LoadedPart): number {
  return part.baseOrderIndex;
}

const MAX_RIG_CACHE = 2;

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0 || 1e-6)));
  return t * t * (3 - 2 * t);
}

/** Fills lineDist for the mouth layers whose outline keeps its width (render.mouthLine). */
function measureMouthLines(parts: readonly LoadedPart[], partMap: ReadonlyMap<string, LoadedPart>): void {
  // The open mouth's layers share the cavity's outline; the rounded mouth has its own.
  const cavity = partMap.get('mouth_cavity') ?? parts.find((p) => p.meta.role === 'mouth_cavity');
  for (const part of parts) {
    const ref = part.role === PartRole.MOUTH_POUT ? part
      : part.role === PartRole.MOUTH_CAVITY ? cavity : undefined;
    part.lineDist = ref?.alpha ? outlineDistances(ref.alpha, ref.meta.bounds, part.basePositions) : null;
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().then(() => resolve(img), () => resolve(img));
      } else {
        resolve(img);
      }
    };
    img.onerror = (e) => reject(new Error(`Failed to load ${url}: ${String(e)}`));
    img.src = url;
  });
}

export interface Live2DWebGLDisposeOptions {
  /** Release the WebGL2 context via WEBGL_lose_context; only pass for disposable offscreen canvases. */
  releaseContext?: boolean;
}

export class Live2DWebGLRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private manifest: RigManifest | null = null;
  private expression: ReturnType<typeof expressionFrame> = null;
  private readonly expressionPoint = new Float64Array(2);
  private renderConfig: CharacterRenderConfig = DEFAULT_RENDER_CONFIG;
  private hasIndependentPupilsL = false;
  private hasIndependentPupilsR = false;
  private parts: LoadedPart[] = [];
  private partMap = new Map<string, LoadedPart>();
  private gripParts: LoadedPart[] = [];
  private allBangsParts: LoadedPart[] = [];
  private exactBangsPart: LoadedPart | null = null;
  private lidEdgesL: LidEdges | null = null;
  private lidEdgesR: LidEdges | null = null;
  private faceBasePart: LoadedPart | null = null;
  private hasDeclaredBlush = false;
  private readonly frameBangsPlan: BangsPassPlan = createBangsPassPlan();
  private readonly frameTonguePlan: TonguePassPlan = createTonguePassPlan();
  private lashThroughParts: LoadedPart[] = [];
  private browParts: LoadedPart[] = [];
  private head9AxisGroups: LoadedHead9AxisGroup[] = [];
  private hasBoundHead9AxisGrids = false;
  private hasDynamicZShift = false;
  private hasBangsZShift = false;
  private drawOrderParts: LoadedPart[] = [];
  private drawOrderBangsParts: LoadedPart[] = [];
  private drawOrderZScratch: Float64Array = new Float64Array(0);
  private drawOrderBangsZScratch: Float64Array = new Float64Array(0);
  private mouthCavityParts: LoadedPart[] = [];
  private mouthTongueParts: LoadedPart[] = [];
  private mouthTongueOutParts: LoadedPart[] = [];
  private mouthPoutParts: LoadedPart[] = [];
  private anchors: UnifiedRigAnchors | null = null;
  private rigCache: CachedRigEntry[] = [];
  private disposed = false;
  private contextLost = false;
  private hasVisibleAnimatedProp = false;
  private onContextRestoredCallback: (() => void) | null = null;
  private loadVersion = 0;

  // Preallocated Zero-GC scratch buffers
  private faceWarpDx = new Float32Array(16);
  private faceWarpDy = new Float32Array(16);
  private backHairWarpDx = new Float32Array(16);
  private backHairWarpDy = new Float32Array(16);
  private skirtWarpDx = new Float32Array(16);
  private skirtWarpDy = new Float32Array(16);
  private skirtClothFrame: SkirtClothFrame = {
    sway1: 0,
    sway2: 0,
    breath: 0,
    timeSec: 0,
    skirtH: 300,
    warpDx: this.skirtWarpDx,
    warpDy: this.skirtWarpDy,
  };
  private skirtLayerOpts: SkirtLayerClothOpts = {
    isBackLayer: false,
    isSkirtPanel: false,
    isSkirtRibbon: false,
    strandLag: 0,
    physicsScale: 1,
    localV: 0,
  };
  private h9PartDx = new Float32Array(16);
  private h9PartDy = new Float32Array(16);
  private warpOut = new Float32Array(2);
  private tongueScratch = new Float32Array(2);
  private tmpX = 0;
  private tmpY = 0;
  private lastParams = new Float32Array(PARAM_KEYS.length);
  private lastParamsValid = false;
  private lastHead9AxisActive = false;
  private drawOrderAngleX = NaN;
  private hitPixel = new Uint8Array(4);

  // Hoisted frame-constant kinematics (computed ONCE per frame — zero closures!)
  // Activated only for rigs that opt into `faceTurn` shoulder kinematics.
  private neckJoin?: readonly [number,number];
  private readonly skull = new SkullSurface();
  private skullRole = PartRole.FACE_BASE as PartRole;
  private skullDepthOverride = NaN;
  private poseSpan = 0;
  private hairGravitySpan = 0;
  private shoulderLift = 0;
  private shoulderSlope = 0;
  private fHead9AxisActive = false;
  private fHead9AxisParallaxScale = 1;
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
  /** Share of the body's lean the neck takes back, keeping the head upright. */
  private fNeckUpright = 0;
  /** Height of the head over the chest that a forward or back lean adds, in px. */
  private fNeckPitchY = 0;
  private fNeckRoll = 0;
  private fHeadRollRel = 0;
  private fNeckFollowX = 0;
  /** The collar's top edge comes from the pack: below it the body, not the neck, moves it. */
  private fCollarPinned = false;
  /** Where the chest's breathing swell starts (the rig's own collar line). */
  private fChestTopY = 0;
  private fLiveHeadPivotX = 0;
  private fLiveHeadPivotY = 0;
  private fCosHeadRoll = 1;
  private fSinHeadRoll = 0;
  private fOpenL = 1;
  private fOpenR = 1;
  private fSmileL = 0;
  private fSmileR = 0;
  private fEyeGazeLX = 0;
  private fEyeGazeLY = 0;
  private fEyeGazeRX = 0;
  private fEyeGazeRY = 0;
  private fStarry = 0;
  private mouthProfile: ResolvedMouthProfile = resolveMouthProfile(undefined);
  private fMouthOpen = 0;
  private fMouthForm = 0;
  private fMouthFunnel = 0;
  private fMouthPucker = 0;
  private fMouthX = 0;
  private fMouthTongueOut = 0;
  private fHasVisibleDedicatedTongueOut = false;
  private fAllowClosedBlep = false;
  private fHasDrawnMouthCavity = false;
  private fMouthPress = 0;
  private fMouthShrug = 0;
  private fMouthUpperUp = 0;
  private fMouthLowerDown = 0;
  private fNoseSneer = 0;
  private fCheekPuff = 0;
  private readonly noseOut = new Float32Array(2);
  private fClosedFactorL = 0;
  private fClosedFactorR = 0;
  /** The part of fClosedFactor that comes from a smile, not a blink (render.lashBend). */
  private fSmileClosedL = 0;
  private fSmileClosedR = 0;
  private fLashBend = false;
  private fMouthLine = false;
  private fPoutBlend = 0;
  private fPoutDrive = 0;
  private fPoutOpenAlpha = 0;
  private fPoutAngleX = 0;
  private fPoutAngleY = 0;
  private fOpenAlpha = 0;
  private fClosedMouthAlpha = 1;
  private fMouthScaleX = 1;
  private fMouthScaleY = 1;
  private fMouthShiftX = 0;
  private fSingleTopoMouth = false;
  private fSingleTopoRound = 0;
  private fJawActive = false;
  private fJawDropPx = 0;
  private fJawPivotY = 0;
  private fJawSpanY = 64;
  private fJawCenterX = 0;
  private fJawInvWidth = 0.01;
  private fFaceBaseY = 0;
  private fFaceBaseInvH = 1;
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
  private uTex: WebGLUniformLocation | null = null;
  private uOpacity: WebGLUniformLocation | null = null;
  private uAlphaCutoff: WebGLUniformLocation | null = null;
  private uLedGlow: WebGLUniformLocation | null = null;
  private uCheekBlush: WebGLUniformLocation | null = null;
  private uSparkleBoost: WebGLUniformLocation | null = null;
  private uHeadAngles: WebGLUniformLocation | null = null;
  private uFaceAxis: WebGLUniformLocation | null = null;
  private uFaceOrigin: WebGLUniformLocation | null = null;
  private uNose: WebGLUniformLocation | null = null;
  private uNoseAxis: WebGLUniformLocation | null = null;
  private uFaceEdge: WebGLUniformLocation | null = null;
  private uFaceRows: WebGLUniformLocation | null = null;
  private readonly faceEdgeData = new Float32Array(48);
  private noseRest: { manifest: RigManifest; x: number; y: number } | null = null;
  private facePass = false;
  private uMode: WebGLUniformLocation | null = null;
  private uWireColor: WebGLUniformLocation | null = null;
  private uClipMask: WebGLUniformLocation | null = null;
  private uUseClip: WebGLUniformLocation | null = null;
  private readonly wireColorRgb = new Float32Array(3);
  private wireColorHex: string | null = null;
  private cachedWireR = NaN;
  private cachedWireG = NaN;
  private cachedWireB = NaN;
  // Screen-sized coverage of the part that clips the next draw (see drawClipMask).
  private clipFbo: WebGLFramebuffer | null = null;
  private clipTex: WebGLTexture | null = null;
  private clipW = 0;
  private clipH = 0;

  // WebGL2 state cache
  private readonly body6Dof: Body6DofFrame = createBody6DofFrame();
  private readonly body6DofOut = new Float32Array(2);
  private readonly armFrame: ArticulatedArmFrame = createArticulatedArmFrame();
  private readonly sleeveFrame: HangingSleeveFrame = createHangingSleeveFrame();
  private cachedProgram: WebGLProgram | null = null;
  private cachedVao: WebGLVertexArrayObject | null = null;
  private cachedTexUnit = -1;
  private cachedBoundTexture: WebGLTexture | null = null;
  private cachedArrayBuffer: WebGLBuffer | null = null;
  private cachedBlendEnabled: boolean | null = null;
  private cachedBlendSrc = -1;
  private cachedBlendDst = -1;
  private cachedStencilTest: boolean | null = null;
  private cachedColorMask: boolean | null = null;
  private cachedTexUniformBound = false;
  private cachedMode = -1;
  private cachedOpacity = NaN;
  private cachedAlphaCutoff = NaN;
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
  private cachedClientRect: { left: number; top: number; width: number; height: number } | null = null;
  private canvasResizeObserver: ResizeObserver | null = null;
  private readonly handleViewportLayoutChange = (): void => {
    this.cachedClientRect = null;
  };

  private readonly handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
    this.loadVersion++;
    this.rigCache = [];
    this.parts = [];
    this.partMap.clear();
    this.gripParts = [];
    this.allBangsParts = [];
    this.exactBangsPart = null;
    this.faceBasePart = null;
    this.hasDeclaredBlush = false;
    this.lidEdgesL = null;
    this.lidEdgesR = null;
    this.lashThroughParts = [];
    this.browParts = [];
    this.head9AxisGroups = [];
    this.hasBoundHead9AxisGrids = false;
    this.hasDynamicZShift = false;
    this.hasBangsZShift = false;
    this.drawOrderParts = [];
    this.drawOrderBangsParts = [];
    this.drawOrderZScratch = new Float64Array(0);
    this.drawOrderBangsZScratch = new Float64Array(0);
    this.lastHead9AxisActive = false;
    this.drawOrderAngleX = NaN;
    this.mouthCavityParts = [];
    this.mouthTongueParts = [];
    this.mouthTongueOutParts = [];
    this.mouthPoutParts = [];
    this.fMouthTongueOut = 0;
    this.fHasVisibleDedicatedTongueOut = false;
    this.fAllowClosedBlep = false;
    this.fHasDrawnMouthCavity = false;
    this.lastParamsValid = false;
    this.anchors = null;
    this.clipFbo = null;
    this.clipTex = null;
    this.clipW = 0;
    this.clipH = 0;
    this.body6Dof.active = false;
    this.body6Dof.posX = 0;
    this.body6Dof.posY = 0;
    this.body6Dof.posZ = 0;
    this.resetGlStateCache();
  };

  private readonly handleContextRestored = (): void => {
    if (this.disposed || !this.contextLost || this.gl.isContextLost()) return;
    try {
      this.initProgramAndUniforms();
    } catch (err) {
      console.error(err);
      return;
    }
    this.contextLost = false;
    this.onContextRestoredCallback?.();
  };

  constructor(canvas: HTMLCanvasElement, options?: {
    onContextRestored?: () => void;
    /** Only for a disposable canvas whose caller cannot reuse it after construction fails. */
    releaseContextOnInitFailure?: boolean;
  }) {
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
    try {
      this.program = createProgram(gl);
      this.bindUniformLocations();
      this.resetGlStateCache();
    } catch (err) {
      if (options?.releaseContextOnInitFailure) this.releaseContext();
      throw err;
    }

    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
    if (typeof ResizeObserver !== 'undefined') {
      this.canvasResizeObserver = new ResizeObserver(this.handleViewportLayoutChange);
      this.canvasResizeObserver.observe(canvas);
    }
    const win = canvas.ownerDocument.defaultView;
    if (win) {
      win.addEventListener('resize', this.handleViewportLayoutChange, { passive: true });
      win.addEventListener('scroll', this.handleViewportLayoutChange, { passive: true, capture: true });
    }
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
    this.uTex = gl.getUniformLocation(this.program, 'u_tex');
    this.uOpacity = gl.getUniformLocation(this.program, 'u_opacity');
    this.uAlphaCutoff = gl.getUniformLocation(this.program, 'u_alphaCutoff');
    this.uLedGlow = gl.getUniformLocation(this.program, 'u_ledGlow');
    this.uCheekBlush = gl.getUniformLocation(this.program, 'u_cheekBlush');
    this.uSparkleBoost = gl.getUniformLocation(this.program, 'u_sparkleBoost');
    this.uHeadAngles = gl.getUniformLocation(this.program, 'u_headAngles');
    this.uFaceOrigin = gl.getUniformLocation(this.program, 'u_faceOrigin');
    this.uNose = gl.getUniformLocation(this.program, 'u_nose');
    this.uNoseAxis = gl.getUniformLocation(this.program, 'u_noseAxis');
    this.uFaceEdge = gl.getUniformLocation(this.program, 'u_faceEdge');
    this.uFaceRows = gl.getUniformLocation(this.program, 'u_faceRows');
    this.uFaceAxis = gl.getUniformLocation(this.program, 'u_faceAxis');
    this.uMode = gl.getUniformLocation(this.program, 'u_mode');
    this.uWireColor = gl.getUniformLocation(this.program, 'u_wireColor');
    this.uClipMask = gl.getUniformLocation(this.program, 'u_clipMask');
    this.uUseClip = gl.getUniformLocation(this.program, 'u_useClip');
  }

  private resetGlStateCache(): void {
    this.cachedProgram = null;
    this.cachedVao = null;
    this.cachedTexUnit = -1;
    this.cachedBoundTexture = null;
    this.cachedArrayBuffer = null;
    this.cachedBlendEnabled = null;
    this.cachedBlendSrc = -1;
    this.cachedBlendDst = -1;
    this.cachedStencilTest = null;
    this.cachedColorMask = null;
    this.cachedTexUniformBound = false;
    this.cachedMode = -1;
    this.cachedWireR = NaN;
    this.cachedWireG = NaN;
    this.cachedWireB = NaN;
    this.cachedOpacity = NaN;
    this.cachedAlphaCutoff = NaN;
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

  private releaseParts(parts: LoadedPart[]): void {
    const gl = this.gl;
    gl.bindVertexArray(null);
    for (const old of parts) {
      gl.deleteVertexArray(old.vao);
      gl.deleteVertexArray(old.wireVao);
      gl.deleteTexture(old.texture);
      gl.deleteBuffer(old.vertexBuffer);
      gl.deleteBuffer(old.uvBuffer);
      gl.deleteBuffer(old.indexBuffer);
      gl.deleteBuffer(old.wireIndexBuffer);
    }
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
      p.needsDeform = true;
      p.bufferDirty = true;
    }
    this.manifest = incomingManifest;
    this.mouthProfile = resolveMouthProfile(incomingManifest.mouth);
    this.expression = expressionFrame(incomingManifest);
    this.renderConfig = entry.renderConfig;
    this.hasIndependentPupilsL = entry.hasIndependentPupilsL;
    this.hasIndependentPupilsR = entry.hasIndependentPupilsR;
    this.parts = entry.parts;
    this.partMap = entry.partMap;
    this.gripParts = entry.gripParts;
    this.allBangsParts = entry.allBangsParts;
    this.exactBangsPart = entry.exactBangsPart;
    this.faceBasePart = entry.faceBasePart;
    this.hasDeclaredBlush = entry.hasDeclaredBlush;
    this.lidEdgesL = entry.lidEdgesL;
    this.lidEdgesR = entry.lidEdgesR;
    this.lashThroughParts = entry.lashThroughParts;
    this.browParts = entry.browParts;
    this.head9AxisGroups = entry.head9AxisGroups;
    this.hasBoundHead9AxisGrids = entry.hasBoundHead9AxisGrids;
    this.hasDynamicZShift = entry.hasDynamicZShift;
    this.hasBangsZShift = entry.hasBangsZShift;
    this.drawOrderParts = entry.drawOrderParts;
    this.drawOrderBangsParts = entry.drawOrderBangsParts;
    this.drawOrderZScratch = entry.drawOrderZScratch;
    this.drawOrderBangsZScratch = entry.drawOrderBangsZScratch;
    this.mouthCavityParts = entry.mouthCavityParts;
    this.mouthTongueParts = entry.mouthTongueParts;
    this.mouthTongueOutParts = entry.mouthTongueOutParts;
    this.mouthPoutParts = entry.mouthPoutParts;
    this.anchors = entry.anchors;
    this.hasVisibleAnimatedProp = entry.parts.some(
      (p) =>
        p.meta.visible &&
        (p.role === PartRole.PROP_FLOAT ||
          p.role === PartRole.PROP_SHOULDER)
    );
    this.lastParamsValid = false;
    this.lastHead9AxisActive = false;
    this.drawOrderAngleX = NaN;
    this.resetGlStateCache();
  }

  public async loadRig(
    manifest: RigManifest,
    renderConfig: CharacterRenderConfig = DEFAULT_RENDER_CONFIG,
    signal?: AbortSignal
  ): Promise<void> {
    if (this.contextLost || this.disposed || signal?.aborted) return;
    const gl = this.gl;
    const version = ++this.loadVersion;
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
    const orderedGripIndices = sorted.some((p) => p.grip !== undefined)
      ? resolveGripOrder(
          sorted.map((meta, index) => ({ id: meta.id, grip: meta.grip, index }))
        ).map((node) => node.index)
      : [];
    const images = await Promise.all(sorted.map((p) => loadImage(p.src)));
    // A newer selection can still be fetching its manifest. In that window
    // loadVersion alone cannot tell that this image batch was cancelled.
    if (signal?.aborted || this.disposed || this.contextLost || version !== this.loadVersion) return;

    const recheckIdx = this.rigCache.findIndex((c) => c.key === cacheKey);
    if (recheckIdx >= 0) {
      const [entry] = this.rigCache.splice(recheckIdx, 1);
      entry.renderConfig = renderConfig;
      this.rigCache.unshift(entry);
      this.activateRigEntry(entry, manifest);
      return;
    }

    const newParts: LoadedPart[] = [];
    const newPartMap = new Map<string, LoadedPart>();

    try {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      for (let i = 0; i < sorted.length; i++) {
        const meta = sorted[i];
        const img = images[i];

        const classified = resolvePartClassification(meta);
        // The turned face outline is reshaped per row; give the face enough rows for the jaw.
        const faceMesh = classified.role === PartRole.FACE_BASE && manifest.faceTurn ? 28 : 0;
        // A mouth outline that keeps its width needs a vertex every pixel across the line.
        const lineMesh = renderConfig.mouthLine === true &&
          (classified.role === PartRole.MOUTH_CAVITY || classified.role === PartRole.MOUTH_POUT);
        const baseCols = Math.max(2, meta.meshCols, faceMesh, lineMesh ? Math.round(meta.bounds.w) : 0);
        const baseRows = Math.max(2, meta.meshRows, faceMesh, lineMesh ? Math.round(meta.bounds.h) : 0);
        if ((baseCols + 1) * (baseRows + 1) > 65535) {
          throw new Error(`Mesh exceeds the WebGL index limit for "${meta.id}"`);
        }
        const bustMode = classifyBustMode(
          classified.role,
          meta,
          manifest.bust,
          classified.isSoftChestAccessory
        );
        let uBreaks: number[] | null = null;
        let vBreaks: number[] | null = null;
        if (bustMode === BustMode.SOFT && manifest.bust) {
          // Local mesh refinement: the authored grid is too coarse for a ~50px soft-body bulge,
          // so densify only the cells inside the chest band (~5 cells per radius).
          const bc = manifest.bust;
          const fine = Math.max(4, Math.min(bc.radius[0], bc.radius[1]) / 5);
          const ub = buildAxisBreaks(
            meta.bounds.x,
            meta.bounds.w,
            baseCols,
            Math.min(bc.left[0], bc.right[0]) - bc.radius[0],
            Math.max(bc.left[0], bc.right[0]) + bc.radius[0],
            fine
          );
          const vb = buildAxisBreaks(
            meta.bounds.y,
            meta.bounds.h,
            baseRows,
            Math.min(bc.left[1], bc.right[1]) - bc.radius[1],
            Math.max(bc.left[1], bc.right[1]) + bc.radius[1],
            fine
          );
          const extra = meta.grip ? 2 : 0;
          if ((ub.length + extra) * (vb.length + extra) <= 65535) {
            uBreaks = ub;
            vBreaks = vb;
          }
        }
        const collarTop = renderConfig.collarTop;
        if (
          collarTop !== undefined &&
          (classified.role === PartRole.BODY_INNER ||
            (classified.role === PartRole.BODY_GENERIC && classified.isNeckSubPart))
        ) {
          // Rows every 3px through the neck, so the skin bends smoothly between the jaw
          // and the collar, whose edge stays on the line it is pinned to.
          const cy = collarTop * manifest.canvasHeight;
          vBreaks = refineAxisBreaks(
            vBreaks ?? Array.from({ length: baseRows + 1 }, (_, i) => i / baseRows),
            meta.bounds.y, meta.bounds.h, cy - 48, cy + 8, 3);
        }
        if (meta.grip && !meta.grip.at2) {
          const { x, y, w, h } = meta.bounds;
          uBreaks = gripAxisBreaks(uBreaks, baseCols, x, w, meta.pivot[0], meta.grip.at[0]);
          vBreaks = gripAxisBreaks(vBreaks, baseRows, y, h, meta.pivot[1], meta.grip.at[1]);
        }
        const cols = uBreaks ? uBreaks.length - 1 : baseCols;
        const rows = vBreaks ? vBreaks.length - 1 : baseRows;
        const vertCount = (cols + 1) * (rows + 1);
        if (vertCount > 65535) throw new Error(`Mesh exceeds the WebGL index limit for "${meta.id}"`);

        const tex = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.generateMipmap(gl.TEXTURE_2D);

        const basePositions = new Float32Array(vertCount * 2);
        const deformedPositions = new Float32Array(vertCount * 2);
        const uvs = new Float32Array(vertCount * 2);

        let vi = 0;
        for (let r = 0; r <= rows; r++) {
          const v = vBreaks ? vBreaks[r] : r / rows;
          const py = meta.bounds.y + v * meta.bounds.h;
          for (let c = 0; c <= cols; c++) {
            const u = uBreaks ? uBreaks[c] : c / cols;
            const px = meta.bounds.x + u * meta.bounds.w;
            basePositions[vi] = px;
            basePositions[vi + 1] = py;
            deformedPositions[vi] = px;
            deformedPositions[vi + 1] = py;
            uvs[vi] = u;
            uvs[vi + 1] = v;
            vi += 2;
          }
        }

        const indices = new Uint16Array(rows * cols * 6);
        const wireIndices = new Uint16Array(rows * cols * 10);
        let ii = 0;
        let wi = 0;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const tl = r * (cols + 1) + c;
            const tr = tl + 1;
            const bl = tl + (cols + 1);
            const br = bl + 1;
            indices[ii++] = tl;
            indices[ii++] = bl;
            indices[ii++] = tr;
            indices[ii++] = tr;
            indices[ii++] = bl;
            indices[ii++] = br;
            wireIndices[wi++] = tl;
            wireIndices[wi++] = tr;
            wireIndices[wi++] = tr;
            wireIndices[wi++] = br;
            wireIndices[wi++] = br;
            wireIndices[wi++] = bl;
            wireIndices[wi++] = bl;
            wireIndices[wi++] = tl;
            wireIndices[wi++] = tr;
            wireIndices[wi++] = bl;
          }
        }

        // CRITICAL: Unbind any active VAO (e.g. previous character's last-drawn part such as ahoge)
        // before binding ELEMENT_ARRAY_BUFFER, otherwise WebGL2 writes the new indexBuffer/wireIndexBuffer
        // directly into the still-bound VAO and corrupts it when switching characters back!
        gl.bindVertexArray(null);
        this.cachedVao = null;

        const vertexBuffer = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, deformedPositions, gl.DYNAMIC_DRAW);

        const uvBuffer = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);

        const indexBuffer = gl.createBuffer()!;
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

        const wireIndexBuffer = gl.createBuffer()!;
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIndexBuffer);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, wireIndices, gl.STATIC_DRAW);

        // Pre-bind triangle VAO & wireframe VAO to eliminate per-draw attrib setup overhead
        const vao = gl.createVertexArray()!;
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);

        const wireVao = gl.createVertexArray()!;
        gl.bindVertexArray(wireVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIndexBuffer);
        gl.bindVertexArray(null);

        const rootX = meta.pivot[0];
        const rootY = meta.pivot[1];
        const head9AxisPartGrid =
          isHead9AxisEligiblePart(meta) &&
          manifest.head9Axis &&
          Object.hasOwn(manifest.head9Axis.parts, meta.id)
            ? manifest.head9Axis.parts[meta.id]
            : null;
        const loaded: LoadedPart = {
          meta: { ...meta },
          baseOrderIndex: i,
          head9AxisPartGrid,
          head9AxisGroupIndex: -1,
          role: classified.role,
          bustMode,
          bustAnchorX: meta.bounds.x + meta.bounds.w * 0.5,
          bustAnchorY: meta.bounds.y + meta.bounds.h * 0.75,
          sideSign: classified.sideSign,
          isExactId: classified.isExactId,
          isBowHead: classified.isBowHead,
          isNeckSubPart: classified.isNeckSubPart,
          isIrisGlow: classified.isIrisGlow,
          isTailGlow: classified.isTailGlow,
          isGlowOverlay: meta.glowOverlay === true,
          glowPhase: meta.glowPhase ?? 0,
          isSkirtPanel: classified.isSkirtPanel,
          isSkirtRibbon: classified.isSkirtRibbon,
          isPrimarySkirt: classified.isPrimarySkirt,
          isBackLayer: classified.isBackLayer,
          isHangingSleeve: classified.isHangingSleeve,
          gripMode: meta.grip ? resolveEffectiveGripMode(meta.grip, classified.role === PartRole.PENDANT) : null,
          pendantTargetIsHead: false,
          hashPhase: classified.isExactId ? 0 : hashIdToPhase(meta.id),
          rootX,
          rootY,
          maxRootDist: Math.max(
            12,
            Math.hypot(meta.bounds.x - rootX, meta.bounds.y - rootY),
            Math.hypot(meta.bounds.x + meta.bounds.w - rootX, meta.bounds.y - rootY),
            Math.hypot(meta.bounds.x - rootX, meta.bounds.y + meta.bounds.h - rootY),
            Math.hypot(meta.bounds.x + meta.bounds.w - rootX, meta.bounds.y + meta.bounds.h - rootY)
          ),
          tuftRotSign: meta.bounds.y + meta.bounds.h * 0.5 <= rootY ? 1 : -1,
          texture: tex,
          vertexBuffer,
          uvBuffer,
          indexBuffer,
          wireIndexBuffer,
          vao,
          wireVao,
          indexCount: indices.length,
          wireIndexCount: wireIndices.length,
          basePositions,
          deformedPositions,
          uvs,
          grid: { positions: deformedPositions, cols, rows, uBreaks, vBreaks, ...meta.bounds },
          alpha:
            faceMesh || (renderConfig.lashBend === true && classified.role === PartRole.EYE_SCLERA) ||
            (lineMesh && (meta.id === 'mouth_cavity' || meta.role === 'mouth_cavity' || classified.role === PartRole.MOUTH_POUT))
              ? readAlpha(img)
              : null,
          lineDist: null,
          liveOpacity: meta.opacity,
          liveLedGlow: 0,
          liveCheekBlush: 0,
          liveSparkleBoost: 0,
          needsDeform: true,
          bufferDirty: true,
          lastMetaOpacity: meta.opacity,
        };
        newParts.push(loaded);
        newPartMap.set(meta.id, loaded);
      }
    } catch (err) {
      this.releaseParts(newParts);
      throw err;
    }

    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);

    if (renderConfig.mouthLine === true) measureMouthLines(newParts, newPartMap);

    // Bind head-attached parts to declared 9-axis groups and infer omitted bounds strictly
    // from the parts that actually bind (so mixed groups like `accessory` exclude body parts).
    const head9AxisGroups: LoadedHead9AxisGroup[] = [];
    if (manifest.head9Axis) {
      for (const groupId of HEAD_9_AXIS_GROUP_IDS) {
        const groupCfg = manifest.head9Axis.groups[groupId];
        if (!groupCfg) continue;
        const excludeSet =
          groupCfg.exclude && groupCfg.exclude.length > 0 ? new Set(groupCfg.exclude) : null;
        const boundParts: LoadedPart[] = [];
        for (let i = 0; i < newParts.length; i++) {
          const part = newParts[i];
          if (
            part.meta.group === groupId &&
            isHead9AxisEligiblePart(part.meta) &&
            !excludeSet?.has(part.meta.id)
          ) {
            boundParts.push(part);
          }
        }
        if (boundParts.length === 0) continue;
        const bounds =
          groupCfg.bounds ?? computeHead9AxisBounds(boundParts.map((p) => p.meta.bounds));
        if (!bounds) continue;
        const groupIndex = head9AxisGroups.length;
        head9AxisGroups.push({
          group: groupId,
          bounds,
          invW: 1 / Math.max(1e-6, bounds.w),
          invH: 1 / Math.max(1e-6, bounds.h),
          gridSet: groupCfg,
          liveDx: new Float32Array(16),
          liveDy: new Float32Array(16),
          active: false,
        });
        for (let i = 0; i < boundParts.length; i++) {
          boundParts[i].head9AxisGroupIndex = groupIndex;
        }
      }
    }

    // Track all bangs layers in z-order (plus exact `hair_bangs` when present) so Pass 1 avoids
    // shadow alpha stacking while Pass 2 dynamically triggers after the last visible bangs layer.
    const allBangsParts = newParts.filter((p) => p.role === PartRole.HAIR_BANGS);
    const exactBangsPart =
      newPartMap.get('hair_bangs') ?? allBangsParts.find((p) => p.meta.role === 'hair_bangs') ?? null;
    const faceBasePart =
      newPartMap.get('face_base') ??
      newParts.find((p) => p.meta.role !== undefined && p.role === PartRole.FACE_BASE) ??
      null;
    const hasDeclaredBlush = newParts.some((p) => p.meta.role === 'blush');
    const lashThroughParts = newParts.filter(
      (p) =>
        p.meta.overBangs !== false &&
        (p.role === PartRole.EYE_LASHES_UPPER ||
          p.role === PartRole.EYE_CREASE ||
          p.role === PartRole.EYE_CLOSED)
    );
    const browParts = newParts.filter(
      (p) => p.meta.overBangs !== false && p.role === PartRole.BROW
    );
    const mouthCavityParts = newParts.filter(
      (p) =>
        p.role === PartRole.MOUTH_CAVITY &&
        (p.meta.role !== undefined || !isCavityTonguePartId(p.meta.id))
    );
    const mouthTongueParts = newParts.filter(
      (p) =>
        p.role === PartRole.MOUTH_TONGUE ||
        (p.meta.role === undefined && isCavityTonguePartId(p.meta.id))
    );
    const mouthTongueOutParts = newParts.filter((p) => p.role === PartRole.MOUTH_TONGUE_OUT);
    const mouthPoutParts = newParts.filter((p) => p.role === PartRole.MOUTH_POUT);
    const gripParts = orderedGripIndices.map((idx) => newParts[idx]);
    for (let i = 0; i < newParts.length; i++) {
      const part = newParts[i];
      if (part.gripMode !== 'pendulum' || !part.meta.grip) continue;
      let ancestor = newPartMap.get(part.meta.grip.part);
      let hops = 0;
      while (ancestor && ancestor.gripMode === 'pendulum' && ancestor.meta.grip && hops < newParts.length) {
        ancestor = newPartMap.get(ancestor.meta.grip.part);
        hops++;
      }
      part.pendantTargetIsHead = ancestor ? isHeadAttachedRole(ancestor.role) : false;
    }
    const hasIndependentPupilsL = newParts.some(
      (p) => p.role === PartRole.EYE_PUPIL && p.sideSign > 0
    );
    const hasIndependentPupilsR = newParts.some(
      (p) => p.role === PartRole.EYE_PUPIL && p.sideSign < 0
    );
    const hasBoundHead9AxisGrids =
      head9AxisGroups.length > 0 || newParts.some((p) => p.head9AxisPartGrid !== null);
    const hasDynamicZShift = newParts.some((p) => p.meta.zShiftByAngleX !== undefined);
    const hasBangsZShift = allBangsParts.some((p) => p.meta.zShiftByAngleX !== undefined);
    const anchors = computeUnifiedAnchors(manifest, newParts, newPartMap);

    const newEntry: CachedRigEntry = {
      key: cacheKey,
      manifest,
      renderConfig,
      parts: newParts,
      partMap: newPartMap,
      allBangsParts,
      exactBangsPart,
      faceBasePart,
      hasDeclaredBlush,
      lashThroughParts,
      browParts,
      head9AxisGroups,
      hasBoundHead9AxisGrids,
      hasDynamicZShift,
      hasBangsZShift,
      drawOrderParts: [...newParts],
      drawOrderBangsParts: [...allBangsParts],
      drawOrderZScratch: new Float64Array(newParts.length),
      drawOrderBangsZScratch: new Float64Array(allBangsParts.length),
      mouthCavityParts,
      mouthTongueParts,
      mouthTongueOutParts,
      mouthPoutParts,
      gripParts,
      hasIndependentPupilsL,
      hasIndependentPupilsR,
      lidEdgesL: this.measureLidEdges(
        newPartMap.get('eye_L_sclera') ??
          newParts.find((p) => p.meta.role !== undefined && p.role === PartRole.EYE_SCLERA && p.sideSign > 0)
      ),
      lidEdgesR: this.measureLidEdges(
        newPartMap.get('eye_R_sclera') ??
          newParts.find((p) => p.meta.role !== undefined && p.role === PartRole.EYE_SCLERA && p.sideSign < 0)
      ),
      anchors,
    };

    this.rigCache.unshift(newEntry);
    while (this.rigCache.length > MAX_RIG_CACHE) {
      const evicted = this.rigCache.pop()!;
      this.releaseParts(evicted.parts);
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
    part.needsDeform = true;
    part.bufferDirty = true;
    if (this.fMouthLine && (part.role === PartRole.MOUTH_CAVITY || part.role === PartRole.MOUTH_POUT)) {
      measureMouthLines(this.parts, this.partMap);
      for (const p of this.parts) if (p.lineDist) p.needsDeform = true;
    }
    this.lastParamsValid = false;
    return true;
  }

  public updatePartState(partStates: Record<string, { visible: boolean; opacity: number }>): void {
    let anyAnimProp = false;
    for (const p of this.parts) {
      const st = partStates[p.meta.id];
      if (st) {
        if (p.meta.visible !== st.visible) {
          p.meta.visible = st.visible;
          if (st.visible) p.needsDeform = true;
          else this.lastParamsValid = false;
          if (this.changesMouthFrame(p)) {
            this.lastParamsValid = false;
          }
        }
        if (p.meta.opacity !== st.opacity) {
          p.meta.opacity = st.opacity;
          p.needsDeform = true;
          if (this.changesMouthFrame(p)) {
            this.lastParamsValid = false;
          }
        }
      }
      if (
        p.meta.visible &&
        (p.role === PartRole.PROP_FLOAT ||
          p.role === PartRole.PROP_SHOULDER)
      ) {
        anyAnimProp = true;
      }
    }
    this.hasVisibleAnimatedProp = anyAnimProp;
  }

  /** Parts whose visibility or opacity feeds the per-frame mouth scalars. */
  private changesMouthFrame(p: LoadedPart): boolean {
    if (
      p.role === PartRole.MOUTH_TONGUE_OUT ||
      p.role === PartRole.MOUTH_CAVITY ||
      p.role === PartRole.MOUTH_POUT
    ) {
      return true;
    }
    for (let i = 0; i < this.mouthPoutParts.length; i++) {
      if (this.mouthPoutParts[i].meta.clipBy === p.meta.id) return true;
    }
    return false;
  }

  private shouldDeformFrame(p: ParamValues): boolean {
    const lp = this.lastParams;
    let changed = !this.lastParamsValid;

    if (changed) {
      for (let i = 0; i < PARAM_KEYS.length; i++) {
        const raw = p[PARAM_KEYS[i]];
        lp[i] = Number.isFinite(raw) ? raw : PARAM_DEFAULTS[i];
      }
      this.lastParamsValid = true;
    } else {
      const eps = 1e-5;
      for (let i = 0; i < PARAM_KEYS.length; i++) {
        const raw = p[PARAM_KEYS[i]];
        const val = Number.isFinite(raw) ? raw : PARAM_DEFAULTS[i];
        if (Math.abs(val - lp[i]) > eps) {
          lp[i] = val;
          changed = true;
        }
      }
    }

    return (
      changed ||
      p.ParamEyeStarry > 0.001 ||
      Math.abs(p.ParamTailSway) > 0.002 ||
      this.hasVisibleAnimatedProp
    );
  }

  private eyeGazeForSide(isLeftPart: boolean): Readonly<EyeGazeConfig> {
    const hasIndependentPupil = isLeftPart ? this.hasIndependentPupilsL : this.hasIndependentPupilsR;
    return resolveEyeGazeConfig(this.renderConfig.eyeGaze, hasIndependentPupil);
  }

  private rotate2DInPlace(x: number, y: number, px: number, py: number, rad: number): void {
    const dx = x - px;
    const dy = y - py;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    this.tmpX = px + dx * c - dy * s;
    this.tmpY = py + dx * s + dy * c;
  }

  private rotate2DCosSinInPlace(
    x: number,
    y: number,
    px: number,
    py: number,
    c: number,
    s: number
  ): void {
    const dx = x - px;
    const dy = y - py;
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
    applyBreathLift: boolean,
    floorRoll = 0.32
  ): void {
    const uwRaw = (this.fBodyPivotY - yIn) / this.fUpperSpan;
    const uw = uwRaw < 0 ? 0 : uwRaw > 1.05 ? 1.05 : uwRaw;
    let chest = 0;
    if (this.poseSpan) {
      const t = Math.min(1, Math.max(0, 1 - (yIn - this.fNeckBase0Y) / (4.6 * this.poseSpan)));
      chest = t * t * (3 - 2 * t);
    }
    // A body turn swings the torso under the neck; it does not carry the head sideways.
    let nx = xIn + this.fBx * 16 * uw * depthParallax * (1 - chest);
    let lift = this.fBy * 8.5 * uw;
    if (this.poseSpan) {
      const t = Math.min(1, uw / BODY_UPPER), upper = t * t * (3 - 2 * t);
      lift = this.poseSpan * upper * (BODY_BACK_RISE * Math.max(0, this.fBy)
        - BODY_BOW_SINK * Math.max(0, -this.fBy) - BODY_ROLL_SINK * Math.abs(this.fBzRad) * 180 / Math.PI);
    }
    let ny =
      yIn -
      lift * depthParallax -
      (applyBreathLift ? this.fBreath * 7.2 * uw : 0);
    nx = this.fBodyPivotX + (nx - this.fBodyPivotX) * (1 - Math.abs(this.fBx) * 0.05 * uw);
    if (this.poseSpan) {
      // Shared coordinates keep the collar, shoulder seams and arm roots together.
      const lateral = xIn - this.fNeckBase0X;
      nx += chest * lateral * this.shoulderLift * 0.14 / this.poseSpan;
      ny += chest * (this.shoulderSlope * lateral - this.shoulderLift);
    }
    const uwRoll = floorRoll + (1 - floorRoll) * uw;
    const rollTheta = this.fBzRad * 0.52 * (uwRoll < 1 ? uwRoll : 1) * (this.poseSpan ? BODY_ROLL_SWING : 1);
    this.rotate2DInPlace(nx, ny, this.fBodyPivotX, this.fBodyPivotY, rollTheta);
  }

  private applyHeadTransformInPlace(
    x: number,
    y: number,
    depthParallaxX: number,
    depthParallaxY: number,
    perspScale: number,
    facialFeature = false
  ): void {
    if (this.skull.active) {
      this.skull.project(x, y, this.skullRole, facialFeature, this.skullDepthOverride);
      const dx = this.skull.x - this.fHeadBase0X;
      const dy = this.skull.y - this.fHeadBase0Y;
      this.tmpX = this.fLiveHeadPivotX + dx * this.fCosHeadRoll - dy * this.fSinHeadRoll;
      this.tmpY = this.fLiveHeadPivotY + dx * this.fSinHeadRoll + dy * this.fCosHeadRoll;
      return;
    }
    const ps = this.fHead9AxisParallaxScale;
    const dpx = Number.isNaN(this.skullDepthOverride) ? depthParallaxX : this.skullDepthOverride;
    const dpy = Number.isNaN(this.skullDepthOverride) ? depthParallaxY : this.skullDepthOverride * 0.9;
    let rx = x - this.fHeadBase0X + this.fAx * 14.5 * dpx * ps;
    let ry = y - this.fHeadBase0Y - this.fAy * 10.5 * dpy * ps;
    const shrinkX = 1 - Math.abs(this.fAx) * perspScale * ps;
    const rxNorm = rx / 180;
    const symCurveY = -(rxNorm * rxNorm) * this.fAy * 2.2 * dpx * ps;
    rx *= shrinkX;
    ry += symCurveY;
    this.tmpX = this.fLiveHeadPivotX + rx * this.fCosHeadRoll - ry * this.fSinHeadRoll;
    this.tmpY = this.fLiveHeadPivotY + rx * this.fSinHeadRoll + ry * this.fCosHeadRoll;
  }

  private faceProfileCache: { part: LoadedPart; span: number; profile: FaceProfile | null } | null = null;
  private jawCache: { part: LoadedPart; ys: Float32Array } | null = null;

  /** Canvas y of the face's lower edge at canvas x (rest pose), NaN past the face. */
  private jawYAt(x: number): number {
    let c = this.jawCache;
    const part = this.faceBasePart ?? this.partMap.get('face_base');
    if (!part?.alpha) return NaN;
    if (!c || c.part !== part) {
      const { w, h, data } = part.alpha;
      // Where each column's alpha falls through one half, to a fraction of a pixel, then
      // smoothed: whole-pixel steps would show as a sawtooth along the shadow's edge.
      let ys = new Float32Array(w).fill(NaN);
      for (let i = 0; i < w; i++) {
        for (let j = h - 1; j >= 0; j--) {
          const a0 = data[j * w + i];
          if (a0 > 127) {
            const a1 = j + 1 < h ? data[(j + 1) * w + i] : 0;
            ys[i] = j + 0.5 + (a0 - 127.5) / Math.max(1, a0 - a1);
            break;
          }
        }
      }
      for (let pass = 0; pass < 2; pass++) {
        const sm = new Float32Array(ys);
        for (let i = 1; i + 1 < w; i++) {
          if (ys[i - 1] === ys[i - 1] && ys[i + 1] === ys[i + 1]) {
            sm[i] = (ys[i - 1] + 2 * ys[i] + ys[i + 1]) / 4;
          }
        }
        ys = sm;
      }
      c = this.jawCache = { part, ys };
    }
    const b = part.meta.bounds, n = c.ys.length;
    const f = ((x - b.x) / b.w) * n - 0.5;
    const i0 = Math.floor(f);
    if (i0 < 0 || i0 + 1 >= n) return NaN;
    const t = f - i0;
    return b.y + ((c.ys[i0] * (1 - t) + c.ys[i0 + 1] * t) / part.alpha.h) * b.h;
  }

  /**
   * The open (MOUTH_CAVITY) or rounded (MOUTH_POUT) mouth's own shape change for a rest point,
   * before the head transform, into tmpX/tmpY. u and v default to the point's place in b.
   */
  private mouthShapeInPlace(role: PartRole, b: PartRect, px: number, py: number,
    u = (px - b.x) / b.w, v = (py - b.y) / b.h): void {
    const cx = b.x + b.w * 0.5;
    const px1 = this.mouthProfile.pxScale;
    if (role === PartRole.MOUTH_POUT) {
      const sx = Math.max(
        0.42,
        0.72 +
          this.fMouthFunnel * 0.40 -
          this.fMouthPucker * 0.20 -
          this.fMouthPress * 0.14 -
          this.fMouthShrug * 0.08
      );
      const baseSy = 0.52 + this.fMouthOpen * 0.68 + this.fMouthFunnel * 0.16 - this.fMouthPucker * 0.14;
      const sy =
        (baseSy + this.fMouthUpperUp * 0.10 + this.fMouthLowerDown * 0.12) *
        (1 - this.fMouthPress * 0.30);
      const cy = b.y + b.h * 0.5;
      this.tmpX = cx + (px - cx) * sx + this.fMouthShiftX * 0.85;
      this.tmpY =
        cy +
        (py - cy) * sy -
        this.fMouthShrug * (3.0 * px1) -
        this.fMouthUpperUp * (1.6 * px1) * (1 - v) +
        this.fMouthLowerDown * (1.8 * px1) * v;
      return;
    }
    const topY = b.y + b.h * this.mouthProfile.hingeV;
    const cornerLift = evalBezierPath1D(u, 1.0, 0.0, 0.0, 1.0) * (1 - v * 0.65);
    const fineDeltaY = computeFineMouthCavityDeltaY(
      u,
      v,
      this.fMouthShrug,
      this.fMouthUpperUp,
      this.fMouthLowerDown,
      px1
    );
    const cornerForm =
      this.fSingleTopoMouth && this.fMouthForm < 0
        ? this.fMouthForm * (1 - this.fSingleTopoRound * 0.78)
        : this.fMouthForm;
    const poutRoundY = this.fSingleTopoMouth ? this.fSingleTopoRound * cornerLift * (3.2 * px1) : 0;
    this.tmpX = cx + (px - cx) * Math.max(0.45, this.fMouthScaleX) + this.fMouthShiftX;
    this.tmpY =
      topY +
      (py - topY) * this.fMouthScaleY -
      cornerForm * (4.2 * px1) * cornerLift +
      poutRoundY -
      this.fMouthX * (u - 0.5) * (4.8 * px1) +
      fineDeltaY;
  }

  /**
   * Moves a mouth vertex near the outline so it keeps its rest distance to the outline after
   * mouthShapeInPlace stretches the mouth: the outline itself moves and bends as before, but
   * a line drawn along it keeps its width however wide or flat the mouth gets. Reads and
   * writes tmpX/tmpY (the vertex's plain shape change).
   */
  private keepMouthLineInPlace(part: LoadedPart, i: number, role: PartRole, b: PartRect,
    px: number, py: number): void {
    const ld = part.lineDist!;
    const k = (i >> 1) * 3;
    const d = ld[k], nx = ld[k + 1], ny = ld[k + 2];
    const ad = Math.abs(d);
    const w = ad < 1.5 ? 1 : Math.max(0, (3 - ad) / 1.5);
    if (w <= 0) return;
    const mx = this.tmpX, my = this.tmpY;
    // The nearest outline point, where it goes, and how the shape change stretches there.
    const qx = px - d * nx, qy = py - d * ny, e = 0.5;
    this.mouthShapeInPlace(role, b, qx, qy);
    const ox = this.tmpX, oy = this.tmpY;
    this.mouthShapeInPlace(role, b, qx + e, qy);
    const a = (this.tmpX - ox) / e, c = (this.tmpY - oy) / e;
    this.mouthShapeInPlace(role, b, qx, qy + e);
    const bb = (this.tmpX - ox) / e, dd = (this.tmpY - oy) / e;
    // Normals go by the inverse transpose.
    let tx = dd * nx - c * ny, ty = -bb * nx + a * ny;
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    this.tmpX = mx + w * (ox + d * tx - mx);
    this.tmpY = my + w * (oy + d * ty - my);
  }

  /**
   * Canvas y of an eye white's top (or bottom) edge at canvas x (rest pose), smoothed over a
   * few pixels and held at its end values past the white's sides.
   */
  private lidYAt(c: LidEdges, x: number, bottom = false): number {
    const ys = bottom ? c.bot : c.top;
    const b = c.part.meta.bounds, n = ys.length;
    const f = Math.max(c.i0, Math.min(c.i1, ((x - b.x) / b.w) * n - 0.5));
    const k = Math.min(c.i1 - 1, Math.floor(f));
    const t = Math.max(0, Math.min(1, f - k));
    const yy = k < c.i0 ? ys[c.i0] : ys[k] * (1 - t) + ys[k + 1] * t;
    return b.y + (yy / c.part.alpha!.h) * b.h;
  }

  /** How far canvas x lies past the sides of the eye white's drawn part (0 inside). */
  private lidOutside(c: LidEdges, x: number): number {
    const b = c.part.meta.bounds, n = c.top.length;
    const xa = b.x + ((c.i0 + 0.5) / n) * b.w, xb = b.x + ((c.i1 + 0.5) / n) * b.w;
    return Math.max(0, xa - x, x - xb);
  }

  private measureLidEdges(part: LoadedPart | undefined): LidEdges | null {
    if (!part?.alpha) return null;
    const { w, h, data } = part.alpha;
    const top = new Float32Array(w).fill(NaN);
    const bot = new Float32Array(w).fill(NaN);
    let i0 = -1, i1 = -1;
    for (let i = 0; i < w; i++) {
      // Where the column's alpha crosses one half, to a fraction of a pixel.
      for (let j = 0; j < h; j++) {
        const a1 = data[j * w + i];
        if (a1 > 127) {
          const a0 = j > 0 ? data[(j - 1) * w + i] : 0;
          top[i] = j + 0.5 - (a1 - 127.5) / Math.max(1, a1 - a0);
          if (i0 < 0) i0 = i;
          i1 = i;
          break;
        }
      }
      for (let j = h - 1; j >= 0; j--) {
        const a0 = data[j * w + i];
        if (a0 > 127) {
          const a1 = j + 1 < h ? data[(j + 1) * w + i] : 0;
          bot[i] = j + 0.5 + (a0 - 127.5) / Math.max(1, a0 - a1);
          break;
        }
      }
    }
    if (i0 < 0) return null;
    // Box passes about 2.5 canvas px wide: the white's corners fall steeply, and a lash
    // that follows every column there buckles.
    const r = Math.max(1, Math.round((2.5 * w) / part.meta.bounds.w));
    const smooth = (ys: Float32Array) => {
      for (let i = i0 + 1; i <= i1; i++) if (ys[i] !== ys[i]) ys[i] = ys[i - 1];
      for (let pass = 0; pass < 2; pass++) {
        const sm = new Float32Array(ys);
        for (let i = i0; i <= i1; i++) {
          let sum = 0;
          for (let k = -r; k <= r; k++) sum += ys[Math.max(i0, Math.min(i1, i + k))];
          sm[i] = sum / (2 * r + 1);
        }
        ys.set(sm);
      }
    };
    smooth(top);
    smooth(bot);
    return { part, top, bot, i0, i1 };
  }

  /** Localized smooth chin/jaw mesh pull below `jawMesh.pivotY` driven by mouth opening. */
  private applyJawMeshInPlace(bx0: number, by0: number, x: number, y: number): void {
    if (!this.fJawActive || by0 <= this.fJawPivotY) {
      this.tmpX = x;
      this.tmpY = y;
      return;
    }
    const dxRaw = bx0 - this.fJawCenterX;
    const dxNorm = Math.abs(dxRaw) * this.fJawInvWidth;
    if (dxNorm >= 1) {
      this.tmpX = x;
      this.tmpY = y;
      return;
    }
    const dyNorm = Math.min(1, (by0 - this.fJawPivotY) / this.fJawSpanY);
    const wy = dyNorm * dyNorm * (3 - 2 * dyNorm);
    const t = 1 - dxNorm * dxNorm;
    const w = wy * t * t;
    this.tmpX = x - dxRaw * this.fJawInvWidth * this.fJawDropPx * 0.14 * w;
    this.tmpY = y + this.fJawDropPx * w;
  }

  /** Where face_base draws its rest point (x, y) this frame (the FACE_BASE deform). */
  private faceRestToLiveInPlace(x: number, y: number): void {
    const face = this.faceBasePart ?? this.partMap.get('face_base');
    const b = face ? face.meta.bounds : { x: 0, y: 0, w: 1, h: 1 };
    const u = (x - b.x) / b.w, v = (y - b.y) / b.h;
    evalCubicWarpDeltaInto(u, v, this.faceWarpDx, this.faceWarpDy, this.warpOut);
    this.applyJawMeshInPlace(x, y, x + this.warpOut[0], y + this.warpOut[1]);
    const jx = this.tmpX;
    const jy = this.tmpY;
    const chinLock = 1 - Math.pow(Math.max(0, (v - 0.58) / 0.42), 1.5) * 0.68;
    const role = this.skullRole;
    const depthOverride = this.skullDepthOverride;
    this.skullRole = PartRole.FACE_BASE;
    this.skullDepthOverride = NaN;
    this.applyHeadTransformInPlace(jx, jy, 0.42 * chinLock, 0.36 * chinLock, 0.055);
    this.skullRole = role;
    this.skullDepthOverride = depthOverride;
  }

  private faceProfileFor(manifest: RigManifest): FaceProfile | null {
    if (!this.skull.active) return null;
    const part = this.parts.find((p) => p.role === PartRole.FACE_BASE && p.alpha);
    if (!part?.alpha) return null;
    const c = this.faceProfileCache;
    if (c && c.part === part && c.span === this.poseSpan) return c.profile;
    // Traced at rest pose: the frame depends only on the manifest eye line and span.
    const yaw = this.fAx * this.fHead9AxisParallaxScale;
    const pitch = this.fAy * this.fHead9AxisParallaxScale;
    this.skull.prepare(manifest, this.poseSpan, 0, 0);
    const profile = this.skull.buildProfile(part.alpha, part.meta.bounds);
    this.skull.prepare(manifest, this.poseSpan, yaw, pitch);
    this.faceProfileCache = { part, span: this.poseSpan, profile };
    return profile;
  }

  /** Projects the painted nose tip the same way the nose part is deformed. */
  private setNoseUniforms(manifest: RigManifest): void {
    const gl = this.gl;
    if (this.noseRest?.manifest !== manifest) {
      const nose =
        manifest.parts.find((p) => p.id === 'nose') ??
        manifest.parts.find((p) => p.role === 'nose');
      this.noseRest = nose
        ? { manifest, x: nose.bounds.x + nose.bounds.w / 2, y: nose.bounds.y + nose.bounds.h * 0.6 }
        : { manifest, x: NaN, y: NaN };
    }
    const rest = this.noseRest;
    if (!Number.isFinite(rest.x)) {
      gl.uniform3f(this.uNose, 0, 0, 0);
      return;
    }
    const role = this.skullRole;
    const depthOverride = this.skullDepthOverride;
    this.skullRole = PartRole.NOSE;
    this.skullDepthOverride = NaN;
    this.applyHeadTransformInPlace(
      rest.x,
      rest.y + computeNoseSneerTipLiftY(this.fNoseSneer),
      0.88,
      0.78,
      0.04,
      true
    );
    this.skullRole = role;
    this.skullDepthOverride = depthOverride;
    let noseX = this.tmpX;
    let noseY = this.tmpY;
    let noseSpan = this.poseSpan;
    if (this.body6Dof.active) {
      const scale = projectBody6DofPoint(this.body6Dof, noseX, noseY, this.body6DofOut, 1);
      noseX = this.body6DofOut[0];
      noseY = this.body6DofOut[1];
      noseSpan *= scale;
    }
    const angle = this.skull.eyeAngle + Math.atan2(this.fSinHeadRoll, this.fCosHeadRoll);
    gl.uniform3f(this.uNose, noseX, noseY, noseSpan);
    gl.uniform2f(this.uNoseAxis, Math.cos(angle), Math.sin(angle));
  }

  private relaxHairInPlace(
    restY: number,
    originY = this.fNeckBase0Y,
    fullWeightAt = 2 * this.hairGravitySpan,
  ): void {
    if (!this.hairGravitySpan) return;
    // Long lengths hang down; the portion attached to the skull stays rigid.
    const below = Math.max(0, restY - originY);
    const weight = Math.min(1, below / fullWeightAt);
    this.tmpX += below * this.fSinHeadRoll * weight * 0.58;
    this.tmpY += below * (1 - this.fCosHeadRoll) * weight * 0.58;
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

    const localBend = this.fNeckRoll * smoothW + this.fAzRad * 0.36 * overTab;
    this.rotate2DInPlace(this.fNeckFollowX * smoothW, ly, 0, 0, localBend);
    const cxL = this.tmpX;
    const cyL = this.tmpY;
    this.rotate2DInPlace(lx, 0, 0, 0, localBend + (this.fHeadRollRel - this.fNeckRoll) * smoothW);
    const bxLocal = cxL + this.tmpX;
    const byLocal = cyL + this.tmpY;

    this.rotate2DInPlace(bxLocal, byLocal, 0, 0, this.fLiveBodyRollAtNeck * (1 - this.fNeckUpright * smoothW));
    this.tmpX += this.fLiveNeckBaseX;
    this.tmpY += this.fLiveNeckBaseY + this.fNeckPitchY * smoothW;
    if (this.skull.active && !this.neckJoin) {
      // Carry the hidden upper neck beneath the jaw, pinning the collar.
      const overlap = Math.max(0, Math.min(1, (this.fNeckCollarY-yIn)/(this.poseSpan*0.72)));
      const bend = Math.abs(this.fAx)*0.10 + Math.max(0,this.fAy)*0.24 + Math.abs(this.fAzRad)*0.09;
      this.tmpX += overlap*this.fAx*this.poseSpan*0.115;
      this.tmpY -= overlap*bend*this.poseSpan;
    }
    if (this.fCollarPinned && smoothW < 1) {
      // Toward the collar the neck hands over to the body, so the collar's top edge moves
      // with the chest and only the skin between it and the jaw stretches.
      const nx = this.tmpX, ny = this.tmpY;
      this.evalBodyPointInPlace(xIn, yIn, 1.0, true);
      this.tmpX += (nx - this.tmpX) * smoothW;
      this.tmpY += (ny - this.tmpY) * smoothW;
    }
  }

  /**
   * Whether a pout's clip mask is drawn this frame, judged before any part is deformed. A mouth
   * opening cannot clip the pout that replaces it; a generic mouth mask is checked with the
   * pout-mode opening, the lower bound of the blended one.
   */
  private readonly canClipPout = (id: string): boolean => {
    const mask = this.partMap.get(id);
    if (!mask?.meta.visible) return false;
    const { opacity, angleOpacity } = mask.meta;
    const fade = angleOpacity
      ? evaluateAngleOpacity(angleOpacity, this.fPoutAngleX, this.fPoutAngleY, this.fHead9AxisActive)
      : 1;
    if (mask.role === PartRole.MOUTH_GENERIC) {
      return opacity * fade * Math.max(0.15, this.fPoutOpenAlpha) *
        computeMouthPressOpacityScale(this.fMouthPress) > 0.01;
    }
    if (isExpressionMouthRole(mask.role)) return false;
    return opacity * fade > 0.01;
  };

  /**
   * Computes all frame-constant FK pivots, expression scalars, and shared 4x4 Bezier warp grids
   * ONCE per frame instead of 117x per frame — zero closures, zero allocations.
   */
  private prepareFrameKinematics(
    p: ParamValues,
    manifest: RigManifest,
    anchors: UnifiedRigAnchors,
    timeSec: number,
    active9Axis: boolean
  ): void {
    const W = manifest.canvasWidth;
    const H = manifest.canvasHeight;

    this.fHead9AxisActive = active9Axis;
    this.fHead9AxisParallaxScale =
      active9Axis && manifest.head9Axis && this.hasBoundHead9AxisGrids
        ? manifest.head9Axis.parallaxScale
        : 1;
    this.fTimeSec = timeSec;
    const hr = manifest.headRange;
    this.fAx = (p.ParamAngleX / 30) * (hr ? hr.x : 1);
    this.fAy = (p.ParamAngleY / 30) * (hr ? hr.y : 1);

    if (active9Axis) {
      for (let gi = 0; gi < this.head9AxisGroups.length; gi++) {
        const group = this.head9AxisGroups[gi];
        group.active = interpolateHead9AxisGridInto(
          group.gridSet,
          this.fAx,
          this.fAy,
          group.liveDx,
          group.liveDy
        );
      }
    } else {
      for (let gi = 0; gi < this.head9AxisGroups.length; gi++) {
        this.head9AxisGroups[gi].active = false;
      }
    }
    this.fAzRad = (p.ParamAngleZ * (hr ? hr.z : 1) * Math.PI) / 180;
    this.fBx = p.ParamBodyAngleX / 15;
    this.fBy = p.ParamBodyAngleY / 10;
    this.fBzRad = (p.ParamBodyAngleZ * Math.PI) / 180;
    this.fBreath = p.ParamBreath;

    this.fBodyPivotX = W * 0.5;
    this.fBodyPivotY = H * 0.88;
    this.fNeckBase0X = anchors.neckBase0X;
    this.fNeckBase0Y = anchors.neckBase0Y;
    const collarTop = this.renderConfig.collarTop;
    this.fCollarPinned = collarTop !== undefined;
    this.fLashBend = this.renderConfig.lashBend === true;
    this.fMouthLine = this.renderConfig.mouthLine === true;
    this.fChestTopY = anchors.neckBase0Y + 8;
    this.fNeckCollarY = collarTop !== undefined ? collarTop * H : this.fChestTopY;
    this.fHeadBase0X = anchors.headBase0X;
    this.fHeadBase0Y = anchors.headBase0Y;
    this.fNeckSpan = Math.max(24, this.fNeckCollarY - this.fHeadBase0Y);
    this.fUpperSpan = Math.max(1, this.fBodyPivotY - this.fHeadBase0Y);
    prepareBody6DofFrame(
      this.body6Dof,
      p.ParamBodyPosX,
      p.ParamBodyPosY,
      p.ParamBodyPosZ,
      W,
      H,
      this.fBodyPivotX,
      this.fBodyPivotY,
      this.fNeckBase0Y,
      this.fUpperSpan
    );

    const eyeDist = Math.hypot(
      manifest.eyeRCenter[0] - manifest.eyeLCenter[0],
      manifest.eyeRCenter[1] - manifest.eyeLCenter[1]
    );
    this.poseSpan = manifest.faceTurn
      ? Math.max(40, Math.min(120, eyeDist))
      : 0;
    this.hairGravitySpan = manifest.faceTurn
      ? this.poseSpan
      : Math.max(40, Number.isFinite(eyeDist) ? eyeDist : 40);
    // Leave room for tracking sources that already drive the body channels.
    this.neckJoin = manifest.faceTurn?.neckJoin;
    const skullAx = this.fAx * this.fHead9AxisParallaxScale;
    const skullAy = this.fAy * this.fHead9AxisParallaxScale;
    this.skull.prepare(manifest, this.poseSpan, skullAx, skullAy);
    this.skull.profile = this.faceProfileFor(manifest);
    this.shoulderLift = this.poseSpan * 0.06 * this.fAy * (1 - 0.65 * Math.min(1, Math.abs(this.fBy)));
    // The face slides toward the turn on its own; the shoulders stay where they are.
    this.skull.pivotU = this.poseSpan ? 0.075 * skullAx : 0;
    this.shoulderSlope = this.fAzRad * 0.135 * (1 - Math.min(1, Math.abs(this.fBzRad) * 4));

    // 1. Live Neck Base & Body Roll
    this.evalBodyPointInPlace(this.fNeckBase0X, this.fNeckBase0Y, 1.0, true);
    this.fLiveNeckBaseX = this.tmpX;
    this.fLiveNeckBaseY = this.tmpY;
    const neckBaseUWRaw = (this.fBodyPivotY - this.fNeckBase0Y) / this.fUpperSpan;
    const neckBaseUW = neckBaseUWRaw < 0 ? 0 : neckBaseUWRaw > 1.05 ? 1.05 : neckBaseUWRaw;
    const neckRollW = 0.32 + 0.68 * neckBaseUW;
    this.fLiveBodyRollAtNeck = this.fBzRad * 0.52 * (neckRollW < 1 ? neckRollW : 1) * (this.poseSpan ? BODY_ROLL_SWING : 1);
    // A leaning body carries the head along but does not tip it: the neck bends back
    // so the head stays upright, and only the head's own tilt rolls it.
    this.fNeckUpright = this.poseSpan ? 1 : 0;
    const bodyRollAtHead = this.fLiveBodyRollAtNeck * (1 - this.fNeckUpright);

    // 2. Live Head Joint at top of neck (0.00px disconnect!)
    this.fNeckRoll = this.fAzRad * 0.32;
    this.fNeckFollowX = this.fAx * (this.skull.active ? this.poseSpan * 0.035 : 6.5);
    this.skull.neckU = this.poseSpan ? this.fNeckFollowX / this.poseSpan : 0;
    const neckLenScale = 1 + this.fAy * (this.skull.active ? 0.08 : 0.14);
    const neckVecX = this.fHeadBase0X - this.fNeckBase0X + this.fNeckFollowX;
    const neckVecY = (this.fHeadBase0Y - this.fNeckBase0Y) * neckLenScale;
    // Looking up lifts the shoulders and lengthens the neck; both raise the head's pivot.
    this.skull.neckV = this.poseSpan
      ? ((this.fHeadBase0Y - this.fNeckBase0Y) * (neckLenScale - 1) - this.shoulderLift) / this.poseSpan : 0;
    this.rotate2DInPlace(
      this.fLiveNeckBaseX + neckVecX,
      this.fLiveNeckBaseY + neckVecY,
      this.fLiveNeckBaseX,
      this.fLiveNeckBaseY,
      bodyRollAtHead + this.fNeckRoll
    );
    this.fNeckPitchY = this.poseSpan * BODY_PITCH_NECK * this.fBy;
    this.fLiveHeadPivotX = this.tmpX;
    this.fLiveHeadPivotY = this.tmpY + this.fNeckPitchY;
    this.fHeadRollRel = this.fAzRad * (this.poseSpan ? 0.65 : 0.78);
    const totalHeadRoll = bodyRollAtHead + this.fHeadRollRel;
    this.fCosHeadRoll = Math.cos(totalHeadRoll);
    this.fSinHeadRoll = Math.sin(totalHeadRoll);

    // 3. Shared expression scalars
    this.fOpenL = Math.max(0, Math.min(1.25, p.ParamEyeLOpen));
    this.fOpenR = Math.max(0, Math.min(1.25, p.ParamEyeROpen));
    this.fSmileL = Math.max(0, Math.min(1, p.ParamEyeLSmile));
    this.fSmileR = Math.max(0, Math.min(1, p.ParamEyeRSmile));
    this.fEyeGazeLX = resolveSideEyeGaze(p.ParamEyeBallX, p.ParamEyeBallDiffX, true);
    this.fEyeGazeLY = resolveSideEyeGaze(p.ParamEyeBallY, p.ParamEyeBallDiffY, true);
    this.fEyeGazeRX = resolveSideEyeGaze(p.ParamEyeBallX, p.ParamEyeBallDiffX, false);
    this.fEyeGazeRY = resolveSideEyeGaze(p.ParamEyeBallY, p.ParamEyeBallDiffY, false);
    this.fStarry = Math.max(0, Math.min(1, p.ParamEyeStarry));
    this.fMouthTongueOut = Number.isFinite(p.ParamMouthTongueOut)
      ? Math.max(0, Math.min(1, p.ParamMouthTongueOut))
      : 0;
    this.fHasVisibleDedicatedTongueOut = hasVisibleDedicatedTongueOutPart(this.mouthTongueOutParts);
    this.fAllowClosedBlep = manifest.mouthBlepClosed === true && this.fHasVisibleDedicatedTongueOut;
    // The jaw drive, chin pull, and mid-face lift read the plain inputs; mouth shaping reads them times the rig's gains.
    const mp = this.mouthProfile;
    const mouthOpenIn = coupleMouthOpenWithTongueOut(
      p.ParamMouthOpenY,
      this.fMouthTongueOut,
      this.fAllowClosedBlep
    );
    const mouthFunnelIn = Math.max(0, Math.min(1, p.ParamMouthFunnel));
    const mouthShrugIn = Number.isFinite(p.ParamMouthShrug)
      ? Math.max(0, Math.min(1, p.ParamMouthShrug))
      : 0;
    const mouthUpperUpIn = Number.isFinite(p.ParamMouthUpperUp)
      ? Math.max(0, Math.min(1, p.ParamMouthUpperUp))
      : 0;
    const mouthLowerDownIn = Number.isFinite(p.ParamMouthLowerDown)
      ? Math.max(0, Math.min(1, p.ParamMouthLowerDown))
      : 0;
    this.fMouthOpen = mouthOpenIn * mp.openGain;
    this.fMouthForm = Math.max(-1, Math.min(1, p.ParamMouthForm)) * mp.formGain;
    this.fMouthFunnel = mouthFunnelIn * mp.roundGain;
    this.fMouthPucker = Math.max(0, Math.min(1, p.ParamMouthPucker)) * mp.roundGain;
    this.fMouthX = Math.max(-1, Math.min(1, p.ParamMouthX)) * mp.shiftGain;
    this.fMouthPress = (Number.isFinite(p.ParamMouthPress)
      ? Math.max(0, Math.min(1, p.ParamMouthPress))
      : 0) * mp.pressGain;
    this.fMouthShrug = mouthShrugIn * mp.pressGain;
    this.fMouthUpperUp = mouthUpperUpIn * mp.openGain;
    this.fMouthLowerDown = mouthLowerDownIn * mp.openGain;
    this.fNoseSneer = Number.isFinite(p.ParamNoseSneer)
      ? Math.max(0, Math.min(1, p.ParamNoseSneer))
      : 0;
    this.fCheekPuff = Math.max(0, Math.min(1, p.ParamCheekPuff));

    this.fSmileClosedL = this.fSmileL > 0.76 && this.fOpenL < 0.45 ? (this.fSmileL - 0.76) / 0.24 : 0;
    this.fSmileClosedR = this.fSmileR > 0.76 && this.fOpenR < 0.45 ? (this.fSmileR - 0.76) / 0.24 : 0;
    this.fClosedFactorL = Math.max(this.fOpenL < 0.32 ? (0.32 - this.fOpenL) / 0.32 : 0, this.fSmileClosedL);
    this.fClosedFactorR = Math.max(this.fOpenR < 0.32 ? (0.32 - this.fOpenR) / 0.32 : 0, this.fSmileClosedR);

    // Continuous single-topology mouth mode (when no visible mouth_pout layer exists):
    // smoothly zip open from 0.03..0.14 with collapsed initial height instead of popping open at 0.10,
    // and keep fPoutBlend=0 so A/I/U/E/O all morph continuously on one single mesh with zero crossfade ghosting!
    // A partly drawn pout (opacity, angle fade, clip mask) mixes the two modes by its coverage.
    const poutOpenT = smoothstep01(0.10, 0.16, this.fMouthOpen);
    this.fPoutOpenAlpha = poutOpenT;
    this.fPoutAngleX = p.ParamAngleX;
    this.fPoutAngleY = p.ParamAngleY;
    const coverage = mouthPoutCoverage(
      this.mouthPoutParts,
      p.ParamAngleX,
      p.ParamAngleY,
      this.fHead9AxisActive,
      this.canClipPout
    );
    const openT = blendPoutCoverage(poutOpenT, smoothstep01(0.03, 0.14, this.fMouthOpen), coverage);
    this.fOpenAlpha = openT;
    const tongueClosedFade =
      this.fHasVisibleDedicatedTongueOut && !this.fAllowClosedBlep
        ? 1 - smoothstep01(0.15, 0.45, this.fMouthTongueOut)
        : 1;
    this.fClosedMouthAlpha = (1 - openT) * tongueClosedFade;
    const poutDriver = Math.max(this.fMouthPucker, this.fMouthFunnel);
    this.fSingleTopoMouth = coverage < 1;
    this.fSingleTopoRound = coverage < 1 ? smoothstep01(0.22, 0.72, poutDriver) * (1 - coverage) : 0;
    this.fPoutDrive = coverage > 0
      ? smoothstep01(0.36, 0.50, poutDriver) * computeTonguePoutDamping(this.fMouthTongueOut)
      : 0;
    this.fPoutBlend = coverage >= 1 ? this.fPoutDrive : this.fPoutDrive * coverage;
    this.fHasDrawnMouthCavity = hasDrawnMouthCavityPart(
      this.mouthCavityParts,
      this.fOpenAlpha,
      this.fPoutBlend
    );
    const effectiveMouthForm =
      this.fSingleTopoMouth && this.fMouthForm < 0
        ? this.fMouthForm * (1 - this.fSingleTopoRound * 0.78)
        : this.fMouthForm;
    const funnelScaleX = blendPoutCoverage(0.32, 0.08, coverage);
    const puckerScaleX = blendPoutCoverage(0.38, 0.28, coverage);
    this.fMouthScaleX =
      0.86 +
      effectiveMouthForm * 0.28 -
      this.fMouthFunnel * funnelScaleX -
      this.fMouthPucker * puckerScaleX -
      this.fMouthPress * 0.14 -
      this.fMouthShrug * 0.10 +
      this.fMouthUpperUp * 0.08 +
      this.fMouthLowerDown * 0.06;
    const rawScaleY = computeFineMouthScaleY(
      this.fMouthOpen,
      this.fMouthFunnel,
      this.fMouthPucker,
      this.fMouthPress,
      this.fMouthUpperUp,
      this.fMouthLowerDown
    );
    this.fMouthScaleY = coverage >= 1
      ? rawScaleY
      : blendPoutCoverage(
        rawScaleY,
        rawScaleY *
          (0.22 + 0.78 * smoothstep01(0.0, 0.24, this.fMouthOpen)) *
          (1 - this.fMouthFunnel * 0.20),
        coverage
      );
    this.fMouthShiftX = this.fMouthX * (7.5 * mp.pxScale);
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
    const jm = manifest.jawMesh;
    const faceBasePart = this.faceBasePart ?? this.partMap.get('face_base');
    if (faceBasePart) {
      this.fFaceBaseY = faceBasePart.meta.bounds.y;
      this.fFaceBaseInvH = 1 / Math.max(1, faceBasePart.meta.bounds.h);
    } else {
      this.fFaceBaseY = 0;
      this.fFaceBaseInvH = 1;
    }
    if (jm && jm.dropPx > 0) {
      const openDrive = Math.max(
        0,
        Math.min(
          1.18,
          mouthOpenIn +
            mouthFunnelIn * 0.08 +
            mouthLowerDownIn * 0.35 -
            mouthShrugIn * 0.25
        )
      );
      this.fJawDropPx = openDrive > 0.001 ? jm.dropPx * Math.pow(openDrive, 0.82) : 0;
      this.fJawActive = this.fJawDropPx > 0.001;
      this.fJawPivotY = jm.pivotY;
      this.fJawSpanY = Math.max(20, (jm.bottomY ?? jm.pivotY + 42) - jm.pivotY);
      this.fJawCenterX = manifest.mouthCenter[0];
      this.fJawInvWidth = 1 / Math.max(20, jm.width);
    } else {
      this.fJawActive = false;
      this.fJawDropPx = 0;
    }
    const puffX = this.fCheekPuff * 12.0;
    const jawDrop = jm
      ? 0
      : mouthOpenIn * (5.8 * mp.fallbackJawGain) +
        mouthLowerDownIn * (2.4 * mp.fallbackJawGain) -
        mouthShrugIn * (2.2 * mp.fallbackJawGain);
    const midFaceLift =
      this.fNoseSneer > 0 || mouthUpperUpIn > 0
        ? -(this.fNoseSneer * 2.0 + mouthUpperUpIn * 1.1)
        : 0;
    const turnCheek = this.skull.active ? 0 : this.fAx * 6.2 * this.fHead9AxisParallaxScale;
    this.faceWarpDx[8] = -puffX + turnCheek * 0.65;
    this.faceWarpDx[9] = -puffX * 0.3 + turnCheek;
    this.faceWarpDx[10] = puffX * 0.3 + turnCheek;
    this.faceWarpDx[11] = puffX + turnCheek * 0.65;
    this.faceWarpDy[8] = this.fCheekPuff * 2.5;
    this.faceWarpDy[9] = midFaceLift;
    this.faceWarpDy[10] = midFaceLift;
    this.faceWarpDy[11] = this.fCheekPuff * 2.5;
    this.faceWarpDx[12] = -puffX * 0.4 + turnCheek * 0.22;
    this.faceWarpDx[13] = turnCheek * 0.18;
    this.faceWarpDx[14] = turnCheek * 0.18;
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

    this.skirtClothFrame.sway1 = p.ParamSkirtSway;
    this.skirtClothFrame.sway2 = p.ParamRibbonSway;
    this.skirtClothFrame.breath = this.fBreath;
    this.skirtClothFrame.timeSec = this.fTimeSec;
    this.skirtClothFrame.skirtH = anchors.skirtH;
    fillSkirtBezierGrid(this.skirtClothFrame);
  }

  private readonly gripTarget = new Float32Array(2);
  private readonly gripTarget2 = new Float32Array(2);
  private readonly gripSelf = new Float32Array(2);

  /**
   * Rig-declared grip bindings (`grip: { part, at, at2?, part2?, mode? }`): after every part has
   * been deformed this frame, pull each gripping part onto its target(s) in topological order.
   */
  private applyGripBindings(): void {
    for (let i = 0; i < this.gripParts.length; i++) {
      const part = this.gripParts[i];
      const grip = part.meta.grip;
      if (!grip || !part.meta.visible) continue;
      const target = this.partMap.get(grip.part);
      if (!target || !target.meta.visible) continue;
      const [gx, gy] = grip.at;
      sampleGridInto(target.grid, gx, gy, this.gripTarget);
      if (part.gripMode === 'rigid' && grip.at2) {
        const target2 = this.partMap.get(grip.part2 ?? grip.part);
        if (target2 && target2.meta.visible) {
          const [gx2, gy2] = grip.at2;
          sampleGridInto(target2.grid, gx2, gy2, this.gripTarget2);
          applySimilarityGripFromRestInPlace(
            part.deformedPositions,
            part.basePositions,
            gx,
            gy,
            gx2,
            gy2,
            this.gripTarget[0],
            this.gripTarget[1],
            this.gripTarget2[0],
            this.gripTarget2[1]
          );
        } else {
          part.deformedPositions.set(part.basePositions);
          applyRigidGripOffsetInPlace(
            part.deformedPositions,
            this.gripTarget[0] - gx,
            this.gripTarget[1] - gy
          );
        }
      } else if (part.gripMode === 'rigid' || part.gripMode === 'pendulum') {
        sampleGridInto(part.grid, gx, gy, this.gripSelf);
        applyRigidGripOffsetInPlace(
          part.deformedPositions,
          this.gripTarget[0] - this.gripSelf[0],
          this.gripTarget[1] - this.gripSelf[1]
        );
      } else {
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
      part.bufferDirty = true;
    }
  }

  private deformPart(part: LoadedPart, p: ParamValues, anchors: UnifiedRigAnchors): void {
    const role = part.role;
    const base = part.basePositions;
    const dst = part.deformedPositions;
    const uvs = part.uvs;
    const b = part.meta.bounds;

    this.skullRole = role;
    const ax = this.skull.active ? 0 : this.fAx;
    const axParallax = ax * this.fHead9AxisParallaxScale;
    const ay = this.fAy;
    const bx = this.fBx;
    const bzRad = this.fBzRad;
    const breath = this.fBreath;
    const openL = this.fOpenL;
    const openR = this.fOpenR;
    const smileL = this.fSmileL;
    const smileR = this.fSmileR;
    const starry = this.fStarry;
    const mouthOpen = this.fMouthOpen;
    const mouthForm = this.fMouthForm;
    const mouthFunnel = this.fMouthFunnel;
    const mouthPucker = this.fMouthPucker;
    const mouthX = this.fMouthX;
    const mouthPress = this.fMouthPress;
    const mouthShrug = this.fMouthShrug;
    const mouthUpperUp = this.fMouthUpperUp;
    const mouthLowerDown = this.fMouthLowerDown;
    const mouthPx = this.mouthProfile.pxScale;
    const noseSneer = this.fNoseSneer;
    const cheekPuff = this.fCheekPuff;
    const timeSec = this.fTimeSec;

    let opacity = part.meta.opacity;
    let ledGlow = 0;
    let cheekBlush = 0;
    let sparkleBoost = 0;

    const isLeftPart = part.sideSign >= 0;
    const eyeBallX = isLeftPart ? this.fEyeGazeLX : this.fEyeGazeRX;
    const eyeBallY = isLeftPart ? this.fEyeGazeLY : this.fEyeGazeRY;
    // With bent lashes a blink closes the eye by itself: only a smile swaps in the closed layer.
    const lid = this.fLashBend ? (isLeftPart ? this.lidEdgesL : this.lidEdgesR) : null;
    const lashBends = lid !== null;
    const eyeClosedF = lashBends
      ? (isLeftPart ? this.fSmileClosedL : this.fSmileClosedR)
      : (isLeftPart ? this.fClosedFactorL : this.fClosedFactorR);
    const frame = this.expression;
    const mouthLayer = isExpressionMouthRole(role);
    const lidLayer = isExpressionLidRole(role, lashBends);
    const isFallbackTongue =
      !this.fHasVisibleDedicatedTongueOut &&
      (role === PartRole.MOUTH_TONGUE ||
        (role === PartRole.MOUTH_CAVITY &&
          part.meta.role === undefined &&
          isCavityTonguePartId(part.meta.id)));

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
      // A bent upper lash is the shut eye; the lower lash still fades as the lids meet.
      const bentUpper = lashBends && role === PartRole.EYE_LASHES_UPPER;
      const closedF =
        lashBends && role === PartRole.EYE_LASHES_LOWER
          ? (isLeftPart ? this.fClosedFactorL : this.fClosedFactorR)
          : eyeClosedF;
      const closeFade = eyeOpenVal < 0.16 && !bentUpper ? Math.max(0, (eyeOpenVal - 0.04) / 0.12) : 1;
      opacity *= Math.max(0, 1 - closedF * 1.15) * closeFade;
    } else if (role === PartRole.EYE_STARRY) {
      const eyeOpenVal = isLeftPart ? openL : openR;
      opacity = computeStarryEyeOpacity(part.meta.opacity, starry, eyeClosedF, eyeOpenVal);
    } else if (role === PartRole.EYE_CREASE) {
      opacity *= Math.max(0.28, 1 - eyeClosedF * 0.7);
    }

    if (role === PartRole.MOUTH_CLOSED) {
      opacity *= this.fClosedMouthAlpha;
    } else if (role === PartRole.MOUTH_POUT) {
      opacity *= this.fOpenAlpha * this.fPoutDrive;
    } else if (role === PartRole.MOUTH_CAVITY) {
      if (part.meta.role === undefined && isCavityTonguePartId(part.meta.id)) {
        opacity = computeInnerTongueOpacity(
          part.meta.opacity * computeMouthPressOpacityScale(mouthPress),
          this.fOpenAlpha,
          this.fPoutBlend,
          this.fMouthTongueOut,
          this.fHasVisibleDedicatedTongueOut,
          Boolean(part.meta.clipBy),
          this.fHasDrawnMouthCavity,
          this.fAllowClosedBlep
        );
      } else {
        const pressAlpha =
          part.meta.role === undefined && part.meta.id.startsWith('mouth_lip_open')
            ? 1
            : computeMouthPressOpacityScale(mouthPress);
        opacity *= this.fOpenAlpha * (1 - this.fPoutBlend) * pressAlpha;
      }
    } else if (role === PartRole.MOUTH_TONGUE) {
      opacity = computeInnerTongueOpacity(
        part.meta.opacity * computeMouthPressOpacityScale(mouthPress),
        this.fOpenAlpha,
        this.fPoutBlend,
        this.fMouthTongueOut,
        this.fHasVisibleDedicatedTongueOut,
        Boolean(part.meta.clipBy),
        this.fHasDrawnMouthCavity,
        this.fAllowClosedBlep
      );
    } else if (role === PartRole.MOUTH_TONGUE_OUT) {
      opacity = computeTongueOutPartOpacity(
        part.meta.opacity,
        this.fMouthTongueOut,
        this.fOpenAlpha,
        this.fAllowClosedBlep
      );
    } else if (role === PartRole.MOUTH_TEETH) {
      opacity *=
        this.fOpenAlpha *
        (1 - this.fPoutBlend) *
        computeMouthTeethOpacityFactor(mouthPucker, mouthFunnel, mouthPress, mouthUpperUp);
    } else if (role === PartRole.MOUTH_GENERIC) {
      opacity *= Math.max(0.15, this.fOpenAlpha) * computeMouthPressOpacityScale(mouthPress);
    }

    // Declarative emissive overlay parts crossfade smoothly with ParamCatEarGlow;
    // otherwise legacy `PartRole.CAT_EAR` triggers LED glow (`PartRole.HEAD_FIN` stays untinted).
    if (part.isGlowOverlay) {
      const g = Math.max(0, p.ParamCatEarGlow);
      const shimmer = g > 0.12 ? 0.07 * Math.sin(timeSec * 3.1 + part.glowPhase) : 0;
      opacity *= Math.max(0, Math.min(1, g + shimmer * 0.5));
      ledGlow = Math.max(0, (g - 0.35) * 1.1 + shimmer);
    } else if (role === PartRole.CAT_EAR) {
      const hasPairedGlow = Boolean(this.partMap.get(`${part.meta.id}_glow`)?.isGlowOverlay);
      ledGlow =
        part.meta.ledGlow === false || hasPairedGlow
          ? 0
          : Math.max(0, (p.ParamCatEarGlow - 0.45) * 0.95);
    }
    if (role === PartRole.BUTTERFLY) {
      sparkleBoost = 0.25 + (smileL + smileR) * 0.2 + Math.abs(p.ParamCatEarBounce) * 0.35;
    }
    if (role === PartRole.FACE_BASE) {
      // Avoid double-stacking shader cheek blush on rigs that already provide dedicated blush_L/R parts
      const hasDedicatedBlush =
        this.partMap.has('blush_L') || this.partMap.has('blush_R') || this.hasDeclaredBlush;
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
      sparkleBoost = 0.7 + (smileL + smileR) * 0.35 + starry * 0.45;
    } else if (part.isIrisGlow) {
      sparkleBoost = 0.42 + (smileL + smileR) * 0.25 + starry * 0.35;
    } else if (part.isTailGlow) {
      sparkleBoost = 0.22 + Math.abs(p.ParamTailSway) * 0.25;
    }
    if (role === PartRole.NECK_SHADOW && !this.fCollarPinned) {
      opacity *= Math.max(0.35, Math.min(1.0, 0.72 - ay * 0.35));
    }
    if (part.meta.angleOpacity) {
      opacity *= evaluateAngleOpacity(
        part.meta.angleOpacity,
        p.ParamAngleX,
        p.ParamAngleY,
        this.fHead9AxisActive
      );
    }

    // 2-point rigid similarity grip inherits its target(s)' exact SkullSurface + head9Axis + body6Dof
    // transform in `applyGripBindings()`, so rest vertices pass through untouched without double-transform.
    if (part.gripMode === 'rigid' && part.meta.grip?.at2) {
      dst.set(base);
      part.liveOpacity = opacity;
      part.liveLedGlow = ledGlow;
      part.liveCheekBlush = cheekBlush;
      part.liveSparkleBoost = sparkleBoost;
      part.needsDeform = false;
      part.bufferDirty = true;
      part.lastMetaOpacity = part.meta.opacity;
      return;
    }

    const isPendulumGrip =
      part.gripMode === 'pendulum' ||
      (role === PartRole.PENDANT && part.gripMode !== 'rigid' && part.gripMode !== 'blend');

    const rootX = part.rootX;
    const rootY = part.rootY;
    const boxCx = b.x + b.w * 0.5;
    const boxCy = b.y + b.h * 0.5;
    const strandLag = part.hashPhase * 0.14;
    const pScale = part.meta.physicsScale ?? 1;
    const isTuft = part.meta.hairMode === 'tuft';
    const tailSpine = anchors.tailSpine;

    // Precompute unified shoulder/fin/headdress/hair parent anchors for zero-seam sub-parts
    // A held prop rides the arm its id names, else the arm on its side of the head.
    const isLeftArm =
      role === PartRole.PROP_HAND && part.sideSign === 0 ? rootX >= this.fHeadBase0X : part.sideSign >= 0;
    const propHandArm =
      role === PartRole.PROP_HAND && (isLeftArm ? anchors.hasArmL : anchors.hasArmR);
    const armShX = isLeftArm
      ? anchors.hasArmL ? anchors.armLRootX : rootX
      : anchors.hasArmR ? anchors.armRRootX : rootX;
    const armShY = isLeftArm
      ? anchors.hasArmL ? anchors.armLRootY : rootY
      : anchors.hasArmR ? anchors.armRRootY : rootY;
    const armTopY = isLeftArm
      ? anchors.hasArmL ? anchors.armLTopY : b.y
      : anchors.hasArmR ? anchors.armRTopY : b.y;
    const armH = isLeftArm
      ? anchors.hasArmL ? anchors.armLH : Math.max(1, b.h)
      : anchors.hasArmR ? anchors.armRH : Math.max(1, b.h);
    const armCenterX = isLeftArm
      ? anchors.hasArmL ? anchors.armLCenterX : boxCx
      : anchors.hasArmR ? anchors.armRCenterX : boxCx;

    const sideParentRootX = isLeftPart
      ? anchors.hasSideHairL ? anchors.sideHairLRootX : rootX
      : anchors.hasSideHairR ? anchors.sideHairRRootX : rootX;
    const sideParentRootY = isLeftPart
      ? anchors.hasSideHairL ? anchors.sideHairLRootY : rootY
      : anchors.hasSideHairR ? anchors.sideHairRRootY : rootY;
    const hasSideParent = isLeftPart ? anchors.hasSideHairL : anchors.hasSideHairR;
    const sideParentTopY = isLeftPart
      ? anchors.hasSideHairL ? anchors.sideHairLTopY : b.y
      : anchors.hasSideHairR ? anchors.sideHairRTopY : b.y;
    const sideParentH = isLeftPart
      ? anchors.hasSideHairL ? anchors.sideHairLH : Math.max(1, b.h)
      : anchors.hasSideHairR ? anchors.sideHairRH : Math.max(1, b.h);

    const finRootX =
      role === PartRole.HEAD_FIN
        ? isLeftPart
          ? anchors.hasHeadFinL ? anchors.headFinLRootX : rootX
          : anchors.hasHeadFinR ? anchors.headFinRRootX : rootX
        : rootX;
    const finRootY =
      role === PartRole.HEAD_FIN
        ? isLeftPart
          ? anchors.hasHeadFinL ? anchors.headFinLRootY : rootY
          : anchors.hasHeadFinR ? anchors.headFinRRootY : rootY
        : rootY;

    const useMultiTwin = isLeftPart ? anchors.hasMultiTwintailL : anchors.hasMultiTwintailR;
    const twinRootX = useMultiTwin
      ? (isLeftPart ? anchors.twintailLRootX : anchors.twintailRRootX)
      : rootX;
    const twinRootY = useMultiTwin
      ? (isLeftPart ? anchors.twintailLRootY : anchors.twintailRRootY)
      : rootY;
    const twinLen = Math.max(
      1,
      (useMultiTwin
        ? (isLeftPart ? anchors.twintailLBottomY : anchors.twintailRBottomY)
        : b.y + b.h) - twinRootY
    );

    const hdRootX = !part.isBowHead && anchors.hasHeaddressBase ? anchors.headdressRootX : rootX;
    const hdRootY = !part.isBowHead && anchors.hasHeaddressBase ? anchors.headdressRootY : rootY;

    const bustSoft = this.fBustActive && part.bustMode === BustMode.SOFT;
    let bustRigidDx = 0;
    let bustRigidDy = 0;
    if (this.fBustActive && part.bustMode === BustMode.RIGID) {
      this.applyBustFieldInPlace(part.bustAnchorX, part.bustAnchorY);
      bustRigidDx = (this.tmpX - part.bustAnchorX) * 0.8;
      bustRigidDy = (this.tmpY - part.bustAnchorY) * 0.8;
    }

    const h9Group =
      this.fHead9AxisActive && part.head9AxisGroupIndex >= 0
        ? this.head9AxisGroups[part.head9AxisGroupIndex]
        : null;
    const h9GroupActive = h9Group !== null && h9Group.active;
    const h9PartActive =
      this.fHead9AxisActive &&
      part.head9AxisPartGrid !== null &&
      interpolateHead9AxisGridInto(
        part.head9AxisPartGrid,
        this.fAx,
        this.fAy,
        this.h9PartDx,
        this.h9PartDy
      );
    const hasH9Warp = h9GroupActive || h9PartActive;

    // Hoist per-part invariant kinematics and trig out of the per-vertex deformation loop
    let partRotCos = 1;
    let partRotSin = 0;
    let partScaleX = 1;
    let partScaleY = 1;
    let partShiftX = 0;
    let partShiftY = 0;
    let partPivotX = rootX;
    let partPivotY = rootY;
    let partRotCosAlt = 1;
    let partRotSinAlt = 0;
    if (isPendulumGrip) {
      const delta = part.pendantTargetIsHead
        ? p.ParamHairSide2 - p.ParamHairSide1
        : p.ParamRibbonSway - p.ParamSkirtSway;
      const theta = evalPendantSwingAngle(delta, pScale);
      partRotCos = Math.cos(theta);
      partRotSin = Math.sin(theta);
      if (part.meta.grip) {
        partPivotX = part.meta.grip.at[0];
        partPivotY = part.meta.grip.at[1];
      }
    } else if (role === PartRole.ARM_LIMB || propHandArm) {
      const armParam = isLeftArm ? p.ParamArmL : p.ParamArmR;
      const armSideSign = isLeftArm ? 1 : -1;
      const armSway1 = isLeftArm ? p.ParamArmLSway1 : p.ParamArmRSway1;
      const armSway2 = isLeftArm ? p.ParamArmLSway2 : p.ParamArmRSway2;
      this.evalBodyPointInPlace(armShX, armShY, 1.0, true);
      const liveShX = this.tmpX;
      const liveShY = this.tmpY;
      const shUwRaw = (this.fBodyPivotY - armShY) / this.fUpperSpan;
      const shUw = shUwRaw < 0 ? 0 : shUwRaw > 1.05 ? 1.05 : shUwRaw;
      const shRollW = 0.32 + 0.68 * shUw;
      const shRoll = bzRad * 0.52 * (shRollW < 1 ? shRollW : 1) * (this.poseSpan ? BODY_ROLL_SWING : 1);
      if (part.isHangingSleeve) {
        const upperWorldAngle = resolveUpperArmWorldAngle(
          shRoll,
          armParam,
          armSideSign,
          breath,
          armSway1,
          pScale
        );
        const elbowRestY = armTopY + Math.max(1, armH) * 0.46;
        prepareHangingSleeveFrameInto(
          b,
          armShX,
          armShY,
          upperWorldAngle - shRoll,
          shRoll,
          liveShX,
          liveShY,
          armSway1 * 0.55 + p.ParamSkirtSway * 0.45,
          armSway2 * 0.55 + p.ParamRibbonSway * 0.45,
          armParam,
          armSideSign,
          breath,
          timeSec,
          pScale,
          this.sleeveFrame,
          elbowRestY
        );
      } else {
        prepareArticulatedArmFrameInto(
          armShX,
          armShY,
          armTopY,
          armH,
          armCenterX,
          liveShX,
          liveShY,
          shRoll,
          armParam,
          armSideSign,
          breath,
          armSway1,
          armSway2,
          propHandArm ? (isLeftArm ? anchors.armLPScale : anchors.armRPScale) : pScale,
          this.armFrame
        );
      }
    } else if (role === PartRole.BUTTERFLY) {
      const sideSign = isLeftPart ? 1 : -1;
      const flutter = ((smileL + smileR) * 0.5 * 0.1 + p.ParamCatEarBounce * 0.19) * sideSign;
      partRotCos = Math.cos(flutter);
      partRotSin = Math.sin(flutter);
      partScaleX = 1 + p.ParamCatEarBounce * 0.06;
      partScaleY = 1 + Math.abs(p.ParamCatEarBounce) * 0.04;
    } else if (role === PartRole.AHOGE) {
      const ahogeRad = p.ParamAhoge * 0.36 * pScale;
      partRotCos = Math.cos(ahogeRad);
      partRotSin = Math.sin(ahogeRad);
      partScaleY = 1 + p.ParamCatEarBounce * 0.085 * pScale;
    } else if (role === PartRole.PROP_HEAD) {
      const headPropRad = p.ParamAhoge * 0.045;
      partRotCos = Math.cos(headPropRad);
      partRotSin = Math.sin(headPropRad);
      partShiftY = -p.ParamCatEarBounce * 5.2;
    } else if (role === PartRole.PROP_SHOULDER) {
      const tilt = Math.sin(timeSec * 1.6 + part.hashPhase * 2.6) * 0.024 * (part.sideSign || 1);
      partRotCos = Math.cos(tilt);
      partRotSin = Math.sin(tilt);
      partShiftY = Math.sin(timeSec * 2.0 + part.hashPhase * 3.1) * 2.2 - this.fBreath * 2.4;
    } else if (role === PartRole.PROP_FLOAT) {
      const bob = Math.sin(timeSec * 2.4 + part.hashPhase * 4.2) * 5.2;
      const drift = Math.cos(timeSec * 1.6 + part.hashPhase * 2.8) * 2.4;
      const tilt = Math.sin(timeSec * 1.9 + part.hashPhase * 3.5) * 0.042 + (this.fAzRad * 0.25);
      partRotCos = Math.cos(tilt);
      partRotSin = Math.sin(tilt);
      partShiftX = drift + this.fAx * 0.26;
      partShiftY = bob + this.fAy * 0.16;
    } else if (role === PartRole.STRAP) {
      const strapRad = -p.ParamRibbonSway * 0.05 * pScale;
      partRotCos = Math.cos(strapRad);
      partRotSin = Math.sin(strapRad);
    } else if (role === PartRole.HIP_POUCH) {
      const pouchRad = -(p.ParamSkirtSway * 0.03 + p.ParamRibbonSway * 0.04);
      partRotCos = Math.cos(pouchRad);
      partRotSin = Math.sin(pouchRad);
    } else if (role === PartRole.WAIST_RIBBON) {
      const waistRad = -(p.ParamSkirtSway * 0.03 + p.ParamRibbonSway * 0.05) * pScale;
      partRotCos = Math.cos(waistRad);
      partRotSin = Math.sin(waistRad);
    } else if (role === PartRole.RIBBON) {
      const ribbonRad = -p.ParamRibbonSway * 0.06 * pScale;
      partRotCos = Math.cos(ribbonRad);
      partRotSin = Math.sin(ribbonRad);
    } else if (role === PartRole.MAID_HEADDRESS) {
      if (part.isBowHead) {
        // A centered bow (sideSign 0) splits its wings at u = 0.5: Alt holds the left wing.
        const bowRad = p.ParamCatEarBounce * 0.08 * (part.sideSign !== 0 ? part.sideSign : 1);
        partRotCos = Math.cos(bowRad);
        partRotSin = Math.sin(bowRad);
        if (part.sideSign === 0) {
          const bowRadL = p.ParamCatEarBounce * 0.08 * -1;
          partRotCosAlt = Math.cos(bowRadL);
          partRotSinAlt = Math.sin(bowRadL);
        }
      } else {
        const hdRad = p.ParamCatEarBounce * 0.025;
        partRotCos = Math.cos(hdRad);
        partRotSin = Math.sin(hdRad);
      }
    } else if (role === PartRole.EYE_STARRY) {
      partScaleX = 0.62 + 0.08 * Math.sin(timeSec * 5.2 + (isLeftPart ? 0.8 : 0));
      const starRot = Math.sin(timeSec * 2.4 + (isLeftPart ? 0.5 : 0)) * 0.07;
      partRotCos = Math.cos(starRot);
      partRotSin = Math.sin(starRot);
    } else if (role === PartRole.BROW) {
      const browAngle = isLeftPart ? p.ParamBrowLAngle : p.ParamBrowRAngle;
      const angleRad = browAngle * 0.22 * (isLeftPart ? -1 : 1);
      partRotCos = Math.cos(angleRad);
      partRotSin = Math.sin(angleRad);
    }

    // A headband ear is stiff: it moves as one piece with the hair it stands on, at
    // the crown just above its root, instead of shearing across the turning fringe.
    if (this.skull.active && role === PartRole.CAT_EAR) this.skull.anchorAt(finRootX, finRootY, CAT_EAR_SEAT);
    this.skullDepthOverride = part.meta.depth ?? NaN;
    try {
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

      if (isPendulumGrip) {
        if (partRotSin !== 0 || partRotCos !== 1) {
          this.rotate2DCosSinInPlace(x, y, partPivotX, partPivotY, partRotCos, partRotSin);
          x = this.tmpX;
          y = this.tmpY;
        }
      } else if (frame && mouthLayer) {
        deformExpressionMouthPoint(
          this.expressionPoint,
          frame,
          role,
          x,
          y,
          u,
          v,
          b.h,
          mouthOpen,
          mouthForm,
          mouthFunnel,
          mouthPucker,
          mouthX,
          mouthPress,
          this.fMouthScaleX,
          this.fMouthScaleY,
          this.fMouthShiftX,
          this.fMouthTongueOut,
          isFallbackTongue
        );
        this.applyHeadTransformInPlace(this.expressionPoint[0], this.expressionPoint[1], 0.76, 0.70, 0.05, true);
        x = this.tmpX;
        y = this.tmpY;
      } else if (frame && lidLayer) {
        deformExpressionLidPoint(
          this.expressionPoint,
          frame,
          role,
          isLeftPart,
          x,
          y,
          u,
          isLeftPart ? openL : openR,
          isLeftPart ? smileL : smileR,
          axParallax,
          anchors.eyeBlinkScale,
          p.ParamLashWiggle
        );
        this.applyHeadTransformInPlace(this.expressionPoint[0], this.expressionPoint[1], 0.73, 0.69, 0.05, true);
        x = this.tmpX;
        y = this.tmpY;
      } else switch (role) {
        case PartRole.BODY_INNER: {
          if (by0 < this.fNeckCollarY) {
            this.applyNeckDeformInPlace(x, y);
            x = this.tmpX;
            y = this.tmpY;
            if (this.neckJoin) {
              const outer = Math.min(1, Math.abs(this.fAzRad)*4) * Math.max(0, Math.min(1, (Math.abs(bx0-this.fNeckBase0X)/this.poseSpan-0.65)/1.15));
              this.evalBodyPointInPlace(bx0, by0, 1, true);
              x += (this.tmpX-x)*outer;
              y += (this.tmpY-y)*outer;
            }
          } else {
            const chestBell = Math.sin(
              Math.min(1, Math.max(0, (by0 - this.fChestTopY) / 240)) * Math.PI
            );
            x += (u - 0.5) * chestBell * breath * 4.8;
            this.evalBodyPointInPlace(x, y, 1.0, true);
            x = this.tmpX;
            y = this.tmpY;
          }
          break;
        }
        case PartRole.BODY_GENERIC: {
          if (part.isNeckSubPart && by0 < this.fNeckCollarY) {
            this.applyNeckDeformInPlace(x, y);
            x = this.tmpX;
            y = this.tmpY;
          } else {
            const chestBell = Math.sin(Math.min(1, Math.max(0, v)) * Math.PI);
            x += (u - 0.5) * chestBell * breath * 3.8;
            this.evalBodyPointInPlace(x, y, 1.0, true);
            x = this.tmpX;
            y = this.tmpY;
          }
          break;
        }
        case PartRole.JACKET_TORSO: {
          const lapelSpread =
            (u - 0.5) * (breath * 7.8 + Math.abs(bx) * 3.5) * (0.35 + v * 0.65);
          const hemFloat = p.ParamSkirtSway * 7.0 * v * Math.sqrt(v);
          x += lapelSpread + hemFloat;
          this.evalBodyPointInPlace(x, y, 1.1, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.SKIRT_PLEATED: {
          const su = anchors.hasSkirtBounds
            ? Math.max(0, Math.min(1, (bx0 - anchors.skirtX) / anchors.skirtW))
            : u;
          const sv = anchors.hasSkirtBounds
            ? Math.max(0, Math.min(1, (by0 - anchors.skirtY) / anchors.skirtH))
            : v;
          const opts = this.skirtLayerOpts;
          opts.isBackLayer = false;
          opts.isSkirtPanel = false;
          opts.isSkirtRibbon = false;
          opts.strandLag = 0;
          opts.physicsScale = pScale;
          opts.localV = v;
          evalSkirtClothDeltaInto(su, sv, this.skirtClothFrame, opts, this.warpOut);
          x += this.warpOut[0];
          y += this.warpOut[1];
          this.evalBodyPointInPlace(x, y, 1.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.CLOTH_SWAY: {
          // Ride the unified non-clamped multi-wave cloth field across all skirt tiers so
          // overskirts, petticoats, aprons, lace trim, and floor trains flow together without sliding.
          if (anchors.hasSkirtBounds) {
            const su = Math.max(0, Math.min(1, (bx0 - anchors.skirtX) / anchors.skirtW));
            const sv = Math.max(0, Math.min(1, (by0 - anchors.skirtY) / anchors.skirtH));
            const opts = this.skirtLayerOpts;
            opts.isBackLayer = part.isBackLayer;
            opts.isSkirtPanel = part.isSkirtPanel;
            opts.isSkirtRibbon = part.isSkirtRibbon;
            opts.strandLag = strandLag;
            opts.physicsScale = pScale;
            opts.localV = v;
            evalSkirtClothDeltaInto(su, sv, this.skirtClothFrame, opts, this.warpOut);
            x += this.warpOut[0];
            y += this.warpOut[1];
          } else {
            const midW = Math.sin(v * Math.PI * 0.85);
            const tipPow = v * Math.sqrt(v);
            x +=
              (p.ParamSkirtSway * (18 * midW + 26 * tipPow) + p.ParamRibbonSway * 8 * tipPow) *
              pScale;
            y -= Math.abs(p.ParamSkirtSway) * 5.2 * tipPow * pScale;
          }
          const depthScale = part.isBackLayer ? 0.94 : 1.05;
          this.evalBodyPointInPlace(x, y, depthScale, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.STRAP: {
          const isLeft = part.sideSign >= 0;
          const tipPow = Math.pow(v, 1.55);
          x += (p.ParamRibbonSway * 22 * tipPow + (isLeft ? 1 : -1) * breath * 2.2 * tipPow) * pScale;
          y -= Math.abs(p.ParamRibbonSway) * 4.5 * tipPow * pScale;
          // Negative angle rotates downward-hanging tips (dy > 0) toward +X in +Y-down canvas space.
          this.rotate2DCosSinInPlace(x, y, rootX, rootY, partRotCos, partRotSin);
          this.evalBodyPointInPlace(this.tmpX, this.tmpY, 1.14, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.HIP_POUCH: {
          const pouchWeight = Math.min(1, v / 0.42);
          const ribbonExtra = Math.pow(Math.max(0, (v - 0.32) / 0.68), 1.45);
          x += p.ParamSkirtSway * 14 * pouchWeight + p.ParamRibbonSway * 32 * ribbonExtra;
          y -= Math.abs(p.ParamRibbonSway) * 5.5 * ribbonExtra;
          this.rotate2DCosSinInPlace(x, y, rootX, rootY, partRotCos, partRotSin);
          this.evalBodyPointInPlace(this.tmpX, this.tmpY, 1.12, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.WAIST_RIBBON: {
          const midW = Math.sin(v * Math.PI * 0.85);
          const tipPow = Math.pow(Math.max(0, (v - 0.16) / 0.84), 1.45);
          x +=
            (p.ParamSkirtSway * 16 * midW +
              p.ParamRibbonSway * 38 * tipPow +
              (u - 0.5) * 3.0 * breath * tipPow) *
            pScale *
            (1 + strandLag * 0.25);
          y -= Math.abs(p.ParamRibbonSway) * 7.5 * tipPow * pScale;
          this.rotate2DCosSinInPlace(x, y, rootX, rootY, partRotCos, partRotSin);
          this.evalBodyPointInPlace(this.tmpX, this.tmpY, 1.09, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.RIBBON: {
          const tipPow = Math.pow(v, 1.35);
          x +=
            (Math.sin(v * Math.PI) * p.ParamSkirtSway * 10 + p.ParamRibbonSway * 34 * tipPow) *
            pScale *
            (1 + strandLag * 0.25);
          y -= Math.abs(p.ParamRibbonSway) * 6.5 * tipPow * pScale;
          this.rotate2DCosSinInPlace(x, y, rootX, rootY, partRotCos, partRotSin);
          this.evalBodyPointInPlace(this.tmpX, this.tmpY, 0.96, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.TAIL: {
          if (tailSpine.bilateral) {
            // Bilateral / wrap-around tail anchored at an interior sacrum root behind the pelvis:
            // keep the core attachment zone welded (0px slip), and bend outward radially toward both tips.
            const dx = x - tailSpine.rootX;
            const dy = y - tailSpine.rootY;
            const r = Math.hypot(dx, dy);
            const rNorm = r / tailSpine.maxRadius;
            const s = Math.max(0, Math.min(1, (rNorm - 0.16) / 0.84));
            const sTip = s * s;
            const invR = r > 1e-4 ? 1 / r : 0;
            const ux = dx * invR;
            const uy = dy * invR;
            const travel = this.fTailTravelActive
              ? Math.sin(s * Math.PI * 1.4 - timeSec * 2.1) *
                (2.2 + Math.abs(p.ParamTailSway) * 4.5) *
                sTip
              : 0;
            const tipWhip = ((-p.ParamTailSway * 16 + bx * 4.5) * sTip + travel) * pScale;
            x += -uy * tipWhip;
            y += ux * tipWhip - (breath - 0.5) * 3.2 * s * pScale;
            const rotAngle =
              (-p.ParamTailSway * 0.13 + bx * 0.04) * pScale * (0.35 * s + 0.65 * sTip);
            this.rotate2DInPlace(x, y, tailSpine.rootX, tailSpine.rootY, rotAngle);
            this.evalBodyPointInPlace(this.tmpX, this.tmpY, 0.98, true);
            x = this.tmpX;
            y = this.tmpY;
            break;
          }
          // Continuous 3-stage S-wave along the shared tail spine across base/mid_1/mid_2/fin_L/fin_R/glow
          // (exact continuity at every overlapping pixel — zero seam, zero glow drift!)
          const proj =
            (x - tailSpine.rootX) * tailSpine.dirX + (y - tailSpine.rootY) * tailSpine.dirY;
          const s = Math.max(0, Math.min(1, proj / tailSpine.maxProj));
          const wave1 = Math.sin(s * Math.PI * 1.15);
          const sTip = Math.pow(s, 1.55);
          const travelingWave = this.fTailTravelActive
            ? Math.sin(s * Math.PI * 1.75 - timeSec * 2.1) *
              (2.6 + Math.abs(p.ParamTailSway) * 5.5) *
              s
            : 0;
          const amp1 = (p.ParamTailSway * 22 + bx * 8.0) * wave1;
          const amp2 = (p.ParamTailSway * 40 - bx * 10.0) * sTip;
          const dispPerp = amp1 + amp2 + travelingWave;
          const dispSpine = -Math.abs(p.ParamTailSway) * 6.5 * sTip + (breath - 0.5) * 3.5 * s;

          x += tailSpine.perpX * dispPerp + tailSpine.dirX * dispSpine;
          y += tailSpine.perpY * dispPerp + tailSpine.dirY * dispSpine;
          const rotBase = -p.ParamTailSway * 0.14 + bx * 0.06;
          this.rotate2DInPlace(
            x,
            y,
            tailSpine.rootX,
            tailSpine.rootY,
            rotBase * Math.min(1, s * 1.35)
          );
          this.evalBodyPointInPlace(this.tmpX, this.tmpY, 0.92, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.ARM_LIMB: {
          // Articulated 3-link human arm (shoulder -> elbow -> wrist) with torso-roll gravity
          // stabilization and 2-stage inertial forearm/wrist lag; hanging back-sleeves lock their
          // top cuff to the exact upper-arm world angle while draping vertically below the elbow.
          if (part.isHangingSleeve) {
            evalHangingSleeveFromFrameInto(bx0, by0, this.sleeveFrame, this.warpOut);
          } else {
            evalArticulatedArmFromFrameInto(bx0, by0, this.armFrame, this.warpOut);
          }
          x = this.warpOut[0];
          y = this.warpOut[1];
          break;
        }
        case PartRole.LOWER_BODY: {
          this.evalBodyPointInPlace(x, y, 0.98, false, 0);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.CHEST_ACCESSORY: {
          x += (u - 0.5) * breath * 2.8;
          const depthScale = part.isBackLayer ? 0.94 : 1.04;
          this.evalBodyPointInPlace(x, y, depthScale, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.NECK_SHADOW: {
          const jawY = this.fCollarPinned ? this.jawYAt(x) : NaN;
          if (jawY === jawY) {
            // The jaw's cast shadow on a collar-pinned neck: each column hangs from the
            // jaw point above it, so the shadow's edge stays parallel to the jawline as
            // the head turns and tilts, and the jaw never uncovers its top.
            const anchorY = jawY - 2;
            this.faceRestToLiveInPlace(x, anchorY);
            const below = y - anchorY;
            x = this.tmpX - below * this.fSinHeadRoll;
            y = this.tmpY + below * this.fCosHeadRoll;
            break;
          }
          const topY = b.y;
          this.faceRestToLiveInPlace(x, topY);
          const fx = this.tmpX;
          const fy = this.tmpY;
          this.applyNeckDeformInPlace(x, topY);
          const gx = fx - this.tmpX;
          const gy = fy - this.tmpY;
          this.applyNeckDeformInPlace(x, y);
          const tv = v < 0 ? 0 : v > 1 ? 1 : v;
          const w = 1 - tv * tv * (3 - 2 * tv);
          x = this.tmpX + gx * w;
          y = this.tmpY + gy * w;
          break;
        }
        case PartRole.TWINTAIL: {
          const sideSign = isLeftPart ? 1 : -1;
          const gv = useMultiTwin ? Math.max(0, Math.min(1, (by0 - twinRootY) / twinLen)) : v;
          const midW = Math.sin(gv * Math.PI * 0.9);
          const tipW = Math.pow(gv, 1.65);
          const asym = (isLeftPart ? 1.06 : 0.94) * (1 + strandLag * 0.25);
          const sway1 = (p.ParamHairBack1 * 22 + p.ParamHairSide1 * 10) * asym * pScale;
          const sway2 = (p.ParamHairBack2 * 48 + p.ParamHairSide2 * 18) * asym * pScale;
          const outwardBreath =
            sideSign * (breath * 5.5 + Math.abs(p.ParamHairBack2) * 8.0) * tipW * pScale;
          x += sway1 * midW + sway2 * tipW + outwardBreath;
          y -= Math.abs(sway2) * 0.14 * tipW;
          this.rotate2DInPlace(x, y, twinRootX, twinRootY, -p.ParamHairBack1 * 0.11 * pScale);
          const parallaxX = -0.34 + axParallax * sideSign * 0.08 + part.hashPhase * 0.03;
          this.applyHeadTransformInPlace(this.tmpX, this.tmpY, parallaxX, -0.22, 0.045);
          this.relaxHairInPlace(by0, twinRootY, twinLen);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.BUTTERFLY: {
          x = rootX + (x - rootX) * partScaleX;
          y = rootY + (y - rootY) * partScaleY;
          this.rotate2DCosSinInPlace(x, y, rootX, rootY, partRotCos, partRotSin);
          this.applyHeadTransformInPlace(this.tmpX, this.tmpY, -0.22, 0.06, 0.05);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.BACK_HAIR_WARP: {
          if (pScale > 0) {
            evalCubicWarpDeltaInto(u, v, this.backHairWarpDx, this.backHairWarpDy, this.warpOut);
            x += this.warpOut[0] * pScale;
            y += this.warpOut[1] * pScale;
            if (this.skull.active) {
              const free = 1 - (1-this.skull.strandWeight(bx0, by0)) * Math.min(1, 4*(Math.abs(p.ParamHairBack1)+Math.abs(p.ParamHairBack2)));
              x = bx0 + (x - bx0) * free;
              y = by0 + (y - by0) * free;
            }
          }
          this.applyHairTransformInPlace(x, y, hairRootWeight(anchors.hairRoots, by0, v), -0.45, -0.32, 0.04);
          this.relaxHairInPlace(by0);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.HAIR_BACK_STRAND: {
          // Unified global vertical coordinate gv across hair_back_core + _upper + _lower + sheen!
          // Paired _upper/_lower strands share the exact same column phase -> zero horizontal tear!
          const gv = anchors.hasBackHairBounds
            ? Math.max(0, Math.min(1, (by0 - anchors.backHairTopY) / anchors.backHairH))
            : v;
          const midW = Math.sin(gv * Math.PI * 0.88);
          const tipW = Math.pow(gv, 1.6);
          const phaseScale = 1 + strandLag * 0.55;
          const sway1 = p.ParamHairBack1 * 18 * phaseScale * pScale;
          const sway2 = p.ParamHairBack2 * 36 * phaseScale * pScale;
          const sideSpread = ((bx0 - this.fHeadBase0X) / 220) * breath * 5.0 * tipW * pScale;
          x += sway1 * midW + sway2 * tipW + sideSpread;
          y -= Math.abs(sway2) * 0.15 * tipW;
          if (this.skull.active) {
            const free = 1 - (1-this.skull.strandWeight(bx0, by0)) * Math.min(1, 4*(Math.abs(p.ParamHairBack1)+Math.abs(p.ParamHairBack2)));
            x = bx0 + (x - bx0) * free;
            y = by0 + (y - by0) * free;
          }
          this.applyHairTransformInPlace(x, y, hairRootWeight(anchors.hairRoots, by0, gv), -0.45, -0.32, 0.04);
          this.relaxHairInPlace(by0);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.CAT_EAR:
        case PartRole.HEAD_FIN: {
          const sideSign = isLeftPart ? 1 : -1;
          const earScale = role === PartRole.HEAD_FIN
            ? (isLeftPart ? anchors.headFinLPScale : anchors.headFinRPScale)
            : 1;
          const perk =
            ((smileL + smileR) * 0.5 * 0.12 + p.ParamCatEarBounce * 0.17) * sideSign * earScale;
          const squash = 1 + p.ParamCatEarBounce * 0.055 * earScale;
          let flex = 1;
          if (role === PartRole.HEAD_FIN) {
            // Ear base at/below finRootY stays 100% pinned inside the skull (flex = 0);
            // above finRootY, cartilage flex grows smoothly outward toward the ear tip!
            if (by0 >= finRootY) {
              flex = 0;
            } else {
              const earSpan = isLeftPart ? anchors.headFinLSpan : anchors.headFinRSpan;
              const earS = Math.min(1, Math.hypot(bx0 - finRootX, finRootY - by0) / earSpan);
              const sBase = Math.max(0, (earS - 0.08) / 0.92);
              flex = 0.22 * sBase + 0.78 * Math.pow(sBase, 1.65);
            }
          } else if (this.skull.active) {
            flex = Math.max(0, Math.min(1, (finRootY - by0) / this.poseSpan));
          }
          y = finRootY + (y - finRootY) * (1 + (squash - 1) * flex);
          if (this.skull.active && role === PartRole.CAT_EAR) {
            // Pin the base, taper only the free tip of the receding ear.
            const near = -this.fAx * this.fHead9AxisParallaxScale * sideSign * flex;
            x += (x-finRootX)*near*0.14;
            y += (y-finRootY)*near*0.085;
          }
          this.rotate2DInPlace(x, y, finRootX, finRootY, perk * flex);
          x = finRootX + (this.tmpX - finRootX) * (1 + axParallax * sideSign * 0.09);
          y = this.tmpY;
          this.applyHeadTransformInPlace(x, y, -0.14, 0.1, 0.05);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.MAID_HEADDRESS: {
          const edgeFlex = Math.pow(Math.abs(u - 0.5) * 2, 1.4);
          if (part.isBowHead) {
            const leftWing = part.sideSign === 0 && u < 0.5;
            x = rootX + (x - rootX) * (1 + p.ParamCatEarBounce * 0.045);
            y += p.ParamCatEarBounce * 2.6 * edgeFlex;
            this.rotate2DCosSinInPlace(
              x,
              y,
              rootX,
              rootY,
              leftWing ? partRotCosAlt : partRotCos,
              leftWing ? partRotSinAlt : partRotSin
            );
          } else {
            y += p.ParamCatEarBounce * 2.0 * edgeFlex - breath * 1.0 * (1 - v);
            this.rotate2DCosSinInPlace(x, y, hdRootX, hdRootY, partRotCos, partRotSin);
          }
          this.applyHeadTransformInPlace(this.tmpX, this.tmpY, CROWN_DEPTH_X, CROWN_DEPTH_Y, CROWN_PERSPECTIVE);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EAR: {
          const sideSign = isLeftPart ? 1 : -1;
          x = rootX + (x - rootX) * Math.max(0.62, 1 - axParallax * sideSign * 0.2);
          this.applyHeadTransformInPlace(x, y, -0.32, -0.18, 0.04);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.FACE_BASE: {
          evalCubicWarpDeltaInto(u, v, this.faceWarpDx, this.faceWarpDy, this.warpOut);
          x += this.warpOut[0];
          y += this.warpOut[1];
          if (this.fJawActive) {
            this.applyJawMeshInPlace(bx0, by0, x, y);
            x = this.tmpX;
            y = this.tmpY;
          }
          const chinLock = 1 - Math.pow(Math.max(0, (v - 0.58) / 0.42), 1.5) * 0.68;
          this.applyHeadTransformInPlace(x, y, 0.42 * chinLock, 0.36 * chinLock, 0.055);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.FACE_EXTRA: {
          if (this.fJawActive) {
            this.applyJawMeshInPlace(bx0, by0, x, y);
            x = this.tmpX;
            y = this.tmpY;
            const fv = Math.max(0, Math.min(1, (by0 - this.fFaceBaseY) * this.fFaceBaseInvH));
            const chinLock = 1 - Math.pow(Math.max(0, (fv - 0.58) / 0.42), 1.5) * 0.68;
            this.applyHeadTransformInPlace(x, y, 0.45 * chinLock, 0.38 * chinLock, 0.05);
          } else {
            this.applyHeadTransformInPlace(x, y, 0.45, 0.38, 0.05);
          }
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.BLUSH: {
          x += (u - 0.5) * cheekPuff * 4.5;
          y -= noseSneer * 2.4;
          this.applyHeadTransformInPlace(x, y, 0.58, 0.52, 0.052);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.NOSE: {
          computeNoseSneerLocalInPlace(x, y, boxCx, boxCy, noseSneer, this.noseOut);
          this.applyHeadTransformInPlace(this.noseOut[0], this.noseOut[1], 0.88, 0.78, 0.04, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.GLASSES: {
          this.applyHeadTransformInPlace(x, y, 0.84, 0.76, 0.045, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EYE_SCLERA: {
          const open = isLeftPart ? openL : openR;
          const smile = isLeftPart ? smileL : smileR;
          const eyeCy = b.y + b.h * 0.58;
          const lidScaleY = 0.05 + Math.max(0.04, open) * 0.95;
          y = eyeCy + (y - eyeCy) * lidScaleY;
          if (smile > 0.01 && v > 0.50) {
            const arch = evalBezierPath1D(u, 0, 1.0, 1.0, 0);
            y -= smile * 4.2 * arch * ((v - 0.50) / 0.50);
          }
          const sideSign = isLeftPart ? 1 : -1;
          x = boxCx + (x - boxCx) * (1 - Math.max(0, -axParallax * sideSign) * 0.10);
          this.applyHeadTransformInPlace(x, y, 0.72, 0.68, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EYE_IRIS: {
          const eg = this.eyeGazeForSide(isLeftPart);
          const hasIndependentPupil = isLeftPart
            ? this.hasIndependentPupilsL
            : this.hasIndependentPupilsR;
          const open = isLeftPart ? openL : openR;
          const irisScaleY = eyeBallY >= 0 ? eg.irisUpY : eg.irisDownY;
          const jellyX = hasIndependentPupil ? 0.9 : 1.2;
          const jellyY = hasIndependentPupil ? 0.8 : 1.0;
          const gazeX =
            eyeBallX * eg.irisX * anchors.eyeGazeScaleX +
            p.ParamEyeJellyX * jellyX * Math.max(0.55, anchors.eyeGazeScaleX);
          const gazeY =
            -eyeBallY * irisScaleY * anchors.eyeGazeScaleY +
            p.ParamEyeJellyY * jellyY * Math.max(0.55, anchors.eyeGazeScaleY);
          const pupilScale = open > 1.02 ? 1 - (open - 1.02) * 0.20 : 1.0;
          const jellySquashX = hasIndependentPupil
            ? 1 + p.ParamEyeJellyX * 0.032 - p.ParamEyeJellyY * 0.024
            : 1 + p.ParamEyeJellyX * 0.038 - p.ParamEyeJellyY * 0.028;
          const jellySquashY = hasIndependentPupil
            ? 1 - p.ParamEyeJellyX * 0.024 + p.ParamEyeJellyY * 0.036
            : 1 - p.ParamEyeJellyX * 0.028 + p.ParamEyeJellyY * 0.042;
          x = boxCx + (x - boxCx) * pupilScale * jellySquashX + gazeX;
          y = boxCy + (y - boxCy) * pupilScale * jellySquashY + gazeY;
          const sideSign = isLeftPart ? 1 : -1;
          x = boxCx + (x - boxCx) * (1 - Math.max(0, -axParallax * sideSign) * 0.09);
          this.applyHeadTransformInPlace(x, y, 0.74, 0.69, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EYE_PUPIL: {
          const eg = this.eyeGazeForSide(isLeftPart);
          const open = isLeftPart ? openL : openR;
          const pupilScaleY = eyeBallY >= 0 ? eg.pupilUpY : eg.pupilDownY;
          const gazeX =
            eyeBallX * eg.pupilX * anchors.eyeGazeScaleX +
            p.ParamEyeJellyX * 1.5 * Math.max(0.55, anchors.eyeGazeScaleX);
          const gazeY =
            -eyeBallY * pupilScaleY * anchors.eyeGazeScaleY +
            p.ParamEyeJellyY * 1.25 * Math.max(0.55, anchors.eyeGazeScaleY);
          const blinkScale = open > 1.02 ? 1 - (open - 1.02) * 0.24 : 1.0;
          const gazeForeshortenX = 1 - Math.abs(eyeBallX) * 0.08;
          const gazeForeshortenY = 1 - Math.abs(eyeBallY) * 0.06;
          const jellySquashX = 1 + p.ParamEyeJellyX * 0.042 - p.ParamEyeJellyY * 0.030;
          const jellySquashY = 1 - p.ParamEyeJellyX * 0.030 + p.ParamEyeJellyY * 0.046;
          x = boxCx + (x - boxCx) * blinkScale * gazeForeshortenX * jellySquashX + gazeX;
          y = boxCy + (y - boxCy) * blinkScale * gazeForeshortenY * jellySquashY + gazeY;
          const sideSign = isLeftPart ? 1 : -1;
          x = boxCx + (x - boxCx) * (1 - Math.max(0, -axParallax * sideSign) * 0.09);
          this.applyHeadTransformInPlace(x, y, 0.74, 0.69, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EYE_HIGHLIGHT_MAIN: {
          const eg = this.eyeGazeForSide(isLeftPart);
          const open = isLeftPart ? openL : openR;
          const gazeX =
            eyeBallX * eg.highlightMainX * anchors.eyeGazeScaleX +
            p.ParamEyeJellyX * 3.6 * Math.max(0.55, anchors.eyeGazeScaleX);
          const gazeY =
            -eyeBallY * eg.highlightMainY * anchors.eyeGazeScaleY +
            p.ParamEyeJellyY * 3.0 * Math.max(0.55, anchors.eyeGazeScaleY);
          const blinkSquishY = 0.68 + Math.min(1, open) * 0.32;
          const blinkSpreadX = 1 + (1 - Math.min(1, open)) * 0.18;
          x = boxCx + (x - boxCx) * blinkSpreadX + gazeX;
          y = boxCy + (y - boxCy) * blinkSquishY + gazeY;
          const sideSign = isLeftPart ? 1 : -1;
          x = boxCx + (x - boxCx) * (1 - Math.max(0, -axParallax * sideSign) * 0.09);
          this.applyHeadTransformInPlace(x, y, 0.76, 0.70, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EYE_HIGHLIGHT_SUB: {
          const eg = this.eyeGazeForSide(isLeftPart);
          x +=
            eyeBallX * eg.highlightSubX * anchors.eyeGazeScaleX -
            p.ParamEyeJellyX * 1.8 * Math.max(0.55, anchors.eyeGazeScaleX);
          y +=
            -eyeBallY * eg.highlightSubY * anchors.eyeGazeScaleY +
            p.ParamEyeJellyY * 2.2 * Math.max(0.55, anchors.eyeGazeScaleY);
          const sideSign = isLeftPart ? 1 : -1;
          x = boxCx + (x - boxCx) * (1 - Math.max(0, -axParallax * sideSign) * 0.09);
          this.applyHeadTransformInPlace(x, y, 0.75, 0.70, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EYE_STARRY: {
          const hasIndependentPupil = isLeftPart
            ? this.hasIndependentPupilsL
            : this.hasIndependentPupilsR;
          const gazeX =
            eyeBallX *
              resolveStarryEyeGazeX(this.renderConfig.eyeGaze, hasIndependentPupil) *
              anchors.eyeGazeScaleX +
            p.ParamEyeJellyX * 3.0 * Math.max(0.55, anchors.eyeGazeScaleX);
          const gazeY =
            -eyeBallY *
              resolveStarryEyeGazeY(this.renderConfig.eyeGaze, hasIndependentPupil) *
              anchors.eyeGazeScaleY +
            p.ParamEyeJellyY * 2.6 * Math.max(0.55, anchors.eyeGazeScaleY);
          x = boxCx + (x - boxCx) * partScaleX;
          y = boxCy + (y - boxCy) * partScaleX;
          this.rotate2DCosSinInPlace(x, y, boxCx, boxCy, partRotCos, partRotSin);
          x = this.tmpX + gazeX;
          y = this.tmpY + gazeY;
          const sideSign = isLeftPart ? 1 : -1;
          x = boxCx + (x - boxCx) * (1 - Math.max(0, -axParallax * sideSign) * 0.09);
          this.applyHeadTransformInPlace(x, y, 0.76, 0.70, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EYE_LASHES_UPPER: {
          const open = isLeftPart ? openL : openR;
          const smile = isLeftPart ? smileL : smileR;
          const closeAmt = Math.max(0, 1 - open);
          const wideAmt = Math.max(0, open - 1);
          const lid0 = lid ? this.lidYAt(lid, x) : NaN;
          if (lid && lid0 === lid0) {
            // Ride the eye white's top edge as EYE_SCLERA squashes it, column by column, so
            // the lash's arc flattens into the shut lid; the band thins as it closes, and the
            // strands hanging below the lid shorten most.
            const sc = lid.part.meta.bounds;
            const eyeCy = sc.y + sc.h * 0.58;
            const lidScaleY = 0.05 + Math.max(0.04, open) * 0.95;
            // Past the white's corners the lid does not move: the wing stays as drawn.
            const reach = Math.max(0, 1 - this.lidOutside(lid, x) / 10);
            const c = Math.min(1, closeAmt) * reach;
            const thin = y < lid0 ? 1 - 0.4 * c : 1 - 0.62 * c;
            // Near shut, reach on down over what is left of the white, so none shows under it.
            const whiteLeft = (this.lidYAt(lid, x, true) - lid0) * lidScaleY;
            const cover = whiteLeft * smoothstep01(0.6, 1, c);
            y = lid0 + ((lid0 - eyeCy) * (lidScaleY - 1) + cover) * reach + (y - lid0) * thin;
          } else {
            const dropCurve = evalBezierPath1D(u, 0.55, 1.12, 1.12, 0.55);
            y += (closeAmt * 18.0 * dropCurve - wideAmt * 4.5 * dropCurve) * anchors.eyeBlinkScale;
          }
          if (smile > 0.01) {
            const smileArc = evalBezierPath1D(u, 0.15, -0.45, -0.45, 0.15);
            y += smile * 3.2 * smileArc;
          }
          const wingWeight = isLeftPart ? Math.pow(u, 2.2) : Math.pow(1 - u, 2.2);
          y += p.ParamLashWiggle * 3.0 * wingWeight;
          x += p.ParamLashWiggle * 1.1 * wingWeight * (isLeftPart ? 1 : -1);
          const sideSign = isLeftPart ? 1 : -1;
          x = boxCx + (x - boxCx) * (1 - Math.max(0, -axParallax * sideSign) * 0.10);
          this.applyHeadTransformInPlace(x, y, 0.73, 0.69, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EYE_LASHES_LOWER: {
          const smile = isLeftPart ? smileL : smileR;
          const arch = evalBezierPath1D(u, 0.1, 1.0, 1.0, 0.1);
          const bot0 = lid ? this.lidYAt(lid, x, true) : NaN;
          if (lid && bot0 === bot0) {
            // Move with the eye white's bottom edge exactly as EYE_SCLERA squashes and lifts
            // it, so no band of skin opens between the white and the lower lid when the eye
            // narrows or smiles.
            const open = isLeftPart ? openL : openR;
            const sc = lid.part.meta.bounds;
            const eyeCy = sc.y + sc.h * 0.58;
            const lidScaleY = 0.05 + Math.max(0.04, open) * 0.95;
            let dy = (bot0 - eyeCy) * (lidScaleY - 1);
            const vs = (bot0 - sc.y) / sc.h;
            if (smile > 0.01 && vs > 0.5) {
              const us = Math.max(0, Math.min(1, (x - sc.x) / sc.w));
              dy -= smile * 4.2 * evalBezierPath1D(us, 0, 1.0, 1.0, 0) * ((vs - 0.5) / 0.5);
            }
            const reach = Math.max(0, 1 - this.lidOutside(lid, x) / 10);
            y += dy * reach - smile * 4.2 * arch * (1 - reach);
          } else {
            y -= smile * 4.2 * arch;
          }
          const sideSign = isLeftPart ? 1 : -1;
          x = boxCx + (x - boxCx) * (1 - Math.max(0, -axParallax * sideSign) * 0.10);
          this.applyHeadTransformInPlace(x, y, 0.72, 0.68, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EYE_CREASE: {
          const open = isLeftPart ? openL : openR;
          const smile = isLeftPart ? smileL : smileR;
          const closeAmt = Math.max(0, 1 - open);
          const wideAmt = Math.max(0, open - 1);
          const curve = evalBezierPath1D(u, 0.5, 1.08, 1.08, 0.5);
          y += (closeAmt * 11.0 * curve - wideAmt * 5.0 * curve) * anchors.eyeBlinkScale - smile * 1.8 * curve;
          const sideSign = isLeftPart ? 1 : -1;
          x = boxCx + (x - boxCx) * (1 - Math.max(0, -axParallax * sideSign) * 0.10);
          this.applyHeadTransformInPlace(x, y, 0.74, 0.70, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EYE_CLOSED: {
          const smile = isLeftPart ? smileL : smileR;
          const arch = evalBezierPath1D(u, 0.1, 1.1, 1.1, 0.1);
          y += (0.55 - smile) * 6.0 * arch;
          const sideSign = isLeftPart ? 1 : -1;
          x = boxCx + (x - boxCx) * (1 - Math.max(0, -axParallax * sideSign) * 0.10);
          this.applyHeadTransformInPlace(x, y, 0.73, 0.69, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.EYE_GENERIC: {
          const open = isLeftPart ? openL : openR;
          const lidScaleY = 0.25 + Math.max(0.05, open) * 0.75;
          y = boxCy + (y - boxCy) * lidScaleY;
          const sideSign = isLeftPart ? 1 : -1;
          x = boxCx + (x - boxCx) * (1 - Math.max(0, -axParallax * sideSign) * 0.10);
          this.applyHeadTransformInPlace(x, y, 0.73, 0.69, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.BROW: {
          const browY = isLeftPart ? p.ParamBrowLY : p.ParamBrowRY;
          const browForm = isLeftPart ? p.ParamBrowLForm : p.ParamBrowRForm;
          const archCurve = evalBezierPath1D(u, -0.3, 1.0, 1.0, -0.3);
          y -= browForm * 3.8 * archCurve;
          this.rotate2DCosSinInPlace(x, y, boxCx, boxCy, partRotCos, partRotSin);
          x = this.tmpX;
          y = this.tmpY - browY * 10.5;
          this.applyHeadTransformInPlace(x, y, 0.76, 0.74, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.MOUTH_CLOSED: {
          const cornerCurve = evalBezierPath1D(u, 1.0, -0.15, -0.15, 1.0);
          const widthFactor = Math.max(
            0.45,
            0.92 +
              mouthForm * 0.22 -
              mouthPucker * 0.36 -
              mouthPress * 0.14 -
              mouthShrug * 0.10 +
              mouthUpperUp * 0.06
          );
          x = boxCx + (x - boxCx) * widthFactor + this.fMouthShiftX;
          if (mouthPress > 0) {
            y = boxCy + (y - boxCy) * (1 - mouthPress * 0.42);
          }
          y -= mouthForm * (5.0 * mouthPx) * cornerCurve * (1 - mouthPress * 0.35);
          y -= mouthX * (u - 0.5) * (6.0 * mouthPx);
          if (mouthShrug > 0) {
            const centerArch = evalBezierPath1D(u, -0.35, 1.0, 1.0, -0.35);
            y -= mouthShrug * (4.4 * mouthPx) * centerArch;
          }
          if (mouthUpperUp > 0 || mouthLowerDown > 0) {
            y += -mouthUpperUp * (1.8 * mouthPx) * (1 - v) + mouthLowerDown * (1.8 * mouthPx) * v;
          }
          this.applyHeadTransformInPlace(x, y, 0.76, 0.70, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.MOUTH_POUT: {
          this.mouthShapeInPlace(role, b, x, y, u, v);
          if (part.lineDist && this.fMouthLine) this.keepMouthLineInPlace(part, i, role, b, x, y);
          x = this.tmpX;
          y = this.tmpY;
          this.applyHeadTransformInPlace(x, y, 0.77, 0.71, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.MOUTH_CAVITY: {
          this.mouthShapeInPlace(role, b, x, y, u, v);
          if (part.lineDist && this.fMouthLine) this.keepMouthLineInPlace(part, i, role, b, x, y);
          x = this.tmpX;
          y = this.tmpY;
          if (
            part.meta.role === undefined &&
            isCavityTonguePartId(part.meta.id) &&
            !this.fHasVisibleDedicatedTongueOut &&
            this.fMouthTongueOut > 0
          ) {
            applyTongueProtrusionDeltaInto(
              x,
              y,
              v,
              b,
              this.fMouthShiftX,
              mouthX,
              this.fMouthTongueOut,
              this.tongueScratch
            );
            x = this.tongueScratch[0];
            y = this.tongueScratch[1];
          }
          this.applyHeadTransformInPlace(x, y, 0.76, 0.70, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.MOUTH_TEETH: {
          const topY = b.y + b.h * this.mouthProfile.hingeV;
          const teethScaleY = (0.55 + mouthOpen * 0.45 + mouthUpperUp * 0.18) * (1 - mouthPress * 0.26);
          x = boxCx + (x - boxCx) * Math.max(0.55, this.fMouthScaleX * 0.94) + this.fMouthShiftX * 0.96;
          y =
            topY +
            (y - topY) * teethScaleY -
            mouthForm * (1.5 * mouthPx) -
            mouthX * (u - 0.5) * (3.6 * mouthPx) -
            mouthUpperUp * (2.2 * mouthPx) -
            mouthShrug * (2.2 * mouthPx);
          this.applyHeadTransformInPlace(x, y, 0.76, 0.70, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.MOUTH_TONGUE: {
          deformTongueVertexInto(
            x,
            y,
            u,
            v,
            b,
            this.fMouthScaleX,
            this.fMouthShiftX,
            mouthOpen,
            mouthPucker,
            mouthX,
            this.fHasVisibleDedicatedTongueOut ? 0 : this.fMouthTongueOut,
            false,
            this.tongueScratch
          );
          this.applyHeadTransformInPlace(this.tongueScratch[0], this.tongueScratch[1], 0.76, 0.70, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.MOUTH_TONGUE_OUT: {
          deformTongueVertexInto(
            x,
            y,
            u,
            v,
            b,
            this.fMouthScaleX,
            this.fMouthShiftX,
            mouthOpen,
            mouthPucker,
            mouthX,
            this.fMouthTongueOut,
            true,
            this.tongueScratch
          );
          this.applyHeadTransformInPlace(this.tongueScratch[0], this.tongueScratch[1], 0.77, 0.71, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.MOUTH_GENERIC: {
          const genericScaleY =
            (0.4 + mouthOpen * 0.65 + mouthUpperUp * 0.1 + mouthLowerDown * 0.12) *
            (1 - mouthPress * 0.30);
          x = boxCx + (x - boxCx) * Math.max(0.5, this.fMouthScaleX) + this.fMouthShiftX;
          y =
            boxCy +
            (y - boxCy) * genericScaleY -
            mouthShrug * 2.4 -
            mouthUpperUp * 1.4 * (1 - v) +
            mouthLowerDown * 1.6 * v;
          this.applyHeadTransformInPlace(x, y, 0.76, 0.70, 0.05, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.HAIR_SIDE: {
          if (isTuft) {
            // Elastic cantilever fur tuft rooted at (rootX, rootY): 0 slip at scalp root,
            // accelerating angular velocity & traveling phase lag outward toward free tips!
            const s = Math.min(1, Math.hypot(bx0 - rootX, by0 - rootY) / part.maxRootDist);
            const sRoot = Math.max(0, (s - 0.14) / 0.86);
            const midFlex = sRoot * sRoot;
            const tipFlex = midFlex * Math.sqrt(sRoot);
            const theta =
              part.tuftRotSign *
              (p.ParamHairSide1 * 0.095 * midFlex + p.ParamHairSide2 * 0.14 * tipFlex) *
              pScale;
            const breathLift = (breath - 0.5) * 1.8 * midFlex * pScale;
            this.rotate2DInPlace(x, y - breathLift, rootX, rootY, theta);
            const sideSign = isLeftPart ? 1 : -1;
            this.applyHeadTransformInPlace(this.tmpX, this.tmpY, 0.72 + axParallax * sideSign * 0.10, 0.72, 0.05);
            x = this.tmpX;
            y = this.tmpY;
            break;
          }
          // Sub-segments (_mid / _tip) share parent hair_side_L/R root & continuous gv -> zero seam!
          const gv = Math.max(0, Math.min(1, (by0 - sideParentTopY) / sideParentH));
          const midW = Math.sin(gv * Math.PI * 0.85);
          const tipW = Math.pow(gv, 1.75);
          const asym = (isLeftPart ? 1.05 : 0.95) * (1 + strandLag * 0.35);
          const swayX = (p.ParamHairSide1 * 15 * midW + p.ParamHairSide2 * 30 * tipW) * asym * pScale;
          const liftY = -Math.abs(p.ParamHairSide2) * 6.0 * tipW * pScale;
          const free = this.skull.active ? this.skull.strandWeight(bx0, by0) : 1;
          x += swayX * free;
          y += liftY * free;
          this.rotate2DInPlace(x, y, sideParentRootX, sideParentRootY, -p.ParamHairSide1 * 0.05 * free * pScale);
          const sideSign = isLeftPart ? 1 : -1;
          const parallaxX = 0.76 + axParallax * sideSign * 0.12;
          const rootWeight = hairRootWeight(anchors.hairRoots, by0, hasSideParent ? gv : 0);
          this.applyHairTransformInPlace(this.tmpX, this.tmpY, rootWeight, parallaxX, 0.76, 0.05);
          this.relaxHairInPlace(by0);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.HAIR_BANGS: {
          if (isTuft) {
            // Elastic cantilever crown/forelock fur tuft rooted at (rootX, rootY):
            // root initiates motion with 0 scalp slip; angular velocity increases nonlinearly outward to tips!
            const s = Math.min(1, Math.hypot(bx0 - rootX, by0 - rootY) / part.maxRootDist);
            const sRoot = Math.max(0, (s - 0.14) / 0.86);
            const midFlex = sRoot * sRoot;
            const tipFlex = midFlex * Math.sqrt(sRoot);
            const stage1 = p.ParamHairFront;
            const stage2 = p.ParamHairSide2 * 0.55 + p.ParamHairFront * 0.45;
            const theta =
              part.tuftRotSign *
              (stage1 * 0.095 * midFlex + stage2 * 0.145 * tipFlex) *
              pScale;
            const breathLift = (breath - 0.5) * 2.0 * midFlex * pScale;
            this.rotate2DInPlace(x, y - breathLift, rootX, rootY, theta);
            this.applyHeadTransformInPlace(this.tmpX, this.tmpY, 0.84, 0.80, 0.05);
            x = this.tmpX;
            y = this.tmpY;
            break;
          }
          const gv = anchors.hasBangsBounds
            ? Math.max(0, Math.min(1, (by0 - anchors.bangsTopY) / anchors.bangsH))
            : v;
          const tipW = Math.pow(Math.max(0, (gv - 0.18) / 0.82), 1.65);
          const phaseScale = 1 + strandLag * 0.4;
          x += p.ParamHairFront * 15 * tipW * phaseScale * pScale * (this.skull.active ? this.skull.strandWeight(bx0, by0) : 1);
          y -= Math.abs(p.ParamHairFront) * 2.8 * tipW * pScale;
          this.applyHairTransformInPlace(x, y, hairRootWeight(anchors.hairRoots, by0, gv), 0.88, 0.82, 0.05);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.AHOGE: {
          const tipFlex = 1 - v;
          y = rootY + (y - rootY) * partScaleY;
          x += p.ParamAhoge * 11 * tipFlex * tipFlex * pScale;
          this.rotate2DCosSinInPlace(x, y, rootX, rootY, partRotCos, partRotSin);
          this.applyHeadTransformInPlace(this.tmpX, this.tmpY, 0.72, 0.88, 0.04);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.PROP_HEAD: {
          // Head-mounted props follow head tilt & bounce cleanly
          y += partShiftY;
          this.rotate2DCosSinInPlace(x, y, rootX, rootY, partRotCos, partRotSin);
          this.applyHeadTransformInPlace(this.tmpX, this.tmpY, 0.92, 0.94, 0.06);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.PROP_SHOULDER: {
          // Shoulder-mounted props ride the upper torso with a gentle breathing bob
          this.rotate2DCosSinInPlace(x, y, rootX, rootY, partRotCos, partRotSin);
          this.evalBodyPointInPlace(this.tmpX, this.tmpY + partShiftY, 1.02, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.PROP_HAND: {
          // Hand-held props move rigidly with the holding hand; without an arm part they ride the body
          if (propHandArm) {
            evalHandFromFrameInto(bx0, by0, this.armFrame, this.warpOut);
            x = this.warpOut[0];
            y = this.warpOut[1];
          } else {
            this.evalBodyPointInPlace(x, y, 1.0, true);
            x = this.tmpX;
            y = this.tmpY;
          }
          break;
        }
        case PartRole.PROP_FLOAT: {
          // Floating props/badges gently bob and drift with head angle
          this.rotate2DCosSinInPlace(x, y, rootX, rootY, partRotCos, partRotSin);
          x = this.tmpX + partShiftX;
          y = this.tmpY + partShiftY;
          break;
        }
        case PartRole.PENDANT: {
          // Gravity-plumb rigid pendulum rotated in rest space around `grip.at`;
          // `applyGripBindings` then rigidly translates it onto the target's live attachment point.
          if (partRotSin !== 0 || partRotCos !== 1) {
            this.rotate2DCosSinInPlace(x, y, partPivotX, partPivotY, partRotCos, partRotSin);
            x = this.tmpX;
            y = this.tmpY;
          }
          break;
        }
        case PartRole.FALLBACK_HEAD: {
          this.applyHeadTransformInPlace(x, y, 0.35, 0.35, 0.05);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
        case PartRole.FALLBACK_BODY:
        default: {
          this.evalBodyPointInPlace(x, y, 1.0, true);
          x = this.tmpX;
          y = this.tmpY;
          break;
        }
      }

      if (this.neckJoin && (role === PartRole.BODY_INNER || role === PartRole.NECK_SHADOW ||
          role === PartRole.FACE_BASE)) {
        const jx = this.neckJoin[0], jy = this.neckJoin[1];
        const d = Math.hypot((bx0-jx)*0.76, by0-jy) / this.poseSpan;
        if (d < 1.22) {
          // Same projected patch on both sides of an illustrated jaw/neck seam.
          const t = Math.min(1, Math.max(0, (1.22-d)/0.88));
          const w = t*t*(3-2*t);
          this.skull.project(bx0, by0, PartRole.FACE_BASE, false);
          const dx = this.skull.x-this.fHeadBase0X, dy = this.skull.y-this.fHeadBase0Y;
          const hx = this.fLiveHeadPivotX + dx*this.fCosHeadRoll - dy*this.fSinHeadRoll;
          const hy = this.fLiveHeadPivotY + dx*this.fSinHeadRoll + dy*this.fCosHeadRoll;
          this.evalBodyPointInPlace(bx0, by0, 1, true);
          const gain = Math.min(1, 6*(Math.abs(this.fAx)+Math.abs(this.fAy)+Math.abs(this.fAzRad)));
          const blend = w*gain;
          x += (hx*0.68 + this.tmpX*0.32 - x)*blend;
          y += (hy*0.68 + this.tmpY*0.32 - y)*blend;
          if (role === PartRole.BODY_INNER) {
            // Carry the hidden neck edge under the jaw at either pitch extreme.
            y -= blend*this.poseSpan*(0.095*Math.abs(this.fAy)+0.03*Math.abs(this.fAx));
          }
        }
      }

      if (hasH9Warp) {
        let h9dx = 0;
        let h9dy = 0;
        if (h9GroupActive) {
          const gb = h9Group!.bounds;
          let gu = (bx0 - gb.x) * h9Group!.invW;
          if (gu < 0) gu = 0;
          else if (gu > 1) gu = 1;
          let gv = (by0 - gb.y) * h9Group!.invH;
          if (gv < 0) gv = 0;
          else if (gv > 1) gv = 1;
          evalCubicWarpDeltaInto(gu, gv, h9Group!.liveDx, h9Group!.liveDy, this.warpOut);
          h9dx += this.warpOut[0];
          h9dy += this.warpOut[1];
        }
        if (h9PartActive) {
          evalCubicWarpDeltaInto(u, v, this.h9PartDx, this.h9PartDy, this.warpOut);
          h9dx += this.warpOut[0];
          h9dy += this.warpOut[1];
        }
        x += h9dx * this.fCosHeadRoll - h9dy * this.fSinHeadRoll;
        y += h9dx * this.fSinHeadRoll + h9dy * this.fCosHeadRoll;
      }
      if (this.body6Dof.active) {
        let w = 1;
        if (role === PartRole.PROP_FLOAT) {
          w = 0.45;
        } else if (role === PartRole.LOWER_BODY) {
          const tRaw = (this.fBodyPivotY - by0) / (this.fUpperSpan * 1.15);
          const t = tRaw <= 0 ? 0 : tRaw >= 1 ? 1 : tRaw;
          w = t * t * (3 - 2 * t);
        }
        projectBody6DofPoint(this.body6Dof, x, y, this.body6DofOut, w);
        x = this.body6DofOut[0];
        y = this.body6DofOut[1];
      }
      dst[i] = x;
      dst[i + 1] = y;
    }
    } finally {
      this.skull.clearAnchor();
      this.skullDepthOverride = NaN;
    }

    part.liveOpacity = opacity;
    part.liveLedGlow = ledGlow;
    part.liveCheekBlush = cheekBlush;
    part.liveSparkleBoost = sparkleBoost;
    part.needsDeform = false;
    part.bufferDirty = true;
    part.lastMetaOpacity = part.meta.opacity;
  }

  /** Draws a clipping part's coverage into the clip texture and binds it for the next draw. */
  private drawClipMask(maskPart: LoadedPart, w: number, h: number): void {
    const gl = this.gl;
    if (!this.clipFbo || !this.clipTex || this.clipW !== w || this.clipH !== h) {
      if (!this.clipTex) this.clipTex = gl.createTexture();
      if (!this.clipFbo) this.clipFbo = gl.createFramebuffer();
      gl.activeTexture(gl.TEXTURE1);
      this.cachedTexUnit = 1;
      gl.bindTexture(gl.TEXTURE_2D, this.clipTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.clipFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.clipTex, 0);
      this.clipW = w;
      this.clipH = h;
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.clipFbo);
    }
    this.setStencilTest(false);
    this.setColorMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.drawPartMesh(maskPart, 1, 0, 0, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE1);
    this.cachedTexUnit = 1;
    gl.bindTexture(gl.TEXTURE_2D, this.clipTex);
    gl.uniform1i(this.uUseClip, 1);
  }

  /** Unbinds the clip texture, so the next mask can be drawn into it. */
  private endClip(): void {
    const gl = this.gl;
    gl.uniform1i(this.uUseClip, 0);
    gl.activeTexture(gl.TEXTURE1);
    this.cachedTexUnit = 1;
    gl.bindTexture(gl.TEXTURE_2D, null);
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
    mode: 0 | 1 | 2 | 3 | 4 | 5,
    offsetX = 0,
    offsetY = 0
  ): void {
    const gl = this.gl;

    if (mode === 0 && part.role === PartRole.FACE_BASE && this.skull.active && this.manifest) {
      const {eyeLCenter:l, eyeRCenter:r} = this.manifest;
      const b = part.meta.bounds, unit = this.poseSpan;
      gl.uniform2f(
        this.uHeadAngles,
        this.fAx * this.fHead9AxisParallaxScale,
        this.fAy * this.fHead9AxisParallaxScale
      );
      gl.uniform3f(this.uFaceAxis,b.w/unit,b.h/unit,this.skull.eyeAngle);
      gl.uniform2f(this.uFaceOrigin,(b.x-(l[0]+r[0])/2)/unit,(b.y-(l[1]+r[1])/2)/unit);
      this.setNoseUniforms(this.manifest);
      const prof = this.skull.profile;
      if (prof) {
        for (let i = 0; i < 24; i++) {
          this.skull.edgesAtInto(
            prof.top + (prof.bot - prof.top) * i / 23,
            this.faceEdgeData,
            i * 2
          );
        }
        gl.uniform2fv(this.uFaceEdge, this.faceEdgeData);
        gl.uniform3f(this.uFaceRows, prof.top, prof.bot, 1);
      } else {
        gl.uniform3f(this.uFaceRows, 0, 1, 0);
      }
      this.facePass = true;
    } else if (this.facePass) {
      gl.uniform2f(this.uHeadAngles,0,0);
      this.facePass = false;
    }
    if (part.bufferDirty) {
      if (this.cachedArrayBuffer !== part.vertexBuffer) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.vertexBuffer);
        this.cachedArrayBuffer = part.vertexBuffer;
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.deformedPositions);
      part.bufferDirty = false;
    }

    const targetVao = mode === 1 ? part.wireVao : part.vao;
    if (this.cachedVao !== targetVao) {
      gl.bindVertexArray(targetVao);
      this.cachedVao = targetVao;
    }

    if (this.cachedTexUnit !== 0) {
      gl.activeTexture(gl.TEXTURE0);
      this.cachedTexUnit = 0;
    }
    if (this.cachedBoundTexture !== part.texture) {
      gl.bindTexture(gl.TEXTURE_2D, part.texture);
      this.cachedBoundTexture = part.texture;
    }
    if (!this.cachedTexUniformBound) {
      gl.uniform1i(this.uTex, 0);
      this.cachedTexUniformBound = true;
    }

    if (this.cachedOffsetX !== offsetX || this.cachedOffsetY !== offsetY) {
      gl.uniform2f(this.uOffsetPx, offsetX, offsetY);
      this.cachedOffsetX = offsetX;
      this.cachedOffsetY = offsetY;
    }
    if (this.cachedOpacity !== opacity) {
      gl.uniform1f(this.uOpacity, opacity);
      this.cachedOpacity = opacity;
    }
    if (this.cachedAlphaCutoff !== 0.32) {
      gl.uniform1f(this.uAlphaCutoff, 0.32);
      this.cachedAlphaCutoff = 0.32;
    }
    if (this.cachedLedGlow !== ledGlow) {
      gl.uniform1f(this.uLedGlow, ledGlow);
      this.cachedLedGlow = ledGlow;
    }
    if (this.cachedCheekBlush !== cheekBlush) {
      gl.uniform1f(this.uCheekBlush, cheekBlush);
      this.cachedCheekBlush = cheekBlush;
    }
    if (this.cachedSparkleBoost !== sparkleBoost) {
      gl.uniform1f(this.uSparkleBoost, sparkleBoost);
      this.cachedSparkleBoost = sparkleBoost;
    }
    if (this.cachedMode !== mode) {
      gl.uniform1i(this.uMode, mode);
      this.cachedMode = mode;
    }

    if (mode === 1) {
      gl.drawElements(gl.LINES, part.wireIndexCount, gl.UNSIGNED_SHORT, 0);
    } else {
      gl.drawElements(gl.TRIANGLES, part.indexCount, gl.UNSIGNED_SHORT, 0);
    }
  }

  public render(params: ParamValues, options: RenderOptions): void {
    if (this.contextLost) return;
    const gl = this.gl;
    const manifest = this.manifest;
    const anchors = this.anchors;
    if (!manifest || !anchors || this.parts.length === 0) return;

    const dpr = Math.min(this.canvas.ownerDocument.defaultView?.devicePixelRatio || window.devicePixelRatio || 1, 2);
    const displayW = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const displayH = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== displayW || this.canvas.height !== displayH) {
      this.canvas.width = displayW;
      this.canvas.height = displayH;
      this.cachedClientRect = null;
    }

    this.setStencilTest(false);
    this.setColorMask(true);
    gl.viewport(0, 0, displayW, displayH);
    gl.clearStencil(0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    if (this.cachedProgram !== this.program) {
      gl.useProgram(this.program);
      this.cachedProgram = this.program;
      this.cachedTexUniformBound = false;
      gl.uniform1i(this.uClipMask, 1);
      gl.uniform1i(this.uUseClip, 0);
    }

    if (this.cachedCanvasW !== manifest.canvasWidth || this.cachedCanvasH !== manifest.canvasHeight) {
      gl.uniform2f(this.uCanvasSize, manifest.canvasWidth, manifest.canvasHeight);
      this.cachedCanvasW = manifest.canvasWidth;
      this.cachedCanvasH = manifest.canvasHeight;
    }
    if (this.cachedViewportW !== displayW || this.cachedViewportH !== displayH) {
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

    const timeSec = performance.now() / 1000;
    const active9Axis = isHead9AxisActive(options.head9AxisEnabled, manifest.capabilities);
    const head9AxisChanged = active9Axis !== this.lastHead9AxisActive;
    if (head9AxisChanged) {
      this.lastHead9AxisActive = active9Axis;
    }
    const frameChanged = this.shouldDeformFrame(params) || head9AxisChanged;

    let anyDirty = frameChanged;
    if (!anyDirty) {
      for (let i = 0; i < this.parts.length; i++) {
        const part = this.parts[i];
        if (part.meta.visible && part.needsDeform) {
          anyDirty = true;
          break;
        }
      }
    }

    if (anyDirty) {
      this.prepareFrameKinematics(params, manifest, anchors, timeSec, active9Axis);
      for (let i = 0; i < this.parts.length; i++) {
        const part = this.parts[i];
        if (!part.meta.visible) continue;
        if (frameChanged || part.needsDeform || part.meta.grip) {
          this.deformPart(part, params, anchors);
        }
      }
      this.applyGripBindings();
    }

    let drawList = this.parts;
    let activeBangsList = this.allBangsParts;
    if (active9Axis && this.hasDynamicZShift) {
      const safeAngleX = Number.isFinite(params.ParamAngleX) ? params.ParamAngleX : 0;
      if (head9AxisChanged || safeAngleX !== this.drawOrderAngleX) {
        sortDrawOrderInPlace(
          this.parts,
          this.drawOrderParts,
          this.drawOrderZScratch,
          getLoadedPartBaseZ,
          getLoadedPartZShift,
          getLoadedPartBaseOrder,
          safeAngleX,
          true
        );
        if (this.hasBangsZShift) {
          sortDrawOrderInPlace(
            this.allBangsParts,
            this.drawOrderBangsParts,
            this.drawOrderBangsZScratch,
            getLoadedPartBaseZ,
            getLoadedPartZShift,
            getLoadedPartBaseOrder,
            safeAngleX,
            true
          );
        }
        this.drawOrderAngleX = safeAngleX;
      }
      drawList = this.drawOrderParts;
      if (this.hasBangsZShift) {
        activeBangsList = this.drawOrderBangsParts;
      }
    } else if (head9AxisChanged) {
      this.drawOrderAngleX = NaN;
    }
    const tonguePlan = resolveTonguePassPlanInto(
      this.mouthCavityParts,
      this.mouthTongueParts,
      this.mouthTongueOutParts,
      this.fMouthTongueOut,
      this.frameTonguePlan
    );

    const axNorm = params.ParamAngleX / 30;
    const bangsPlan = resolveBangsPassPlanInto(activeBangsList, this.frameBangsPlan);

    for (let i = 0; i < drawList.length; i++) {
      const part = drawList[i];
      if (!isPartDrawnInMainPass(part.meta.visible, part.liveOpacity)) continue;

      if (part.meta.clipBy && part.role !== PartRole.MOUTH_TONGUE_OUT) {
        const maskPart = this.partMap.get(part.meta.clipBy);
        if (maskPart && maskPart.meta.visible && maskPart.liveOpacity > 0.01) {
          if (!this.skull.active) {
          this.setStencilTest(true);
          gl.clear(gl.STENCIL_BUFFER_BIT);
          this.setColorMask(false);
          gl.stencilFunc(gl.ALWAYS, 1, 0xff);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
          this.drawPartMesh(maskPart, 1, 0, 0, 0, 2);

          this.setColorMask(true);
          gl.stencilFunc(gl.EQUAL, 1, 0xff);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
          this.drawPartMesh(
            part,
            part.liveOpacity,
            part.liveLedGlow,
            part.liveCheekBlush,
            part.liveSparkleBoost,
            0
          );
          this.setStencilTest(false);
          } else {
            // The mask's coverage goes into a screen-sized texture and the clipped part is
            // multiplied by it, so it ends exactly as softly as the mask does (an iris at
            // the corner of the eye white has no stair steps along the cut).
            this.drawClipMask(maskPart, displayW, displayH);
            // A collar-pinned neck's jaw shadow multiplies what it falls on, so it only
            // darkens the skin, and the collar when the chin dips onto it.
            const multiply = part.role === PartRole.NECK_SHADOW && this.fCollarPinned;
            if (multiply) this.setBlend(true, gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
            this.drawPartMesh(
              part,
              part.liveOpacity,
              part.liveLedGlow,
              part.liveCheekBlush,
              part.liveSparkleBoost,
              0
            );
            if (multiply) this.setBlend(true, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            this.endClip();
          }
        }
      } else {
        this.drawPartMesh(
          part,
          part.liveOpacity,
          part.liveLedGlow,
          part.liveCheekBlush,
          part.liveSparkleBoost,
          0
        );
      }

      // Protruding Tongue Fallback Pass: runs ONCE after the last drawn MOUTH_CAVITY part
      // (typically mouth_lip_open) so rigs without mouth_tongue_out extend cleanly over the lower lip
      // across both stencil-clipped and skull soft-clip rigs.
      if (
        tonguePlan.useFallbackOverLipPass &&
        tonguePlan.overLipTriggerPartId !== null &&
        part.meta.id === tonguePlan.overLipTriggerPartId
      ) {
        for (let ti = 0; ti < this.mouthTongueParts.length; ti++) {
          const tp = this.mouthTongueParts[ti];
          if (!tp.meta.visible) continue;
          const fallbackAlpha = computeTongueFallbackPassOpacity(
            tp.meta.opacity,
            this.fMouthTongueOut,
            this.fOpenAlpha
          );
          if (fallbackAlpha > MAIN_PASS_MIN_OPACITY) {
            this.drawPartMesh(tp, fallbackAlpha, 0, 0, 0, 5);
          }
        }
      }

      // Anime Pass 1: Dynamic Forehead Cast Shadow from visible Bangs (clipped strictly inside face_base!)
      if (part.role === PartRole.FACE_BASE && bangsPlan.hasVisibleBangs) {
        this.setStencilTest(true);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        this.setColorMask(false);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        this.drawPartMesh(part, 1, 0, 0, 0, 2);

        this.setColorMask(true);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        const bangsShadow = this.renderConfig.bangsShadow ?? DEFAULT_BANGS_SHADOW;
        const bangsShadowAlpha = bangsShadow.alpha;
        const bangsShadowScale = 1 + this.body6Dof.posZ * 0.13;
        const bangsShadowOffsetX = -axNorm * 4.5 * bangsShadowScale;
        const bangsShadowOffsetY = bangsShadow.offsetY * bangsShadowScale;
        if (bangsPlan.useExactBangsForShadow && this.exactBangsPart) {
          this.drawPartMesh(
            this.exactBangsPart,
            computeBangsShadowOpacity(bangsShadowAlpha, this.exactBangsPart.liveOpacity),
            0,
            0,
            0,
            3,
            bangsShadowOffsetX,
            bangsShadowOffsetY
          );
        } else {
          for (let bi = 0; bi < activeBangsList.length; bi++) {
            const bp = activeBangsList[bi];
            if (!isBangsEffectActive(bp.meta.visible, bp.liveOpacity)) continue;
            this.drawPartMesh(
              bp,
              computeBangsShadowOpacity(bangsShadowAlpha, bp.liveOpacity),
              0,
              0,
              0,
              3,
              bangsShadowOffsetX,
              bangsShadowOffsetY
            );
          }
        }
        this.setStencilTest(false);
      }

      // Anime Pass 2: Translucent "see-through brows & eyes" Over-Bangs Pass (runs ONCE after the last drawn bangs strand!)
      if (
        bangsPlan.overBangsTriggerPartId !== null &&
        part.meta.id === bangsPlan.overBangsTriggerPartId
      ) {
        this.setStencilTest(true);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        this.setColorMask(false);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        for (let bi = 0; bi < activeBangsList.length; bi++) {
          const bp = activeBangsList[bi];
          if (!isBangsEffectActive(bp.meta.visible, bp.liveOpacity)) continue;
          this.drawPartMesh(bp, 1, 0, 0, 0, 2);
        }

        this.setColorMask(true);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);

        for (let li = 0; li < this.lashThroughParts.length; li++) {
          const tp = this.lashThroughParts[li];
          if (tp.meta.visible && tp.liveOpacity > 0.02) {
            this.drawPartMesh(tp, tp.liveOpacity * 0.28, 0, 0, 0, 0);
          }
        }

        for (let bi = 0; bi < this.browParts.length; bi++) {
          const bp = this.browParts[bi];
          if (bp.meta.visible && bp.liveOpacity > 0.02) {
            this.drawPartMesh(bp, bp.liveOpacity * 0.68, 0, 0, 0, 0);
          }
        }

        this.setStencilTest(false);
      }
    }

    if (options.showMeshWireframe) {
      const wireHex =
        options.wireframeColor ??
        (options.backgroundStyle === 'dark' || options.backgroundStyle === 'image'
          ? DEFAULT_WIREFRAME_DARK
          : DEFAULT_WIREFRAME_LIGHT);
      if (wireHex !== this.wireColorHex) {
        parseHexRgbInto(wireHex, this.wireColorRgb);
        this.wireColorHex = wireHex;
      }
      if (
        this.cachedWireR !== this.wireColorRgb[0] ||
        this.cachedWireG !== this.wireColorRgb[1] ||
        this.cachedWireB !== this.wireColorRgb[2]
      ) {
        gl.uniform3f(this.uWireColor, this.wireColorRgb[0], this.wireColorRgb[1], this.wireColorRgb[2]);
        this.cachedWireR = this.wireColorRgb[0];
        this.cachedWireG = this.wireColorRgb[1];
        this.cachedWireB = this.wireColorRgb[2];
      }
      this.setBlend(true, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      for (let i = 0; i < drawList.length; i++) {
        const part = drawList[i];
        if (!part.meta.visible || part.liveOpacity <= 0.05) continue;
        this.drawPartMesh(part, 0.45, 0, 0, 0, 1);
      }
    }

    // Leave no dangling VAO bound after frame completion
    gl.bindVertexArray(null);
    this.cachedVao = null;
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

  private getCachedClientRect(): { left: number; top: number; width: number; height: number } | null {
    if (!this.cachedClientRect) {
      const r = this.canvas.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      this.cachedClientRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return this.cachedClientRect;
  }

  private computeEyeClientGeometry(): {
    x: number;
    y: number;
    rectWidth: number;
    rectHeight: number;
    modelWpx: number;
    modelHpx: number;
  } | null {
    const m = this.manifest;
    if (!m || this.disposed) return null;
    const r = this.getCachedClientRect();
    if (!r) return null;
    // Same fit, zoom and pan as the vertex shader.
    const modelAspect = m.canvasWidth / m.canvasHeight;
    const viewAspect = r.width / r.height;
    const sx = viewAspect > modelAspect ? modelAspect / viewAspect : 1;
    const sy = viewAspect > modelAspect ? 1 : viewAspect / modelAspect;
    const zoom = Number.isFinite(this.cachedZoom) ? this.cachedZoom : 1;
    const panX = Number.isFinite(this.cachedPanX) ? this.cachedPanX : 0;
    const panY = Number.isFinite(this.cachedPanY) ? this.cachedPanY : 0;
    const ex = (m.eyeLCenter[0] + m.eyeRCenter[0]) / 2;
    const ey = (m.eyeLCenter[1] + m.eyeRCenter[1]) / 2;
    const clipX = ((ex / m.canvasWidth) * 2 - 1) * sx * zoom + panX;
    const clipY = -((ey / m.canvasHeight) * 2 - 1) * sy * zoom + panY;
    return {
      x: r.left + ((clipX + 1) / 2) * r.width,
      y: r.top + ((1 - clipY) / 2) * r.height,
      rectWidth: r.width,
      rectHeight: r.height,
      modelWpx: sx * zoom * r.width,
      modelHpx: sy * zoom * r.height,
    };
  }

  /** Midpoint of the eyes at rest, in client pixels, in the view last drawn. */
  public faceClientPoint(): { x: number; y: number } | null {
    const geom = this.computeEyeClientGeometry();
    return geom ? { x: geom.x, y: geom.y } : null;
  }

  /** Eye midpoint and normalization radii in client pixels for pointer gaze anchoring. */
  public getEyeGazeAnchor(): EyeGazeAnchor | null {
    const geom = this.computeEyeClientGeometry();
    if (!geom || geom.rectWidth <= 1 || geom.rectHeight <= 1) return null;
    return {
      x: geom.x,
      y: geom.y,
      radiusX: Math.max(160, Math.min(geom.rectWidth * 0.34, geom.modelWpx * 0.55)),
      radiusY: Math.max(140, Math.min(geom.rectHeight * 0.32, geom.modelHpx * 0.35)),
    };
  }

  public captureSnapshot(): string {
    return this.canvas.toDataURL('image/png');
  }

  private releaseContext(): void {
    if (!this.gl.isContextLost()) this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  public dispose(options?: Live2DWebGLDisposeOptions): void {
    if (this.disposed) return;
    this.loadVersion++;
    this.disposed = true;
    this.onContextRestoredCallback = null;
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.canvasResizeObserver?.disconnect();
    this.canvasResizeObserver = null;
    const win = this.canvas.ownerDocument.defaultView;
    if (win) {
      win.removeEventListener('resize', this.handleViewportLayoutChange);
      win.removeEventListener('scroll', this.handleViewportLayoutChange, { capture: true });
    }
    this.cachedClientRect = null;
    const gl = this.gl;

    if (!this.contextLost && !gl.isContextLost()) {
      for (const entry of this.rigCache) {
        this.releaseParts(entry.parts);
      }
      gl.bindVertexArray(null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
      gl.deleteProgram(this.program);
      if (this.clipFbo) gl.deleteFramebuffer(this.clipFbo);
      if (this.clipTex) gl.deleteTexture(this.clipTex);
    }
    // GL can be live even when rebuilding the program failed and the old handles are invalid.
    if (options?.releaseContext) this.releaseContext();
    this.clipFbo = null;
    this.clipTex = null;
    this.rigCache = [];
    this.parts = [];
    this.partMap.clear();
    this.gripParts = [];
    this.allBangsParts = [];
    this.exactBangsPart = null;
    this.faceBasePart = null;
    this.hasDeclaredBlush = false;
    this.lidEdgesL = null;
    this.lidEdgesR = null;
    this.lashThroughParts = [];
    this.browParts = [];
    this.head9AxisGroups = [];
    this.hasBoundHead9AxisGrids = false;
    this.hasDynamicZShift = false;
    this.hasBangsZShift = false;
    this.drawOrderParts = [];
    this.drawOrderBangsParts = [];
    this.drawOrderZScratch = new Float64Array(0);
    this.drawOrderBangsZScratch = new Float64Array(0);
    this.lastHead9AxisActive = false;
    this.drawOrderAngleX = NaN;
    this.mouthCavityParts = [];
    this.mouthTongueParts = [];
    this.mouthTongueOutParts = [];
    this.mouthPoutParts = [];
    this.fMouthTongueOut = 0;
    this.fHasVisibleDedicatedTongueOut = false;
    this.fAllowClosedBlep = false;
    this.fHasDrawnMouthCavity = false;
    this.lastParamsValid = false;
    this.anchors = null;
    this.manifest = null;
    this.expression = null;
    this.body6Dof.active = false;
    this.body6Dof.posX = 0;
    this.body6Dof.posY = 0;
    this.body6Dof.posZ = 0;
    this.resetGlStateCache();
  }
}
