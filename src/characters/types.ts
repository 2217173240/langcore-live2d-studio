import type { Creator } from './creator';
import type { ExpressionPreset, Live2DPartMeta } from '../types/live2d';
import type { RigHead9AxisConfig } from '../engine/head9Axis';
import type { RigPhysicsConfig } from '../engine/physicsChains';

declare const CHARACTER_ID_BRAND: unique symbol;

/** Branded character identifier created exclusively by the pack registry boundary. */
export type CharacterId = string & { readonly [CHARACTER_ID_BRAND]: true };

export type PackLocale = 'zh-CN' | 'zh-TW' | 'en' | 'ja' | 'ko';

export interface CharacterPackCopy {
  name: string;
  studioTitle: string;
  tagline: string;
  featureHint: string;
  keywords: string;
}

export interface EyeGazeConfig {
  irisX: number;
  irisUpY: number;
  irisDownY: number;
  pupilX: number;
  pupilUpY: number;
  pupilDownY: number;
  highlightMainX: number;
  highlightMainY: number;
  highlightSubX: number;
  highlightSubY: number;
}

export interface CharacterRenderConfig {
  bangsShadow?: {
    alpha: number;
    offsetY: number;
  };
  eyeGaze?: EyeGazeConfig;
  /**
   * Canvas y (0-1, like the rig's neckPivot) of the collar's top edge under the chin, for a
   * rig whose neck pivot sits inside a high collar. The neck bends only above it; the
   * collar below moves with the body.
   */
  collarTop?: number;
  /**
   * Upper lashes ride the eye white's closing lid and thin out, so the shut eye is the lash
   * itself; the closed-eye layer is then only used for smile-closed eyes. Lower lashes ride
   * the white's bottom edge the same way, so none of the face shows under a narrowed eye.
   */
  lashBend?: boolean;
  /**
   * Mouth outlines keep their drawn width as the mouth stretches: the open mouth's layers and
   * the rounded mouth get a vertex every pixel, and those near the outline keep their rest
   * distance to it, so A, I, E, O and U all show the same line.
   */
  mouthLine?: boolean;
}

export interface CharacterAvatarConfig {
  candidates: readonly string[];
  badgeStyle: 'icon' | 'portrait';
}

export type PropAttachAnchor =
  | 'head'
  | 'head_float'
  | 'hand_R'
  | 'hand_L'
  | 'shoulder_R'
  | 'shoulder_L';

/** Rig parts may also follow whichever hand holds them; pack props always name a side. */
export type PartAttachAnchor = PropAttachAnchor | 'hand';

export interface CharacterPropSpec {
  readonly id: string;
  readonly icon: string;
  readonly attach: PropAttachAnchor;
  readonly label: Partial<Record<PackLocale, string>> & {
    readonly 'zh-CN': string;
    readonly en: string;
  };
  readonly keywords: string;
  /** Optional part IDs hidden while this prop is equipped (e.g. swap a holding hand cleanly). */
  readonly hidesParts?: readonly string[];
}

export interface CharacterExpressionSpec extends ExpressionPreset {
  readonly partVisibility?: Record<string, boolean>;
  readonly keywords?: string;
}

export interface CharacterTransformSpec {
  readonly target: string;
  readonly icon: string;
  readonly label: Partial<Record<PackLocale, string>> & {
    readonly 'zh-CN': string;
    readonly en: string;
  };
  readonly keywords: string;
  readonly accent?: string;
  readonly flashColor?: string;
}

export interface CharacterRemoteSource {
  readonly repoSpec: string;
  readonly repoUrl: string;
  readonly author: string;
  readonly assetBaseUrl: string;
  readonly fallbackAssetBaseUrl?: string;
  /** Alternate CDN URL for `rig.json` paired with `fallbackAssetBaseUrl` so fallback stays same-origin. */
  readonly fallbackRigUrl?: string;
  /** True when loaded from a floating git ref (e.g. `main`) rather than an immutable tag or commit SHA. */
  readonly isFloatingRef?: boolean;
  /** Original floating branch/ref from the package spec (e.g. `main`), used to rebind same-repo absolute part URLs. */
  readonly floatingSourceRef?: string;
  /** Repo-root CDN base URL paired with `assetBaseUrl` (e.g. `https://cdn.jsdelivr.net/gh/owner/repo@<sha>`). */
  readonly repoBaseUrl?: string;
  /** Repo-root CDN base URL paired with `fallbackAssetBaseUrl`. */
  readonly fallbackRepoBaseUrl?: string;
}

export interface CharacterLocalSource {
  readonly sourceId: string;
  readonly label: string;
  readonly rigJson: unknown;
  /** Maps normalized part paths (e.g. `parts/tail_base.png` or `tail_base.png`) to client-side `blob:` URLs. */
  readonly assetUrls: ReadonlyMap<string, string>;
  /** Revokes all allocated `blob:` URLs when the local pack is unloaded. */
  readonly revoke: () => void;
}

export interface CharacterPack {
  readonly schema: 1;
  readonly creator?: Creator;
  readonly id: CharacterId;
  readonly order: number;
  readonly disabled?: boolean;
  /** Optional picker collection (e.g. `ai-girls`); packs without one are top-bar capsules. */
  readonly collection?: string;
  readonly accent: string;
  readonly assetBase: string;
  readonly rigUrl: string;
  readonly avatar: CharacterAvatarConfig;
  readonly render: CharacterRenderConfig;
  readonly props: readonly CharacterPropSpec[];
  readonly transform?: CharacterTransformSpec;
  readonly expressions?: readonly CharacterExpressionSpec[];
  readonly license: string;
  readonly i18n: Partial<Record<PackLocale, CharacterPackCopy>> & {
    readonly 'zh-CN': CharacterPackCopy;
    readonly en: CharacterPackCopy;
  };
  readonly remoteSource?: CharacterRemoteSource;
  readonly localSource?: CharacterLocalSource;
}

/** Capabilities derived purely from a loaded rig's parts — never hardcoded per character. */
export interface RigCapabilities {
  readonly ledGlow: boolean;
  readonly tail: boolean;
  readonly headFins: boolean;
  readonly catEars: boolean;
  readonly starryEyes: boolean;
  /** Torso layers carry a chest region that the local bust mesh-deform field can drive. */
  readonly bust: boolean;
  /** Rig declares opt-in 9-axis head data (3x3 Bezier grids, angleOpacity, or zShiftByAngleX). */
  readonly head9Axis: boolean;
}

/**
 * Resolved bust (chest) region in canvas pixels for the local mesh-deformation field.
 * `left` / `right` follow the character's own sides (same convention as eyeLCenter / eyeRCenter).
 */
export interface RigBustConfig {
  readonly left: readonly [number, number];
  readonly right: readonly [number, number];
  /** Elliptical influence radius [rx, ry] in pixels; the field falls to exactly zero at the rim. */
  readonly radius: readonly [number, number];
  /** Per-rig motion multiplier (flat chest ≈ 0.4, full ≈ 1.0). */
  readonly amount: number;
  /** True when the rig author placed the anchors; false when estimated from face landmarks. */
  readonly explicit: boolean;
}

/** Optional per-rig multiplier for head yaw/pitch/roll range (e.g. Q-chibi proportions). */
export interface RigHeadRangeConfig {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Optional localized chin/jaw mesh pull driven by `ParamMouthOpenY` across both `FACE_BASE`
 * and `FACE_EXTRA` (e.g. muzzle/chin layers), keeping vertices above `pivotY` rock-solid.
 */
export interface RigJawMeshConfig {
  readonly dropPx: number;
  readonly pivotY: number;
  readonly width: number;
  readonly bottomY?: number;
}

/** Gains on mouth inputs and geometry for the mouth shaping code. Omitted fields keep the schema-2 behavior. */
export interface RigMouthProfile {
  /** Fraction of mouth_cavity and mouth_teeth height, from the top, that stays fixed while the mouth opens. Range (0, 1). Default 0.24. */
  readonly hingeV?: number;
  /** Scales ParamMouthOpenY, ParamMouthUpperUp, and ParamMouthLowerDown. 0 keeps the cavity hidden. Range [0, 2]. Default 1. */
  readonly openGain?: number;
  /** Scales ParamMouthForm (smile and frown). Range [0, 2]. Default 1. */
  readonly formGain?: number;
  /** Scales funnel and pucker (O and U rounding). Range [0, 2]. Default 1. */
  readonly roundGain?: number;
  /** Scales press and shrug. Range [0, 2]. Default 1. */
  readonly pressGain?: number;
  /** Scales ParamMouthX. Range [0, 2]. Default 1. */
  readonly shiftGain?: number;
  /** Multiplies each fixed pixel offset in mouth shaping, such as the 4.2 px corner lift. Range (0, 4]. Default 1. */
  readonly pxScale?: number;
  /** Scales the fixed chin pull used when jawMesh is absent. 0 disables it, as for a visor. Range [0, 2]. Default 1. */
  readonly fallbackJawGain?: number;
}

/** Normalized schema-2 RigManifest with guaranteed pixel-space anchors and part pivots. */
export interface ParsedRigManifest {
  readonly faceTurn?: {
    readonly chinHeight: number;
    readonly neckJoin?: readonly [number, number];
  };
  readonly headRange?: RigHeadRangeConfig;
  readonly jawMesh?: RigJawMeshConfig;
  readonly mouth?: RigMouthProfile;
  /** Opt-in: lets dedicated `mouth_tongue_out` blep over a closed mouth without forcing `ParamMouthOpenY` open. */
  readonly mouthBlepClosed?: boolean;
  /** Declared pendulum chain frequencies and damping ratios; absent when the rig declares none. */
  readonly physics?: RigPhysicsConfig;
  readonly schema: 2;
  readonly packId: CharacterId;
  readonly contentHash: string;
  readonly modelName: string;
  readonly version: string;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly headPivot: readonly [number, number];
  readonly neckPivot: readonly [number, number];
  readonly eyeLCenter: readonly [number, number];
  readonly eyeRCenter: readonly [number, number];
  readonly mouthCenter: readonly [number, number];
  /** 原画唇线在画布上的顺时针角度。启用后，口型和眼睑沿角色自身的坐标轴开合。 */
  readonly expressionAxes?: { readonly openMouth: number; readonly closedMouth: number };
  readonly parts: Live2DPartMeta[];
  readonly bust: RigBustConfig | null;
  readonly head9Axis: RigHead9AxisConfig | null;
  readonly capabilities: RigCapabilities;
}

export type { RigHead9AxisConfig } from '../engine/head9Axis';
