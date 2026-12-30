import assert from 'node:assert/strict';
import test from 'node:test';
import { createMossWire } from '../../server/mossWire.ts';
import { createCompanionMemoryStore } from '../../server/companionMemory.ts';
import { createMossLiveSimServer } from '../../scripts/experiments/moss-live-sim-server.mjs';
import { once } from 'node:events';
import { WebSocket } from 'ws';

function session(options = {}) {
  const sent = [], events = [];
  const wire = createMossWire({ ...options, send: m => sent.push(m), emit: m => events.push(m) });
  const receive = (action, data) => wire.receive({ action, data });
  wire.open();
  receive('session_attached', { session_id: 'sim', delegation: 'client', memory_scope: 'session' });
  const { tools } = sent.at(-1).session;
  function configure(names = tools.map(t => t.name)) {
    receive('session.updated', { tools: names, error: '' });
    if (wire.state === 'closing') return;
    const pcm = sample_rate => ({ format: 'pcm16', channels: 1, framing: 's16le', sample_rate });
    receive('media.configured', { error: '', playback: 'client', input_audio: pcm(16000), output_audio: pcm(48000) });
    assert.equal(wire.state, 'live');
  }
  const call = (call_id, name = 'avatar_look_at') => receive('response.function_call_arguments.done',
    { call_id, name, arguments: '{"x":0,"y":0}' });
  return { wire, sent, events, receive, configure, call, tools };
}

for (const [label, text, slots, count] of [
  ['15,829 letters', 'a'.repeat(15_829), 1, 1],
  ['1,000 16-letter words', Array(1000).fill('abcdefghijklmnop').join(' '), 1, 1],
  ['eight full CJK notes', '猫'.repeat(2000), 8, 1],
  ['64 long titles', 'a'.repeat(256), 0, 64],
]) {
  test('MOSS instructions disclose omissions and preserve the original for task_peek with ' + label, () => {
    const memory = createCompanionMemoryStore();
    for (let i = 0; i < count; i++) assert.ok(memory.upsertTask({ title: slots ? 'note task' : text }).ok);
    for (let slot = 1; slot <= slots; slot++) assert.ok(memory.setTaskNote({ taskId: '1', slot, text }).ok);
    const { instructions } = session({ memoryContext: memory.buildPromptContext }).sent[1].session;
    assert.ok([...instructions].length <= 15_500);
    const visible = instructions.match(/^- #/gm)?.length ?? 0;
    const notes = instructions.match(/^\[\d+\]/gm)?.length ?? 0;
    assert.equal(visible, slots ? 1 : 56);
    assert.equal(notes, slots === 8 ? 7 : 0);
    assert.ok(instructions.endsWith('<memory_truncated omitted_tasks="' + (count - visible) +
      '" omitted_notes="' + (slots - notes) + '" hint="Call task_peek(task_id) to read omitted items."/>'));
    for (let i = 1; i <= count; i++) {
      const task = memory.peek({ taskId: String(i) }).tasks[0];
      if (!slots) assert.equal(task.title, text);
      else assert.deepEqual(task.notes.map(n => n.text), Array(slots).fill(text));
    }
  });
}

test('wire guards the final codepoint count even when given a raw or misbehaving context', () => {
  let budget;
  const { sent } = session({ memoryContext: ({ maxChars }) => '🪴'.repeat(budget = maxChars) });
  assert.equal([...sent[1].session.instructions].length, 15_500);
  assert.throws(() => session({ memoryContext: 'a'.repeat(budget + 1) }), /MOSS_INSTRUCTIONS_TOO_LONG/);
  assert.throws(() => session({ memoryContext: () => '🪴'.repeat(budget + 1) }), /MOSS_INSTRUCTIONS_TOO_LONG/);
});

test('simulator accepts exactly 16,000 Unicode codepoints and rejects one more', async t => {
  const sim = await createMossLiveSimServer();
  const ws = new WebSocket(sim.url);
  t.after(async () => { ws.terminate(); await sim.close(); });
  await once(ws, 'open');
  async function request(value) {
    ws.send(JSON.stringify(value));
    return JSON.parse((await once(ws, 'message'))[0]).data;
  }
  await request({ action: 'attach_session', session_id: null, memory_scope: 'session', delegation: { type: 'client' } });
  const update = n => request({ action: 'session.update',
    session: { instructions: '🪴'.repeat(n), scenario: { preset: 'normal' }, tools: [] } });
  assert.equal((await update(16_001)).error, 'invalid_session');
  assert.equal((await update(16_000)).error, '');
});

test('each wire advertises only its own safe presets, with explicit tool routing', () => {
  const { tools, configure } = session({ expressions: ['happy', 'happy', 'nod-2', 'not valid', 'a'.repeat(65)] });
  assert.equal(tools.length, 4);
  for (const tool of tools) assert.match(tool.description, /USE FOR: .+DO NOT USE FOR: /);
  const expression = list => list.find(t => t.name === 'avatar_express').parameters.properties.expression;
  assert.deepEqual(expression(tools), { type: 'string', enum: ['happy', 'nod-2'] });
  assert.deepEqual(expression(session().tools), { type: 'string' });
  configure();
});

test('an empty expression set removes both advertisement and execution and requires an exact echo', () => {
  const { tools, configure, events, call } = session({ expressions: [] });
  assert.deepEqual(tools.map(t => t.name), ['avatar_gesture', 'avatar_look_at', 'avatar_capabilities']);
  configure();
  call('invalid', 'avatar_express');
  assert.equal(events.some(m => m.data?.call_id === 'invalid'), false);
  const mismatch = session({ expressions: [] });
  mismatch.configure([...tools.map(t => t.name), 'avatar_express']);
  assert.equal(mismatch.wire.state, 'closing');
  assert.equal(mismatch.events.at(-2).code, 'HANDSHAKE_REJECTED');
});

test('over-budget calls are answered once without execution or duplicate continuation', () => {
  const { wire, configure, sent, events, receive, call } = session();
  configure();
  for (const id of ['1', '2', '3', '4', '5', '5']) call(id);
  assert.deepEqual(events.filter(m => m.data?.call_id).map(m => m.data.call_id), ['1', '2', '3', '4']);
  assert.deepEqual(events.at(-1), { type: 'voice:error', code: 'RATE_LIMITED' });
  const output = sent.at(-1);
  assert.deepEqual(output, { action: 'conversation.item.create', item: {
    type: 'function_call_output', call_id: '5', output: JSON.stringify({ error: 'RATE_LIMITED' }),
  } });
  assert.equal(wire.toolResult('5', {}), false);
  for (let i = 0; i < 2; i++) receive('conversation.item.created', { item: output.item });
  assert.equal(sent.filter(m => m.action === 'response.create').length, 1);
});

test('each turn boundary resets the configured budget and duplicate creation cannot replenish it', () => {
  const { configure, receive, call, events } = session({ maxToolsPerTurn: 1 });
  configure();
  const ids = { run_id: 'run', turn_id: 'turn' };
  call('before');
  receive('response.created', ids);
  call('created');
  receive('response.created', ids);
  call('blocked');
  receive('response.ended', ids);
  call('ended');
  receive('response.interrupted', ids);
  call('interrupted');
  assert.deepEqual(events.filter(m => m.data?.call_id).map(m => m.data.call_id),
    ['before', 'created', 'ended', 'interrupted']);
});
