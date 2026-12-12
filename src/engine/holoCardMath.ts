/**
 * Pure Math, Orientation Kinematics & Layer Pack Classifier for Live2D 2.5D Holo Card Mode.
 *
 * Rendering & interaction model inspired by:
 * - LerSent001/holo-card (MIT License; creative inspiration @乌托邦的香蕉)
 * - maobao-ai/banana3-25d-parallax (MIT License, Copyright (c) 2026 @maobao_ai)
 *
 * Kept strictly pure and DOM-free so every formula is unit-testable directly under Node.
 */

import type { HoloCardSettings, TrackingMode } from '../types/live2d';

export const DEFAULT_HOLO_CARD_SETTINGS: HoloCardSettings = {
  displayMode: 'flat',
  depth: 0,
  thickness: 28,
  contourGlow: 0.45,
  foilPower: 1.0,
  bgPreset: 'prism_cosmos',
  frameStyle: 'none',
  subjectMode: 'live2d',
  freezeSubject: true,
  immersive: false,
};

export interface HoloCardPose {
  /** Current smoothed X rotation in degrees (pitch tilt). */
  x: number;
  /** Current smoothed Y rotation in degrees (yaw tilt + 180*n flip base). */
  y: number;
  /** Target X rotation in degrees. */
  tx: number;
  /** Target Y rotation in degrees. */
  ty: number;
  /** Resting flip base angle (multiple of 180: 0 = front, 180 = back, ...). */
  base: number;
}

export interface ImportedCardFileClassification {
  kind: 'holo-pack' | 'parallax-layers' | 'single-background';
  character?: string;
  background?: string;
  ui?: string;
  structure?: string;
  back?: string;
  manifest?: string;
  sceneConfig?: string;
  parallaxLayers: string[];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function finite(value: number, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

export const clampHoloDepth = (depth: number) => clamp(finite(depth), -3, 3);
export const clampContourGlow = (glow: number) => clamp(finite(glow, 0.15), 0, 3);
export const clampFoilPower = (power: number) => clamp(finite(power, 1), 0, 1.5);
export const clampHoloThickness = (mm: number) => clamp(finite(mm, 28), 0, 48);
export const clampCardAspect = (aspect: number) => clamp(finite(aspect, 1.4), 0.75, 2);

export interface VolumetricSlabLayout {
  volumetric: boolean;
  thicknessMm: number;
  slabPx: number;
  halfSlabPx: number;
  backPlateZ: number;
  backdropZ: number;
  frontGlassZ: number;
  characterZ: number;
  plaqueZ: number;
  extrusionStrength: number;
}

/**
 * Computes physical Z-coordinates (in CSS px) for the 6-sided 3D crystal acrylic slab
 * and internal shadowbox layers.
 *
 * - `thicknessMm === 0` degrades cleanly to a razor-thin flat holographic card.
 * - `thicknessMm > 0` creates a watertight 3D acrylic block (`-halfSlabPx .. +halfSlabPx`)
 *   with recessed backdrop, mid-chamber or pop-out Live2D subject, and front crystal glass.
 */
export function computeVolumetricSlabLayout(input: {
  thicknessMm: number;
  depth: number;
  cardWidthPx: number;
}): VolumetricSlabLayout {
  const thicknessMm = clampHoloThickness(input.thicknessMm);
  const depth = clampHoloDepth(input.depth);
  const safeW = clamp(finite(input.cardWidthPx, 340), 180, 480);
  const slabPx = thicknessMm <= 0.25 ? 0 : thicknessMm * (safeW / 290);
  const halfSlabPx = slabPx * 0.5;
  const volumetric = slabPx >= 1;

  if (!volumetric) {
    return {
      volumetric: false,
      thicknessMm: 0,
      slabPx: 0,
      halfSlabPx: 0,
      backPlateZ: -0.25,
      backdropZ: 0.1,
      frontGlassZ: 0.25,
      characterZ: 0.25,
      plaqueZ: 0.35,
      extrusionStrength: 0,
    };
  }

  // Recess inside the shadowbox or rise past the front glass by a depth-scaled amount.
  const pane = halfSlabPx + 1.5;
  const t = depth / 3;
  let characterZ: number;
  if (t <= 0) characterZ = t * Math.max(2, halfSlabPx - 3.5);
  else if (t < 0.3) characterZ = (t / 0.3) * pane;
  else characterZ = pane + ((t - 0.3) / 0.7) * Math.max(14, slabPx * 0.72);

  return {
    volumetric: true,
    thicknessMm,
    slabPx,
    halfSlabPx,
    backPlateZ: -halfSlabPx,
    backdropZ: -halfSlabPx + Math.min(2.2, slabPx * 0.08),
    frontGlassZ: halfSlabPx,
    characterZ,
    plaqueZ: depth > 0 ? Math.max(pane, characterZ + 2.5) : halfSlabPx + 0.9,
    extrusionStrength: clamp(thicknessMm / 48, 0, 1),
  };
}

/**
 * Distributes imported `banana3-25d-parallax` layers (`L1..LN`) across real 3D Z planes
 * inside the recessed shadowbox chamber (`-halfSlabPx + 2 .. +halfSlabPx * 0.28`).
 */
export function computeParallaxLayerZOffsets(layerCount: number, halfSlabPx: number): number[] {
  if (!Number.isFinite(layerCount) || layerCount <= 0) return [];
  const half = Math.max(0, finite(halfSlabPx));
  const zMin = -half + Math.min(2, half * 0.15);
  const zMax = half * 0.28;
  const intervals = layerCount === 1 ? 1 : layerCount - 1;
  return Array.from({ length: Math.ceil(layerCount) }, (_, i) => zMin + (zMax - zMin) * (i / intervals));
}

export interface SlabFaceLighting {
  /** Signed cosine of angle between card front normal and camera (`> 0` front facing). */
  frontDot: number;
  /** Specular sweep percentage (0..100) for front crystal glass reflection. */
  glassSheenPct: number;
  /** Dynamic side-wall light intensities (0..1) driven by studio key light. */
  leftLight: number;
  rightLight: number;
  topLight: number;
  bottomLight: number;
  /** Projected shadow offset on the recessed back wall in px. */
  shadowOffsetX: number;
  shadowOffsetY: number;
}

/**
 * Computes physically motivated lighting cues for the 6-sided crystal slab and
 * cast depth shadow from current 3D card orientation `(rotXDeg, rotYDeg)`.
 */
export function computeSlabFaceLighting(
  rotXDeg: number,
  rotYDeg: number,
  depthSeparationPx = 20
): SlabFaceLighting {
  const rx = radians(rotXDeg);
  const ry = radians(rotYDeg);
  const sx = Math.sin(rx);
  const sy = Math.sin(ry);
  const lift = Math.max(0, -sx);
  const sep = clamp(finite(depthSeparationPx, 20), 4, 72);

  // Key light from upper-left-front. Side brightness increases towards the light.
  return {
    frontDot: Math.cos(rx) * Math.cos(ry),
    glassSheenPct: clamp(50 + sy * 44 - sx * 28, 4, 96),
    leftLight: clamp(0.36 + Math.max(0, sy) * 0.56 + lift * 0.18, 0.18, 1),
    rightLight: clamp(0.32 + Math.max(0, -sy) * 0.58 + lift * 0.15, 0.18, 1),
    topLight: clamp(0.45 + lift * 0.52, 0.2, 1),
    bottomLight: clamp(0.28 + Math.max(0, sx) * 0.56, 0.16, 1),
    shadowOffsetX: clamp(6 - sy * sep * 0.55, -26, 26),
    shadowOffsetY: clamp(8 + sx * sep * 0.55, -24, 28),
  };
}

function radians(degrees: number) {
  return finite(degrees) * Math.PI / 180;
}

/** Convert the CSS rotation angles to the shader's parallax vector. */
export function computeHoloViewVector(rotXDeg: number, rotYDeg: number) {
  return {
    viewX: Math.sin(radians(rotYDeg)) * 0.65,
    viewY: Math.sin(radians(rotXDeg)) * 0.65,
  };
}

/**
 * Determines whether the front holographic face is facing the viewer (backside isolation).
 * Mirrors `Math.cos(y * pi/180) * Math.cos(x * pi/180) > 0.001` from `holo-card/viewer.js`.
 */
export function isHoloCardFrontVisible(rotXDeg: number, rotYDeg: number): boolean {
  if (!Number.isFinite(rotXDeg) || !Number.isFinite(rotYDeg)) return true;
  return Math.cos(radians(rotYDeg)) * Math.cos(radians(rotXDeg)) > 0.001;
}

/**
 * Snaps an arbitrary dragged Y rotation angle to the nearest 180° flip face (`0, 180, -180, 360...`).
 */
export function snapCardFlipBase(rotYDeg: number): number {
  return Math.round(finite(rotYDeg) / 180) * 180;
}

/**
 * Computes isotropic aspect-correction UV scale so a source texture `(srcW, srcH)` maps cleanly
 * onto a card of aspect `cardAspect = cardH / cardW` without horizontal or vertical stretching.
 */
export function computeArtAspectScale(
  srcW: number,
  srcH: number,
  cardAspect: number
): { scaleX: number; scaleY: number } {
  const srcAspect = srcH / srcW;
  if (finite(srcW) <= 0 || finite(srcH) <= 0 || finite(cardAspect) <= 0 || Math.abs(srcAspect - cardAspect) < 0.005) {
    return { scaleX: 1, scaleY: 1 };
  }
  return { scaleX: Math.min(1, srcAspect / cardAspect), scaleY: Math.min(1, cardAspect / srcAspect) };
}

/**
 * Computes target card tilt `(tiltX, tiltY)` in degrees from Studio's active tracking mode.
 *
 * - `gyro`: couples directly to Live2D head tilt driven by phone gyroscope/gravity
 * - `webcam`: head-coupled 3D card perspective driven by MediaPipe / iPhone ARKit 52 pose
 * - `demo`: smooth figure-8 showcase tilt demonstrating foil sweep & pop-out depth
 * - `cursor` / `manual`: pointer hover tilt across the showcase viewport
 */
export function computeCardTiltFromTracking(input: {
  mode: TrackingMode;
  timeSec: number;
  pointerNormX: number;
  pointerNormY: number;
  headYawDeg: number;
  headPitchDeg: number;
}): { tiltX: number; tiltY: number } {
  if (input.mode === 'demo') {
    const t = input.timeSec;
    return {
      tiltX: Math.sin(t * 0.92) * 16,
      tiltY: Math.cos(t * 0.65) * 30,
    };
  }
  if (input.mode === 'gyro') {
    return {
      tiltX: clamp(-input.headPitchDeg * 1.2, -30, 30),
      tiltY: clamp(input.headYawDeg * 1.25, -34, 34),
    };
  }
  if (input.mode === 'webcam') {
    return {
      tiltX: clamp(input.headPitchDeg * 0.85, -26, 26),
      tiltY: clamp(input.headYawDeg * 1.05, -32, 32),
    };
  }
  return {
    tiltX: clamp(finite(input.pointerNormY), -1, 1) * 20,
    tiltY: clamp(finite(input.pointerNormX), -1, 1) * 30,
  };
}

/**
 * Advances the card's damped 3D spring orientation frame-rate independently.
 */
export function stepCardOrientation(pose: HoloCardPose, dtSec: number): HoloCardPose {
  const dt = clamp(finite(dtSec, 0.016), 0.001, 0.05);
  // Matches holo-card's ~0.115/frame @ 60fps exponential damping
  const alpha = 1 - Math.exp(-7.4 * dt);
  return {
    ...pose,
    x: pose.x + (pose.tx - pose.x) * alpha,
    y: pose.y + (pose.ty - pose.y) * alpha,
  };
}

/** A frozen frame can be reused only when neither the subject nor its presentation is moving. */
export function canReuseCardFrame(pose: HoloCardPose, staticSource: boolean, autoTilt: boolean, dirty: boolean) {
  return staticSource && !autoTilt && !dirty &&
    Math.abs(pose.tx - pose.x) < 1e-7 && Math.abs(pose.ty - pose.y) < 1e-7;
}

export type CardSource = HTMLCanvasElement | HTMLImageElement;

/** Canvas dimensions reflect its backing store. Imported images may have CSS sizes. */
export function cardSourceSize(source: CardSource) {
  return 'naturalWidth' in source
    ? { width: source.naturalWidth || source.width, height: source.naturalHeight || source.height }
    : source;
}

/** Centered crop shared by offline PNG capture and the live shadow. */
export function computeCardSourceCrop(source: CardSource, aspect: number) {
  const { width: w, height: h } = cardSourceSize(source);
  const sw = Math.min(w, h / aspect);
  const sh = Math.min(h, w * aspect);
  return { sx: (w - sw) / 2, sy: (h - sh) / 2, sw, sh };
}

export interface AlphaBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  srcW: number;
  srcH: number;
}

export interface SubjectAutoFitRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  bottomGrounded: boolean;
}

/**
 * Computes isotropic optical framing so ANY Live2D character (bust-up, knee-up, full-body,
 * chibi, wide-winged, or panned/zoomed) fits cleanly inside a standardized card / acrylic brick
 * canvas without distortion or cropped hands/ears.
 */
export function computeSubjectAutoFitRect(
  bbox: AlphaBBox,
  outW: number,
  outH: number
): SubjectAutoFitRect {
  const right = Math.max(1, bbox.srcW) - 1;
  const bottom = Math.max(1, bbox.srcH) - 1;
  const sx = clamp(Math.floor(bbox.minX), 0, right);
  const sy = clamp(Math.floor(bbox.minY), 0, bottom);
  const maxY = clamp(Math.ceil(bbox.maxY), sy, bottom);
  const sw = clamp(Math.ceil(bbox.maxX), sx, right) - sx + 1;
  const sh = maxY - sy + 1;
  const bottomGrounded = maxY >= bottom - Math.max(6, Math.round((bottom + 1) * 0.045));

  const padX = outW * 0.06;
  const padTop = outH * 0.06;
  const padBottom = outH * (bottomGrounded ? 0.025 : 0.06);
  const availW = Math.max(1, outW - padX * 2);
  const availH = Math.max(1, outH - padTop - padBottom);

  const scale = Math.min(availW / sw, availH / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  const dx = (outW - dw) * 0.5;
  const dy = bottomGrounded ? outH - padBottom - dh : padTop + (availH - dh) * 0.5;

  return { sx, sy, sw, sh, dx, dy, dw, dh, bottomGrounded };
}

export function normalizeAssetFilename(rawPath: string): string {
  const norm = rawPath.trim();
  return norm.slice(Math.max(norm.lastIndexOf('/'), norm.lastIndexOf('\\')) + 1);
}

/** Each imported path needs only one basename and number lookup, even for large sets. */
export function sortParallaxLayerFiles(names: readonly string[]): string[] {
  return names.map(path => {
    const name = normalizeAssetFilename(path).toLowerCase();
    return { path, name, order: Number(name.match(/\d+/)?.[0] ?? 999) };
  }).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)).map(item => item.path);
}

/** Asset roles recognized in LerSent001/holo-card folders. */
const layers: Record<string, 'character' | 'background' | 'ui' | 'structure' | 'back'> = {
  character: 'character', char: 'character', foreground: 'character', fg: 'character',
  background: 'background', bg: 'background',
  ui: 'ui', frame: 'ui', overlay: 'ui',
  structure: 'structure', contour: 'structure', contours: 'structure',
  back: 'back', card_back: 'back', 'card-back': 'back',
};

export function classifyImportedCardFiles(rawPaths: readonly string[]): ImportedCardFileClassification {
  const result: ImportedCardFileClassification = { kind: 'single-background', parallaxLayers: [] };
  const images: string[] = [];
  for (const raw of rawPaths) {
    if (/(?:^|[\\/])qa[\\/]/i.test(raw.trim())) continue;
    const name = normalizeAssetFilename(raw).toLowerCase();
    if (name.startsWith('original_raw') || name === 'original_clean.png' || name === 'recomposited.png') continue;
    if (name === 'manifest.json') result.manifest = raw;
    else if (name === 'scene_config.json') result.sceneConfig = raw;
    else if (/\.(png|webp|jpe?g)$/.test(name)) {
      images.push(raw);
      const stem = name.slice(0, name.lastIndexOf('.'));
      if (Object.hasOwn(layers, stem)) result[layers[stem]] = raw;
    }
  }

  if (result.manifest || result.character || result.ui || result.structure || (result.background && images.length > 1)) {
    result.kind = 'holo-pack';
  } else if (result.sceneConfig || images.length >= 2) {
    result.kind = 'parallax-layers';
    result.parallaxLayers = sortParallaxLayerFiles(images);
  } else if (images.length === 1) {
    result.background = images[0];
  }
  return result;
}
