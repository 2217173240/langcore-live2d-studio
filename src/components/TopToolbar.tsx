import React from 'react';
import {
  Camera,
  CircleHelp,
  Compass,
  Download,
  Upload,
  EyeOff,
  Gem,
  Grid3X3,
  Link2,
  Layers,
  Music2,
  MousePointer2,
  Moon,
  Palette,
  PictureInPicture2,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Users,
  Ribbon,
  Video,
  WandSparkles,
} from 'lucide-react';
import type { CharacterId, RenderOptions, TrackingMode } from '../types/live2d';
import { useI18n } from '../i18n/translations';
import { LanguageSwitcher } from './LanguageSwitcher';
import {
  BrandLinkWithGuide,
  BilibiliLogoIcon,
  BILIBILI_URL,
  DiscordLogoIcon,
  DISCORD_URL,
  GitHubLogoIcon,
  GITHUB_REPO_URL,
  QQLogoIcon,
  QQ_GROUP_URL,
  XLogoIcon,
  X_POST_URL,
} from './BrandLinkWithGuide';
import { CharacterSwitcher } from './CharacterSwitcher';
import { md3BackdropLabel, type Md3Backdrop } from '../stage/md3Backdrops';
import { STAGE_COPY } from '../stage/stageI18n';
import { ACCESSORY_COPY } from '../accessories/accessoryI18n';
import { OptionMenu, type MusicChoice } from './OptionMenu';
import { SAR_CARD_COPY } from '../sarCard/sarCardI18n';

interface TopToolbarProps {
  activeCharacterId: CharacterId;
  onSelectCharacter: (id: CharacterId) => void;
  characterLoading?: boolean;
  showMeshWireframe: boolean;
  backgroundStyle: RenderOptions['backgroundStyle'];
  hasCustomBackground?: boolean;
  /** The MD3 baseline backdrop on stage right now, or null when another background is showing. */
  md3Backdrop?: Md3Backdrop | null;
  onCycleMd3Background?: () => void;
  onRestoreBackground?: () => void;
  castOpen?: boolean;
  castCount?: number;
  onToggleCast?: () => void;
  accessoryOpen?: boolean;
  accessoryCount?: number;
  onToggleAccessories?: () => void;
  onUploadBackground: () => void;
  onChangeRenderOptions: (patch: Partial<RenderOptions>) => void;
  musicChoice: MusicChoice;
  hasCustomMusic?: boolean;
  onChangeMusic: (choice: MusicChoice) => void;
  onUploadMusic: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onSnapshot: () => void;
  onExportLook: () => void;
  onImportLook: () => void;
  onCopyShareUrl: () => void;
  holoCardOpen?: boolean;
  onToggleHoloCard?: () => void;
  /** 语核酱 SAR 3D card overlay (src/sarCard). */
  sarCardOpen?: boolean;
  onToggleSarCard?: () => void;
  petBridgeAvailable?: boolean;
  petOpen?: boolean;
  petBusy?: boolean;
  onTogglePet?: () => void;
  miniStageAvailable?: boolean;
  miniStageOpen?: boolean;
  miniStageBusy?: boolean;
  onToggleMiniStage?: () => void;
  onReplayTour?: () => void;
  onToggleChrome?: () => void;
}

const MODE_ITEMS: Array<{ id: TrackingMode; icon: React.ReactNode }> = [
  { id: 'cursor', icon: <MousePointer2 className="w-3.5 h-3.5" /> },
  { id: 'gyro', icon: <Compass className="w-3.5 h-3.5" /> },
  { id: 'demo', icon: <Sparkles className="w-3.5 h-3.5" /> },
  { id: 'webcam', icon: <Video className="w-3.5 h-3.5" /> },
  { id: 'manual', icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
];

interface DesktopModeCapsuleProps {
  trackingMode: TrackingMode;
  onChangeMode: (mode: TrackingMode) => void;
  faceDetected: boolean;
  gyroActive?: boolean;
}

export const DesktopModeCapsule: React.FC<DesktopModeCapsuleProps> = React.memo(
  ({ trackingMode, onChangeMode, faceDetected, gyroActive = false }) => {
    const { getModeLabel } = useI18n();
    return (
      <nav
        aria-label="Mode"
        className="h-10 px-1 rounded-full hig-material flex items-center gap-0.5 shrink-0"
      >
        {MODE_ITEMS.map((item) => {
          const active = trackingMode === item.id;
          const label = getModeLabel(item.id);
          const showLiveDot =
            (item.id === 'webcam' && faceDetected) || (item.id === 'gyro' && gyroActive);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeMode(item.id)}
              aria-label={label}
              data-tooltip={label}
              className="md3-interactive relative flex items-center justify-center w-8 h-8 rounded-full cursor-pointer"
              style={{
                background: active ? 'var(--md-sys-color-primary)' : 'transparent',
                color: active
                  ? 'var(--md-sys-color-on-primary)'
                  : 'var(--md-sys-color-on-surface-variant)',
                boxShadow: active ? 'var(--hig-shadow-sm)' : 'none',
              }}
            >
              {item.icon}
              {showLiveDot && (
                <span
                  className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full"
                  style={{ background: active ? '#6EF24C' : '#238626' }}
                />
              )}
            </button>
          );
        })}
      </nav>
    );
  },
);

const BG_CYCLE: Array<RenderOptions['backgroundStyle']> = ['studio', 'dark', 'transparent', 'chroma'];

export const TopToolbar: React.FC<TopToolbarProps> = React.memo(
  ({
    activeCharacterId,
    onSelectCharacter,
    characterLoading = false,
    showMeshWireframe,
    backgroundStyle,
    hasCustomBackground = false,
    md3Backdrop = null,
    onCycleMd3Background,
    onRestoreBackground,
    castOpen = false,
    castCount = 1,
    onToggleCast,
    accessoryOpen = false,
    accessoryCount = 0,
    onToggleAccessories,
    onUploadBackground,
    onChangeRenderOptions,
    musicChoice,
    hasCustomMusic = false,
    onChangeMusic,
    onUploadMusic,
    theme,
    onToggleTheme,
    onSnapshot,
    onExportLook,
    onImportLook,
    onCopyShareUrl,
    holoCardOpen = false,
    onToggleHoloCard,
    sarCardOpen = false,
    onToggleSarCard,
    petBridgeAvailable = false,
    petOpen = false,
    petBusy = false,
    onTogglePet,
    miniStageAvailable = false,
    miniStageOpen = false,
    miniStageBusy = false,
    onToggleMiniStage,
    onReplayTour,
    onToggleChrome,
  }) => {
    const { t, getBgLabel, locale } = useI18n();
    const stageCopy = STAGE_COPY[locale];
    const backgroundItems = [
      ...BG_CYCLE.map((id) => ({
        id,
        label: getBgLabel(id),
        active: backgroundStyle === id,
        onSelect: () => onChangeRenderOptions({ backgroundStyle: id }),
      })),
      ...(hasCustomBackground
        ? [{
            id: 'image',
            label: getBgLabel('image'),
            active: backgroundStyle === 'image',
            onSelect: () => onChangeRenderOptions({ backgroundStyle: 'image' }),
          }]
        : []),
      {
        id: 'upload',
        label: t.uploadBg,
        onSelect: onUploadBackground,
      },
    ];
    const musicItems = [
      {
        id: 'default',
        label: t.musicDefault,
        active: musicChoice === 'default',
        onSelect: () => onChangeMusic('default'),
      },
      ...(hasCustomMusic
        ? [{
            id: 'custom',
            label: t.musicCustom,
            active: musicChoice === 'custom',
            onSelect: () => onChangeMusic('custom'),
          }]
        : []),
      {
        id: 'upload',
        label: t.musicUpload,
        onSelect: onUploadMusic,
      },
      {
        id: 'off',
        label: t.musicOff,
        active: musicChoice === 'off',
        onSelect: () => onChangeMusic('off'),
      },
    ];
    return (
      <header
        data-tour="header"
        className="fixed top-3 left-3 right-3 z-30 h-13 px-3 rounded-[18px] hig-material flex items-center justify-between gap-2"
      >
        {/* Left: Brand Link + Character Switcher Capsule */}
        <div className="flex items-center gap-2 shrink-0 pl-1">
          <BrandLinkWithGuide suppressGuide={holoCardOpen || sarCardOpen} />
          <CharacterSwitcher
            activeCharacterId={activeCharacterId}
            onSelectCharacter={onSelectCharacter}
            loading={characterLoading}
          />
        </div>

        {/* Right: Stage Actions + Utilities */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onChangeRenderOptions({ showMeshWireframe: !showMeshWireframe })}
            className="md3-interactive flex items-center gap-1.5 h-8.5 px-2.5 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: showMeshWireframe
                ? 'var(--md-sys-color-secondary-container)'
                : 'var(--md-sys-color-surface-container)',
              color: showMeshWireframe
                ? 'var(--md-sys-color-on-secondary-container)'
                : 'var(--md-sys-color-on-surface-variant)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
            aria-label={t.wireframe}
            data-tooltip={`${t.wireframe} (W)`}
          >
            <Grid3X3 className="w-3.5 h-3.5" />
            <span className="hidden min-[1440px]:inline">{t.wireframe}</span>
          </button>

          <OptionMenu
            ariaLabel={t.switchBg}
            icon={<Layers className="w-3.5 h-3.5" />}
            label={getBgLabel(backgroundStyle)}
            highlighted={backgroundStyle === 'image'}
            items={backgroundItems}
          />

          {/* Both backdrop buttons stay out of windows under 1100px, where the toolbar has no room
              left; the command palette still offers them there. */}
          {onCycleMd3Background && (
            <button
              type="button"
              data-bg-md3-cycle=""
              onClick={onCycleMd3Background}
              aria-label={t.bgMd3Cycle}
              data-tooltip={
                md3Backdrop ? `${t.bgMd3Cycle} · ${md3BackdropLabel(md3Backdrop)}` : t.bgMd3Cycle
              }
              className="md3-interactive relative w-8.5 h-8.5 rounded-full hidden min-[1100px]:flex items-center justify-center cursor-pointer shrink-0"
              style={{
                background: md3Backdrop
                  ? 'var(--md-sys-color-primary-container)'
                  : 'var(--md-sys-color-surface-container)',
                color: md3Backdrop
                  ? 'var(--md-sys-color-on-primary-container)'
                  : 'var(--md-sys-color-on-surface-variant)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
            >
              <Palette className="w-3.5 h-3.5" />
              {md3Backdrop && (
                <span
                  aria-hidden="true"
                  className="absolute right-0 bottom-0 w-2.5 h-2.5 rounded-full"
                  style={{
                    background: md3Backdrop.color,
                    border: '1px solid var(--md-sys-color-outline)',
                  }}
                />
              )}
            </button>
          )}

          {md3Backdrop && onRestoreBackground && (
            <button
              type="button"
              data-bg-restore=""
              onClick={onRestoreBackground}
              aria-label={t.bgRestore}
              data-tooltip={t.bgRestore}
              className="md3-interactive w-8.5 h-8.5 rounded-full hidden min-[1100px]:flex items-center justify-center cursor-pointer shrink-0"
              style={{
                background: 'var(--md-sys-color-surface-container)',
                color: 'var(--md-sys-color-on-surface-variant)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}

          {onToggleCast && (
            <button
              type="button"
              data-stage-cast-toggle=""
              onClick={onToggleCast}
              aria-pressed={castOpen}
              className="md3-interactive flex items-center gap-1.5 h-8.5 px-2.5 rounded-full text-[12px] font-medium cursor-pointer"
              style={{
                background: castOpen || castCount > 1
                  ? 'var(--md-sys-color-primary-container)'
                  : 'var(--md-sys-color-surface-container)',
                color: castOpen || castCount > 1
                  ? 'var(--md-sys-color-on-primary-container)'
                  : 'var(--md-sys-color-on-surface-variant)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
              aria-label={stageCopy.castTitle}
              data-tooltip={stageCopy.castTitle}
            >
              <Users className="w-3.5 h-3.5" />
              <span className="hidden min-[1440px]:inline">{stageCopy.castButton}</span>
              {castCount > 1 && <span className="tabular-nums">{castCount}</span>}
            </button>
          )}

          {onToggleAccessories && (
            <button
              type="button"
              data-accessory-library-toggle=""
              onClick={onToggleAccessories}
              aria-pressed={accessoryOpen}
              className="md3-interactive flex items-center gap-1.5 h-8.5 px-2.5 rounded-full text-[12px] font-medium cursor-pointer"
              style={{
                background: accessoryOpen || accessoryCount > 0
                  ? 'var(--md-sys-color-primary-container)'
                  : 'var(--md-sys-color-surface-container)',
                color: accessoryOpen || accessoryCount > 0
                  ? 'var(--md-sys-color-on-primary-container)'
                  : 'var(--md-sys-color-on-surface-variant)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
              aria-label={ACCESSORY_COPY[locale].title}
              data-tooltip={ACCESSORY_COPY[locale].title}
            >
              <Ribbon className="w-3.5 h-3.5" />
              <span className="hidden min-[1440px]:inline">{ACCESSORY_COPY[locale].button}</span>
              {accessoryCount > 0 && <span className="tabular-nums">{accessoryCount}</span>}
            </button>
          )}

          <OptionMenu
            ariaLabel={t.music}
            icon={<Music2 className="w-3.5 h-3.5" />}
            label={t.music}
            highlighted={musicChoice !== 'off'}
            items={musicItems}
          />

          <button
            type="button"
            onClick={onCopyShareUrl}
            className="md3-interactive flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface-variant)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
            data-tooltip={t.shareLink}
            aria-label={t.shareLink}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span className="hidden min-[1440px]:inline">{t.shareLink}</span>
          </button>

          {onToggleHoloCard && (
            <button
              type="button"
              onClick={onToggleHoloCard}
              aria-pressed={holoCardOpen}
              className="md3-interactive flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-medium cursor-pointer whitespace-nowrap"
              style={{
                background: holoCardOpen
                  ? 'var(--md-sys-color-primary)'
                  : 'var(--md-sys-color-surface-container)',
                color: holoCardOpen
                  ? 'var(--md-sys-color-on-primary)'
                  : 'var(--md-sys-color-on-surface-variant)',
                border: holoCardOpen
                  ? '1px solid var(--md-sys-color-primary)'
                  : '1px solid var(--md-sys-color-outline-variant)',
                boxShadow: holoCardOpen ? 'var(--hig-shadow-sm)' : 'none',
              }}
              aria-label={t.holoCardModeTooltip}
              data-tooltip={t.holoCardModeTooltip}
            >
              <Gem className="w-3.5 h-3.5" />
              <span className="hidden min-[1440px]:inline">{t.holoCardMode}</span>
            </button>
          )}

          {onToggleSarCard && (
            <button
              type="button"
              onClick={onToggleSarCard}
              aria-pressed={sarCardOpen}
              className="md3-interactive flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-medium cursor-pointer whitespace-nowrap"
              style={{
                background: sarCardOpen ? 'var(--md-sys-color-primary)' : 'var(--md-sys-color-surface-container)',
                color: sarCardOpen ? 'var(--md-sys-color-on-primary)' : 'var(--md-sys-color-on-surface-variant)',
                border: sarCardOpen
                  ? '1px solid var(--md-sys-color-primary)'
                  : '1px solid var(--md-sys-color-outline-variant)',
                boxShadow: sarCardOpen ? 'var(--hig-shadow-sm)' : 'none',
              }}
              aria-label={SAR_CARD_COPY[locale].tooltip}
              data-tooltip={SAR_CARD_COPY[locale].tooltip}
            >
              <WandSparkles className="w-3.5 h-3.5" />
              <span className="hidden min-[1440px]:inline">{SAR_CARD_COPY[locale].button}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onSnapshot}
            className="md3-interactive flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: 'var(--md-sys-color-primary-container)',
              color: 'var(--md-sys-color-on-primary-container)',
            }}
            aria-label={t.snapshot}
            data-tooltip={t.snapshot}
          >
            <Camera className="w-3.5 h-3.5" />
            <span className="hidden min-[1440px]:inline">{t.snapshot}</span>
          </button>

          <button
            type="button"
            onClick={onExportLook}
            className="md3-interactive flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface-variant)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
            aria-label={t.exportLook}
            data-tooltip={t.exportLook}
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden min-[1440px]:inline">{t.exportLook}</span>
          </button>

          <button
            type="button"
            onClick={onImportLook}
            className="md3-interactive flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface-variant)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
            aria-label={t.importLook}
            data-tooltip={t.importLook}
          >
            <Upload className="w-3.5 h-3.5" />
            <span className="hidden min-[1440px]:inline">{t.importLook}</span>
          </button>

          {petBridgeAvailable && onTogglePet ? (
            <button
              type="button"
              disabled={petBusy}
              onClick={onTogglePet}
              className="md3-interactive flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-medium cursor-pointer disabled:opacity-60 whitespace-nowrap"
              style={{
                background: petOpen
                  ? 'var(--md-sys-color-primary)'
                  : 'var(--md-sys-color-secondary-container)',
                color: petOpen
                  ? 'var(--md-sys-color-on-primary)'
                  : 'var(--md-sys-color-on-secondary-container)',
                boxShadow: petOpen ? 'var(--hig-shadow-sm)' : 'none',
              }}
              aria-label={petOpen ? t.petRecall : t.petMode}
              data-tooltip={petOpen ? t.petRecall : t.petMode}
            >
              <PictureInPicture2 className="w-3.5 h-3.5" />
              <span className="hidden min-[1440px]:inline">{petOpen ? t.petRunning : t.petMode}</span>
              {petOpen && (
                <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: '#6EF24C' }} />
              )}
            </button>
          ) : (
            miniStageAvailable &&
            onToggleMiniStage && (
              <button
                type="button"
                disabled={miniStageBusy}
                onClick={onToggleMiniStage}
                className="md3-interactive flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-medium cursor-pointer disabled:opacity-60 whitespace-nowrap"
                style={{
                  background: miniStageOpen
                    ? 'var(--md-sys-color-primary)'
                    : 'var(--md-sys-color-secondary-container)',
                  color: miniStageOpen
                    ? 'var(--md-sys-color-on-primary)'
                    : 'var(--md-sys-color-on-secondary-container)',
                  boxShadow: miniStageOpen ? 'var(--hig-shadow-sm)' : 'none',
                }}
                aria-label={miniStageOpen ? t.miniStageRecall : t.miniStageTooltip}
                data-tooltip={miniStageOpen ? t.miniStageRecall : t.miniStageTooltip}
              >
                <PictureInPicture2 className="w-3.5 h-3.5" />
                <span className="hidden min-[1440px]:inline">
                  {miniStageOpen ? t.miniStageRunning : t.miniStageMode}
                </span>
                {miniStageOpen && (
                  <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: '#6EF24C' }} />
                )}
              </button>
            )
          )}

          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.githubTooltip}
            data-tooltip={t.githubTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <GitHubLogoIcon />
          </a>

          <a
            href={BILIBILI_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.biliTooltip}
            data-tooltip={t.biliTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <BilibiliLogoIcon />
          </a>

          <a
            href={X_POST_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.xPostTooltip}
            data-tooltip={t.xPostTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <XLogoIcon />
          </a>

          <a
            href={QQ_GROUP_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.qqTooltip}
            data-tooltip={t.qqTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <QQLogoIcon />
          </a>

          <a
            href={DISCORD_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.discordTooltip}
            data-tooltip={t.discordTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <DiscordLogoIcon />
          </a>

          <LanguageSwitcher />

          {onToggleChrome && (
            <button
              type="button"
              onClick={onToggleChrome}
              aria-label={t.hideChrome}
              data-tooltip={`${t.hideChrome} (H)`}
              className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
              style={{
                background: 'var(--md-sys-color-surface-container)',
                color: 'var(--md-sys-color-on-surface)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
            >
              <EyeOff className="w-4 h-4" />
            </button>
          )}

          {onReplayTour && (
            <button
              type="button"
              onClick={onReplayTour}
              aria-label={t.tourReplay}
              data-tooltip={t.tourReplay}
              className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
              style={{
                background: 'var(--md-sys-color-surface-container)',
                color: 'var(--md-sys-color-on-surface)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
            >
              <CircleHelp className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={t.toggleTheme}
            data-tooltip={`${t.toggleTheme} (D)`}
            className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>
    );
  }
);
