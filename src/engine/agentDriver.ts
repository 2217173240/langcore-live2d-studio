import { clamp, lerp } from './numeric.ts';
import { analyzeAudioBuffer, prepareRecordedMouth } from './audioLipSync.ts';
import {
  buildVisemeTimeline,
  blendConsonant,
  consonantAt,
  findSegmentAt,
  scaleTimeline,
  VISEME_SHAPES,
  type MouthShape,
  type VisemeTimeline,
} from './viseme.ts';
import {
  compileAgentKeyframes,
  getKeyframesDurationSec,
  sampleSemanticStateMotion,
} from './agentTimeline.ts';
import type { ParamId, ParamValues } from '../types/live2d.ts';
import type {
  AgentClientCapabilities,
  AgentClientRole,
  AgentDriverClientMessage,
  AgentDriverServerMessage,
  AgentEventKind,
  AgentPerformRequest,
  AgentRuntimeEvent,
  AgentSpeechSpec,
  AgentRecordSpec,
  AgentSemanticState,
  AgentStateRequest,
} from '../types/agentDriver.ts';

import { expressionsFor } from '../characters/expressions.ts';
import type { CharacterPack } from '../characters/types.ts';

type Pose = Partial<ParamValues>;

/** Keep both consumers' advertised capabilities in sync with the controlling rig. */
export function agentCapabilities(
  role: AgentClientRole, pack: CharacterPack, roster: readonly CharacterPack[],
  states: Record<string, { visible: boolean }>, expressive?: boolean,
): AgentClientCapabilities {
  return {
    role, characterId: pack.id, availableCharacters: roster.map(p => p.id),
    expressions: expressionsFor(pack.render.expressive && expressive !== false).map(e => e.id),
    props: pack.props.map(({ id, label }) => ({
      id, label: label.en, labelZh: label['zh-CN'], visible: Boolean(states[id]?.visible),
    })),
    canRecord: typeof MediaRecorder !== 'undefined',
  };
}

const BLEND_OUT_SEC = 0.35;
const MAX_RECONNECT_MS = 8000;
const BASE_RECONNECT_MS = 1000;
const MAX_QUEUE_LEN = 64;

function duration(seconds = 0): number {
  return Number.isFinite(seconds) ? seconds : 0;
}

/** The text estimate only applies when no media clock is available. */
export function agentClipDuration(input: AgentPerformRequest, estimateMs: number, audioSec?: number): number {
  const media = duration(audioSec);
  const speech = media > 0 ? media : Math.max(duration(estimateMs) / 1000, 0.25);
  return Math.max(speech, duration(input.durationSec), duration(input.speech?.durationSec),
    getKeyframesDurationSec(Array.isArray(input.keyframes) ? input.keyframes : []));
}

function decodeBase64Audio(base64: string, mime: string): Blob {
  const cleaned = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime || 'audio/wav' });
}

// 只预分析本地短语音，长录音和远程音频保留流式播放。
const MAX_ANALYSIS_BYTES = 4 * 1024 * 1024;
async function localRecording(src: string, signal: AbortSignal): Promise<Blob | undefined> {
  const url = new URL(src, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/agent/audio/')) return;
  const response = await fetch(url, { signal, redirect: 'error' });
  const size = Number(response.headers.get('Content-Length'));
  if (!response.ok || !(size > 0 && size <= MAX_ANALYSIS_BYTES)) {
    void response.body?.cancel().catch(() => undefined);
    return;
  }
  return response.blob();
}

function chooseRecordingMimeType(preferred?: string): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    preferred,
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  return candidates.find(m => m && MediaRecorder.isTypeSupported(m));
}

export interface AgentDriverHooks {
  role: AgentClientRole;
  getCanvas: () => HTMLCanvasElement | null;
  getCapabilities: () => AgentClientCapabilities;
  onExpression?: (expressionId: string, characterId?: string) => void;
  onProps?: (props: Record<string, boolean>) => void;
  onCharacter?: (characterId: string) => void;
  onStateChange?: (state: AgentSemanticState) => void;
}

type QueuedClip = Extract<AgentDriverServerMessage, { type: 'perform' }>;

interface ActiveClip {
  requestId: string;
  speaking: boolean;
  samplePose: ReturnType<typeof compileAgentKeyframes>;
  applied: Pose;
  startedAtMs: number;
  durationSec: number;
  visemeTimeline: VisemeTimeline | null;
  hasExplicitHeadKeyframes: boolean;
  hasExplicitEyeKeyframes: boolean;
  audioEl: HTMLAudioElement | null;
  loading?: AbortController;
  recorded?: ReturnType<typeof prepareRecordedMouth>;
  audioCtx: AudioContext | null;
  analyser: AnalyserNode | null;
  analyserBuf: Uint8Array<ArrayBuffer> | null;
  audioObjectUrl: string | null;
  recorder: MediaRecorder | null;
  recordChunks: Blob[];
  recordSpec: AgentRecordSpec | null;
}

export class AgentDriverEngine {
  private readonly hooks: AgentDriverHooks;
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private disposed = false;

  private clipSeq = 0;
  private startingClip = false;
  private queue: QueuedClip[] = [];
  private active: ActiveClip | null = null;

  private semanticState: AgentSemanticState = 'idle';
  private stateStartedAtMs = performance.now();
  private persistentStateParams: Pose | null = null;

  private smoothedMouth: MouthShape = { ...VISEME_SHAPES.REST };
  private smoothedRms = 0;
  private lastAppliedParams: Pose = {};
  private blendOutParams: Pose | null = null;
  private blendOutRemaining = 0;
  private releaseSpeech = false;

  constructor(hooks: AgentDriverHooks) {
    this.hooks = hooks;
  }

  get recording(): boolean {
    return this.active?.recorder?.state === 'recording';
  }

  public connect(explicitWsUrl?: string): void {
    if (this.disposed) return;
    if (!explicitWsUrl && !import.meta.env.DEV) return;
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
        this.sendMessage({ type: 'hello', capabilities: this.hooks.getCapabilities() });
      });

      ws.addEventListener('message', (ev) => {
        if (this.disposed || this.ws !== ws) return;
        this.handleRawServerMessage(ev.data);
      });

      ws.addEventListener('close', () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.scheduleReconnect(explicitWsUrl);
      });
    } catch {
      this.scheduleReconnect(explicitWsUrl);
    }
  }

  public notifyCapabilitiesChanged(): void {
    if (this.disposed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.sendMessage({ type: 'capabilities', capabilities: this.hooks.getCapabilities() });
  }

  public getSemanticState(): AgentSemanticState {
    return this.semanticState;
  }

  public isControllingEyes(): boolean {
    return Boolean(this.active?.hasExplicitEyeKeyframes);
  }

  public isActive(): boolean {
    return !!(this.active || this.blendOutParams || this.semanticState !== 'idle' || this.persistentStateParams);
  }

  /**
   * Called once per animation frame right before `physics.update()`.
   * Mutates `working` in-place with active clip keyframes, lip-sync,
   * semantic state micro-motion, or smooth post-clip blend-out.
   */
  public sample(working: ParamValues, dt: number, expressive = false): boolean {
    if (this.disposed || !this.isActive()) return false;
    const safeDt = clamp(dt, 0.001, 0.1);
    const now = performance.now();

    if (this.active) {
      this.sampleActiveClip(this.active, working, safeDt, now, expressive);
      return true;
    }

    // 1. Semantic state subtle procedural motion + persistent overrides
    if (this.semanticState !== 'idle' || this.persistentStateParams) {
      const elapsedSec = (now - this.stateStartedAtMs) / 1000;
      const merged = sampleSemanticStateMotion(this.semanticState, elapsedSec);
      if (this.persistentStateParams) Object.assign(merged, this.persistentStateParams);
      const smoothAlpha = 1 - Math.exp(-8.5 * safeDt);
      for (const k in merged) {
        const paramId = k as ParamId;
        const targetVal = merged[paramId];
        if (targetVal === undefined || !Number.isFinite(targetVal) || !Number.isFinite(working[paramId])) continue;
        const prevVal = this.lastAppliedParams[paramId] ?? working[paramId];
        const nextVal = lerp(prevVal, targetVal, smoothAlpha);
        working[paramId] = nextVal;
        this.lastAppliedParams[paramId] = nextVal;
      }
    }

    // 2. Smooth exponential/cubic blend-out after clip finish or interrupt (no snap-back)
    if (this.blendOutParams) {
      this.blendOutRemaining = Math.max(0, this.blendOutRemaining - safeDt);
      const ratio = this.blendOutRemaining / BLEND_OUT_SEC;
      const weight = ratio * ratio * (3 - 2 * ratio);
      // 手势保留原有收势时间，语音中断时让嘴部先平滑合拢。
      const lip = clamp(1 - (BLEND_OUT_SEC - this.blendOutRemaining) / 0.045);
      for (const k in this.blendOutParams) {
        const paramId = k as ParamId;
        const snapVal = this.blendOutParams[paramId];
        if (snapVal === undefined || !Number.isFinite(snapVal) || !Number.isFinite(working[paramId])) continue;
        const release = this.releaseSpeech && (paramId === 'ParamMouthOpenY' || paramId === 'ParamTongueUp' ||
          paramId === 'ParamLipPress' || paramId === 'ParamLowerBite');
        working[paramId] = lerp(working[paramId], snapVal, release ? lip * lip * (3 - 2 * lip) : weight);
      }
      if (this.blendOutRemaining <= 0.0001) {
        this.blendOutParams = null;
        if (this.semanticState === 'idle') this.lastAppliedParams = {};
      }
    }

    return true;
  }

  private clearClips(): void {
    this.clipSeq += 1;
    this.startingClip = false;
    this.queue.length = 0;
    if (this.active) this.teardownClipResources(this.active, false);
    this.active = null;
  }

  public interrupt(requestId = this.active?.requestId, resetState = false): void {
    const releaseSpeech = !!this.active?.speaking;
    if (this.active) this.enterBlendOut(releaseSpeech);
    this.clearClips();
    if (requestId) this.emitEvent('interrupted', { requestId, state: resetState ? 'idle' : this.semanticState });
    if (resetState) {
      this.setSemanticState('idle', null);
      if (releaseSpeech) this.releaseSpeech = true;
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.clearClips();
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
  }

  private buildDefaultWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws/agent-driver?role=${encodeURIComponent(this.hooks.role)}`;
  }

  private scheduleReconnect(explicitWsUrl?: string): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(explicitWsUrl);
    }, delay);
  }

  private sendMessage(msg: AgentDriverClientMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      // ignore transient socket errors
    }
  }

  private emitEvent(event: AgentEventKind, fields: Omit<AgentRuntimeEvent, 'event' | 'ts'>): void {
    this.sendMessage({
      type: 'event', event, queueLength: this.queue.length, state: this.semanticState, ...fields, ts: Date.now(),
    });
  }

  private handleRawServerMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let msg: AgentDriverServerMessage;
    try {
      msg = JSON.parse(raw) as AgentDriverServerMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'welcome') return this.notifyCapabilitiesChanged();
    if (msg.type === 'interrupt') return this.interrupt(msg.requestId, msg.resetState);
    if (msg.type === 'state') return this.applyStateCommand(msg.requestId, msg.payload);
    if (msg.type === 'perform') {
      if (msg.mode === 'interrupt') this.interrupt(msg.requestId);
      if (!this.active && !this.startingClip) return void this.startClip(msg);
      if (this.queue.length >= MAX_QUEUE_LEN) this.queue.shift();
      this.queue.push(msg);
      this.emitEvent('queued', { requestId: msg.requestId });
    }
  }

  private applyLook({ characterId, expression, props }: AgentStateRequest): void {
    if (characterId) this.hooks.onCharacter?.(characterId);
    if (expression) this.hooks.onExpression?.(expression, characterId);
    if (props && Object.keys(props).length) {
      this.hooks.onProps?.(props);
      // Report updated prop visibility right after React flushes
      window.setTimeout(() => this.notifyCapabilitiesChanged(), 60);
    }
  }

  private applyStateCommand(requestId: string, payload: AgentStateRequest): void {
    this.applyLook(payload);
    if (payload.state || payload.params) {
      const nextState = payload.state ?? this.semanticState;
      this.setSemanticState(nextState, payload.params ?? (nextState === 'idle' ? null : this.persistentStateParams));
    }
    this.emitEvent('state', { requestId });
  }

  private setSemanticState(nextState: AgentSemanticState, nextParams: Pose | null): void {
    const prevState = this.semanticState;
    if (prevState !== nextState && nextState === 'idle') {
      this.enterBlendOut();
    }
    this.semanticState = nextState;
    this.stateStartedAtMs = performance.now();
    this.persistentStateParams = nextParams && Object.keys(nextParams).length ? nextParams : null;
    if (prevState !== nextState) {
      this.hooks.onStateChange?.(nextState);
    }
  }

  private enterBlendOut(speech = false): void {
    if (Object.keys(this.lastAppliedParams).length > 0) {
      this.releaseSpeech = speech;
      this.blendOutParams = { ...this.lastAppliedParams };
      this.blendOutRemaining = BLEND_OUT_SEC;
    }
  }

  private async startClip(queued: QueuedClip): Promise<void> {
    const seq = ++this.clipSeq;
    this.startingClip = true;
    const { requestId, payload, allowAudio, allowRecord } = queued;
    this.applyLook(payload);

    // Build viseme timeline asynchronously if speech text is provided
    let visemeTimeline: VisemeTimeline | null = null;
    const { speech } = payload;
    const keyframes = Array.isArray(payload.keyframes) ? payload.keyframes : [];
    if (typeof speech?.text === 'string' && speech.text.trim()) {
      try {
        visemeTimeline = await buildVisemeTimeline(speech.text, speech.rate, true);
      } catch {
        if (seq === this.clipSeq) this.emitEvent('error', { requestId, detail: 'Viseme preparation failed' });
      }
      // Guard against interrupt/dispose while awaiting pinyin/viseme build
      if (this.disposed || seq !== this.clipSeq) return;
    }

    const samplePose = compileAgentKeyframes(keyframes);
    const applied = samplePose(0);
    const clip: ActiveClip = {
      requestId,
      speaking: !!speech,
      samplePose,
      applied,
      startedAtMs: performance.now(),
      durationSec: agentClipDuration(payload, visemeTimeline?.totalMs ?? 0),
      visemeTimeline,
      hasExplicitHeadKeyframes: 'ParamAngleX' in applied || 'ParamAngleY' in applied || 'ParamAngleZ' in applied,
      hasExplicitEyeKeyframes: 'ParamEyeLOpen' in applied || 'ParamEyeROpen' in applied,
      audioEl: null,
      audioCtx: null,
      analyser: null,
      analyserBuf: null,
      audioObjectUrl: null,
      recorder: null,
      recordChunks: [],
      recordSpec: allowRecord && payload.record ? payload.record : null,
    };

    this.blendOutParams = null;
    this.blendOutRemaining = 0;
    this.smoothedMouth = { ...VISEME_SHAPES.REST };
    this.smoothedRms = 0;
    this.active = clip;
    this.startingClip = false;

    // Optional audio playback + AnalyserNode RMS (primary client only)
    let audioWarning: string | undefined;
    if (allowAudio && (speech?.audioUrl || speech?.audioBase64)) {
      const controller = clip.loading = new AbortController();
      try {
        audioWarning = await this.startClipAudio(clip, payload, speech, controller.signal);
      } catch (err) {
        this.teardownAudioOnly(clip);
        audioWarning = `Audio playback fallback (viseme-only): ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        clip.loading = undefined;
      }
      if (this.active !== clip) return;
    }

    // Load/decode time must not leave still frames at the start of the recording.
    if (clip.recordSpec) this.startRecording(clip, clip.recordSpec);
    clip.startedAtMs = performance.now();
    this.emitEvent('started', {
      requestId,
      state: clip.speaking ? 'speaking' : this.semanticState,
      detail: audioWarning,
    });
  }

  private async startClipAudio(
    clip: ActiveClip, payload: AgentPerformRequest, speech: AgentSpeechSpec, signal: AbortSignal,
  ): Promise<string | undefined> {
    let audioSrc = speech.audioUrl ?? '';
    let blob: Blob | undefined;
    let warning: string | undefined;

    if (!audioSrc && speech.audioBase64) {
      try {
        blob = decodeBase64Audio(speech.audioBase64, speech.audioMime ?? 'audio/wav');
      } catch (err) {
        return `Invalid audioBase64 payload: ${err instanceof Error ? err.message : String(err)}`;
      }
    } else if (audioSrc && clip.visemeTimeline) {
      try {
        blob = await localRecording(audioSrc, signal);
      } catch {
        if (this.active !== clip) return;
        warning = 'Preload unavailable, using streaming audio';
      }
    }
    if (this.active !== clip || signal.aborted) return;
    if (blob) audioSrc = clip.audioObjectUrl = URL.createObjectURL(blob);
    if (!audioSrc) return undefined;

    const audioEl = new Audio();
    audioEl.crossOrigin = 'anonymous';
    audioEl.preload = 'auto';
    audioEl.src = audioSrc;

    clip.audioEl = audioEl;

    // Attach Web Audio AnalyserNode for real-time RMS volume lip-sync
    try {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtxCtor) {
        const audioCtx = clip.audioCtx = new AudioCtxCtor();
        const source = audioCtx.createMediaElementSource(audioEl);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.5;
        source.connect(analyser);
        analyser.connect(audioCtx.destination);
        clip.analyser = analyser;
        clip.analyserBuf = new Uint8Array(analyser.fftSize);
        if (audioCtx.state === 'suspended') void audioCtx.resume().catch(() => undefined);
      }
    } catch {
      // Fall back to direct <audio> playback without AnalyserNode if Web Audio fails
      if (clip.audioCtx) {
        void clip.audioCtx.close().catch(() => undefined);
        clip.audioCtx = null;
        clip.analyser = null;
        clip.analyserBuf = null;
      }
    }

    const original = clip.visemeTimeline;
    if (blob && blob.size <= MAX_ANALYSIS_BYTES && original && clip.audioCtx && clip.analyser) {
      try {
        const decoded = await clip.audioCtx.decodeAudioData(await blob.arrayBuffer());
        if (this.active !== clip) return;
        clip.recorded = prepareRecordedMouth(original, analyzeAudioBuffer(decoded),
          { analyser: clip.analyser, sampleRate: decoded.sampleRate });
      } catch {
        if (this.active !== clip) return;
        warning = 'Audio analysis unavailable, using live amplitude';
      }
    }
    if (this.active !== clip || signal.aborted) return;
    await audioEl.play();
    if (this.active !== clip) return;
    // Only trust metadata after playback starts. Autoplay rejection keeps the text-only length.
    const syncDuration = () => {
      if (this.active !== clip || !Number.isFinite(audioEl.duration) || audioEl.duration <= 0) return;
      clip.durationSec = agentClipDuration(payload, 0, audioEl.duration);
      if (original?.totalMs) clip.visemeTimeline = clip.recorded?.timeline ??
        scaleTimeline(original, audioEl.duration * 1000 / original.totalMs);
    };
    syncDuration();
    audioEl.ondurationchange = syncDuration;
    // A decoding failure can also occur after play() resolves. It does not fire ended.
    audioEl.onerror = () => {
      if (this.active !== clip) return;
      this.teardownAudioOnly(clip);
      this.emitEvent('error', { requestId: clip.requestId, detail: 'Agent audio playback interrupted' });
    };
    return warning;
  }

  private startRecording(clip: ActiveClip, spec: AgentRecordSpec): void {
    const canvas = this.hooks.getCanvas();
    if (!canvas || typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      this.emitEvent('error', {
        requestId: clip.requestId,
        detail: 'Canvas MediaRecorder is unavailable in this environment',
      });
      return;
    }

    let stream: MediaStream | undefined;
    try {
      const fps = clamp(Math.round(spec.fps ?? 30), 15, 60);
      stream = canvas.captureStream(fps);
      const mimeType = chooseRecordingMimeType(spec.mimeType);
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: spec.videoBitsPerSecond ?? 6_000_000,
      });
      clip.recorder = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          clip.recordChunks.push(ev.data);
        }
      };

      recorder.start(250);
    } catch (err) {
      stream?.getTracks().forEach(track => track.stop());
      clip.recorder = null;
      this.emitEvent('error', {
        requestId: clip.requestId,
        detail: `Failed to start recording: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  private sampleActiveClip(clip: ActiveClip, working: ParamValues, dt: number, now: number, expressive: boolean): void {
    if (clip.loading) return;
    // 切换到普通角色后只保留当前关键帧，避免上一帧的唇齿控制残留。
    if (!expressive && this.smoothedMouth.lipPress !== undefined) {
      this.smoothedMouth = { ...VISEME_SHAPES.REST };
      clip.applied = {};
    }
    const { audioEl, applied, visemeTimeline, analyser } = clip;
    const elapsedSec = audioEl && !audioEl.paused && !audioEl.ended
      ? audioEl.currentTime
      : Math.max(0, (now - clip.startedAtMs) / 1000);

    // 显式关键帧覆盖说话时的身体律动，语音最后接管嘴部。
    if (clip.speaking && !clip.hasExplicitHeadKeyframes) {
      const motion = sampleSemanticStateMotion('speaking', elapsedSec);
      for (const k in motion) {
        const id = k as ParamId;
        applied[id] = lerp(working[id], motion[id]!, 0.72);
      }
    }
    clip.samplePose(elapsedSec, applied);

    if (visemeTimeline || analyser) {
      const ms = elapsedSec * 1000;
      const shape = this.smoothedMouth;
      if (clip.recorded) clip.recorded.sample(shape, ms, dt, expressive);
      else this.sampleStream(clip, ms, dt, expressive);
      applied.ParamMouthOpenY = shape.open;
      applied.ParamMouthForm = shape.form;
      applied.ParamMouthFunnel = shape.funnel;
      applied.ParamMouthPucker = shape.pucker;
      if (expressive && visemeTimeline) {
        applied.ParamLowerBite = shape.lowerBite;
        applied.ParamTongueUp = shape.tongueUp;
        applied.ParamLipPress = shape.lipPress;
      }
    }

    Object.assign(working, applied);
    this.lastAppliedParams = applied;
    if (elapsedSec >= clip.durationSec && (!audioEl || audioEl.ended)) this.finishActiveClip(clip);
  }

  private sampleStream(clip: ActiveClip, ms: number, dt: number, expressive: boolean) {
    const { visemeTimeline, analyser, analyserBuf } = clip;
    const seg = visemeTimeline && findSegmentAt(visemeTimeline, ms);
    let cue = expressive && visemeTimeline ? consonantAt(visemeTimeline, ms) : undefined;
    let { open, form, funnel, pucker } = cue ?? VISEME_SHAPES[seg?.viseme ?? 'REST'];
    if (analyser && analyserBuf) {
      analyser.getByteTimeDomainData(analyserBuf);
      let sumSq = 0;
      for (let i = 0; i < analyserBuf.length; i++) {
        const norm = (analyserBuf[i] - 128) / 128;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / analyserBuf.length);
      const energy = clamp((rms - 0.015) * 5.2);
      const rmsAlpha = 1 - Math.exp(-(energy > this.smoothedRms ? 28 : 14) * dt);
      const volume = this.smoothedRms = lerp(this.smoothedRms, energy, rmsAlpha);
      if (visemeTimeline) {
        open = clamp(open * (0.28 + 0.85 * volume));
        if (volume < 0.04) {
          open *= 0.25;
          cue = undefined;
        } else if (cue) open = Math.max(open, cue.open * 0.8);
      } else {
        open = volume;
        form = 0.25 + volume * 0.25;
        funnel = volume * 0.35;
      }
    }
    const shape = this.smoothedMouth;
    const alpha = 1 - Math.exp(-(cue ? 62 : 20) * dt);
    shape.open = lerp(shape.open, open, alpha);
    shape.form = lerp(shape.form, form, alpha);
    shape.funnel = lerp(shape.funnel, funnel, alpha);
    shape.pucker = lerp(shape.pucker, pucker, alpha);
    if (expressive && visemeTimeline) blendConsonant(shape, cue, dt);
  }

  private finishActiveClip(clip: ActiveClip): void {
    if (this.active !== clip) return;
    this.active = null;
    this.teardownClipResources(clip, true);

    const next = this.queue.shift();
    this.emitEvent('done', {
      requestId: clip.requestId,
      state: next ? 'speaking' : this.semanticState,
    });

    if (next) {
      void this.startClip(next);
    } else {
      this.enterBlendOut(clip.speaking);
    }
  }

  private teardownAudioOnly(clip: ActiveClip): void {
    clip.loading?.abort();
    clip.recorded = undefined;
    if (clip.audioEl) {
      clip.audioEl.onerror = null;
      clip.audioEl.ondurationchange = null;
      try {
        clip.audioEl.pause();
        clip.audioEl.src = '';
      } catch {
        // ignore
      }
      clip.audioEl = null;
    }
    if (clip.audioCtx) {
      void clip.audioCtx.close().catch(() => undefined);
      clip.audioCtx = null;
    }
    clip.analyser = null;
    clip.analyserBuf = null;
    if (!clip.visemeTimeline) clip.applied = {};
    if (clip.audioObjectUrl) {
      URL.revokeObjectURL(clip.audioObjectUrl);
      clip.audioObjectUrl = null;
    }
  }

  private teardownClipResources(clip: ActiveClip, uploadRecording: boolean): void {
    this.teardownAudioOnly(clip);

    const recorder = clip.recorder;
    const recordSpec = clip.recordSpec;
    clip.recorder = null;
    clip.recordSpec = null;

    if (!recorder) return;

    if (uploadRecording && recordSpec && recorder.state !== 'inactive') {
      recorder.onstop = () => {
        const blob = new Blob(clip.recordChunks, { type: recorder.mimeType || 'video/webm' });
        clip.recordChunks = [];
        void this.uploadExportBlob(clip.requestId, recordSpec.outputPath, blob);
      };
    } else {
      recorder.ondataavailable = null;
      clip.recordChunks = [];
    }
    try {
      if (recorder.state !== 'inactive') recorder.stop();
    } finally {
      recorder.stream.getTracks().forEach(track => track.stop());
    }
  }

  private async uploadExportBlob(
    requestId: string,
    outputPath: string,
    blob: Blob
  ): Promise<void> {
    if (this.disposed) return;
    try {
      const res = await fetch(
        `/api/agent/upload-export?path=${encodeURIComponent(outputPath)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': blob.type || 'video/webm' },
          body: blob,
        }
      );
      if (!res.ok) {
        const text = await res.text().catch(() => `HTTP ${res.status}`);
        this.emitEvent('error', {
          requestId,
          detail: `Export upload failed: ${text}`,
        });
        return;
      }
      const data = (await res.json()) as { outputPath?: string };
      this.emitEvent('exported', {
        requestId,
        outputPath: data.outputPath ?? outputPath,
      });
    } catch (err) {
      this.emitEvent('error', {
        requestId,
        detail: `Export upload error: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
}
