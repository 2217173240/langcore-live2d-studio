import React from 'react';
import { AlertCircle, CheckCircle2, Crosshair, FlipHorizontal2, Mic, MicOff, Shield, Shirt, Video, VideoOff } from 'lucide-react';
import { countWornOutfitAccessories } from '../characters/outfitAccessories';
import { resolvePropLabel } from '../characters/registry';
import type { CharacterPropSpec } from '../characters/types';
import { useI18n } from '../i18n/translations';
import { EXPRESSION_PRESETS, VOWEL_PRESETS, type FaceTrackingConfig, type ParamGroupId,
  type TrackingTelemetry, type VowelPreset } from '../types/live2d';
import { lazyTool } from './lazyTool';
import { StudioSlider } from './StudioSlider';
import { PARAM_GROUP_ORDER } from './studioPanelModel';
import { useStudioExtras } from './studioI18nExtras';
import { EXTRA_EXPRESSIONS, findExpression } from '../characters/expressions';
import { GESTURES } from '../characters/gestures';

const LayerEditor = lazyTool(async () => (await import('./StudioEditors')).LayerEditor);
const PhysicsEditor = lazyTool(async () => (await import('./StudioEditors')).PhysicsEditor);
const SpeechPanel = lazyTool(async () => (await import('./SpeechPanel')).SpeechPanel);
export const PARAM_GROUPS: readonly ParamGroupId[] = [...PARAM_GROUP_ORDER, 'physics'];

export type EditorProps = React.ComponentProps<typeof LayerEditor> & React.ComponentProps<typeof PhysicsEditor>;

export function PanelEditor({ tab, controls }: { tab: string; controls: EditorProps }) {
  if (tab === 'speech') return <SpeechPanel />;
  if (tab === 'physics') {
    const { capabilities, physicsConfig, onChangePhysics, onResetPhysics } = controls;
    return <PhysicsEditor {...{ capabilities, physicsConfig, onChangePhysics, onResetPhysics }} />;
  }
  if (tab !== 'parts') return null;
  const { manifest, partStates, onChangePartState, onTogglePartGroup, onResetParts,
    onExportRigJson, onExportCubism, cubismExportBusy } = controls;
  return <LayerEditor {...{ manifest, partStates, onChangePartState, onTogglePartGroup,
    onResetParts, onExportRigJson, onExportCubism, cubismExportBusy }} />;
}

export interface ExpressionProps {
  activeExpressionId: string;
  onSelectExpression: (id: string, strength?: number) => void;
  expressionStrength?: number;
  onPlayGesture?: (id: string) => void;
  activeVowelId: VowelPreset['id'] | null;
  onSelectVowel: (vowel: VowelPreset) => void;
  characterProps: readonly CharacterPropSpec[];
  partStates: EditorProps['partStates'];
  onToggleProp: (propId: string) => void;
  onToggleAllProps: (visible: boolean) => void;
  outfitAccessoryIds: readonly string[];
  onToggleOutfitAccessories: () => void;
}

export interface CameraProps {
  trackingConfig: FaceTrackingConfig;
  onChangeTrackingConfig: (patch: Partial<FaceTrackingConfig>) => void;
  telemetry: TrackingTelemetry;
  webcamActive?: boolean;
  cameraStarting: boolean;
  onToggleCamera: () => void;
  onCalibrate: () => void;
  onToggleAudioLipSync: () => void;
  audioActive: boolean;
  audioStarting: boolean;
  videoRef: React.Ref<HTMLVideoElement>;
  overlayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
}

const separator = { borderColor: 'var(--hig-separator)' };
const outline = '1px solid var(--md-sys-color-outline-variant)';
const surface = { background: 'var(--md-sys-color-surface-container)', color: 'var(--md-sys-color-on-surface)' };
function tone(name: 'primary' | 'secondary' | 'tertiary' | 'error') {
  return { background: `var(--md-sys-color-${name}-container)`, color: `var(--md-sys-color-on-${name}-container)` };
}
const primary = tone('primary'), secondary = tone('secondary'), tertiary = tone('tertiary'), error = tone('error');
const inactive = { ...surface, border: outline };
const expression = { ...primary, border: '1px solid var(--md-sys-color-primary)' };
const vowel = { ...secondary, border: '1px solid var(--md-sys-color-secondary)' };
const accessory = { ...tertiary, border: '1px solid var(--md-sys-color-tertiary)' };

export function GestureMenu({ play }: { play: ExpressionProps['onPlayGesture'] }) {
  const { locale } = useI18n();
  if (!play) return null;
  const [label, stop] = {
    'zh-CN': ['动作', '停止动作'], 'zh-TW': ['動作', '停止動作'], en: ['Gestures', 'Stop gesture'],
    ja: ['モーション', '停止'], ko: ['동작', '동작 중지'],
  }[locale];
  return (
    <select aria-label={label} value="" onChange={event => play(event.target.value === 'stop' ? '' : event.target.value)}
      style={inactive} className="h-7 w-[5.75rem] min-w-0 cursor-pointer rounded-[10px] px-1.5 text-[12px]">
      <option value="" disabled>{label}</option>
      {GESTURES.map(g => <option key={g.id} value={g.id}>{g.labels[locale]}</option>)}
      <option value="stop">{stop}</option>
    </select>
  );
}

// Exclude telemetry and unrelated panel state from the memoized subtree.
export function ExpressionControls({ controls, mobile = false }: { controls: ExpressionProps; mobile?: boolean }) {
  const { activeExpressionId, onSelectExpression, expressionStrength, activeVowelId, onSelectVowel, partStates,
    characterProps, onToggleProp, onToggleAllProps, outfitAccessoryIds, onToggleOutfitAccessories } = controls;
  return <ExpressionChoices {...{ mobile, activeExpressionId, onSelectExpression, expressionStrength, activeVowelId, onSelectVowel,
    partStates, characterProps, onToggleProp, onToggleAllProps, outfitAccessoryIds, onToggleOutfitAccessories }} />;
}

const ExpressionChoices = React.memo(function ExpressionChoices(p: ExpressionProps & { mobile: boolean }) {
  const { t, locale } = useI18n();
  const extras = useStudioExtras(locale);
  const { mobile, partStates, outfitAccessoryIds, characterProps } = p;
  const worn = countWornOutfitAccessories(outfitAccessoryIds, partStates);
  const outfitAction = worn ? extras.outfitAccessoriesOff : extras.outfitAccessoriesOn;
  const activeCount = characterProps.filter(prop => partStates[prop.id]?.visible).length;
  const allOn = activeCount === characterProps.length;
  const group = mobile ? 'flex flex-col gap-1.5' : 'pt-2 border-t flex flex-col gap-1.5';
  const button = 'md3-interactive flex items-center justify-center truncate cursor-pointer';
  const [more, strength] = {
    'zh-CN': ['更多表情', '强度'], 'zh-TW': ['更多表情', '強度'],
    en: ['More expressions', 'Intensity'], ja: ['ほかの表情', '強さ'], ko: ['표정 더보기', '강도'],
  }[locale];
  const extra = EXTRA_EXPRESSIONS.find(e => e.id === p.activeExpressionId);
  return (
    <>
      <div className={mobile ? 'grid grid-cols-4 gap-1.5' : 'grid grid-cols-2 gap-1.5'}>
        {EXPRESSION_PRESETS.map(preset => {
          const active = p.activeExpressionId === preset.id;
          return (
            <button key={preset.id} type="button" aria-pressed={active}
              onClick={() => p.onSelectExpression(preset.id)} style={active ? expression : inactive}
              className={`${button} text-[12px] font-medium ${mobile ? 'h-10 px-1.5 rounded-[12px]' : 'h-8 px-2.5 rounded-[11px]'}`}>
              {t.exprNames[preset.id] ?? preset.nameZh}
            </button>
          );
        })}
      </div>
      {p.expressionStrength !== undefined && (
        <div className="flex items-center gap-2">
          <select aria-label={more} className="w-24 min-w-0 cursor-pointer rounded-[10px] px-1.5 h-8 text-[12px]"
            style={extra ? expression : inactive} value={extra?.id ?? ''}
            onChange={event => p.onSelectExpression(event.target.value)}>
            <option disabled value="">{more}</option>
            {EXTRA_EXPRESSIONS.map(e => <option key={e.id} value={e.id}>{e.labels[locale]}</option>)}
          </select>
          <label className="flex-1 min-w-0 text-[11px] tabular-nums">
            <span className="flex justify-between">{strength}<span>{Math.round(p.expressionStrength * 100)}%</span></span>
            <input type="range" className="studio-slider block w-full" aria-label={strength}
              min={0} max={100} value={Math.round(p.expressionStrength * 100)}
              disabled={p.activeExpressionId === 'default' || !findExpression(p.activeExpressionId)}
              onChange={event => p.onSelectExpression(p.activeExpressionId, event.target.valueAsNumber / 100)} />
          </label>
        </div>
      )}
      <div className={group} style={mobile ? undefined : separator}>
        <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
          {mobile ? t.vowelsAiueo : t.vowels}
        </span>
        <div className={mobile ? 'grid grid-cols-6 gap-1.5' : 'grid grid-cols-6 gap-1'}>
          {VOWEL_PRESETS.map(v => {
            const active = p.activeVowelId === v.id;
            return (
              <button key={v.id} type="button" aria-pressed={active} onClick={() => p.onSelectVowel(v)}
                style={active ? vowel : inactive}
                className={`${button} font-semibold px-0.5 ${mobile ? 'h-10 rounded-[11px] text-[11.5px]' : 'h-8 rounded-[10px] text-[11px]'}`}>
                {v.id === 'REST' ? t.vowelRest : v.label}
              </button>
            );
          })}
        </div>
      </div>
      {outfitAccessoryIds.length > 0 && (
        <div className={`flex items-center justify-between ${mobile ? 'gap-2' : 'pt-2 border-t gap-1.5'}`}
          style={mobile ? undefined : separator}>
          <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)] truncate">
            {extras.outfitAccessoriesTitle} ({worn}/{outfitAccessoryIds.length})
          </span>
          <button type="button" data-testid="outfit-accessories-toggle" aria-pressed={!worn}
            onClick={p.onToggleOutfitAccessories} data-tooltip={mobile ? undefined : `${outfitAction} (A)`}
            className={`md3-interactive rounded-full font-semibold cursor-pointer flex items-center shrink-0 ${mobile
              ? 'h-9 px-3.5 text-[11.5px] gap-1.5' : 'h-7 px-2.5 text-[11px] gap-1'}`}
            style={worn ? primary : secondary}>
            <Shirt className={mobile ? 'w-3.5 h-3.5' : 'w-3 h-3'} />
            <span>{outfitAction}</span>
          </button>
        </div>
      )}
      {characterProps.length > 0 && (
        <div className={group} style={mobile ? undefined : separator}>
          <div className={`flex items-center justify-between ${mobile ? 'gap-2' : 'gap-1'}`}>
            <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              {extras.propsTitle}{activeCount ? ` (${activeCount}/${characterProps.length})` : ''}
            </span>
            <button type="button" onClick={() => p.onToggleAllProps(!allOn)}
              className={`md3-interactive py-0.5 rounded-full font-semibold cursor-pointer ${mobile
                ? 'px-2.5 text-[10.5px]' : 'px-2 text-[10px]'}`} style={allOn ? secondary : primary}>
              {allOn ? extras.propsAllOff : extras.propsAllOn}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {characterProps.map(prop => {
              const active = !!partStates[prop.id]?.visible;
              const label = resolvePropLabel(prop, locale);
              return (
                <button key={prop.id} type="button" aria-pressed={active} onClick={() => p.onToggleProp(prop.id)}
                  data-tooltip={mobile ? undefined : label} style={active ? accessory : inactive}
                  className={`md3-interactive font-medium cursor-pointer flex items-center gap-1.5 truncate ${mobile
                    ? 'h-9 px-2.5 rounded-[11px] text-[11.5px]' : 'h-7.5 px-2 rounded-[10px] text-[11px]'}`}>
                  <span className={`leading-none shrink-0 ${mobile ? 'text-[13px]' : 'text-[12.5px]'}`} aria-hidden="true">{prop.icon}</span>
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
});

// Keep the pair mounted even when the camera panel is collapsed.
export function CameraFeed({ controls: p, visible, mobile = false }: {
  controls: CameraProps; visible: boolean; mobile?: boolean;
}) {
  const { mirror, privacyMode, showLandmarks } = p.trackingConfig;
  const active = p.webcamActive ?? p.telemetry.active;
  const transform = mirror ? 'scaleX(-1)' : 'none';
  return <>
    <video ref={p.videoRef} playsInline autoPlay muted
      className={mobile ? 'w-full h-full object-cover' : 'w-full h-full object-cover transition-opacity duration-200'}
      style={{ transform, opacity: active && !privacyMode ? 1 : 0 }} />
    <canvas ref={p.overlayCanvasRef} width={mobile ? 240 : 320} height={mobile ? 150 : 200}
      className="absolute inset-0 w-full h-full pointer-events-none"
      style={{ transform, opacity: visible && active && (showLandmarks || privacyMode) ? 1 : 0 }} />
  </>;
}

export function TrackingStatus({ telemetry: { faceDetected, fps } }: Pick<CameraProps, 'telemetry'>) {
  const { t } = useI18n();
  return (
    <span className="font-mono-num text-[10px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1"
      style={faceDetected ? tertiary : error}>
      {faceDetected ? <><CheckCircle2 className="w-3 h-3" />{fps > 0 ? `${fps} FPS` : t.captured}</> : t.waitingFace}
    </span>
  );
}

export function HeadReadout({ telemetry, mobile = false }: Pick<CameraProps, 'telemetry'> & { mobile?: boolean }) {
  const angles = { YAW: telemetry.headYaw, PITCH: telemetry.headPitch, ROLL: telemetry.headRoll };
  return (
    <div className={`grid grid-cols-3 gap-1 p-1.5 text-center ${mobile ? 'rounded-[12px]' : 'rounded-[11px]'}`}
      style={{ background: 'var(--md-sys-color-surface-container)' }}>
      {Object.entries(angles).map(([label, value]) => (
        <div key={label}>
          <div className="text-[9px] text-[var(--md-sys-color-on-surface-variant)]">{label}</div>
          <div className="font-mono-num text-[11px] font-semibold">{value.toFixed(1)}°</div>
        </div>
      ))}
    </div>
  );
}

export function TrackingActions({ controls: p, mobile = false, trackingOn, webcam = true }: {
  controls: CameraProps; mobile?: boolean; trackingOn: boolean; webcam?: boolean;
}) {
  const { t } = useI18n();
  const { trackingConfig: config, onChangeTrackingConfig: change, telemetry,
    audioActive, audioStarting, cameraStarting } = p;
  const active = p.webcamActive ?? telemetry.active;
  const CameraIcon = active ? VideoOff : Video;
  const camera = (
    <button type="button" onClick={p.onToggleCamera} data-camera-panel={mobile ? undefined : ''}
      aria-busy={cameraStarting}
      className={`md3-interactive rounded-full font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${mobile
        ? 'flex-1 h-10 text-[13px]' : 'w-full h-8.5 text-[12px] shrink-0'}`}
      style={{
        background: active ? error.background : 'var(--md-sys-color-primary)',
        color: active ? error.color : 'var(--md-sys-color-on-primary)',
        opacity: cameraStarting ? 0.7 : 1,
      }}>
      <CameraIcon className={mobile ? 'w-4 h-4' : 'w-3.5 h-3.5'} />
      <span>{cameraStarting ? t.cancelTracking : active ? t.stopTracking : mobile ? t.startFrontTracking : t.startTracking}</span>
    </button>
  );
  const actions = [
    { id: 'privacy', label: t.privacy, icon: Shield, pressed: config.privacyMode, tone: primary,
      click: () => change({ privacyMode: !config.privacyMode }), tooltip: t.privacyLandmarksOnly },
    { id: 'calibrate', label: t.calibrate, icon: Crosshair, disabled: !trackingOn, click: p.onCalibrate },
    { id: 'mirror', label: t.mirror, icon: FlipHorizontal2, pressed: config.mirror, tone: secondary,
      click: () => change({ mirror: !config.mirror }) },
    { id: 'audio', label: audioStarting ? t.cancelMic : t.audioLipSync, icon: audioActive ? Mic : MicOff,
      pressed: audioActive, tone: tertiary, busy: audioStarting, click: p.onToggleAudioLipSync },
  ];
  return <>
    {telemetry.error && (
      <div className={`flex items-start gap-1.5 p-2 rounded-[11px] text-[11px] ${mobile ? '' : 'leading-snug'}`} style={error}>
        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        <span role="alert">{telemetry.error}</span>
      </div>
    )}
    {webcam && (mobile ? <div className="flex items-center gap-2">{camera}</div> : camera)}
    <div className={`grid grid-cols-4 ${mobile ? 'gap-1.5' : 'gap-1'}`}>
      {actions.map(({ id, icon: Icon, label, pressed, click, disabled, busy, tooltip, tone }) => (
        <button type="button" key={id}
          aria-pressed={pressed} disabled={disabled} aria-busy={busy} data-tooltip={tooltip} onClick={click}
          className={`md3-interactive flex flex-col items-center justify-center gap-0.5 font-medium cursor-pointer disabled:opacity-40 ${mobile
            ? 'h-11 rounded-[12px] text-[10.5px]' : 'py-1.5 rounded-[11px] text-[10px]'}`}
          style={{ ...(pressed ? tone : surface), border: outline }}>
          <Icon className="w-3.5 h-3.5" />
          <span className="truncate max-w-full px-0.5">{label}</span>
        </button>
      ))}
    </div>
  </>;
}

export const TrackingSliders = React.memo(function TrackingSliders({ config, onChange }: {
  config: FaceTrackingConfig; onChange: CameraProps['onChangeTrackingConfig'];
}) {
  const { t } = useI18n();
  return <>
    <StudioSlider label={t.smoothing} value={config.smoothing} min={0.05} max={0.85} step={0.02}
      defaultValue={0.35} onChange={value => onChange({ smoothing: value })} />
    <StudioSlider label={t.headGain} value={config.headSensitivity} min={0.5} max={2} step={0.05}
      defaultValue={1.15} onChange={value => onChange({ headSensitivity: value })} />
    <StudioSlider label={t.exprGain} value={config.mouthSensitivity} min={0.5} max={2} step={0.05}
      defaultValue={1.15} onChange={value => onChange({ mouthSensitivity: value, eyeSensitivity: value })} />
  </>;
});
