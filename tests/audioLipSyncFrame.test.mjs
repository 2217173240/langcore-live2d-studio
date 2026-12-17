import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveFormantCues, extractLiveFormantCuesInto } from '../src/engine/audioLipSync.ts';
import {
  AudioLipSyncAnalyzer,
  applyAudioLipSyncToParams,
  createAudioLipSyncFrame,
} from '../src/engine/faceTracker.ts';

// Deterministic synthetic spectra and mic windows.
const SHAPES = {
  a: { floor: -78, peaks: [[800, 34, 220], [1250, 26, 260]] },
  i: { floor: -80, peaks: [[300, 30, 120], [2500, 30, 420]] },
  u: { floor: -82, peaks: [[320, 36, 140], [780, 18, 200]] },
  s: { floor: -84, peaks: [[6200, 28, 1800]] },
  quiet: { floor: -98, peaks: [[700, 14, 300]] },
};

// Recorded on one V8 build. Math.pow/exp/log may differ in the last bits across V8 versions,
// so compare within a few ulps instead of exact bits.
function assertClose(actual, expected, msg) {
  assert.equal(actual.length, expected.length, msg);
  for (let i = 0; i < expected.length; i++) {
    const tol = 1e-12 * Math.max(1, Math.abs(expected[i]));
    assert.ok(Math.abs(actual[i] - expected[i]) <= tol, `${msg} [${i}]: ${actual[i]} vs ${expected[i]}`);
  }
}

function assertWithin(actual, expected, tol, msg) {
  assert.equal(actual.length, expected.length, msg);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) <= tol, `${msg} [${i}]: ${actual[i]} vs ${expected[i]}`);
  }
}

function makeSpectrum(bins, sampleRate, shape, seed) {
  let s = seed >>> 0;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const { floor, peaks } = SHAPES[shape];
  const out = new Float32Array(bins);
  const hzPerBin = (sampleRate * 0.5) / bins;
  for (let i = 0; i < bins; i++) {
    const hz = i * hzPerBin;
    let db = floor + (rnd() - 0.5) * 6;
    for (const [f, gain, bw] of peaks) db += gain * Math.exp(-(((hz - f) / bw) ** 2));
    out[i] = db;
  }
  return out;
}

function makeTimeDomain(len, frame, amp) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    const t = (frame * 800 + i) / 48000;
    const v = 0.03 + amp * Math.sin(2 * Math.PI * 140 * t) + amp * 0.3 * Math.sin(2 * Math.PI * 420 * t);
    out[i] = Math.max(0, Math.min(255, Math.round(128 + v * 128)));
  }
  return out;
}

// 50-frame mic script: rising speech across vowels, a sibilant, a quiet tail, then a suspended
// context (decay path), then running again. 60 Hz throughout: the AnalyserNode smoothing the
// recording relied on ran once per read, so only 60 Hz frames are comparable.
const MIC_SCRIPT = Array.from({ length: 50 }, (_, k) => ({
  shape: ['a', 'i', 'u', 'a', 's', 'u', 'i', 'quiet'][k % 8],
  amp: k < 18 ? 0.05 + 0.4 * Math.abs(Math.sin(k * 0.45)) : k < 22 ? 0.004 : 0.3,
  state: k >= 22 && k < 47 ? 'suspended' : 'running',
  dtSec: 1 / 60,
}));

// Outputs recorded from the allocating extractLiveFormantCues / getMouthState implementation these
// zero-allocation paths replaced; the Into forms must reproduce them exactly.
const BASE_CUES = {
  "512/44100/a": [0.001995488426428312, -0.6781115840435792, 0, 0.6507119710193883],
  "512/44100/i": [0.006627943980532907, 0.2522493154818556, 0.08880509712614497, 0.38579936036395807],
  "512/44100/u": [0.0029427912176913954, -1, 1, 0.44795414227494273],
  "512/44100/s": [1, 0.15964752678049027, 0, 0.1390807414806529],
  "512/44100/quiet": [0, 0, 0, 0],
  "512/48000/a": [0.002830430836712868, -0.643128649192347, 0, 0.5983996250690725],
  "512/48000/i": [0.009166762067410138, 0.1696553763685639, 0.14482318690398174, 0.3326792755032938],
  "512/48000/u": [0.003560519057735112, -1, 1, 0.39965247215384636],
  "512/48000/s": [1, 0.1476589470106262, 0, 0.1209630898655006],
  "512/48000/quiet": [0, 0, 0, 0],
  "1024/44100/a": [0.0021548000386029434, -0.6806540773537664, 0, 0.6562263269518437],
  "1024/44100/i": [0.004969696975987205, -0.2191624567580528, 0.44538112682843267, 0.4221223523106768],
  "1024/44100/u": [0.0024691885007683437, -1, 1, 0.4725214706813126],
  "1024/44100/s": [1, 0.0721987721154738, 0, 0.1432662202029607],
  "1024/44100/quiet": [0, 0, 0, 0],
  "1024/48000/a": [0.0019555424711006973, -0.6828097327085629, 0, 0.65972159896237],
  "1024/48000/i": [0.005476328700350214, -0.2226326928607283, 0.45046703072124206, 0.4216130975552342],
  "1024/48000/u": [0.002760554720300028, -1, 1, 0.45164507440223783],
  "1024/48000/s": [1, 0.07951861987750236, 0, 0.14410386161524696],
  "1024/48000/quiet": [0, 0, 0, 0],
};

// Mic frames recorded at 8101afb, whose AnalyserNode smoothed the spectrum once per read (the mock
// emulates that). The dt-based JS smoothing must reproduce them at 60 Hz; it rounds the frame time to
// whole microseconds and its float32 state rounds differently, so compare within 1e-5.
const BASE_MIC_FRAMES = [
  [0.001237560498472336, 0, 0, 0, 0],
  [0.13480494665198622, -0.005649322334484442, 0, 0, 0.23088668808739995],
  [0.31481744042584414, -0.04574342739753977, 0.017030367205452222, 0.008042117847019107, 1.0],
  [0.48509881532438226, -0.06466148763462541, 0.014289992401705861, 0.006748051967472214, 1.0],
  [0.6238324823364598, -0.07176693494049706, 0.011990574271084183, 0.005662215628011977, 1.0],
  [0.7310778051419031, -0.08658826386326055, 0.022084812125540417, 0.010428939059282976, 1.0],
  [0.7942913730537181, -0.09594157930218729, 0.03864243658086529, 0.0182478172742975, 1.0],
  [0.802544193515093, -0.09190069796021078, 0.04204375218365297, 0.01985399408672502, 1.0],
  [0.8201212413361051, -0.10212742200298616, 0.035278446553475326, 0.01665926642803002, 1.0],
  [0.8535329151995282, -0.10227595039088175, 0.02960175356828204, 0.013978605851688745, 1.0],
  [0.8878978812132011, -0.1200282312945098, 0.050191822994750904, 0.02370169419196571, 1.0],
  [0.917470950936913, -0.13287254871481582, 0.04211540247899842, 0.019887828948415925, 1.0],
  [0.9383252348139607, -0.13386299901468182, 0.035338567522313784, 0.01668765688553707, 1.0],
  [0.9467969060905466, -0.14418723540215528, 0.04980912043841934, 0.02352097354036469, 1.0],
  [0.9202874376409723, -0.14756252823498014, 0.06495490617370704, 0.03067315013758388, 1.0],
  [0.9091833343225408, -0.13805334977124753, 0.06667338502961073, 0.031484654041760624, 1.0],
  [0.9184411455902943, -0.13979246612002985, 0.05594489854359233, 0.026418424312251935, 1.0],
  [0.9339327118675413, -0.1316703091748016, 0.04694274441987355, 0.022167407087162506, 1.0],
  [0.9111009552536146, -0.13750802249348174, 0.05570384774146712, 0.026304594766803916, 1.0],
  [0.8681465634681503, -0.14424104037298546, 0.04674048136299174, 0.02207189397696832, 1.0],
  [0.7862223013260079, -0.140888067570943, 0.039219419961502265, 0.01852028164848718, 1.0],
  [0.690881604940605, -0.14911475930376666, 0.05133164574125861, 0.02423994382226101, 1.0],
  [0.5233187235934377, -0.11294923030191037, 0.03888193163223005, 0.018360912159664188, 1.0],
  [0.39639568415923987, -0.08555510323297508, 0.029451707336129205, 0.013907750686505457, 1.0],
  [0.30025590779768196, -0.06480500725538119, 0.022308641278870986, 0.010534636159466855, 1.0],
  [0.22743337975191888, -0.034245381573164944, 0.011788717652066277, 0.005566894446809075, 0.697639082299662],
  [0.17227285419554325, -0.01739391618750898, 0.0059877261510477495, 0.0028275373491058815, 0.4678035591480969],
  [0.13049067962253905, -0.008272122389562249, 0.002847616547228111, 0.0013447078139688304, 0.2937111650939127],
  [0.09884213939489395, -0.003452637951681565, 0.001188544910215779, 0.0005612573187130067, 0.1618422474787248],
  [0.07486947380778419, -0.001001166113668852, 0.0003446439810180749, 0.00016274854659186868, 0.06195614086576748],
  [0.05671101559082657, 0, 0, 0, 0],
  [0.042956616706027816, 0, 0, 0, 0],
  [0.032538139188730636, 0, 0, 0, 0],
  [0.024646505778390216, 0, 0, 0, 0],
  [0.01866886866396492, 0, 0, 0, 0],
  [0.01414101699957629, 0, 0, 0, 0],
  [0.01071132725724774, 0, 0, 0, 0],
  [0.008113456876213086, 0, 0, 0, 0],
  [0.0061456606544839955, 0, 0, 0, 0],
  [0.004655123636732905, 0, 0, 0, 0],
  [0.0035260938232016432, 0, 0, 0, 0],
  [0.002670893110531183, 0, 0, 0, 0],
  [0.0020231083929030756, 0, 0, 0, 0],
  [0.0015324340585913085, 0, 0, 0, 0],
  [0.00116076536095075, 0, 0, 0, 0],
  [0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0],
  [0.1497649524558607, -0.005345800358420484, 0.003096823071678515, 0.0014623886727370768, 0.3150297395412952],
  [0.33333118810375395, -0.0399349470237628, 0.008248459101288942, 0.003895105686719779, 1.0],
  [0.5019449216145713, -0.050655193656742696, 0.006921190627379113, 0.0032683400184845817, 1.0],
];

function createMicAnalyzer() {
  const mic = { frame: 0, state: 'running' };
  class MockAudioContext {
    sampleRate = 48000;
    get state() {
      return mic.state;
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      mic.state = 'closed';
      return Promise.resolve();
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createAnalyser() {
      return {
        fftSize: 2048,
        frequencyBinCount: 512,
        smoothingTimeConstant: 0.8,
        mag: new Float32Array(512),
        disconnect() {},
        getByteTimeDomainData(buf) {
          buf.set(makeTimeDomain(buf.length, mic.frame, MIC_SCRIPT[mic.frame].amp));
        },
        // Web Audio smoothing: once per read, on linear magnitudes.
        getFloatFrequencyData(buf) {
          const raw = makeSpectrum(buf.length, 48000, MIC_SCRIPT[mic.frame].shape, mic.frame);
          const k = this.smoothingTimeConstant;
          for (let i = 0; i < buf.length; i++) {
            this.mag[i] = k * this.mag[i] + (1 - k) * 10 ** (raw[i] / 20);
            buf[i] = this.mag[i] > 0 ? 20 * Math.log10(this.mag[i]) : -Infinity;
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

test('extractLiveFormantCuesInto reproduces recorded cues at 512 and 1024 bins and overwrites stale output', () => {
  const out = createLiveFormantCues();
  for (const [key, expected] of Object.entries(BASE_CUES)) {
    const [bins, sampleRate, shape] = key.split('/');
    const spectrum = makeSpectrum(Number(bins), Number(sampleRate), shape, Number(bins) + Number(sampleRate) + shape.charCodeAt(0));
    Object.assign(out, { sibilance: NaN, formBias: NaN, roundBias: NaN, confidence: NaN });
    const result = extractLiveFormantCuesInto(out, spectrum, Number(sampleRate));
    assert.equal(result, out, key);
    assertClose([out.sibilance, out.formBias, out.roundBias, out.confidence], expected, key);
  }
  for (const [freqDb, sampleRate] of [[new Float32Array(0), 48000], [makeSpectrum(512, 48000, 'a', 1), 0]]) {
    Object.assign(out, { sibilance: 1, formBias: 1, roundBias: 1, confidence: 1 });
    extractLiveFormantCuesInto(out, freqDb, sampleRate);
    assert.deepEqual(out, { sibilance: 0, formBias: 0, roundBias: 0, confidence: 0 });
  }
});

test('getMouthStateInto reproduces the recorded mic frame sequence through a single reused frame', async () => {
  const { analyzer, mic } = createMicAnalyzer();
  const out = createAudioLipSyncFrame();
  Object.assign(out, { open: 1, form: 1, funnel: 1, pucker: 1, activity: 1 });
  assert.equal(analyzer.getMouthStateInto(out, { dtSec: 1 / 60 }), out);
  assert.deepEqual(out, { open: 0, form: 0, funnel: 0, pucker: 0, activity: 0 });

  await analyzer.start();
  const options = {};
  for (mic.frame = 0; mic.frame < MIC_SCRIPT.length; mic.frame++) {
    const step = MIC_SCRIPT[mic.frame];
    mic.state = step.state;
    options.dtSec = step.dtSec;
    options.smoothing = 0.35;
    options.sensitivity = 1.2;
    assert.equal(analyzer.getMouthStateInto(out, options), out);
    assertWithin([out.open, out.form, out.funnel, out.pucker, out.activity], BASE_MIC_FRAMES[mic.frame], 1e-5, `frame ${mic.frame}`);
  }
  analyzer.stop();
});

test('getMouthOpen follows the same envelope as getMouthStateInto', async () => {
  const { analyzer, mic } = createMicAnalyzer();
  await analyzer.start();
  for (mic.frame = 0; mic.frame < MIC_SCRIPT.length; mic.frame++) {
    const step = MIC_SCRIPT[mic.frame];
    mic.state = step.state;
    const open = analyzer.getMouthOpen({ dtSec: step.dtSec, smoothing: 0.35, sensitivity: 1.2 });
    assertWithin([open], [BASE_MIC_FRAMES[mic.frame][0]], 1e-5, `frame ${mic.frame}`);
  }
  analyzer.stop();
});

function mouthParams(overrides = {}) {
  return {
    ParamMouthOpenY: 0.2,
    ParamMouthForm: 0.2,
    ParamMouthFunnel: 0.3,
    ParamMouthPucker: 0.1,
    ParamAngleX: 7,
    ...overrides,
  };
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`);

test('applyAudioLipSyncToParams leaves params untouched for a silent frame', () => {
  const working = mouthParams();
  applyAudioLipSyncToParams(working, { open: 0, form: 0.9, funnel: 0.9, pucker: 0.9, activity: 0 });
  assert.deepEqual(working, mouthParams());
});

test('applyAudioLipSyncToParams only raises mouth opening while voice activity is below the vowel gate', () => {
  const working = mouthParams();
  applyAudioLipSyncToParams(working, { open: 0.6, form: -0.5, funnel: 0.7, pucker: 0.7, activity: 0.01 });
  assert.deepEqual(working, mouthParams({ ParamMouthOpenY: 0.6 }));

  const wide = mouthParams({ ParamMouthOpenY: 0.8 });
  applyAudioLipSyncToParams(wide, { open: 0.6, form: 0, funnel: 0, pucker: 0, activity: 0 });
  assert.equal(wide.ParamMouthOpenY, 0.8);
});

test('applyAudioLipSyncToParams merges vowel form by activity and keeps the stronger funnel/pucker', () => {
  const working = mouthParams();
  applyAudioLipSyncToParams(working, { open: 0.5, form: 0.5, funnel: 0.1, pucker: 0.4, activity: 1 });
  assert.equal(working.ParamMouthOpenY, 0.5);
  near(working.ParamMouthForm, 0.2 + (0.5 - 0.2 * 0.32) * 0.82);
  assert.equal(working.ParamMouthFunnel, 0.3);
  assert.equal(working.ParamMouthPucker, 0.4);
  assert.equal(working.ParamAngleX, 7);

  const half = mouthParams({ ParamMouthForm: 0 });
  applyAudioLipSyncToParams(half, { open: 0.5, form: -0.4, funnel: 0, pucker: 0, activity: 0.5 });
  near(half.ParamMouthForm, -0.4 * 0.41);
});

test('applyAudioLipSyncToParams clamps merged mouth form to [-1, 1]', () => {
  const high = mouthParams({ ParamMouthForm: 0.9 });
  applyAudioLipSyncToParams(high, { open: 0.5, form: 1, funnel: 0, pucker: 0, activity: 1 });
  assert.equal(high.ParamMouthForm, 1);

  const low = mouthParams({ ParamMouthForm: -0.9 });
  applyAudioLipSyncToParams(low, { open: 0.5, form: -1, funnel: 0, pucker: 0, activity: 1 });
  assert.equal(low.ParamMouthForm, -1);
});
