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
import { composePartStates, resolveEffectivePartVisibility } from './characters/partVisibility';
import { Live2DPhysicsEngine, Live2DWebGLRenderer, parseRigManifest } from 'banana-live2d-player';
import { AudioLipSyncAnalyzer } from 'banana-live2d-player/lipsync';
import {
  createMicLipEnvelopeState,
  resetMicLipEnvelopeState,
  stepMicLipSpeed,
} from './engine/micLipEnvelope';
import { clearHeldPose, createHeldPose, stepHeldPose } from './engine/heldPose';
import { WebcamFaceTracker } from 'banana-live2d-player/tracking';
import type { CharacterPack } from './characters/types';
import {
  shouldSuppressPetContextMenu,
  type PetBridgeMessage,
  type PetCharacterOption,
  type PetLiveFrame,
  type PetMainAction,
  type PetPartStateMap,
  type PetSyncState,
} from './types/petBridge';
import { AgentDriverEngine } from './engine/agentDriver';
import {
  createPetAutoExpressionState,
  noteManualPetExpression,
  readPetAutoExpressionEnabled,
  resetPetAutoExpressionState,
  clearPetAutoExpressionOverlay,
  createPetAutoExpressionOverlay,
  applyPetAutoExpressionOverlay,
  stepPetAutoExpression,
  writePetAutoExpressionEnabled,
  type PetAutoExpressionStepInput,
} from './engine/petAutoExpression';
import { PetBridgeSocket } from './bridge/petBridgeClient';
import {
  applyPetManualPatch,
  applyPetRemoteLiveFrame,
  buildPetExpressionTarget,
  resolvePetCameraEndedState,
  switchPetCharacterPose,
} from './bridge/petPlayback';
import {
  beginPetInteractiveResize,
  createPetHitTestCache,
  createPetResizeDeferState,
  endPetInteractiveResize,
  evaluatePetHitTest,
  evaluatePetHitTestDetailed,
  GESTURE_MOVE_IPC_THROTTLE_MS,
  HIT_TEST_WHEEL_MOVE_EPSILON_PX,
  HIT_TEST_WHEEL_THROTTLE_MS,
  HIT_TEST_WHEEL_TTL_MS,
  invalidatePetHitTestCache,
  notePetViewportResize,
  resetPetResizeDeferState,
  resolvePetRenderSizeOverride,
  type PetHitTestEvaluation,
  type PetHitTestOptions,
} from './bridge/petPerformance';
import {
  applyDemoMotionParams,
  stepAgentDriverInto,
  stepCursorGazeInto,
  stepExpressionTarget,
} from './hooks/renderLoopCore';
import { useStudioRenderLoop } from './hooks/useStudioRenderLoop';
import { hasLiveVideoTrack, inspectForegroundWebcamState } from './hooks/webcamRecovery';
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
  const param = new URLSearchParams(window.location.search).get('character');
  const matched = findCharacterPack(param ?? undefined);
  return matched?.id ?? DEFAULT_CHARACTER_ID;
}

function charactersEqual(a: PetCharacterOption[], b: PetCharacterOption[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].name !== b[i].name || a[i].rigUrl !== b[i].rigUrl) {
      return false;
    }
  }
  return true;
}

function pointInElement(el: HTMLElement | null, x: number, y: number, pad = 6): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
}

export function PetApp() {
  const { locale, setLocale, t } = useI18n();
  // Callbacks read translations here so a language change never reconnects the bridge or stops the camera
  const tRef = useRef(t);
  tRef.current = t;
  const localeRef = useRef(locale);
  localeRef.current = locale;

  const defaultCharacters = useMemo<PetCharacterOption[]>(
    () =>
      CHARACTER_PACKS.map((c) => ({
        id: c.id,
        name: resolvePackCopy(c, locale).name,
        rigUrl: c.rigUrl,
      })),
    [locale]
  );

  const [characters, setCharacters] = useState<PetCharacterOption[]>(defaultCharacters);
  const [characterId, setCharacterId] = useState<string>(getInitialCharacterId);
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
  const [autoExpressionEnabled, setAutoExpressionEnabled] = useState<boolean>(
    readPetAutoExpressionEnabled
  );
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
  const physicsRef = useRef<Live2DPhysicsEngine>(new Live2DPhysicsEngine());
  const trackerRef = useRef<WebcamFaceTracker>(new WebcamFaceTracker());
  const audioRef = useRef<AudioLipSyncAnalyzer>(new AudioLipSyncAnalyzer());
  const micLipStateRef = useRef(createMicLipEnvelopeState());
  const socketRef = useRef<PetBridgeSocket | null>(null);
  const agentDriverRef = useRef<AgentDriverEngine | null>(null);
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
  const autoActiveExpressionIdRef = useRef<string | null>(null);
  const autoExprStateRef = useRef(createPetAutoExpressionState());
  const autoOverlayRef = useRef(createPetAutoExpressionOverlay());
  const activePresets = useMemo(
    () => listExpressionPresets(findCharacterPack(characterId) ?? getCharacterPack(DEFAULT_CHARACTER_ID)),
    [characterId]
  );
  const activePresetsRef = useRef(activePresets);
  activePresetsRef.current = activePresets;
  const autoExprStepInputRef = useRef<PetAutoExpressionStepInput>({
    dt: 0,
    enabled: true,
    paused: false,
    presets: activePresets,
  });
  const remoteFrameRef = useRef<PetLiveFrame | null>(null);
  const cursorTargetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const petTelemetryAccumRef = useRef<number>(0);

  const webcamActiveRef = useRef(false);
  webcamActiveRef.current = webcamActive;
  const audioActiveRef = useRef(false);
  audioActiveRef.current = audioActive;
  const autoExpressionEnabledRef = useRef(autoExpressionEnabled);
  autoExpressionEnabledRef.current = autoExpressionEnabled;
  const clickThroughLockedRef = useRef(false);
  clickThroughLockedRef.current = clickThroughLocked;
  const hoveredRef = useRef(false);
  hoveredRef.current = hovered;
  const [pageHidden, setPageHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  const rendering = mainStateHydrated && visible && !pageHidden;
  const renderingRef = useRef(rendering);
  renderingRef.current = rendering;
  useEffect(() => {
    const sync = () => setPageHidden(document.hidden);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  const ctrlPressedRef = useRef(false);
  const hasNativeCtrlPollingRef = useRef(true);
  const ctrlUnlockReadyRef = useRef(false);
  ctrlUnlockReadyRef.current = ctrlUnlockReady;
  const suppressContextMenuUntilRef = useRef(0);

  const isDraggingRef = useRef(false);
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
  const cursorGazeInputRef = useRef({
    cursorTarget: { x: 0, y: 0 },
    pointerClient: null as null,
    eyeAnchor: null as null,
    eyesOnly: false,
  });
  const webcamStartPromiseRef = useRef<Promise<void> | null>(null);
  const audioStartPromiseRef = useRef<Promise<void> | null>(null);
  const publishStatusRef = useRef<
    (overrides?: {
      visible?: boolean;
      clickThroughLocked?: boolean;
      captureProtected?: boolean;
      characterId?: string;
      webcamActive?: boolean;
      audioActive?: boolean;
    }) => void
  >(() => {});
  const cameraInterruptedRef = useRef(t.cameraInterrupted);
  cameraInterruptedRef.current = t.cameraInterrupted;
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
    (overrides?: {
      visible?: boolean;
      clickThroughLocked?: boolean;
      captureProtected?: boolean;
      characterId?: string;
      webcamActive?: boolean;
      audioActive?: boolean;
    }) => {
      const nextVisible = overrides?.visible ?? visible;
      const nextLocked = overrides?.clickThroughLocked ?? clickThroughLocked;
      const nextCaptureProtected = overrides?.captureProtected ?? captureProtected;
      const nextChar = overrides?.characterId ?? characterId;
      const nextWebcam = overrides?.webcamActive ?? webcamActive;
      const nextAudio = overrides?.audioActive ?? audioActive;

      window.petAPI?.syncTrayState({
        characterId: nextChar,
        characters,
        webcamActive: nextWebcam,
        audioActive: nextAudio,
        autoExpressionEnabled,
        menuLabels: t.petMenu,
      });

      if (!mainStateHydrated) return;

      socketRef.current?.send({
        type: 'pet:status',
        status: {
          available: true,
          open: true,
          visible: nextVisible,
          clickThroughLocked: nextLocked,
          captureProtected: nextCaptureProtected,
          captureProtectionSupported,
          characterId: nextChar,
          webcamActive: nextWebcam,
          audioActive: nextAudio,
          electronAvailable: true,
        },
      });
    },
    [
      audioActive,
      autoExpressionEnabled,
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

  const handlePetCameraEnded = useCallback(() => {
    const next = resolvePetCameraEndedState(
      trackingModeRef.current,
      cameraInterruptedRef.current
    );
    webcamStartPromiseRef.current = null;
    webcamActiveRef.current = false;
    trackerRef.current.stop();
    setWebcamActive(next.webcamActive);
    if (next.trackingMode !== trackingModeRef.current) {
      trackingModeRef.current = next.trackingMode;
      setTrackingMode(next.trackingMode);
    }
    publishStatusRef.current({ webcamActive: next.webcamActive });
    socketRef.current?.send({
      type: 'pet:telemetry',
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
      setWebcamActive(true);
      trackingModeRef.current = 'webcam';
      setTrackingMode('webcam');
      socketRef.current?.send({
        type: 'pet:telemetry',
        telemetry: { ...IDLE_TELEMETRY, active: true },
      });
    } catch (err) {
      if (webcamStartPromiseRef.current !== start) return;
      const error = err instanceof Error ? err.message : tRef.current.toastCameraFailed;
      setWebcamActive(false);
      publishStatusRef.current({ webcamActive: false });
      showPetToast(tRef.current.toastCameraFailed);
      socketRef.current?.send({
        type: 'pet:telemetry',
        telemetry: { ...IDLE_TELEMETRY, error },
      });
    } finally {
      if (webcamStartPromiseRef.current === start) {
        webcamStartPromiseRef.current = null;
      }
    }
  }, [handlePetCameraEnded, showPetToast]);

  const stopPetAudio = useCallback(() => {
    audioStartPromiseRef.current = null;
    audioRef.current.stop();
    resetMicLipEnvelopeState(micLipStateRef.current);
    setAudioActive(false);
  }, []);

  const handlePetAudioUnavailable = useCallback((error: string) => {
    setAudioActive(false);
    publishStatusRef.current({ audioActive: false });
    showPetToast(tRef.current.toastMicDenied);
    socketRef.current?.send({
      type: 'pet:telemetry',
      telemetry: { ...IDLE_TELEMETRY, error },
    });
  }, [showPetToast]);

  const startPetAudio = useCallback(async () => {
    if (audioActiveRef.current || audioStartPromiseRef.current) return;
    // The analyzer reports a lost device (unplugged or permission revoked) only for the current session.
    const start = audioRef.current.start(() => handlePetAudioUnavailable(tRef.current.toastMicDenied));
    audioStartPromiseRef.current = start;
    try {
      await start;
      if (audioStartPromiseRef.current !== start || !audioRef.current.isRunning()) return;
      setAudioActive(true);
    } catch (err) {
      if (audioStartPromiseRef.current === start) {
        handlePetAudioUnavailable(err instanceof Error ? err.message : tRef.current.toastMicDenied);
      }
    } finally {
      if (audioStartPromiseRef.current === start) {
        audioStartPromiseRef.current = null;
      }
    }
  }, [handlePetAudioUnavailable]);

  const computeEffectivePetParts = useCallback((packOverride?: CharacterPack): PetPartStateMap => {
    const pack =
      packOverride ??
      findCharacterPack(characterIdRef.current) ??
      getCharacterPack(DEFAULT_CHARACTER_ID);
    const baseVisibility: Record<string, boolean> = {};
    for (const [id, st] of Object.entries(partStatesRef.current)) {
      baseVisibility[id] = st.visible;
    }
    const activePreset = resolveExpressionPreset(
      autoActiveExpressionIdRef.current ?? activeExpressionIdRef.current,
      pack
    );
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
      return composed;
    },
    [computeEffectivePetParts]
  );

  const handleSelectCharacterLocal = useCallback((nextId: string) => {
    if (nextId !== characterIdRef.current) {
      const prevPack =
        findCharacterPack(characterIdRef.current) ?? getCharacterPack(DEFAULT_CHARACTER_ID);
      const nextPack = findCharacterPack(nextId) ?? getCharacterPack(DEFAULT_CHARACTER_ID);
      manualParamsRef.current = switchPetCharacterPose(
        manualParamsRef.current, targetParamsRef.current, prevPack, nextPack
      );
      targetParamsRef.current = null;
      characterIdRef.current = nextId;
      activeExpressionIdRef.current = 'default';
      autoActiveExpressionIdRef.current = null;
      resetPetAutoExpressionState(autoExprStateRef.current);
      clearPetAutoExpressionOverlay(autoOverlayRef.current);
      exprPartOverridesRef.current = {};
      partStatesRef.current = {};
    }
    setCharacterId(nextId);
    socketRef.current?.send({ type: 'pet:character-changed', characterId: nextId });
  }, []);

  // Clean up media streams and toast timer only when PetApp unmounts (never on renderer retry).
  useEffect(() => {
    return () => {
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
      trackerRef.current.stop();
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
        if (!activeRigUrl && errorTelemetrySentRef.current) {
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

  const activeRigUrl = useMemo(() => {
    const activeChar =
      characters.find((c) => c.id === characterId) ??
      defaultCharacters.find((c) => c.id === characterId) ??
      defaultCharacters[0];
    return activeChar?.rigUrl ?? '';
  }, [characterId, characters, defaultCharacters]);

  // Load / hot-swap character rig (strictly keyed on primitive activeRigUrl)
  useEffect(() => {
    if (!activeRigUrl || !rendererRef.current) return;
    let cancelled = false;

    async function loadRig() {
      setLoading(true);
      setRigError(null);
      try {
        const pack = findCharacterPack(characterId) ?? getCharacterPack(DEFAULT_CHARACTER_ID);
        const res = await fetch(activeRigUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rawJson: unknown = await res.json();
        const data = parseRigManifest(rawJson, pack.id);
        if (cancelled) return;
        const defaults: Record<string, boolean> = {};
        const opacities: Record<string, number> = {};
        for (const p of data.parts) {
          defaults[p.id] = p.visible;
          opacities[p.id] = p.opacity;
        }
        rigDefaultsRef.current = defaults;
        rigOpacitiesRef.current = opacities;
        physicsRef.current.setChains(data.physics, data.physicsFps);
        physicsRef.current.setHeadRange(data.headRange);
        physicsRef.current.setHairTuning(pack.render.hairPhysics);
        physicsRef.current.reset();
        if (rendererRef.current) {
          await rendererRef.current.loadRig(data, pack.render);
          if (!cancelled) {
            setRigError(null);
            if (errorTelemetrySentRef.current) {
              errorTelemetrySentRef.current = false;
              if (!trackerRef.current.isRunning()) {
                socketRef.current?.send({ type: 'pet:telemetry', telemetry: IDLE_TELEMETRY });
              }
            }
            syncEffectivePetParts(pack);
            invalidatePetHitTestCache(hitTestCacheRef.current);
          }
        }
      } catch (err) {
        if (!cancelled) {
          const error = err instanceof Error ? err.message : String(err);
          setRigError(error);
          showPetToast(loadFailedRef.current);
          errorTelemetrySentRef.current = true;
          socketRef.current?.send({
            type: 'pet:telemetry',
            telemetry: { ...IDLE_TELEMETRY, error },
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadRig();
    return () => {
      cancelled = true;
    };
  }, [activeRigUrl, characterId, contextRestoreTick, rendererRetryTick, rigRetryTick, showPetToast, syncEffectivePetParts]);

  // Apply synced state from Studio WebUI
  const applySyncState = useCallback(
    (state: PetSyncState) => {
      if (state.locale !== localeRef.current && LOCALES.some((l) => l.id === state.locale)) {
        localeRef.current = state.locale;
        setLocale(state.locale);
      }
      if (Array.isArray(state.characters) && state.characters.length > 0) {
        setCharacters((prev) => (charactersEqual(prev, state.characters) ? prev : state.characters));
      }
      const charChanged = Boolean(state.characterId && state.characterId !== characterIdRef.current);
      if (state.characterId) {
        setCharacterId((prev) => (prev === state.characterId ? prev : state.characterId));
      }
      let shouldSyncParts = false;
      if (charChanged) {
        autoActiveExpressionIdRef.current = null;
        resetPetAutoExpressionState(autoExprStateRef.current);
        clearPetAutoExpressionOverlay(autoOverlayRef.current);
        exprPartOverridesRef.current = {};
        if (!state.partStates) {
          partStatesRef.current = {};
        }
      }
      if (state.activeExpressionId) {
        const exprChanged = state.activeExpressionId !== activeExpressionIdRef.current;
        activeExpressionIdRef.current = state.activeExpressionId;
        // Any Studio pose sync (re-picking the same expression, Reset Pose, slider edits) is user input.
        if (!charChanged && (exprChanged || (autoActiveExpressionIdRef.current !== null && Boolean(state.manualParams)))) {
          autoActiveExpressionIdRef.current = null;
          noteManualPetExpression(autoExprStateRef.current);
        }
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
        targetParamsRef.current = { ...createDefaultParams(), ...state.manualParams };
      }
      if (typeof state.head9AxisEnabled === 'boolean') {
        petRenderOptionsRef.current.head9AxisEnabled = state.head9AxisEnabled;
      }
      // Only honor explicit handoff booleans (initial boot/reconnect); runtime toggles use tracking:command
      if (typeof state.webcamEnabled === 'boolean') {
        if (state.webcamEnabled && !trackerRef.current.isRunning()) {
          void startPetWebcam();
        } else if (!state.webcamEnabled && trackerRef.current.isRunning()) {
          stopPetWebcam();
        }
      }
      if (typeof state.audioLipSyncEnabled === 'boolean') {
        if (state.audioLipSyncEnabled && !audioActiveRef.current) {
          void startPetAudio();
        } else if (!state.audioLipSyncEnabled && audioActiveRef.current) {
          stopPetAudio();
        }
      }
    },
    [setLocale, startPetAudio, startPetWebcam, stopPetAudio, stopPetWebcam, syncEffectivePetParts]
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
    const sock = new PetBridgeSocket(
      'pet',
      (msg: PetBridgeMessage) => {
        if (msg.type === 'state:sync') {
          applySyncState(msg.state);
        } else if (msg.type === 'frame:params') {
          remoteFrameRef.current = msg.frame;
          if (msg.frame.source === 'manual' && !msg.frame.mouthOnly) {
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
          if (!msg.connected) {
            remoteFrameRef.current = null;
          }
        }
      },
      (connected) => {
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
      socketRef.current = null;
    };
  }, [applySyncState, calibratePet, startPetAudio, startPetWebcam, stopPetAudio, stopPetWebcam]);

  // Local dev Agent Driver WebSocket bridge (role=pet)
  useEffect(() => {
    const engine = new AgentDriverEngine({
      role: 'pet',
      schedulePlaybackCheck: window.petAPI?.schedulePlaybackCheck,
      getCanvas: () => canvasRef.current,
      getCapabilities: () => {
        const pack =
          findCharacterPack(characterIdRef.current) ?? getCharacterPack(DEFAULT_CHARACTER_ID);
        const effectiveStates = computeEffectivePetParts(pack);
        return {
          role: 'pet',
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
      onExpression: (expressionId) => {
        const pack =
          findCharacterPack(characterIdRef.current) ?? getCharacterPack(DEFAULT_CHARACTER_ID);
        const preset = resolveExpressionPreset(expressionId, pack);
        if (!preset) return;
        autoActiveExpressionIdRef.current = null;
        activeExpressionIdRef.current = preset.id;
        noteManualPetExpression(autoExprStateRef.current);
        exprPartOverridesRef.current = {};
        targetParamsRef.current = buildPetExpressionTarget(
          manualParamsRef.current, targetParamsRef.current, preset.params
        );
        syncEffectivePetParts(pack);
      },
      onProps: (propsPatch) => {
        const pack =
          findCharacterPack(characterIdRef.current) ?? getCharacterPack(DEFAULT_CHARACTER_ID);
        const next: PetPartStateMap = { ...partStatesRef.current };
        // Agent takeover: drop any temporary auto expression before resolving parts.
        autoActiveExpressionIdRef.current = null;
        noteManualPetExpression(autoExprStateRef.current);
        const activePreset = resolveExpressionPreset(activeExpressionIdRef.current, pack);
        const nextOverrides: Record<string, boolean> = { ...exprPartOverridesRef.current };
        for (const [partId, isVisible] of Object.entries(propsPatch)) {
          next[partId] = { ...(next[partId] ?? { visible: false, opacity: 1 }), visible: isVisible };
          if (activePreset?.partVisibility && partId in activePreset.partVisibility) {
            nextOverrides[partId] = isVisible;
          }
        }
        partStatesRef.current = next;
        exprPartOverridesRef.current = nextOverrides;
        syncEffectivePetParts(pack);
      },
      onCharacter: (charId) => {
        const matched = findCharacterPack(charId);
        if (!matched) return;
        handleSelectCharacterLocal(matched.id);
      },
    });

    agentDriverRef.current = engine;
    engine.connect();
    return () => {
      engine.dispose();
      if (agentDriverRef.current === engine) {
        agentDriverRef.current = null;
      }
    };
  }, [computeEffectivePetParts, handleSelectCharacterLocal, syncEffectivePetParts]);

  useEffect(() => {
    agentDriverRef.current?.notifyCapabilitiesChanged();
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
      if (!isDraggingRef.current && !isResizingRef.current) {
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
    (x: number, y: number, options?: PetHitTestOptions): boolean => {
      const renderer = rendererRef.current;
      if (!renderer) return false;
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

  const probeOpaqueDetailed = useCallback(
    (x: number, y: number, options?: PetHitTestOptions): PetHitTestEvaluation => {
      const renderer = rendererRef.current;
      if (!renderer) return { opaque: false, throttled: false, retryAfterMs: 0 };
      return evaluatePetHitTestDetailed(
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

      if (isDraggingRef.current || isResizingRef.current) {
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
        const hit = probeOpaqueDetailed(x, y, forceHitTest ? { force: true } : undefined);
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
        const hit = probeOpaqueDetailed(x, y, forceHitTest ? { force: true } : undefined);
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
    [cancelHoverHide, clearTrailingHitTimer, probeOpaqueDetailed, scheduleHoverHide, setPassthrough]
  );

  const cancelActiveGestures = useCallback(() => {
    clearTrailingHitTimer();
    if (wheelZoomHideTimerRef.current !== null) {
      window.clearTimeout(wheelZoomHideTimerRef.current);
      wheelZoomHideTimerRef.current = null;
    }
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      window.petAPI?.endDrag();
    }
    if (isResizingRef.current) {
      isResizingRef.current = false;
      endPetInteractiveResize(resizeDeferRef.current);
      window.petAPI?.endResize();
    }
    setIsResizing(false);
  }, [clearTrailingHitTimer]);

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
      cursorTargetRef.current = tick.normalized;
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
        handleSelectCharacterLocal(action.characterId);
      } else if (action.type === 'toggle-webcam') {
        if (webcamActiveRef.current) {
          stopPetWebcam();
        } else {
          void startPetWebcam();
        }
      } else if (action.type === 'calibrate') {
        calibratePet();
      } else if (action.type === 'toggle-audio') {
        if (audioActiveRef.current) {
          stopPetAudio();
        } else {
          void startPetAudio();
        }
      } else if (action.type === 'toggle-auto-expression') {
        const next = !autoExpressionEnabledRef.current;
        autoExpressionEnabledRef.current = next;
        writePetAutoExpressionEnabled(next);
        setAutoExpressionEnabled(next);
      } else if (action.type === 'lock-changed') {
        liveLockReceived = true;
        cancelActiveGestures();
        clearTrailingHitTimer();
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
        setCaptureProtected(action.captureProtected);
        showPetToast(
          action.captureProtected
            ? tRef.current.petCaptureProtectedToastOn
            : tRef.current.petCaptureProtectedToastOff
        );
      } else if (action.type === 'visibility-changed') {
        liveVisibleReceived = true;
        if (!action.visible) {
          cancelActiveGestures();
          clearTrailingHitTimer();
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
        clearTrailingHitTimer();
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
          }
          setCaptureProtectionSupported(Boolean(snapshot.captureProtectionSupported));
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
    cancelHoverHide,
    clearTrailingHitTimer,
    evaluatePointerAt,
    handleSelectCharacterLocal,
    showPetToast,
    startPetAudio,
    startPetWebcam,
    stopPetAudio,
    stopPetWebcam,
    calibratePet,
  ]);

  // Keep Studio's camera status current at low frequency without running physics.
  useEffect(() => {
    if (rendering || !webcamActive) return;
    const timer = window.setInterval(() => {
      if (!trackerRef.current.isRunning()) return;
      if (!hasLiveVideoTrack(videoRef.current?.srcObject)) {
        handlePetCameraEnded();
        return;
      }
      const { telemetry } = trackerRef.current.step(trackingConfigRef.current, { petEyeCompensation: true });
      socketRef.current?.send({ type: 'pet:telemetry', telemetry });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [handlePetCameraEnded, rendering, webcamActive]);

  // Chromium can still schedule frames if the tray hid the window before ready-to-show.
  useStudioRenderLoop({
    enabled: rendering,
    onSuspend: () => {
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
      // Auto expressions are a render-time overlay: the saved manual pose is never written.
      const autoState = autoExprStateRef.current;
      const autoInput = autoExprStepInputRef.current;
      autoInput.dt = dt;
      autoInput.enabled = autoExpressionEnabledRef.current;
      autoInput.paused =
        trackerRef.current.isRunning() || Boolean(agentDriverRef.current?.isActive());
      autoInput.presets = activePresetsRef.current;
      stepPetAutoExpression(autoState, autoInput);
      const autoPreset = autoState.activePreset;
      const autoPresetId = autoPreset ? autoPreset.id : null;
      if (autoPresetId !== autoActiveExpressionIdRef.current) {
        autoActiveExpressionIdRef.current = autoPresetId;
        syncEffectivePetParts();
      }

      if (targetParamsRef.current) {
        if (stepExpressionTarget(manualParamsRef.current, targetParamsRef.current, dt)) {
          targetParamsRef.current = null;
        }
      }

      const working = scratch.workingParams;
      Object.assign(working, manualParamsRef.current);
      applyPetAutoExpressionOverlay(
        working,
        manualParamsRef.current,
        autoOverlayRef.current,
        autoPreset ? autoPreset.params : null,
        dt
      );
      const mode = trackingModeRef.current;
      let allowAutoBlink = true;

      // 1. Pet-side MediaPipe webcam face tracking with downward-gaze anti-squint & centering
      let faceApplied = false;
      let trackedFace: Partial<ParamValues> | null = null;
      const webcamRunning = trackerRef.current.isRunning();
      if (webcamRunning) {
        const { params: tracked, telemetry: tel } = trackerRef.current.step(
          trackingConfigRef.current,
          { petEyeCompensation: true }
        );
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
        } else if (mode !== 'manual') {
          const gazeInput = cursorGazeInputRef.current;
          gazeInput.cursorTarget = cursorTargetRef.current;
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
      } else {
        resetMicLipEnvelopeState(micLipStateRef.current);
      }

      // 4. Remote live frame from WebUI (TTS mouth highest priority; TTL 250ms)
      applyPetRemoteLiveFrame(working, remoteFrameRef.current, Date.now());

      // 5. Autonomous AI Agent driver (keyframes, lip-sync, semantic idle motion, blend-out)
      if (stepAgentDriverInto(working, agentDriverRef.current, dt)) {
        allowAutoBlink = false;
      }

      const finalParams = physicsRef.current.update(
        dt,
        working,
        physicsConfigRef.current,
        allowAutoBlink
      );
      const sizeOverride = resolvePetRenderSizeOverride(resizeDeferRef.current, now);
      rendererRef.current?.render(finalParams, petRenderOptionsRef.current, sizeOverride);
    },
  });

  // Pointer drag, Ctrl+Left-Click passthrough toggle, right-click menu & wheel zoom
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (showResizeGripRef.current && pointInElement(resizeGripRef.current, e.clientX, e.clientY, 2)) {
      return;
    }
    const isCtrl = e.ctrlKey || ctrlPressedRef.current;
    const overChar = probeOpaqueAt(e.clientX, e.clientY, { force: true });

    // Ctrl + Left Click toggles click-through lock without triggering a drag or macOS context menu
    if (isCtrl && overChar) {
      e.preventDefault();
      suppressContextMenuUntilRef.current = performance.now() + 500;
      window.petAPI?.setClickThroughLocked(!clickThroughLockedRef.current);
      return;
    }

    if (clickThroughLockedRef.current || !overChar) return;
    isDraggingRef.current = true;
    lastGestureMoveIpcRef.current = 0;
    e.currentTarget.setPointerCapture(e.pointerId);
    window.petAPI?.startDrag();
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const now = performance.now();
    if (isDraggingRef.current) {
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

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      window.petAPI?.endDrag();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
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
    if (!probeOpaqueAt(e.clientX, e.clientY, { force: true })) return;
    window.petAPI?.showContextMenu();
  };

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (clickThroughLockedRef.current) return;
    const overChar = probeOpaqueAt(e.clientX, e.clientY, {
      moveEpsilonPx: HIT_TEST_WHEEL_MOVE_EPSILON_PX,
      moveThrottleMs: HIT_TEST_WHEEL_THROTTLE_MS,
      stationaryTtlMs: HIT_TEST_WHEEL_TTL_MS,
    });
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
    // With "one screen at a time" scrolling on Windows, deltaY counts pages: treat it as a notch.
    window.petAPI?.wheelZoom(
      e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? Math.sign(e.deltaY) * 100 : e.deltaY
    );
  };

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || clickThroughLockedRef.current) return;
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
    endPetInteractiveResize(resizeDeferRef.current);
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
      onPointerUp={handleStagePointerUp}
      onPointerCancel={handleStagePointerUp}
      onLostPointerCapture={handleStagePointerUp}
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
          <p role="alert">{rendererError ? t.webglRecovery : t.loadFailed}</p>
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
              } else {
                setRigError(null);
                setRigRetryTick((n) => n + 1);
              }
            }}
          >
            {t.retry}
          </button>
        </div>
      )}

      {/* Minimal non-interactive status badge (Ctrl-unlock readiness or 1.5s toast) */}
      {badgeText && (
        <div
          className="fixed bottom-3 left-1/2 -translate-x-1/2 z-30 max-w-[calc(100vw-12px)] truncate px-3 py-1 rounded-full text-[11px] font-medium whitespace-nowrap pointer-events-none shadow-md"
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
