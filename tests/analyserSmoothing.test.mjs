import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyserSmoothingTauSec,
  smoothSpectrumDbInPlace,
  spectrumBinsThroughHz,
} from '../src/engine/audioLipSync.ts';
import { AudioLipSyncAnalyzer, createAudioLipSyncFrame } from '../src/engine/faceTracker.ts';

const BINS = 64;

function stepSpectrum(out, frame, stepFrame) {
  for (let i = 0; i < out.length; i++) out[i] = frame < stepFrame ? -80 + (i % 7) : -30 - (i % 5);
}

// Time for bin 0's linear magnitude to cover `fraction` of a -80 dB -> -30 dB step. A first-order
// response is linear in log(remaining), so interpolate there between frames.
function stepResponseSec(hz, tauSec, fraction) {
  const dt = 1 / hz;
  const db = new Float32Array(BINS);
  const mag = new Float32Array(BINS);
  const stepFrame = Math.round(0.5 * hz);
  const lo = 10 ** (-80 / 20);
  const hi = 10 ** (-30 / 20);
  const remainingAt = Math.log(1 - fraction);
  let prev = 0;
  for (let k = 1; k <= 2 * hz; k++) {
    stepSpectrum(db, k - 1, stepFrame);
    smoothSpectrumDbInPlace(db, mag, Math.round(dt * 1e6), tauSec);
    const remaining = Math.log(Math.max(1e-12, 1 - (10 ** (db[0] / 20) - lo) / (hi - lo)));
    if (k > stepFrame && remaining <= remainingAt) {
      return (k - 1 - stepFrame + (remainingAt - prev) / (remaining - prev)) * dt;
    }
    prev = k > stepFrame ? remaining : 0;
  }
  return Infinity;
}

test('dt smoothing reproduces AnalyserNode per-read smoothing at 60 Hz', () => {
  for (const k of [0.45, 0.55, 0.65]) {
    const tau = analyserSmoothingTauSec(k);
    const db = new Float32Array(BINS);
    const ours = new Float32Array(BINS);
    const webAudio = new Float64Array(BINS);
    let seed = 7;
    for (let frame = 0; frame < 120; frame++) {
      for (let i = 0; i < BINS; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        db[i] = -90 + (seed / 4294967296) * 70;
        webAudio[i] = k * webAudio[i] + (1 - k) * 10 ** (db[i] / 20);
      }
      smoothSpectrumDbInPlace(db, ours, 1e6 / 60, tau);
      for (let i = 0; i < BINS; i++) {
        const expectedDb = 20 * Math.log10(webAudio[i]);
        assert.ok(Math.abs(db[i] - expectedDb) < 1e-4, `k=${k} frame ${frame} bin ${i}: ${db[i]} vs ${expectedDb}`);
      }
    }
  }
});

test('dt smoothing has the same step response at 60, 144 and 240 Hz', () => {
  for (const k of [0.45, 0.55, 0.65]) {
    const tau = analyserSmoothingTauSec(k);
    for (const fraction of [0.5, 0.9]) {
      const ref = stepResponseSec(60, tau, fraction);
      for (const hz of [144, 240]) {
        const t = stepResponseSec(hz, tau, fraction);
        assert.ok(Math.abs(t - ref) / ref < 0.05, `k=${k} t${fraction * 100} at ${hz} Hz ${t} vs 60 Hz ${ref}`);
      }
    }
  }
});

test('dt smoothing only touches the bins its state covers and keeps silent bins silent', () => {
  const db = new Float32Array([-Infinity, NaN, -40, -40]);
  const mag = new Float32Array(3);
  smoothSpectrumDbInPlace(db, mag, 1e6 / 60, analyserSmoothingTauSec(0.5));
  assert.equal(db[0], -Infinity);
  assert.equal(db[1], -Infinity);
  assert.ok(Math.abs(db[2] - 20 * Math.log10(0.5 * 10 ** (-40 / 20))) < 1e-4);
  assert.equal(db[3], -40);
  assert.equal(spectrumBinsThroughHz(8200, 512, 48000), 176);
  assert.equal(spectrumBinsThroughHz(30000, 512, 48000), 512);
});

// Mic analyser whose spectrum steps from a rounded /u/-like shape to a spread /i/-like shape. It
// applies smoothingTimeConstant once per read like Web Audio, so a per-read smoothing setting would
// make the response faster at higher frame rates.
function createSteppingMic(stepAt) {
  const mic = { t: 0 };
  class MockAudioContext {
    sampleRate = 48000;
    state = 'running';
    resume() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createAnalyser() {
      return {
        fftSize: 1024,
        frequencyBinCount: 512,
        smoothingTimeConstant: 0.8,
        mag: new Float32Array(512),
        disconnect() {},
        getByteTimeDomainData(buf) {
          for (let i = 0; i < buf.length; i++) {
            const s = mic.t + i / 48000;
            buf[i] = Math.round(128 + 128 * 0.3 * Math.sin(2 * Math.PI * 140 * s));
          }
        },
        getFloatFrequencyData(buf) {
          const peaks = mic.t < stepAt ? [[320, 36, 140], [780, 18, 200]] : [[300, 30, 120], [2500, 30, 420]];
          const k = this.smoothingTimeConstant;
          for (let i = 0; i < buf.length; i++) {
            const hz = (i * 24000) / buf.length;
            let db = -80;
            for (const [f, gain, bw] of peaks) db += gain * Math.exp(-(((hz - f) / bw) ** 2));
            this.mag[i] = k * this.mag[i] + (1 - k) * 10 ** (db / 20);
            buf[i] = 20 * Math.log10(this.mag[i]);
          }
        },
      };
    }
  }
  const track = { stop() {}, addEventListener() {} };
  const analyzer = new AudioLipSyncAnalyzer({
    audioContextCtor: MockAudioContext,
    getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }),
  });
  return { analyzer, mic };
}

async function micFormResponseSec(hz, fraction) {
  const stepAt = 1.5;
  const { analyzer, mic } = createSteppingMic(stepAt);
  await analyzer.start();
  const out = createAudioLipSyncFrame();
  const dt = 1 / hz;
  const trace = [];
  for (let k = 1; k * dt <= stepAt + 1; k++) {
    mic.t = (k - 1) * dt;
    analyzer.getMouthStateInto(out, { dtSec: dt, smoothing: 0.35, sensitivity: 1 });
    trace.push([k * dt, out.form]);
  }
  analyzer.stop();
  const before = trace.filter(([t]) => t <= stepAt).at(-1)[1];
  const after = trace.at(-1)[1];
  const target = before + (after - before) * fraction;
  for (let i = 1; i < trace.length; i++) {
    const [t0, v0] = trace[i - 1];
    const [t1, v1] = trace[i];
    if (t1 > stepAt && (v0 - target) * (v1 - target) <= 0 && v1 !== v0) {
      return { sec: t0 + ((target - v0) / (v1 - v0)) * (t1 - t0) - stepAt, swing: after - before };
    }
  }
  return { sec: Infinity, swing: after - before };
}

test('mic mouth form follows a vowel change at the same speed at 60 and 144 Hz', async () => {
  for (const fraction of [0.5, 0.9]) {
    const ref = await micFormResponseSec(60, fraction);
    const fast = await micFormResponseSec(144, fraction);
    assert.ok(Math.abs(ref.swing) > 0.05, `form swing ${ref.swing}`);
    assert.ok(Math.abs(fast.sec - ref.sec) / ref.sec < 0.05, `t${fraction * 100}: 144 Hz ${fast.sec} vs 60 Hz ${ref.sec}`);
  }
});
