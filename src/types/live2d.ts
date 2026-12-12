import type { CharacterId } from '../characters/types';

export type ParamId = (typeof parameterRows)[number][0];

export type ParamGroupId = 'head' | 'eyes' | 'brows' | 'mouth' | 'body' | 'physics';

export interface ParamDefinition {
  id: ParamId;
  label: string;
  labelZh: string;
  group: ParamGroupId;
  min: number;
  max: number;
  defaultValue: number;
  step: number;
  unit?: string;
  readOnlyPhysics?: boolean;
  expressiveOnly?: boolean;
}

export type ParamValues = Record<ParamId, number>;

export interface PartRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type {
  CharacterId,
  CharacterPack,
  CharacterRenderConfig,
  ParsedRigManifest as RigManifest,
  RigCapabilities,
} from '../characters/types';

export interface Live2DPartMeta {
  id: string;
  name: string;
  nameZh: string;
  group: 'hair' | 'head' | 'face' | 'accessory' | 'body';
  src: string;
  zIndex: number;
  pivot: [number, number];
  bounds: PartRect;
  meshCols: number;
  meshRows: number;
  visible: boolean;
  opacity: number;
  clipBy?: string;
  /** Keeps this part's `at` point (canvas px) locked onto the live position of the same point on `part`. */
  grip?: PartGrip;
}

export interface PartGrip {
  part: string;
  at: [number, number];
}

export interface ExpressionPreset {
  id: string;
  name: string;
  nameZh: string;
  accent: string;
  description: string;
  params: Partial<ParamValues>;
}

export interface VowelPreset {
  id: 'A' | 'I' | 'U' | 'E' | 'O' | 'REST';
  label: string;
  kana: string;
  params: Partial<ParamValues>;
}

export interface PhysicsConfig {
  enabled: boolean;
  /** Older presets have no override. Only opted-in rigs offer expressive motion. */
  expressive?: boolean;
  hairStiffness: number;
  hairDamping: number;
  eyeJellyIntensity: number;
  clothIntensity: number;
  earBounce: number;
  /** Bust local mesh-deform physics strength (0 = off). */
  bustIntensity: number;
  /** Bust softness: higher = lower spring rate and less damping (longer, looser jiggle). */
  bustSoftness: number;
  breathEnabled: boolean;
  breathSpeed: number;
  breathAmp: number;
  autoBlink: boolean;
  blinkInterval: number;
  ledPulse: boolean;
}

export interface PhysicsExternalForce {
  gravityX: number;
  gravityY: number;
  impulseX: number;
  impulseY: number;
}

export type TrackingMode = 'manual' | 'cursor' | 'gyro' | 'demo' | 'webcam';
export type TrackingSource = 'webcam' | 'iphone';

export interface IPhoneBridgeStatus {
  connected: boolean;
  receiving: boolean;
  iphoneIp: string;
  iphonePort: number;
  listenPort: number;
  pps: number;
  pcIps: string[];
  lastError: string | null;
}

export interface SharedStudioControl {
  characterId?: CharacterId;
  expressionId?: string;
  expressionStrength?: number;
  partVisibility?: Record<string, boolean>;
  calibrateSeq?: number;
  trackingConfig?: Partial<FaceTrackingConfig>;
}

export interface FaceTrackingConfig {
  mode: TrackingMode;
  mirror: boolean;
  privacyMode: boolean;
  smoothing: number;
  headSensitivity: number;
  eyeSensitivity: number;
  mouthSensitivity: number;
  showLandmarks: boolean;
  audioLipSync: boolean;
}

export const DEFAULT_FACE_TRACKING_CONFIG: Readonly<FaceTrackingConfig> = Object.freeze({
  mode: 'cursor',
  mirror: true,
  privacyMode: true,
  smoothing: 0.35,
  headSensitivity: 1.15,
  eyeSensitivity: 1.15,
  mouthSensitivity: 1.15,
  showLandmarks: true,
  audioLipSync: false,
});

const VALID_TRACKING_MODES: ReadonlySet<string> = new Set<TrackingMode>([
  'cursor',
  'demo',
  'webcam',
  'manual',
  'gyro',
]);

function isTrackingMode(value: unknown): value is TrackingMode {
  return typeof value === 'string' && VALID_TRACKING_MODES.has(value);
}

/**
 * Merges a partial tracking config update while ignoring `undefined`, `null`,
 * or wrong-typed fields (keeping `privacyMode` safely defaulted across bridge syncs).
 */
export function mergeTrackingConfig(
  base: FaceTrackingConfig,
  patch?: Partial<FaceTrackingConfig> | null
): FaceTrackingConfig {
  if (!patch || typeof patch !== 'object') return { ...base };
  const next: FaceTrackingConfig = { ...base };
  if (isTrackingMode(patch.mode)) next.mode = patch.mode;
  if (typeof patch.mirror === 'boolean') next.mirror = patch.mirror;
  if (typeof patch.privacyMode === 'boolean') next.privacyMode = patch.privacyMode;
  if (typeof patch.smoothing === 'number' && Number.isFinite(patch.smoothing)) {
    next.smoothing = patch.smoothing;
  }
  if (typeof patch.headSensitivity === 'number' && Number.isFinite(patch.headSensitivity)) {
    next.headSensitivity = patch.headSensitivity;
  }
  if (typeof patch.eyeSensitivity === 'number' && Number.isFinite(patch.eyeSensitivity)) {
    next.eyeSensitivity = patch.eyeSensitivity;
  }
  if (typeof patch.mouthSensitivity === 'number' && Number.isFinite(patch.mouthSensitivity)) {
    next.mouthSensitivity = patch.mouthSensitivity;
  }
  if (typeof patch.showLandmarks === 'boolean') next.showLandmarks = patch.showLandmarks;
  if (typeof patch.audioLipSync === 'boolean') next.audioLipSync = patch.audioLipSync;
  return next;
}

export function createDefaultTrackingConfig(
  overrides?: Partial<FaceTrackingConfig> | null
): FaceTrackingConfig {
  return mergeTrackingConfig(DEFAULT_FACE_TRACKING_CONFIG, overrides);
}

export interface TrackingTelemetry {
  active: boolean;
  fps: number;
  faceDetected: boolean;
  confidence: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  jawOpen: number;
  eyeBlinkL: number;
  eyeBlinkR: number;
  error?: string;
}

export type HoloCardBgPreset =
  | 'crystal_clear'
  | 'prism_cosmos'
  | 'sakura_shrine'
  | 'cyber_holo'
  | 'custom';
export type HoloCardFrameStyle = 'ssr' | 'cyber' | 'minimal' | 'none';
export type HoloCardSubjectMode = 'live2d' | 'imported';
export type HoloCardDisplayMode = 'flat' | 'slab';

export interface HoloCardSettings {
  /** Card physical presentation: classic ultra-thin 2.5D holo card vs 6-sided 3D crystal slab. */
  displayMode: HoloCardDisplayMode;
  /** Signed parallax depth (-3 recessed inside card frame .. +3 pop-out outside card frame). */
  depth: number;
  /** Physical 3D acrylic slab / shadowbox thickness in mm (8..48 in slab mode). */
  thickness: number;
  /** Structural contour glow intensity (0 = off .. 3 = intense HDR bloom). */
  contourGlow: number;
  /** Holographic rainbow foil & sparkle intensity (0 .. 1.5). */
  foilPower: number;
  bgPreset: HoloCardBgPreset;
  frameStyle: HoloCardFrameStyle;
  subjectMode: HoloCardSubjectMode;
  /** When true (default), freezes the character pose cleanly inside the card/acrylic brick. */
  freezeSubject: boolean;
  immersive: boolean;
}

export interface RenderOptions {
  showMeshWireframe: boolean;
  showPivots: boolean;
  showBounds: boolean;
  backgroundStyle: 'studio' | 'transparent' | 'dark' | 'chroma' | 'image' | 'md3';
  backgroundImageUrl?: string | null;
  /** Which MD3 baseline backdrop the 'md3' style shows (an id from src/stage/md3Backdrops.ts). */
  backgroundColorId?: string | null;
  zoom: number;
  panX: number;
  panY: number;
}

function range(group: ParamGroupId, min = 0, max = 1, defaultValue = 0, step = 0.01) {
  return { group, min, max, defaultValue, step };
}

const headAngle = { ...range('head', -30, 30, 0, 0.5), unit: '°' };
const bodyAngle = (limit: number) => ({ ...range('body', -limit, limit, 0, 0.5), unit: '°' });
const eyeOpen = range('eyes', 0, 1.25, 1);
const eye = range('eyes');
const gaze = range('eyes', -1);
const brow = range('brows', -1);
const mouth = range('mouth');
const arm = range('body', -1, 1, 0, 0.02);
const motion = { ...range('physics', -1.2, 1.2), readOnlyPhysics: true };
const articulation = { group: 'mouth', expressiveOnly: true, min: 0, max: 1, defaultValue: 0, step: 0.01 } as const;

// Wire order is append-only. The parameter IDs and runtime buffers use this same table.
const parameterRows = [
  ['ParamAngleX', 'Angle X', '左右转 (X)', headAngle],
  ['ParamAngleY', 'Angle Y', '上下抬 (Y)', headAngle],
  ['ParamAngleZ', 'Angle Z', '倾斜 (Z)', headAngle],

  ['ParamEyeLOpen', 'Left Eye Open', '左眼开合', eyeOpen],
  ['ParamEyeROpen', 'Right Eye Open', '右眼开合', eyeOpen],
  ['ParamEyeLSmile', 'Left Eye Smile', '左眼微笑', eye],
  ['ParamEyeRSmile', 'Right Eye Smile', '右眼微笑', eye],
  ['ParamEyeBallX', 'Gaze X', '视线水平', gaze],
  ['ParamEyeBallY', 'Gaze Y', '视线垂直', gaze],
  ['ParamEyeStarry', 'Starry Eyes', '星星眼', eye],

  ['ParamBrowLY', 'Left Brow Y', '左眉高低', brow],
  ['ParamBrowRY', 'Right Brow Y', '右眉高低', brow],
  ['ParamBrowLAngle', 'Left Brow Angle', '左眉倾角', brow],
  ['ParamBrowRAngle', 'Right Brow Angle', '右眉倾角', brow],
  ['ParamBrowLForm', 'Left Brow Arch', '左眉弯曲', brow],
  ['ParamBrowRForm', 'Right Brow Arch', '右眉弯曲', brow],

  ['ParamMouthOpenY', 'Mouth Open', '张口幅度', mouth],
  ['ParamMouthForm', 'Mouth Form', '嘴角弧度', range('mouth', -1, 1, 0.25)],
  ['ParamMouthFunnel', 'Mouth Funnel', '圆唇 (O)', mouth],
  ['ParamMouthPucker', 'Mouth Pucker', '嘟嘴 (U)', mouth],
  ['ParamMouthX', 'Mouth X', '嘴角偏移', range('mouth', -1)],
  ['ParamCheekPuff', 'Cheek Puff', '鼓腮', mouth],
  ['ParamCheek', 'Cheek Blush', '脸颊红晕', range('mouth', 0, 1, 0.22)],

  ['ParamBodyAngleX', 'Body X', '身体左右转', bodyAngle(15)],
  ['ParamBodyAngleY', 'Body Y', '身体前后仰', bodyAngle(10)],
  ['ParamBodyAngleZ', 'Body Z', '身体倾斜', bodyAngle(12)],
  ['ParamArmL', 'Left Arm', '左臂摆动', arm],
  ['ParamArmR', 'Right Arm', '右臂摆动', arm],
  ['ParamBreath', 'Breath', '呼吸', range('body', 0, 1, 0.5)],
  ['ParamCatEarGlow', 'Cat Ear LED', '猫耳灯效', range('body', 0, 1.5, 0.9)],

  ['ParamHairFront', 'Bangs', '前刘海', motion],
  ['ParamHairSide1', 'Side Hair Mid', '侧发中段', motion],
  ['ParamHairSide2', 'Side Hair Tip', '侧发发梢', motion],
  ['ParamHairBack1', 'Back Hair Mid', '后发中段', motion],
  ['ParamHairBack2', 'Back Hair Tip', '后发发尾', motion],
  ['ParamAhoge', 'Ahoge', '呆毛', motion],
  ['ParamCatEarBounce', 'Cat Ear', '猫耳弹性', motion],
  ['ParamEyeJellyX', 'Eye Jelly X', '眼部高光 X', motion],
  ['ParamEyeJellyY', 'Eye Jelly Y', '眼部高光 Y', motion],
  ['ParamLashWiggle', 'Lash Wiggle', '睫毛微颤', motion],
  ['ParamSkirtSway', 'Skirt', '裙摆', motion],
  ['ParamRibbonSway', 'Ribbon', '飘带与腰包', motion],
  ['ParamTailSway', 'Whale Tail', '鲸鱼尾摆', motion],
  ['ParamBustX', 'Bust Sway', '胸部左右摇', motion],
  ['ParamBustY', 'Bust Bounce', '胸部上下摇', motion],

  // The first 45 positions are shared with legacy OBS senders.
  ['ParamLowerBite', 'Lower lip bite', '咬下唇', articulation],
  ['ParamTongueUp', 'Tongue lift', '抬舌', articulation],
  ['ParamLipPress', 'Lip press', '抿嘴', articulation],
  ['ParamMouthSmileL', 'Left smile', '左嘴角上扬', articulation],
  ['ParamMouthSmileR', 'Right smile', '右嘴角上扬', articulation],
] as const;

export const PARAM_DEFINITIONS: ParamDefinition[] = parameterRows.map(
  ([id, label, labelZh, bounds]) => ({ id, label, labelZh, ...bounds })
);
const allKeys = PARAM_DEFINITIONS.map(def => def.id);
const inputKeys = PARAM_DEFINITIONS.filter(def => !def.readOnlyPhysics).map(def => def.id);
export const ARTICULATION_DEFAULTS = Object.fromEntries(
  PARAM_DEFINITIONS.filter(d => d.expressiveOnly).map(d => [d.id, d.defaultValue])
);

// Owned runtime frames retain the public field names and their enumeration order.
// A single Float64Array lets one actor copy the whole pose without allocating per frame.
const storage = Symbol('pose');
// Control values form a contiguous prefix in storage only. OBS still uses declaration order.
const controls = Symbol('controls');
type Frame = ParamValues & { [storage]: Float64Array; [controls]: Float64Array };
const layout = [...inputKeys, ...PARAM_DEFINITIONS.filter(d => d.readOnlyPhysics).map(d => d.id)];
const initial = createDefaultParams();
const defaults = Float64Array.from(layout, id => initial[id]);
const fields = Object.fromEntries(allKeys.map(key => {
  const i = layout.indexOf(key);
  return [key, {
    enumerable: true,
    get(this: Frame) { return this[storage][i]; },
    set(this: Frame, value: number) { this[storage][i] = value; },
  }];
}));

export function createPoseBuffer(): ParamValues {
  const frame = Object.defineProperties({}, fields);
  const values = defaults.slice();
  Object.defineProperty(frame, storage, { value: values });
  return Object.defineProperty(frame, controls, { value: values.subarray(0, inputKeys.length) }) as Frame;
}

/** The source is a complete pose. Extension channels absent in an older frame stay neutral. */
export function copyParams(out: ParamValues, src: ParamValues, controlOnly = false): ParamValues {
  const destination = (out as Frame)[storage];
  if (destination) {
    const source = (src as Frame)[controlOnly ? controls : storage];
    if (source) destination.set(source);
    else {
      const count = controlOnly ? inputKeys.length : layout.length;
      for (let i = 0; i < count; i++) destination[i] = src[layout[i]] ?? 0;
    }
    return out;
  }
  const keys = controlOnly ? inputKeys : allKeys;
  for (let i = 0; i < keys.length; i++) out[keys[i]] = src[keys[i]] ?? 0;
  return out;
}

export function createDefaultParams(): ParamValues {
  const out = {} as ParamValues;
  for (const def of PARAM_DEFINITIONS) {
    out[def.id] = def.defaultValue;
  }
  return out;
}

export const VOWEL_PRESETS: VowelPreset[] = [
  { id: 'REST', label: '闭', kana: '–', params: { ParamMouthOpenY: 0, ParamMouthForm: 0.25, ParamMouthFunnel: 0, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'A', label: 'A', kana: 'あ', params: { ParamMouthOpenY: 0.95, ParamMouthForm: 0.45, ParamMouthFunnel: 0.15, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'I', label: 'I', kana: 'い', params: { ParamMouthOpenY: 0.34, ParamMouthForm: 1.0, ParamMouthFunnel: 0, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'U', label: 'U', kana: 'う', params: { ParamMouthOpenY: 0.42, ParamMouthForm: -0.45, ParamMouthFunnel: 0.55, ParamMouthPucker: 0.92, ParamMouthX: 0 } },
  { id: 'E', label: 'E', kana: 'え', params: { ParamMouthOpenY: 0.62, ParamMouthForm: 0.65, ParamMouthFunnel: 0.05, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'O', label: 'O', kana: 'お', params: { ParamMouthOpenY: 0.82, ParamMouthForm: -0.35, ParamMouthFunnel: 0.95, ParamMouthPucker: 0.48, ParamMouthX: 0 } },
];

export const EXPRESSION_PRESETS: ExpressionPreset[] = [
  {
    id: 'default',
    name: 'Neutral',
    nameZh: '默认',
    accent: '#2E66E5',
    description: '标准 Live2D 中性待机表情',
    params: {
      ParamEyeLOpen: 1,
      ParamEyeROpen: 1,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamBrowLY: 0,
      ParamBrowRY: 0,
      ParamBrowLAngle: 0,
      ParamBrowRAngle: 0,
      ParamBrowLForm: 0,
      ParamBrowRForm: 0,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.25,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.22,
      ParamCatEarGlow: 0.9,
    },
  },
  {
    id: 'happy',
    name: 'Happy',
    nameZh: '开心',
    accent: '#3BA0F2',
    description: '元气开口笑 · 设定集 HAPPY',
    params: {
      ParamEyeLOpen: 0.94,
      ParamEyeROpen: 0.94,
      ParamEyeLSmile: 0.72,
      ParamEyeRSmile: 0.72,
      ParamEyeStarry: 0.35,
      ParamBrowLY: 0.45,
      ParamBrowRY: 0.45,
      ParamBrowLAngle: 0.22,
      ParamBrowRAngle: 0.22,
      ParamBrowLForm: 0.35,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0.86,
      ParamMouthForm: 1.0,
      ParamMouthFunnel: 0.1,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.85,
      ParamCatEarGlow: 1.38,
    },
  },
  {
    id: 'focused',
    name: 'Focused',
    nameZh: '专注',
    accent: '#1D2C59',
    description: '冷静思索 · 设定集 FOCUSED',
    params: {
      ParamEyeLOpen: 0.82,
      ParamEyeROpen: 0.82,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamBrowLY: -0.35,
      ParamBrowRY: -0.35,
      ParamBrowLAngle: -0.45,
      ParamBrowRAngle: -0.45,
      ParamBrowLForm: -0.35,
      ParamBrowRForm: -0.35,
      ParamMouthOpenY: 0,
      ParamMouthForm: -0.38,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0.18,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.1,
      ParamCatEarGlow: 1.05,
    },
  },
  {
    id: 'amused',
    name: 'Amused',
    nameZh: '俏皮眨眼',
    accent: '#6EF24C',
    description: '单眼 Wink + 歪嘴俏皮笑 · AMUSED',
    params: {
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 1.02,
      ParamEyeLSmile: 1.0,
      ParamEyeRSmile: 0.4,
      ParamEyeStarry: 0.25,
      ParamBrowLY: 0.22,
      ParamBrowRY: 0.45,
      ParamBrowLAngle: 0.32,
      ParamBrowRAngle: 0.15,
      ParamBrowLForm: 0.25,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0.52,
      ParamMouthForm: 0.92,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0.45,
      ParamCheekPuff: 0,
      ParamCheek: 0.72,
      ParamCatEarGlow: 1.28,
    },
  },
  {
    id: 'sleepy',
    name: 'Sleepy',
    nameZh: '困倦',
    accent: '#7E93BE',
    description: '轻闭双眼微张嘴 · SLEEPY',
    params: {
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 0.0,
      ParamEyeLSmile: 0.12,
      ParamEyeRSmile: 0.12,
      ParamEyeStarry: 0,
      ParamBrowLY: -0.28,
      ParamBrowRY: -0.28,
      ParamBrowLAngle: 0.45,
      ParamBrowRAngle: 0.45,
      ParamBrowLForm: -0.15,
      ParamBrowRForm: -0.15,
      ParamMouthOpenY: 0.24,
      ParamMouthForm: -0.22,
      ParamMouthFunnel: 0.55,
      ParamMouthPucker: 0.35,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.52,
      ParamCatEarGlow: 0.32,
    },
  },
  {
    id: 'shy',
    name: 'Pout / Shy',
    nameZh: '鼓腮害羞',
    accent: '#F472B6',
    description: '脸颊鼓起 + 泛红害羞嘟嘴',
    params: {
      ParamEyeLOpen: 0.92,
      ParamEyeROpen: 0.92,
      ParamEyeLSmile: 0.25,
      ParamEyeRSmile: 0.25,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.2,
      ParamBrowRY: 0.2,
      ParamBrowLAngle: 0.55,
      ParamBrowRAngle: 0.55,
      ParamBrowLForm: 0.4,
      ParamBrowRForm: 0.4,
      ParamMouthOpenY: 0.18,
      ParamMouthForm: -0.5,
      ParamMouthFunnel: 0.4,
      ParamMouthPucker: 0.95,
      ParamMouthX: -0.25,
      ParamCheekPuff: 0.92,
      ParamCheek: 1.0,
      ParamCatEarGlow: 0.72,
    },
  },
  {
    id: 'surprised',
    name: 'Starry / Wow',
    nameZh: '星芒惊喜',
    accent: '#5FD3F3',
    description: '语核四芒星亮眼 + 圆唇 O 型 + 猫耳高亮',
    params: {
      ParamEyeLOpen: 1.22,
      ParamEyeROpen: 1.22,
      ParamEyeLSmile: 0.15,
      ParamEyeRSmile: 0.15,
      ParamEyeStarry: 1.0,
      ParamBrowLY: 0.9,
      ParamBrowRY: 0.9,
      ParamBrowLAngle: 0.35,
      ParamBrowRAngle: 0.35,
      ParamBrowLForm: 0.65,
      ParamBrowRForm: 0.65,
      ParamMouthOpenY: 0.82,
      ParamMouthForm: -0.25,
      ParamMouthFunnel: 0.92,
      ParamMouthPucker: 0.45,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.58,
      ParamCatEarGlow: 1.5,
    },
  },
  {
    id: 'smug',
    name: 'Smug',
    nameZh: '得意坏笑',
    accent: '#A78BFA',
    description: '半眯眼 + 歪嘴自信笑',
    params: {
      ParamEyeLOpen: 0.72,
      ParamEyeROpen: 0.66,
      ParamEyeLSmile: 0.45,
      ParamEyeRSmile: 0.45,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.32,
      ParamBrowRY: -0.22,
      ParamBrowLAngle: -0.35,
      ParamBrowRAngle: -0.15,
      ParamBrowLForm: 0.25,
      ParamBrowRForm: -0.25,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.85,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0.72,
      ParamCheekPuff: 0,
      ParamCheek: 0.32,
      ParamCatEarGlow: 1.2,
    },
  },
];

// Built-in mouth poses own the complete articulation. Third-party sparse keyframes remain sparse.
for (const preset of [...EXPRESSION_PRESETS, ...VOWEL_PRESETS]) {
  preset.params = { ...ARTICULATION_DEFAULTS, ...preset.params };
}
