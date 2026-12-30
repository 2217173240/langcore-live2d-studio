import {
  createDefaultParams,
  type ExpressionPreset,
  type ParamId,
  type ParamValues,
  type RenderOptions,
  type TrackingTelemetry,
} from '../types/live2d.ts';
import type { AgentKeyframe, PosePatch } from '../types/agentDriver.ts';
import type { PetLiveFrame, PetWindowGeometry } from '../types/petBridge.ts';
import { applyPetRemoteLiveFrame, PET_REMOTE_FRAME_TTL_MS } from '../bridge/petPlayback.ts';
import { arbitrateParams, type ArbitrationInput, type ArbitrationOutput, type PoseCandidate } from '../engine/arbitrateParams.ts';
import { createCoGazeState, resolveSpatialFocus, type FocusPoint, type FocusView } from '../engine/spatialFocus.ts';
import {
  applyPetAutoExpressionOverlay,
  clearPetAutoExpressionOverlay,
  createPetAutoExpressionOverlay,
  createPetAutoExpressionState,
  noteManualPetExpression,
  readPetAutoExpressionEnabled,
  releasePetAutoExpressionMouth,
  resetPetAutoExpressionState,
  stepPetAutoExpression,
  type PetAutoExpressionStepInput,
} from '../engine/petAutoExpression.ts';
import {
  applyCursorGazeParams,
  computeCursorGazeTargets,
  stepCursorGaze,
  type EyeGazeAnchor,
  type Point2D,
} from '../engine/cursorGaze.ts';
import {
  compileAgentKeyframes,
  evaluateCompiledAgentKeyframes,
  type CompiledAgentTimeline,
} from '../engine/agentTimeline.ts';

const MAX_FRAME_DT_SEC = 0.05;
const EXPRESSION_BLEND_RATE = 11;
const EXPRESSION_SETTLE_EPSILON = 0.004;
const STUDIO_UI_SYNC_INTERVAL_SEC = 0.066;
const NEUTRAL_GAZE = { eyeTargetX: 0, eyeTargetY: 0, headTargetX: 0, headTargetY: 0 };
// Two saturated head axes settle below 0.001 in 600 ms at the cursor filter's 6.8/s rate.
const GAZE_RELEASE_SPEED = 1.9;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Exponentially interpolate `manualParams` toward `targetExpr` in-place.
 * Returns true once every targeted channel has settled within `EXPRESSION_SETTLE_EPSILON`
 * and been snapped to its exact target value.
 */
export function stepExpressionTarget(
  manualParams: ParamValues,
  targetExpr: Partial<ParamValues>,
  dt: number
): boolean {
  const alpha = 1 - Math.exp(-EXPRESSION_BLEND_RATE * dt);
  let maxDiff = 0;
  for (const k in targetExpr) {
    const targetVal = targetExpr[k as ParamId];
    if (typeof targetVal !== 'number') continue;
    const id = k as ParamId;
    const next = lerp(manualParams[id], targetVal, alpha);
    manualParams[id] = next;
    const diff = Math.abs(next - targetVal);
    if (diff > maxDiff) maxDiff = diff;
  }
  if (maxDiff < EXPRESSION_SETTLE_EPSILON) {
    for (const k in targetExpr) {
      const targetVal = targetExpr[k as ParamId];
      if (typeof targetVal !== 'number') continue;
      manualParams[k as ParamId] = targetVal;
    }
    return true;
  }
  return false;
}

/** Apply the shared Demo mode procedural idle & 5 Hz conversational syllable wave in-place. */
export function applyDemoMotionParams(working: ParamValues, nowMs: number): void {
  const tSec = nowMs / 1000;
  working.ParamAngleX = Math.sin(tSec * 0.92) * 16 + Math.sin(tSec * 0.37) * 4;
  working.ParamAngleY = Math.sin(tSec * 1.2) * 8;
  working.ParamAngleZ = Math.cos(tSec * 0.78) * 7.5;
  working.ParamBodyAngleX = Math.sin(tSec * 0.92 - 0.35) * 7.5;
  working.ParamBodyAngleY = Math.sin(tSec * 1.2 - 0.4) * 3.5;
  working.ParamBodyAngleZ = Math.cos(tSec * 0.78 - 0.32) * 5.2;
  working.ParamArmL = Math.sin(tSec * 1.15) * 0.2;
  working.ParamArmR = Math.sin(tSec * 1.15 + 0.6) * 0.2;
  working.ParamEyeBallX = Math.sin(tSec * 1.35) * 0.7;
  working.ParamEyeBallY = Math.sin(tSec * 0.85) * 0.32;
  const talkGate = Math.max(0, Math.sin(tSec * 0.85));
  // 5 Hz: conversational syllable rate (~4-5 per second); 5.2 rad/s was only 0.83 Hz.
  const syllable = Math.max(0, Math.sin(tSec * Math.PI * 10) * 0.5 + 0.5) * talkGate;
  working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, syllable * 0.68);
  working.ParamMouthFunnel = Math.max(
    working.ParamMouthFunnel,
    Math.max(0, Math.cos(tSec * 2.1)) * 0.4 * talkGate
  );
  working.ParamMouthForm = lerp(
    working.ParamMouthForm,
    0.35 + Math.sin(tSec * 1.7) * 0.5,
    talkGate * 0.6
  );
}

/** Resolve cursor gaze targets, smooth eye & head states, and apply onto `working`. */
export function stepCursorGazeInto(
  working: ParamValues,
  input: {
    cursorTarget: Point2D;
    pointerClient: Point2D | null;
    eyeAnchor: EyeGazeAnchor | null;
    eyesOnly: boolean;
  },
  eyeSmooth: Point2D,
  headSmooth: Point2D,
  dt: number
): void {
  const targets = computeCursorGazeTargets(input);
  stepCursorGaze(eyeSmooth, headSmooth, targets, dt);
  applyCursorGazeParams(working, eyeSmooth, headSmooth);
}

export interface ManualMouthValues {
  ParamMouthOpenY: number;
  ParamMouthForm: number;
  ParamMouthFunnel: number;
  ParamMouthPucker: number;
  ParamMouthTongueOut: number;
  ParamMouthPress: number;
  ParamMouthShrug: number;
  ParamMouthUpperUp: number;
  ParamMouthLowerDown: number;
}

function pickFurtherFromRest(current: number, target: number | undefined, rest: number): number {
  if (typeof target !== 'number') return current;
  return Math.abs(target - rest) > Math.abs(current - rest) ? target : current;
}

/**
 * Merge manual mouth parameters with any pending expression target (choosing whichever value
 * departs further from rest) so singing lip-sync yields immediately on early blend frames.
 */
export function resolveEffectiveManualMouth(
  manual: ParamValues,
  targetExpr: Partial<ParamValues> | null,
  out: ManualMouthValues
): ManualMouthValues {
  out.ParamMouthOpenY = pickFurtherFromRest(manual.ParamMouthOpenY, targetExpr?.ParamMouthOpenY, 0);
  out.ParamMouthForm = pickFurtherFromRest(manual.ParamMouthForm, targetExpr?.ParamMouthForm, 0.25);
  out.ParamMouthFunnel = pickFurtherFromRest(manual.ParamMouthFunnel, targetExpr?.ParamMouthFunnel, 0);
  out.ParamMouthPucker = pickFurtherFromRest(manual.ParamMouthPucker, targetExpr?.ParamMouthPucker, 0);
  out.ParamMouthTongueOut = pickFurtherFromRest(manual.ParamMouthTongueOut, targetExpr?.ParamMouthTongueOut, 0);
  out.ParamMouthPress = pickFurtherFromRest(manual.ParamMouthPress, targetExpr?.ParamMouthPress, 0);
  out.ParamMouthShrug = pickFurtherFromRest(manual.ParamMouthShrug, targetExpr?.ParamMouthShrug, 0);
  out.ParamMouthUpperUp = pickFurtherFromRest(manual.ParamMouthUpperUp, targetExpr?.ParamMouthUpperUp, 0);
  out.ParamMouthLowerDown = pickFurtherFromRest(manual.ParamMouthLowerDown, targetExpr?.ParamMouthLowerDown, 0);
  return out;
}

interface SpeechMouthSnapshot {
  open: number;
  form: number;
  funnel: number;
  pucker: number;
}

/** Apply active speech synthesis viseme values and clear secondary fine-mouth channels. */
export function applySpeechMouthOverride(
  working: PosePatch,
  mouth: SpeechMouthSnapshot
): void {
  working.ParamMouthOpenY = mouth.open;
  working.ParamMouthForm = mouth.form;
  working.ParamMouthFunnel = mouth.funnel;
  working.ParamMouthPucker = mouth.pucker;
  working.ParamMouthTongueOut = 0;
  working.ParamMouthPress = 0;
  working.ParamMouthShrug = 0;
  working.ParamMouthUpperUp = 0;
  working.ParamMouthLowerDown = 0;
}

interface AgentDriverFrameSource {
  sample(working: ParamValues, dt: number): boolean;
  isControllingEyes(): boolean;
  getSampledSpeech?(): PosePatch | undefined;
}

// Browser Studio and the frameless Pet have independent client coordinate systems.
// Only an explicit bridge observation carries the source viewport for remapping.
type StudioFocusPoint = FocusPoint & { sourceViewportCss?: { width: number; height: number } };

export function studioFocusTarget(point: FocusPoint | null, revision: number, width: number, height: number): StudioFocusPoint | null {
  if (!point || point.viewRevision !== revision) return null;
  return point.space === 'client-css' ? { ...point, sourceViewportCss: { width, height } } : { ...point };
}

export function petFocusTarget(point: StudioFocusPoint | null, revision: number, width: number, height: number): FocusPoint | null {
  if (!point) return null;
  if (point.space === 'screen-dip') return { ...point, viewRevision: revision };
  const source = point.sourceViewportCss;
  if (!source) return point.viewRevision === revision ? point : null;
  if (point.space !== 'client-css' || !Number.isFinite(source.width) || !Number.isFinite(source.height) ||
      source.width <= 0 || source.height <= 0 || width <= 0 || height <= 0) return null;
  return { ...point, viewRevision: revision, x: point.x * width / source.width, y: point.y * height / source.height };
}

/** One instance per renderer. Resolve spatial observations only on input or view changes. */
export class HostRenderFrame {
  private readonly view: FocusView = {
    currentViewRevision: 0, viewportWidth: 0, viewportHeight: 0,
    faceOriginCss: { x: 0, y: 0 }, gazeRadiusCss: { x: 0, y: 0 },
  };
  private readonly gaze = createCoGazeState();
  private gazeEyeWeight = 0;
  private focus: FocusPoint | null = null;
  private receivedAt = 0;
  private readonly chain = createPetAutoExpressionState();
  private readonly overlay = createPetAutoExpressionOverlay();
  private readonly overlayPose = createDefaultParams();
  private manual: ParamValues | null = null;
  private autoEnabled = readPetAutoExpressionEnabled();
  private userBusy = false;
  private lastActiveWindowId: string | null | undefined = undefined;
  private lastGeometryRevision?: number;
  private readonly auto: PetAutoExpressionStepInput = { dt: 0, enabled: false, paused: false, presets: [] };
  private readonly plugins: PoseCandidate = { source: 'pose', values: {} };
  private readonly speech: PoseCandidate = { source: 'finite', values: {}, authorized: true };
  private readonly tts: PoseCandidate = { source: 'studioTts', values: {} };
  private readonly remote: PoseCandidate = { source: 'petSpeech', values: {}, authorized: true };
  private readonly input: ArbitrationInput = {
    base: {}, now: 0, candidates: [this.plugins, this.speech, this.tts, this.remote],
  };
  private readonly output: ArbitrationOutput = { params: {}, allowAutoBlink: true };

  getViewRevision = () => this.view.currentViewRevision;
  readPose = () => this.output.params;
  setAutoEnabled = (enabled: boolean) => {
    this.autoEnabled = enabled;
  };
  getAutoEnabled = () => this.autoEnabled;
  setPhysicalInputYield = (busy: boolean) => {
    this.userBusy = busy;
    if (busy) this.setFocusPoint(null);
  };
  isYieldingToUser = () => this.userBusy;

  invalidateView = () => {
    this.view.currentViewRevision++;
    this.setFocusPoint(null);
  };

  updateGeometry(geometry: PetWindowGeometry) {
    const previous = this.view.windowBoundsDip;
    const bounds = geometry.boundsDip;
    const activeChanged = geometry.activeWindowId !== undefined && geometry.activeWindowId !== this.lastActiveWindowId;
    // Character resets can advance the renderer beyond Electron's revision.
    // Repeated reports of that same native view only update the input fence.
    if (activeChanged || geometry.viewRevision !== this.lastGeometryRevision ||
        previous?.x !== bounds.x || previous.y !== bounds.y ||
        previous.width !== bounds.width || previous.height !== bounds.height ||
        this.view.scaleFactor !== geometry.scaleFactor) {
      this.invalidateView();
      this.view.currentViewRevision = Math.max(this.view.currentViewRevision, geometry.viewRevision);
    }
    this.lastGeometryRevision = geometry.viewRevision;
    this.lastActiveWindowId = geometry.activeWindowId;
    this.view.windowBoundsDip = bounds;
    this.view.scaleFactor = geometry.scaleFactor;
    this.setPhysicalInputYield(geometry.userBusy === true);
  }

  setFocusPoint = (point: FocusPoint | null, now = performance.now()) => {
    this.focus = !this.userBusy && point && point.viewRevision === this.getViewRevision() ? { ...point } : null;
    this.receivedAt = now;
    this.gaze.target = null;
  };

  get needsAnchor() { return !!this.focus && !this.gaze.target; }

  resolveFocus(now: number, face: Point2D | null | undefined, width: number, height: number): boolean {
    if (this.userBusy) {
      if (this.focus) this.setFocusPoint(null);
      return false;
    }
    const focus = this.focus;
    if (!focus) return false;
    const age = Math.max(0, now - this.receivedAt);
    if (focus.viewRevision !== this.getViewRevision() || (focus.ttlMs !== undefined && age >= focus.ttlMs)) {
      this.setFocusPoint(null);
      return false;
    }
    if (!this.gaze.target) {
      const view = this.view;
      view.ageMs = age;
      view.viewportWidth = width;
      view.viewportHeight = height;
      view.faceOriginCss.x = face?.x ?? width / 2;
      view.faceOriginCss.y = face?.y ?? height / 2;
      view.gazeRadiusCss.x = Math.max(120, width * 0.45);
      view.gazeRadiusCss.y = Math.max(120, height * 0.45);
      this.gaze.target = resolveSpatialFocus(focus, view);
      if (!this.gaze.target) this.setFocusPoint(null);
    }
    return !!this.gaze.target;
  }

  resetCharacter() {
    this.invalidateView();
    this.gaze.eye.x = this.gaze.eye.y = this.gaze.head.x = this.gaze.head.y = 0;
    this.gazeEyeWeight = 0;
    resetPetAutoExpressionState(this.chain);
    clearPetAutoExpressionOverlay(this.overlay);
  }

  manualEdit() {
    noteManualPetExpression(this.chain);
    clearPetAutoExpressionOverlay(this.overlay);
  }

  /** Start from the saved pose every frame. Live inputs may override any temporary channel. */
  begin(working: ParamValues, manual: ParamValues, now: number, dt: number,
    presets: readonly ExpressionPreset[], enabled: boolean, paused: boolean) {
    this.input.now = now;
    this.remote.active = this.tts.active = this.plugins.active = false;
    this.manual = manual;
    Object.assign(working, manual);
    this.auto.dt = dt;
    this.auto.presets = presets;
    this.auto.enabled = enabled && this.autoEnabled;
    this.auto.paused = paused;
  }

  private applyAutoExpression(working: ParamValues, speechActive: boolean) {
    const manual = this.manual;
    if (!manual) return;
    // The first PCM sample may arrive this frame, before isActive() has seen a generation.
    this.auto.paused ||= speechActive;
    stepPetAutoExpression(this.chain, this.auto);
    if ((this.auto.paused || !this.auto.enabled) && this.overlay.count) releasePetAutoExpressionMouth(this.overlay);
    if (!applyPetAutoExpressionOverlay(this.overlayPose, manual, this.overlay,
      this.chain.activePreset?.params ?? null, this.auto.dt)) return;
    for (const key in this.overlay.values) {
      const id = key as ParamId;
      if (working[id] === manual[id]) working[id] = this.overlayPose[id];
    }
  }

  petFrame(working: ParamValues, frame: PetLiveFrame | null, wallMs: number) {
    if (frame?.source === 'speech' && frame.mouthOnly) {
      const age = wallMs - frame.ts;
      this.remote.active = age >= 0 && age <= PET_REMOTE_FRAME_TTL_MS;
      this.remote.values = frame.params;
    } else {
      applyPetRemoteLiveFrame(working, frame, wallMs);
    }
  }

  studioFrame(mouth: SpeechMouthSnapshot | null, motion: ActivePluginMotionState | null,
    overrides: ReadonlyMap<string, PosePatch>, dt: number): boolean {
    this.tts.active = !!mouth;
    if (mouth) applySpeechMouthOverride(this.tts.values, mouth);
    this.plugins.active = !!motion || overrides.size > 0;
    if (!this.plugins.active) return false;
    const patch = this.plugins.values;
    for (const k in patch) delete patch[k as ParamId];
    const finished = motion ? stepPluginMotionInto(patch, motion, dt) : false;
    applySandboxParamOverrides(patch, overrides);
    return finished;
  }

  resolve(working: ParamValues, speech: PosePatch | undefined, dt: number): boolean {
    this.applyAutoExpression(working, !!speech || !!this.remote.active || !!this.tts.active);
    const { target, eye, head } = this.gaze;
    if (target) {
      this.gazeEyeWeight = 1;
      if (target.eyesOnly) head.x = head.y = 0;
      stepCursorGaze(eye, head, target, dt);
      applyCursorGazeParams(working, eye, head);
    } else if (this.gazeEyeWeight > 0) {
      // Permission is already gone. Only the residual motion eases out over the live pose.
      const releaseDt = Number.isFinite(dt) ? Math.max(0, dt) * GAZE_RELEASE_SPEED : 0;
      stepCursorGaze(eye, head, NEUTRAL_GAZE, releaseDt);
      if (Math.abs(eye.x) + Math.abs(eye.y) + Math.abs(head.x) + Math.abs(head.y) <= 1e-3) {
        eye.x = eye.y = head.x = head.y = this.gazeEyeWeight = 0;
      } else {
        const x = working.ParamEyeBallX;
        const y = working.ParamEyeBallY;
        this.gazeEyeWeight *= Math.exp(-15.5 * releaseDt);
        applyCursorGazeParams(working, eye, head);
        working.ParamEyeBallX += (1 - this.gazeEyeWeight) * x;
        working.ParamEyeBallY += (1 - this.gazeEyeWeight) * y;
      }
    }
    this.speech.active = !!speech;
    if (speech) this.speech.values = speech;
    this.input.base = working;
    arbitrateParams(this.input, this.output);
    Object.assign(working, this.output.params);
    return !this.output.allowAutoBlink;
  }
}

/**
 * Sample autonomous AI Agent driver onto `working`.
 * Returns true when the driver is actively controlling eyes (suppressing auto-blink).
 */
export function stepAgentDriverInto(
  working: ParamValues,
  driver: AgentDriverFrameSource | null | undefined,
  dt: number,
  frame?: HostRenderFrame
): boolean {
  const sampled = driver?.sample(working, dt);
  const eyes = frame?.resolve(working, sampled ? driver?.getSampledSpeech?.() : undefined, dt);
  return !!eyes || !!(sampled && driver?.isControllingEyes());
}

export interface ActivePluginMotionState {
  key: string;
  keyframes: AgentKeyframe[];
  compiledKeyframes?: CompiledAgentTimeline;
  durationSec: number;
  loop: boolean;
  elapsed: number;
}

/**
 * Advance a declarative / sandbox plugin motion timeline and apply sampled parameters onto `working`.
 * Returns true when a non-looping motion has completed.
 */
export function stepPluginMotionInto(
  working: PosePatch,
  pluginMotion: ActivePluginMotionState,
  dt: number
): boolean {
  pluginMotion.elapsed += dt;
  const tSample = pluginMotion.loop
    ? pluginMotion.elapsed % Math.max(0.05, pluginMotion.durationSec)
    : pluginMotion.elapsed;
  const compiled =
    pluginMotion.compiledKeyframes ??
    (pluginMotion.compiledKeyframes = compileAgentKeyframes(pluginMotion.keyframes));
  evaluateCompiledAgentKeyframes(compiled, tSample, working);
  return !pluginMotion.loop && pluginMotion.elapsed >= pluginMotion.durationSec;
}

/** Apply approved sandbox plugin parameter overrides onto `working` in-place. */
export function applySandboxParamOverrides(
  working: PosePatch,
  overrides: ReadonlyMap<string, Partial<Record<ParamId, number>>>
): void {
  if (overrides.size === 0) return;
  for (const patch of overrides.values()) {
    for (const k in patch) {
      const v = patch[k as ParamId];
      if (typeof v === 'number') {
        working[k as ParamId] = v;
      }
    }
  }
}

export interface StudioUiSyncState {
  accum: number;
  lastDetected: boolean;
  hadLiveTelemetry: boolean;
}

export interface StudioUiSyncAction {
  syncLiveParams: boolean;
  telemetryAction: 'none' | 'set' | 'clear';
}

/**
 * Advance Studio UI state sync accumulator and decide whether to push live params
 * and/or update/clear telemetry in React state, writing into `outAction` without allocating.
 */
export function stepStudioUiSyncState(
  state: StudioUiSyncState,
  dt: number,
  latestTelemetry: TrackingTelemetry | null,
  outAction: StudioUiSyncAction
): StudioUiSyncAction {
  outAction.syncLiveParams = false;
  outAction.telemetryAction = 'none';

  state.accum += dt;
  const detectedChanged =
    latestTelemetry !== null && latestTelemetry.faceDetected !== state.lastDetected;
  const telemetryDropped = latestTelemetry === null && state.hadLiveTelemetry;

  if (state.accum >= STUDIO_UI_SYNC_INTERVAL_SEC || detectedChanged || telemetryDropped) {
    if (state.accum >= STUDIO_UI_SYNC_INTERVAL_SEC) {
      state.accum = 0;
      outAction.syncLiveParams = true;
    }
    if (latestTelemetry) {
      state.hadLiveTelemetry = true;
      state.lastDetected = latestTelemetry.faceDetected;
      outAction.telemetryAction = 'set';
    } else if (state.hadLiveTelemetry) {
      state.hadLiveTelemetry = false;
      state.lastDetected = false;
      outAction.telemetryAction = 'clear';
    }
  }

  return outAction;
}

export function createDefaultRenderOptions(
  backgroundStyle: RenderOptions['backgroundStyle'] = 'studio'
): RenderOptions {
  return {
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    head9AxisEnabled: true,
    backgroundStyle,
    zoom: 1,
    panX: 0,
    panY: 0,
  };
}

function copyRenderOptionsInto(src: RenderOptions, dst: RenderOptions): void {
  dst.showMeshWireframe = src.showMeshWireframe;
  dst.showPivots = src.showPivots;
  dst.showBounds = src.showBounds;
  dst.head9AxisEnabled = src.head9AxisEnabled;
  dst.backgroundStyle = src.backgroundStyle;
  dst.backgroundImageUrl = src.backgroundImageUrl;
  dst.backgroundColorId = src.backgroundColorId;
  dst.zoom = src.zoom;
  dst.panX = src.panX;
  dst.panY = src.panY;
  dst.timeSec = src.timeSec;
}

/**
 * Smoothly interpolate mobile-sheet vertical camera offset and fill `scratchOpts` in-place
 * when an offset is active; returns `baseOpts` directly when settled at zero.
 */
export function stepMobileSheetRenderOptions(
  baseOpts: RenderOptions,
  sheetOpen: boolean,
  targetPanYOffset: number,
  sheetOffset: { panY: number },
  dt: number,
  scratchOpts: RenderOptions
): RenderOptions {
  const camAlpha = 1 - Math.exp(-9 * dt);
  sheetOffset.panY = lerp(sheetOffset.panY, targetPanYOffset, camAlpha);
  if (sheetOpen || Math.abs(sheetOffset.panY) > 0.002) {
    copyRenderOptionsInto(baseOpts, scratchOpts);
    scratchOpts.panY = baseOpts.panY + sheetOffset.panY;
    return scratchOpts;
  }
  return baseOpts;
}

/** Fill `scratchOpts` in-place with Holo Card stage framing overrides (zero per-frame spread). */
export function fillHoloCardRenderOptions(
  effectiveOpts: RenderOptions,
  scratchOpts: RenderOptions
): RenderOptions {
  copyRenderOptionsInto(effectiveOpts, scratchOpts);
  scratchOpts.backgroundStyle = 'transparent';
  scratchOpts.zoom = 0.94;
  scratchOpts.panX = 0;
  scratchOpts.panY = 0;
  return scratchOpts;
}

export interface FrameLoopWindow {
  requestAnimationFrame(cb: (now: number) => void): number;
  cancelAnimationFrame(id: number): void;
  performance: { now(): number };
}

interface LoopSchedulerOptions {
  targetWindow: FrameLoopWindow;
  /**
   * Optional pacing gate evaluated BEFORE `dt` computation and `lastTime` advancement.
   * Returning `true` skips the tick without advancing the frame clock so the next accepted
   * frame receives the true elapsed interval (clamped to 50 ms).
   */
  shouldSkipFrame?: (now: number, isBackgroundTick: boolean) => boolean;
  onFrame: (now: number, dt: number, isBackgroundTick: boolean) => void;
  setupBackground?: (triggerBackgroundFrame: () => void) => (() => void) | void;
}

interface LoopScheduler {
  start(): void;
  stop(): void;
}

/**
 * Pure requestAnimationFrame + optional background ticker driver shared by Studio and Desktop Pet.
 * Maintains a monotonic frame clock and clamped dt without relying on React or DOM globals.
 */
export function createLoopScheduler(options: LoopSchedulerOptions): LoopScheduler {
  const {
    targetWindow,
    shouldSkipFrame,
    onFrame,
    setupBackground,
  } = options;
  let running = false;
  let rafId = 0;
  let lastTime = 0;
  let bgCleanup: (() => void) | null = null;

  const step = (now: number, isBackgroundTick: boolean) => {
    if (shouldSkipFrame?.(now, isBackgroundTick)) {
      return;
    }
    const dt = Math.max(0, Math.min((now - lastTime) / 1000, MAX_FRAME_DT_SEC));
    lastTime = Math.max(lastTime, now);
    onFrame(now, dt, isBackgroundTick);
  };

  const rafTick = (now: number) => {
    if (!running) return;
    rafId = targetWindow.requestAnimationFrame(rafTick);
    step(now, false);
  };

  const triggerBackgroundFrame = () => {
    if (!running) return;
    step(targetWindow.performance.now(), true);
  };

  return {
    start() {
      if (running) return;
      running = true;
      lastTime = targetWindow.performance.now();
      const cleanup = setupBackground?.(triggerBackgroundFrame);
      bgCleanup = typeof cleanup === 'function' ? cleanup : null;
      rafId = targetWindow.requestAnimationFrame(rafTick);
    },
    stop() {
      if (!running) return;
      running = false;
      const cleanup = bgCleanup;
      bgCleanup = null;
      cleanup?.();
      try {
        targetWindow.cancelAnimationFrame(rafId);
      } catch {
        // Ignore if PiP window was already torn down
      }
    },
  };
}

interface LandmarksOverlayPoint {
  x: number;
  y: number;
  z: number;
}

interface LandmarksOverlayDrawState {
  canvas: unknown;
  width: number;
  height: number;
  privacyMode: boolean;
  xy: Float64Array | null;
}

export function createLandmarksOverlayDrawState(): LandmarksOverlayDrawState {
  return {
    canvas: null,
    width: -1,
    height: -1,
    privacyMode: false,
    xy: null,
  };
}

/**
 * Tracks the last painted face-landmarks overlay state and returns false when
 * the canvas element, size, privacy mode, and landmarks are unchanged.
 * Transitioning to empty/null landmarks returns true once so the canvas clears,
 * then skips subsequent redundant clears.
 */
export function shouldRedrawLandmarksOverlay(
  state: LandmarksOverlayDrawState,
  canvas: unknown,
  width: number,
  height: number,
  landmarks: readonly LandmarksOverlayPoint[] | null | undefined,
  privacyMode: boolean
): boolean {
  let changed = state.canvas !== canvas || state.width !== width || state.height !== height;
  state.canvas = canvas;
  state.width = width;
  state.height = height;
  if (!landmarks?.length) {
    const clear = changed || state.xy !== null;
    state.xy = null;
    return clear;
  }

  changed ||= state.privacyMode !== privacyMode;
  state.privacyMode = privacyMode;
  // The source can reuse its points. Keep just the coordinates painted on the 2D canvas.
  if (state.xy?.length !== landmarks.length * 2) {
    state.xy = new Float64Array(landmarks.length * 2);
    changed = true;
  }
  const xy = state.xy;
  for (let i = 0; i < landmarks.length; i++) {
    const { x, y } = landmarks[i];
    if (xy[2 * i] === x && xy[2 * i + 1] === y) continue;
    xy[2 * i] = x;
    xy[2 * i + 1] = y;
    changed = true;
  }
  return changed;
}

interface ObsPrimaryEpochTransitionInput {
  prevEpoch: number | null;
  nextEpoch: number | undefined;
}

interface ObsPrimaryEpochTransitionResult {
  nextEpoch: number | null;
  changed: boolean;
}

/**
 * Tracks the server-issued `primaryEpoch` on OBS clients so same-character Studio failover
 * clears stale frames and resets local mirror physics reset tracking cleanly.
 */
export function resolveObsPrimaryEpochTransition(
  input: ObsPrimaryEpochTransitionInput
): ObsPrimaryEpochTransitionResult {
  if (typeof input.nextEpoch !== 'number' || !Number.isFinite(input.nextEpoch)) {
    return { nextEpoch: input.prevEpoch, changed: false };
  }
  return {
    nextEpoch: input.nextEpoch,
    changed: input.prevEpoch !== input.nextEpoch,
  };
}

interface ObsMirrorEpochState {
  appliedMirrorEpoch: number;
  mirrorResetSeq: number;
  mirrorNeedsPhysicsReset: boolean;
}

/**
 * Records a new `primaryEpoch` without clearing `obsWasMirroring`, so disconnect transitions
 * still run their smooth pose blend while the next primary's first mirrored frame resets physics.
 */
export function syncObsMirrorEpoch(state: ObsMirrorEpochState, mirrorEpoch: number): void {
  if (state.appliedMirrorEpoch !== mirrorEpoch) {
    state.appliedMirrorEpoch = mirrorEpoch;
    state.mirrorResetSeq = 0;
    state.mirrorNeedsPhysicsReset = true;
  }
}

export function consumeObsMirrorPhysicsReset(
  state: ObsMirrorEpochState,
  baseShouldReset: boolean
): boolean {
  const shouldReset = state.mirrorNeedsPhysicsReset || baseShouldReset;
  state.mirrorNeedsPhysicsReset = false;
  return shouldReset;
}
