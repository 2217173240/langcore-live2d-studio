/**
 * 文本 → AIUEO 口型时间轴
 *
 * 浏览器内置 TTS（Web Speech API）拿不到音频流，无法做音量分析，
 * 因此口型由文本推导：中文走拼音（动态加载 pinyin-pro）、日文走假名行、
 * 英文按元音组切分音节，数字按中文读法兜底。
 *
 * 云端 TTS 能拿到真实音频，此时时间轴会按实际时长缩放，并叠加音量包络。
 */

import { VOWEL_PRESETS, type VowelPreset } from '../types/live2d.ts';

export type Viseme = VowelPreset['id'];
export interface MouthShape {
  open: number;
  form: number;
  funnel: number;
  pucker: number;
  energy?: number;
  lowerBite?: number;
  tongueUp?: number;
  lipPress?: number;
}

/** 手动口型、朗读和外部语音共用同一套控制值。 */
export const VISEME_SHAPES = Object.fromEntries(VOWEL_PRESETS.map(({ id, params }) => [id, {
  open: params.ParamMouthOpenY ?? 0,
  form: params.ParamMouthForm ?? 0,
  funnel: params.ParamMouthFunnel ?? 0,
  pucker: params.ParamMouthPucker ?? 0,
}])) as Record<Viseme, Readonly<MouthShape>>;

const CONSONANTS = {
  MBP:  { open: 0, form: 0, funnel: 0, pucker: 0, lipPress: 1 },
  FV:   { open: 0.18, form: 0.12, funnel: 0, pucker: 0, lowerBite: 1 },
  SZ:   { open: 0.16, form: 0.56, funnel: 0, pucker: 0, lowerBite: 0.5 },
  L:    { open: 0.34, form: 0.25, funnel: 0, pucker: 0, tongueUp: 1 },
  CHSH: { open: 0.25, form: 0.02, funnel: 0.37, pucker: 0.12 },
} satisfies Record<string, MouthShape>;

type Consonant = keyof typeof CONSONANTS;
export interface ConsonantCue {
  id: Consonant;
  startMs: number;
  durMs: number;
}

export interface VisemeSegment {
  viseme: Viseme;
  /** 相对整段语音起点的开始时间（毫秒） */
  startMs: number;
  durMs: number;
  /** 该音节对应的字符索引（UTF-16），用于 boundary 事件重新对齐 */
  charIndex: number;
}

export interface VisemeTimeline {
  segments: VisemeSegment[];
  /** 辅音叠在原时间轴上，不改变元音、停顿或浏览器 boundary 的时间。 */
  consonants?: ConsonantCue[];
  totalMs: number;
}

type PinyinFn = (text: string, options?: Record<string, unknown>) => string[];

let pinyinLoader: Promise<PinyinFn | null> | null = null;

function loadPinyin(): Promise<PinyinFn | null> {
  if (!pinyinLoader) {
    pinyinLoader = import('pinyin-pro')
      .then((mod) => (typeof mod.pinyin === 'function' ? (mod.pinyin as PinyinFn) : null))
      .catch(() => null);
  }
  return pinyinLoader;
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const KANA_RE = /[\u3041-\u309f\u30a0-\u30ff]/;
const LATIN_RE = /[A-Za-z]/;
const DIGIT_RE = /[0-9]/;

const PAUSE_LONG = '。！？.!?;；:：…—';
const PAUSE_SHORT = '，、,';

const INITIAL = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcswy])/;
const CLOSURE = { full: 1, light: 0.55, none: 0 };

function consonantFor(initial: string): Consonant | undefined {
  if (/^(zh|ch|sh|[しちじぢ])/.test(initial)) return 'CHSH';
  if (/^[mbpばびぶべぼぱぴぷぺぽまみむめも]/.test(initial)) return 'MBP';
  if (/^[fvふゔ]/.test(initial)) return 'FV';
  if (/^[szさすせそざずぜぞ]/.test(initial)) return 'SZ';
  if (/^[lらりるれろ]/.test(initial)) return 'L';
}

// や行、わ行没有完整五段，按发音列出，避免把「ゆ」映射为 I、「を」映射为 I。
const KANA_GROUPS: [Viseme, string][] = [
  ['A', 'あかがさざただなはばぱまやらわぁ'],
  ['I', 'いきぎしじちぢにひびぴみりぃ'],
  ['U', 'うくぐすずつづぬふぶぷむゆるぅ'],
  ['E', 'えけげせぜてでねへべぺめれぇ'],
  ['O', 'おこごそぞとどのほぼぽもよろをぉ'],
];

const SMALL_GLIDE: Viseme[][] = [
  ['I', 'A'],
  ['I', 'U'],
  ['I', 'O'],
];

const DIGIT_VISEMES: Viseme[][] = [
  ['I'], ['I'], ['E'], ['A'], ['I'], ['U'], ['I', 'U'], ['I'], ['A'], ['I', 'O', 'U'],
];

// 只列出和逐字母读法不同的组合。
const LATIN_DIGRAPHS: Record<string, Viseme[]> = {
  ee: ['I'], ea: ['I'], oo: ['U'], au: ['O'],
};

interface SyllableShape {
  visemes: Viseme[];
  consonant?: Consonant;
  /** 每个元音占比（与 visemes 等长，和为 1；缺省时均分） */
  weights?: number[];
  /** 双唇闭锁类型：b/p/m 为 full，f 为 light，其余声母连读不强行闭死 */
  bilabial?: 'full' | 'light' | 'none';
}

class TimelineBuilder {
  public readonly segments: VisemeSegment[] = [];
  public readonly consonants?: ConsonantCue[];
  public t = 0;

  constructor(expressive: boolean) {
    if (expressive) this.consonants = [];
  }

  public push(viseme: Viseme, durMs: number, charIndex: number): void {
    if (durMs <= 0) return;
    const last = this.segments[this.segments.length - 1];
    if (last && last.viseme === viseme && Math.abs(last.startMs + last.durMs - this.t) < 0.5) {
      last.durMs += durMs;
    } else {
      this.segments.push({ viseme, startMs: this.t, durMs, charIndex });
    }
    this.t += durMs;
  }

  public extendLast(durMs: number): void {
    const last = this.segments[this.segments.length - 1];
    if (!last || last.viseme === 'REST' || durMs <= 0) return;
    last.durMs += durMs;
    this.t += durMs;
  }
}

function emitSyllable(
  b: TimelineBuilder,
  s: SyllableShape,
  charIndex: number,
  totalMs: number,
  closureMs: number
): void {
  const n = s.visemes.length;
  const leadRest = closureMs * (s.bilabial ? CLOSURE[s.bilabial] : 0.45);
  if (s.consonant && b.consonants) {
    b.consonants.push({ id: s.consonant, startMs: b.t, durMs: Math.min(90, totalMs * 0.38) });
  }

  const body = Math.max(45, totalMs - leadRest);
  if (leadRest > 2) {
    b.push('REST', leadRest, charIndex);
  }
  for (let i = 0; i < n; i++) {
    b.push(s.visemes[i], body * (s.weights?.[i] ?? 1 / n), charIndex);
  }
}

// 每个复韵母最多两个主元音，权重之和为 1。
const FINALS: Record<string, SyllableShape> = {
  ai: { visemes: ['A', 'I'], weights: [0.68, 0.32] },
  ei: { visemes: ['E', 'I'], weights: [0.68, 0.32] },
  ao: { visemes: ['A', 'O'], weights: [0.62, 0.38] },
  ou: { visemes: ['O', 'U'], weights: [0.64, 0.36] },
  ia: { visemes: ['I', 'A'], weights: [0.30, 0.70] },
  ie: { visemes: ['I', 'E'], weights: [0.30, 0.70] },
  iao: { visemes: ['A', 'O'], weights: [0.58, 0.42] },
  iu: { visemes: ['I', 'U'], weights: [0.32, 0.68] },
  io: { visemes: ['O', 'U'], weights: [0.72, 0.28] },
  ua: { visemes: ['U', 'A'], weights: [0.32, 0.68] },
  uo: { visemes: ['U', 'O'], weights: [0.30, 0.70] },
  ui: { visemes: ['U', 'I'], weights: [0.34, 0.66] },
  uai: { visemes: ['U', 'A'], weights: [0.34, 0.66] },
  ue: { visemes: ['U', 'E'], weights: [0.32, 0.68] },
  yuan: { visemes: ['U', 'A'], weights: [0.34, 0.66] },
};

function pinyinToVisemes(syllable: string): SyllableShape {
  const raw = syllable.toLowerCase().replace(/ü/g, 'v').replace(/[^a-z]/g, '');
  const initial = INITIAL.exec(raw)?.[0] ?? '';
  let final = raw.slice(initial.length);
  const bilabial = /^[bpm]$/.test(initial) ? 'full' : initial === 'f' ? 'light' : 'none';

  if (/^(zh|ch|sh|[rzcs])$/.test(initial) && final === 'i') final = 'e';
  if (initial === 'y' && !/^(i|in|ing|u|ue|un|uan)$/.test(final)) final = 'i' + final;
  if (initial === 'w' && final !== 'u') final = 'u' + final;
  const core = raw === 'yuan' ? raw : final.replace(/[ngr]+$/, '').replace(/v/g, 'u');
  const weighted = FINALS[core === 'iou' ? 'iu' : core === 'uei' ? 'ui' : core];
  const consonant = consonantFor(initial === 'c' ? 's' : initial);
  return { ...(weighted ?? { visemes: uniqueVowels(core).slice(0, 2) }), bilabial, consonant };
}

function fallbackVisemes(ch: string): SyllableShape {
  const vowel = 'AIUEO'[(ch.codePointAt(0) ?? 0) % 5] as Viseme;
  return { visemes: [vowel] };
}

function safePinyin(fn: PinyinFn, ch: string): string | null {
  try {
    const r = fn(ch, { toneType: 'none', type: 'array' });
    const s = Array.isArray(r) && r.length > 0 ? r[0] : null;
    return typeof s === 'string' && /[a-z]/i.test(s) ? s : null;
  } catch {
    return null;
  }
}

function toHiragana(ch: string): string {
  const code = ch.charCodeAt(0);
  if (code >= 0x30a1 && code <= 0x30f6) return String.fromCharCode(code - 0x60);
  return ch;
}

function emitKana(b: TimelineBuilder, ch: string, charIndex: number, rate: number): void {
  const hira = toHiragana(ch);
  if (hira === 'ー') {
    b.extendLast(120 / rate);
    return;
  }
  if (hira === 'ん' || hira === 'っ') {
    b.push('REST', 90 / rate, charIndex);
    return;
  }
  const glide = 'ゃゅょ'.indexOf(hira);
  if (glide >= 0) {
    emitSyllable(b, { visemes: SMALL_GLIDE[glide] }, charIndex, 150 / rate, 20 / rate);
    return;
  }
  for (const [vowel, kana] of KANA_GROUPS) {
    if (kana.includes(hira)) {
      emitSyllable(b, { visemes: [vowel], consonant: consonantFor(hira) }, charIndex, 170 / rate, 30 / rate);
      return;
    }
  }
  b.push('REST', 60 / rate, charIndex);
}

function isVowelLetter(c: string, indexInWord: number): boolean {
  return 'aeiou'.includes(c) || (c === 'y' && indexInWord > 0);
}

function uniqueVowels(group: string): Viseme[] {
  const out: Viseme[] = [];
  for (const letter of group.toUpperCase()) {
    const v = letter === 'Y' ? 'I' : letter as Viseme;
    if ('AEIOU'.includes(v) && v !== out.at(-1)) out.push(v);
  }
  return out.length ? out : ['E'];
}

function emitLatinWord(
  b: TimelineBuilder,
  word: string,
  startIndex: number,
  rate: number
): void {
  const w = word.toLowerCase();
  const units: Array<{ cons: string; vowel: string }> = [];
  let i = 0;
  while (i < w.length) {
    const start = i;
    while (i < w.length && !isVowelLetter(w[i], i)) i++;
    const boundary = i;
    while (i < w.length && isVowelLetter(w[i], i)) i++;
    units.push({ cons: w.slice(start, boundary), vowel: w.slice(boundary, i) });
  }
  if (units.length === 0) return;

  const stride = Math.max(1, Math.floor(w.length / units.length));
  units.forEach((u, k) => {
    const idx = startIndex + Math.min(w.length - 1, k * stride);
    const visemes = LATIN_DIGRAPHS[u.vowel] ?? uniqueVowels(u.vowel);
    const total =
      ((u.cons ? 55 : 0) + (u.vowel ? 110 * Math.max(1, visemes.length) : 60)) / rate;
    const consonant = consonantFor(u.cons);
    emitSyllable(b, { visemes, consonant }, idx, total, u.cons ? 50 / rate : 10 / rate);
  });
  b.push('REST', 30 / rate, startIndex + w.length - 1);
}

/**
 * 把一段文本推导成口型时间轴。
 * `rate` 与 TTS 语速一致（1 = 正常语速），时长按其倒数缩放。
 */
export async function buildVisemeTimeline(text: string, rate = 1, expressive = false): Promise<VisemeTimeline> {
  const safeRate = Number.isFinite(rate) ? Math.min(2.5, Math.max(0.5, rate)) : 1;
  // 含假名即视为日文：此时汉字不查拼音（否则「語」会被读成中文 yu），改用兜底口型
  const isJapanese = KANA_RE.test(text);
  const pinyin = !isJapanese && CJK_RE.test(text) ? await loadPinyin() : null;
  const syllables = new Map<string, SyllableShape>();
  const b = new TimelineBuilder(expressive);

  let utf16 = 0;
  let latinBuf = '';
  let latinStart = 0;

  const flushLatin = (): void => {
    if (!latinBuf) return;
    emitLatinWord(b, latinBuf, latinStart, safeRate);
    latinBuf = '';
  };

  for (const ch of text) {
    const idx = utf16;
    utf16 += ch.length;

    if (LATIN_RE.test(ch)) {
      if (!latinBuf) latinStart = idx;
      latinBuf += ch;
      continue;
    }
    flushLatin();

    if (CJK_RE.test(ch)) {
      let shape = syllables.get(ch);
      if (!shape) {
        const syllable = pinyin ? safePinyin(pinyin, ch) : null;
        shape = syllable ? pinyinToVisemes(syllable) : fallbackVisemes(ch);
        syllables.set(ch, shape);
      }
      emitSyllable(b, shape, idx, (isJapanese ? 170 : 200) / safeRate, (isJapanese ? 30 : 40) / safeRate);
    } else if (KANA_RE.test(ch)) {
      emitKana(b, ch, idx, safeRate);
    } else if (DIGIT_RE.test(ch)) {
      emitSyllable(b, { visemes: DIGIT_VISEMES[Number(ch)] }, idx, 200 / safeRate, 40 / safeRate);
    } else if (ch === '\n') {
      b.push('REST', 320 / safeRate, idx);
    } else if (PAUSE_LONG.includes(ch)) {
      b.push('REST', 300 / safeRate, idx);
    } else if (PAUSE_SHORT.includes(ch)) {
      b.push('REST', 140 / safeRate, idx);
    }
  }
  flushLatin();

  const timeline: VisemeTimeline = { segments: b.segments, totalMs: b.t };
  if (b.consonants?.length) timeline.consonants = b.consonants;
  return timeline;
}

export function scaleTimeline(tl: VisemeTimeline, factor: number): VisemeTimeline {
  if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 0.01) return tl;
  const scaled: VisemeTimeline = {
    totalMs: tl.totalMs * factor,
    segments: tl.segments.map((s) => ({
      ...s,
      startMs: s.startMs * factor,
      durMs: s.durMs * factor,
    })),
  };
  if (tl.consonants) {
    scaled.consonants = tl.consonants.map(s => ({ id: s.id, startMs: s.startMs * factor, durMs: s.durMs * factor }));
  }
  return scaled;
}

export function concatTimelines(list: VisemeTimeline[]): VisemeTimeline {
  const segments: VisemeSegment[] = [];
  const consonants: ConsonantCue[] = [];
  let offset = 0;
  for (const tl of list) {
    for (const s of tl.segments) {
      segments.push({ ...s, startMs: s.startMs + offset });
    }
    for (const c of tl.consonants ?? []) consonants.push({ ...c, startMs: c.startMs + offset });
    offset += tl.totalMs;
  }
  return consonants.length ? { segments, consonants, totalMs: offset } : { segments, totalMs: offset };
}

/** 给定播放进度（毫秒），返回当前应处的口型段 */
function byTime<T extends { startMs: number }>(segs: T[], ms: number): T | null {
  if (segs.length === 0) return null;
  let lo = 0;
  let hi = segs.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].startMs <= ms) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? segs[ans] : segs[0];
}

export function findSegmentAt(tl: VisemeTimeline, ms: number): VisemeSegment | null {
  return byTime(tl.segments, ms);
}

export function consonantAt(tl: VisemeTimeline, ms: number): Readonly<MouthShape> | undefined {
  const cue = tl.consonants && byTime(tl.consonants, ms);
  if (cue && ms >= cue.startMs && ms < cue.startMs + cue.durMs) return CONSONANTS[cue.id];
}

/** 让短促辅音及时闭唇或抬舌。结束时平滑回到基准形状。 */
export function blendConsonant(shape: MouthShape, cue: Readonly<MouthShape> | undefined, dt: number): void {
  const decay = Math.exp(-62 * dt);
  for (const key of ARTICULATION_KEYS) {
    const target = cue?.[key] ?? 0;
    shape[key] = target + ((shape[key] ?? 0) - target) * decay;
  }
}
const ARTICULATION_KEYS = ['lowerBite', 'tongueUp', 'lipPress'] as const;

/** boundary 事件用：返回第一个 charIndex 不小于给定值的段（用于重新对齐时间轴） */
export function findSegmentByChar(tl: VisemeTimeline, charIndex: number): VisemeSegment | null {
  for (const s of tl.segments) {
    if (s.charIndex >= charIndex) return s;
  }
  return tl.segments.length > 0 ? tl.segments[tl.segments.length - 1] : null;
}
