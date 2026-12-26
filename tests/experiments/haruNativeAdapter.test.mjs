import test from 'node:test';
import assert from 'node:assert/strict';
import { createHaruNativePcmAdapter, HARU_NATIVE_CAPABILITIES } from '../../scripts/experiments/haru-native-pcm-adapter.mjs';

const encoder = new TextEncoder();
function wire(kind, payload) {
  const out = new Uint8Array(5 + payload.length);
  out[0] = kind;
  new DataView(out.buffer).setUint32(1, payload.length, true);
  out.set(payload, 5);
  return out;
}
const json = (kind, value) => wire(kind, encoder.encode(JSON.stringify(value)));
const assets = json(0x13, { precision: 'int8', default_language: 'zh' });
const hello = json(0x10, { sample_rate: 48000, frame_samples: 6400, step_ms: 35 });
function frame(index, values = [-1, 1, 0.5]) {
  const out = new Uint8Array(8 + 6400 * 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, index, true);
  view.setFloat32(4, 30, true);
  for (let i = 0; i < values.length; i++) view.setFloat32(8 + 4 * i, values[i], true);
  return wire(0x11, out);
}
function combine(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}
function fixture() {
  const calls = [], evidence = [];
  let terminal = null;
  const player = {
    sampleRate: 48000,
    begin(g) { calls.push(['begin', g]); return true; },
    append(g, s, samples) { calls.push(['append', g, s, samples]); return true; },
    end() { assert.fail('Haru socket has no generated response end event'); },
    cancel() { calls.push(['cut']); return { kind: 'cut', generation: 1 }; },
    observe() { return { terminal }; },
  };
  const adapter = createHaruNativePcmAdapter({ player, onEvidence: e => evidence.push(e) });
  return { adapter, calls, evidence, setTerminal(value) { terminal = value; } };
}

test('Haru 48 kHz framing: partial header/payload and coalesced messages; PCM floats map to 16-bit', () => {
  const { adapter, calls, evidence } = fixture();
  const stream = combine(assets, json(0x15, { seq: 1, ok: true }), hello, frame(0), wire(0x12, encoder.encode('你好')), frame(1));
  assert.equal(HARU_NATIVE_CAPABILITIES.mode, 'native-duplex');
  assert.equal(HARU_NATIVE_CAPABILITIES.output.rate, 48000);
  for (let start = 0; start < stream.length; start += 7) assert.equal(adapter.event(stream.subarray(start, start + 7)), true);
  assert.equal(adapter.ready, true);
  assert.deepEqual(calls[0], ['begin', 1]);
  assert.deepEqual(calls[1].slice(0, 3), ['append', 1, 0]);
  assert.equal(calls[1][3].length, 6400);
  assert.deepEqual([...calls[1][3].slice(0, 3)], [-32768, 32767, 16384]);
  assert.deepEqual(calls[2].slice(0, 3), ['append', 1, 1]);
  assert.equal(evidence.find(x => x.kind === 'transcript').text, '你好');
  assert.equal(evidence.some(x => x.kind === 'audible' || x.kind === 'playback.completed'), false);
});

test('Haru rejects wrong HELLO, frame before ready, malformed JSON, giant length, wrong kind', () => {
  const giant = Uint8Array.from([0x13, 0xff, 0xff, 0xff, 0xff]);
  for (const parts of [
    [assets, json(0x10, { sample_rate: 24000, frame_samples: 3200, step_ms: 30 })],
    [assets, frame(0)],
    [wire(0x13, encoder.encode('{'))],
    [giant],
    [wire(0x01, Uint8Array.of(0))],
  ]) {
    const { adapter, calls } = fixture();
    assert.equal(adapter.event(combine(...parts)), false);
    assert.equal(adapter.outputGated, true);
    assert.deepEqual(calls, [['cut']]);
  }
});

test('Haru duplicate frame / sequence gap / NaN cause immediate fail-closed', () => {
  for (const bad of [frame(0), frame(2), frame(1, [NaN])]) {
    const { adapter, calls } = fixture();
    assert.equal(adapter.event(combine(assets, hello, frame(0))), true);
    assert.equal(adapter.event(bad), false);
    assert.equal(adapter.event(frame(1)), false);
    assert.deepEqual(calls.at(-1), ['cut']);
  }
});

test('Haru hard cut discards partial frame, closes gate; EOF marks truncation without server cancel', () => {
  const { adapter, calls } = fixture();
  const packet = frame(0);
  adapter.event(combine(assets, hello, packet.subarray(0, 30)));
  adapter.hardCut();
  assert.equal(adapter.event(packet.subarray(30)), false);
  assert.equal(adapter.event(frame(0)), false);
  assert.deepEqual(calls, [['cut']]);
  const eof = fixture();
  eof.adapter.event(combine(assets, hello, packet.subarray(0, 30)));
  eof.adapter.close();
  assert.equal(eof.evidence.at(-1).reason, 'truncated-stream');
});

test('Haru renderer loss makes later audio invalid, replay never advances index', () => {
  const { adapter, calls, setTerminal } = fixture();
  adapter.event(combine(assets, hello));
  assert.equal(adapter.event(frame(0), { replayed: true }), false);
  assert.equal(adapter.event(frame(0)), true);
  setTerminal({ kind: 'cut', generation: 1 });
  adapter.observe();
  assert.equal(adapter.event(frame(1)), false);
  assert.deepEqual(calls.at(-1), ['cut']);
});
