import assert from 'node:assert/strict';
import test from 'node:test';
import { createLinearAntiAliasResampler, createMicCapture } from '../../scripts/experiments/mic-capture.worklet.mjs';
import { createPcmRingEngine } from '../../scripts/experiments/pcm-sink.worklet.mjs';

for (const rate of [44100, 48000]) {
  test(rate + ' Hz → 16 kHz for 60 s keeps rational phase and declared filter delay', () => {
    const resampler = createLinearAntiAliasResampler(rate);
    const quantum = new Float32Array(128);
    const frequency = 1000;
    const radians = 2 * Math.PI * frequency / rate;
    let count = 0, worstError = 0;
    for (let start = 0; start < rate * 60; start += quantum.length) {
      const size = Math.min(quantum.length, rate * 60 - start);
      for (let i = 0; i < size; i++) quantum[i] = Math.sin((start + i) * radians);
      const out = resampler.process(quantum.subarray(0, size));
      for (const sample of out) {
        const inputFrame = ++count * rate / 16000 - 1 - resampler.delayFrames;
        if (inputFrame > 100) worstError = Math.max(worstError, Math.abs(sample - Math.sin(inputFrame * radians)));
      }
      assert.equal(count, Math.floor((start + size) * 16000 / rate));
    }
    assert.equal(count, 960000);
    assert.ok(Math.abs(count * rate / 16000 - rate * 60) <= 1);
    assert.ok(worstError < 0.01, String(worstError));
  });

  test(rate + ' Hz downmix produces exact transferable 20 ms PCM16LE packets across quanta', () => {
    const packets = [];
    const capture = createMicCapture(rate, data => {
      packets.push(structuredClone(data, { transfer: [data.pcm.buffer] }));
    });
    for (let i = 0; i < rate; i += 128) {
      const n = Math.min(128, rate - i);
      capture.process([new Float32Array(n).fill(0.75), new Float32Array(n).fill(-0.25)], 700 + i);
    }
    assert.equal(packets.length, 50);
    for (const [seq, packet] of packets.entries()) {
      assert.equal(packet.seq, seq);
      assert.equal(packet.inputFrame, 700 + seq * rate / 50);
      assert.equal(packet.droppedFrames, 0);
      assert.ok(packet.pcm instanceof Int16Array);
      assert.equal(packet.pcm.length, 320);
      assert.equal(packet.pcm.byteLength, 640);
      assert.equal(new DataView(packet.pcm.buffer).getInt16(638, true), 8192);
      if (seq) assert.equal(packet.rms, 0.25);
    }
    capture.process([new Float32Array(128)], 700 + rate);
    capture.process([new Float32Array(rate / 50)], 700 + rate + 256);
    assert.equal(packets.at(-1).droppedFrames, 256);
    assert.equal(packets.at(-1).rms, 0);
    assert.equal(packets.at(-1).inputFrame, 700 + rate + 256);
  });
}

test('mic anti-alias filter attenuates 12 kHz before conversion to 16 kHz', () => {
  const signal = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * Math.PI / 2));
  const out = createLinearAntiAliasResampler(48000).process(signal).subarray(64);
  const rms = Math.sqrt(out.reduce((sum, x) => sum + x * x, 0) / out.length);
  assert.ok(rms < 0.001, String(rms));
});

const media = { generation: 7, token: 11, sourceRate: 24000, chunkId: 'A' };

test('sub-quantum gate cuts at sample 37, discards the exact suffix and rejects late media', () => {
  const sink = createPcmRingEngine({ outputRate: 48000 });
  assert.ok(sink.appendChunk({ ...media, samples: new Int16Array(80).fill(16384) }));
  assert.ok(sink.appendChunk({ ...media, token: 12, chunkId: 'B', samples: new Float32Array(16).fill(1) }));
  assert.equal(sink.cut(6), null);
  const output = new Float32Array(128).fill(-1);
  const result = sink.render(output, 512, new Float32Array(128).fill(1, 0, 37));
  assert.ok(output.slice(0, 37).every(x => x === 0.5));
  assert.ok(output.slice(37).every(x => x === 0));
  assert.equal(result.underrunFrames, 0);
  assert.equal(result.rms, Math.sqrt(37 * 0.25 / 128));
  assert.equal(result.cut.stopOutputFrame, 549);
  assert.equal(result.spans.length, 1);
  assert.equal(result.spans[0].sourceFrames, 18);
  assert.deepEqual(result.cut.discardedSpans, [
    { token: 11, sourceRate: 24000, chunkId: 'A', sourceOffset: 18, sourceFrames: 62 },
    { token: 12, sourceRate: 24000, chunkId: 'B', sourceOffset: 0, sourceFrames: 16 },
  ]);
  assert.equal(sink.cut(7), result.cut);
  assert.equal(sink.appendChunk({ ...media, samples: Int16Array.of(2) }), false);
  assert.equal(sink.render(output).spans.length, 0);
  assert.ok(output.every(x => x === 0));
  assert.equal(sink.getSnapshot().queuedFrames, 0);
});

test('message cut silences the next quantum, underflow is separate from the rendered PCM', () => {
  const sink = createPcmRingEngine({ outputRate: 48000 });
  const out = new Float32Array(128);
  const bytes = Uint8Array.of(0, 128, 0, 64);
  assert.ok(sink.appendChunk({ ...media, encoding: 's16le', bytes: bytes.buffer }));
  const result = sink.render(out);
  assert.deepEqual([...out.slice(0, 5)], [-1, -0.25, 0.5, 0.5, 0]);
  assert.equal(result.spans[0].sourceFrames, 2);
  assert.equal(result.spans[0].outputEndFrame, 4);
  assert.equal(result.underrunFrames, 124);
  assert.equal(sink.getSnapshot().underrunFrames, 124);
  assert.equal(sink.appendChunk({ ...media, generation: 6, samples: Int16Array.of(1) }), false);
  assert.ok(sink.appendChunk({ ...media, chunkId: 'B', encoding: 'f32le', bytes: Uint8Array.of(0, 0, 128, 63) }));
  const cut = sink.cut(7);
  assert.equal(cut.stopOutputFrame, 128);
  assert.equal(cut.discardedSpans[0].sourceFrames, 1);
  sink.render(out);
  assert.ok(out.every(x => x === 0));
});

test('ring wraps, enforces time capacity atomically and interpolates across packet boundaries', () => {
  const sink = createPcmRingEngine({ outputRate: 48000, maxQueuedSec: 0.001 });
  const samples = Float32Array.from({ length: 24 }, (_, i) => i / 64);
  assert.ok(sink.appendChunk({ ...media, samples }));
  assert.equal(sink.appendChunk({ ...media, samples }), false);
  const out = new Float32Array(32);
  const rendered = [];
  for (let i = 0; i < 5; i++) {
    rendered.push(...sink.render(out).spans);
    assert.deepEqual([...out], Array.from({ length: 32 }, (_, n) => (32 * i + n) / 128));
    const next = Float32Array.from({ length: 16 }, (_, n) => (24 + i * 16 + n) / 64);
    assert.ok(sink.appendChunk({ ...media, chunkId: 'next-' + i, samples: next }));
  }
  assert.equal(rendered.reduce((sum, s) => sum + s.sourceFrames, 0), 80);
  assert.equal(sink.getSnapshot().queuedSec, 0.001);
});
