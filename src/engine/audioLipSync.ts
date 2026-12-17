/**
 * Cloud TTS / real audio waveform-driven lip-sync analysis engine (pure WebAudio DSP)
 *
 * 1. Whole-waveform analysis before playback (AudioBuffer → 10ms frame envelope + zero-crossing rate + adaptive noise gate + speech-island VAD)
 * 2. Text phoneme timeline → precise alignment to real speech islands (leading / mid-sentence breath / trailing silence keep the mouth 100% closed, no drift)
 * 3. Real-time FFT formant extraction for any fftSize (detects sibilants s/sh/x/f and low / mid / high vowel tendencies)
 */

import type { VisemeSegment, VisemeTimeline } from './viseme';

export interface SpeechIsland {
  startMs: number;
  endMs: number;
  peak: number;
}

export interface AudioLipAnalysis {
  durationMs: number;
  hopMs: number;
  /** Normalized loudness envelope [0..1] (exactly 0 in silence) */
  energy: Float32Array;
  /** Sibilant / breath ratio [0..1] (high for voiceless fricatives like s/sh/x/f; auto-reduces jaw opening) */
  sibilant: Float32Array;
  /** Voiced flag after hysteresis smoothing (0/1) */
  voiced: Uint8Array;
  /** Real voiced spans (speech islands); very short plosive gaps merged, real breath pauses kept */
  islands: SpeechIsland[];
}

export interface AudioFrameSample {
  energy: number;
  sibilant: number;
  voiced: boolean;
}

export interface LiveFormantCues {
  /** Voiceless fricative strength [0..1] */
  sibilance: number;
  /** Mouth-corner spread / round tendency [-1..1] (positive toward I/E, negative toward O/U) */
  formBias: number;
  /** Rounding tendency [0..1] (toward O/U) */
  roundBias: number;
  /** Spectral confidence [0..1] */
  confidence: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function percentile(values: Float32Array, p: number): number {
  if (values.length === 0) return 0;
  const sorted = Float32Array.from(values).sort();
  const idx = clamp(Math.floor(p * (sorted.length - 1)), 0, sorted.length - 1);
  return sorted[idx];
}

/**
 * Scans the whole decoded audio once before playback (usually <2ms): 10ms loudness envelope,
 * sibilant features and real voiced spans.
 */
export function analyzeAudioBuffer(buffer: AudioBuffer, hopMs = 10): AudioLipAnalysis {
  const sr = buffer.sampleRate;
  const len = buffer.length;
  const durationMs = (len / sr) * 1000;
  const chCount = buffer.numberOfChannels;

  // Mono downmix
  const mono = new Float32Array(len);
  for (let c = 0; c < chCount; c++) {
    const ch = buffer.getChannelData(c);
    const gain = 1 / chCount;
    for (let i = 0; i < len; i++) {
      mono[i] += ch[i] * gain;
    }
  }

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
    let prev = mono[start];
    for (let i = start; i < end; i++) {
      const s = mono[i];
      sumSq += s * s;
      if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) crossings++;
      prev = s;
    }
    rawRms[f] = Math.sqrt(sumSq / count);
    // Convert zero-crossing rate to an approximate frequency (Hz)
    rawZcr[f] = (crossings / count) * (sr * 0.5);
  }

  // Adaptive noise floor and peak calibration (handles quiet / loud cloud voices
  // as well as compact, tightly trimmed utterances with little or no silent padding).
  const ABS_NOISE_FLOOR = 0.004;
  // Above ~-32 dBFS, a sustained low-percentile frame is voiced speech rather than ambient noise.
  const MAX_AMBIENT_NOISE_RMS = 0.025;
  const p05 = percentile(rawRms, 0.05);
  const p94 = percentile(rawRms, 0.94);

  let noiseFloor = ABS_NOISE_FLOOR;
  if (p94 <= MAX_AMBIENT_NOISE_RMS) {
    noiseFloor = Math.max(ABS_NOISE_FLOOR, p05 * 1.45);
  } else if (p05 <= MAX_AMBIENT_NOISE_RMS && p05 <= p94 * 0.25) {
    // Low percentile sits within ambient-noise range and >=12 dB below speech peak.
    noiseFloor = Math.max(ABS_NOISE_FLOOR, p05 * 1.45);
  }
  const peakCeil = Math.max(noiseFloor + 0.04, p94);
  const dynSpan = Math.max(0.03, peakCeil - noiseFloor);

  const energy = new Float32Array(frameCount);
  const sibilant = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const norm = clamp((rawRms[f] - noiseFloor) / dynSpan, 0, 1);
    // Soft-knee compression: quiet syllables still move clearly, silence stays exactly 0
    energy[f] = norm > 0.015 ? Math.pow(norm, 0.76) : 0;
    // ZCR above ~2800Hz with low-to-mid energy is usually an s/sh/x/f sibilant
    const sibScore = clamp((rawZcr[f] - 2600) / 3200, 0, 1);
    sibilant[f] = energy[f] > 0.04 ? sibScore : 0;
  }

  // Light 3-point smoothing to remove single-frame spikes
  const smoothEnergy = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const prev = f > 0 ? energy[f - 1] : energy[f];
    const next = f + 1 < frameCount ? energy[f + 1] : energy[f];
    smoothEnergy[f] = prev * 0.22 + energy[f] * 0.56 + next * 0.22;
  }

  // Hysteresis VAD (two thresholds avoid flicker at the boundary)
  const voiced = new Uint8Array(frameCount);
  let active = false;
  for (let f = 0; f < frameCount; f++) {
    const e = smoothEnergy[f];
    if (!active && e >= 0.11) active = true;
    else if (active && e < 0.05) active = false;
    voiced[f] = active ? 1 : 0;
  }

  // Bridge in-sentence plosive / phoneme gaps shorter than 95ms; keep real punctuation / breath pauses >= 95ms
  const maxBridgeFrames = Math.round(95 / hopMs);
  let gapStart = -1;
  for (let f = 0; f < frameCount; f++) {
    if (voiced[f] === 0) {
      if (gapStart < 0) gapStart = f;
    } else {
      if (gapStart > 0 && f - gapStart <= maxBridgeFrames) {
        for (let k = gapStart; k < f; k++) voiced[k] = 1;
      }
      gapStart = -1;
    }
  }

  // Drop very short noise clicks (< 40ms) and collect speech islands
  const minIslandFrames = Math.max(2, Math.round(40 / hopMs));
  const islands: SpeechIsland[] = [];
  let runStart = -1;
  for (let f = 0; f <= frameCount; f++) {
    const v = f < frameCount ? voiced[f] : 0;
    if (v === 1 && runStart < 0) {
      runStart = f;
    } else if (v === 0 && runStart >= 0) {
      const lenF = f - runStart;
      if (lenF >= minIslandFrames) {
        let peak = 0;
        for (let k = runStart; k < f; k++) {
          if (smoothEnergy[k] > peak) peak = smoothEnergy[k];
        }
        islands.push({
          startMs: runStart * hopMs,
          endMs: Math.min(durationMs, f * hopMs),
          peak,
        });
      } else {
        for (let k = runStart; k < f; k++) voiced[k] = 0;
      }
      runStart = -1;
    }
  }

  return {
    durationMs,
    hopMs,
    energy: smoothEnergy,
    sibilant,
    voiced,
    islands,
  };
}

/**
 * Returns true when pre-scanned audio contains sustained audible energy (excluding silence or a stray click).
 * Used to decide whether a zero-island analysis should fall back to a scaled viseme timeline
 * rather than locking the mouth closed.
 */
export function hasAudibleEnergy(analysis: AudioLipAnalysis, minEnergy = 0.045): boolean {
  const n = analysis.energy.length;
  if (n === 0) return false;
  let activeFrames = 0;
  let run = 0;
  let maxRun = 0;
  for (let i = 0; i < n; i++) {
    if (analysis.energy[i] >= minEnergy) {
      activeFrames++;
      run++;
      if (run > maxRun) maxRun = run;
    } else {
      run = 0;
    }
  }
  const hopMs = Number.isFinite(analysis.hopMs) && analysis.hopMs > 0 ? analysis.hopMs : 10;
  const minFrames = Math.min(n, Math.max(1, Math.round(40 / hopMs)));
  return maxRun >= minFrames && activeFrames / n >= 0.05;
}

/** Linearly samples the pre-analysed envelope at a given millisecond (supports lookahead). */
export function sampleAudioFrame(analysis: AudioLipAnalysis, ms: number): AudioFrameSample {
  const n = analysis.energy.length;
  if (n === 0 || ms < 0 || ms > analysis.durationMs) {
    return { energy: 0, sibilant: 0, voiced: false };
  }
  const f = ms / analysis.hopMs;
  const i0 = clamp(Math.floor(f), 0, n - 1);
  const i1 = clamp(i0 + 1, 0, n - 1);
  const frac = f - i0;
  return {
    energy: analysis.energy[i0] * (1 - frac) + analysis.energy[i1] * frac,
    sibilant: analysis.sibilant[i0] * (1 - frac) + analysis.sibilant[i1] * frac,
    voiced: analysis.voiced[i0] === 1 || analysis.voiced[i1] === 1,
  };
}

/**
 * Aligns the text-derived viseme timeline to the real speech islands (VAD):
 * - Leading silence, mid-sentence breaths and trailing silence are strictly REST (never open the mouth without sound)
 * - When the clause count matches the island count, map them one-to-one onto the real start/end times
 * - Otherwise map proportionally by total voiced time and skip every real pause
 */
export function alignTimelineToAudio(
  base: VisemeTimeline,
  analysis: AudioLipAnalysis
): VisemeTimeline {
  const totalMs = analysis.durationMs;
  const islands = analysis.islands;
  if (base.segments.length === 0 || islands.length === 0 || totalMs <= 0) {
    return base;
  }

  // Split the text timeline into clauses at long pauses (REST >= 110ms, i.e. commas / periods / newlines)
  const clauses: VisemeSegment[][] = [];
  let cur: VisemeSegment[] = [];
  for (const seg of base.segments) {
    if (seg.viseme === 'REST' && seg.durMs >= 110) {
      if (cur.length > 0) {
        clauses.push(cur);
        cur = [];
      }
    } else {
      cur.push(seg);
    }
  }
  if (cur.length > 0) clauses.push(cur);

  // Trim extra leading and trailing REST from each clause
  const trimmedClauses = clauses
    .map((cl) => {
      let s = 0;
      let e = cl.length;
      while (s < e && cl[s].viseme === 'REST') s++;
      while (e > s && cl[e - 1].viseme === 'REST') e--;
      return cl.slice(s, e);
    })
    .filter((cl) => cl.length > 0);

  if (trimmedClauses.length === 0) return base;

  const out: VisemeSegment[] = [];
  let cursorMs = 0;

  const pushSeg = (viseme: VisemeSegment['viseme'], startMs: number, durMs: number, charIndex: number) => {
    if (durMs <= 0.5) return;
    const prev = out[out.length - 1];
    if (prev && prev.viseme === viseme && Math.abs(prev.startMs + prev.durMs - startMs) < 1) {
      prev.durMs += durMs;
    } else {
      out.push({ viseme, startMs, durMs, charIndex });
    }
  };

  if (trimmedClauses.length === islands.length) {
    // Exact clause ↔ speech island 1:1 mapping
    for (let k = 0; k < islands.length; k++) {
      const isl = islands[k];
      const cl = trimmedClauses[k];
      if (isl.startMs > cursorMs + 1) {
        pushSeg('REST', cursorMs, isl.startMs - cursorMs, cl[0].charIndex);
      }
      const clDur = cl.reduce((acc, s) => acc + s.durMs, 0);
      const islDur = Math.max(10, isl.endMs - isl.startMs);
      const scale = clDur > 0 ? islDur / clDur : 1;
      let t = isl.startMs;
      for (const s of cl) {
        const d = s.durMs * scale;
        pushSeg(s.viseme, t, d, s.charIndex);
        t += d;
      }
      cursorMs = isl.endMs;
    }
  } else {
    // Clause and pause counts differ: map every viseme into the real speech islands by cumulative voiced time, strictly skipping silent gaps
    const flatSpeech: VisemeSegment[] = [];
    for (const cl of trimmedClauses) {
      for (const s of cl) flatSpeech.push(s);
    }
    const speechTotal = flatSpeech.reduce((acc, s) => acc + s.durMs, 0);
    const voicedTotal = islands.reduce((acc, isl) => acc + (isl.endMs - isl.startMs), 0);
    if (speechTotal <= 0 || voicedTotal <= 0) return base;

    // Precompute the cumulative voiced-time → real audio-time mapping
    const scale = voicedTotal / speechTotal;
    let islIdx = 0;
    let islOffset = 0; // Milliseconds already consumed in the current island

    // Leading silence
    if (islands[0].startMs > 1) {
      pushSeg('REST', 0, islands[0].startMs, flatSpeech[0].charIndex);
      cursorMs = islands[0].startMs;
    }

    for (const seg of flatSpeech) {
      let rem = seg.durMs * scale;
      while (rem > 0.5 && islIdx < islands.length) {
        const isl = islands[islIdx];
        const islLen = isl.endMs - isl.startMs;
        const avail = islLen - islOffset;
        if (avail <= 0.5) {
          const prevEnd = isl.endMs;
          islIdx++;
          islOffset = 0;
          if (islIdx < islands.length) {
            const nextStart = islands[islIdx].startMs;
            if (nextStart > prevEnd + 1) {
              pushSeg('REST', prevEnd, nextStart - prevEnd, seg.charIndex);
            }
            cursorMs = nextStart;
          }
          continue;
        }
        const take = Math.min(rem, avail);
        const startAt = isl.startMs + islOffset;
        pushSeg(seg.viseme, startAt, take, seg.charIndex);
        islOffset += take;
        cursorMs = startAt + take;
        rem -= take;
      }
    }
  }

  // Trailing silence
  if (totalMs > cursorMs + 1) {
    const lastChar = out.length > 0 ? out[out.length - 1].charIndex : 0;
    pushSeg('REST', cursorMs, totalMs - cursorMs, lastChar);
  }

  return { segments: out, totalMs };
}

/**
 * Time constant (s) that reproduces an AnalyserNode `smoothingTimeConstant` read once per 60 Hz frame.
 * The node applies that factor on every read, so its smoothing speeds up at higher frame rates.
 */
export function analyserSmoothingTauSec(smoothingTimeConstant: number): number {
  return -(1 / 60) / Math.log(smoothingTimeConstant);
}

// exp/log are cheaper than pow(10, x) / log10 in V8.
const DB_TO_MAGNITUDE = Math.LN10 / 20;

/** Number of leading bins (of `binCount`) that cover 0..`hz`. */
export function spectrumBinsThroughHz(hz: number, binCount: number, sampleRate: number): number {
  return Math.min(binCount, Math.ceil(hz / ((sampleRate * 0.5) / binCount)) + 1);
}

/**
 * AnalyserNode-style smoothing of linear bin magnitudes with a time constant instead of a per-read
 * factor. Read `freqDb` with `smoothingTimeConstant = 0`; the first `magState.length` bins are
 * overwritten with the smoothed dB spectrum (size `magState` to the bins the consumer reads).
 * `dtMicros` is the frame time in whole microseconds: an integer argument does not box a
 * HeapNumber per call the way a computed double does.
 */
export function smoothSpectrumDbInPlace(
  freqDb: Float32Array,
  magState: Float32Array,
  dtMicros: number,
  tauSec: number
): void {
  const alpha = 1 - Math.exp(-(dtMicros * 1e-6) / tauSec);
  const n = Math.min(freqDb.length, magState.length);
  for (let i = 0; i < n; i++) {
    const db = freqDb[i];
    const mag = db > -1000 ? Math.exp(db * DB_TO_MAGNITUDE) : 0;
    const s = magState[i] + (mag - magState[i]) * alpha;
    magState[i] = s;
    freqDb[i] = s > 0 ? Math.log(s) / DB_TO_MAGNITUDE : -Infinity;
  }
}

/** Allocates a zeroed cue record for `extractLiveFormantCuesInto` scratch use. */
export function createLiveFormantCues(): LiveFormantCues {
  return { sibilance: 0, formBias: 0, roundBias: 0, confidence: 0 };
}

/**
 * Slow per-voice state for `extractLiveFormantCuesInto`: running means of the two band-difference
 * features over confidently voiced frames, which absorb the speaker's spectral tilt.
 */
export interface LiveFormantTracker {
  /** Running mean of the front-F2 level minus the 450-1700 Hz level (dB), over voiced frames. */
  spreadMeanDb: number;
  /** Running mean of the F1 peak minus the 1000-1700 Hz level (dB), over voiced non-front frames. */
  roundMeanDb: number;
  /** Voiced time folded into the means so far (s); short histories adapt faster. */
  voicedSec: number;
}

// Priors for the running means before any voiced frame, between the averages of a synthetic
// five-formant voice and of macOS Japanese TTS voices.
const SPREAD_PRIOR_DB = -12;
const ROUND_PRIOR_DB = 20;
// The priors count as this much voiced time; the means then settle to a time constant of
// FORMANT_MEAN_TAU_SEC, long enough that a held vowel keeps most of its contrast for a second.
const FORMANT_PRIOR_SEC = 0.5;
const FORMANT_MEAN_TAU_SEC = 4;
// dB of feature deviation that saturates a cue.
const SPREAD_SCALE_DB = 8;
const ROUND_SCALE_DB = 8;
// Spectral flatness (dB) across the vocal bands: white noise reads about -1 dB, -6 dB/oct noise
// -2.5 to -5 dB, voiced vowels from TTS voices -6.2 dB or lower. Voicing ramps from 0 to 1.
const FLATNESS_NOISE_DB = -3.5;
const FLATNESS_VOICED_DB = -6;
// A vowel has F2 energy within this many dB of its F1 peak; hum and rumble do not.
const F2_PRESENCE_FLOOR_DB = -50;
const F2_PRESENCE_RAMP_DB = 6;
// Below this total band level the spectrum is the analyser floor: no cues at all.
const SILENT_LEVEL_DB = -100;

/** Allocates a tracker at the priors; keep one per audio source. */
export function createLiveFormantTracker(): LiveFormantTracker {
  return { spreadMeanDb: SPREAD_PRIOR_DB, roundMeanDb: ROUND_PRIOR_DB, voicedSec: 0 };
}

// Contiguous vocal band edges in Hz: F1 low (I / U), F1 high (A / E / O, and F2 of O / U),
// F2 back (A), F2 front (I / E). Then voiceless fricatives (s / sh / x / f).
const VOCAL_BAND_HZ = [200, 450, 1000, 1700, 3200] as const;
const SIBILANT_BAND_HZ = [4200, 8200] as const;
/** Highest frequency `extractLiveFormantCuesInto` reads; bins above it can stay unsmoothed. */
export const LIVE_FORMANT_MAX_HZ = SIBILANT_BAND_HZ[1];
// Mean linear power per vocal band, filled in place each call (a returned double would box per call).
const bandPowerScratch = new Float64Array(4);
const DB_TO_POWER = Math.LN10 / 10;

function writeSilentCues(out: LiveFormantCues): LiveFormantCues {
  out.sibilance = 0;
  out.formBias = 0;
  out.roundBias = 0;
  out.confidence = 0;
  return out;
}

function edgeBin(hz: number, hzPerBin: number, binCount: number): number {
  return clamp(Math.round(hz / hzPerBin), 1, binCount);
}

/**
 * Real-time vowel and fricative cues for any fftSize. Compares log band levels, so a cue does not
 * depend on loudness; subtracts the voice's running mean of each level difference, so it does not
 * depend on the speaker's spectral tilt; and gates on spectral flatness, so noise gives no vowel.
 * `dtMicros` (whole microseconds since the last frame) advances the running means. Writes into
 * `out` and returns it; allocates nothing.
 */
export function extractLiveFormantCuesInto(
  out: LiveFormantCues,
  freqDb: Float32Array,
  sampleRate: number,
  tracker: LiveFormantTracker,
  dtMicros: number
): LiveFormantCues {
  const binCount = freqDb.length;
  if (binCount === 0 || sampleRate <= 0) {
    return writeSilentCues(out);
  }
  const hzPerBin = (sampleRate * 0.5) / binCount;

  // One pass over the vocal bins: band powers plus the mean dB for the flatness measure.
  let dbSum = 0;
  let vocalBins = 0;
  let vocalPowerSum = 0;
  let lo = edgeBin(VOCAL_BAND_HZ[0], hzPerBin, binCount);
  for (let band = 0; band < 4; band++) {
    const hi = edgeBin(VOCAL_BAND_HZ[band + 1], hzPerBin, binCount);
    let sum = 0;
    for (let i = lo; i < hi; i++) {
      const db = freqDb[i] > -200 ? freqDb[i] : -200;
      dbSum += db;
      sum += Math.exp(db * DB_TO_POWER);
    }
    vocalBins += hi - lo;
    vocalPowerSum += sum;
    bandPowerScratch[band] = hi > lo ? sum / (hi - lo) : 0;
    lo = hi;
  }
  const sibLo = edgeBin(SIBILANT_BAND_HZ[0], hzPerBin, binCount);
  const sibHi = edgeBin(SIBILANT_BAND_HZ[1], hzPerBin, binCount);
  let sibSum = 0;
  for (let i = sibLo; i < sibHi; i++) {
    const db = freqDb[i];
    if (db > -200) sibSum += Math.exp(db * DB_TO_POWER);
  }
  const pSib = sibHi > sibLo ? sibSum / (sibHi - sibLo) : 0;
  const pF1Low = bandPowerScratch[0];
  const pF1High = bandPowerScratch[1];
  const pF2Back = bandPowerScratch[2];
  const pF2Front = bandPowerScratch[3];

  const vocalTotal = pF1Low + pF1High + pF2Back + pF2Front + 1e-10;
  const total = vocalTotal + pSib;
  const totalDb = 10 * Math.log10(total + 1e-30);
  if (totalDb < SILENT_LEVEL_DB || vocalBins === 0) {
    return writeSilentCues(out);
  }
  // Loudness confidence: only emit useful acoustic tendencies above the ambient floor
  const level = clamp((totalDb + 64) / 26, 0, 1);

  const l1Low = 10 * Math.log10(pF1Low + 1e-30);
  const l1High = 10 * Math.log10(pF1High + 1e-30);
  const l2Back = 10 * Math.log10(pF2Back + 1e-30);
  const l2Front = 10 * Math.log10(pF2Front + 1e-30);
  const f1Db = Math.max(l1Low, l1High);
  const spreadDb = l2Front - 0.5 * (l1High + l2Back);
  const roundDb = f1Db - l2Back;

  const flatnessDb = dbSum / vocalBins - 10 * Math.log10(vocalPowerSum / vocalBins + 1e-30);
  const f2Presence = clamp((Math.max(l2Back, l2Front) - f1Db - F2_PRESENCE_FLOOR_DB) / F2_PRESENCE_RAMP_DB, 0, 1);
  const voicing =
    clamp((FLATNESS_NOISE_DB - flatnessDb) / (FLATNESS_NOISE_DB - FLATNESS_VOICED_DB), 0, 1) * f2Presence;
  const sibShare = pSib / total;

  if (voicing >= 0.9 && sibShare < 0.2 && dtMicros > 0) {
    const dtSec = dtMicros * 1e-6;
    const tau = Math.min(FORMANT_MEAN_TAU_SEC, FORMANT_PRIOR_SEC + tracker.voicedSec);
    const a = 1 - Math.exp(-dtSec / tau);
    if (spreadDb < tracker.spreadMeanDb) {
      tracker.roundMeanDb += (roundDb - tracker.roundMeanDb) * a;
    }
    tracker.spreadMeanDb += (spreadDb - tracker.spreadMeanDb) * a;
    tracker.voicedSec = Math.min(FORMANT_MEAN_TAU_SEC, tracker.voicedSec + dtSec);
  }

  // I/E: front F2 above the voice's average. O/U: front F2 below it while F1 dominates the
  // 1000-1700 Hz region as much as in the voice's other non-front vowels; A puts its F2 there, so
  // it reads as neither.
  const spread = (spreadDb - tracker.spreadMeanDb) / SPREAD_SCALE_DB;
  const round = clamp(-spread, 0, 1) * clamp(1 + (roundDb - tracker.roundMeanDb) / ROUND_SCALE_DB, 0, 1);
  out.sibilance = clamp(sibShare * 2.4, 0, 1) * voicing;
  out.formBias = (clamp(spread, 0, 1) - round) * voicing;
  out.roundBias = round * voicing;
  out.confidence = level * voicing;
  return out;
}
