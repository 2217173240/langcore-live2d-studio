import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeAudioBuffer,
  hasAudibleEnergy,
  sampleAudioFrame,
} from 'banana-live2d-player/lipsync';
function makeAudioBufferFromFrameRms(rmsPerFrame, hopMs = 10, sampleRate = 16000) {
  const hopSamples = Math.max(1, Math.round((sampleRate * hopMs) / 1000));
  const data = new Float32Array(rmsPerFrame.length * hopSamples);
  for (let f = 0; f < rmsPerFrame.length; f++) {
    const amp = rmsPerFrame[f] * Math.SQRT2;
    const base = f * hopSamples;
    for (let i = 0; i < hopSamples; i++) {
      data[base + i] = amp * Math.sin((2 * Math.PI * 300 * (base + i)) / sampleRate);
    }
  }
  return {
    duration: data.length / sampleRate,
    length: data.length,
    numberOfChannels: 1,
    sampleRate,
    getChannelData: () => data,
  };
}

test('detects speech islands on compact cloud TTS utterances with < 12% silence', () => {
  // 500ms utterance: 30ms leading + 20ms trailing silence (10% < 12%), steady compressed voiced RMS 0.15-0.19
  const frames = [
    0,
    0,
    0,
    ...Array.from({ length: 45 }, (_, i) => 0.15 + 0.04 * Math.abs(Math.sin(i * 0.5))),
    0,
    0,
  ];
  const analysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(frames), 10);

  assert.equal(analysis.islands.length, 1);
  assert.ok(analysis.islands[0].endMs - analysis.islands[0].startMs >= 420);
  assert.equal(sampleAudioFrame(analysis, 5).voiced, false);
  assert.ok(sampleAudioFrame(analysis, 250).energy > 0.7);
});

test('still gates real pauses, noisy room hiss, digital silence, and steady hum to 0', () => {
  // Speech with 20% noisy room hiss (0.016) between two clauses
  const noisySpeech = [
    ...Array(8).fill(0.016),
    ...Array(20).fill(0.2),
    ...Array(16).fill(0.016),
    ...Array(20).fill(0.18),
    ...Array(8).fill(0.016),
  ];
  const noisyAnalysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(noisySpeech), 10);
  assert.equal(noisyAnalysis.islands.length, 2);
  assert.equal(sampleAudioFrame(noisyAnalysis, 360).voiced, false);
  assert.equal(sampleAudioFrame(noisyAnalysis, 360).energy, 0);

  // Speech with louder ambient hiss (0.024, ~-32.4 dBFS) well below strong speech peaks (0.25)
  const louderHissSpeech = [
    ...Array(8).fill(0.024),
    ...Array(20).fill(0.25),
    ...Array(16).fill(0.024),
    ...Array(20).fill(0.24),
    ...Array(8).fill(0.024),
  ];
  const louderHissAnalysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(louderHissSpeech), 10);
  assert.equal(louderHissAnalysis.islands.length, 2);
  assert.equal(sampleAudioFrame(louderHissAnalysis, 360).voiced, false);
  assert.equal(sampleAudioFrame(louderHissAnalysis, 360).energy, 0);

  // Scattered 1-frame noise spikes in a quiet clip must not satisfy contiguous hasAudibleEnergy
  const scattered = {
    durationMs: 200,
    hopMs: 10,
    energy: new Float32Array([0, 0.2, 0, 0, 0.2, 0, 0, 0.2, 0, 0, 0.2, 0, 0, 0.2, 0, 0, 0, 0, 0, 0]),
    sibilant: new Float32Array(20),
    voiced: new Uint8Array(20),
    islands: [],
  };
  assert.equal(hasAudibleEnergy(scattered), false);
  assert.equal(hasAudibleEnergy({ ...scattered, hopMs: Number.NaN }), false);

  // Digital silence / faint codec noise
  const silent = Array(60).fill(0.001);
  const silentAnalysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(silent), 10);
  assert.equal(silentAnalysis.islands.length, 0);
  assert.equal(hasAudibleEnergy(silentAnalysis), false);

  // Pure steady ambient hum with no speech
  const steadyHum = Array.from({ length: 60 }, (_, i) => 0.015 + 0.002 * Math.sin(i * 0.3));
  const humAnalysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(steadyHum), 10);
  assert.equal(humAnalysis.islands.length, 0);
  assert.equal(hasAudibleEnergy(humAnalysis), false);

  // Long silent clip with a single stray 10ms soft click (below VAD island duration / coverage)
  const strayClick = Array(120).fill(0);
  strayClick[50] = 0.008;
  const clickAnalysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(strayClick), 10);
  assert.equal(clickAnalysis.islands.length, 0);
  assert.equal(hasAudibleEnergy(clickAnalysis), false);
});

test('a quiet whisper still carries sustained energy below the voice onset threshold', () => {
  const frames = [...Array(5).fill(0), ...Array(40).fill(0.005), ...Array(5).fill(0)];
  const analysis = analyzeAudioBuffer(makeAudioBufferFromFrameRms(frames), 10);
  assert.equal(analysis.islands.length, 0);
  assert.equal(hasAudibleEnergy(analysis), true);
});
