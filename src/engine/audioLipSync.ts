/**
 * 云端 TTS / 真实音频波形驱动口型分析引擎（Pure WebAudio DSP）
 *
 * 1. 预播放整段波形分析（AudioBuffer → 10ms 帧包络 + 过零率 + 自适应噪声门限 + 语音岛 VAD）
 * 2. 文本音素时间轴 → 真实语音岛精确对齐（开头/句中换气/结尾静音 100% 闭嘴，不漂移）
 * 3. 实时 2048-pt FFT 语音频谱共振峰提取（识别齿擦音 s/sh/x/f 与低/中/高频元音倾向）
 */

import { clamp } from './numeric.ts';
import {
  blendConsonant, consonantAt, findSegmentAt, scaleTimeline, VISEME_SHAPES,
  type ConsonantCue, type MouthShape, type VisemeSegment, type VisemeTimeline,
} from './viseme.ts';

/** RMS of unsigned 8-bit Web Audio time-domain samples. */
export function rmsAmplitude(samples: Uint8Array) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const n = (samples[i] - 128) / 128;
    sum += n * n;
  }
  return Math.sqrt(sum / samples.length);
}

export interface SpeechIsland {
  startMs: number;
  endMs: number;
  peak: number;
}

export interface AudioLipAnalysis {
  durationMs: number;
  hopMs: number;
  /** 归一化响度包络 [0..1]（静音段严格归 0） */
  energy: Float32Array;
  /** 齿擦/气音比例 [0..1]（高值对应 s/sh/x/f 等清擦音，自动收小下巴开度） */
  sibilant: Float32Array;
  /** 经滞回平滑后的有声段标志（0/1） */
  voiced: Uint8Array;
  /** 真实发声区间（语音岛），已合并极短爆破音停顿、保留真实换气停顿 */
  islands: SpeechIsland[];
}

export interface AudioFrameSample {
  energy: number;
  sibilant: number;
  voiced: boolean;
}

export interface LiveFormantCues {
  /** 清擦音强度 [0..1] */
  sibilance: number;
  /** 嘴角展唇/收唇倾向 [-1..1]（正偏 I/E，负偏 O/U） */
  formBias: number;
  /** 圆唇倾向 [0..1]（偏 O/U） */
  roundBias: number;
  /** 频谱有效度 [0..1] */
  confidence: number;
}

/** 单声道直接读取原始数据，多声道才分配混音缓冲。 */
export function analyzeAudioBuffer(buffer: AudioBuffer, hopMs = 10): AudioLipAnalysis {
  const { sampleRate: sr, length: len, numberOfChannels } = buffer;
  const mono = numberOfChannels === 1 ? buffer.getChannelData(0) : new Float32Array(len);
  if (numberOfChannels === 2) {
    const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
    for (let i = 0; i < len; i++) mono[i] = (left[i] + right[i]) * 0.5;
  } else if (numberOfChannels > 2) {
    const gain = 1 / numberOfChannels;
    for (let c = 0; c < numberOfChannels; c++) {
      const ch = buffer.getChannelData(c);
      for (let i = 0; i < len; i++) mono[i] += ch[i] * gain;
    }
  }

  return analyzeMonoPcm(mono, sr, hopMs);
}

// 拼接录音的静音边界可以直接读取。仅在短窗口内找到连续 10ms 全零样本时
// 扩展低能量声母或韵尾，普通录音仍由其自身的噪声门限决定。
function extendToSilence(pcm: Float32Array, rate: number, ms: number, direction: -1 | 1) {
  const quiet = Math.ceil(rate * 0.01);
  const start = Math.round(ms * rate / 1000);
  const limit = start + direction * Math.round(rate * 0.09);
  let run = 0;
  for (let i = start; i >= 0 && i < pcm.length && i !== limit; i += direction) {
    run = pcm[i] === 0 ? run + 1 : 0;
    if (run >= quiet) {
      const edge = direction < 0 ? i + run : i - run + 1;
      return direction < 0 ? Math.min(ms, edge * 1000 / rate) : Math.max(ms, edge * 1000 / rate);
    }
  }
  return ms;
}

export function analyzeMonoPcm(mono: Float32Array, sr: number, hopMs = 10): AudioLipAnalysis {
  const len = mono.length;
  const durationMs = (len / sr) * 1000;
  const hopSamples = Math.max(1, Math.round((sr * hopMs) / 1000));
  const winSamples = Math.max(hopSamples, Math.round((sr * 25) / 1000));
  const frameCount = Math.max(1, Math.ceil(len / hopSamples));

  const rawRms = new Float32Array(frameCount);
  const rawZcr = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const center = f * hopSamples;
    const start = Math.max(0, center - (winSamples >> 1));
    const end = Math.min(len, start + winSamples);
    const count = Math.max(1, end - start);

    let sumSq = 0;
    let crossings = 0;
    let negative = Number(mono[start] < 0);
    for (let i = start; i < end; i++) {
      const s = mono[i];
      sumSq += s * s;
      const sign = Number(s < 0);
      crossings += negative ^ sign;
      negative = sign;
    }
    rawRms[f] = Math.sqrt(sumSq / count);
    // 过零率换算为近似频率（Hz）
    rawZcr[f] = (crossings / count) * (sr * 0.5);
  }

  // 同一次排序取两个分位数。随后原地把振幅和过零率换成响度与齿擦音权重。
  const sorted = rawRms.slice().sort();
  const floor = Math.max(0.004, sorted[Math.floor(0.12 * (frameCount - 1))] * 1.45);
  const span = Math.max(floor + 0.04, sorted[Math.floor(0.94 * (frameCount - 1))]) - floor;
  const energy = rawRms;
  const sibilant = rawZcr;
  const earlySound = new Uint8Array(frameCount);
  const quietFriction = Math.max(0.004, sorted[Math.floor(0.12 * (frameCount - 1))] * 2);
  for (let f = 0; f < frameCount; f++) {
    if (rawRms[f] >= quietFriction * (rawZcr[f] >= 4000 ? 1 : 2)) earlySound[f] = 1;
    const norm = clamp((rawRms[f] - floor) / span);
    energy[f] = norm > 0.015 ? Math.pow(norm, 0.76) : 0;
    sibilant[f] = energy[f] > 0.04 ? clamp((rawZcr[f] - 2600) / 3200) : 0;
  }

  const voiced = new Uint8Array(frameCount);
  const maxBridgeFrames = Math.round(95 / hopMs);
  let prev = energy[0];
  let active = false;
  let lastVoice = -1;
  for (let f = 0; f < frameCount; f++) {
    const e = energy[f];
    energy[f] = prev * 0.22 + e * 0.56 + (energy[f + 1] ?? e) * 0.22;
    prev = e;
    active = energy[f] >= (active ? 0.05 : 0.11);
    if (!active) continue;
    if (lastVoice >= 0 && f > lastVoice + 1 && f - lastVoice - 1 <= maxBridgeFrames) {
      voiced.fill(1, lastVoice + 1, f);
    } else if (f > lastVoice + 1) {
      // 高动态语音的弱起音可能早于主元音。仅回溯相邻短停顿内连续两个窗口的证据。
      let start = f;
      for (let k = f - 1; k > 0 && f - k <= maxBridgeFrames; k--) {
        if (earlySound[k] && earlySound[k - 1]) start = k - 1;
      }
      voiced.fill(1, start, f);
    }
    voiced[f] = 1;
    lastVoice = f;
  }

  // 过滤极短杂音点击 (< 40ms) 并提取语音岛
  const minIslandFrames = Math.max(2, Math.round(40 / hopMs));
  const islands: SpeechIsland[] = [];
  for (let f = 0; f < frameCount; f++) {
    if (!voiced[f]) continue;
    const start = f;
    let peak = 0;
    while (f < frameCount && voiced[f]) {
      peak = Math.max(peak, energy[f]);
      f++;
    }
    if (f - start < minIslandFrames) voiced.fill(0, start, f);
    else islands.push({
      startMs: extendToSilence(mono, sr, start * hopMs, -1),
      endMs: extendToSilence(mono, sr, Math.min(durationMs, f * hopMs), 1),
      peak,
    });
  }

  return { durationMs, hopMs, energy, sibilant, voiced, islands };
}

/** 在给定毫秒时刻对预分析包络做线性插值采样（支持提前量 Lookahead！） */
export function sampleAudioFrame(
  analysis: AudioLipAnalysis, ms: number,
  out: AudioFrameSample = { energy: 0, sibilant: 0, voiced: false }
): AudioFrameSample {
  const n = analysis.energy.length;
  if (n === 0 || ms < 0 || ms > analysis.durationMs) {
    out.energy = out.sibilant = 0;
    out.voiced = false;
    return out;
  }
  const f = ms / analysis.hopMs;
  const i0 = clamp(Math.floor(f), 0, n - 1);
  const i1 = clamp(i0 + 1, 0, n - 1);
  const frac = f - i0;
  out.energy = analysis.energy[i0] * (1 - frac) + analysis.energy[i1] * frac;
  out.sibilant = analysis.sibilant[i0] * (1 - frac) + analysis.sibilant[i1] * frac;
  out.voiced = analysis.voiced[i0] === 1 || analysis.voiced[i1] === 1;
  return out;
}

/**
 * 将文本推导出的口型时间轴对齐到真实音频的语音岛（VAD Islands）：
 * - 开头静音、句中换气、结尾静音严格填 REST（绝不在没声音时瞎张嘴）
 * - 子句数与语音岛数一致时，逐句一对一贴合真实起止时间
 * - 数量不一致时，按真实有声总时长等比映射，并自动绕开所有真实停顿
 */
export function alignTimelineToAudio(
  base: VisemeTimeline,
  analysis: AudioLipAnalysis
): VisemeTimeline {
  const { durationMs: totalMs, islands } = analysis;
  if (!base.segments.length || !islands.length || totalMs <= 0) return base;

  // 按长停顿切句，忽略子句首尾的空白。
  const trimmedClauses: VisemeSegment[][] = [];
  let clause: VisemeSegment[] = [];
  function closeClause() {
    while (clause.at(-1)?.viseme === 'REST') clause.pop();
    if (clause.length) trimmedClauses.push(clause);
    clause = [];
  }
  for (const seg of base.segments) {
    if (seg.viseme === 'REST' && seg.durMs >= 110) closeClause();
    else if (clause.length || seg.viseme !== 'REST') clause.push(seg);
  }
  closeClause();
  if (!trimmedClauses.length) return base;

  const out: VisemeSegment[] = [];
  const consonants: ConsonantCue[] = [];
  let nextCue = 0;
  // 同步映射辅音，删掉的句首停顿归入第一个有声帧。不能跨越真实换气间隙。
  function alignCues(sourceMs: number, destMs: number, lengthMs: number, scale: number, endMs: number) {
    const cues = base.consonants;
    if (!cues) return;
    while (nextCue < cues.length && cues[nextCue].startMs < sourceMs + lengthMs / scale - 1e-6) {
      const cue = cues[nextCue++];
      const startMs = destMs + Math.max(0, cue.startMs - sourceMs) * scale;
      // 双唇闭合主要发生在元音起音之前。不要让较慢的语速把它拖到元音中段。
      const durMs = Math.min(cue.durMs * scale, endMs - startMs, cue.id === 'MBP' ? 48 : 110);
      if (durMs > 0.5) consonants.push({ id: cue.id, startMs, durMs });
    }
  }
  const pushSeg = (viseme: VisemeSegment['viseme'], startMs: number, durMs: number, charIndex: number) => {
    if (durMs <= 0.5) return;
    const prev = out.at(-1);
    if (prev && prev.viseme === viseme && Math.abs(prev.startMs + prev.durMs - startMs) < 1) {
      prev.durMs += durMs;
    } else {
      out.push({ viseme, startMs, durMs, charIndex });
    }
  };

  let cursorMs = 0;
  function pauseUntil(end: number, charIndex: number) {
    if (end > cursorMs + 1) pushSeg('REST', cursorMs, end - cursorMs, charIndex);
    cursorMs = end;
  }

  if (trimmedClauses.length === islands.length) {
    // 精确子句 ↔ 语音岛 1:1 映射
    for (let k = 0; k < islands.length; k++) {
      const isl = islands[k];
      const cl = trimmedClauses[k];
      pauseUntil(isl.startMs, cl[0].charIndex);
      const clDur = cl.reduce((acc, s) => acc + s.durMs, 0);
      const islDur = Math.max(10, isl.endMs - isl.startMs);
      const scale = clDur > 0 ? islDur / clDur : 1;
      for (const s of cl) {
        const d = s.durMs * scale;
        alignCues(s.startMs, cursorMs, d, scale, isl.endMs);
        pushSeg(s.viseme, cursorMs, d, s.charIndex);
        cursorMs += d;
      }
      cursorMs = isl.endMs;
    }
  } else {
    // 子句数与音频停顿数不同：把全部口型按累积有声时间映射进各个真实语音岛，严格跳过静音间隙
    const flatSpeech = trimmedClauses.flat();
    const speechTotal = flatSpeech.reduce((acc, s) => acc + s.durMs, 0);
    const voicedTotal = islands.reduce((acc, isl) => acc + (isl.endMs - isl.startMs), 0);
    if (speechTotal <= 0 || voicedTotal <= 0) return base;

    // 预建累积有声时间 → 实际音频时间映射
    const scale = voicedTotal / speechTotal;
    let islIdx = 0;
    let islOffset = 0; // 当前语音岛已消耗毫秒数

    pauseUntil(islands[0].startMs, flatSpeech[0].charIndex);

    for (const seg of flatSpeech) {
      let rem = seg.durMs * scale;
      while (rem > 0.5 && islIdx < islands.length) {
        const isl = islands[islIdx];
        const avail = isl.endMs - isl.startMs - islOffset;
        if (avail <= 0.5) {
          islIdx++;
          islOffset = 0;
          if (islIdx < islands.length) {
            cursorMs = isl.endMs;
            pauseUntil(islands[islIdx].startMs, seg.charIndex);
          }
          continue;
        }
        const take = Math.min(rem, avail);
        const startAt = isl.startMs + islOffset;
        alignCues(seg.startMs + seg.durMs - rem / scale, startAt, take, scale, isl.endMs);
        pushSeg(seg.viseme, startAt, take, seg.charIndex);
        islOffset += take;
        cursorMs = startAt + take;
        rem -= take;
      }
    }
  }

  pauseUntil(totalMs, out.at(-1)?.charIndex ?? 0);

  return consonants.length ? { segments: out, consonants, totalMs } : { segments: out, totalMs };
}

/**
 * 实时 2048-pt FFT 频谱共振峰分析（近似 F1/F2 与清擦音能量比）：
 * 用于对云端 TTS 真实语音做轻度声学微调（如 s/sh/x/f 自动收口、低频圆润音微加强圆唇）。
 */
export function extractLiveFormantCues(
  freqDb: Float32Array,
  sampleRate: number
): LiveFormantCues {
  const binCount = freqDb.length;
  if (binCount === 0 || sampleRate <= 0) {
    return { sibilance: 0, formBias: 0, roundBias: 0, confidence: 0 };
  }
  const hzPerBin = (sampleRate * 0.5) / binCount;

  const bandPower = (loHz: number, hiHz: number): number => {
    const b0 = clamp(Math.floor(loHz / hzPerBin), 1, binCount - 1);
    const b1 = clamp(Math.ceil(hiHz / hzPerBin), b0, binCount - 1);
    let sum = 0;
    for (let i = b0; i <= b1; i++) {
      const db = freqDb[i];
      if (db > -95) {
        sum += Math.pow(10, db / 10);
      }
    }
    return sum / Math.max(1, b1 - b0 + 1);
  };

  const pLow = bandPower(220, 580);      // F1 低频（U / I / 鼻音）
  const pF1Hi = bandPower(580, 1150);    // F1 高频（A / O 开口共振）
  const pF2Mid = bandPower(1150, 2200);  // F2 中频（A / E）
  const pF2Hi = bandPower(2200, 3800);   // F2 高频（I / E 展唇）
  const pSib = bandPower(4200, 8200);    // 清擦音（s / sh / x / f）

  const vocalTotal = pLow + pF1Hi + pF2Mid + pF2Hi + 1e-10;
  const total = vocalTotal + pSib;
  // 总功率高于环境底噪时才输出有效声学倾向
  const totalDb = 10 * Math.log10(total + 1e-12);
  const confidence = clamp((totalDb + 64) / 26);
  if (confidence <= 0.02) {
    return { sibilance: 0, formBias: 0, roundBias: 0, confidence: 0 };
  }

  const sibilance = clamp((pSib / total) * 2.4);
  const hiRatio = (pF2Hi + pF2Mid * 0.45) / vocalTotal;
  const loRatio = (pLow + pF1Hi * 0.55) / vocalTotal;

  // 高频能量占优偏向展唇 (I/E)，低频集中偏向圆唇 (O/U)
  const formBias = clamp((hiRatio - loRatio) * 1.4, -1, 1);
  const roundBias = clamp((pLow / vocalTotal - 0.36) * 2.1);

  return { sibilance, formBias, roundBias, confidence };
}

/** Studio 与 Agent 共用一份已解码音频的时间轴和开合包络。播放时钟由调用方提供。 */
export function prepareRecordedMouth(
  base: VisemeTimeline, analysis: AudioLipAnalysis, input?: { analyser: AnalyserNode; sampleRate: number },
) {
  const { islands } = analysis;
  const timeline = islands.length
    ? alignTimelineToAudio(base, analysis)
    : base.totalMs ? scaleTimeline(base, analysis.durationMs / base.totalMs) : base;
  const spectrum = input && new Float32Array(input.analyser.frequencyBinCount);
  const look = { energy: 0, sibilant: 0, voiced: false };
  const live = { ...look };
  const target: MouthShape = { ...VISEME_SHAPES.REST };
  let index = 0;
  let preparedOpen = 0;

  function sample(shape: MouthShape, ms: number, dt: number, expressive: boolean, speed = 0.75) {
    // 预读用于准备唇形。下颌按真实有声区淡入和收尾，不在后一个字开始前张嘴。
    while (index < islands.length && islands[index].endMs <= ms) index++;
    while (index > 0 && islands[index - 1].endMs > ms) index--;
    const island = islands[index];
    const edge = island ? clamp(Math.min((ms - island.startMs) / 34, (island.endMs - ms - 18) / 30)) : 0;
    const ahead = ms + 42;
    sampleAudioFrame(analysis, ahead, look);
    sampleAudioFrame(analysis, ms, live);
    const energy = Math.max(look.energy, live.energy * 0.85);
    const quiet = !look.voiced && !live.voiced && energy < 0.055;
    const cue = expressive && !quiet ? consonantAt(timeline, ahead) : undefined;
    const vowel = quiet ? 'REST' : findSegmentAt(timeline, ahead)?.viseme ?? 'REST';
    const mouth = cue ?? VISEME_SHAPES[vowel];
    let { open, form, funnel, pucker } = mouth;
    let sibilant = look.sibilant;
    if (!quiet && input && spectrum) {
      input.analyser.getFloatFrequencyData(spectrum);
      const tone = extractLiveFormantCues(spectrum, input.sampleRate);
      sibilant = Math.max(sibilant, tone.sibilance * tone.confidence);
      if (!cue && vowel === 'REST' && energy > 0.22) {
        open = clamp(energy * 0.62, 0, 0.72);
        form = 0.25 + tone.formBias * 0.35;
        funnel = tone.roundBias * 0.45;
        pucker = tone.roundBias * 0.22;
      }
      if (tone.confidence > 0.18) {
        const blend = 0.18 * tone.confidence;
        form = clamp(form + (tone.formBias * 0.55 - form) * blend, -1, 1);
        funnel = clamp(funnel + (tone.roundBias * 0.65 - funnel) * blend * 0.7);
        pucker = clamp(pucker + (tone.roundBias * 0.35 - pucker) * blend * 0.5);
      }
    }
    target.open = Math.max(clamp(open * (0.24 + 0.88 * energy) * (1 - sibilant * 0.42)), cue ? cue.open * 0.8 : 0);
    target.form = form;
    target.funnel = funnel;
    target.pucker = pucker;
    target.energy = quiet ? 0 : energy;
    // 预读状态与最终可见度分开，避免反复截断弱辅音的起音。
    shape.open = preparedOpen;
    approachMouth(shape, target, cue, dt, speed, expressive, quiet);
    preparedOpen = shape.open;
    shape.open *= edge * edge * (3 - 2 * edge);
  }
  return { timeline, sample };
}

/** 保留元音的非对称响应。瞬时辅音和播放中断使用更短的平滑时间。 */
export function approachMouth(
  shape: MouthShape, target: Readonly<MouthShape>, cue: Readonly<MouthShape> | undefined,
  dt: number, speed: number, expressive: boolean, quiet: boolean, stopped = false, volume = target.energy ?? 0,
) {
  const rise = (shape.lipPress ?? 0) > 0.45 ? 44 : 13 + 15 * speed;
  const fall = (quiet ? 14 : 8) + 10 * speed;
  const openRate = cue || stopped ? 62 : target.open >= shape.open ? rise : fall;
  const alpha = 1 - Math.exp(-(cue ? 55 : 7 + 10 * speed) * dt);
  shape.open += (target.open - shape.open) * (1 - Math.exp(-openRate * dt));
  shape.form += (target.form - shape.form) * alpha;
  shape.funnel += (target.funnel - shape.funnel) * alpha;
  shape.pucker += (target.pucker - shape.pucker) * alpha;
  const energy = shape.energy ?? 0;
  shape.energy = energy + (volume - energy) * (1 - Math.exp(-10 * dt));
  if (expressive || shape.lipPress !== undefined) blendConsonant(shape, cue, dt);
}
