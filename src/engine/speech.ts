/**
 * 语音朗读引擎（可插拔 Provider）
 *
 * - `browser`：浏览器内置 Web Speech API，零配置、免密钥，但拿不到音频流，
 *   口型由 `viseme.ts` 的文本时间轴驱动，并用 `boundary` 事件重新对齐。
 * - `cloud`：OpenAI 兼容的 `/audio/speech` 接口，拿到真实音频后按实际时长
 *   缩放时间轴，并叠加 AnalyserNode 音量包络，口型最准。
 *
 * 渲染循环每帧调用 `sampleMouth()` 取当前口型，与面捕/音频口型互不干扰。
 */

import {
  analyzeAudioBuffer,
  alignTimelineToAudio,
  extractLiveFormantCues,
  sampleAudioFrame,
  type AudioLipAnalysis,
} from './audioLipSync.ts';
import {
  buildVisemeTimeline,
  blendConsonant,
  consonantAt,
  findSegmentAt,
  findSegmentByChar,
  scaleTimeline,
  VISEME_SHAPES,
  type MouthShape,
  type VisemeTimeline,
} from './viseme.ts';

import { speechEndpoint, speechEndpointChanged } from './speechEndpoint.ts';

export type SpeechEngineId = 'browser' | 'cloud';
export type SpeechStatus = 'idle' | 'preparing' | 'speaking' | 'error';
export type SpeechErrorCode = 'unsupported' | 'config' | 'network' | 'auth' | 'timeout' | 'unknown';

export interface SpeechSettings {
  engine: SpeechEngineId;
  /** 语速，1 为正常 */
  rate: number;
  /** 音高，仅浏览器引擎有效 */
  pitch: number;
  /** 口型变化速度倍率（0.3–1.5，越小越柔和舒缓，默认 0.75） */
  lipSpeed: number;
  /** 浏览器音色 voiceURI，空串表示自动匹配 */
  voiceURI: string;
  cloudBaseUrl: string;
  cloudApiKey: string;
  cloudModel: string;
  cloudVoice: string;
}

export type { MouthShape } from './viseme.ts';

export interface SpeechVoiceOption {
  voiceURI: string;
  label: string;
  lang: string;
  /** 系统本地音色为 true；Chrome 的 Google 网络音色为 false（不触发 boundary 事件） */
  local: boolean;
}

export interface SpeechErrorInfo {
  code: SpeechErrorCode;
  message: string;
}

export interface SpeechUiState {
  status: SpeechStatus;
  error: SpeechErrorInfo | null;
  settings: SpeechSettings;
  voices: SpeechVoiceOption[];
  browserAvailable: boolean;
}

export interface SpeechEngineOptions {
  /** 云端 TTS 请求（含读取响应体）超时毫秒数，默认 30000 */
  cloudTimeoutMs?: number;
  /** AudioContext.resume() 最长等待毫秒数，默认 1500 */
  audioResumeTimeoutMs?: number;
  /** 可选自定义 fetch（便于单测注入） */
  fetchImpl?: typeof fetch;
  /** 可选自定义 AudioContext 构造器（便于单测注入） */
  audioContextCtor?: typeof AudioContext;
}

const STORAGE_KEY = 'live2d-studio-speech';

const DEFAULT_SETTINGS: SpeechSettings = {
  engine: 'browser',
  rate: 1,
  pitch: 1,
  lipSpeed: 0.75,
  voiceURI: '',
  cloudBaseUrl: 'https://api.openai.com/v1',
  cloudApiKey: '',
  cloudModel: 'tts-1',
  cloudVoice: 'alloy',
};

const START_TIMEOUT_MS = 6000;
const RELEASE_MS = 180;
/** 合成器状态轮询间隔：用于兜底不触发 onstart / onend 的网络音色 */
const POLL_MS = 60;
/** 已开始朗读后，合成器静默多久视为该分块结束 */
const QUIET_END_MS = 700;
const MAX_START_RETRIES = 3;
/** 云端 TTS 网络请求与响应体读取超时上限 */
export const CLOUD_REQUEST_TIMEOUT_MS = 30_000;
/** Safari/iOS 脱离手势时 AudioContext.resume() 保护性等待上限 */
export const AUDIO_RESUME_TIMEOUT_MS = 1_500;

async function safeResumeAudioContext(ctx: AudioContext): Promise<void> {
  try {
    await ctx.resume?.();
  } catch {
    // 调用方按 ctx.state 判断是否真正启动。
  }
}

function waitWithTimeoutOrAbort(
  promise: Promise<unknown>,
  timeoutMs: number,
  signal: AbortSignal
): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      globalThis.clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = globalThis.setTimeout(done, Math.max(0, timeoutMs));
    signal.addEventListener('abort', done, { once: true });
    promise.then(done, done);
  });
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

class SpeechError extends Error {
  public readonly code: SpeechErrorCode;

  constructor(code: SpeechErrorCode, message: string) {
    super(message);
    this.name = 'SpeechError';
    this.code = code;
  }
}

function toSpeechError(err: unknown): SpeechErrorInfo {
  if (err instanceof SpeechError) return { code: err.code, message: err.message };
  if (err instanceof Error) return { code: 'unknown', message: err.message };
  return { code: 'unknown', message: String(err) };
}

function loadSettings(): SpeechSettings {
  const base = { ...DEFAULT_SETTINGS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<SpeechSettings>;
    return { ...base, ...parsed };
  } catch {
    return base;
  }
}

function detectLang(text: string): string {
  if (/[\u3040-\u30ff]/.test(text)) return 'ja-JP';
  if (/[\uac00-\ud7af]/.test(text)) return 'ko-KR';
  if (/[\u3400-\u9fff\uf900-\ufaff]/.test(text)) return 'zh-CN';
  return 'en-US';
}

/** 按句切分，规避 Chrome 长句朗读被截断的问题 */
function* splitChunks(text: string, maxLen = 110): Generator<string, void> {
  let buf = '';
  for (const ch of text) {
    buf += ch;
    if ('。！？!?;；\n'.includes(ch) || buf.length >= maxLen) {
      if (buf.trim()) yield buf;
      buf = '';
    }
  }
  if (buf.trim()) yield buf;
}

export class SpeechEngine {
  // Keep unsent text across panel switches and viewport changes, in memory only.
  draft = '';
  private settings: SpeechSettings;
  private readonly listeners = new Set<() => void>();
  private snapshot: SpeechUiState;

  /** 每次 speak/stop 递增，用于丢弃过期的异步回调 */
  private token = 0;

  private timeline: VisemeTimeline | null = null;
  private cancelBrowserChunk?: () => void;
  private startedAt = 0;
  private shiftMs = 0;
  private endAt = 0;
  private speaking = false;
  private readonly shape: MouthShape = { ...VISEME_SHAPES.REST };
  private speechEnergy = 0;

  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqDb: Float32Array<ArrayBuffer> | null = null;
  private audioAnalysis: AudioLipAnalysis | null = null;
  private readonly lookFrame = { energy: 0, sibilant: 0, voiced: false };
  private readonly liveFrame = { energy: 0, sibilant: 0, voiced: false };
  private audioStartCtxTime = 0;
  private cloudAbortController: AbortController | null = null;
  private readonly options: SpeechEngineOptions;

  constructor(options: SpeechEngineOptions = {}) {
    this.options = { ...options };
    this.settings = loadSettings();
    const browserAvailable =
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      typeof window.SpeechSynthesisUtterance !== 'undefined';

    this.snapshot = { status: 'idle', error: null, voices: [], settings: { ...this.settings }, browserAvailable };
    if (browserAvailable) {
      this.refreshVoices();
      window.speechSynthesis.addEventListener?.('voiceschanged', this.refreshVoices);
    }

  }

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public readonly getSnapshot = (): SpeechUiState => this.snapshot;

  public isSpeaking(): boolean {
    return this.speaking;
  }

  public updateSettings(patch: Partial<SpeechSettings>): void {
    const endpointChanged = patch.cloudBaseUrl !== undefined &&
      speechEndpointChanged(this.settings.cloudBaseUrl, patch.cloudBaseUrl);
    this.settings = { ...this.settings, ...patch };
    // A preset or a custom URL must never inherit another endpoint's credential.
    if (endpointChanged && patch.cloudApiKey === undefined) this.settings.cloudApiKey = '';
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // 隐私模式下 localStorage 不可用，忽略
    }
    const { status } = this.snapshot;
    if (status === 'error' || ((patch.engine || endpointChanged) && status !== 'idle')) {
      this.stop();
      return;
    }
    this.emit();
  }

  public async speak(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;

    this.stop();
    const token = ++this.token;
    this.emit({ status: 'preparing', error: null });

    try {
      if (this.settings.engine === 'cloud') {
        await this.speakCloud(trimmed, token);
      } else {
        await this.speakBrowser(trimmed, token);
      }
    } catch (err) {
      if (token !== this.token) return;
      this.finish(toSpeechError(err));
    }
  }

  public stop(): void {
    this.finish();
  }

  /**
   * 每帧调用。正在朗读（或收尾的 180ms 内）时返回 true，并把平滑后的口型写入 `out`。
   */
  public sampleMouth(out: MouthShape, dtSec: number, expressive = false): boolean {
    if (!this.timeline) return false;
    const now = performance.now();
    // 等待网络音色启动时保留时间轴。
    if (!this.speaking && !this.cancelBrowserChunk && now > this.endAt + RELEASE_MS) {
      this.timeline = null;
      return false;
    }

    let tOpen = 0;
    let tForm = VISEME_SHAPES.REST.form;
    let tFunnel = 0;
    let tPucker = 0;
    let targetEnergy = 0;
    let cue: Readonly<MouthShape> | undefined;
    let isSilenceRelease = !this.speaking;

    if (this.speaking) {
      if (this.audioAnalysis && this.ctx) {
        // 云端 TTS 真实音频时钟 + 42ms 视觉提前量（Lookahead）+ 预扫描波形 VAD + 实时 FFT 共振峰微调
        const LOOKAHEAD_MS = 42;
        const playMs = Math.max(0, (this.ctx.currentTime - this.audioStartCtxTime) * 1000);
        const lookFrame = sampleAudioFrame(this.audioAnalysis, playMs + LOOKAHEAD_MS, this.lookFrame);
        const liveFrame = sampleAudioFrame(this.audioAnalysis, playMs, this.liveFrame);
        const voiceEnv = Math.max(lookFrame.energy, liveFrame.energy * 0.85);
        const isAudioSilent = !lookFrame.voiced && !liveFrame.voiced && voiceEnv < 0.055;

        if (isAudioSilent) {
          isSilenceRelease = true;
        } else {
          const elapsed = playMs + LOOKAHEAD_MS;
          const seg = findSegmentAt(this.timeline, elapsed);
          if (expressive) cue = consonantAt(this.timeline, elapsed);
          const viseme = seg?.viseme ?? 'REST';
          const target = cue ?? VISEME_SHAPES[viseme];
          const formant = this.readFormantCues();

          // 如果文本估到短停顿但音频实际在发声（如语气词/笑声），给自然柔和的开口兜底
          if (!cue && viseme === 'REST' && voiceEnv > 0.22) {
            tOpen = clamp(voiceEnv * 0.62, 0, 0.72);
            tForm = 0.25 + formant.formBias * 0.35;
            tFunnel = formant.roundBias * 0.45;
            tPucker = formant.roundBias * 0.22;
          } else {
            ({ open: tOpen, form: tForm, funnel: tFunnel, pucker: tPucker } = target);
          }

          // 真实音量包络调制（零托底，轻声收小、重音放大）+ 齿擦音（s/sh/x/f）自动收小下巴开度
          const loudnessGain = 0.24 + 0.88 * voiceEnv;
          const sib = Math.max(lookFrame.sibilant, formant.sibilance * formant.confidence);
          const sibDamp = 1 - sib * 0.42;
          tOpen = clamp(tOpen * loudnessGain * sibDamp, 0, 1);
          if (cue) tOpen = Math.max(tOpen, cue.open * 0.8);

          // 叠加约 18% 实时频谱共振峰微调，保留拼音口型准确度的同时增强声学灵动感
          if (formant.confidence > 0.18) {
            const blend = 0.18 * formant.confidence;
            tForm = clamp(tForm + (formant.formBias * 0.55 - tForm) * blend, -1, 1);
            tFunnel = clamp(tFunnel + (formant.roundBias * 0.65 - tFunnel) * blend * 0.7, 0, 1);
            tPucker = clamp(tPucker + (formant.roundBias * 0.35 - tPucker) * blend * 0.5, 0, 1);
          }
          targetEnergy = voiceEnv;
        }
      } else if (!this.snapshot.browserAvailable || window.speechSynthesis.speaking) {
        // 浏览器内置 TTS：始终按真实 1.0x 进度走（保留 boundary 校准）+ 35ms 视觉提前量
        const elapsedRaw = Math.max(0, now - this.startedAt - this.shiftMs + 35);
        const total = this.timeline.totalMs;
        const elapsed = total > 0 && elapsedRaw > total ? elapsedRaw % total : elapsedRaw;
        const seg = findSegmentAt(this.timeline, elapsed);
        if (seg) {
          if (expressive) cue = consonantAt(this.timeline, elapsed);
          const target = cue ?? VISEME_SHAPES[seg.viseme];
          ({ open: tOpen, form: tForm, funnel: tFunnel, pucker: tPucker } = target);
          targetEnergy = seg.viseme === 'REST' ? 0 : Math.min(1, target.open * 0.85);
          isSilenceRelease = seg.viseme === 'REST';
        }
      } else {
        isSilenceRelease = true;
      }
    }

    // 非对称肌肉动力学：开口利落（快 Attack），闭口柔和（慢 Release），静音停顿干脆收拢
    // lipSpeed 只调肌肉响应柔和度，不再拖慢时间轴导致音画脱节
    const lipSpeed = clamp(this.settings.lipSpeed ?? 0.75, 0.3, 1.5);
    const dt = Math.max(0.001, dtSec);
    const kOpenUp = 13 + 15 * lipSpeed;
    const kOpenDown = isSilenceRelease ? 14 + 10 * lipSpeed : 8 + 10 * lipSpeed;
    const kShape = 7 + 10 * lipSpeed;

    const s = this.shape;
    const aOpen = 1 - Math.exp(-(cue ? 62 : tOpen >= s.open ? kOpenUp : kOpenDown) * dt);
    const aShape = 1 - Math.exp(-(cue ? 55 : kShape) * dt);
    const aEnergy = 1 - Math.exp(-10 * dt);

    s.open += (tOpen - s.open) * aOpen;
    s.form += (tForm - s.form) * aShape;
    s.funnel += (tFunnel - s.funnel) * aShape;
    s.pucker += (tPucker - s.pucker) * aShape;
    this.speechEnergy += (targetEnergy - this.speechEnergy) * aEnergy;

    out.open = s.open;
    out.form = s.form;
    out.funnel = s.funnel;
    out.pucker = s.pucker;
    out.energy = this.speechEnergy;
    if (expressive || s.lipPress !== undefined) {
      blendConsonant(s, cue, dt);
      out.lowerBite = expressive ? s.lowerBite : 0;
      out.tongueUp = expressive ? s.tongueUp : 0;
      out.lipPress = expressive ? s.lipPress : 0;
    }
    return true;
  }

  private emit(patch: Partial<SpeechUiState> = {}): void {
    this.snapshot = { ...this.snapshot, ...patch, settings: { ...this.settings } };
    for (const listener of this.listeners) listener();
  }

  private readonly refreshVoices = (): void => {
    const voices = (window.speechSynthesis.getVoices() ?? []).map(v => ({
      voiceURI: v.voiceURI,
      label: `${v.name} (${v.lang})`,
      lang: v.lang,
      local: v.localService !== false,
    }));
    this.emit({ voices });
  };

  private pickVoice(lang: string) {
    const voices = window.speechSynthesis.getVoices() ?? [];
    const wanted = this.settings.voiceURI;
    const exact = wanted && voices.find(v => v.voiceURI === wanted);
    if (exact) return exact;
    const matches = (voice: SpeechSynthesisVoice) => voice.lang.toLowerCase().startsWith(lang.slice(0, 2));
    return voices.find(v => v.localService && matches(v)) ?? voices.find(matches);
  }

  private async speakBrowser(text: string, token: number): Promise<void> {
    if (!this.snapshot.browserAvailable) throw new SpeechError('unsupported', 'speechSynthesis unavailable');

    const chunks = splitChunks(text);
    const rate = this.settings.rate;
    let pace = 1;
    let hadBoundary = false;

    // 首句准备好就启动朗读，停止后不再解析后续文本。
    const next = async (): Promise<void> => {
      const chunk = chunks.next();
      if (chunk.done) return this.finish();
      const piece = chunk.value;
      const timeline = await buildVisemeTimeline(piece, rate, true);
      if (token !== this.token) return;

      this.timeline = hadBoundary ? timeline : scaleTimeline(timeline, pace);
      this.shiftMs = 0;
      hadBoundary = false;

      const synth = window.speechSynthesis;
      const utter = new SpeechSynthesisUtterance(piece);
      const lang = detectLang(piece);
      const voice = this.pickVoice(lang);
      if (voice) utter.voice = voice;
      utter.lang = voice?.lang ?? lang;
      utter.rate = clamp(this.settings.rate, 0.5, 2);
      utter.pitch = clamp(this.settings.pitch, 0.5, 2);
      utter.volume = 1;

      // 每句独立拥有事件和计时器，跳到下一句后不再响应迟到的回调。
      const current = () => token === this.token && this.cancelBrowserChunk === cancel;
      const start = () => {
        if (!current() || this.speaking) return;
        window.clearTimeout(startTimer);
        this.startedAt = performance.now();
        this.speaking = true;
        if (this.snapshot.status !== 'speaking') this.emit({ status: 'speaking', error: null });
      };
      const advance = () => {
        if (!current()) return;
        cancel();
        this.endAt = performance.now();
        const actualMs = this.endAt - this.startedAt;
        if (this.speaking && !hadBoundary && timeline.totalMs > 0 && actualMs > 200) {
          pace = clamp(actualMs / timeline.totalMs, 0.6, 2);
        }
        this.speaking = false;
        void next().catch(fail);
      };
      const fail = (err: unknown) => {
        if (token === this.token) this.finish(toSpeechError(err));
      };

      utter.onstart = start;
      utter.onend = advance;
      utter.onboundary = e => {
        if (!current() || typeof e.charIndex !== 'number') return;
        start();
        if (!current() || !this.timeline) return;
        hadBoundary = true;
        const seg = findSegmentByChar(this.timeline, e.charIndex);
        if (seg) this.shiftMs = performance.now() - this.startedAt - seg.startMs;
      };
      utter.onerror = e => {
        if (!current()) return;
        if (e.error === 'canceled' || e.error === 'interrupted') this.finish();
        else this.finish({ code: 'unknown', message: `speechSynthesis: ${e.error}` });
      };

      // 网络音色可能不触发 start/end。正在排队时最多延长三轮启动窗口。
      let retries = 0;
      const checkStart = () => {
        if (!current() || this.speaking) return;
        if (synth.speaking) return start();
        if (synth.pending && retries++ < MAX_START_RETRIES) startTimer = window.setTimeout(checkStart, START_TIMEOUT_MS);
        else this.finish({ code: 'timeout', message: 'speech start timeout' });
      };
      let startTimer = window.setTimeout(checkStart, START_TIMEOUT_MS);
      let quietMs = 0;
      const poll = window.setInterval(() => {
        if (!current()) return;
        if (synth.speaking) start();
        if (!this.speaking) return;
        quietMs = synth.speaking || synth.pending ? 0 : quietMs + POLL_MS;
        if (quietMs >= QUIET_END_MS) advance();
      }, POLL_MS);
      // 等上次 cancel 生效后再提交新句。
      const submit = window.setTimeout(() => {
        if (!current()) return;
        try {
          synth.speak(utter);
        } catch (error) {
          fail(error);
        }
      }, 30);
      const cancel = () => {
        window.clearTimeout(submit);
        window.clearTimeout(startTimer);
        window.clearInterval(poll);
        this.cancelBrowserChunk = undefined;
      };
      this.cancelBrowserChunk = cancel;
    };
    await next();
  }

  private async speakCloud(text: string, token: number): Promise<void> {
    const { cloudBaseUrl, cloudApiKey, cloudModel, cloudVoice, rate } = this.settings;
    const endpoint = speechEndpoint(cloudBaseUrl);
    const key = cloudApiKey.trim();
    if (!endpoint) throw new SpeechError('config', 'missing endpoint');
    if (!key) throw new SpeechError('config', 'missing API key');

    // 在首个 await 之前（仍处于用户点击/按键同步手势栈内）创建并预解锁 AudioContext，
    // 并立即挂到 this.ctx，确保 Safari/iOS 不因手势过期而永久挂起，且后续任意异常都不会泄漏上下文。
    const host = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext };
    const Ctor = this.options.audioContextCtor ?? host.AudioContext ?? host.webkitAudioContext;
    if (!Ctor) throw new SpeechError('unsupported', 'AudioContext unavailable');

    const ctx = new Ctor();
    this.ctx = ctx;

    let initialResume: Promise<void> | undefined;
    if (ctx.state !== 'running') {
      initialResume = safeResumeAudioContext(ctx).finally(() => { initialResume = undefined; });
    }

    const controller = new AbortController();
    this.cloudAbortController = controller;
    const { signal } = controller;
    const stale = () => token !== this.token || signal.aborted;
    let timedOut = false;
    const timeout = globalThis.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.options.cloudTimeoutMs ?? CLOUD_REQUEST_TIMEOUT_MS);
    const clearRequestTimer = () => globalThis.clearTimeout(timeout);
    signal.addEventListener('abort', clearRequestTimer, { once: true });

    const requestInit: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: cloudModel.trim() || 'tts-1',
        voice: cloudVoice.trim() || 'alloy',
        input: text,
        response_format: 'mp3',
        speed: clamp(rate, 0.25, 4),
      }),
      signal,
    };
    let buffer: ArrayBuffer;
    try {
      const res = await (this.options.fetchImpl
        ? this.options.fetchImpl(endpoint, requestInit)
        : globalThis.fetch(endpoint, requestInit));

      if (stale() || !res.ok) {
        // An error response can echo the private text or provider credential.
        void res.body?.cancel?.().catch(() => undefined);
        const code = res.status === 401 || res.status === 403 ? 'auth' : 'network';
        throw new SpeechError(code, `HTTP ${res.status}`);
      }

      buffer = await res.arrayBuffer();
    } catch (err) {
      if (token !== this.token) return;
      if (timedOut) throw new SpeechError('timeout', 'cloud TTS request timed out');
      if (signal.aborted) return;
      if (err instanceof SpeechError) throw err;
      throw new SpeechError('network', 'Speech request failed');
    } finally {
      signal.removeEventListener('abort', clearRequestTimer);
      if (!signal.aborted) clearRequestTimer();
    }

    if (timedOut) {
      if (token !== this.token) return;
      throw new SpeechError('timeout', 'cloud TTS request timed out');
    }
    if (stale()) return;

    // 解码和口型解析彼此独立。中文词典首次加载可与音频解码重叠。
    let decoded: AudioBuffer;
    let baseTimeline: VisemeTimeline;
    try {
      [decoded, baseTimeline] = await Promise.all([
        ctx.decodeAudioData(buffer), buildVisemeTimeline(text, rate, true),
      ]);
    } catch (err) {
      if (stale()) return;
      const msg = err instanceof Error && err.message ? err.message : 'failed to decode cloud audio';
      throw new SpeechError('unknown', msg);
    }
    if (stale()) return;

    const analysis = analyzeAudioBuffer(decoded, 10);

    if (ctx.state !== 'running') {
      const timeoutMs = this.options.audioResumeTimeoutMs ?? AUDIO_RESUME_TIMEOUT_MS;
      await waitWithTimeoutOrAbort(initialResume ?? safeResumeAudioContext(ctx), timeoutMs, signal);
    }
    if (stale()) return;

    if (ctx.state !== 'running') {
      throw new SpeechError('timeout', 'AudioContext remained suspended (autoplay blocked)');
    }

    this.cloudAbortController = null;

    this.audioAnalysis = analysis;
    this.timeline =
      analysis.islands.length > 0
        ? alignTimelineToAudio(baseTimeline, analysis)
        : baseTimeline.totalMs > 0
          ? scaleTimeline(baseTimeline, analysis.durationMs / baseTimeline.totalMs)
          : baseTimeline;
    this.shiftMs = 0;

    const source = ctx.createBufferSource();
    source.buffer = decoded;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.45;
    source.connect(analyser);
    analyser.connect(ctx.destination);

    this.source = source;
    this.analyser = analyser;
    this.freqDb = new Float32Array(analyser.frequencyBinCount);

    source.onended = () => {
      if (token !== this.token) return;
      this.finish();
    };

    this.audioStartCtxTime = ctx.currentTime;
    source.start(this.audioStartCtxTime);
    this.startedAt = performance.now();
    this.speaking = true;
    this.emit({ status: 'speaking', error: null });
  }

  private readFormantCues() {
    if (!this.analyser || !this.freqDb || !this.ctx) {
      return { sibilance: 0, formBias: 0, roundBias: 0, confidence: 0 };
    }
    this.analyser.getFloatFrequencyData(this.freqDb);
    return extractLiveFormantCues(this.freqDb, this.ctx.sampleRate);
  }

  private finish(error: SpeechErrorInfo | null = null): void {
    this.token += 1;
    this.teardownPlayback();
    this.endAt = performance.now();
    if (error || this.snapshot.status !== 'idle') this.emit({ status: error ? 'error' : 'idle', error });
  }

  private teardownPlayback(): void {
    this.cancelBrowserChunk?.();
    this.cloudAbortController?.abort();
    this.cloudAbortController = null;

    if (this.snapshot.browserAvailable) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // 忽略
      }
    }

    if (this.source) {
      try {
        this.source.onended = null;
        this.source.stop();
      } catch {
        // 尚未 start 时 stop() 会抛错，忽略
      }
      this.source = null;
    }
    this.analyser = null;
    this.freqDb = null;
    this.audioAnalysis = null;
    this.audioStartCtxTime = 0;

    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      if (ctx.state !== 'closed') {
        try {
          void Promise.resolve(ctx.close()).catch(() => undefined);
        } catch {
          // 忽略
        }
      }
    }

    this.speaking = false;
    this.speechEnergy = 0;
  }
}

let instance: SpeechEngine | null = null;

export function getSpeechEngine(): SpeechEngine {
  if (!instance) instance = new SpeechEngine();
  return instance;
}
