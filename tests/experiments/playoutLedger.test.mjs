import assert from 'node:assert/strict';
import test from 'node:test';
import { PlayoutLedger } from '../../scripts/experiments/playout-ledger.mjs';
import { createPcmRingEngine } from '../../scripts/experiments/pcm-sink.worklet.mjs';
import { createWorkletPcmPlayout } from '../../scripts/experiments/pcm-playout.mjs';
import { decodeAudioFrame, slicePcm16Chunk } from '../../scripts/experiments/provider-audio.mjs';

const identity = {
  sessionId: 'session', connectionEpoch: 2, leaseEpoch: 3, generation: 5, runId: 'run', turnId: 'turn',
};
const { generation } = identity;
const chunk = (chunkId, sourceFrames, sourceRate = 48000) => ({ chunkId, sourceFrames, sourceRate });
const span = (chunkId, sourceOffset, sourceFrames, outputStartFrame) => ({
  chunkId, sourceOffset, sourceFrames, outputStartFrame, outputEndFrame: outputStartFrame + sourceFrames,
});

function open(outputRate = 48000) {
  const events = [];
  const ledger = new PlayoutLedger({ ...identity, outputRate, onReceipt: receipt => events.push(receipt) });
  return { ledger, events };
}

test('48 kHz stop flushes A and counts only B, including the exact A/B boundary', () => {
  for (const [cut, expected] of [[7200, 50], [4800, 0], [7199, 49]]) {
    const { ledger, events } = open();
    for (const c of [chunk('A', 4800), chunk('B', 9600), chunk('C', 2400)]) ledger.registerChunk(c);
    ledger.recordRenderedSpan(span('A', 0, 4800, 0));
    ledger.recordRenderedSpan(span('B', 0, 1001, 4800));
    ledger.recordRenderedSpan(span('B', 1001, 1399, 5801));
    assert.deepEqual(events, []);
    const stopped = ledger.stop(generation, cut);
    assert.equal(stopped.playedAudioMs, expected);
    assert.deepEqual(events, [
      { ...identity, type: 'chunkCompleted', chunkId: 'A', evidence: 'rendered' },
      { ...identity, type: 'stopped', playedAudioMs: expected, evidence: 'rendered' },
    ]);
    assert.equal(ledger.stop(generation, 99999), stopped);
    assert.equal(ledger.markAudioDone(), false);
    assert.equal(events.length, 2);
  }
});

test('1,200 seeded random cuts plus exact boundaries match cumulative rational source time', () => {
  let seed = 91;
  for (const sourceRate of [16000, 24000, 48000]) {
    for (const outputRate of [44100, 48000]) {
      const chunks = [chunk('A', sourceRate / 10 + 12, sourceRate),
        chunk('B', sourceRate / 5 + 3, sourceRate), chunk('C', sourceRate / 10, sourceRate)];
      const sink = createPcmRingEngine({ outputRate });
      const cuts = [0, 1, 127, 128, 129];
      let total = 0;
      for (const c of chunks) {
        assert.ok(sink.appendChunk({ ...c, generation, token: c.chunkId, samples: new Int16Array(c.sourceFrames) }));
        total += c.sourceFrames;
        const end = Math.ceil(total * outputRate / sourceRate);
        cuts.push(end - 1, end, end + 1);
      }
      const duration = Math.ceil(total * outputRate / sourceRate);
      const spans = [];
      for (let i = 0; i < duration; i += 128) spans.push(...sink.render(new Float32Array(128)).spans);
      for (let i = 0; i < 200; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        cuts.push(seed % duration);
      }
      for (const cut of cuts) {
        const { ledger, events } = open(outputRate);
        for (const c of chunks) assert.ok(ledger.registerChunk(c));
        for (const s of spans) assert.ok(ledger.recordRenderedSpan(s));
        assert.ok(ledger.markAudioDone());
        assert.deepEqual(events, []);
        const earlier = Math.max(0, Math.min(cut - 1, duration - 1));
        ledger.advance(earlier);
        let consumed = Math.floor(earlier * sourceRate / outputRate);
        const prefix = [];
        for (const c of chunks) {
          if (consumed < c.sourceFrames) break;
          consumed -= c.sourceFrames;
          prefix.push(c.chunkId);
        }
        assert.deepEqual(events.map(e => e.chunkId), prefix);
        const stopped = ledger.stop(generation, cut);
        let remaining = Math.min(total, Math.floor(cut * sourceRate / outputRate));
        const expected = [];
        for (const c of chunks) {
          if (remaining < c.sourceFrames) break;
          remaining -= c.sourceFrames;
          expected.push(c.chunkId);
        }
        assert.equal(stopped.playedAudioMs, Math.floor(remaining * 1000 / sourceRate),
          JSON.stringify({ sourceRate, outputRate, cut }));
        assert.equal(ledger.stop(generation, 0), stopped);
        assert.equal(ledger.advance(duration), false);
        assert.deepEqual(events.map(e => e.chunkId ?? e.type), [...expected, 'stopped']);
      }
    }
  }
});

test('underrun advances only the clock, genuine source silence advances the first incomplete chunk', () => {
  for (const [cut, ms] of [[480, 10], [1200, 10], [1440, 10], [1680, 15]]) {
    const { ledger, events } = open();
    const sink = createPcmRingEngine({ outputRate: 48000 });
    ledger.registerChunk(chunk('A', 2400));
    for (const [sourceOffset, count] of [[0, 1440], [480, 480]]) {
      assert.ok(sink.appendChunk({ generation, token: 'A', chunkId: 'A', sourceRate: 48000,
        sourceOffset, samples: new Int16Array(480) }));
      const result = sink.render(new Float32Array(count));
      assert.equal(result.rms, 0);
      assert.equal(result.underrunFrames, count - 480);
      for (const s of result.spans) assert.ok(ledger.recordRenderedSpan(s));
      assert.ok(ledger.recordRenderedThrough(result.renderedThrough));
    }
    assert.equal(ledger.stop(generation, cut).playedAudioMs, ms);
    assert.deepEqual(events.map(e => e.type), ['stopped']);
  }
});

test('reject duplicate, skipped and stale input, seal independently and complete exactly once', () => {
  const { ledger, events } = open();
  const a = chunk('A', 128), b = chunk('B', 128);
  for (const [key, value] of Object.entries(identity)) {
    assert.equal(ledger.registerChunk({ ...a, [key]: value + 1 }), false);
  }
  assert.equal(ledger.registerChunk({ ...b, seq: 1 }), false);
  assert.ok(ledger.registerChunk({ ...a, seq: 0 }));
  assert.equal(ledger.registerChunk(a), false);
  assert.equal(ledger.registerChunk({ ...b, seq: 0 }), false);
  assert.ok(ledger.registerChunk({ ...b, seq: 1 }));
  assert.equal(ledger.recordRenderedSpan(span('B', 0, 128, 0)), false);
  assert.equal(ledger.recordRenderedSpan({ ...span('A', 0, 128, 0), generation: 4 }), false);
  assert.equal(ledger.recordRenderedSpan(span('A', 2, 126, 0)), false);
  assert.ok(ledger.recordRenderedSpan(span('A', 0, 128, 0)));
  assert.equal(ledger.recordRenderedSpan(span('A', 0, 128, 128)), false);
  assert.equal(ledger.recordRenderedSpan(span('B', 0, 128, 127)), false);
  assert.ok(ledger.recordRenderedSpan(span('B', 0, 128, 128)));
  assert.equal(ledger.stop(4, 128), null);
  assert.equal(ledger.markAudioDone(4), false);
  for (const t of [127, 128, 128, 256, 256]) ledger.advance(t);
  assert.deepEqual(events.map(e => e.chunkId), ['A', 'B']);
  assert.ok(ledger.markAudioDone());
  assert.equal(ledger.markAudioDone(), false);
  assert.equal(ledger.registerChunk(chunk('C', 128)), false);
  assert.equal(ledger.stop(generation, 256), null);
  assert.deepEqual(events.map(e => e.type), ['chunkCompleted', 'chunkCompleted', 'completed']);
});

test('device projection clamps to render progress, never regresses or upgrades itself to acoustic evidence', () => {
  const { ledger, events } = open();
  ledger.registerChunk(chunk('A', 9600));
  ledger.recordRenderedSpan(span('A', 0, 4800, 0));
  assert.equal(ledger.projectDevicePosition({ contextTime: 0, performanceTime: 0 }), false);
  ledger.projectDevicePosition({ contextTime: 2 });
  assert.equal(ledger.getSnapshot().position, 4800);
  ledger.recordRenderedSpan(span('A', 4800, 4800, 4800));
  ledger.projectDevicePosition({ contextTime: 0.05 });
  assert.equal(ledger.getSnapshot().position, 4800);
  assert.equal(ledger.getSnapshot().evidence, 'deviceEstimated');
  ledger.markAudioDone();
  assert.deepEqual(events, []);
  ledger.advance(9600, 'acousticMeasured');
  assert.deepEqual(events.map(e => e.evidence), ['acousticMeasured', 'acousticMeasured']);
  assert.equal(ledger.stop(generation, 9600), null);
});

test('render cut cannot advance a trailing device estimate, including round-trip frame timestamps', () => {
  const { ledger, events } = open();
  ledger.registerChunk(chunk('A', 4800));
  ledger.registerChunk(chunk('B', 9600));
  ledger.recordRenderedSpan(span('A', 0, 4800, 0));
  ledger.recordRenderedSpan(span('B', 0, 9600, 4800));
  ledger.projectDevicePosition({ contextTime: 6960 / 48000 });
  assert.equal(ledger.getSnapshot().position, 6960);
  const stop = ledger.stop(generation, 14400);
  assert.equal(stop.playedAudioMs, 45);
  assert.equal(stop.evidence, 'deviceEstimated');
  assert.deepEqual(events.map(e => e.chunkId ?? e.type), ['A', 'stopped']);
});

test('synchronous interruption from a receipt listener preserves the whole ACK prefix', () => {
  const events = [];
  const ledger = new PlayoutLedger({ ...identity, onReceipt(event) {
    events.push(event.chunkId ?? event.type);
    if (event.chunkId === 'A') ledger.stop(generation, 256);
  } });
  ledger.registerChunk(chunk('A', 128));
  ledger.registerChunk(chunk('B', 128));
  ledger.recordRenderedSpan(span('A', 0, 128, 0));
  ledger.recordRenderedSpan(span('B', 0, 128, 128));
  ledger.advance(256);
  assert.deepEqual(events, ['A', 'B', 'stopped']);
});

test('known pre-start stop is zero, lost evidence is unknown even with rendered media', () => {
  assert.equal(open().ledger.stop(generation, 0).playedAudioMs, 0);
  for (const cut of [null, 4800]) {
    const { ledger, events } = open();
    ledger.registerChunk(chunk('A', 4800));
    ledger.recordRenderedSpan(span('A', 0, 4800, 0));
    if (cut !== null) {
      ledger.projectDevicePosition({ contextTime: 0.05 });
      assert.equal(ledger.projectDevicePosition(null), false);
    }
    const receipt = ledger.stop(generation, cut);
    assert.equal(receipt.playedAudioMs, null);
    assert.equal(receipt.evidence, 'unknown');
    assert.deepEqual(events, [receipt]);
  }
});

test('transferable PCM16 slices preserve every byte, f32le handles unaligned 64/96 KB packets', () => {
  const bytes = Uint8Array.from({ length: 96002 }, (_, i) => i % 256);
  const slices = slicePcm16Chunk(bytes, 24001);
  assert.deepEqual(slices.map(x => x.byteLength), [24000, 24000, 24000, 24000, 2]);
  const moved = slices.map(x => structuredClone(x, { transfer: [x.buffer] }));
  assert.deepEqual(new Uint8Array(Buffer.concat(moved)), bytes);
  assert.equal(slicePcm16Chunk(bytes.subarray(1)), null);
  assert.equal(slicePcm16Chunk(bytes, 1), null);
  const s16 = { rate: 48000, channels: 1, encoding: 's16le', bytes: Uint8Array.of(0, 128, 255, 127) };
  assert.deepEqual(decodeAudioFrame(s16), Int16Array.of(-32768, 32767));
  for (const rate of [16000, 24000]) {
    const bytes = new Uint8Array(rate * 4 + 1).subarray(1);
    const view = new DataView(bytes.buffer, 1);
    view.setFloat32(0, -0.75, true);
    view.setFloat32(bytes.length - 4, 0.25, true);
    const data = { rate, bytes, encoding: 'f32le', channels: 1, maxBytes: bytes.length };
    const samples = decodeAudioFrame(data);
    assert.ok(samples instanceof Float32Array);
    assert.equal(samples.length, rate);
    assert.equal(samples[0], -0.75);
    assert.equal(samples.at(-1), 0.25);
    for (const bad of [{ maxBytes: bytes.length - 1 }, { channels: 2 }, { rate: 44100 },
      { encoding: 'f32be' }, { bytes: bytes.subarray(1) }]) assert.equal(decodeAudioFrame({ ...data, ...bad }), null);
    view.setFloat32(4, NaN, true);
    assert.equal(decodeAudioFrame(data), null);
  }
});

test('controller isolates a pre-audio cut and a new generation without creating a browser device', async () => {
  const ctx = Object.assign(new EventTarget(), { sampleRate: 48000, currentTime: 0 });
  const player = await createWorkletPcmPlayout(ctx);
  const events = [];
  const unsubscribe = player.onReceipt(event => events.push(event));
  assert.ok(player.startTurn(identity));
  assert.equal(player.markAudioDone(4), false);
  const stop = player.hardCut(generation);
  assert.equal(player.hardCut(generation), stop);
  assert.equal((await stop).playedAudioMs, 0);
  assert.equal(player.sampleMouth(), null);
  assert.equal(player.startTurn(identity), false);
  assert.ok(player.startTurn({ ...identity, generation: 6 }));
  assert.equal(await player.hardCut(generation), null);
  assert.equal(player.appendChunk({ generation, chunkId: 'A', sourceRate: 48000, samples: Int16Array.of(1) }), false);
  assert.ok(player.markAudioDone(6));
  assert.deepEqual(events.map(e => [e.generation, e.type]), [[5, 'stopped'], [6, 'completed']]);
  unsubscribe();
  await player.dispose();
  assert.equal(player.startTurn({ ...identity, generation: 7 }), false);
});
