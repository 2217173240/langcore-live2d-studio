/**
 * 文本 → AIUEO 口型时间轴
 *
 * 浏览器内置 TTS（Web Speech API）拿不到音频流，无法做音量分析，
 * 因此口型由文本推导：中文走拼音（动态加载 pinyin-pro）、日文走假名行、
 * 英文按元音组切分音节，数字按中文读法兜底。
 *
 * 云端 TTS 能拿到真实音频，此时时间轴会按实际时长缩放，并叠加音量包络。
 */

import { VOWEL_PRESETS, type VowelPreset, type ParamValues } from '../types/live2d.ts';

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

/** Speech owns jaw and vowels, and only claims consonants when that track is active. */
export function writeMouth(p: Partial<ParamValues>, shape: MouthShape, consonants = true) {
  p.ParamMouthOpenY = shape.open;
  p.ParamMouthForm = shape.form;
  p.ParamMouthFunnel = shape.funnel;
  p.ParamMouthPucker = shape.pucker;
  if (consonants) {
    p.ParamLowerBite = shape.lowerBite ?? 0;
    p.ParamTongueUp = shape.tongueUp ?? 0;
    p.ParamLipPress = shape.lipPress ?? 0;
  }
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

type PinyinFn = typeof import('pinyin-pro').pinyin;
let pinyinLoader: Promise<PinyinFn | null> | undefined;

function loadPinyin() {
  return pinyinLoader ??= import('pinyin-pro')
    .then(mod => typeof mod.pinyin === 'function' ? mod.pinyin : null)
    .catch(() => null);
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const KANA_RE = /[\u3041-\u309f\u30a0-\u30ff]/;
const LATIN_RE = /[A-Za-z]/;
const DIGIT_RE = /[0-9]/;

const PAUSE_LONG = '。！？.!?;；:：…—';
const PAUSE_SHORT = '，、,';

const INITIAL = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcswy])/;

function consonantFor(initial: string): Consonant | undefined {
  if (/^(zh|ch|sh|[しちじぢ])/.test(initial)) return 'CHSH';
  if (/^[mbpばびぶべぼぱぴぷぺぽまみむめも]/.test(initial)) return 'MBP';
  if (/^[fvふゔ]/.test(initial)) return 'FV';
  if (/^[szさすせそざずぜぞ]/.test(initial)) return 'SZ';
  if (/^[lらりるれろ]/.test(initial)) return 'L';
}

// や行、わ行只包含部分元音，按发音分组。
const KANA_GROUPS: [Viseme, string][] = [
  ['A', 'あかがさざただなはばぱまやらわぁ'],
  ['I', 'いきぎしじちぢにひびぴみりぃ'],
  ['U', 'うくぐすずつづぬふぶぷむゆるぅ'],
  ['E', 'えけげせぜてでねへべぺめれぇ'],
  ['O', 'おこごそぞとどのほぼぽもよろをぉ'],
];

const GLIDES: Record<string, string> = { ゃ: 'IA', ゅ: 'IU', ょ: 'IO' };
const DIGITS = ['I', 'I', 'E', 'A', 'I', 'U', 'IU', 'I', 'A', 'IO'];
const LATIN_DIGRAPHS: Record<string, string> = { ee: 'I', ea: 'I', oo: 'U', au: 'O' };

interface Syllable {
  vowels: string;
  consonant?: Consonant;
  firstPercent?: number;
  closure?: number;
}

class TimelineBuilder {
  readonly segments: VisemeSegment[] = [];
  readonly consonants?: ConsonantCue[];
  t = 0;

  constructor(expressive: boolean) {
    if (expressive) this.consonants = [];
  }

  push(viseme: Viseme, durMs: number, charIndex: number) {
    if (durMs <= 0) return;
    const last = this.segments.at(-1);
    if (last?.viseme === viseme && Math.abs(last.startMs + last.durMs - this.t) < 0.5) last.durMs += durMs;
    else this.segments.push({ viseme, startMs: this.t, durMs, charIndex });
    this.t += durMs;
  }

  syllable({ vowels, consonant, firstPercent, closure }: Syllable, idx: number, totalMs: number, closureMs: number) {
    if (consonant) this.consonants?.push({ id: consonant, startMs: this.t, durMs: Math.min(90, totalMs * 0.38) });
    const lead = closureMs * (closure ?? 0.45);
    if (lead > 2) this.push('REST', lead, idx);
    const body = Math.max(45, totalMs - lead);
    for (let i = 0; i < vowels.length; i++) {
      const share = firstPercent ? (i === 0 ? firstPercent : 100 - firstPercent) / 100 : 1 / vowels.length;
      this.push(vowels[i] as Viseme, body * share, idx);
    }
  }
}

// 一对主元音，加上第一个元音所占的时长百分比。
const FINALS: Record<string, [vowels: string, firstPercent: number]> = {
  ai: ['AI', 68],
  ei: ['EI', 68],
  ao: ['AO', 62],
  ou: ['OU', 64],
  ia: ['IA', 30],
  ie: ['IE', 30],
  iao: ['AO', 58],
  iu: ['IU', 32],
  io: ['OU', 72],
  ua: ['UA', 32],
  uo: ['UO', 30],
  ui: ['UI', 34],
  uai: ['UA', 34],
  ue: ['UE', 32],
  yuan: ['UA', 34],
};

function pinyinToVisemes(syllable: string): Syllable {
  const raw = syllable.toLowerCase().replace(/ü/g, 'v').replace(/[^a-z]/g, '');
  const initial = INITIAL.exec(raw)?.[0] ?? '';
  let final = raw.slice(initial.length);
  if (/^(zh|ch|sh|[rzcs])$/.test(initial) && final === 'i') final = 'e';
  if (initial === 'y' && !/^(i|in|ing|u|ue|un|uan)$/.test(final)) final = 'i' + final;
  if (initial === 'w' && final !== 'u') final = 'u' + final;
  const core = raw === 'yuan' ? raw : final.replace(/[ngr]+$/, '').replace(/v/g, 'u');
  const weighted = FINALS[core === 'iou' ? 'iu' : core === 'uei' ? 'ui' : core];
  const consonant = consonantFor(initial === 'c' ? 's' : initial);
  const closure = consonant === 'MBP' ? 1 : consonant === 'FV' ? 0.55 : 0;
  return { vowels: weighted?.[0] ?? uniqueVowels(core).slice(0, 2), firstPercent: weighted?.[1], closure, consonant };
}

function readSyllable(fn: PinyinFn | null, ch: string): Syllable {
  if (fn) {
    try {
      const result = fn(ch, { toneType: 'none', type: 'array' });
      if (Array.isArray(result) && typeof result[0] === 'string' && /[a-z]/i.test(result[0])) {
        return pinyinToVisemes(result[0]);
      }
    } catch {
      // 保留旧版无法查到读音时的字形映射。
    }
  }
  return { vowels: 'AIUEO'[ch.charCodeAt(0) % 5] };
}

function emitKana(b: TimelineBuilder, ch: string, idx: number, rate: number) {
  const code = ch.charCodeAt(0);
  const hira = code >= 0x30a1 && code <= 0x30f6 ? String.fromCharCode(code - 0x60) : ch;
  if (hira === 'ー') {
    const last = b.segments.at(-1);
    if (last && last.viseme !== 'REST') b.push(last.viseme, 120 / rate, idx);
    return;
  }
  if (hira === 'ん' || hira === 'っ') return b.push('REST', 90 / rate, idx);
  const glide = GLIDES[hira];
  if (glide) return b.syllable({ vowels: glide }, idx, 150 / rate, 20 / rate);
  for (const [vowels, kana] of KANA_GROUPS) {
    if (kana.includes(hira)) return b.syllable({ vowels, consonant: consonantFor(hira) }, idx, 170 / rate, 30 / rate);
  }
  b.push('REST', 60 / rate, idx);
}

function uniqueVowels(group: string): string {
  let result = '';
  for (const letter of group.toUpperCase()) {
    const vowel = letter === 'Y' ? 'I' : letter;
    if ('AEIOU'.includes(vowel) && !result.endsWith(vowel)) result += vowel;
  }
  return result || 'E';
}

function emitLatinWord(b: TimelineBuilder, word: string, start: number, rate: number) {
  // 词首 y 为辅音，其余 y 按元音处理。每个音节包含前导辅音和连续元音。
  const units = word.toLowerCase().replace(/^y/, 'Y').match(/[^aeiouy]*[aeiouy]+|[^aeiouy]+/g);
  if (!units) return;
  const stride = Math.max(1, Math.floor(word.length / units.length));
  units.forEach((unit, i) => {
    const group = unit.replace(/^[^aeiouy]+/, '');
    const startsWithConsonant = group.length < unit.length;
    const vowels = LATIN_DIGRAPHS[group] ?? uniqueVowels(group);
    const total = (startsWithConsonant ? 55 : 0) + (group ? 110 * vowels.length : 60);
    b.syllable({ vowels, consonant: consonantFor(unit) }, start + i * stride, total / rate,
      (startsWithConsonant ? 50 : 10) / rate);
  });
  b.push('REST', 30 / rate, start + word.length - 1);
}

export async function buildVisemeTimeline(text: string, rate = 1, expressive = false): Promise<VisemeTimeline> {
  rate = Number.isFinite(rate) ? Math.min(2.5, Math.max(0.5, rate)) : 1;
  const isJapanese = KANA_RE.test(text);
  const pinyin = !isJapanese && CJK_RE.test(text) ? await loadPinyin() : null;
  const syllables = new Map<string, Syllable>();
  const b = new TimelineBuilder(expressive);

  // 英文按词读入，其他文字按字处理。索引与浏览器 boundary 一样使用 UTF-16 单位。
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (LATIN_RE.test(ch)) {
      const start = i;
      while (i + 1 < text.length && LATIN_RE.test(text[i + 1])) i++;
      emitLatinWord(b, text.slice(start, i + 1), start, rate);
    } else if (CJK_RE.test(ch)) {
      let shape = syllables.get(ch);
      if (!shape) {
        shape = readSyllable(pinyin, ch);
        syllables.set(ch, shape);
      }
      b.syllable(shape, i, (isJapanese ? 170 : 200) / rate, (isJapanese ? 30 : 40) / rate);
    } else if (KANA_RE.test(ch)) emitKana(b, ch, i, rate);
    else if (DIGIT_RE.test(ch)) b.syllable({ vowels: DIGITS[Number(ch)] }, i, 200 / rate, 40 / rate);
    else if (ch === '\n') b.push('REST', 320 / rate, i);
    else if (PAUSE_LONG.includes(ch)) b.push('REST', 300 / rate, i);
    else if (PAUSE_SHORT.includes(ch)) b.push('REST', 140 / rate, i);
  }

  const timeline: VisemeTimeline = { segments: b.segments, totalMs: b.t };
  if (b.consonants?.length) timeline.consonants = b.consonants;
  return timeline;
}

export function scaleTimeline(tl: VisemeTimeline, factor: number): VisemeTimeline {
  if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 0.01) return tl;
  const scale = <T extends { startMs: number; durMs: number }>(s: T) =>
    ({ ...s, startMs: s.startMs * factor, durMs: s.durMs * factor });
  const scaled: VisemeTimeline = { totalMs: tl.totalMs * factor, segments: tl.segments.map(scale) };
  if (tl.consonants) scaled.consonants = tl.consonants.map(scale);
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
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].startMs <= ms) lo = mid + 1;
    else hi = mid;
  }
  return segs[Math.max(0, lo - 1)] ?? null;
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
  return tl.segments.at(-1) ?? null;
}
