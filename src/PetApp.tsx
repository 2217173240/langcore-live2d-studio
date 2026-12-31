import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createDefaultParams,
  createDefaultTrackingConfig,
  mergeTrackingConfig,
  type FaceTrackingConfig,
  type ParamValues,
  type PhysicsConfig,
  type RenderOptions,
  type TrackingMode,
  type TrackingTelemetry,
} from './types/live2d';
import {
  CHARACTER_PACKS,
  DEFAULT_CHARACTER_ID,
  findCharacterPack,
  getCharacterPack,
  resolvePackCopy,
} from './characters/registry';
import { listExpressionPresets, resolveExpressionPreset } from './characters/expressions';
import { configureRigPhysics } from './characters/rigPhysics';
import { composePartStates, resolveEffectivePartVisibility } from './characters/partVisibility';
import { Live2DPhysicsEngine, Live2DWebGLRenderer } from 'banana-live2d-player';
import { parseStudioRig } from './characters/studioRig';
import { AudioLipSyncAnalyzer } from 'banana-live2d-player/lipsync';
import {
  createMicLipEnvelopeState,
  stepMicLipSpeed,
} from './engine/micLipEnvelope';
import { clearHeldPose, createHeldPose, stepHeldPose } from './engine/heldPose';
import { WebcamFaceTracker } from 'banana-live2d-player/tracking';
import type { CharacterPack } from './characters/types';
import type { Observation } from './types/duplexPrimitives';
import {
  shouldSuppressPetContextMenu,
  type PetBridgeMessage,
  type PetCharacterOption,
  type PetLiveFrame,
  type PetMainAction,
  type PetPartStateMap,
  type PetRuntimeStatus,
  type PetSyncState,
} from './types/petBridge';
import { AgentDriverEngine, installationAppearance } from './engine/agentDriver';
import { AgentHostAdapter, type AppearancePatch } from './engine/agentHostAdapter';
import { createRecordingCanvas } from './engine/recordingCanvas';
import { attachDevVoiceLab } from './engine/devVoiceLab';
import { writePetAutoExpressionEnabled } from './engine/petAutoExpression';
import { PetBridgeSocket } from './bridge/petBridgeClient';
import {
  applyPetManualPatch,
  buildPetExpressionTarget,
  resolvePetCameraEndedState,
  switchPetCharacterPose,
} from './bridge/petPlayback';
import {
  beginPetInteractiveResize,
  computeNormalizedContactUv,
  createPetHitTestCache,
  createPetResizeDeferState,
  evaluatePetHitTest,
  GESTURE_MOVE_IPC_THROTTLE_MS,
  invalidatePetHitTestCache,
  normalizePetWheelDeltaY,
  notePetViewportResize,
  resetPetResizeDeferState,
  resolvePetRenderSizeOverride,
  shouldStartPetDrag,
  type PetHitTestEvaluation,
  type PetHitTestOptions,
} from './bridge/petPerformance';
import {
  applyDemoMotionParams,
  HostRenderFrame,
  petFocusTarget,
  stepAgentDriverInto,
  stepCursorGazeInto,
  stepExpressionTarget,
} from './hooks/renderLoopCore';
import { useStudioRenderLoop } from './hooks/useStudioRenderLoop';
import { cameraErrorKey, hasLiveVideoTrack, inspectForegroundWebcamState } from './hooks/webcamRecovery';
import { LOCALES, useI18n } from './i18n/translations';

const DEFAULT_PHYSICS: PhysicsConfig = {
  enabled: true,
  hairStiffness: 1.0,
  hairDamping: 0.72,
  eyeJellyIntensity: 1.15,
  clothIntensity: 1.15,
  earBounce: 1.1,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: true,
  breathSpeed: 1.0,
  breathAmp: 1.0,
  autoBlink: true,
  blinkInterval: 3.4,
  ledPulse: true,
};

const DEFAULT_TRACKING_CONFIG: FaceTrackingConfig = createDefaultTrackingConfig({
  showLandmarks: false,
});

type PetMediaStatus = Partial<Pick<PetRuntimeStatus, 'webcamActive' | 'audioActive'>>;

interface PendingPetRig {
  id: string;
  revision: number;
}

const PET_RENDER_OPTIONS: RenderOptions = {
  showMeshWireframe: false,
  showPivots: false,
  showBounds: false,
  head9AxisEnabled: true,
  backgroundStyle: 'transparent',
  zoom: 1.06,
  panX: 0,
  panY: -0.04,
};

const IDLE_TELEMETRY: TrackingTelemetry = {
  active: false,
  fps: 0,
  faceDetected: false,
  confidence: 0,
  headYaw: 0,
  headPitch: 0,
  headRoll: 0,
  jawOpen: 0,
  eyeBlinkL: 0,
  eyeBlinkR: 0,
};

function getInitialCharacterId(): string {
  return new URLSearchParams(window.location.search).get('character') || DEFAULT_CHARACTER_ID;
}

function pointInElement(el: HTMLElement | null, x: number, y: number, pad = 6): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
}

// Chromium logs missing routes in the page even for caught fetches. Keep the optional
// voice POST off the renderer thread and reuse one sender for the life of this Pet.
function createContactSender(): Worker {
  const script = new Blob([`
    self.onmessage = ({ data }) => {
      fetch(data.url, {
        method: 'POST', mode: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data.observation),
        signal: AbortSignal.timeout(data.observation.ttlMs)
      }).catch(() => {});
    };
  `], { type: 'text/javascript' });
  const url = URL.createObjectURL(script);
  try {
    return new Worker(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function PetApp() {
  const { locale, setLocale, t } = useI18n();
  // Callbacks read translations here so a language change never reconnects the bridge or stops the camera
  const tRef = useRef(t);
  tRef.current = t;
  const localeRef = useRef(locale);
  localeRef.current = locale;

  // The independent window can only load packs installed in its own registry.
  const characters = useMemo<PetCharacterOption[]>(
    () =>
      CHARACTER_PACKS.map((c) => ({
        id: c.id,
        name: resolvePackCopy(c, locale).name,
        rigUrl: c.rigUrl,
      })),
    [locale]
  );

  const [characterId, setCharacterId] = useState<string>(getInitialCharacterId);
  const [agentTarget, setAgentTarget] = useState<string | null>(null);
  const pendingRig = useRef<PendingPetRig | null>(null);
  const activePack = findCharacterPack(agentTarget ?? characterId);
  const [trackingMode, setTrackingMode] = useState<TrackingMode>('cursor');
  const [visible, setVisible] = useState(true);
  const [clickThroughLocked, setClickThroughLocked] = useState(false);
  const [captureProtected, setCaptureProtected] = useState(false);
  const [captureProtectionSupported, setCaptureProtectionSupported] = useState(true);
  const [mainStateHydrated, setMainStateHydrated] = useState<boolean>(
    () => typeof window === 'undefined' || !window.petAPI?.getMainState
  );
  const [ctrlUnlockReady, setCtrlUnlockReady] = useState(false);
  const [petToast, setPetToast] = useState<string | null>(null);
  const [webcamActive, setWebcamActive] = useState(false);
  const [audioActive, setAudioActive] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [loading, setLoading] = useState(true);
  const [rendererError, setRendererError] = useState<string | null>(null);
  const [rendererRetryTick, setRendererRetryTick] = useState(0);
  const [rigError, setRigError] = useState<string | null>(null);
  const [rigRetryTick, setRigRetryTick] = useState(0);
  const [contextRestoreTick, setContextRestoreTick] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const resizeGripRef = useRef<HTMLDivElement | null>(null);
  const errorChipRef = useRef<HTMLDivElement | null>(null);
  const rendererErrorRef = useRef<string | null>(null);
  rendererErrorRef.current = rendererError;
  const rigErrorRef = useRef<string | null>(null);
  rigErrorRef.current = rigError;

  const rendererRef = useRef<Live2DWebGLRenderer | null>(null);
  const drawnRigRef = useRef<ReturnType<Live2DWebGLRenderer['getManifest']>>(null);
  const physicsRef = useRef<Live2DPhysicsEngine>(new Live2DPhysicsEngine());
  const trackerRef = useRef<WebcamFaceTracker>(new WebcamFaceTracker());
  const audioRef = useRef<AudioLipSyncAnalyzer>(new AudioLipSyncAnalyzer());
  const micLipStateRef = useRef(createMicLipEnvelopeState());
  const socketRef = useRef<PetBridgeSocket | null>(null);
  const bridgeConnectedRef = useRef(false);
  const contactSenderRef = useRef<Worker | null>(null);
  const agentDriverRef = useRef<AgentDriverEngine | null>(null);
  const agentHostRef = useRef<AgentHostAdapter<HTMLCanvasElement | undefined> | null>(null);
  const hostFrame = useMemo(() => new HostRenderFrame(), []);
  const expressionPresets = listExpressionPresets(activePack);
  useEffect(() => {
    hostFrame.resetCharacter();
  }, [hostFrame, characterId, activePack]);
  useEffect(() => {
    const api = window.petAPI;
    let live = true;
    let changed = false;
    const off = api?.onWindowGeometryChanged?.(geometry => {
      changed = true;
      hostFrame.updateGeometry(geometry);
    });
    void api?.getWindowGeometry?.().then(geometry => {
      if (live && !changed && geometry) hostFrame.updateGeometry(geometry);
    }).catch(error => console.warn('Pet window geometry unavailable', error));
    if (!off) window.addEventListener('resize', hostFrame.invalidateView);
    return () => {
      live = false;
      off?.();
      window.removeEventListener('resize', hostFrame.invalidateView);
    };
  }, [hostFrame]);
  const characterIdRef = useRef(characterId);
  characterIdRef.current = characterId;

  const manualParamsRef = useRef<ParamValues>(createDefaultParams());
  const targetParamsRef = useRef<ParamValues | null>(null);
  const trackingModeRef = useRef<TrackingMode>('cursor');
  const cursorEyesOnlyRef = useRef<boolean>(false);
  const holdLastPoseRef = useRef<boolean>(false);
  const heldPoseRef = useRef(createHeldPose());
  const trackingConfigRef = useRef<FaceTrackingConfig>(DEFAULT_TRACKING_CONFIG);
  const captureFpsSyncedRef = useRef(false);
  const physicsConfigRef = useRef<PhysicsConfig>(DEFAULT_PHYSICS);
  const petRenderOptionsRef = useRef<RenderOptions>({ ...PET_RENDER_OPTIONS });
  const partStatesRef = useRef<PetPartStateMap>({});
  const exprPartOverridesRef = useRef<Record<string, boolean>>({});
  const rigDefaultsRef = useRef<Record<string, boolean>>({});
  const rigOpacitiesRef = useRef<Record<string, number>>({});
  const activeExpressionIdRef = useRef<string>('default');
  const remoteFrameRef = useRef<PetLiveFrame | null>(null);
  const petTelemetryAccumRef = useRef<number>(0);

  const webcamActiveRef = useRef(false);
  webcamActiveRef.current = webcamActive;
  const audioActiveRef = useRef(false);
  audioActiveRef.current = audioActive;
  const clickThroughLockedRef = useRef(false);
  clickThroughLockedRef.current = clickThroughLocked;
  const hoveredRef = useRef(false);
  hoveredRef.current = hovered;
  const [pageHidden, setPageHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  const rendering = mainStateHydrated && visible && !pageHidden;
  const renderingRef = useRef(rendering);
  renderingRef.current = rendering;
  useEffect(() => {
    if (!rendering) hostFrame.setFocusPoint(null);
  }, [hostFrame, rendering]);
  useEffect(() => {
    const sync = () => {
      if (document.hidden) {
        renderingRef.current = false;
        hostFrame.setFocusPoint(null);
      }
      setPageHidden(document.hidden);
    };
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => document.removeEventListener('visibilitychange', sync);
  }, [hostFrame]);
  const ctrlPressedRef = useRef(false);
  const hasNativeCtrlPollingRef = useRef(true);
  const ctrlUnlockReadyRef = useRef(false);
  ctrlUnlockReadyRef.current = ctrlUnlockReady;
  const suppressContextMenuUntilRef = useRef(0);

  const pendingPointerRef = useRef<{
    pointerId: number;
    target: HTMLDivElement;
    startX: number;
    startY: number;
    startedAtMs: number;
    dragging: boolean;
  } | null>(null);
  const isResizingRef = useRef(false);
  const wheelZoomHideTimerRef = useRef<number | null>(null);
  const showResizeGripRef = useRef(false);
  const [isResizing, setIsResizing] = useState(false);
  const hoverHideTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastPassthroughRef = useRef<boolean>(true);
  const lastPassthroughCtrlArmedRef = useRef<boolean>(false);
  const hitTestCacheRef = useRef(createPetHitTestCache());
  const trailingHitTimerRef = useRef<number | null>(null);
  const latestPointerRef = useRef({
    x: 0,
    y: 0,
    insideBounds: false,
    ctrlPressed: false,
  });
  const resizeDeferRef = useRef(createPetResizeDeferState());
  const lastGestureMoveIpcRef = useRef<number>(0);
  const cursorGazeInputRef = useRef<Parameters<typeof stepCursorGazeInto>[1]>({
    cursorTarget: { x: 0, y: 0 },
    pointerClient: null,
    eyeAnchor: null,
    eyesOnly: false,
  });
  const webcamStartPromiseRef = useRef<Promise<void> | null>(null);
  const audioStartPromiseRef = useRef<Promise<void> | null>(null);
  const publishStatusRef = useRef<(overrides?: PetMediaStatus) => void>(() => {});
  const loadFailedRef = useRef(t.loadFailed);
  loadFailedRef.current = t.loadFailed;
  const errorTelemetrySentRef = useRef(false);

  useEffect(() => {
    document.title = '';
  }, []);

  const showPetToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setPetToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setPetToast(null);
    }, 1500);
  }, []);

  const publishStatus = useCallback(
    (overrides?: PetMediaStatus) => {
      const nextWebcam = overrides?.webcamActive ?? webcamActive;
      const nextAudio = overrides?.audioActive ?? audioActive;

      window.petAPI?.syncTrayState({
        characterId,
        characters,
        webcamActive: nextWebcam,
        audioActive: nextAudio,
        menuLabels: t.petMenu,
      });

      // A browser preview has no desktop process or tray state to publish.
      if (!window.petAPI || !mainStateHydrated || !findCharacterPack(characterId)) return;

      socketRef.current?.send({
        type: 'pet:status',
        status: {
          available: true,
          open: true,
          visible,
          clickThroughLocked,
          captureProtected,
          captureProtectionSupported,
          characterId,
          webcamActive: nextWebcam,
          audioActive: nextAudio,
          electronAvailable: true,
        },
      });
    },
    [
      audioActive,
      captureProtected,
      captureProtectionSupported,
      characterId,
      characters,
      clickThroughLocked,
      mainStateHydrated,
      t.petMenu,
      visible,
      webcamActive,
    ]
  );

  publishStatusRef.current = publishStatus;

  useEffect(() => {
    publishStatus();
  }, [publishStatus]);

  const stopPetWebcam = useCallback(() => {
    webcamStartPromiseRef.current = null;
    webcamActiveRef.current = false;
    trackerRef.current.stop();
    setWebcamActive(false);
    socketRef.current?.send({ type: 'pet:telemetry', telemetry: IDLE_TELEMETRY });
  }, []);

  const handlePetCameraEnded = useCallback((error = tRef.current.cameraInterrupted) => {
    const next = resolvePetCameraEndedState(trackingModeRef.current, error);
    webcamStartPromiseRef.current = null;
    webcamActiveRef.current = false;
    trackerRef.current.stop();
    setWebcamActive(next.webcamActive);
    if (next.trackingMode !== trackingModeRef.current) {
      trackingModeRef.current = next.trackingMode;
      setTrackingMode(next.trackingMode);
    }
    publishStatusRef.current({ webcamActive: false });
    socketRef.current?.send({
      type: 'pet:telemetry',
      cameraEnded: true,
      telemetry: { ...IDLE_TELEMETRY, error: next.error },
    });
    showPetToast(next.error);
  }, [showPetToast]);

  // Recover from streams killed or paused while the Pet window was hidden.
  useEffect(() => {
    const onVisibilityChange = () => {
      const video = videoRef.current;
      const state = inspectForegroundWebcamState({
        running: trackerRef.current.isRunning(),
        starting: Boolean(webcamStartPromiseRef.current),
        hidden: document.hidden,
        video,
      });
      if (state === 'track-ended') {
        handlePetCameraEnded();
      } else if (state === 'resume-video' && video) {
        Promise.resolve(video.play()).catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [handlePetCameraEnded]);

  const startPetWebcam = useCallback(async () => {
    const video = videoRef.current;
    if (!video || trackerRef.current.isRunning() || webcamStartPromiseRef.current) return;
    captureFpsSyncedRef.current = true;
    void trackerRef.current.setCaptureFpsLimit(trackingConfigRef.current.webcamFpsLimit);
    const start = trackerRef.current.start(video, tRef.current.cameraUnsupported, handlePetCameraEnded);
    webcamStartPromiseRef.current = start;
    try {
      await start;
      if (webcamStartPromiseRef.current !== start || !trackerRef.current.isRunning()) return;
      if (!hasLiveVideoTrack(video.srcObject)) {
        handlePetCameraEnded();
        return;
      }
      webcamActiveRef.current = true;
      setWebcamActive(true);
      trackingModeRef.current = 'webcam';
      setTrackingMode('webcam');
      socketRef.current?.send({
        type: 'pet:telemetry',
        telemetry: { ...IDLE_TELEMETRY, active: true },
      });
    } catch (err) {
      if (webcamStartPromiseRef.current !== start) return;
      handlePetCameraEnded(tRef.current[cameraErrorKey(err)]);
    } finally {
      if (webcamStartPromiseRef.current === start) {
        webcamStartPromiseRef.current = null;
      }
    }
  }, [handlePetCameraEnded]);

  const stopPetAudio = useCallback(() => {
    audioStartPromiseRef.current = null;
    audioActiveRef.current = false;
    audioRef.current.stop();
    setAudioActive(false);
  }, []);

  const handlePetAudioEnded = useCallback((error = tRef.current.micRetry) => {
    stopPetAudio();
    publishStatusRef.current({ audioActive: false });
    showPetToast(tRef.current.micRetry);
    socketRef.current?.send({
      type: 'pet:telemetry',
      telemetry: { ...IDLE_TELEMETRY, error },
    });
  }, [showPetToast, stopPetAudio]);

  const startPetAudio = useCallback(async () => {
    if (audioActiveRef.current || audioStartPromiseRef.current) return;
    const start = audioRef.current.start(handlePetAudioEnded);
    audioStartPromiseRef.current = start;
    try {
      await start;
      if (audioStartPromiseRef.current !== start || !audioRef.current.isRunning()) return;
      audioActiveRef.current = true;
      setAudioActive(true);
    } catch (err) {
      if (audioStartPromiseRef.current === start) {
        handlePetAudioEnded(err instanceof Error ? err.message : tRef.current.toastMicDenied);
      }
    } finally {
      if (audioStartPromiseRef.current === start) {
        audioStartPromiseRef.current = null;
      }
    }
  }, [handlePetAudioEnded]);

  const computeEffectivePetParts = useCallback((packOverride?: CharacterPack): PetPartStateMap => {
    const pack =
      packOverride ??
      findCharacterPack(characterIdRef.current) ??
      getCharacterPack(DEFAULT_CHARACTER_ID);
    const baseVisibility: Record<string, boolean> = {};
    for (const [id, st] of Object.entries(partStatesRef.current)) {
      baseVisibility[id] = st.visible;
    }
    const activePreset = resolveExpressionPreset(activeExpressionIdRef.current, pack);
    const effectiveVis = resolveEffectivePartVisibility({
      rigDefaults: rigDefaultsRef.current,
      baseVisibility,
      expressionVisibility: activePreset?.partVisibility,
      exprPartOverrides: exprPartOverridesRef.current,
      props: pack.props,
    });
    return composePartStates(partStatesRef.current, effectiveVis, rigOpacitiesRef.current);
  }, []);

  const syncEffectivePetParts = useCallback(
    (packOverride?: CharacterPack): PetPartStateMap => {
      const composed = computeEffectivePetParts(packOverride);
      rendererRef.current?.updatePartState(composed);
      agentHostRef.current?.notifyCapabilitiesChanged();
      return composed;
    },
    [computeEffectivePetParts]
  );

  const applyAppearance = useCallback((pack: CharacterPack, { expression, props }: AppearancePatch) => {
    const preset = expression && resolveExpressionPreset(expression, pack);
    if (preset) {
      hostFrame.manualEdit();
      activeExpressionIdRef.current = preset.id;
      exprPartOverridesRef.current = {};
      targetParamsRef.current = buildPetExpressionTarget(
        manualParamsRef.current, targetParamsRef.current, preset.params
      );
    }
    if (props) {
      const active = resolveExpressionPreset(activeExpressionIdRef.current, pack);
      for (const [id, visible] of Object.entries(props)) {
        const opacity = partStatesRef.current[id]?.opacity ?? 1;
        partStatesRef.current[id] = { visible, opacity };
        if (active?.partVisibility && id in active.partVisibility) {
          exprPartOverridesRef.current[id] = visible;
        }
      }
    }
    syncEffectivePetParts(pack);
  }, [hostFrame, syncEffectivePetParts]);

  const cancelAgentSelection = useCallback(() => {
    if (pendingRig.current) agentHostRef.current?.markUnavailable(pendingRig.current.revision);
    pendingRig.current = null;
    setAgentTarget(null);
  }, []);

  const handleSelectCharacterLocal = useCallback((nextId: string) => {
    const nextPack = findCharacterPack(nextId);
    if (!nextPack) {
      showPetToast(tRef.current.toastPetBuiltInOnly);
      return;
    }
    if (nextId !== characterIdRef.current) {
      const prevPack =
        findCharacterPack(characterIdRef.current) ?? getCharacterPack(DEFAULT_CHARACTER_ID);
      manualParamsRef.current = switchPetCharacterPose(
        manualParamsRef.current, targetParamsRef.current, prevPack, nextPack
      );
      targetParamsRef.current = null;
      remoteFrameRef.current = null;
      characterIdRef.current = nextId;
      activeExpressionIdRef.current = 'default';
      exprPartOverridesRef.current = {};
      partStatesRef.current = {};
    }
    setCharacterId(nextId);
    if (!window.petAPI) return;
    socketRef.current?.send({
      type: 'pet:character-changed',
      characterId: nextId,
      manualParams: { ...manualParamsRef.current },
    });
  }, [showPetToast]);

  // Clean up Pet resources only on unmount (never on renderer retry).
  useEffect(() => {
    return () => {
      contactSenderRef.current?.terminate();
      contactSenderRef.current = null;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (wheelZoomHideTimerRef.current !== null) {
        window.clearTimeout(wheelZoomHideTimerRef.current);
        wheelZoomHideTimerRef.current = null;
      }
      if (trailingHitTimerRef.current !== null) {
        window.clearTimeout(trailingHitTimerRef.current);
        trailingHitTimerRef.current = null;
      }
      webcamStartPromiseRef.current = null;
      audioStartPromiseRef.current = null;
      trackerRef.current.dispose();
      audioRef.current.stop();
    };
  }, []);

  // Initialize WebGL2 renderer once (retryable via rendererRetryTick)
  useEffect(() => {
    if (canvasRef.current && !rendererRef.current) {
      try {
        rendererRef.current = new Live2DWebGLRenderer(canvasRef.current, {
          onContextRestored: () => {
            resetPetResizeDeferState(resizeDeferRef.current);
            invalidatePetHitTestCache(hitTestCacheRef.current);
            setContextRestoreTick((n) => n + 1);
          },
        });
        setRendererError(null);
        if (!activePack && errorTelemetrySentRef.current) {
          errorTelemetrySentRef.current = false;
          if (!trackerRef.current.isRunning()) {
            socketRef.current?.send({ type: 'pet:telemetry', telemetry: IDLE_TELEMETRY });
          }
        }
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        setRendererError(error);
        setLoading(false);
        errorTelemetrySentRef.current = true;
        socketRef.current?.send({
          type: 'pet:telemetry',
          telemetry: { ...IDLE_TELEMETRY, error },
        });
      }
    }
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, [rendererRetryTick]);

  useEffect(() => {
    if (!activePack) {
      setRigError(tRef.current.toastPetBuiltInOnly);
      setLoading(false);
      return;
    }
    const renderer = rendererRef.current;
    if (!renderer) return;
    const pack = activePack;
    // Cancelling a pending selection can leave the original rig fully installed.
    if (renderer.getManifest()?.packId === pack.id && !pendingRig.current) {
      agentHostRef.current?.prepareCharacter(pack.id);
      setLoading(false);
      setRigError(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;

    const loadRig = async () => {
      setLoading(true);
      setRigError(null);
      try {
        const res = await fetch(pack.rigUrl, { signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rawJson: unknown = await res.json();
        const data = parseStudioRig(rawJson, pack);
        await renderer.loadRig(data, pack.render, signal);
        if (signal.aborted) return;
        if (renderer.getManifest() !== data) throw new Error('Pet rig was not installed');
        const defaults: Record<string, boolean> = {};
        const opacities: Record<string, number> = {};
        for (const p of data.parts) {
          defaults[p.id] = p.visible;
          opacities[p.id] = p.opacity;
        }
        rigDefaultsRef.current = defaults;
        rigOpacitiesRef.current = opacities;
        configureRigPhysics(physicsRef.current, data, pack.render);
        physicsRef.current.reset();
        if (errorTelemetrySentRef.current) {
          errorTelemetrySentRef.current = false;
          if (!trackerRef.current.isRunning()) {
            socketRef.current?.send({ type: 'pet:telemetry', telemetry: IDLE_TELEMETRY });
          }
        }
        const request = pendingRig.current;
        const host = agentHostRef.current;
        if (request?.id === pack.id && host?.rigRevision === request.revision) {
          if (characterIdRef.current !== pack.id) handleSelectCharacterLocal(pack.id);
          const appearance = installationAppearance(host.appearance);
          applyAppearance(pack, appearance);
          // captureStream can include the canvas already on screen when recording starts.
          if (appearance.expression && targetParamsRef.current) {
            manualParamsRef.current = targetParamsRef.current;
            targetParamsRef.current = null;
          }
          renderer.render(manualParamsRef.current, petRenderOptionsRef.current);
          drawnRigRef.current = data;
          pendingRig.current = null;
          setAgentTarget(null);
          host.markInstalled(request.revision);
          host.markDrawn(request.revision);
        } else {
          host?.prepareCharacter(pack.id);
          syncEffectivePetParts(pack);
        }
        invalidatePetHitTestCache(hitTestCacheRef.current);
      } catch (err) {
        if (!signal.aborted) {
          const error = err instanceof Error ? err.message : String(err);
          // The next queued clip can retry before React commits this error.
          rigErrorRef.current = error;
          const request = pendingRig.current;
          if (request?.id === pack.id) {
            agentHostRef.current?.markUnavailable(request.revision);
          }
          setRigError(error);
          showPetToast(loadFailedRef.current);
          errorTelemetrySentRef.current = true;
          socketRef.current?.send({
            type: 'pet:telemetry',
            telemetry: { ...IDLE_TELEMETRY, error },
          });
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };

    void loadRig();
    return () => controller.abort();
  }, [
    activePack, applyAppearance, contextRestoreTick, handleSelectCharacterLocal, rendererRetryTick,
    rigRetryTick, showPetToast, syncEffectivePetParts,
  ]);

  // Apply synced state from Studio WebUI
  const applySyncState = useCallback(
    (state: PetSyncState) => {
      if (state.locale !== localeRef.current && LOCALES.some((l) => l.id === state.locale)) {
        localeRef.current = state.locale;
        setLocale(state.locale);
      }
      if (state.characterId && !findCharacterPack(state.characterId)) {
        showPetToast(tRef.current.toastPetBuiltInOnly);
        return;
      }
      const charChanged = Boolean(state.characterId && state.characterId !== characterIdRef.current);
      if (typeof state.autoExpression === 'boolean') {
        hostFrame.setAutoEnabled(state.autoExpression);
        writePetAutoExpressionEnabled(state.autoExpression);
      }
      if (state.focusTarget !== undefined) {
        const target = renderingRef.current && !charChanged && !hostFrame.isYieldingToUser()
          ? petFocusTarget(state.focusTarget, hostFrame.getViewRevision(), window.innerWidth, window.innerHeight)
          : null;
        hostFrame.setFocusPoint(target);
      }
      if (state.characterId) {
        setCharacterId((prev) => (prev === state.characterId ? prev : state.characterId));
      }
      let shouldSyncParts = false;
      if (charChanged) {
        cancelAgentSelection();
        remoteFrameRef.current = null;
        characterIdRef.current = state.characterId;
        exprPartOverridesRef.current = {};
        if (!state.partStates) {
          partStatesRef.current = {};
        }
      }
      if (state.activeExpressionId) {
        const exprChanged = state.activeExpressionId !== activeExpressionIdRef.current;
        if (exprChanged) hostFrame.manualEdit();
        activeExpressionIdRef.current = state.activeExpressionId;
        if (exprChanged && !state.exprPartOverrides) {
          exprPartOverridesRef.current = {};
        }
        shouldSyncParts = true;
      }
      if (state.exprPartOverrides && typeof state.exprPartOverrides === 'object') {
        exprPartOverridesRef.current = { ...state.exprPartOverrides };
        shouldSyncParts = true;
      }
      if (state.trackingMode) {
        trackingModeRef.current = state.trackingMode;
        setTrackingMode(state.trackingMode);
      }
      if (typeof state.cursorEyesOnly === 'boolean') {
        cursorEyesOnlyRef.current = state.cursorEyesOnly;
      }
      if (typeof state.holdLastPose === 'boolean') {
        holdLastPoseRef.current = state.holdLastPose;
      }
      if (state.trackingConfig) {
        const prevLimit = trackingConfigRef.current.webcamFpsLimit;
        trackingConfigRef.current = mergeTrackingConfig(
          trackingConfigRef.current,
          state.trackingConfig
        );
        if (
          !captureFpsSyncedRef.current ||
          trackingConfigRef.current.webcamFpsLimit !== prevLimit
        ) {
          captureFpsSyncedRef.current = true;
          void trackerRef.current.setCaptureFpsLimit(trackingConfigRef.current.webcamFpsLimit);
        }
      }
      if (state.physicsConfig) {
        physicsConfigRef.current = state.physicsConfig;
      }
      if (state.partStates) {
        partStatesRef.current = state.partStates;
        shouldSyncParts = true;
      }
      if (shouldSyncParts) {
        const targetPack = state.characterId ? findCharacterPack(state.characterId) : undefined;
        syncEffectivePetParts(targetPack);
      }
      if (state.manualParams) {
        // Gaze and preference snapshots also carry the entire saved pose.
        const pose = { ...createDefaultParams(), ...state.manualParams };
        const previous = targetParamsRef.current ?? manualParamsRef.current;
        if (charChanged || Object.entries(pose).some(([key, value]) => previous[key as keyof ParamValues] !== value)) {
          hostFrame.manualEdit();
          targetParamsRef.current = pose;
        }
      }
      if (typeof state.head9AxisEnabled === 'boolean') {
        petRenderOptionsRef.current.head9AxisEnabled = state.head9AxisEnabled;
      }
      // Only honor explicit handoff booleans (initial boot/reconnect); runtime toggles use tracking:command
      if (typeof state.webcamEnabled === 'boolean') {
        if (state.webcamEnabled) {
          void startPetWebcam();
        } else if (webcamStartPromiseRef.current || trackerRef.current.isRunning()) {
          stopPetWebcam();
        }
      }
      if (typeof state.audioLipSyncEnabled === 'boolean') {
        if (state.audioLipSyncEnabled) {
          void startPetAudio();
        } else if (audioStartPromiseRef.current || audioActiveRef.current) {
          stopPetAudio();
        }
      }
    },
    [cancelAgentSelection, hostFrame, setLocale, showPetToast, startPetAudio, startPetWebcam, stopPetAudio, stopPetWebcam, syncEffectivePetParts]
  );

  const calibratePet = useCallback((calibrationId?: string) => {
    if (!trackerRef.current.isRunning()) {
      showPetToast(tRef.current.toastCalibrateUnavailable);
      return;
    }
    trackerRef.current.calibrateOnNextPose((telemetry) => {
      showPetToast(tRef.current.toastCalibrated);
      if (calibrationId) {
        socketRef.current?.send({
          type: 'pet:telemetry',
          telemetry,
          calibrationId,
        });
      }
    });
  }, [showPetToast]);

  // Connect to local Vite bridge WebSocket (role=pet)
  useEffect(() => {
    // The bridge replays its cached snapshot before announcing Studio presence.
    // Restore preferences, but never rebase a previous session's gaze onto this view.
    let studioConnected = false;
    const clearStudioInput = () => {
      remoteFrameRef.current = null;
      hostFrame.setFocusPoint(null);
    };
    const sock = new PetBridgeSocket(
      'pet',
      (msg: PetBridgeMessage) => {
        if (msg.type === 'state:sync') {
          applySyncState(!studioConnected && msg.state.focusTarget
            ? { ...msg.state, focusTarget: null } : msg.state);
        } else if (msg.type === 'frame:params') {
          if (msg.frame.characterId !== undefined && msg.frame.characterId !== characterIdRef.current) return;
          remoteFrameRef.current = msg.frame;
          if (msg.frame.source === 'manual' && !msg.frame.mouthOnly) {
            hostFrame.manualEdit();
            manualParamsRef.current = applyPetManualPatch(
              manualParamsRef.current, targetParamsRef.current, msg.frame.params
            );
            targetParamsRef.current = null;
          }
        } else if (msg.type === 'tracking:command') {
          if (msg.action === 'start-webcam') {
            void startPetWebcam();
          } else if (msg.action === 'stop-webcam') {
            stopPetWebcam();
            if (trackingModeRef.current === 'webcam') {
              trackingModeRef.current = 'cursor';
              setTrackingMode('cursor');
            }
          } else if (msg.action === 'calibrate') {
            calibratePet(msg.calibrationId);
          } else if (msg.action === 'start-audio') {
            void startPetAudio();
          } else if (msg.action === 'stop-audio') {
            stopPetAudio();
          }
        } else if (msg.type === 'studio:connection') {
          studioConnected = msg.connected;
          if (!msg.connected) clearStudioInput();
        }
      },
      (connected) => {
        studioConnected = false;
        bridgeConnectedRef.current = connected;
        if (!connected) clearStudioInput();
        if (connected) {
          publishStatusRef.current();
          const pendingError = rendererErrorRef.current ?? rigErrorRef.current;
          if (pendingError) {
            errorTelemetrySentRef.current = true;
            socketRef.current?.send({
              type: 'pet:telemetry',
              telemetry: { ...IDLE_TELEMETRY, error: pendingError },
            });
          }
        }
      }
    );

    socketRef.current = sock;
    return () => {
      sock.dispose();
      bridgeConnectedRef.current = false;
      clearStudioInput();
      socketRef.current = null;
    };
  }, [applySyncState, calibratePet, hostFrame, startPetAudio, startPetWebcam, stopPetAudio, stopPetWebcam]);

  // Local dev Agent Driver WebSocket bridge (role=pet)
  useEffect(() => {
    const recording = createRecordingCanvas();
    const isBuiltin = (id: string) => CHARACTER_PACKS.some(pack => pack.id === id);
    const host: AgentHostAdapter<HTMLCanvasElement | undefined> = new AgentHostAdapter<HTMLCanvasElement | undefined>({
      requestCharacter: (id, revision, signal) => {
        if (id === characterIdRef.current && rendererRef.current?.getManifest()?.packId === id) {
          host.markInstalled(revision);
          return;
        }
        const request = { id, revision };
        pendingRig.current = request;
        signal.addEventListener('abort', () => {
          if (pendingRig.current !== request) return;
          pendingRig.current = null;
          if (!rigErrorRef.current) setAgentTarget(null);
        }, { once: true });
        setAgentTarget(id);
        if (rigErrorRef.current) setRigRetryTick(n => n + 1);
      },
      readCanvas: () => {
        const canvas = canvasRef.current;
        const renderer = rendererRef.current;
        if (!canvas?.isConnected || !renderer || rendererErrorRef.current || rigErrorRef.current) return null;
        const gl = canvas.getContext('webgl2');
        if (!gl || gl.isContextLost() || !gl.drawingBufferWidth || !gl.drawingBufferHeight) return null;
        const rig = renderer.getManifest();
        return rig?.packId === characterIdRef.current && drawnRigRef.current === rig ? recording.read(canvas, rig) : undefined;
      },
      canExposeCharacter: isBuiltin,
      onCapabilitiesChanged: () => agentDriverRef.current?.notifyCapabilitiesChanged(),
      readCapabilities: () => {
        const pack = findCharacterPack(characterIdRef.current) ?? getCharacterPack(DEFAULT_CHARACTER_ID);
        const effectiveStates = computeEffectivePetParts(pack);
        return {
          role: 'pet',
          rigRevision: host.rigRevision,
          characterId: pack.id,
          availableCharacters: CHARACTER_PACKS.map((p) => p.id),
          expressions: listExpressionPresets(pack).map((e) => e.id),
          props: pack.props.map((prop) => ({
            id: prop.id,
            label: prop.label.en,
            labelZh: prop.label['zh-CN'],
            visible: Boolean(effectiveStates[prop.id]?.visible),
          })),
          canRecord: typeof MediaRecorder !== 'undefined',
        };
      },
    });
    agentHostRef.current = host;
    const installed = rendererRef.current?.getManifest()?.packId;
    if (installed) host.prepareCharacter(installed);
    const engine = new AgentDriverEngine({
      role: 'pet',
      clearRecordingFrame: recording.clear,
      schedulePlaybackCheck: window.petAPI?.schedulePlaybackCheck,
      getCapabilities: () => ({ ...host.getCapabilities(), rigRevision: host.rigRevision }),
      getCanvas: (id = characterIdRef.current) => {
        if (id !== characterIdRef.current || rendererErrorRef.current || rigErrorRef.current) return null;
        return host.getCanvas(id);
      },
      onFocusTarget: point => hostFrame.setFocusPoint(renderingRef.current ? point : null),
      readPose: hostFrame.readPose,
      releaseClip: signal => host.releaseClip(signal),
      onExpression: (expression, clip) => {
        if (host.ready === 'loading') return host.onExpression(expression, clip);
        const pack = findCharacterPack(characterIdRef.current);
        if (pack) applyAppearance(pack, { expression });
      },
      onProps: (props, clip) => {
        if (host.ready === 'loading') return host.onProps(props, clip);
        const pack = findCharacterPack(characterIdRef.current);
        if (pack) applyAppearance(pack, { props });
      },
      bufferStateAppearance: true,
      prepareCharacter: (charId, signal) => {
        const id = charId ?? pendingRig.current?.id ?? characterIdRef.current;
        if (!rendererRef.current || !isBuiltin(id) || (!charId && rigErrorRef.current)) return false;
        return host.prepareCharacter(id, signal);
      },
    });

    agentDriverRef.current = engine;
    engine.connect();
    const closeLab = import.meta.env.DEV ? attachDevVoiceLab(engine,
      () => isBuiltin(characterIdRef.current) ? characterIdRef.current : DEFAULT_CHARACTER_ID, {
        setFocusPoint: point => engine.setFocusTarget(point),
        getViewRevision: hostFrame.getViewRevision,
        selectCharacter: id => {
          const target = id === 'default' ? DEFAULT_CHARACTER_ID : id;
          if (!isBuiltin(target)) return;
          cancelAgentSelection();
          handleSelectCharacterLocal(target);
        },
        isDesktopPet: true,
      }) : undefined;
    return () => {
      closeLab?.();
      engine.dispose();
      if (agentDriverRef.current === engine) {
        agentDriverRef.current = null;
        agentHostRef.current = null;
      }
    };
  }, [applyAppearance, cancelAgentSelection, computeEffectivePetParts, handleSelectCharacterLocal, hostFrame]);

  useEffect(() => {
    agentHostRef.current?.notifyCapabilitiesChanged();
  }, [characterId]);

  // Dual-insured pixel-accurate passthrough evaluation + Ctrl-unlock readiness
  const setPassthrough = useCallback((passthrough: boolean, ctrlUnlockArmed = false) => {
    if (
      lastPassthroughRef.current === passthrough &&
      lastPassthroughCtrlArmedRef.current === ctrlUnlockArmed
    ) {
      return;
    }
    lastPassthroughRef.current = passthrough;
    lastPassthroughCtrlArmedRef.current = ctrlUnlockArmed;
    window.petAPI?.setMousePassthrough(passthrough, ctrlUnlockArmed);
  }, []);

  const scheduleHoverHide = useCallback(() => {
    if (hoverHideTimerRef.current !== null) return;
    hoverHideTimerRef.current = window.setTimeout(() => {
      hoverHideTimerRef.current = null;
      if (!pendingPointerRef.current && !isResizingRef.current) {
        setHovered(false);
      }
    }, 260);
  }, []);

  const cancelHoverHide = useCallback(() => {
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
  }, []);

  // Defer WebGL2 framebuffer rebuilds while the window is actively resizing.
  useEffect(() => {
    const onResize = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        notePetViewportResize(
          resizeDeferRef.current,
          canvas.width,
          canvas.height,
          performance.now()
        );
      }
      invalidatePetHitTestCache(hitTestCacheRef.current);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const clearTrailingHitTimer = useCallback(() => {
    if (trailingHitTimerRef.current !== null) {
      window.clearTimeout(trailingHitTimerRef.current);
      trailingHitTimerRef.current = null;
    }
  }, []);

  const probeOpaqueAt = useCallback(
    (x: number, y: number, options?: PetHitTestOptions): PetHitTestEvaluation => {
      const renderer = rendererRef.current;
      if (!renderer) return { opaque: false, throttled: false, retryAfterMs: 0 };
      return evaluatePetHitTest(
        hitTestCacheRef.current,
        x,
        y,
        performance.now(),
        (px, py) => renderer.isOpaqueAtClientPoint(px, py, 12),
        options
      );
    },
    []
  );

  const evaluatePointerAt = useCallback(
    (
      x: number,
      y: number,
      insideBounds: boolean,
      ctrlPressed: boolean,
      forceHitTest = false
    ) => {
      latestPointerRef.current.x = x;
      latestPointerRef.current.y = y;
      latestPointerRef.current.insideBounds = insideBounds;
      latestPointerRef.current.ctrlPressed = ctrlPressed;

      if (forceHitTest) {
        clearTrailingHitTimer();
      }

      if (pendingPointerRef.current || isResizingRef.current) {
        clearTrailingHitTimer();
        cancelHoverHide();
        setPassthrough(false);
        return;
      }

      const scheduleTrailingIfNeeded = (hit: PetHitTestEvaluation) => {
        if (!hit.throttled || trailingHitTimerRef.current !== null) return;
        trailingHitTimerRef.current = window.setTimeout(() => {
          trailingHitTimerRef.current = null;
          if (!renderingRef.current) return;
          const latest = latestPointerRef.current;
          evaluatePointerAt(latest.x, latest.y, latest.insideBounds, latest.ctrlPressed, true);
        }, hit.retryAfterMs);
      };

      if (clickThroughLockedRef.current) {
        cancelHoverHide();
        if (hoveredRef.current) setHovered(false);
        // Only arm Ctrl+Click unlock when Ctrl is held AND cursor is over opaque character pixels
        if (!insideBounds || !ctrlPressed) {
          clearTrailingHitTimer();
          if (ctrlUnlockReadyRef.current) setCtrlUnlockReady(false);
          setPassthrough(true, false);
          return;
        }
        const hit = probeOpaqueAt(x, y, forceHitTest ? { force: true } : undefined);
        scheduleTrailingIfNeeded(hit);
        if (hit.opaque) {
          if (!ctrlUnlockReadyRef.current) setCtrlUnlockReady(true);
          setPassthrough(false, true);
        } else {
          if (ctrlUnlockReadyRef.current) setCtrlUnlockReady(false);
          setPassthrough(true, false);
        }
        return;
      }

      if (ctrlUnlockReadyRef.current) setCtrlUnlockReady(false);

      if (!insideBounds) {
        clearTrailingHitTimer();
        setPassthrough(true);
        if (hoveredRef.current) scheduleHoverHide();
        return;
      }

      const overResizeGrip =
        showResizeGripRef.current && pointInElement(resizeGripRef.current, x, y, 2);
      const overErrorChip =
        Boolean(rendererErrorRef.current || rigErrorRef.current) &&
        pointInElement(errorChipRef.current, x, y, 8);
      let overCharacter = overErrorChip || overResizeGrip;
      if (!overCharacter) {
        const hit = probeOpaqueAt(x, y, forceHitTest ? { force: true } : undefined);
        scheduleTrailingIfNeeded(hit);
        overCharacter = hit.opaque;
      } else {
        clearTrailingHitTimer();
      }

      if (overCharacter) {
        cancelHoverHide();
        if (!hoveredRef.current) setHovered(true);
        setPassthrough(false);
      } else {
        setPassthrough(true);
        if (hoveredRef.current) scheduleHoverHide();
      }
    },
    [cancelHoverHide, clearTrailingHitTimer, probeOpaqueAt, scheduleHoverHide, setPassthrough]
  );

  const releaseStagePointer = useCallback(() => {
    const pending = pendingPointerRef.current;
    if (!pending) return;
    pendingPointerRef.current = null;
    if (pending.dragging) window.petAPI?.endDrag();
    if (pending.target.hasPointerCapture(pending.pointerId)) {
      pending.target.releasePointerCapture(pending.pointerId);
    }
  }, []);

  const cancelActiveGestures = useCallback(() => {
    clearTrailingHitTimer();
    if (wheelZoomHideTimerRef.current !== null) {
      window.clearTimeout(wheelZoomHideTimerRef.current);
      wheelZoomHideTimerRef.current = null;
    }
    releaseStagePointer();
    if (isResizingRef.current) {
      isResizingRef.current = false;
      resetPetResizeDeferState(resizeDeferRef.current);
      window.petAPI?.endResize();
    }
    setIsResizing(false);
  }, [clearTrailingHitTimer, releaseStagePointer]);

  // Cancel active drag/resize if OS focus is lost mid-gesture (Alt+Tab, UAC, etc.)
  useEffect(() => {
    window.addEventListener('blur', cancelActiveGestures);
    return () => window.removeEventListener('blur', cancelActiveGestures);
  }, [cancelActiveGestures]);

  // Without native Ctrl polling, releasing Ctrl without moving the mouse sends no mousemove.
  // Clear fallback Ctrl state on keyup/blur so a click-through-locked pet cannot stay interactive.
  useEffect(() => {
    const releaseCtrlLockFallback = () => {
      if (hasNativeCtrlPollingRef.current) return;
      if (!ctrlPressedRef.current && !ctrlUnlockReadyRef.current) return;
      ctrlPressedRef.current = false;
      if (ctrlUnlockReadyRef.current) setCtrlUnlockReady(false);
      if (clickThroughLockedRef.current) {
        setPassthrough(true, false);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control') releaseCtrlLockFallback();
    };
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseCtrlLockFallback);
    return () => {
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseCtrlLockFallback);
    };
  }, [setPassthrough]);

  // Electron IPC listeners (global cursor tick + tray/main actions)
  useEffect(() => {
    const api = window.petAPI;
    if (!api) return;

    const offCursor = api.onCursorTick((tick) => {
      cursorGazeInputRef.current.cursorTarget = tick.normalized;
      cursorGazeInputRef.current.pointerClient = tick.local;
      const pollingAvailable = tick.ctrlPollingAvailable !== false;
      hasNativeCtrlPollingRef.current = pollingAvailable;
      if (pollingAvailable) {
        ctrlPressedRef.current = Boolean(tick.ctrlPressed);
      } else if (!tick.local.insideBounds) {
        ctrlPressedRef.current = false;
      }
      evaluatePointerAt(
        tick.local.x,
        tick.local.y,
        tick.local.insideBounds,
        ctrlPressedRef.current
      );
    });

    let cancelled = false;
    let liveVisibleReceived = false;
    let liveLockReceived = false;
    let liveCaptureProtectedReceived = false;

    const offAction = api.onMainAction((action: PetMainAction) => {
      if (action.type === 'select-character') {
        cancelAgentSelection();
        handleSelectCharacterLocal(action.characterId);
      } else if (action.type === 'toggle-webcam') {
        if (webcamActiveRef.current || webcamStartPromiseRef.current) {
          stopPetWebcam();
        } else {
          void startPetWebcam();
        }
      } else if (action.type === 'calibrate') {
        calibratePet();
      } else if (action.type === 'toggle-audio') {
        if (audioActiveRef.current || audioStartPromiseRef.current) {
          stopPetAudio();
        } else {
          void startPetAudio();
        }
      } else if (action.type === 'lock-changed') {
        liveLockReceived = true;
        cancelActiveGestures();
        invalidatePetHitTestCache(hitTestCacheRef.current);
        ctrlPressedRef.current = false;
        latestPointerRef.current.ctrlPressed = false;
        lastPassthroughRef.current = true;
        lastPassthroughCtrlArmedRef.current = false;
        setCtrlUnlockReady(false);
        setClickThroughLocked(action.locked);
        if (action.locked) {
          setHovered(false);
          showPetToast(tRef.current.petLockedToast);
        } else {
          showPetToast(tRef.current.petUnlockedToast);
        }
      } else if (action.type === 'capture-protection-changed') {
        liveCaptureProtectedReceived = true;
        setCaptureProtectionSupported(action.captureProtectionSupported);
        setCaptureProtected(action.captureProtected);
        if (!action.captureProtectionSupported) return;
        showPetToast(
          action.captureProtected
            ? tRef.current.petCaptureProtectedToastOn
            : tRef.current.petCaptureProtectedToastOff
        );
      } else if (action.type === 'visibility-changed') {
        liveVisibleReceived = true;
        if (!action.visible) {
          renderingRef.current = false;
          hostFrame.setFocusPoint(null);
          cancelActiveGestures();
          invalidatePetHitTestCache(hitTestCacheRef.current);
          if (clickThroughLockedRef.current) {
            ctrlPressedRef.current = false;
            latestPointerRef.current.ctrlPressed = false;
            lastPassthroughRef.current = true;
            lastPassthroughCtrlArmedRef.current = false;
          }
          setHovered(false);
          setCtrlUnlockReady(false);
        }
        setVisible(action.visible);
      } else if (action.type === 'before-quit') {
        cancelActiveGestures();
        stopPetWebcam();
        stopPetAudio();
      }
    });

    if (api.getMainState) {
      void api
        .getMainState()
        .then((snapshot) => {
          if (cancelled || !snapshot) return;
          if (!liveVisibleReceived) setVisible(Boolean(snapshot.visible));
          if (!liveLockReceived) setClickThroughLocked(Boolean(snapshot.clickThroughLocked));
          if (!liveCaptureProtectedReceived) {
            setCaptureProtected(Boolean(snapshot.captureProtected));
            setCaptureProtectionSupported(Boolean(snapshot.captureProtectionSupported));
          }
          setMainStateHydrated(true);
        })
        .catch(() => {
          if (!cancelled) setMainStateHydrated(true);
        });
    }

    return () => {
      cancelled = true;
      offCursor();
      offAction();
      cancelHoverHide();
      clearTrailingHitTimer();
    };
  }, [
    cancelActiveGestures,
    cancelAgentSelection,
    cancelHoverHide,
    clearTrailingHitTimer,
    evaluatePointerAt,
    handleSelectCharacterLocal,
    hostFrame,
    showPetToast,
    startPetAudio,
    startPetWebcam,
    stopPetAudio,
    stopPetWebcam,
    calibratePet,
  ]);

  // Hidden telemetry and rendered poses use the same downward-gaze compensation.
  const stepPetTracking = useCallback(
    () => trackerRef.current.step(trackingConfigRef.current, { petEyeCompensation: true }),
    []
  );

  // Keep Studio's camera status current at low frequency without running physics.
  useEffect(() => {
    if (rendering || !webcamActive) return;
    const timer = window.setInterval(() => {
      if (!trackerRef.current.isRunning()) return;
      if (!hasLiveVideoTrack(videoRef.current?.srcObject)) {
        handlePetCameraEnded();
        return;
      }
      const { telemetry } = stepPetTracking();
      socketRef.current?.send({ type: 'pet:telemetry', telemetry });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [handlePetCameraEnded, rendering, stepPetTracking, webcamActive]);

  // Chromium can still schedule frames if the tray hid the window before ready-to-show.
  useStudioRenderLoop({
    enabled: rendering,
    onSuspend: () => {
      hostFrame.resetCharacter();
      agentDriverRef.current?.setFrameLoopSuspended(true);
      trackerRef.current.discardCachedFrame();
      clearHeldPose(heldPoseRef.current);
    },
    onResume: () => {
      agentDriverRef.current?.setFrameLoopSuspended(false);
      petTelemetryAccumRef.current = 0;
      resetPetResizeDeferState(resizeDeferRef.current);
      invalidatePetHitTestCache(hitTestCacheRef.current);
      // Hidden edits would already have settled had the frame loop kept running.
      if (targetParamsRef.current) {
        manualParamsRef.current = targetParamsRef.current;
        targetParamsRef.current = null;
      }
    },
    onFrame: (now, dt, _isBackgroundTick, scratch) => {
      if (targetParamsRef.current) {
        if (stepExpressionTarget(manualParamsRef.current, targetParamsRef.current, dt)) {
          targetParamsRef.current = null;
        }
      }

      const working = scratch.workingParams;
      const mode = trackingModeRef.current;
      const webcamRunning = trackerRef.current.isRunning();
      hostFrame.begin(working, manualParamsRef.current, now, dt, expressionPresets, true,
        webcamRunning || audioActiveRef.current || !!agentDriverRef.current?.isActive());
      const focused = hostFrame.resolveFocus(now,
        hostFrame.needsAnchor ? rendererRef.current?.faceClientPoint() : null, window.innerWidth, window.innerHeight);
      let allowAutoBlink = true;

      // 1. Pet-side MediaPipe webcam face tracking with downward-gaze anti-squint & centering
      let faceApplied = false;
      let trackedFace: Partial<ParamValues> | null = null;
      if (webcamRunning) {
        const { params: tracked, telemetry: tel } = stepPetTracking();
        if (tracked && tel.faceDetected) {
          trackedFace = tracked;
          allowAutoBlink = false;
          faceApplied = true;
          Object.assign(working, tracked);
        }
        petTelemetryAccumRef.current += dt;
        if (petTelemetryAccumRef.current >= 0.066) {
          petTelemetryAccumRef.current = 0;
          socketRef.current?.send({ type: 'pet:telemetry', telemetry: tel });
        }
      }
      const heldKey = holdLastPoseRef.current && webcamRunning ? characterIdRef.current : null;
      if (stepHeldPose(heldPoseRef.current, heldKey, trackedFace, working)) {
        faceApplied = true;
      }

      // 2. Global cursor follow or demo curve when webcam isn't actively driving head
      if (!faceApplied) {
        if (mode === 'demo') {
          applyDemoMotionParams(working, now);
        } else if (mode !== 'manual' && !focused) {
          const gazeInput = cursorGazeInputRef.current;
          const face = gazeInput.pointerClient ? rendererRef.current?.faceClientPoint() : null;
          // The single Pet canvas fills the viewport and has no cast placement offset.
          gazeInput.eyeAnchor = face ? {
            x: face.x, y: face.y,
            radiusX: Math.max(120, window.innerWidth * 0.45),
            radiusY: Math.max(120, window.innerHeight * 0.45),
          } : null;
          gazeInput.eyesOnly = cursorEyesOnlyRef.current;
          stepCursorGazeInto(
            working,
            gazeInput,
            scratch.cursorEyeSmooth,
            scratch.cursorSmooth,
            dt
          );
        }
      }

      // 3. Pet-side microphone audio lip-sync
      if (audioActiveRef.current) {
        stepMicLipSpeed(
          working,
          audioRef.current,
          micLipStateRef.current,
          dt,
          trackingConfigRef.current.smoothing,
          trackingConfigRef.current.mouthSensitivity,
          trackingConfigRef.current.micLipSpeed
        );
      }

      // Keep Studio speech separate until the agent has sampled this frame.
      hostFrame.petFrame(working, remoteFrameRef.current, Date.now());
      if (stepAgentDriverInto(working, agentDriverRef.current, dt, hostFrame)) {
        allowAutoBlink = false;
      }

      const finalParams = physicsRef.current.update(
        dt,
        working,
        physicsConfigRef.current,
        allowAutoBlink
      );
      const sizeOverride = resolvePetRenderSizeOverride(resizeDeferRef.current, now);
      const renderer = rendererRef.current;
      renderer?.render(finalParams, petRenderOptionsRef.current, sizeOverride);
      drawnRigRef.current = renderer?.getManifest() ?? null;
      const host = agentHostRef.current;
      if (host?.ready === 'installed' && drawnRigRef.current?.packId === characterIdRef.current) {
        host.markDrawn(host.rigRevision);
      }
    },
  });

  // Pointer drag, Ctrl+Left-Click passthrough toggle, right-click menu & wheel zoom
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || pendingPointerRef.current || isResizingRef.current) return;
    if (showResizeGripRef.current && pointInElement(resizeGripRef.current, e.clientX, e.clientY, 2)) {
      return;
    }
    const isCtrl = e.ctrlKey || ctrlPressedRef.current;
    const overChar = probeOpaqueAt(e.clientX, e.clientY, { force: true }).opaque;

    // Ctrl + Left Click toggles click-through lock without triggering a drag or macOS context menu
    if (isCtrl && overChar) {
      e.preventDefault();
      suppressContextMenuUntilRef.current = performance.now() + 500;
      window.petAPI?.setClickThroughLocked(!clickThroughLockedRef.current);
      return;
    }

    if (clickThroughLockedRef.current || !overChar) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pendingPointerRef.current = {
      pointerId: e.pointerId, target: e.currentTarget,
      startX: e.clientX, startY: e.clientY, startedAtMs: performance.now(), dragging: false,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const now = performance.now();
    const pending = pendingPointerRef.current;
    if (pending) {
      if (pending.pointerId !== e.pointerId) return;
      if (!pending.dragging) {
        if (!shouldStartPetDrag(pending.startX, pending.startY, e.clientX, e.clientY)) return;
        pending.dragging = true;
        lastGestureMoveIpcRef.current = 0;
        window.petAPI?.startDrag();
      }
      if (now - lastGestureMoveIpcRef.current >= GESTURE_MOVE_IPC_THROTTLE_MS) {
        lastGestureMoveIpcRef.current = now;
        window.petAPI?.dragMove();
      }
      return;
    }
    if (isResizingRef.current) {
      if (now - lastGestureMoveIpcRef.current >= GESTURE_MOVE_IPC_THROTTLE_MS) {
        lastGestureMoveIpcRef.current = now;
        window.petAPI?.resizeMove();
      }
      return;
    }
    const ctrlChanged = !hasNativeCtrlPollingRef.current && e.ctrlKey !== ctrlPressedRef.current;
    if (!hasNativeCtrlPollingRef.current) {
      ctrlPressedRef.current = e.ctrlKey;
    }
    evaluatePointerAt(
      e.clientX,
      e.clientY,
      true,
      e.ctrlKey || ctrlPressedRef.current,
      ctrlChanged
    );
  };

  const handleStagePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const pending = pendingPointerRef.current;
    if (!pending || pending.pointerId !== e.pointerId) return;
    releaseStagePointer();
    if (pending.dragging || e.type !== 'pointerup') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const uv = computeNormalizedContactUv(e.clientX, e.clientY, canvas.getBoundingClientRect());
    if (!uv) return;
    const now = performance.now();
    const observation: Observation = {
      id: crypto.randomUUID(), atMs: Date.now(), ttlMs: 4000,
      viewRev: hostFrame.getViewRevision(), source: 'pet-contact', silent: false,
      data: { kind: 'contact', phase: 'up', uv, dtMs: Math.max(0, Math.round(now - pending.startedAtMs)) },
    };
    window.dispatchEvent(new CustomEvent('live2d:pet-contact', { detail: observation }));
    if (import.meta.env.DEV || (bridgeConnectedRef.current &&
        ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))) {
      try {
        contactSenderRef.current ??= createContactSender();
        contactSenderRef.current.postMessage({
          url: new URL('/api/voice/observation', location.origin).href, observation,
        });
      } catch {
        // A restricted webview can disable workers. Local contact events still work.
      }
    }
  };

  const handleStageContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (
      shouldSuppressPetContextMenu({
        ctrlKey: e.ctrlKey,
        nowMs: performance.now(),
        suppressUntilMs: suppressContextMenuUntilRef.current,
      })
    ) {
      return;
    }
    if (clickThroughLockedRef.current) return;
    if (!probeOpaqueAt(e.clientX, e.clientY, { force: true }).opaque) return;
    window.petAPI?.showContextMenu();
  };

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (clickThroughLockedRef.current) return;
    const overChar = probeOpaqueAt(e.clientX, e.clientY, { wheel: true }).opaque;
    if (!overChar) return;
    setIsResizing(true);
    if (wheelZoomHideTimerRef.current !== null) {
      window.clearTimeout(wheelZoomHideTimerRef.current);
    }
    wheelZoomHideTimerRef.current = window.setTimeout(() => {
      wheelZoomHideTimerRef.current = null;
      if (!isResizingRef.current) {
        setIsResizing(false);
      }
    }, 180);
    const canvas = canvasRef.current;
    if (canvas) {
      notePetViewportResize(
        resizeDeferRef.current,
        canvas.width,
        canvas.height,
        performance.now()
      );
    }
    window.petAPI?.wheelZoom(normalizePetWheelDeltaY(e.deltaY, e.deltaMode, window.innerHeight));
  };

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || clickThroughLockedRef.current || pendingPointerRef.current || isResizingRef.current) return;
    e.stopPropagation();
    if (wheelZoomHideTimerRef.current !== null) {
      window.clearTimeout(wheelZoomHideTimerRef.current);
      wheelZoomHideTimerRef.current = null;
    }
    isResizingRef.current = true;
    setIsResizing(true);
    lastGestureMoveIpcRef.current = 0;
    const canvas = canvasRef.current;
    if (canvas) {
      beginPetInteractiveResize(resizeDeferRef.current, canvas.width, canvas.height);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    window.petAPI?.startResize();
  };

  const handleResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isResizingRef.current) return;
    e.stopPropagation();
    const now = performance.now();
    if (now - lastGestureMoveIpcRef.current >= GESTURE_MOVE_IPC_THROTTLE_MS) {
      lastGestureMoveIpcRef.current = now;
      window.petAPI?.resizeMove();
    }
  };

  const handleResizePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isResizingRef.current) return;
    e.stopPropagation();
    if (wheelZoomHideTimerRef.current !== null) {
      window.clearTimeout(wheelZoomHideTimerRef.current);
      wheelZoomHideTimerRef.current = null;
    }
    isResizingRef.current = false;
    setIsResizing(false);
    resetPetResizeDeferState(resizeDeferRef.current);
    window.petAPI?.endResize();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const insideBounds =
      e.clientX >= 0 &&
      e.clientY >= 0 &&
      e.clientX < window.innerWidth &&
      e.clientY < window.innerHeight;
    evaluatePointerAt(e.clientX, e.clientY, insideBounds, e.ctrlKey || ctrlPressedRef.current);
  };

  const showResizeGrip = hovered && !clickThroughLocked && !loading && !isResizing;
  showResizeGripRef.current = showResizeGrip;
  const activeError = rendererError ?? rigError;
  const badgeText = ctrlUnlockReady ? t.petCtrlUnlockHint : petToast;

  return (
    <div
      className={`relative w-screen h-screen overflow-hidden select-none bg-transparent ${
        ctrlUnlockReady
          ? 'cursor-pointer'
          : clickThroughLocked
            ? 'cursor-default'
            : 'cursor-grab active:cursor-grabbing'
      }`}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerUp={handleStagePointerEnd}
      onPointerCancel={handleStagePointerEnd}
      onLostPointerCapture={handleStagePointerEnd}
      onContextMenu={handleStageContextMenu}
      onWheel={handleStageWheel}
    >
      <video ref={videoRef} playsInline muted className="hidden" />
      <canvas ref={canvasRef} className="w-full h-full block bg-transparent" />

      {activeError && (
        <div
          ref={errorChipRef}
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed inset-x-3 top-1/2 -translate-y-1/2 z-30 mx-auto max-w-[260px] px-3 py-2.5 rounded-xl text-[12px] text-center font-medium shadow-lg pointer-events-auto"
          style={{
            background: 'var(--md-sys-color-error-container, rgba(127, 29, 29, 0.9))',
            color: 'var(--md-sys-color-on-error-container, #fee2e2)',
            border: '1px solid rgba(255, 255, 255, 0.16)',
          }}
        >
          <p role="alert">{rendererError ? t.webglRecovery : activePack ? t.loadFailed : t.toastPetBuiltInOnly}</p>
          <details className="my-1 max-h-20 overflow-auto [overflow-wrap:anywhere]">
            <summary className="cursor-pointer">{t.errorDetails}</summary>
            {activeError}
          </details>
          <button
            type="button"
            className="rounded-full px-4 min-h-8 underline cursor-pointer"
            onClick={() => {
              if (rendererError) {
                setRendererError(null);
                setRendererRetryTick((n) => n + 1);
              } else if (!activePack) {
                handleSelectCharacterLocal(DEFAULT_CHARACTER_ID);
              } else {
                setRigError(null);
                setRigRetryTick((n) => n + 1);
              }
            }}
          >
            {rendererError || activePack ? t.retry : characters[0].name}
          </button>
        </div>
      )}

      {/* Minimal non-interactive status badge (Ctrl-unlock readiness or 1.5s toast) */}
      {badgeText && (
        <div
          className="fixed bottom-3 left-1/2 -translate-x-1/2 z-30 w-max max-w-[calc(100vw-12px)] text-center px-3 py-1 rounded-xl text-[11px] font-medium pointer-events-none shadow-md"
          style={{
            background: 'rgba(15, 23, 42, 0.78)',
            color: '#f8fafc',
            backdropFilter: 'blur(10px)',
            border: '1px solid rgba(255, 255, 255, 0.16)',
          }}
        >
          {badgeText}
        </div>
      )}

      {/* Subtle Bottom-Right Proportional Resize Corner Handle (only when unlocked & hovered) */}
      <div
        ref={resizeGripRef}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        onLostPointerCapture={handleResizePointerUp}
        data-tooltip={t.petResizeHint}
        className={`fixed bottom-1 right-1 z-30 w-6 h-6 rounded-md flex items-end justify-end p-1 cursor-nwse-resize transition-opacity duration-150 ${
          showResizeGrip ? 'opacity-80 hover:opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        style={{
          background: 'rgba(15, 23, 42, 0.36)',
          border: '1px solid rgba(255, 255, 255, 0.3)',
        }}
      >
        <span
          className="block w-2.5 h-2.5 border-r-2 border-b-2 rounded-br-[2px]"
          style={{ borderColor: 'rgba(255, 255, 255, 0.92)' }}
        />
      </div>

      <span className="sr-only">{trackingMode}</span>
    </div>
  );
}

export default PetApp;
