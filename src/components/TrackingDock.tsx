import React, { useState } from 'react';
import { expressionLabel, findExpression } from '../characters/expressions';
import {
  ChevronDown,
  ChevronUp,
  Smile,
  Video,
  VideoOff,
  AlertCircle,
  Shield,
  Eye,
  Smartphone,
  Copy,
  Lock,
  Unlock,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { ObsBridgeStatus } from '../types/obsBridge';
import type { IPhoneBridgeStatus, TrackingSource } from '../types/live2d';
import { useI18n } from '../i18n/translations';
import {
  CameraFeed, ExpressionControls, GestureMenu, HeadReadout, TrackingActions, TrackingSliders, TrackingStatus,
  type CameraProps, type ExpressionProps,
} from './StudioControls';
import { isDockSourceTelemetryActive } from '../engine/trackingSourceState';

const SOURCES = [
  { id: 'webcam', label: 'sourceWebcam', icon: Video },
  { id: 'iphone', label: 'sourceIphoneVts', icon: Smartphone },
] as const;
const sourceOn = { background: 'var(--md-sys-color-primary-container)', color: 'var(--md-sys-color-on-primary-container)' };
const sourceOff = { background: 'transparent', color: 'var(--md-sys-color-on-surface-variant)' };
const addressStyle = {
  background: 'var(--md-sys-color-surface-container-lowest)',
  color: 'var(--md-sys-color-on-surface)',
  border: '1px solid var(--md-sys-color-outline-variant)',
};

interface IPhoneProps {
  iphoneBridgeAvailable: boolean | null;
  iphoneStatus: IPhoneBridgeStatus;
  iphoneIpInput: string;
  onChangeIphoneIpInput: (ip: string) => void;
  iphonePortInput: string;
  onChangeIphonePortInput: (port: string) => void;
  iphoneConnecting: boolean;
  onToggleIphoneConnect: () => void;
}

interface ObsProps {
  onCopyObsUrl: () => void;
  obsBridgeStatus?: ObsBridgeStatus;
  obsLockView?: boolean;
  onToggleObsLockView?: () => void;
}

interface TrackingDockProps extends CameraProps, ExpressionProps, IPhoneProps, ObsProps {
  trackingSource: TrackingSource;
  onChangeTrackingSource: (src: TrackingSource) => void;
}

const border = '1px solid var(--md-sys-color-outline-variant)';
const panel = { background: 'var(--md-sys-color-surface-container-low)', border };
const inactive = { background: 'var(--md-sys-color-surface-container)', color: sourceOff.color };
const labelClass = 'text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]';

function IphoneConnection(p: IPhoneProps) {
  const { t } = useI18n();
  const { connected, receiving, pps, pcIps, listenPort } = p.iphoneStatus;
  const disconnect = pps > 0 ? `${t.iphoneDisconnect} (${pps} FPS)` : t.iphoneDisconnect;
  const connectedLabel = receiving ? disconnect : t.iphoneWaitingData;
  const Icon = connected ? WifiOff : Wifi;
  return (
    <div className="rounded-[13px] p-2.5 flex flex-col gap-2 shrink-0" style={panel}>
      <div className="flex items-center justify-between gap-1 text-[10.5px]">
        <span className="font-medium text-[var(--md-sys-color-on-surface-variant)]">{t.iphoneIpLabel}</span>
        <span className="font-mono-num text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
          {pcIps[0] ? `PC ${pcIps[0]}` : `UDP ${listenPort || 11125}`}
        </span>
      </div>
      {p.iphoneBridgeAvailable === false && (
        <div className="flex items-start gap-1.5 p-2 rounded-[10px] text-[10.5px] leading-snug"
          style={{ background: 'var(--md-sys-color-surface-container-high)', color: sourceOff.color }}>
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--md-sys-color-primary)]" />
          <span>{t.iphoneBridgeLocalOnly}</span>
        </div>
      )}
      <div className="flex items-center gap-1.5">
        <input type="text" value={p.iphoneIpInput} onChange={e => p.onChangeIphoneIpInput(e.target.value)}
          placeholder={t.iphoneIpPlaceholder} style={addressStyle}
          className="flex-1 min-w-0 h-8 px-2.5 rounded-[10px] text-[12px] font-mono-num outline-none" />
        <input type="text" value={p.iphonePortInput} onChange={e => p.onChangeIphonePortInput(e.target.value)}
          placeholder="21412" aria-label="iPhone UDP Port" style={addressStyle}
          className="w-[58px] h-8 px-2 rounded-[10px] text-[11.5px] font-mono-num text-center outline-none shrink-0" />
      </div>
      <button type="button" onClick={p.onToggleIphoneConnect}
        disabled={p.iphoneConnecting || p.iphoneBridgeAvailable === false}
        className="md3-interactive w-full h-8.5 rounded-full text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
        style={{
          background: connected ? 'var(--md-sys-color-error-container)' : 'var(--md-sys-color-primary)',
          color: connected ? 'var(--md-sys-color-on-error-container)' : 'var(--md-sys-color-on-primary)',
          opacity: p.iphoneConnecting ? 0.7 : undefined,
        }}>
        <Icon className="w-3.5 h-3.5" />
        <span>{p.iphoneConnecting ? t.iphoneConnecting : connected ? connectedLabel : t.iphoneConnect}</span>
      </button>
    </div>
  );
}

const ObsTools = React.memo(function ObsTools({
  obsBridgeStatus: status, obsLockView: locked = false, onToggleObsLockView, onCopyObsUrl,
}: ObsProps) {
  const { t } = useI18n();
  const Icon = locked ? Lock : Unlock;
  const syncing = status?.available && status.obsCount > 0 && status.isPrimary !== false;
  return (
    <div className="rounded-[12px] p-2 flex flex-col gap-1.5 shrink-0" style={panel}>
      <div className="flex items-center justify-between gap-1.5">
        <span className="flex items-center gap-1.5 text-[10.5px] font-medium min-w-0">
          {syncing && <span className="w-1.5 h-1.5 rounded-full shrink-0 animate-pulse" style={{ background: '#6EF24C' }} />}
          <span className="truncate" style={{ color: syncing ? 'var(--md-sys-color-on-surface)' : sourceOff.color }}>
            {syncing ? `${t.obsSyncing} (${status.obsCount})` : t.obsMirrorLabel}
          </span>
        </span>
        {status?.available && onToggleObsLockView && (
          <button type="button" aria-pressed={locked} onClick={onToggleObsLockView}
            className="md3-interactive flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium cursor-pointer shrink-0"
            style={{ ...(locked ? sourceOn : inactive), border }}>
            <Icon className="w-2.5 h-2.5" />
            <span>{locked ? t.obsLockView : t.obsFollowView}</span>
          </button>
        )}
      </div>
      <button type="button" onClick={onCopyObsUrl}
        className="md3-interactive w-full h-7.5 rounded-full text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
        style={{ background: 'var(--md-sys-color-secondary-container)', color: 'var(--md-sys-color-on-secondary-container)' }}>
        <Copy className="w-3 h-3" />
        <span>{t.copyObsUrl}</span>
      </button>
    </div>
  );
});

export const TrackingDock: React.FC<TrackingDockProps> = React.memo((props) => {
  const {
    activeExpressionId, trackingConfig, onChangeTrackingConfig, telemetry, webcamActive,
    trackingSource, onChangeTrackingSource, iphoneStatus, onCopyObsUrl, obsBridgeStatus, obsLockView, onToggleObsLockView,
  } = props;
  const { t, locale } = useI18n();
  const [expressionsOpen, setExpressionsOpen] = useState(true);
  const [trackingOpen, setTrackingOpen] = useState(true);
  const preset = findExpression(activeExpressionId);
  const expressionName = preset ? expressionLabel(preset, locale, t.exprNames) : activeExpressionId;
  const cameraActive = webcamActive ?? telemetry.active;
  const trackingOn = isDockSourceTelemetryActive({
    trackingSource,
    cameraActive,
    iphoneConnected: iphoneStatus.connected,
    iphoneReceiving: iphoneStatus.receiving,
    telemetryActive: telemetry.active,
  });
  const activeTelemetry = trackingOn ? telemetry : null;
  const showCameraViewport = trackingOpen && trackingSource !== 'iphone';

  return (
    <aside
      data-tour="dock"
      className="fixed top-[76px] bottom-[76px] left-3 z-20 w-[264px] max-w-[calc(100vw-1.5rem)] flex flex-col gap-2.5 pointer-events-none"
    >
      {expressionsOpen ? (
      <section className="pointer-events-auto rounded-[20px] hig-material p-3 flex flex-col gap-2.5">
        <div className="flex items-center gap-1.5">
          <Smile className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" />
          <h2 className="text-[12.5px] font-semibold tracking-[-0.01em] flex-1">{t.expressions}</h2>
          <GestureMenu play={props.onPlayGesture} />
          <button
            type="button"
            onClick={() => setExpressionsOpen(false)}
            aria-label={t.expressions}
            data-tooltip={t.expressions}
            className="md3-interactive w-6 h-6 rounded-full flex items-center justify-center cursor-pointer shrink-0"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
        </div>

        <ExpressionControls controls={props} />
      </section>
      ) : (
        <button
          type="button"
          onClick={() => setExpressionsOpen(true)}
          aria-label={t.expressions}
          className="pointer-events-auto w-full h-11 px-3 rounded-[16px] hig-material flex items-center gap-2 cursor-pointer text-left shrink-0"
          style={{ color: 'var(--md-sys-color-on-surface)' }}
        >
          <Smile className="w-3.5 h-3.5 shrink-0 text-[var(--md-sys-color-primary)]" />
          <span className="text-[12px] font-semibold shrink-0">{t.expressions}</span>
          <span className="text-[11px] truncate" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
            {expressionName}
          </span>
          <ChevronDown className="w-3.5 h-3.5 ml-auto shrink-0" />
        </button>
      )}

      {/* Keep <section> and <video ref={videoRef}> mounted so collapsing never pauses/detaches webcam tracking */}
      <section
        className={
          trackingOpen
            ? 'relative pointer-events-auto flex-1 min-h-0 rounded-[20px] hig-material p-3 flex flex-col gap-2 overflow-y-auto studio-scroll'
            : 'relative pointer-events-auto w-full h-11 rounded-[16px] hig-material overflow-hidden shrink-0'
        }
      >
        {trackingOpen ? (
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Video className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)] shrink-0" />
              <h2 className="text-[12.5px] font-semibold tracking-[-0.01em] truncate">{t.tracking}</h2>
            </div>

            <div className="flex items-center gap-1.5">
              {activeTelemetry && <TrackingStatus telemetry={activeTelemetry} />}
              <button
                type="button"
                onClick={() => setTrackingOpen(false)}
                aria-label={t.tracking}
                aria-expanded={true}
                data-tooltip={t.tracking}
                className="md3-interactive w-6 h-6 rounded-full flex items-center justify-center cursor-pointer shrink-0"
                style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setTrackingOpen(true)}
            aria-label={t.tracking}
            aria-expanded={false}
            className="md3-interactive w-full h-full px-3 flex items-center gap-2 cursor-pointer text-left"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          >
            <Video className="w-3.5 h-3.5 shrink-0 text-[var(--md-sys-color-primary)]" />
            <span className="text-[12px] font-semibold shrink-0">{t.tracking}</span>
            <span className="text-[11px] truncate" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
              {activeTelemetry ? (activeTelemetry.faceDetected ? t.captured : t.waitingFace) : t.cameraOff}
            </span>
            <ChevronDown className="w-3.5 h-3.5 ml-auto shrink-0" />
          </button>
        )}

        {/* Tracking Source Switcher: Local Webcam vs iPhone VTube Studio ARKit 52 */}
        {trackingOpen && (
          <div
            className="grid grid-cols-2 p-0.5 rounded-full gap-0.5 shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container-high)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            {SOURCES.map(({ id, icon: Icon, label }) => (
              <button key={id} type="button" onClick={() => onChangeTrackingSource(id)}
                className="md3-interactive h-7 rounded-full text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                style={trackingSource === id ? sourceOn : sourceOff}>
                <Icon className="w-3 h-3" />
                <span>{t[label]}</span>
              </button>
            ))}
          </div>
        )}

        {/* Camera / Privacy Landmarks Viewport (always mounted with non-zero box so webcam stream survives collapse & tab toggle) */}
        <div
          aria-hidden={!showCameraViewport}
          className={
            showCameraViewport
              ? 'relative w-full aspect-[16/10] rounded-[13px] overflow-hidden shrink-0'
              : 'pointer-events-none absolute top-2 left-4 w-px h-px overflow-hidden opacity-[0.001]'
          }
          style={
            showCameraViewport
              ? {
                  background:
                    cameraActive && trackingConfig.privacyMode
                      ? 'radial-gradient(circle at 50% 45%, #162238 0%, #0a101c 100%)'
                      : 'var(--md-sys-color-surface-container-highest)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }
              : undefined
          }
        >
          <CameraFeed controls={props} visible={showCameraViewport} />

          {/* Privacy Mode Indicator Pill inside preview */}
          {showCameraViewport && cameraActive && trackingConfig.privacyMode && (
            <div
              className="absolute top-2 left-2 px-2 py-0.5 rounded-full text-[10px] font-medium flex items-center gap-1 pointer-events-none"
              style={{
                background: 'rgba(15, 23, 42, 0.72)',
                color: '#76CCF8',
                border: '1px solid rgba(118, 204, 248, 0.28)',
              }}
            >
              <Shield className="w-2.5 h-2.5" />
              <span>{t.privacyLandmarksOnly}</span>
            </div>
          )}

          {showCameraViewport && !cameraActive && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5">
              <VideoOff className="w-4 h-4 text-[var(--md-sys-color-on-surface-variant)] opacity-70" />
              <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                {t.cameraOff}
              </span>
            </div>
          )}
        </div>

        {trackingOpen && (
          <>
            {trackingSource === 'iphone' && <IphoneConnection {...props} />}
            <TrackingActions controls={props} trackingOn={trackingOn} webcam={trackingSource === 'webcam'} />
            <ObsTools {...{ obsBridgeStatus, obsLockView, onToggleObsLockView, onCopyObsUrl }} />
            {activeTelemetry && <HeadReadout telemetry={activeTelemetry} />}

            <div className="pt-1.5 border-t flex flex-col gap-0.5" style={{ borderColor: 'var(--hig-separator)' }}>
              <div className="flex items-center justify-between mb-0.5">
                <span className={labelClass}>{t.sensitivity}</span>
                {!trackingConfig.privacyMode && (
                  <button type="button"
                    onClick={() => onChangeTrackingConfig({ showLandmarks: !trackingConfig.showLandmarks })}
                    className="flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-md cursor-pointer"
                    style={trackingConfig.showLandmarks ? sourceOn : inactive}>
                    <Eye className="w-3 h-3" />
                    <span>{t.landmarks}</span>
                  </button>
                )}
              </div>
              <TrackingSliders config={trackingConfig} onChange={onChangeTrackingConfig} />
            </div>
          </>
        )}
      </section>
    </aside>
  );
});
