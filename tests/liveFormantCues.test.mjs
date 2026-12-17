import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyserSmoothingTauSec,
  createLiveFormantCues,
  createLiveFormantTracker,
  extractLiveFormantCuesInto,
  smoothSpectrumDbInPlace,
} from '../src/engine/audioLipSync.ts';

// Deterministic synthetic voices: a jittered glottal pulse train (-6 dB/oct net source) through a
// cascade of formant resonators, optionally tilted by +/-6 dB/oct, plus a -80 dBFS noise floor.
// Spectra come from a Blackman-windowed FFT like AnalyserNode with smoothingTimeConstant = 0,
// then the same dt smoothing the mic (fftSize 1024) and TTS (fftSize 2048) paths apply.
const SR = 48000;
const SEG_SEC = 0.2; // 5 syllables per second
const ORDER = Array.from({ length: 20 }, (_, k) => 'aiueo'[(k * 3 + Math.floor(k / 5)) % 5]);
const FORMANTS = {
  a: [[730, 90], [1090, 110], [2440, 160]],
  i: [[270, 60], [2290, 100], [3010, 200]],
  u: [[300, 60], [870, 90], [2240, 150]],
  e: [[450, 70], [1950, 100], [2600, 160]],
  o: [[480, 70], [820, 90], [2500, 160]],
};

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(r) {
  let s = 0;
  for (let i = 0; i < 6; i++) s += r();
  return (s - 3) * Math.SQRT2;
}

function resonate(x, f, bw) {
  const r = Math.exp((-Math.PI * bw) / SR);
  const c1 = 2 * r * Math.cos((2 * Math.PI * f) / SR);
  const c2 = -r * r;
  const g = 1 - c1 - c2;
  const y = new Float64Array(x.length);
  let y1 = 0;
  let y2 = 0;
  for (let n = 0; n < x.length; n++) {
    const v = g * x[n] + c1 * y1 + c2 * y2;
    y[n] = v;
    y2 = y1;
    y1 = v;
  }
  return y;
}

function finish(x, rms, seed) {
  let s = 0;
  for (const v of x) s += v * v;
  const k = rms / Math.sqrt(s / x.length || 1);
  const r = rng(seed);
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i] * k + gauss(r) * 1e-4;
  return out;
}

function vowelSequence(f0, tilt, rms, seed) {
  const scale = f0 > 160 ? 1.17 : 1;
  const segN = SEG_SEC * SR;
  const n = segN * ORDER.length;
  const r = rng(seed);
  let src = new Float64Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    phase += (f0 * (1 + 0.02 * Math.sin((2 * Math.PI * 5 * i) / SR))) / SR;
    if (phase >= 1) {
      phase -= 1 + (r() - 0.5) * 0.02;
      src[i] = 1 + (r() - 0.5) * 0.1;
    }
    src[i] += gauss(r) * 0.003;
  }
  let l1 = 0;
  let l2 = 0;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    l1 = 0.97 * l1 + src[i];
    l2 = 0.97 * l2 + l1;
    const d = l2 - prev;
    prev = l2;
    src[i] = d;
  }
  if (tilt !== 0) {
    const tilted = new Float64Array(n);
    let p = 0;
    for (let i = 0; i < n; i++) {
      if (tilt > 0) {
        tilted[i] = src[i] - 0.95 * p;
        p = src[i];
      } else {
        p = src[i] + 0.95 * p;
        tilted[i] = p * 0.05;
      }
    }
    src = tilted;
  }
  const out = new Float64Array(n);
  ORDER.forEach((v, s) => {
    const from = Math.max(0, s * segN - 2048);
    let y = src.subarray(from, (s + 1) * segN);
    for (const [f, bw] of FORMANTS[v]) y = resonate(y, f * scale, bw);
    y = resonate(y, 3500 * scale, 250);
    out.set(y.subarray(s * segN - from), s * segN);
  });
  return finish(out, rms, seed + 99);
}

function makeFft(size) {
  const bits = Math.log2(size);
  const rev = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(size / 2);
  const sin = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / size);
    sin[i] = -Math.sin((2 * Math.PI * i) / size);
  }
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  return (input) => {
    for (let i = 0; i < size; i++) {
      re[rev[i]] = input[i];
      im[rev[i]] = 0;
    }
    for (let len = 2; len <= size; len <<= 1) {
      const half = len >> 1;
      const step = size / len;
      for (let s = 0; s < size; s += len) {
        for (let j = 0; j < half; j++) {
          const cr = cos[j * step];
          const ci = sin[j * step];
          const a = s + j;
          const b = a + half;
          const tr = re[b] * cr - im[b] * ci;
          const ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
    return [re, im];
  };
}

// Runs the extractor over a signal at `hz` frames per second; returns one cue record per frame.
function runCues(x, fftSize, hz = 60, tracker = createLiveFormantTracker()) {
  const fft = makeFft(fftSize);
  const win = new Float64Array(fftSize);
  for (let n = 0; n < fftSize; n++) {
    win[n] = 0.42 - 0.5 * Math.cos((2 * Math.PI * n) / fftSize) + 0.08 * Math.cos((4 * Math.PI * n) / fftSize);
  }
  const buf = new Float64Array(fftSize);
  const db = new Float32Array(fftSize / 2);
  const mag = new Float32Array(fftSize / 2);
  const tau = analyserSmoothingTauSec(fftSize === 1024 ? 0.65 : 0.45);
  const out = createLiveFormantCues();
  const frames = [];
  for (let k = 1; (k * SR) / hz <= x.length; k++) {
    const end = Math.round((k * SR) / hz);
    for (let n = 0; n < fftSize; n++) {
      const i = end - fftSize + n;
      buf[n] = (i >= 0 ? x[i] : 0) * win[n];
    }
    const [re, im] = fft(buf);
    for (let b = 0; b < fftSize / 2; b++) {
      const m = Math.hypot(re[b], im[b]) / fftSize;
      db[b] = m > 0 ? 20 * Math.log10(m) : -Infinity;
    }
    smoothSpectrumDbInPlace(db, mag, Math.round(1e6 / hz), tau);
    extractLiveFormantCuesInto(out, db, SR, tracker, Math.round(1e6 / hz));
    frames.push({ t: end / SR, ...out });
  }
  return frames;
}

const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const variance = (a) => mean(a.map((v) => (v - mean(a)) ** 2));

// Frames from the middle of each vowel after `fromSec`, grouped by vowel class.
function byVowel(frames, fromSec) {
  const g = { ie: [], ou: [], a: [], roundOu: [], roundOther: [] };
  for (const f of frames) {
    const seg = Math.floor(f.t / SEG_SEC);
    const phase = f.t / SEG_SEC - seg;
    if (f.t < fromSec || seg >= ORDER.length || phase < 0.3 || phase > 0.9) continue;
    const v = ORDER[seg];
    if (v === 'i' || v === 'e') g.ie.push(f.formBias);
    else if (v === 'o' || v === 'u') g.ou.push(f.formBias);
    else g.a.push(f.formBias);
    (v === 'o' || v === 'u' ? g.roundOu : g.roundOther).push(f.roundBias);
  }
  const accuracy = (g.ie.filter((v) => v > 0).length + g.ou.filter((v) => v < 0).length) / (g.ie.length + g.ou.length);
  const dPrime = (mean(g.ie) - mean(g.ou)) / Math.sqrt((variance(g.ie) + variance(g.ou)) / 2 || 1e-9);
  return { accuracy, dPrime, a: mean(g.a), roundGap: mean(g.roundOu) - mean(g.roundOther) };
}

test('formBias separates I/E from O/U across f0, tilt, level and FFT size', () => {
  for (const fftSize of [1024, 2048]) {
    for (const f0 of [120, 220, 300]) {
      for (const tilt of [-6, 0, 6]) {
        for (const dbfs of [-20, -40]) {
          const x = vowelSequence(f0, tilt, 10 ** (dbfs / 20), f0 * 7 + tilt + 100);
          const r = byVowel(runCues(x, fftSize), 1.5);
          const label = `fft ${fftSize} f0 ${f0} tilt ${tilt} ${dbfs} dBFS: ${JSON.stringify(r)}`;
          assert.ok(r.accuracy >= 0.85, label);
          assert.ok(r.dPrime >= 2, label);
          assert.ok(Math.abs(r.a) < 0.3, label);
          assert.ok(r.roundGap > 0.2, label);
        }
      }
    }
  }
});

function white(sec, rms, seed) {
  const r = rng(seed);
  const x = new Float64Array(sec * SR);
  for (let i = 0; i < x.length; i++) x[i] = gauss(r);
  return finish(x, rms, seed);
}

function tones(sec, freqs, amp) {
  const x = new Float64Array(sec * SR);
  for (let i = 0; i < x.length; i++) {
    for (const [f, a] of freqs) x[i] += amp * a * Math.sin((2 * Math.PI * f * i) / SR);
  }
  return x;
}

test('white noise, DC, hum and silence give no vowel cues', () => {
  const buzz = tones(1.5, Array.from({ length: 7 }, (_, h) => [60 * (h + 1), 1 / (h + 1)]), 0.03);
  const signals = {
    'white -26 dBFS': white(1.5, 0.05, 5),
    'DC 0.05': finish(new Float64Array(1.5 * SR).fill(0.05), 0.05, 7),
    'hum 50 Hz': finish(tones(1.5, [[50, 1]], 0.03), 0.0212, 11),
    'buzz 60 Hz x7': finish(buzz, Math.sqrt(mean(Array.from(buzz, (v) => v * v))), 11),
    silence: finish(new Float64Array(1.5 * SR), 0, 7),
  };
  for (const fftSize of [1024, 2048]) {
    for (const [name, x] of Object.entries(signals)) {
      const frames = runCues(x, fftSize).filter((f) => f.t > 0.3);
      for (const f of frames) {
        const label = `${name} fft ${fftSize} t ${f.t.toFixed(3)}: ${JSON.stringify(f)}`;
        assert.ok(Math.abs(f.formBias) < 0.2, label);
        assert.ok(f.roundBias < 0.2, label);
        assert.ok(f.confidence < (name.startsWith('white') ? 0.05 : 0.12), label);
      }
    }
  }
});

test('the per-voice running means advance with time, not frame count', () => {
  const x = vowelSequence(220, 6, 0.1, 1640);
  const at60 = createLiveFormantTracker();
  const at144 = createLiveFormantTracker();
  const r60 = byVowel(runCues(x, 1024, 60, at60), 1.5);
  const r144 = byVowel(runCues(x, 1024, 144, at144), 1.5);
  assert.ok(Math.abs(at60.spreadMeanDb - at144.spreadMeanDb) < 1.5, `${at60.spreadMeanDb} vs ${at144.spreadMeanDb}`);
  assert.ok(Math.abs(at60.roundMeanDb - at144.roundMeanDb) < 1.5, `${at60.roundMeanDb} vs ${at144.roundMeanDb}`);
  assert.ok(Math.abs(r60.accuracy - r144.accuracy) < 0.05, `${r60.accuracy} vs ${r144.accuracy}`);
});
