import type { Observation } from '../types/duplexPrimitives.ts';
import {
  buildVisemeTimeline,
  findSegmentAt,
  scaleTimeline,
  type Viseme,
  type VisemeTimeline,
} from 'banana-live2d-player/lipsync';
import {
  compileAgentKeyframes,
  evaluateCompiledAgentKeyframes,
  getKeyframesDurationSec,
  sampleSemanticStateMotion,
  type CompiledAgentTimeline,
} from './agentTimeline.ts';
import type { ParamId, ParamValues } from '../types/live2d.ts';
import { arbitrateParams, type ArbitrationInput, type ArbitrationOutput } from './arbitrateParams.ts';
import type { FocusPoint } from './spatialFocus.ts';
import type { AgentAppearance, AppearancePatch } from './agentHostAdapter.ts';
import { AGENT_QUEUE_CAPACITY, UPLOAD_EXPORT_TIMEOUT_MS } from '../types/agentDriver.ts';
import type {
  AgentClientCapabilities,
  AgentClientRole,
  AgentDriverClientMessage,
  AgentDriverServerMessage,
  AgentEventKind,
  AgentInterruptRequest,
  AgentPerformRequest,
  AgentRecordSpec,
  AgentSemanticState,
  AgentStateRequest,
  DeliveryRole,
  PosePatch,
} from '../types/agentDriver.ts';

interface MouthShape {
  open: number;
  form: number;
  funnel: number;
  pucker: number;
}

const VISEME_SHAPES: Record<Viseme, MouthShape> = {
  REST: { open: 0, form: 0.25, funnel: 0, pucker: 0 },
  A: { open: 0.95, form: 0.45, funnel: 0.15, pucker: 0 },
  I: { open: 0.34, form: 1.0, funnel: 0, pucker: 0 },
  U: { open: 0.42, form: -0.45, funnel: 0.55, pucker: 0.92 },
  E: { open: 0.62, form: 0.65, funnel: 0.05, pucker: 0 },
  O: { open: 0.82, form: -0.35, funnel: 0.95, pucker: 0.48 },
};

const BLEND_OUT_SEC = 0.35;
const FINE_MOUTH_PARAMS = [
  'ParamMouthTongueOut',
  'ParamMouthPress',
  'ParamMouthShrug',
  'ParamMouthUpperUp',
  'ParamMouthLowerDown',
] as const;
const MAX_RECONNECT_MS = 8000;
const BASE_RECONNECT_MS = 1000;
const MAX_RECONNECT_ATTEMPTS = 6;
const AUDIO_RESUME_TIMEOUT_MS = 150;
const AUDIO_PLAY_START_TIMEOUT_MS = 8000;
const RECORD_START_TIMEOUT_MS = 8000;
const AUDIO_STALL_TIMEOUT_MS = 5000;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

async function raceWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof globalThis.setTimeout> | null = null;
  try {
    await Promise.race([
      promise.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = globalThis.setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
    }
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function parsePositiveFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function sanitizePositiveDurationSec(value: unknown, fallback = 0): number {
  return parsePositiveFiniteNumber(value) ?? fallback;
}

export function sanitizeSpeechRate(value: unknown): number {
  const parsed = parsePositiveFiniteNumber(value);
  return parsed !== null ? clamp(parsed, 0.25, 4) : 1;
}

export function resolveClipDurationSec(
  payload: AgentPerformRequest,
  keyframesDurSec: number,
  visemeDurSec: number
): number {
  const safeKf = sanitizePositiveDurationSec(keyframesDurSec, 0);
  const safeViseme = sanitizePositiveDurationSec(visemeDurSec, 0);
  const safeExplicit = Math.max(
    sanitizePositiveDurationSec(payload.durationSec, 0),
    sanitizePositiveDurationSec(payload.speech?.durationSec, 0)
  );
  return Math.max(safeKf, safeViseme, safeExplicit, 0.25);
}

export function isClipAudioStillRunning(clip: {
  audioStarting: boolean;
  audioEl: { ended: boolean; paused: boolean; error: unknown } | null;
  audioEnded: boolean;
}): boolean {
  if (clip.audioStarting) return true;
  if (!clip.audioEl || clip.audioEnded) return false;
  if (clip.audioEl.ended || clip.audioEl.paused || clip.audioEl.error) return false;
  return true;
}

function decodeBase64ToObjectUrl(base64: string, mime: string): string {
  const cleaned = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mime || 'audio/wav' });
  return URL.createObjectURL(blob);
}

function chooseRecordingMimeType(preferred?: string): string | undefined {
  // The bridge only accepts .webm exports. Never write a browser's default MP4 under that name.
  return [
    preferred,
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8',
    'video/webm',
  ].find((type) =>
    typeof type === 'string' &&
    type.split(';', 1)[0].trim().toLowerCase() === 'video/webm' &&
    MediaRecorder.isTypeSupported(type)
  );
}

/** Installation takes a single snapshot after any interrupted clip has released its look. */
export function installationAppearance({ persistent, clip }: AgentAppearance): AppearancePatch {
  if (!clip) return persistent;
  return {
    expression: clip.expression ?? persistent.expression,
    props: clip.props ? { ...persistent.props, ...clip.props } : persistent.props,
  };
}

export type AgentFocusPoint = {
  viewRevision: number; space: 'client-css'; x: number; y: number; ttlMs: number; eyesOnly?: boolean;
};

export interface AgentDriverHooks {
  /** External duplex hosts own all audio, role selection and recording. */
  bodyOnly?: boolean;
  onConnected?: () => void;
  onDisconnected?: () => void;
  onAgentFocus?: (point: AgentFocusPoint | null) => boolean;
  role: AgentClientRole;
  /** Optional host timer for renderers whose animation frames can be suspended. */
  schedulePlaybackCheck?: (callback: () => void, delay: number) => () => void;
  /** undefined while the selected rig awaits its first draw, null if capture is unavailable. */
  getCanvas: (characterId?: string) => HTMLCanvasElement | null | undefined;
  clearRecordingFrame?: () => void;
  getCapabilities: () => AgentClientCapabilities;
  onExpression?: (expressionId: string, clip?: AbortSignal) => void;
  onProps?: (props: Record<string, boolean>, clip?: AbortSignal) => void;
  onCharacter?: (characterId: string) => void;
  /** Studio can wait for an explicit switch or a previous state command's pending selection. */
  prepareCharacter?: (characterId: string | undefined, signal?: AbortSignal) => boolean | Promise<boolean>;
  /** The host buffers persistent edits on an in-flight rig, separate from clip claims. */
  bufferStateAppearance?: boolean;
  releaseClip?: (signal: AbortSignal) => void;
  onStateChange?: (state: AgentSemanticState) => void;
  onFocusTarget?: (focus: FocusPoint | null) => void;
  readPose?: () => Readonly<PosePatch>;
}

interface QueuedClip extends DeliveryRole {
  requestId: string;
  playbackId: string;
  operationId?: string;
  payload: AgentPerformRequest;
  allowRecord: boolean;
  speechInterrupted?: boolean;
}

interface Gesture extends QueuedClip {
  blendMode: 'add' | 'set';
  startedAtMs: number;
  durationSec: number;
  timeline: CompiledAgentTimeline;
  cancelCompletion?: () => void;
}

interface ActiveClip extends QueuedClip {
  appearanceSignal?: AbortSignal;
  cancelCompletion?: () => void;
  seq: number;
  startedAtMs: number;
  durationSec: number;
  visemeTimeline: VisemeTimeline | null;
  compiledKeyframes: CompiledAgentTimeline | null;
  hasExplicitHeadKeyframes: boolean;
  audioEl: HTMLAudioElement | null;
  audioCtx: AudioContext | null;
  audioSource: MediaElementAudioSourceNode | null;
  audioCtxStateListener: (() => void) | null;
  analyser: AnalyserNode | null;
  analyserBuf: Uint8Array<ArrayBuffer> | null;
  audioObjectUrl: string | null;
  audioStarting: boolean;
  cancelPlayStart: (() => void) | null;
  cancelRecordingStart?: () => void;
  audioEnded: boolean;
  audioLastProgressSec: number;
  audioLastProgressAtMs: number;
  audioStalledSinceMs: number | null;
  audioEventListeners: Array<{ type: string; handler: EventListener }>;
  recorder: MediaRecorder | null;
  recordStream: MediaStream | null;
  recordChunks: Blob[];
  recordSpec: AgentRecordSpec | null;
  recordFailed?: boolean;
  terminalPoseSampled?: boolean;
}

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream || typeof stream.getTracks !== 'function') return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // ignore track stop errors on already-ended streams
    }
  }
}

/** Dev-only streaming-audio experiment; no provider protocol crosses the render seam. */
interface DevPcmMouthSource {
  sample(): { generation: number; rms: number } | null;
  cancel(): void;
  /** A leased transport can revoke output before a primary-role change arrives. */
  hasOutputLease?(): boolean;
}

function clearPatch(patch: PosePatch) {
  for (const key in patch) delete patch[key as ParamId];
}

function releaseMouth(patch: PosePatch) {
  delete patch.ParamMouthOpenY;
  delete patch.ParamMouthForm;
  delete patch.ParamMouthFunnel;
  delete patch.ParamMouthPucker;
  for (let i = 0; i < FINE_MOUTH_PARAMS.length; i++) delete patch[FINE_MOUTH_PARAMS[i]];
}

function carriesAudio(payload: AgentPerformRequest): boolean {
  const speech = payload.speech;
  return Boolean((typeof speech?.audioUrl === 'string' && speech.audioUrl.trim()) ||
    (typeof speech?.audioBase64 === 'string' && speech.audioBase64.trim()));
}

export class AgentDriverEngine {
  private readonly hooks: AgentDriverHooks;
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private reconnectPaused = false;
  private lastExplicitWsUrl: string | undefined = undefined;
  private visibilityListener: (() => void) | null = null;
  private readonly capabilityTimers = new Set<ReturnType<typeof globalThis.setTimeout>>();
  private disposed = false;

  private clipSeq = 0;
  private startingClip = false;
  private startingClipReq: QueuedClip | null = null;
  private characterLoad: AbortController | null = null;
  private stateAppearanceSeq = 0;
  private stateCharacterLoad: AbortController | null = null;
  private pendingStateAppearance: AgentStateRequest | null = null;
  private cancelFrameWait?: () => void;
  private paused = false;
  private queue: QueuedClip[] = [];
  private active: ActiveClip | null = null;
  private gesture: Gesture | null = null;
  private gestureQueue: QueuedClip[] = [];
  private frameLoopSuspended = false;
  private firstFrameAfterResume = false;
  private sharedAudioCtx: AudioContext | null = null;
  private devPcmSource: DevPcmMouthSource | null = null;
  private devPcmLease?: () => boolean;
  private devPcmPrimary = false;
  private devPcmGeneration: number | null = null;
  private readonly pcmMouth = { ...VISEME_SHAPES.REST };
  private pcmRms = 0;
  private pcmEnergyFloor = 0;
  private pcmAccent = 0;
  private readonly statePose: PosePatch = {};
  private readonly prosodyPose: PosePatch = {};
  private readonly finitePose: PosePatch = {};
  private readonly gesturePose: PosePatch = {};
  private readonly finiteMouth: PosePatch = {};
  private readonly pcmPose: PosePatch = {};
  private readonly frame: ArbitrationInput = {
    base: {}, now: 0, candidates: [
      { source: 'pose', values: this.statePose },
      { source: 'pose', values: this.prosodyPose },
      { source: 'pose', values: this.finitePose },
      { source: 'pose', values: this.gesturePose },
      { source: 'finite', values: this.finiteMouth, authorized: true },
      { source: 'pcm', values: this.pcmPose, authorized: true },
    ],
  };
  private readonly resolved: ArbitrationOutput = { params: {}, allowAutoBlink: true };
  private readonly mouthTarget = { ...VISEME_SHAPES.REST };
  private hasPersistentParams = false;

  private semanticState: AgentSemanticState = 'idle';
  private explicitSemanticState = false;
  private stateStartedAtMs = performance.now();
  private persistentStateParams: Partial<Record<ParamId, number>> = {};
  private persistentParamsExpireAtMs: number | null = null;

  private smoothedMouth: MouthShape = { ...VISEME_SHAPES.REST };
  private smoothedRms = 0;
  private lastAppliedParams: Partial<Record<ParamId, number>> = {};
  private blendOutParams: Partial<Record<ParamId, number>> | null = null;
  private readonly blendBuffer: PosePatch = {};
  private blendOutRemaining = 0;

  constructor(hooks: AgentDriverHooks) {
    this.hooks = hooks;
  }

  public connect(explicitWsUrl?: string): void {
    if (this.disposed) return;
    if (!explicitWsUrl && !import.meta.env?.DEV) return;
    this.lastExplicitWsUrl = explicitWsUrl;
    this.reconnectPaused = false;
    if (
      !this.visibilityListener &&
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function'
    ) {
      this.visibilityListener = () => {
        if (!document.hidden && this.reconnectPaused && !this.disposed && !this.ws) {
          this.reconnectAttempt = 0;
          this.reconnectPaused = false;
          this.connect(this.lastExplicitWsUrl);
        }
      };
      document.addEventListener('visibilitychange', this.visibilityListener);
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const wsUrl = explicitWsUrl ?? this.buildDefaultWsUrl();
    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.disposed || this.ws !== ws) return;
        this.reconnectAttempt = 0;
        this.reconnectPaused = false;
        this.sendMessage({
          type: 'hello',
          capabilities: this.buildCapabilitiesPayload(),
        });
        this.hooks.onConnected?.();
      });

      ws.addEventListener('message', (ev) => {
        if (this.disposed || this.ws !== ws) return;
        this.handleRawServerMessage(ev.data);
      });

      ws.addEventListener('close', () => {
        if (this.ws === ws) {
          this.ws = null;
          this.devPcmPrimary = false;
          // The bridge retires this connection's playback. Keep finished uploads independent.
          this.interrupt();
          this.hooks.onDisconnected?.();
          this.scheduleReconnect(explicitWsUrl);
        }
      });

      ws.addEventListener('error', () => {
        // close event will follow and trigger backoff reconnect
      });
    } catch {
      this.scheduleReconnect(explicitWsUrl);
    }
  }

  private buildCapabilitiesPayload(): AgentClientCapabilities & { supportsParallelGesture: true } {
    return {
      ...this.hooks.getCapabilities(),
      supportsPlaybackId: true,
      supportsScopedInterrupt: true,
      supportsParallelGesture: true,
      paused: this.paused,
    };
  }

  public notifyCapabilitiesChanged(): void {
    if (this.disposed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.sendMessage({
      type: 'capabilities',
      capabilities: this.buildCapabilitiesPayload(),
    });
  }

  /** Opt-in experiment only. Reuses this driver's audio device and frame loop. */
  public attachDevPcmSource<T extends DevPcmMouthSource>(
    create: (ctx: AudioContext, ownsOutput: () => boolean) => T,
    options?: { hasOutputLease?: () => boolean }
  ): T {
    if (this.hooks.bodyOnly || !import.meta.env?.DEV || this.disposed || this.devPcmSource) {
      throw new Error('PCM stream source is unavailable');
    }
    const ctx = this.getOrCreateAudioContext();
    if (!ctx) throw new Error('Web Audio unavailable');
    let source: T;
    // The local device must be resumable before voice:ready grants the remote lease.
    source = create(ctx, () => this.devPcmSource === source && this.ownsLocalPcmOutput());
    this.devPcmLease = options?.hasOutputLease;
    this.devPcmSource = source;
    return source;
  }

  public detachDevPcmSource(source: DevPcmMouthSource): void {
    if (this.devPcmSource !== source) return;
    this.devPcmSource = null;
    this.devPcmLease = undefined;
    source.cancel();
  }

  private ownsDevPcmOutput(): boolean {
    return this.ownsLocalPcmOutput() && (this.devPcmLease?.() ?? true);
  }

  private ownsLocalPcmOutput(): boolean {
    return !this.hooks.bodyOnly && !this.disposed && !this.paused && this.devPcmPrimary &&
      (this.devPcmSource?.hasOutputLease?.() ?? true) &&
      !(this.startingClipReq?.audibleOwner && !this.startingClipReq.speechInterrupted) &&
      !(this.active?.audibleOwner && !this.active.speechInterrupted && !this.active.audioEnded);
  }

  public setFocusTarget(focus: FocusPoint | null): void {
    if (!this.disposed) this.hooks.onFocusTarget?.(focus);
  }

  public getPlaybackTelemetry() {
    return {
      state: this.semanticState, paused: this.paused, pcmGeneration: this.devPcmGeneration,
      ownsOutput: this.ownsDevPcmOutput(), gestureActive: !!this.gesture,
      performanceActive: !!this.active || this.startingClip,
      params: Object.freeze({ ...this.hooks.readPose?.() }),
    };
  }

  public getSemanticState(): AgentSemanticState {
    return this.semanticState;
  }

  /** Local voice events have no authority over an Agent's explicit state or pose. */
  public setLiveSemanticHint(state: AgentSemanticState | null): void {
    if (this.disposed || this.explicitSemanticState || (state && (this.paused || this.hasPersistentParams))) return;
    const next = state ?? 'idle';
    if (this.semanticState === next) return;
    if (!this.active && this.semanticState !== 'idle' && next !== 'idle') this.enterBlendOut();
    this.setSemanticState(next, this.persistentStateParams);
  }

  public isControllingEyes(): boolean {
    return !this.disposed && !this.paused && !this.resolved.allowAutoBlink;
  }

  public isActive(): boolean {
    if (this.disposed || this.paused) return false;
    return (
      this.active !== null ||
      this.startingClip || this.gesture !== null || this.devPcmGeneration !== null ||
      this.blendOutRemaining > 0 || this.pcmAccent > 0 ||
      this.semanticState !== 'idle' ||
      this.hasPersistentParams
    );
  }

  /** Audio and the queue can advance without frames. A canvas recording cannot. */
  public setFrameLoopSuspended(suspended: boolean): void {
    if (this.frameLoopSuspended === suspended) return;
    this.frameLoopSuspended = suspended;
    // No samples ran while hidden. Seed the filters from the current targets
    // on the first visible frame, then resume normal per-frame smoothing.
    // Streaming audio may have started while hidden, before its first mouth sample.
    this.firstFrameAfterResume = !suspended && (this.isActive() ||
      (this.devPcmSource !== null && this.ownsDevPcmOutput()));
    if (this.active) this.cancelCompletionTimer(this.active);
    if (this.gesture) {
      this.gesture.cancelCompletion?.();
      if (suspended) this.scheduleGestureCompletion(this.gesture);
    }
    if (suspended) {
      this.cancelFrameWait?.();
      if (this.active?.recorder && !this.active.recordFailed) {
        this.discardSuspendedRecording(this.active);
      }
      this.lastAppliedParams = {};
      this.blendOutParams = null;
      this.blendOutRemaining = 0;
      if (this.active) this.scheduleCompletion(this.active);
    }
  }

  private cancelCompletionTimer(clip: ActiveClip): void {
    clip.cancelCompletion?.();
    clip.cancelCompletion = undefined;
  }

  private scheduleCompletion(clip: ActiveClip): void {
    if (!this.frameLoopSuspended || this.active !== clip || clip.audioStarting || clip.cancelRecordingStart) return;
    this.cancelCompletionTimer(clip);
    const remaining = clip.durationSec * 1000 - (performance.now() - clip.startedAtMs);
    // Metadata can extend a clip and actual audio can outlast its nominal end.
    const delay = remaining > 0 ? Math.min(Math.ceil(remaining), 2_147_483_647) : 100;
    const check = () => {
      if (this.active !== clip || !this.frameLoopSuspended) return;
      clip.cancelCompletion = undefined;
      this.checkCompletion(clip, (performance.now() - clip.startedAtMs) / 1000);
      if (this.active === clip) this.scheduleCompletion(clip);
    };
    if (this.hooks.schedulePlaybackCheck) {
      clip.cancelCompletion = this.hooks.schedulePlaybackCheck(check, delay);
    } else {
      const timer = globalThis.setTimeout(check, delay);
      clip.cancelCompletion = () => globalThis.clearTimeout(timer);
    }
  }

  public setPaused(paused: boolean): void {
    const next = Boolean(paused);
    if (this.paused === next) return;
    this.paused = next;
    this.firstFrameAfterResume = false;

    if (next) this.interrupt();
    else this.stateStartedAtMs = performance.now();
    this.blendOutParams = null;
    this.blendOutRemaining = 0;
    this.lastAppliedParams = {};
    this.smoothedMouth = { ...VISEME_SHAPES.REST };
    this.smoothedRms = 0;
    this.notifyCapabilitiesChanged();
  }

  /** Valid until the next sample. The host may arbitrate speech against local TTS. */
  public getSampledSpeech(): PosePatch | undefined {
    if (this.pcmPose.ParamMouthOpenY !== undefined) return this.pcmPose;
    if (this.finiteMouth.ParamMouthOpenY !== undefined) return this.finiteMouth;
  }

  /** Called once per animation frame right before physics.update(). */
  public sample(working: ParamValues, dt: number): boolean {
    this.resolved.allowAutoBlink = true;
    clearPatch(this.prosodyPose);
    clearPatch(this.finitePose);
    clearPatch(this.gesturePose);
    clearPatch(this.finiteMouth);
    clearPatch(this.pcmPose);
    if (this.disposed || this.paused) return false;
    const safeDt = clamp(dt, 0.001, 0.1);
    const now = performance.now();
    if (this.persistentParamsExpireAtMs !== null && now >= this.persistentParamsExpireAtMs) {
      // Snapshot just the expiring overrides, never a simultaneous finite clip.
      this.enterBlendOut(this.statePose, this.persistentStateParams);
      if (!this.active) {
        delete this.lastAppliedParams.ParamEyeLOpen;
        delete this.lastAppliedParams.ParamEyeROpen;
      }
      clearPatch(this.persistentStateParams);
      this.hasPersistentParams = false;
      this.persistentParamsExpireAtMs = null;
    }
    clearPatch(this.statePose);
    const resumed = this.firstFrameAfterResume;
    this.firstFrameAfterResume = false;
    const clip = this.active;
    const gesture = this.gesture;
    let touched = false;

    if (this.semanticState !== 'idle' || this.hasPersistentParams) {
      const elapsedSec = (now - this.stateStartedAtMs) / 1000;
      if (this.semanticState !== 'idle') sampleSemanticStateMotion(this.semanticState, elapsedSec, this.statePose);
      Object.assign(this.statePose, this.persistentStateParams);
      const alpha = resumed ? 1 : 1 - Math.exp(-8.5 * safeDt);
      for (const k in this.statePose) {
        const id = k as ParamId;
        const target = this.statePose[id]!;
        const prev = this.lastAppliedParams[id] ?? working[id] ?? 0;
        this.statePose[id] = lerp(prev, target, alpha);
      }
      if (!clip) {
        clearPatch(this.lastAppliedParams);
        Object.assign(this.lastAppliedParams, this.statePose);
      }
      touched = true;
    }

    if (this.blendOutRemaining > 0 && this.blendOutParams) {
      this.blendOutRemaining = Math.max(0, this.blendOutRemaining - safeDt);
      const ratio = this.blendOutRemaining / BLEND_OUT_SEC;
      const weight = ratio * ratio * (3 - 2 * ratio);
      for (const k in this.blendOutParams) {
        const id = k as ParamId;
        this.statePose[id] = lerp(this.statePose[id] ?? working[id] ?? 0, this.blendOutParams[id]!, weight);
      }
      if (this.blendOutRemaining <= 0.0001) {
        this.blendOutParams = null;
        if (!clip && this.semanticState === 'idle' && !this.hasPersistentParams) clearPatch(this.lastAppliedParams);
      }
      touched = true;
    }
    if (clip && !clip.audioStarting && !clip.cancelRecordingStart) {
      this.sampleActiveClip(clip, working, safeDt, now, resumed);
      touched = true;
    }
    if (gesture) {
      const elapsed = (now - gesture.startedAtMs) / 1000;
      evaluateCompiledAgentKeyframes(gesture.timeline, elapsed, this.gesturePose);
      if (gesture.blendMode === 'add') {
        // Arbitration clamps the sum to each PARAM_DEFINITIONS range.
        for (const key in this.gesturePose) {
          const id = key as ParamId;
          const baseline = this.finitePose[id] ?? this.statePose[id] ?? working[id] ?? 0;
          this.gesturePose[id] = baseline + this.gesturePose[id]!;
        }
      }
      if (elapsed >= gesture.durationSec) this.finishGesture(gesture);
      touched = true;
    }
    if (this.sampleDevPcmMouth(this.pcmPose, safeDt, resumed)) {
      // A suppressed mouth was never displayed. It must not emerge from a fading
      // performance on the frame after a stream cut.
      if (this.blendOutParams) releaseMouth(this.blendOutParams);
      if (clip) releaseMouth(this.lastAppliedParams);
      touched = true;
    }
    if (this.pcmAccent > 0) {
      this.applyAccent('ParamBrowLY', working, 0.14);
      this.applyAccent('ParamBrowRY', working, 0.14);
      this.applyAccent('ParamAngleY', working, 2.2);
      touched = true;
    }
    if (touched) {
      this.frame.base = working;
      this.frame.now = now;
      Object.assign(working, arbitrateParams(this.frame, this.resolved).params);
    }
    return touched;
  }

  private applyAccent(id: ParamId, working: ParamValues, lift: number): void {
    if (this.persistentStateParams[id] !== undefined || this.finitePose[id] !== undefined ||
        this.gesturePose[id] !== undefined) return;
    this.prosodyPose[id] = (this.statePose[id] ?? working[id] ?? 0) + lift * this.pcmAccent;
  }

  private sampleDevPcmMouth(working: PosePatch, dt: number, resumed: boolean): boolean {
    const frame = this.devPcmSource && this.ownsDevPcmOutput() ? this.devPcmSource.sample() : null;
    const closing = !frame && this.devPcmGeneration !== null;
    if (!frame && !closing && !this.pcmAccent) return false;
    if ((frame?.generation ?? null) !== this.devPcmGeneration) {
      this.devPcmGeneration = frame?.generation ?? null;
      this.pcmRms = 0;
      this.pcmEnergyFloor = 0;
      if (frame) this.pcmAccent = 0;
      Object.assign(this.pcmMouth, VISEME_SHAPES.REST);
    }
    const energy = frame && Number.isFinite(frame.rms) ? clamp((frame.rms - 0.015) * 5.2, 0, 1) : 0;
    // Positive contrast against a slower envelope emphasizes attacks, not sustained volume.
    // Ignore small RMS differences between adjacent audio quanta of a steady tone.
    const rise = Math.max(0, energy - this.pcmEnergyFloor - 0.025);
    this.pcmEnergyFloor = lerp(this.pcmEnergyFloor, energy, 1 - Math.exp(-7 * dt));
    this.pcmAccent = lerp(this.pcmAccent, rise, 1 - Math.exp(-(rise > this.pcmAccent ? 24 : 16) * dt));
    if (this.pcmAccent < 1e-3) this.pcmAccent = 0;
    if (!frame && (!closing || this.finiteMouth.ParamMouthOpenY !== undefined)) return false;
    if (energy > 0) {
      const alpha = 1 - Math.exp(-(energy > this.pcmRms ? 28 : 14) * dt);
      this.pcmRms = resumed ? energy : lerp(this.pcmRms, energy, alpha);
      const mAlpha = resumed ? 1 : 1 - Math.exp(-20 * dt);
      this.pcmMouth.open = lerp(this.pcmMouth.open, this.pcmRms, mAlpha);
      this.pcmMouth.form = lerp(this.pcmMouth.form, 0.25 + this.pcmRms * 0.25, mAlpha);
      this.pcmMouth.funnel = lerp(this.pcmMouth.funnel, this.pcmRms * 0.35, mAlpha);
    } else {
      this.pcmRms = 0;
      Object.assign(this.pcmMouth, VISEME_SHAPES.REST);
    }
    // One rest frame closes a cut stream. All subsequent frames release its channels.
    working.ParamMouthOpenY = this.pcmMouth.open;
    working.ParamMouthForm = this.pcmMouth.form;
    working.ParamMouthFunnel = this.pcmMouth.funnel;
    working.ParamMouthPucker = this.pcmMouth.pucker;
    for (let i = 0; i < FINE_MOUTH_PARAMS.length; i++) working[FINE_MOUTH_PARAMS[i]] = 0;
    return true;
  }

  public interrupt(requestIdOrScope?: string, resetState = false, primaryOnly = false): void {
    const key = requestIdOrScope;
    if (key === 'gesture' || key === 'speech' || key === 'performance' || key === 'all') {
      this.stopTracks({ scope: key, resetState, primaryOnly });
    } else {
      this.stopTracks({ requestId: key, resetState, primaryOnly });
    }
  }

  private stopTracks({
    requestId, resetState, primaryOnly, scope = 'all', operationId,
  }: AgentInterruptRequest & { primaryOnly?: boolean }): void {
    const matches = (clip: QueuedClip) => (!primaryOnly || clip.payload.target === 'primary') &&
      (!operationId || clip.operationId === operationId);
    const current = this.active ?? this.startingClipReq;
    const dropped: QueuedClip[] = [];
    if ((scope === 'speech' || scope === 'all') && !operationId) this.devPcmSource?.cancel();
    if (scope === 'speech') {
      // Pending viseme builds and queued performances may still start their motion.
      for (const clip of this.queue) {
        if (matches(clip)) clip.speechInterrupted = true;
      }
      if (current?.payload.speech && matches(current)) {
        current.speechInterrupted = true;
        if (this.active) {
          releaseMouth(this.lastAppliedParams);
          this.active.visemeTimeline = null;
          this.active.audioEnded = true;
          this.teardownAudioOnly(this.active);
        }
      }
    }
    if (scope === 'gesture' || scope === 'all') {
      if (this.gesture && matches(this.gesture)) {
        this.gesture.cancelCompletion?.();
        dropped.push(this.gesture);
        this.gesture = null;
        clearPatch(this.gesturePose);
      }
      dropped.push(...this.gestureQueue.filter(matches));
      this.gestureQueue = this.gestureQueue.filter(clip => !matches(clip));
    }
    if (scope === 'performance' || scope === 'all') {
      if (current && matches(current)) {
        this.clipSeq++;
        this.cancelFrameWait?.();
        this.characterLoad?.abort();
        this.characterLoad = null;
        this.startingClip = false;
        this.startingClipReq = null;
        if (this.active) {
          this.enterBlendOut();
          this.teardownClipResources(this.active, false);
          this.active = null;
        }
        dropped.push(current);
      }
      dropped.push(...this.queue.filter(matches));
      this.queue = this.queue.filter(clip => !matches(clip));
    }
    if (resetState) {
      this.explicitSemanticState = false;
      this.setSemanticState('idle', {});
    }
    if (!current && !dropped.length && requestId && !primaryOnly) {
      this.emitEvent('interrupted', { requestId });
    }
    for (const clip of dropped) {
      if (clip.reportingOwner || clip.operationId) {
        this.emitEvent('interrupted', {
          clip,
          detail: this.paused ? 'Client paused while another renderer owns playback' : undefined,
        });
      }
    }
    const next = !this.active && !this.startingClip ? this.queue.shift() : undefined;
    if (next) void this.startClip(next);
    const nextGesture = !this.gesture ? this.gestureQueue.shift() : undefined;
    if (nextGesture) this.startGesture(nextGesture);
  }

  private startGesture(clip: QueuedClip) {
    const { payload } = clip;
    const gesture: Gesture = {
      ...clip,
      blendMode: payload.blendMode === 'add' ? 'add' : 'set',
      startedAtMs: performance.now(),
      durationSec: resolveClipDurationSec(payload, getKeyframesDurationSec(payload.keyframes), 0),
      timeline: compileAgentKeyframes(payload.keyframes),
    };
    this.gesture = gesture;
    // A gesture never claims a character load or the finite clip's AbortSignal.
    if (payload.expression) this.hooks.onExpression?.(payload.expression);
    if (payload.props) this.hooks.onProps?.(payload.props);
    this.emitEvent('started', { clip });
    if (this.frameLoopSuspended) this.scheduleGestureCompletion(gesture);
  }

  private scheduleGestureCompletion(gesture: Gesture) {
    const remaining = gesture.durationSec * 1000 - (performance.now() - gesture.startedAtMs);
    const delay = clamp(Math.ceil(remaining), 0, 2_147_483_647);
    const check = () => {
      if (this.gesture !== gesture || !this.frameLoopSuspended) return;
      if (performance.now() - gesture.startedAtMs >= gesture.durationSec * 1000) this.finishGesture(gesture);
      else this.scheduleGestureCompletion(gesture);
    };
    if (this.hooks.schedulePlaybackCheck) {
      gesture.cancelCompletion = this.hooks.schedulePlaybackCheck(check, delay);
    } else {
      const timer = globalThis.setTimeout(check, delay);
      gesture.cancelCompletion = () => globalThis.clearTimeout(timer);
    }
  }

  private finishGesture(gesture: Gesture) {
    gesture.cancelCompletion?.();
    this.gesture = null;
    this.emitEvent('done', { clip: gesture });
    const next = this.gestureQueue.shift();
    if (next) this.startGesture(next);
  }

  public dispose(): void {
    this.disposed = true;
    this.cancelStateCharacterLoad();
    this.cancelFrameWait?.();
    this.hooks.clearRecordingFrame?.();
    this.devPcmSource?.cancel();
    this.devPcmSource = null;
    this.devPcmLease = undefined;
    this.reconnectPaused = false;
    this.clipSeq += 1;
    this.characterLoad?.abort();
    this.characterLoad = null;
    this.startingClip = false;
    this.startingClipReq = null;
    this.queue.length = 0;
    this.gesture?.cancelCompletion?.();
    this.gesture = null;
    this.gestureQueue.length = 0;

    if (
      this.visibilityListener &&
      typeof document !== 'undefined' &&
      typeof document.removeEventListener === 'function'
    ) {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }

    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    for (const timer of this.capabilityTimers) {
      globalThis.clearTimeout(timer);
    }
    this.capabilityTimers.clear();

    if (this.active) {
      this.teardownClipResources(this.active, false);
      this.active = null;
    }

    const sharedCtx = this.sharedAudioCtx;
    this.sharedAudioCtx = null;
    if (sharedCtx) {
      void sharedCtx.close().catch(() => undefined);
    }

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore close error
      }
      this.ws = null;
    }
  }

  private buildDefaultWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws/agent-driver?role=${encodeURIComponent(this.hooks.role)}`;
  }

  private scheduleCapabilitiesNotify(): void {
    const timer = globalThis.setTimeout(() => {
      this.capabilityTimers.delete(timer);
      this.notifyCapabilitiesChanged();
    }, 60);
    this.capabilityTimers.add(timer);
  }

  private scheduleReconnect(explicitWsUrl?: string): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    if (this.reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
      this.reconnectPaused = true;
      return;
    }
    const delay = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(explicitWsUrl);
    }, delay) as unknown as number;
  }

  /** Ephemeral observations are never queued across connections. */
  public sendObservation(observation: Observation): void {
    this.sendMessage({ type: 'observation', observation });
  }

  private sendMessage(msg: AgentDriverClientMessage |
    { type: 'observation'; observation: Observation } |
    { type: 'focus.receipt'; requestId: string; accepted: boolean }): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      // ignore transient socket errors
    }
  }

  private emitEvent(
    event: AgentEventKind,
    fields: {
      requestId?: string;
      clip?: Pick<QueuedClip, 'requestId' | 'playbackId'>;
      component?: 'audio' | 'recording';
      state?: AgentSemanticState;
      outputPath?: string;
      detail?: string;
    } = {}
  ): void {
    this.sendMessage({
      type: 'event',
      event,
      requestId: fields.clip?.requestId ?? fields.requestId,
      playbackId: fields.clip?.playbackId,
      component: fields.component,
      queueLength: this.queue.length + this.gestureQueue.length,
      state: fields.state ?? this.semanticState,
      outputPath: fields.outputPath,
      detail: fields.detail,
      ts: Date.now(),
    });
  }

  private handleRawServerMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let msg: AgentDriverServerMessage |
      { type: 'focus'; requestId: string; point: AgentFocusPoint | null; expiresAt: number };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'focus' && this.hooks.onAgentFocus) {
      const ttlMs = msg.expiresAt - Date.now();
      const accepted = ttlMs > 0 && ttlMs <= 5000 &&
        this.hooks.onAgentFocus(msg.point === null ? null : { ...msg.point, ttlMs });
      this.sendMessage({ type: 'focus.receipt', requestId: msg.requestId, accepted });
      return;
    }

    if (this.hooks.bodyOnly && (msg.type === 'perform' || msg.type === 'state')) {
      if (!msg.payload || msg.payload.characterId !== undefined ||
          (msg.type === 'perform' && (msg.payload.speech !== undefined || msg.payload.record !== undefined))) return;
    }

    if (msg.type === 'welcome') {
      this.devPcmPrimary = msg.primary;
      this.notifyCapabilitiesChanged();
      return;
    }

    if (msg.type === 'role:primary') {
      this.devPcmPrimary = msg.primary;
      if (!msg.primary) this.devPcmSource?.cancel();
      return;
    }

    if (msg.type === 'audio:claimed') {
      this.devPcmSource?.cancel();
      return;
    }

    if (msg.type === 'interrupt') {
      this.stopTracks(msg);
      return;
    }

    if (msg.type === 'state') {
      this.applyStateCommand(msg.requestId, msg.payload);
      return;
    }

    if (msg.type === 'perform') {
      const { payload, mode, operationId, requestId, playbackId, allowRecord } = msg;
      const reportingOwner = msg.deliveryRole?.reportingOwner ?? msg.allowAudio;
      const audibleOwner = (msg.deliveryRole?.audibleOwner ?? msg.allowAudio) && carriesAudio(payload);
      const clip: QueuedClip = { requestId, playbackId, operationId, payload, reportingOwner, audibleOwner, allowRecord };
      if (this.paused) {
        if (reportingOwner) this.emitEvent('error', { clip, detail: 'Client is paused while another renderer owns playback' });
        return;
      }
      const gesture = payload.track === 'gesture' ||
        (payload.track === undefined && payload.version === 1 && !payload.speech && !payload.characterId && !payload.record);
      const sameRig = Boolean(this.characterLoad && payload.characterId &&
        payload.characterId === this.startingClipReq?.payload.characterId);
      if (mode === 'interrupt') {
        this.stopTracks({ scope: gesture ? 'gesture' : 'performance' });
      }
      if (gesture ? this.gesture : this.active || this.startingClip) {
        const queue = gesture ? this.gestureQueue : this.queue;
        if (queue.length >= AGENT_QUEUE_CAPACITY) {
          const dropped = queue.shift();
          if (dropped && (dropped.reportingOwner || dropped.operationId)) {
            this.emitEvent('interrupted', { clip: dropped, detail: 'Dropped from full playback queue' });
          }
        }
        queue.push(clip);
        this.emitEvent('queued', { clip });
      } else if (gesture) {
        this.startGesture(clip);
      } else {
        void this.startClip(clip, sameRig);
      }
    }
  }

  private applyAppearance(payload: AgentStateRequest, signal?: AbortSignal, notify = false): void {
    if (typeof payload.expression === 'string' && payload.expression) {
      this.hooks.onExpression?.(payload.expression, signal);
    }
    if (isPlainRecord(payload.props) && Object.keys(payload.props).length > 0) {
      this.hooks.onProps?.(payload.props as Record<string, boolean>, signal);
      notify = true;
    }
    if (notify) this.scheduleCapabilitiesNotify();
  }

  private cancelStateCharacterLoad(): void {
    this.stateAppearanceSeq++;
    const load = this.stateCharacterLoad;
    this.stateCharacterLoad = null;
    this.pendingStateAppearance = null;
    load?.abort();
  }

  private applyStateAppearance(payload: AgentStateRequest): void {
    const id = typeof payload.characterId === 'string' && payload.characterId;
    const pending = this.pendingStateAppearance;
    if (!id || pending?.characterId === id) {
      if (!pending) return this.applyAppearance(payload);
      // Appearance-only patches follow the selected rig while it is loading.
      if (payload.expression) pending.expression = payload.expression;
      if (payload.props) pending.props = { ...pending.props, ...payload.props };
      return;
    }
    this.cancelStateCharacterLoad();
    if (!this.hooks.prepareCharacter) {
      this.hooks.onCharacter?.(id);
      return this.applyAppearance(payload);
    }
    const seq = this.stateAppearanceSeq;
    const load = this.stateCharacterLoad = new AbortController();
    this.pendingStateAppearance = { ...payload };
    const finish = (installed: boolean) => {
      if (this.disposed || load.signal.aborted || seq !== this.stateAppearanceSeq) return;
      const patch = this.pendingStateAppearance;
      this.pendingStateAppearance = null;
      this.stateCharacterLoad = null;
      // The adapter uses a signal for its installation waiter. State edits are persistent.
      if (!this.hooks.bufferStateAppearance) this.hooks.releaseClip?.(load.signal);
      if (installed && patch) this.applyAppearance(patch, undefined, true);
    };
    let ready: boolean | Promise<boolean>;
    try {
      // AgentHostAdapter treats a signal as a transient clip claim. React hosts
      // buffer edits immediately, so a state selection must not take that claim
      // from a clip or be cancelled when the next clip starts.
      ready = this.hooks.prepareCharacter(id, this.hooks.bufferStateAppearance ? undefined : load.signal);
    } catch (error) {
      finish(false);
      throw error;
    }
    if (typeof ready === 'boolean') finish(ready);
    else void ready.then(finish, error => {
      if (load.signal.aborted) return;
      finish(false);
      console.error('State character preparation failed', error);
    });
  }

  private applyStateCommand(requestId: string, payload: AgentStateRequest): void {
    this.applyStateAppearance(payload);
    const clearParams = payload.params === null;
    const hasValidParams = isPlainRecord(payload.params);
    if (payload.state || hasValidParams || clearParams) {
      const nextState = payload.state ?? this.semanticState;
      const nextParams = clearParams
        ? {}
        : hasValidParams
          ? { ...(payload.params as Partial<Record<ParamId, number>>) }
          : nextState === 'idle'
            ? {}
            : this.persistentStateParams;
      if (payload.state) this.explicitSemanticState = payload.state !== 'idle';
      if (hasValidParams || clearParams || nextState === 'idle') this.persistentParamsExpireAtMs = null;
      if (typeof payload.ttlMs === 'number' && Number.isFinite(payload.ttlMs) && payload.ttlMs > 0) {
        this.persistentParamsExpireAtMs = performance.now() + payload.ttlMs;
      }
      this.setSemanticState(nextState, nextParams);
    }
    this.emitEvent('state', {
      requestId,
      state: this.semanticState,
    });
  }

  private setSemanticState(
    nextState: AgentSemanticState,
    nextParams: Partial<Record<ParamId, number>>
  ): void {
    const prevState = this.semanticState;
    const clearingIdleOverrides =
      nextState === 'idle' &&
      Object.keys(nextParams).length === 0 &&
      (prevState !== 'idle' || Object.keys(this.persistentStateParams).length > 0);
    if (clearingIdleOverrides) {
      this.enterBlendOut();
    }
    this.semanticState = nextState;
    this.persistentStateParams = nextParams;
    this.hasPersistentParams = Object.keys(nextParams).length > 0;
    if (!this.hasPersistentParams) this.persistentParamsExpireAtMs = null;
    if (prevState !== nextState) {
      this.stateStartedAtMs = performance.now();
      this.hooks.onStateChange?.(nextState);
    }
  }

  private enterBlendOut(source = this.lastAppliedParams, expired?: PosePatch): void {
    if (this.paused) return;
    clearPatch(this.blendBuffer);
    let pending = false;
    for (const key in source) {
      const id = key as ParamId;
      // Holding either eyelid in the fade would continue suppressing auto-blink.
      if (expired && (expired[id] === undefined || id === 'ParamEyeLOpen' || id === 'ParamEyeROpen')) continue;
      this.blendBuffer[id] = source[id];
      pending = true;
    }
    this.blendOutParams = pending ? this.blendBuffer : null;
    this.blendOutRemaining = pending ? BLEND_OUT_SEC : 0;
  }

  private async startClip(queued: QueuedClip, reusePendingRig = false): Promise<void> {
    if (this.disposed || this.paused) return;
    this.cancelStateCharacterLoad();
    const seq = ++this.clipSeq;
    this.startingClip = true;
    this.startingClipReq = queued;
    const { payload, allowRecord } = queued;
    if (queued.audibleOwner && !queued.speechInterrupted) this.devPcmSource?.cancel();

    let clip: ActiveClip | null = null;
    try {
      const prepare = () => {
        let ready: boolean | Promise<boolean> = true;
        if (this.hooks.prepareCharacter) {
          this.characterLoad = new AbortController();
          ready = this.hooks.prepareCharacter(payload.characterId, this.characterLoad.signal);
        } else if (payload.characterId) this.hooks.onCharacter?.(payload.characterId);
        // Clip-scoped patches are buffered by the host through installation.
        if (ready) this.applyAppearance(payload, this.characterLoad?.signal);
        return ready;
      };
      // Claim the interrupted clip's in-flight rig before asynchronous speech preparation.
      const pendingRig = reusePendingRig ? prepare() : undefined;
      // Build viseme timeline asynchronously if speech text is provided
      const speech = isPlainRecord(payload.speech)
        ? (payload.speech as AgentPerformRequest['speech'])
        : undefined;
      let visemeTimeline: VisemeTimeline | null = null;
      if (typeof speech?.text === 'string' && speech.text.trim().length > 0) {
        try {
          visemeTimeline = await buildVisemeTimeline(
            speech.text,
            sanitizeSpeechRate(speech.rate)
          );
        } catch {
          visemeTimeline = null;
        }
        // Guard against interrupt/pause/dispose while awaiting pinyin/viseme build
        if (this.disposed || this.paused || seq !== this.clipSeq) return;
      }

      const ready = pendingRig ?? prepare();
      const installed = typeof ready === 'boolean' ? ready : await ready;
      if (this.disposed || this.paused || seq !== this.clipSeq) return;
      if (!installed) throw new Error('Requested character was not installed');

      let recordSpec = allowRecord && payload.record ? payload.record : null;
      let recordCharacter = payload.characterId;
      if (recordSpec && !this.frameLoopSuspended && this.hooks.getCanvas(recordCharacter) === undefined) {
        recordCharacter ??= this.hooks.getCapabilities().characterId;
        const drawn = await this.waitForRecordingFrame(recordCharacter);
        if (this.disposed || this.paused || seq !== this.clipSeq) return;
        if (!drawn) {
          recordSpec = null;
          this.emitEvent('error', { clip: queued, component: 'recording', detail: 'No rendered character frame available' });
        }
      }

      const keyframes = Array.isArray(payload.keyframes) ? payload.keyframes : [];
      const compiledKeyframes = keyframes.length > 0 ? compileAgentKeyframes(keyframes) : null;
      const kfDur = getKeyframesDurationSec(keyframes);
      const visemeDur = visemeTimeline ? visemeTimeline.totalMs / 1000 : 0;
      const initialDur = resolveClipDurationSec(payload, kfDur, visemeDur);

      const hasExplicitHeadKeyframes = keyframes.some(
        (kf) =>
          kf?.params &&
          typeof kf.params === 'object' &&
          ('ParamAngleX' in kf.params || 'ParamAngleY' in kf.params || 'ParamAngleZ' in kf.params)
      );
      const willStartAudio = queued.audibleOwner && !queued.speechInterrupted;

      clip = {
        ...queued,
        appearanceSignal: this.characterLoad?.signal,
        seq,
        startedAtMs: performance.now(),
        durationSec: initialDur,
        visemeTimeline: queued.speechInterrupted ? null : visemeTimeline,
        compiledKeyframes,
        hasExplicitHeadKeyframes,
        audioEl: null,
        audioCtx: null,
        audioSource: null,
        audioCtxStateListener: null,
        analyser: null,
        analyserBuf: null,
        audioObjectUrl: null,
        audioStarting: willStartAudio,
        cancelPlayStart: null,
        audioEnded: false,
        audioLastProgressSec: 0,
        audioLastProgressAtMs: performance.now(),
        audioStalledSinceMs: null,
        audioEventListeners: [],
        recorder: null,
        recordStream: null,
        recordChunks: [],
        recordSpec,
      };

      this.blendOutParams = null;
      this.blendOutRemaining = 0;
      this.smoothedMouth = { ...VISEME_SHAPES.REST };
      this.smoothedRms = 0;
      this.active = clip;
      this.characterLoad = null;
      this.startingClip = false;
      this.startingClipReq = null;

      // Do not record the network wait, or use up the performance while the
      // encoder is warming up. A failed optional stage leaves the rest usable.
      let audioWarning: string | undefined;
      if (willStartAudio) {
        audioWarning = await this.prepareClipAudio(clip, seq);
        if (this.active !== clip) return;
      }
      if (clip.recordSpec) {
        await this.startRecording(clip, clip.recordSpec, recordCharacter);
        if (this.active !== clip) return;
      }
      if (clip.audioEl) {
        audioWarning = await this.playClipAudio(clip, clip.audioEl);
        if (this.active !== clip) return;
      }
      clip.audioStarting = false;
      clip.startedAtMs = performance.now();
      clip.audioLastProgressAtMs = clip.startedAtMs;
      this.emitEvent('started', {
        clip,
        state: speech && !clip.speechInterrupted ? 'speaking' : this.semanticState,
        detail: clip.speechInterrupted ? undefined : audioWarning,
      });
      if (audioWarning && !clip.speechInterrupted) this.notifyAudioEnded(clip);
      this.scheduleCompletion(clip);
    } catch (err) {
      if (clip) {
        clip.audioStarting = false;
        if (this.active === clip) {
          this.active = null;
        }
        this.teardownClipResources(clip, false);
      }
      if (!this.disposed && !this.paused && seq === this.clipSeq) {
        this.characterLoad?.abort();
        this.startingClip = false;
        this.startingClipReq = null;
        const next = this.queue.shift();
        this.emitEvent('error', {
          clip: queued,
          detail: `Failed to start clip: ${err instanceof Error ? err.message : String(err)}`,
        });
        if (next) {
          void this.startClip(next);
        } else {
          this.enterBlendOut();
        }
      }
    } finally {
      if (seq === this.clipSeq) {
        this.characterLoad = null;
        this.startingClip = false;
        this.startingClipReq = null;
      }
    }
  }

  private notifyAudioEnded(clip: ActiveClip): void {
    if (clip.audibleOwner && !clip.speechInterrupted) {
      this.sendMessage({ type: 'audio-ended', playbackId: clip.playbackId, requestId: clip.requestId });
    }
  }

  private getOrCreateAudioContext(): AudioContext | null {
    if (this.sharedAudioCtx && this.sharedAudioCtx.state !== 'closed') {
      return this.sharedAudioCtx;
    }
    const host = (typeof window !== 'undefined' ? window : globalThis) as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const AudioCtxCtor = host.AudioContext || host.webkitAudioContext;
    if (!AudioCtxCtor) return null;
    this.sharedAudioCtx = new AudioCtxCtor();
    return this.sharedAudioCtx;
  }

  private async prepareClipAudio(clip: ActiveClip, seq: number): Promise<string | undefined> {
    const speech = isPlainRecord(clip.payload.speech)
      ? (clip.payload.speech as AgentPerformRequest['speech'])
      : undefined;
    if (!speech) return undefined;

    let audioSrc = typeof speech.audioUrl === 'string' ? speech.audioUrl.trim() : '';
    if (!audioSrc && typeof speech.audioBase64 === 'string' && speech.audioBase64.trim().length > 0) {
      try {
        audioSrc = decodeBase64ToObjectUrl(speech.audioBase64, speech.audioMime ?? 'audio/wav');
        clip.audioObjectUrl = audioSrc;
      } catch (err) {
        return `Invalid audioBase64 payload: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    if (!audioSrc) return undefined;

    const audioEl = new Audio();
    clip.audioEl = audioEl;
    try {
      audioEl.crossOrigin = 'anonymous';
      audioEl.preload = 'auto';
      audioEl.src = audioSrc;

      const addAudioListener = (type: string, handler: EventListener) => {
        if (typeof audioEl.addEventListener === 'function') {
          audioEl.addEventListener(type, handler);
          clip.audioEventListeners.push({ type, handler });
        }
      };

      addAudioListener('loadedmetadata', () => {
        if (this.disposed || seq !== this.clipSeq || this.active !== clip) return;
        if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
          clip.durationSec = resolveClipDurationSec(
            clip.payload,
            getKeyframesDurationSec(clip.payload.keyframes),
            audioEl.duration
          );
          if (clip.visemeTimeline && clip.visemeTimeline.totalMs > 0) {
            const factor = (audioEl.duration * 1000) / clip.visemeTimeline.totalMs;
            clip.visemeTimeline = scaleTimeline(clip.visemeTimeline, factor);
          }
        }
      });

      addAudioListener('ended', () => {
        if (this.active === clip && clip.audioEl === audioEl) {
          clip.audioEnded = true;
          this.notifyAudioEnded(clip);
        }
      });

      addAudioListener('timeupdate', () => {
        if (this.active === clip && clip.audioEl === audioEl) {
          if (audioEl.currentTime > clip.audioLastProgressSec + 1e-4) {
            clip.audioLastProgressSec = audioEl.currentTime;
            clip.audioLastProgressAtMs = performance.now();
            clip.audioStalledSinceMs = null;
          }
        }
      });

      addAudioListener('playing', () => {
        if (this.active === clip && clip.audioEl === audioEl) {
          clip.audioLastProgressAtMs = performance.now();
          clip.audioStalledSinceMs = null;
        }
      });

      const onAudioStall = () => {
        if (this.active === clip && clip.audioEl === audioEl) {
          if (clip.audioStalledSinceMs === null) {
            clip.audioStalledSinceMs = performance.now();
          }
        }
      };
      addAudioListener('stalled', onAudioStall);
      addAudioListener('waiting', onAudioStall);

      addAudioListener('error', () => {
        if (this.active === clip && clip.audioEl === audioEl) {
          this.emitEvent('error', {
            clip,
            component: 'audio',
            detail: `Audio playback failed: ${audioEl.error?.message ?? 'unknown media error'}`,
          });
          clip.audioEnded = true;
          this.teardownAudioOnly(clip);
        }
      });

      // Attach Web Audio AnalyserNode for real-time RMS volume lip-sync using a shared
      // AudioContext. Resume with a bounded timeout before attaching MediaElementSource so
      // an autoplay-locked context neither deadlocks audioStarting nor silences <audio>.
      // If the device audio stack wakes up after the timeout, attach via `statechange`.
      try {
        const audioCtx = this.getOrCreateAudioContext();
        if (audioCtx) {
          clip.audioCtx = audioCtx;
          if (audioCtx.state === 'suspended') {
            await raceWithTimeout(audioCtx.resume(), AUDIO_RESUME_TIMEOUT_MS);
          }
          if (
            this.disposed ||
            this.paused ||
            seq !== this.clipSeq ||
            this.active !== clip ||
            clip.audioEnded ||
            audioEl.error
          ) {
            this.teardownAudioOnly(clip);
            return clip.audioEnded || audioEl.error
              ? 'Audio playback fallback (viseme-only): audio element failed to load'
              : undefined;
          }

          const attachAnalyser = () => {
            if (
              this.disposed ||
              this.paused ||
              seq !== this.clipSeq ||
              this.active !== clip ||
              clip.audioEnded ||
              clip.audioEl !== audioEl ||
              clip.analyser ||
              audioCtx.state !== 'running'
            ) {
              return;
            }
            const source = audioCtx.createMediaElementSource(audioEl);
            clip.audioSource = source;
            const analyser = audioCtx.createAnalyser();
            clip.analyser = analyser;
            analyser.fftSize = 1024;
            analyser.smoothingTimeConstant = 0.5;
            source.connect(analyser);
            analyser.connect(audioCtx.destination);
            clip.analyserBuf = new Uint8Array(new ArrayBuffer(analyser.fftSize));
          };

          if (audioCtx.state === 'running') {
            attachAnalyser();
          } else if (typeof audioCtx.addEventListener === 'function') {
            const onStateChange = () => {
              if (audioCtx.state !== 'running') return;
              if (typeof audioCtx.removeEventListener === 'function') {
                audioCtx.removeEventListener('statechange', onStateChange);
              }
              if (clip.audioCtxStateListener === onStateChange) {
                clip.audioCtxStateListener = null;
              }
              try {
                attachAnalyser();
              } catch {
                // Fall back cleanly to direct <audio> playback if late Web Audio hookup fails
                this.detachClipAnalyser(clip);
              }
            };
            clip.audioCtxStateListener = onStateChange;
            audioCtx.addEventListener('statechange', onStateChange);
          }
        }
      } catch {
        // Fall back to direct <audio> playback without AnalyserNode if Web Audio fails
        this.detachClipAnalyser(clip);
      }

      if (this.disposed || this.paused || seq !== this.clipSeq || this.active !== clip) {
        this.teardownAudioOnly(clip);
        return undefined;
      }
      if (clip.audioEnded || audioEl.error) {
        clip.audioEnded = true;
        this.teardownAudioOnly(clip);
        return 'Audio playback fallback (viseme-only): audio element failed to load';
      }

      if (clip.recordSpec && !this.frameLoopSuspended && audioEl.readyState < audioEl.HAVE_FUTURE_DATA) {
        const playable = new Promise<void>(resolve => addAudioListener('canplay', () => resolve()));
        await this.waitForAudio(clip, playable, 'load');
        if (clip.audioEnded || audioEl.error) throw new Error('audio element failed to load');
      }
    } catch (err) {
      return this.audioFallback(clip, err);
    }
  }

  private async playClipAudio(clip: ActiveClip, audioEl: HTMLAudioElement): Promise<string | undefined> {
    try {
      await this.waitForAudio(clip, audioEl.play(), 'play()');
      if (this.active !== clip) return;
      if (clip.audioEnded || audioEl.error) throw new Error('audio element failed to load');
      clip.audioLastProgressSec = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
      clip.audioStalledSinceMs = null;
    } catch (err) {
      return this.audioFallback(clip, err);
    }
  }

  private audioFallback(clip: ActiveClip, err: unknown): string {
    clip.audioEnded = true;
    this.teardownAudioOnly(clip);
    return `Audio playback fallback (viseme-only): ${err instanceof Error ? err.message : String(err)}`;
  }

  private async waitForAudio(clip: ActiveClip, ready: Promise<void>, phase: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([ready, new Promise<void>((resolve, reject) => {
        clip.cancelPlayStart = () => {
          clearTimeout(timer);
          resolve();
        };
        timer = setTimeout(() => reject(new Error(
          `audio ${phase} timed out after ${AUDIO_PLAY_START_TIMEOUT_MS}ms`
        )), AUDIO_PLAY_START_TIMEOUT_MS);
      })]);
    } finally {
      clearTimeout(timer);
      clip.cancelPlayStart = null;
    }
  }

  /** Start the clip clock only after a cold renderer has drawn. Interrupts release the queue. */
  private waitForRecordingFrame(characterId: string): Promise<boolean> {
    return new Promise(resolve => {
      const finish = (drawn: boolean) => {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        if (!drawn) this.hooks.clearRecordingFrame?.();
        this.cancelFrameWait = undefined;
        resolve(drawn);
      };
      const check = () => {
        const canvas = this.hooks.getCanvas(characterId);
        if (canvas === undefined) frame = requestAnimationFrame(check);
        else finish(Boolean(canvas));
      };
      let frame = requestAnimationFrame(check);
      const timer = setTimeout(() => finish(false), 8_000);
      this.cancelFrameWait = () => finish(false);
    });
  }

  private discardSuspendedRecording(clip: ActiveClip): void {
    this.finishRecording(clip, false);
    this.emitEvent('error', {
      clip, component: 'recording', detail: 'Recording canceled because the renderer stopped delivering frames',
    });
  }

  private async startRecording(clip: ActiveClip, spec: AgentRecordSpec, characterId?: string): Promise<void> {
    if (this.frameLoopSuspended) return this.discardSuspendedRecording(clip);
    const canvas = this.hooks.getCanvas(characterId);
    if (!canvas || typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      this.hooks.clearRecordingFrame?.();
      this.emitEvent('error', {
        clip,
        component: 'recording',
        detail: 'Canvas MediaRecorder is unavailable in this environment',
      });
      return;
    }

    let stream: MediaStream | null = null;
    try {
      const mimeType = chooseRecordingMimeType(spec.mimeType);
      if (!mimeType) throw new Error('WebM video recording is unavailable in this environment');
      const rawFps = typeof spec.fps === 'number' && Number.isFinite(spec.fps) ? spec.fps : 30;
      const fps = clamp(Math.round(rawFps), 15, 60);
      stream = canvas.captureStream(fps);
      clip.recordStream = stream;
      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: spec.videoBitsPerSecond ?? 6_000_000,
      });
      clip.recorder = recorder;
      clip.recordChunks = [];
      clip.recordFailed = false;

      recorder.ondataavailable = (ev) => {
        if (clip.recordFailed) return;
        if (ev.data && ev.data.size > 0) {
          clip.recordChunks.push(ev.data);
        }
      };

      recorder.onerror = (ev) => {
        clip.cancelRecordingStart?.();
        clip.recordFailed = true;
        clip.recordChunks = [];
        if (clip.recordStream === stream) {
          clip.recordStream = null;
        }
        stopStreamTracks(stream);
        if (this.disposed) return;
        const err = (ev as { error?: unknown } | undefined)?.error;
        const detail = err instanceof Error ? err.message : err ? String(err) : 'MediaRecorder error';
        this.emitEvent('error', {
          clip,
          component: 'recording',
          detail: `Recording failed: ${detail}`,
        });
      };

      // state === 'recording' can precede the first encoded frame by more
      // than a short clip's entire duration, especially with software WebGL.
      await new Promise<void>(resolve => {
        const finish = () => {
          clearTimeout(timer);
          recorder.onstart = null;
          clip.cancelRecordingStart = undefined;
          resolve();
        };
        const timer = setTimeout(() => {
          this.finishRecording(clip, false);
          this.emitEvent('error', { clip, component: 'recording', detail: 'Recording start timed out' });
        }, RECORD_START_TIMEOUT_MS);
        clip.cancelRecordingStart = finish;
        recorder.onstart = finish;
        recorder.onstop = () => {
          if (clip.recordFailed) return;
          this.finishRecording(clip, false);
          this.emitEvent('error', { clip, component: 'recording', detail: 'Recording stopped unexpectedly' });
        };
        recorder.start(250);
      });
    } catch (err) {
      clip.cancelRecordingStart?.();
      if (clip.recordStream === stream) {
        clip.recordStream = null;
      }
      stopStreamTracks(stream);
      clip.recorder = null;
      clip.recordChunks = [];
      this.emitEvent('error', {
        clip,
        component: 'recording',
        detail: `Failed to start recording: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  private sampleActiveClip(
    clip: ActiveClip, working: ParamValues, dt: number, now: number, resumed: boolean
  ): void {
    const audioPlaying = !clip.audioStarting && isClipAudioStillRunning(clip);
    const elapsedSec = audioPlaying && clip.audioEl
      ? clip.audioEl.currentTime
      : Math.max(0, (now - clip.startedAtMs) / 1000);

    const frameApplied = this.finitePose;

    // 1. Subtle alive speaking cadence when talking without explicit head keyframes
    if (clip.payload.speech && !clip.speechInterrupted && !clip.hasExplicitHeadKeyframes) {
      const speakMotion = sampleSemanticStateMotion('speaking', elapsedSec, frameApplied);
      for (const k in speakMotion) {
        const pid = k as ParamId;
        frameApplied[pid] = lerp(this.statePose[pid] ?? working[pid] ?? 0, speakMotion[pid]!, 0.72);
      }
    }

    // 2. Explicit parameter keyframes (highest authority for pose/face)
    if (clip.compiledKeyframes && clip.compiledKeyframes.channels.length > 0) {
      evaluateCompiledAgentKeyframes(clip.compiledKeyframes, elapsedSec, frameApplied);
    }

    // 3. Lip-sync: fuse Web Audio AnalyserNode RMS + AIUEO viseme timeline
    const timeline = clip.visemeTimeline;
    if (timeline || clip.analyser) {
      // A gesture can outlast the transcript. Use the timeline scaled to the audio, if any.
      const elapsedMs = elapsedSec * 1000;
      const segment = timeline && elapsedMs < timeline.totalMs ? findSegmentAt(timeline, elapsedMs) : null;
      const mouthTarget = Object.assign(this.mouthTarget, VISEME_SHAPES[segment?.viseme ?? 'REST']);

      if (clip.analyser && clip.analyserBuf) {
        clip.analyser.getByteTimeDomainData(clip.analyserBuf);
        let sumSq = 0;
        for (let i = 0; i < clip.analyserBuf.length; i++) {
          const norm = (clip.analyserBuf[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / clip.analyserBuf.length);
        const energy = clamp((rms - 0.015) * 5.2, 0, 1);
        const rmsAlpha = 1 - Math.exp(-(energy > this.smoothedRms ? 28 : 14) * dt);
        this.smoothedRms = resumed ? energy : lerp(this.smoothedRms, energy, rmsAlpha);

        if (timeline) {
          // Modulate viseme openness by actual audio envelope so silent pauses close naturally
          mouthTarget.open = clamp(
            mouthTarget.open * (0.28 + 0.85 * this.smoothedRms),
            0,
            1
          );
          if (this.smoothedRms < 0.04) {
            mouthTarget.open *= 0.25;
          }
        } else {
          // Pure audio-only clip without text transcript
          mouthTarget.open = this.smoothedRms;
          mouthTarget.form = 0.25 + this.smoothedRms * 0.25;
          mouthTarget.funnel = this.smoothedRms * 0.35;
          mouthTarget.pucker = 0;
        }
      }

      const mAlpha = resumed ? 1 : 1 - Math.exp(-20 * dt);
      this.smoothedMouth.open = lerp(this.smoothedMouth.open, mouthTarget.open, mAlpha);
      this.smoothedMouth.form = lerp(this.smoothedMouth.form, mouthTarget.form, mAlpha);
      this.smoothedMouth.funnel = lerp(this.smoothedMouth.funnel, mouthTarget.funnel, mAlpha);
      this.smoothedMouth.pucker = lerp(this.smoothedMouth.pucker, mouthTarget.pucker, mAlpha);

      this.finiteMouth.ParamMouthOpenY = this.smoothedMouth.open;
      this.finiteMouth.ParamMouthForm = this.smoothedMouth.form;
      this.finiteMouth.ParamMouthFunnel = this.smoothedMouth.funnel;
      this.finiteMouth.ParamMouthPucker = this.smoothedMouth.pucker;

      // Clear residual tracked lip press/shrug/reveal during speech lip-sync unless explicitly keyframed.
      for (let i = 0; i < FINE_MOUTH_PARAMS.length; i++) {
        const fineKey = FINE_MOUTH_PARAMS[i];
        this.finiteMouth[fineKey] = frameApplied[fineKey] ?? 0;
      }
    }

    clearPatch(this.lastAppliedParams);
    Object.assign(this.lastAppliedParams, frameApplied, this.finiteMouth);

    this.checkCompletion(clip, elapsedSec);
  }

  private checkCompletion(clip: ActiveClip, elapsedSec: number): void {
    let effectiveElapsedSec = elapsedSec;
    if (clip.audioEl && !clip.audioStarting && !clip.audioEnded) {
      if (clip.audioEl.error || clip.audioEl.ended) {
        clip.audioEnded = true;
      } else {
        const nowMs = performance.now();
        const curTime = Number.isFinite(clip.audioEl.currentTime) ? clip.audioEl.currentTime : 0;
        if (curTime > clip.audioLastProgressSec + 1e-4) {
          clip.audioLastProgressSec = curTime;
          clip.audioLastProgressAtMs = nowMs;
          clip.audioStalledSinceMs = null;
        } else {
          const stalledForMs =
            clip.audioStalledSinceMs !== null
              ? nowMs - clip.audioStalledSinceMs
              : nowMs - clip.audioLastProgressAtMs;
          if (stalledForMs >= AUDIO_STALL_TIMEOUT_MS) {
            clip.audioEnded = true;
            this.teardownAudioOnly(clip);
            effectiveElapsedSec = Math.max(0, (nowMs - clip.startedAtMs) / 1000);
            this.emitEvent('error', {
              clip,
              component: 'audio',
              detail: 'Audio playback stalled; completing via viseme clock',
            });
          }
        }
      }
    }
    const audioStillRunning = isClipAudioStillRunning(clip);
    const timeFinished = !Number.isFinite(clip.durationSec) || effectiveElapsedSec >= clip.durationSec;
    if (timeFinished && !audioStillRunning) {
      // sample() runs before the canvas draw. Request the terminal pose now
      // and stop on the next sample, before the following clip can draw.
      if (!clip.terminalPoseSampled && clip.recorder?.state === 'recording' && !clip.recordFailed) {
        clip.terminalPoseSampled = true;
        const track = clip.recordStream?.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
        track?.requestFrame?.();
        return;
      }
      this.finishActiveClip(clip);
    }
  }

  private finishActiveClip(clip: ActiveClip): void {
    if (this.active !== clip) return;
    this.active = null;
    this.teardownClipResources(clip, true);

    const next = this.queue.shift();
    this.emitEvent('done', {
      clip,
      state: next ? 'speaking' : this.semanticState,
    });

    if (next) {
      void this.startClip(next);
    } else {
      this.enterBlendOut();
    }
  }

  private detachClipAnalyser(clip: ActiveClip): void {
    const audioCtx = clip.audioCtx;
    const stateListener = clip.audioCtxStateListener;
    clip.audioCtxStateListener = null;
    if (audioCtx && stateListener && typeof audioCtx.removeEventListener === 'function') {
      audioCtx.removeEventListener('statechange', stateListener);
    }
    const audioSource = clip.audioSource;
    clip.audioSource = null;
    if (audioSource) {
      try {
        audioSource.disconnect();
      } catch {
        // ignore
      }
    }
    const analyser = clip.analyser;
    clip.analyser = null;
    clip.analyserBuf = null;
    if (analyser) {
      try {
        analyser.disconnect();
      } catch {
        // ignore
      }
    }
  }

  private teardownAudioOnly(clip: ActiveClip): void {
    const cancelPlayStart = clip.cancelPlayStart;
    clip.cancelPlayStart = null;
    cancelPlayStart?.();
    const audioEl = clip.audioEl;
    const listeners = clip.audioEventListeners.splice(0);
    clip.audioEl = null;
    if (audioEl) {
      for (const { type, handler } of listeners) {
        try {
          audioEl.removeEventListener?.(type, handler);
        } catch {
          // ignore
        }
      }
      try {
        audioEl.pause();
        audioEl.src = '';
      } catch {
        // ignore
      }
    }
    const audioCtx = clip.audioCtx;
    this.detachClipAnalyser(clip);
    clip.audioCtx = null;
    if (audioCtx && audioCtx !== this.sharedAudioCtx) {
      void audioCtx.close().catch(() => undefined);
    }
    const objectUrl = clip.audioObjectUrl;
    clip.audioObjectUrl = null;
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }

  private teardownClipResources(clip: ActiveClip, uploadRecording: boolean): void {
    if (clip.appearanceSignal) this.hooks.releaseClip?.(clip.appearanceSignal);
    this.cancelCompletionTimer(clip);
    this.teardownAudioOnly(clip);
    this.finishRecording(clip, uploadRecording);
  }

  private finishRecording(clip: ActiveClip, uploadRecording: boolean): void {
    clip.cancelRecordingStart?.();
    const recorder = clip.recorder;
    const recordSpec = clip.recordSpec;
    const recordStream = clip.recordStream;
    clip.recorder = null;
    clip.recordSpec = null;
    clip.recordStream = null;

    if (!recorder) {
      stopStreamTracks(recordStream);
      return;
    }

    if (uploadRecording && recordSpec && recorder.state !== 'inactive') {
      recorder.onstop = () => {
        stopStreamTracks(recordStream);
        const chunks = clip.recordChunks;
        clip.recordChunks = [];
        if (clip.recordFailed) return;
        if (chunks.length === 0) {
          if (!this.disposed) {
            this.emitEvent('error', {
              clip,
              component: 'recording',
              detail: 'Recording produced no data',
            });
          }
          return;
        }
        const blob = new Blob(chunks, {
          type: recorder.mimeType || 'video/webm',
        });
        void this.uploadExportBlob(clip.requestId, recordSpec.outputPath, blob, clip.playbackId);
      };
      try {
        recorder.stop();
      } catch (err) {
        recorder.onstop = null;
        stopStreamTracks(recordStream);
        clip.recordChunks = [];
        if (!this.disposed) {
          this.emitEvent('error', {
            clip,
            component: 'recording',
            detail: `Failed to stop recording: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    } else {
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
      stopStreamTracks(recordStream);
      clip.recordChunks = [];
    }
  }

  private async uploadExportBlob(
    requestId: string,
    outputPath: string,
    blob: Blob,
    playbackId: string
  ): Promise<void> {
    if (this.disposed) return;
    // Retain only the delivery identity during the upload, not the clip's media or payload.
    const clip = { requestId, playbackId };
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), UPLOAD_EXPORT_TIMEOUT_MS);
    try {
      const query = new URLSearchParams({ path: outputPath, playbackId });
      const res = await fetch(
        `/api/agent/upload-export?${query}`,
        {
          method: 'POST',
          headers: { 'Content-Type': blob.type || 'video/webm' },
          body: blob,
          signal: controller.signal,
        }
      );
      if (this.disposed) return;
      if (!res.ok) {
        const text = await res.text().catch(() => `HTTP ${res.status}`);
        if (this.disposed) return;
        this.emitEvent('error', {
          clip,
          component: 'recording',
          detail: `Export upload failed: ${text}`,
        });
        return;
      }
      const data = (await res.json()) as { outputPath?: string };
      if (this.disposed) return;
      this.emitEvent('exported', {
        clip,
        outputPath: data.outputPath ?? outputPath,
      });
    } catch (err) {
      if (this.disposed) return;
      const detail = controller.signal.aborted
        ? `Export upload timed out after ${UPLOAD_EXPORT_TIMEOUT_MS}ms`
        : `Export upload error: ${err instanceof Error ? err.message : String(err)}`;
      this.emitEvent('error', {
        clip,
        component: 'recording',
        detail,
      });
    } finally {
      globalThis.clearTimeout(timer);
    }
  }
}
