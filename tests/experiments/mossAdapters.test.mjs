import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMossPcmAdapter, MOSS_CAPABILITIES } from '../../scripts/experiments/moss-pcm-adapter.mjs';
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
