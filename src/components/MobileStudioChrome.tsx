import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  Compass,
  Ellipsis,
  Gem,
  WandSparkles,
  Hand,
  Layers,
  Maximize2,
  RotateCcw,
  Undo2,
  Redo2,
  Sliders,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Video,
  Volume2,
  Wind,
  X,
} from 'lucide-react';
import { SAR_CARD_COPY } from '../sarCard/sarCardI18n';
import type { CharacterId, ParamGroupId, ParamId, TrackingMode } from '../types/live2d';
import { CharacterSwitcher } from './CharacterSwitcher';
import { filterParamDefinitionsForCapabilities, type ParamDisplay } from './studioPanelModel';
import { ParamSliderRow } from './StudioSlider';
import {
  CameraFeed, ExpressionControls, GestureMenu, HeadReadout, PanelEditor, PARAM_GROUPS,
  TrackingActions, TrackingSliders, TrackingStatus,
  type CameraProps, type EditorProps, type ExpressionProps,
} from './StudioControls';
import { useI18n } from '../i18n/translations';
import { BrandLink } from './BrandLinkWithGuide';
import { WorkshopShelf } from './WorkshopShelf';

export type MobileSheetId = (typeof DOCK_TABS)[number]['id'] | null;

interface MobileStudioChromeProps extends ExpressionProps, CameraProps, EditorProps {
  activeCharacterId: CharacterId;
  onSelectCharacter: (id: CharacterId) => void;
  characterLoading?: boolean;
  revealGroup?: ParamGroupId;
  auxiliaryOpen: boolean;
  activeSheet: MobileSheetId;
  onChangeSheet: (sheet: MobileSheetId) => void;
  trackingMode: TrackingMode;
  onChangeMode: (mode: TrackingMode) => void;
  gyroActive?: boolean;
  onResetView: () => void;
  quickActions: React.ReactNode;
  weChatButton: React.ReactNode;
  onOpenTools: () => void;
  holoCardOpen?: boolean;
  onToggleHoloCard?: () => void;
  sarCardOpen?: boolean;
  onToggleSarCard?: () => void;
  params: ParamDisplay;
  onChangeParam: (id: ParamId, value: number) => void;
  onResetParams: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}

const MODE_ITEMS = [
  { id: 'cursor', icon: Hand }, { id: 'gyro', icon: Compass }, { id: 'demo', icon: Sparkles },
  { id: 'webcam', icon: Video }, { id: 'manual', icon: SlidersHorizontal },
] as const;

const DOCK_TABS = [
  { id: 'expr', label: 'expressions', title: 'expressionsTitle', icon: Smile },
  { id: 'tracking', label: 'tracking', title: 'liveTracking', icon: Video },
  { id: 'speech', label: 'speechTab', title: 'speechTitle', icon: Volume2 },
  { id: 'params', label: 'tabParams', title: 'tabParams', icon: Sliders },
  { id: 'parts', label: 'tabParts', title: 'tabParts', icon: Layers },
  { id: 'physics', label: 'tabPhysics', title: 'physicsEngine', icon: Wind },
] as const;

export const MobileStudioChrome: React.FC<MobileStudioChromeProps> = React.memo((props) => {
  const {
    activeCharacterId, onSelectCharacter, characterLoading = false, capabilities, revealGroup,
    auxiliaryOpen, activeSheet, onChangeSheet, trackingMode, onChangeMode, gyroActive = false,
    onResetView, quickActions, weChatButton, onOpenTools, holoCardOpen = false, onToggleHoloCard,
    sarCardOpen = false, onToggleSarCard, trackingConfig, onChangeTrackingConfig,
    telemetry, webcamActive, params, onChangeParam, onResetParams, canUndo, canRedo, onUndo, onRedo,
  } = props;
  const { locale, t, getModeLabel } = useI18n();
  const activeTab = DOCK_TABS.find(tab => tab.id === activeSheet);
  const [paramGroup, setParamGroup] = useState<ParamGroupId>('head');
  useLayoutEffect(() => {
    if (revealGroup) setParamGroup(revealGroup);
  }, [revealGroup]);
  const sheetDragStartY = useRef<number | null>(null);

  const cameraActive = webcamActive ?? telemetry.active;
  const showPiP = cameraActive;
  const pipExpanded = activeSheet === 'tracking';

  const handleHeaderTouchStart = (e: React.TouchEvent) => {
    sheetDragStartY.current = e.touches[0].clientY;
  };

  const handleHeaderTouchEnd = (e: React.TouchEvent) => {
    if (sheetDragStartY.current === null) return;
    const dy = e.changedTouches[0].clientY - sheetDragStartY.current;
    sheetDragStartY.current = null;
    if (dy > 42) {
      onChangeSheet(null);
    }
  };

  return (
    <>
      {/* 1. Compact Apple HIG Mobile Top Bar */}
      <header
        data-tour="header"
        data-editing={!!activeSheet || auxiliaryOpen || undefined}
        data-camera={showPiP || undefined}
        className="studio-mobile-header pointer-events-auto fixed left-2.5 right-2.5 z-30 h-12 px-2.5 rounded-[16px] hig-material flex items-center justify-between gap-1.5 overflow-visible"
        style={{ top: 'max(8px, env(safe-area-inset-top))' }}
      >
        <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <BrandLink compact />
          <CharacterSwitcher
            activeCharacterId={activeCharacterId}
            onSelectCharacter={onSelectCharacter}
            compact
            loading={characterLoading}
          />
        </div>

        {weChatButton}
        {quickActions}
        <div className="flex items-center gap-1 shrink-0">
          {[
            { title: t.holoCardModeTooltip, active: holoCardOpen, action: onToggleHoloCard, icon: Gem },
            { title: SAR_CARD_COPY[locale].tooltip, active: sarCardOpen, action: onToggleSarCard, icon: WandSparkles },
          ].map(({ title, active, action, icon: Icon }) => action && (
            <button key={title} type="button" onClick={action} aria-pressed={active}
              aria-label={title} data-tooltip={title}
              className="md3-interactive w-11 h-11 rounded-full flex items-center justify-center cursor-pointer"
              style={{
                background: active ? 'var(--md-sys-color-primary)' : 'var(--md-sys-color-surface-container)',
                color: active ? 'var(--md-sys-color-on-primary)' : 'var(--md-sys-color-on-surface)',
              }}>
              <Icon className="w-5 h-5" />
            </button>
          ))}
          <button type="button" aria-label={t.moreTools} aria-haspopup="dialog" onClick={onOpenTools}
            className="studio-more md3-interactive"><Ellipsis size={20} /></button>
        </div>
      </header>

      {/* 2. Persistent Webcam / Privacy Landmarks Floating PiP (NEVER unmounts <video>!) */}
      <div
        onClick={() => {
          if (activeSheet !== 'tracking') onChangeSheet('tracking');
        }}
        role={showPiP && !pipExpanded ? 'button' : undefined}
        aria-label={showPiP ? t.liveTracking : undefined}
        aria-hidden={!showPiP}
        tabIndex={showPiP && !pipExpanded ? 0 : undefined}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onChangeSheet('tracking');
          }
        }}
        data-editing={!!activeSheet || auxiliaryOpen || undefined}
        className="mobile-camera pointer-events-auto fixed right-2.5 z-25 rounded-[14px] overflow-hidden transition-all duration-200"
        style={{
          top: 'calc(max(8px, env(safe-area-inset-top)) + 56px)',
          width: showPiP ? (pipExpanded ? '116px' : '96px') : '1px',
          height: showPiP ? (pipExpanded ? '72px' : '60px') : '1px',
          opacity: showPiP ? 1 : 0,
          pointerEvents: showPiP ? 'auto' : 'none',
          background:
            cameraActive && trackingConfig.privacyMode
              ? 'radial-gradient(circle at 50% 45%, #162238 0%, #0a101c 100%)'
              : 'var(--md-sys-color-surface-container-highest)',
          border: showPiP ? '1px solid var(--hig-glass-border)' : 'none',
          boxShadow: showPiP ? 'var(--hig-shadow-md)' : 'none',
        }}
      >
        <CameraFeed controls={props} visible={showPiP} mobile />
        {cameraActive && (
          <div
            className="absolute top-1 left-1 px-1.5 py-0.5 rounded-full text-[9px] font-mono-num font-semibold flex items-center gap-1"
            style={{
              background: 'rgba(10, 16, 28, 0.72)',
              color: telemetry.faceDetected ? '#6EF24C' : '#FFB4AB',
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{ background: telemetry.faceDetected ? '#6EF24C' : '#FFB4AB' }}
            />
            {trackingConfig.privacyMode ? t.privacy : telemetry.faceDetected ? telemetry.fps || t.captured : t.waitingFace}
          </div>
        )}
      </div>

      {!activeSheet && !auxiliaryOpen && !holoCardOpen && (
        <WorkshopShelf placement="mobile" />
      )}

      {/* 3. Quick Floating Mode Switcher Pill (visible when no bottom sheet is open) */}
      {!activeSheet && !auxiliaryOpen && (
        <div
          data-tour="hud"
          className="mobile-modes pointer-events-auto fixed left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5"
          style={{ bottom: 'calc(max(10px, env(safe-area-inset-bottom)) + 68px)' }}
        >
          <div
            className="flex items-center p-1 rounded-full hig-material gap-0.5"
            role="group"
            aria-label={t.trackingMode}
          >
            {MODE_ITEMS.map((item) => {
              const active = trackingMode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  aria-label={getModeLabel(item.id, true)}
                  onClick={() => onChangeMode(item.id)}
                  className="md3-interactive relative flex items-center gap-1 px-2.5 h-8 rounded-full text-[11px] font-medium cursor-pointer whitespace-nowrap"
                  style={{
                    background: active ? 'var(--md-sys-color-primary)' : 'transparent',
                    color: active
                      ? 'var(--md-sys-color-on-primary)'
                      : 'var(--md-sys-color-on-surface-variant)',
                  }}
                >
                  <item.icon className="w-3.5 h-3.5" />
                  <span className="truncate">{getModeLabel(item.id, true)}</span>
                  {item.id === 'gyro' && gyroActive && (
                    <span
                      className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full"
                      style={{ background: active ? '#6EF24C' : '#238626' }}
                    />
                  )}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onResetView}
            aria-label={t.recenter}
            className="md3-interactive w-10 h-10 rounded-full hig-material flex items-center justify-center cursor-pointer shrink-0"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 4. Non-Blocking Translucent Bottom Sheet (Character stays visible above!) */}
      {activeSheet && (
        <section
          aria-label={t.controlPanel}
          className="studio-sheet pointer-events-auto fixed left-2.5 right-2.5 z-25 rounded-[22px] hig-material-elevated mobile-sheet-enter flex flex-col overflow-hidden"
          style={{
            bottom: 'calc(max(10px, env(safe-area-inset-bottom)) + 66px)',
            maxHeight: '42dvh',
          }}
        >
          {/* Apple HIG Grab Handle + Sheet Header (swipe down to dismiss) */}
          <div
            className="pt-2 pb-1.5 px-3.5 border-b flex flex-col gap-1.5 shrink-0 touch-none"
            style={{ borderColor: 'var(--hig-separator)' }}
            onTouchStart={handleHeaderTouchStart}
            onTouchEnd={handleHeaderTouchEnd}
          >
            <div className="w-9 h-1 rounded-full mx-auto bg-[var(--md-sys-color-outline)] opacity-35" />
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h2 className="text-[13px] font-semibold leading-tight">
                  {activeTab && t[activeTab.title]}
                </h2>
                {activeSheet === 'tracking' && cameraActive && <TrackingStatus telemetry={telemetry} />}
                {activeSheet === 'expr' && <GestureMenu play={props.onPlayGesture} />}
              </div>

              <div className="flex items-center shrink-0 gap-0.5 studio-sheet-actions">
                {activeSheet !== 'tracking' && activeSheet !== 'speech' && (
                  <>
                    <button type="button" aria-label={t.undo} disabled={!canUndo} onClick={onUndo}>
                      <Undo2 size={16} />
                    </button>
                    <button type="button" aria-label={t.redo} disabled={!canRedo} onClick={onRedo}>
                      <Redo2 size={16} />
                    </button>
                  </>
                )}
                {activeSheet === 'params' && (
                  <button
                    type="button"
                    onClick={onResetParams}
                    aria-label={t.reset}
                    className="md3-interactive flex items-center gap-1 px-2.5 h-7 rounded-full text-[11px] font-medium cursor-pointer"
                    style={{
                      background: 'var(--md-sys-color-surface-container-high)',
                      color: 'var(--md-sys-color-on-surface)',
                    }}
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span className="max-[380px]:hidden">{t.reset}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onChangeSheet(null)}
                  aria-label={t.closePanel}
                  className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer"
                  style={{
                    background: 'var(--md-sys-color-surface-container-high)',
                    color: 'var(--md-sys-color-on-surface-variant)',
                  }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Sheet Scrollable Content */}
          <div key={activeSheet} className="flex-1 overflow-y-auto studio-scroll p-3 overscroll-contain">
            {activeSheet === 'expr' && (
              <div className="flex flex-col gap-3">
                <ExpressionControls controls={props} mobile />
              </div>
            )}

            {activeSheet === 'tracking' && (
              <div className="flex flex-col gap-2.5">
                <TrackingActions controls={props} mobile trackingOn={cameraActive} />
                {cameraActive && <HeadReadout telemetry={telemetry} mobile />}
                <div className="flex flex-col gap-0.5">
                  <TrackingSliders config={trackingConfig} onChange={onChangeTrackingConfig} />
                </div>
              </div>
            )}

            {/* TAB: Parameters (Categorized horizontal pills for fast thumb navigation) */}
            {activeSheet === 'params' && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-1 overflow-x-auto pb-1 no-scrollbar">
                  {PARAM_GROUPS.map((id) => {
                    const active = paramGroup === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setParamGroup(id)}
                        className="md3-interactive px-3 h-7.5 rounded-full text-[11.5px] font-medium shrink-0 cursor-pointer"
                        style={{
                          background: active
                            ? 'var(--md-sys-color-primary-container)'
                            : 'var(--md-sys-color-surface-container)',
                          color: active
                            ? 'var(--md-sys-color-on-primary-container)'
                            : 'var(--md-sys-color-on-surface-variant)',
                          border: active
                            ? '1px solid var(--md-sys-color-primary)'
                            : '1px solid var(--md-sys-color-outline-variant)',
                        }}
                      >
                        {t.paramGroups[id]}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-col gap-0.5">
                  {filterParamDefinitionsForCapabilities(paramGroup, capabilities).map((def) => (
                    <ParamSliderRow key={def.id} def={def} params={params} onChangeParam={onChangeParam} />
                  ))}
                </div>
              </div>
            )}

            <PanelEditor tab={activeSheet} controls={props} />
          </div>
        </section>
      )}

      {/* 5. MD3 Floating Bottom Navigation Dock */}
      <nav
        data-tour="tabs"
        aria-label={t.mobileToolbar}
        className="pointer-events-auto fixed left-2.5 right-2.5 z-30 h-[56px] px-1.5 rounded-[20px] hig-material grid grid-cols-6 items-center"
        style={{ bottom: 'max(10px, env(safe-area-inset-bottom))' }}
      >
        {DOCK_TABS.map((tabItem) => {
          const active = activeSheet === tabItem.id;
          const dockLabel = t[tabItem.label];
          const shortLabel =
            tabItem.id === 'expr' ? t.dockExpressions
              : tabItem.id === 'tracking' ? t.dockTracking
              : tabItem.id === 'params' && locale === 'ja' ? '調整'
              : dockLabel;
          return (
            <button
              key={tabItem.id}
              type="button"
              aria-expanded={active}
              aria-label={shortLabel === dockLabel ? dockLabel : `${shortLabel} · ${dockLabel}`}
              onClick={() => onChangeSheet(active ? null : tabItem.id)}
              className="md3-interactive h-full min-w-0 flex flex-col items-center justify-center gap-0.5 cursor-pointer relative"
              style={{
                color: active
                  ? 'var(--md-sys-color-primary)'
                  : 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              <span
                className="w-12 max-w-full h-7 rounded-full flex items-center justify-center transition-colors relative"
                style={{
                  background: active
                    ? 'var(--md-sys-color-primary-container)'
                    : 'transparent',
                  color: active
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'inherit',
                }}
              >
                <tabItem.icon className="w-[18px] h-[18px]" />
                {tabItem.id === 'tracking' && cameraActive && (
                  <span
                    className="absolute top-1 right-2.5 w-2 h-2 rounded-full"
                    style={{ background: telemetry.faceDetected ? '#49C936' : '#BA1A1A' }}
                  />
                )}
              </span>
              <span className="text-[10.5px] font-medium leading-none truncate max-w-full px-0.5">
                {shortLabel}
              </span>
            </button>
          );
        })}
      </nav>

    </>
  );
});
