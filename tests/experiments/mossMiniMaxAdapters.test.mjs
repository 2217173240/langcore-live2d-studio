import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMossPcmAdapter, MOSS_CAPABILITIES } from '../../scripts/experiments/moss-pcm-adapter.mjs';
import { createMiniMaxPcmAdapter, MINIMAX_CAPABILITIES, requireMiniMaxMode, buildMiniMaxAsrForm, createMiniMaxSseDecoder, createMiniMaxAsrProjection, createMiniMaxTextProjection } from '../../scripts/experiments/minimax-pcm-adapter.mjs';
function player(sampleRate) {
  const calls = [];
  let terminal = null;
  return {
    sampleRate, calls, begin(g) {
      calls.push(['begin', g]);
      return true;
    }, append(g, s, p) {
      calls.push(['append', g, s, ...p]);
      return true;
    }, end(g) {
      calls.push(['end', g]);
      return true;
    }, cancel() {
      calls.push(['cancel']);
      return null;
    }, observe() {
      return { terminal };
    }, drain(g) {
      terminal = { generation: g, kind: 'drained' };
    }
  };
}
const m = (action, data = {}) => ({ action, data });
function moss() {
  const p = player(48000), e = [], t = [], a = createMossPcmAdapter({ player: p, onEvidence: v => e.push(v), onTask: v => t.push(v) });
  a.event(m('session_attached', { session_id: 's', memory_scope: 'session', delegation: 'client' }));
  a.event(m('session.updated'));
  return { p, e, t, a };
}
const run = { run_id: 'r', turn_id: 't' };
const chunk = { ...run, chunk_id: 'c' };
const bytes = new Uint8Array([0, 128, 255, 127]);
function start(a, r = run) {
  assert.equal(a.event(m('response.created', r)), true);
  assert.equal(a.event(m('response.audio.started', r)), true);
}
test('MOSS ordered binary identity 48 kHz; duplicate and stale frames not queued; done != played', () => {
  const { a, p, e } = moss();
  start(a);
  assert.equal(a.event(m('response.audio.context', chunk)), true);
  assert.equal(a.event(bytes), true);
  assert.deepEqual(p.calls, [['begin', 1], ['append', 1, 0, -32768, 32767]]);
  assert.equal(a.event(m('response.audio.context', chunk)), false);
  assert.equal(a.event(bytes), false);
  assert.equal(a.event(m('response.audio.done', run)), true);
  assert.equal(e.some(x => x.kind === 'digital-drained'), false);
  p.drain(1);
  a.observe();
  assert.equal(e.some(x => x.kind === 'digital-drained'), true);
  assert.equal(e.some(x => x.kind === 'receipt-required'), true);
  assert.equal(MOSS_CAPABILITIES.output.rate, 48000);
});
test('MOSS stop isolates a stale chunk and new run; no generation alias', () => {
  const { a, p } = moss();
  start(a);
  a.event(m('response.audio.stop', run));
  const other = { run_id: 'r2', turn_id: 't2' };
  start(a, other);
  assert.equal(a.event(m('response.audio.context', chunk)), false);
  assert.equal(a.event(bytes), false);
  a.event(m('response.audio.context', { ...other, chunk_id: 'c2' }));
  assert.equal(a.event(bytes), true);
  assert.deepEqual(p.calls.at(-1), ['append', 2, 0, -32768, 32767]);
});
test('MOSS orphan binary and mismatched next frame fail closed', () => {
  for (const bad of [false, true]) {
    const { a, p } = moss();
    start(a);
    if (bad)
      a.event(m('response.audio.context', chunk));
    assert.equal(a.event(bad ? m('response.audio.done', run) : bytes), false);
    assert.equal(a.outputGated, true);
    assert.deepEqual(p.calls.at(-1), ['cancel']);
  }
});
test('MOSS transcript snapshots and delegation IDs independent of speech cut', () => {
  const { a, t, e } = moss();
  a.event(m('input.transcript.updated', { text: '你' }));
  a.event(m('input.transcript.updated', { text: '你好' }));
  assert.deepEqual(e.filter(x => x.kind === 'transcript').map(x => [x.mode, x.text]), [['snapshot', '你'], ['snapshot', '你好']]);
  const d = { event_id: 'ev', delegation: { id: 'd', type: 'delegation', target: 'client' }, owner_turn_id: 't', objective: 'fixture', purpose: 'task' };
  assert.equal(a.event(m('session.delegation.created', d)), true);
  assert.equal(a.event(m('session.delegation.created', d)), false);
  start(a);
  assert.equal(a.event(m('response.audio.context',chunk)),true);
  a.hardCut();
  assert.equal(a.event(bytes),false);
  assert.equal(a.event(m('response.audio.started',run)),false);
  assert.equal(t.length, 1);
  assert.equal(a.event(m('session.delegation.cancelled', { event_id: 'e2', delegation_id: 'd' })), true);
  assert.equal(a.event(m('session.delegation.cancelled', { event_id: 'e2', delegation_id: 'd' })), false);
  assert.equal(t.at(-1).taskId, 'd');
});
function mm(verified = true) {
  const p = player(24000), e = [], a = createMiniMaxPcmAdapter({ player: p, pcm16leVerified: verified, onEvidence: v => e.push(v) });
  a.event({ event: 'connected_success' });
  a.event({ event: 'task_started' });
  return { p, e, a };
}
test('MiniMax cascade guard and unverified PCM rejection', () => {
  assert.equal(MINIMAX_CAPABILITIES.mode, 'cascade');
  assert.throws(() => requireMiniMaxMode('native-duplex'));
  assert.equal(mm(false).a.outputGated, true);
});
test('MiniMax hex, format, failure, is_final distinct from audible', () => {
  const { a, p, e } = mm();
  assert.equal(a.event({ event: 'task_continued', data: { audio: '0080ff7f' }, extra_info: { audio_sample_rate: 24000, audio_format: 'pcm', audio_channel: 1 }, is_final: false }), true);
  assert.deepEqual(p.calls.at(-1), ['append', 1, 0, -32768, 32767]);
  assert.equal(a.event({ event: 'task_continued', data: null, is_final: true }), true);
  assert.deepEqual(p.calls.at(-1), ['end', 1]);
  assert.equal(e.at(-1).kind, 'server-audio-done');
  assert.equal(a.event({ event: 'task_continued', data: { audio: '0000' } }), false);
  for (const v of [{ event: 'task_continued', data: { audio: 'zzzz' } }, { event: 'task_continued', data: { audio: '00' } }, { event: 'task_continued', extra_info: { audio_sample_rate: 48000 } }, { event: 'task_failed' }]) {
    const { a } = mm();
    assert.equal(a.event(v), false);
    assert.equal(a.outputGated, true);
  }
});
test('MiniMax WAV multipart and split UTF-8/SSE ASR deltas', () => {
  const wav = new Uint8Array(46), dv = new DataView(wav.buffer), enc = new TextEncoder();
  wav.set(enc.encode('RIFF'));
  dv.setUint32(4, 38, true);
  wav.set(enc.encode('WAVEfmt '), 8);
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, 16000, true);
  dv.setUint32(28, 32000, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  wav.set(enc.encode('data'), 36);
  dv.setUint32(40, 2, true);
  const form = buildMiniMaxAsrForm(wav);
  assert.equal(form.get('model'), 'asr-1.0');
  assert.equal(form.get('file').type, 'audio/wav');
  assert.throws(() => buildMiniMaxAsrForm(bytes));
  assert.throws(() => buildMiniMaxAsrForm(wav.subarray(0, 45)));
  dv.setUint16(20, 6, true); // compressed code cannot pass PCM duration validation
  assert.throws(() => buildMiniMaxAsrForm(wav));
  dv.setUint16(20, 1, true);
  dv.setUint32(40, 500000, true);
  assert.throws(() => buildMiniMaxAsrForm(wav));
  const asr = createMiniMaxAsrProjection(), decoder = createMiniMaxSseDecoder(v => assert.equal(asr.event(v), true));
  const data = new TextEncoder().encode('data: {"index":0,"delta":"你","finish":false}\r\n\r\ndata: {"index":1,"delta":"好","finish":true,"duration":1.2}\n\n');
  for (const b of data)
    decoder.push(Uint8Array.of(b));
  decoder.end();
  assert.deepEqual(asr.observe(), { text: '你好', done: true, duration: 1.2 });
  assert.equal(asr.event({ index: 2, delta: 'x', finish: false }), false);
});
test('MiniMax text tool partials never dispatch; complete valid proposal only; preserves reasoning', () => {
  const t = [], p = createMiniMaxTextProjection({ onTask: v => t.push(v) });
  const ev = (delta, finish_reason = null) => ({ id: 'completion', choices: [{ index: 0, delta, finish_reason }] });
  p.event(ev({ reasoning_content: 'r', tool_calls: [{ index: 0, id: 'call', function: { name: 'search', arguments: '{"x":' } }] }));
  assert.equal(t.length, 0);
  p.event(ev({ tool_calls: [{ index: 0, function: { arguments: '1}' } }] }, 'tool_calls'));
  assert.equal(t.length, 1);
  assert.deepEqual(t[0].args, { x: 1 });
  assert.equal(p.observe().reasoning, 'r');
  const bad = createMiniMaxTextProjection({ onTask: () => assert.fail('invalid tool executed') });
  assert.equal(bad.event(ev({ tool_calls: [{ index: 0, id: 'c', function: { name: 'search', arguments: '{' } }] }, 'tool_calls')), false);
});
