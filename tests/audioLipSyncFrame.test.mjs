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
// context (decay path), then running again.
const MIC_SCRIPT = Array.from({ length: 50 }, (_, k) => ({
  shape: ['a', 'i', 'u', 'a', 's', 'u', 'i', 'quiet'][k % 8],
  amp: k < 18 ? 0.05 + 0.4 * Math.abs(Math.sin(k * 0.45)) : k < 22 ? 0.004 : 0.3,
  state: k >= 22 && k < 47 ? 'suspended' : 'running',
  dtSec: k % 3 === 0 && k < 22 ? 1 / 144 : 1 / 60,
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

const BASE_MIC_FRAMES = [
  [0.00029021928031397823, -0, 0, 0, 0],
  [0.1338979139235699, -0.004612450537866115, 0.003976062427578723, 0.0018775850352455079, 0.22603810230780394],
  [0.31407176622951294, -0.05797808009899309, 0.06220537522112553, 0.029374760521087055, 1],
  [0.37993333778116944, -0.06959872187372164, 0.05782041992300279, 0.027304087185862427, 1],
  [0.5360558420404871, -0.05553562755354381, 0.04851647362592566, 0.02291055699002045, 1],
  [0.6641499106710055, -0.08521092148961165, 0.08554890331138501, 0.040398093230376256, 1],
  [0.7015944429247277, -0.08282993539335327, 0.08801417612477307, 0.041562249836698394, 1],
  [0.7360564590485841, -0.06950168091653755, 0.07385171986560293, 0.03487442326986805, 1],
  [0.7736698287514457, -0.10072299991968679, 0.06196815975844088, 0.02926274210815264, 1],
  [0.7902387555478343, -0.09470382525015188, 0.06394168749972703, 0.030194685763759988, 1],
  [0.8392028057897447, -0.12666040923724883, 0.10846041435811768, 0.051217417891333356, 1],
  [0.8816187331430494, -0.14777214849041684, 0.09100793179416446, 0.042975967791688774, 1],
  [0.893872928503699, -0.13617872445008156, 0.08459263872224858, 0.03994652384106183, 1],
  [0.9115504341223977, -0.1598573970331881, 0.12392552582245397, 0.058520387193936596, 1],
  [0.8912491831845276, -0.13256221606121174, 0.11412452296557246, 0.05389213584485366, 1],
  [0.8873048067775545, -0.12321769575919299, 0.10607970481529683, 0.05009319394055683, 1],
  [0.9000264740549935, -0.1433225654071998, 0.0890103047983891, 0.042032643932572625, 1],
  [0.9196906080674755, -0.11608664293520475, 0.08351073714932637, 0.03943562587607078, 1],
  [0.918784303482221, -0.12430205581417296, 0.09666740360364448, 0.045648496146165445, 1],
  [0.8866236131732527, -0.14426931076164437, 0.08111254715320934, 0.0383031472667933, 1],
  [0.8087105498378481, -0.12079692496395554, 0.06806063947530669, 0.03213974641889482, 1],
  [0.7761870158259723, -0.13262428457482622, 0.08688651584028306, 0.04102974359124477, 1],
  [0.5879345976026783, -0.10045827074402656, 0.06581350587692507, 0.03107859999743683, 1],
  [0.4453399554621315, -0.0760936369476613, 0.04985143567931955, 0.02354095573745645, 1],
  [0.33732948654442274, -0.05763827648075242, 0.0377607241276089, 0.017831453060259753, 1],
  [0.25551532283745393, -0.03556666853462329, 0.023300890322813586, 0.011003198207995302, 0.8146471784893914],
  [0.19354394682046439, -0.018401331086906794, 0.012055315133954723, 0.005692787702145284, 0.556433111751935],
  [0.1466027905288187, -0.009038982843941426, 0.005921733931066467, 0.0027963743563369425, 0.3608449605367446],
  [0.11104650155126523, -0.004035676102647132, 0.002643903691869256, 0.0012485100767160372, 0.21269375646360517],
  [0.08411385255556306, -0.0014440411354391227, 0.0009460386790442072, 0.00044674048732643116, 0.10047438564817941],
  [0.06371331012596307, -0.00016843674088438753, 0.00011034842979062428, 0.00005210898073446146, 0.015472125524846128],
  [0.04826061063515836, -0, 0, 0, 0],
  [0.03655572963127623, -0, 0, 0, 0],
  [0.027689690438799437, -0, 0, 0, 0],
  [0.02097397492349747, -0, 0, 0, 0],
  [0.015887054608421766, -0, 0, 0, 0],
  [0.01203388985881781, -0, 0, 0, 0],
  [0.009115251927024384, -0, 0, 0, 0],
  [0.006904485471274221, -0, 0, 0, 0],
  [0.005229906974013717, -0, 0, 0, 0],
  [0.003961472157575491, -0, 0, 0, 0],
  [0.0030006770164789265, -0, 0, 0, 0],
  [0.002272908201565036, -0, 0, 0, 0],
  [0.001721648702732978, -0, 0, 0, 0],
  [0.0013040888556701059, -0, 0, 0, 0],
  [0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0],
  [0.15044774343262304, 0, 0, 0, 0.31903234403017455],
  [0.33443007906395883, -0.03923738470602384, 0, 0, 1],
  [0.5032031938390882, -0.027868990683331325, 0.008028504727148375, 0.003791238343375622, 1],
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
        disconnect() {},
        getByteTimeDomainData(buf) {
          buf.set(makeTimeDomain(buf.length, mic.frame, MIC_SCRIPT[mic.frame].amp));
        },
        getFloatFrequencyData(buf) {
          buf.set(makeSpectrum(buf.length, 48000, MIC_SCRIPT[mic.frame].shape, mic.frame));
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
    assertClose([out.open, out.form, out.funnel, out.pucker, out.activity], BASE_MIC_FRAMES[mic.frame], `frame ${mic.frame}`);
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
    assert.equal(open, BASE_MIC_FRAMES[mic.frame][0], `frame ${mic.frame}`);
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
