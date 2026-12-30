import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createServer } from 'vite';
import { WebSocket } from 'ws';
import { createCompanionMemoryStore } from '../../server/companionMemory.ts';
import { createMossWire } from '../../server/mossWire.ts';
import { voiceDevPlugin } from '../../server/voiceDevPlugin.ts';
import { createVoiceLease } from '../../server/voiceLease.ts';
import { createVoiceBridgeServer } from '../../server/voiceSession.ts';
import { createMossLiveSimServer } from '../../scripts/experiments/moss-live-sim-server.mjs';
import { until } from '../agentPlaybackBridge.mjs';

async function setup(t, options = {}, memoryRequests) {
  const sim = await createMossLiveSimServer({ chunkIntervalMs: 10, memoryRequests });
  const bridge = await createVoiceBridgeServer({ mode: 'sim', upstreamUrl: sim.url, memoryPath: null,
    getCapabilities: () => ({ expressions: [] }), ...options });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.terminate();
    await bridge.close();
    await sim.close();
  });
  async function open(dispatch = 'server') {
    const ws = new WebSocket(bridge.url + '?avatarDispatch=' + dispatch, { origin: bridge.origin });
    clients.push(ws);
    const frames = [];
    ws.on('message', (raw, binary) => { if (!binary) frames.push(JSON.parse(raw)); });
    const send = m => ws.send(JSON.stringify(m));
    const snapshots = () => frames.filter(m => m.type === 'memory:snapshot').map(m => m.memory);
    await until(() => snapshots().length);
    assert.equal(frames[frames.findIndex(m => m.type === 'voice:ready') + 1].type, 'memory:snapshot');
    return { ws, frames, snapshots, send, log: sim.sessions.at(-1) };
  }
  const url = bridge.origin + '/api/voice/memory';
  const get = () => fetch(url).then(r => r.json());
  const health = () => fetch(bridge.origin + '/api/voice/health').then(r => r.json());
  async function post(route, body, status = 200) {
    const response = await fetch(url + route, { method: 'POST', body: JSON.stringify(body) });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  }
  return { open, get, health, post, url, sim };
}

test('wire trims the XML suffix and shares a single turn limit across avatar and memory calls', () => {
  const sent = [], emitted = [];
  const wire = createMossWire({ enableMemoryTools: true, memoryContext: '  <tasks>one</tasks> \n',
    maxToolsPerTurn: 1, send: m => sent.push(m), emit: m => emitted.push(m) });
  const receive = (action, data) => wire.receive({ action, data });
  wire.open();
  receive('session_attached', { session_id: 's', delegation: 'client', memory_scope: 'session' });
  const { tools, instructions } = sent[1].session;
  assert.ok(instructions.endsWith('\n\n<tasks>one</tasks>'));
  assert.equal(tools.length, 7);
  assert.deepEqual(tools.slice(4).map(t => [t.name, t.execution_mode, t.read_only]), [
    ['memory_memorize', 'sync', false], ['task_note', 'sync', false], ['task_peek', 'async_query', true],
  ]);
  for (const tool of tools.slice(4)) assert.match(tool.description, /^USE FOR: .+DO NOT USE FOR: /);
  assert.deepEqual(tools[5].parameters.properties.slot, { type: 'integer', minimum: 1, maximum: 8 });
  assert.deepEqual(tools[5].parameters.properties.action.enum, ['set', 'clear']);
  receive('session.updated', { tools: tools.map(t => t.name), error: '' });
  const pcm = sample_rate => ({ format: 'pcm16', channels: 1, framing: 's16le', sample_rate });
  receive('media.configured', { error: '', playback: 'client', input_audio: pcm(16000), output_audio: pcm(48000) });
  assert.equal(wire.state, 'live');
  receive('response.function_call_arguments.done', { name: 'avatar_look_at', call_id: 'first', arguments: '{}' });
  receive('response.function_call_arguments.done', { name: 'memory_memorize', call_id: 'second', arguments: '{}' });
  assert.equal(emitted.at(-1).code, 'RATE_LIMITED');
  assert.deepEqual(JSON.parse(sent.at(-1).item.output), { error: 'RATE_LIMITED' });
});

for (const dispatch of ['client', 'server']) {
  test('memory tools execute on the server with avatarDispatch=' + dispatch + ' and continue after reconnect', async t => {
    const { open, get, health } = await setup(t);
    const { ws, frames, send, log, snapshots } = await open(dispatch);
    assert.equal(snapshots()[0].revision, 0);
    assert.equal((await health()).memoryRevision, 0);
    const session = log.received[1].session;
    assert.deepEqual(session.tools.map(t => t.name),
      ['avatar_gesture', 'avatar_look_at', 'avatar_capabilities', 'memory_memorize', 'task_note', 'task_peek']);
    assert.doesNotMatch(session.instructions, /<tasks>|<permanent_memory>/);
    send({ action: 'sim.control', cue: 'memory-tools' });
    await until(() => log.received.filter(m => m.action === 'response.create').length === 3);
    const outputs = log.received.filter(m => m.item).map(m => JSON.parse(m.item.output));
    assert.deepEqual(outputs[0], { ok: true, revision: 3, appliesToNextSession: true,
      permanentMemory: { text: 'Prefer short answers.', units: 3, remainingUnits: 97 } });
    assert.deepEqual(outputs[1], { ok: true, revision: 4, taskId: '1', slot: 1, action: 'set', remainingSlots: 7 });
    assert.equal(outputs[2].tasks[0].notes[0].text, 'Check rig texture count.');
    assert.equal(frames.some(m => m.action === 'response.function_call_arguments.done'), false);
    const active = await get();
    assert.equal(active.appliedMemoryRevision, 0);
    assert.equal((await health()).appliedMemoryRevision, 0);
    assert.equal(active.tasks.length, 1);
    assert.equal(active.tasks[0].status, 'active');
    assert.equal(active.tasks[0].externalId, 'A');
    await until(() => snapshots().at(-1).revision === active.revision);
    assert.deepEqual(snapshots().at(-1), active);
    assert.deepEqual(snapshots().map(m => m.revision), [0, 1, 2, 3, 4]);
    const closed = once(ws, 'close');
    send({ type: 'voice:close' });
    await closed;
    const paused = await get();
    assert.equal(paused.appliedMemoryRevision, null);
    assert.equal((await health()).appliedMemoryRevision, null);
    assert.equal(paused.tasks[0].status, 'paused');
    assert.deepEqual(paused.tasks[0].notes, active.tasks[0].notes);
    assert.deepEqual(snapshots().at(-1), paused);
    assert.equal((await health()).pausedTasks, 1);
    const next = await open(dispatch);
    assert.deepEqual(next.snapshots()[0], { ...paused, appliedMemoryRevision: paused.revision });
    assert.equal((await health()).appliedMemoryRevision, paused.revision);
    assert.ok(next.log.received[1].session.instructions.endsWith([
      '<permanent_memory>Prefer short answers.</permanent_memory>', '<tasks>',
      '- #1 [paused] Inspect the local rig', '</tasks>', '<task_notes task_id="1">',
      '[1] Check rig texture count.', '</task_notes>',
    ].join('\n')));
    next.send({ action: 'sim.control', cue: 'memory-tools' });
    await until(() => next.log.received.filter(m => m.item).length === 3);
    const retry = next.log.received.filter(m => m.item).map(m => JSON.parse(m.item.output));
    assert.equal(retry[1].error, 'NOTE_SLOT_OCCUPIED');
    assert.deepEqual((await get()).tasks.map(t => [t.taskId, t.status]), [['1', 'active']]);
  });
}

test('empty and missing task IDs return only live slot indexes and large task notes round-trip over paged tool calls', async t => {
  const memory = createCompanionMemoryStore();
  memory.setPermanent({ text: 'tea' });
  memory.upsertTask({ title: 'Done', status: 'completed' });
  memory.upsertTask({ title: 'Inspect', status: 'paused' });
  const original = '🪴'.repeat(15_829);
  memory.setTaskNote({ taskId: '2', slot: 2, text: original });
  memory.setTaskNote({ taskId: '2', slot: 8, text: 'another note' });
  const requests = [['task_peek', {}], ['task_peek', { task_id: '' }], ['task_peek', { task_id: '2' }]];
  const { open } = await setup(t, { memory }, requests);
  const { send, log } = await open();
  const query = async count => {
    send({ action: 'sim.control', cue: 'memory-tools' });
    await until(() => log.received.filter(m => m.action === 'response.create').length === count);
    return log.received.filter(m => m.item).map(m => JSON.parse(m.item.output));
  };
  assert.match(log.received[1].session.instructions, /omitted_tasks="0" omitted_notes="1"/);
  const [summary, empty, first] = await query(3);
  assert.deepEqual(summary, empty);
  assert.equal(summary.permanentMemory.text, 'tea');
  assert.equal(summary.tasks.length, 1);
  assert.equal(summary.tasks[0].taskId, '2');
  assert.deepEqual(summary.tasks[0].noteSlots, [2, 8]);
  assert.equal('notes' in summary.tasks[0], false);
  assert.equal(first.omittedNotes, 2);
  assert.match(first.hint, /task_peek/);
  assert.equal(first.nextOffset, [...first.tasks[0].notes[0].text].length);
  requests.splice(0, 3, ['task_peek', { task_id: '2', offset: first.nextOffset }],
    ['task_note', { task_id: '2', slot: 8, action: 'clear', text: '' }]);
  const [, , , second, cleared] = await query(5);
  assert.equal(first.tasks[0].notes[0].text + second.tasks[0].notes[0].text, original);
  assert.equal(second.tasks[0].notes[1].text, 'another note');
  assert.equal(second.nextOffset, undefined);
  assert.deepEqual(cleared, { ok: true, revision: 6, taskId: '2', slot: 8, action: 'clear', remainingSlots: 7 });
});

test('HTTP edits broadcast once, enforce CAS and preserve live notes through reset and client loss', async t => {
  const memory = createCompanionMemoryStore();
  memory.upsertTask({ title: 'Done', status: 'completed' });
  memory.upsertTask({ title: 'Later', status: 'queued' });
  const { open, get, post, health } = await setup(t, { memory });
  const { snapshots, send, ws } = await open();
  const edit = { baseRevision: 2, updateId: 'edit', text: '喜欢红茶' };
  assert.equal((await post('/permanent', edit)).snapshot.permanentMemory.units, 2);
  assert.equal((await post('/permanent', edit)).replayed, true);
  assert.equal((await post('/reset', { baseRevision: 2 }, 409)).error, 'REVISION_CONFLICT');
  assert.equal((await post('/note', { taskId: '2', slot: 9, text: 'x' }, 422)).error, 'INVALID_NOTE_SLOT');
  await post('/note', { taskId: '2', slot: 8, text: 'keep' });
  const reset = await post('/reset', {});
  assert.equal(reset.removedTasks, 1);
  assert.equal(reset.preservedActiveTasks, 1);
  assert.equal(reset.snapshot.tasks[0].notes[0].text, 'keep');
  await until(() => snapshots().at(-1).revision === 5);
  assert.deepEqual(snapshots().map(s => s.revision), [2, 3, 4, 5]);
  assert.equal((await post('/tasks/2/dismiss', {})).snapshot.tasks[0].status, 'cancelled');
  assert.equal((await post('/tasks/9/dismiss', {}, 404)).error, 'TASK_NOT_FOUND');
  send({ action: 'sim.control', cue: 'memory-tools' });
  await until(() => snapshots().some(s => s.tasks.some(t => t.status === 'active' && t.notes.length)));
  ws.terminate();
  await until(() => memory.getSnapshot().tasks.at(-1).status === 'paused');
  assert.deepEqual((await get()).tasks.at(-1).notes.map(n => n.slot), [1]);
  assert.equal((await health()).occupied, false);
});

test('only paused tasks resume into the queue, preserving notes and broadcasting a single revision', async t => {
  const memory = createCompanionMemoryStore();
  memory.upsertTask({ title: 'Continue', status: 'paused' });
  memory.setTaskNote({ taskId: '1', slot: 2, text: 'Keep this' });
  memory.upsertTask({ title: 'Running' });
  const { open, get, post } = await setup(t, { memory });
  const { snapshots } = await open();
  const update = { baseRevision: 3, updateId: 'resume-once' };
  await post('/tasks/2/resume', {}, 409);
  await post('/tasks/1/resume', { baseRevision: 1 }, 409);
  const { snapshot } = await post('/tasks/1/resume', update);
  assert.equal(snapshot.tasks[0].status, 'queued');
  assert.equal(snapshot.tasks[0].notes[0].text, 'Keep this');
  assert.equal(snapshot.appliedMemoryRevision, 3);
  assert.equal((await post('/tasks/1/resume', update)).replayed, true);
  await post('/tasks/1/resume', {}, 409);
  await until(() => snapshots().length === 2);
  assert.deepEqual(snapshots()[1], await get());
  assert.deepEqual(snapshots().map(s => s.revision), [3, 4]);
});

test('memory HTTP rejects foreign origins, malformed bodies, excess bytes and wrong methods without edits', async t => {
  const { url, get } = await setup(t);
  assert.equal((await fetch(url, { headers: { Origin: 'https://example.org' } })).status, 403);
  assert.equal((await fetch(url + '/reset', { method: 'POST', headers: { Origin: 'http://localhost' } })).status, 403);
  assert.equal((await fetch(url + '/reset')).status, 405);
  assert.equal((await fetch(url + '/unknown', { method: 'POST' })).status, 404);
  for (const body of ['{', 'null', '[]']) {
    assert.equal((await fetch(url + '/permanent', { method: 'POST', body })).status, 400);
  }
  const body = JSON.stringify({ text: '中'.repeat(22_000) });
  assert.equal((await fetch(url + '/permanent', { method: 'POST', body })).status, 413);
  assert.equal((await get()).revision, 0);
});

test('dismissing active work aborts its controller and blocks delivery, revision and resurrection', async t => {
  const { open, get, post } = await setup(t);
  const { send, log, frames } = await open();
  send({ action: 'sim.control', cue: 'memory-tools' });
  await until(() => frames.some(m => m.memory?.tasks[0]?.notes.length));
  assert.equal((await post('/tasks/1/dismiss', {})).snapshot.tasks[0].status, 'cancelled');
  await until(() => frames.some(m => m.event === 'task-late-result-ignored'));
  assert.equal((await get()).tasks[0].status, 'cancelled');
  assert.equal(log.appends.some(m => m.action === 'session.commentary.append'), false);
  assert.equal(frames.some(m => m.type === 'voice:error'), false);
});

test('lease preemption pauses the running revision and keeps the new lease intact', async t => {
  const voiceLease = createVoiceLease();
  const { open, get, health } = await setup(t, { voiceLease });
  const { send, ws, snapshots } = await open();
  send({ action: 'sim.control', cue: 'memory-tools' });
  await until(() => snapshots().at(-1).tasks.some(t => t.status === 'active' && t.notes.length));
  const closed = once(ws, 'close');
  voiceLease.revoke('interrupted');
  const next = voiceLease.acquire('studio', 'finite');
  await closed;
  assert.equal((await get()).tasks[0].status, 'paused');
  assert.deepEqual((await health()).lease, next);
  voiceLease.release('studio', next.epoch);
});

test('the built-in simulator enables memory by default and duration expiry pauses A with its notes', async t => {
  const bridge = await createVoiceBridgeServer({ mode: 'sim', maxDurationSec: 0.5 });
  const ws = new WebSocket(bridge.url, { origin: bridge.origin });
  t.after(async () => { ws.terminate(); await bridge.close(); });
  const closed = once(ws, 'close');
  const frames = [];
  ws.on('message', raw => {
    const frame = JSON.parse(raw);
    frames.push(frame);
    if (frame.type === 'voice:ready') ws.send(JSON.stringify({ action: 'sim.control', cue: 'memory-tools' }));
  });
  await closed;
  assert.ok(frames.some(m => m.type === 'voice:closing' && m.reason === 'duration_limit'));
  const snapshots = frames.filter(m => m.type === 'memory:snapshot').map(m => m.memory);
  assert.equal(snapshots[0].revision, 0);
  assert.equal(snapshots.at(-1).tasks[0].status, 'paused');
  assert.equal(snapshots.at(-1).tasks[0].notes[0].slot, 1);
  const health = await (await fetch(bridge.origin + '/api/voice/health')).json();
  assert.equal(health.memoryRevision, snapshots.at(-1).revision);
  assert.equal(health.pausedTasks, 1);
});

test('revision cancels A and settles B without merging notes or resurrecting late A', async t => {
  const { open, get } = await setup(t);
  const { send, frames } = await open();
  send({ action: 'sim.control', cue: 'memory-tools' });
  await until(() => frames.some(m => m.memory?.tasks[0]?.notes.length));
  send({ type: 'task:revise', taskId: 'A', objective: 'Count textures', idempotencyKey: 'new' });
  await until(() => frames.some(m => m.task?.delivery === 'acknowledged'));
  assert.deepEqual((await get()).tasks.map(t => [t.externalId, t.title, t.status, t.notes.length]),
    [['A', 'Inspect the local rig', 'cancelled', 1], ['B', 'Count textures', 'completed', 0]]);
});

test('Vite exposes loopback memory and restarts from the configured file without leaking its location', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-memory-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const memoryPath = join(dir, 'private-location.json');
  for (const first of [true, false]) {
    const vite = await createServer({ configFile: false, envFile: false, mode: 'development',
      plugins: [voiceDevPlugin({ mode: 'sim', memoryPath })],
      server: { host: '127.0.0.1', port: 0, ws: false, watch: null, hmr: false },
      optimizeDeps: { noDiscovery: true, include: [] } });
    try {
      await vite.listen();
      const origin = 'http://127.0.0.1:' + vite.httpServer.address().port;
      const url = origin + '/api/voice/memory';
      if (first) assert.equal((await fetch(url + '/permanent', { method: 'POST',
        body: JSON.stringify({ text: 'tea' }) })).status, 200);
      const memory = await (await fetch(url)).json();
      assert.equal(memory.permanentMemory.text, 'tea');
      assert.equal(memory.revision, 1);
      const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws/voice', { origin });
      const frames = [];
      ws.on('message', raw => frames.push(JSON.parse(raw)));
      try {
        await until(() => frames.some(m => m.type === 'memory:snapshot'));
        assert.equal(memory.appliedMemoryRevision, null);
        assert.deepEqual(frames.at(-1).memory, { ...memory, appliedMemoryRevision: memory.revision });
        assert.doesNotMatch(JSON.stringify(frames), /filePath|private-location|voice-memory-|\/Users\/|\/home\//);
      } finally { ws.terminate(); }
    } finally { await vite.close(); }
  }
});
