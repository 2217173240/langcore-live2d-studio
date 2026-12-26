import type {
  CharacterId,
  CharacterRenderConfig,
  EyeGazeConfig,
  RigCapabilities,
  RigManifest,
} from 'banana-live2d-player';
import type { Creator } from './creator';
import type { ExpressionPreset } from '../types/live2d';

export type {
  CharacterId,
  CharacterRenderConfig,
  EyeGazeConfig,
  RigCapabilities,
};

/** The player resolves mirrors during parsing. Studio also needs their axis when saving the rig. */
export type ParsedRigManifest = RigManifest & { readonly mirrorAxisX?: number };

export type PackLocale = 'zh-CN' | 'zh-TW' | 'en' | 'ja' | 'ko';

export interface CharacterPackCopy {
  name: string;
  studioTitle: string;
  tagline: string;
  featureHint: string;
  keywords: string;
}

export interface CharacterAvatarConfig {
  candidates: readonly string[];
  badgeStyle: 'icon' | 'portrait';
}

export type PropAttachAnchor = 'head' | 'head_float' | 'hand_R' | 'hand_L' | 'shoulder_R' | 'shoulder_L';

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
  readonly packPath: string;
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

/** Pack id and transform target as written in pack.json, before any id is lowercased or renamed. */
export interface DeclaredPackIdentity {
  readonly id: string;
  readonly transformTarget?: string;
}

export interface CharacterLocalSource {
  readonly sourceId: string;
  readonly label: string;
  readonly rigJson: unknown;
  readonly declared?: DeclaredPackIdentity;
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
  /** Optional ids of head-area accessory parts (e.g. removable ribbons, headdresses) to opt into the one-tap outfit toggle, overriding the neck-height cutoff in `resolveOutfitAccessoryIds`. */
  readonly extraOutfitAccessoryIds?: readonly string[];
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
