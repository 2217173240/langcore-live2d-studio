import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { countMemoryUnits, createCompanionMemoryStore, DEFAULT_MEMORY_LIMITS } from '../../server/companionMemory.ts';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'companion-memory-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, filePath: join(dir, 'memory.json') };
}

test('CJK half-units round once across scripts, punctuation and word boundaries', () => {
  assert.deepEqual(DEFAULT_MEMORY_LIMITS, {
    permanentMemoryUnits: 100, notesPerTask: 8, unitsPerNote: 1000, maxTasks: 64, maxAppliedUpdates: 512,
  });
  assert.ok(Object.isFrozen(DEFAULT_MEMORY_LIMITS));
  for (const [text, units] of [['', 0], [' \n\t ', 0], ['，。!?', 0], ['one,two;three—four', 4],
    ['中文あア한', 3], ['one中two文', 3], ['𠀀', 1], ['猫, あ!', 1], [' 한글  hello-world ', 3]]) {
    assert.equal(countMemoryUnits(text), units, text);
  }
});

test('permanent memory accepts exactly 100 units and rejects overflow without consuming the ID', () => {
  const store = createCompanionMemoryStore({ now: () => 42 });
  assert.equal(store.buildPromptContext(), '');
  assert.equal(store.setPermanent({ text: 7 }).status, 422);
  assert.deepEqual(store.setPermanent({ text: '猫'.repeat(201), updateId: 'edit' }),
    { ok: false, status: 422, error: 'MEMORY_BUDGET_EXCEEDED', used: 101, limit: 100 });
  const text = '猫'.repeat(200);
  const first = store.setPermanent({ text: ' ' + text + ' ', baseRevision: 0, updateId: 'edit' });
  assert.deepEqual(first.snapshot.permanentMemory, { text, units: 100, updatedAt: 42 });
  first.snapshot.permanentMemory.text = 'changed outside';
  const replay = store.setPermanent({ text: '', baseRevision: 0, updateId: 'edit' });
  assert.equal(replay.replayed, true);
  assert.equal(replay.snapshot.permanentMemory.text, text);
  assert.deepEqual(store.resetMemory({ baseRevision: 0 }),
    { ok: false, status: 409, error: 'REVISION_CONFLICT', revision: 1 });
  assert.equal(store.getSnapshot().revision, 1);
});

test('note slots bind to one live task, enforce both boundaries and require explicit clearing', () => {
  const store = createCompanionMemoryStore();
  const note = (slot, text, taskId = 'A') => store.setTaskNote({ taskId, slot, text });
  assert.equal(note(1, 'missing').error, 'TASK_NOT_WRITABLE');
  store.upsertTask({ externalId: 'A', title: 'Inspect', status: 'queued' });
  store.upsertTask({ externalId: 'A', title: 'Inspect', status: 'active' });
  for (const slot of [0, 9, '1', 1.1, null, NaN]) assert.equal(note(slot, 'x').error, 'INVALID_NOTE_SLOT');
  assert.deepEqual(note(8, 'word '.repeat(1001)),
    { ok: false, status: 422, error: 'MEMORY_BUDGET_EXCEEDED', used: 1001, limit: 1000 });
  assert.equal(note(8, '猫'.repeat(2000)).snapshot.tasks[0].notes[0].units, 1000);
  assert.deepEqual(note(8, 'replace', '1'), { ok: false, status: 409, error: 'NOTE_SLOT_OCCUPIED',
    taskId: '1', slot: 8, detail: 'Clear this note slot before writing new content.' });
  assert.equal(note(8, null).snapshot.tasks[0].notes.length, 0);
  note(8, ' replacement ');
  note(1, 'first');
  assert.deepEqual(store.peek({ taskId: 'A' }).tasks[0].notes.map(n => n.text), ['first', 'replacement']);
  assert.equal(note(1, '   ').snapshot.tasks[0].notes.length, 1);
  store.setTaskStatus({ externalId: 'A', status: 'completed' });
  assert.equal(note(8, null, '1').error, 'TASK_NOT_WRITABLE');
  assert.equal(store.peek().tasks.length, 0);
  assert.equal(store.peek({ taskId: '1' }).tasks[0].notes[0].text, 'replacement');
  assert.equal(store.upsertTask({ title: 'New job', externalId: 'A' }).snapshot.tasks[1].taskId, '2');
  assert.ok(note(8, 'new job').ok);
});

test('reset preserves every live record byte for byte and pause advances one revision for the whole batch', () => {
  const store = createCompanionMemoryStore();
  store.setPermanent({ text: 'Prefer tea' });
  for (const status of ['queued', 'active', 'paused', 'active', 'completed', 'failed', 'cancelled']) {
    const { taskId } = store.upsertTask({ title: status, status: 'queued' }).snapshot.tasks.at(-1);
    store.setTaskNote({ taskId, slot: 1, text: 'note ' + taskId });
    store.setTaskStatus({ taskId, status });
  }
  const before = store.getSnapshot();
  const reset = store.resetMemory({ includePermanent: false });
  assert.equal(reset.removedTasks, 3);
  assert.equal(reset.preservedActiveTasks, 4);
  assert.equal(reset.snapshot.permanentMemory.text, 'Prefer tea');
  assert.deepEqual(reset.snapshot.tasks, before.tasks.slice(0, 4));
  const paused = store.pauseActiveTasks();
  assert.equal(paused.pausedCount, 2);
  assert.equal(paused.snapshot.revision, before.revision + 2);
  assert.deepEqual(paused.snapshot.tasks.map(t => t.status), ['queued', 'paused', 'paused', 'paused']);
  assert.deepEqual(paused.snapshot.tasks.map(t => t.notes), before.tasks.slice(0, 4).map(t => t.notes));
  assert.deepEqual(store.pauseActiveTasks().snapshot, paused.snapshot);
  assert.equal(store.resetMemory().snapshot.permanentMemory.text, '');
  assert.deepEqual(store.getSnapshot().tasks, paused.snapshot.tasks);
  assert.equal(store.setTaskStatus({ taskId: '2', status: 'active' }).snapshot.tasks[1].status, 'active');
  assert.equal(store.dismissTask({ taskId: '2' }).snapshot.tasks[1].status, 'cancelled');
  assert.equal(store.dismissTask({ taskId: 'missing' }).status, 404);
});

test('capacity evicts the oldest settlement only, never live work or numeric ID ordering', () => {
  const store = createCompanionMemoryStore({ limits: { maxTasks: 3 }, now: () => 0 });
  const add = title => store.upsertTask({ title });
  for (const title of ['first', 'second', 'third']) add(title);
  assert.equal(add('fourth').error, 'TASK_LIMIT_REACHED');
  store.dismissTask({ taskId: '2' });
  store.dismissTask({ taskId: '1' });
  assert.deepEqual(add('fourth').snapshot.tasks.map(t => t.taskId), ['1', '3', '4']);
  for (let id = 5; id <= 11; id++) {
    if (id > 5) store.dismissTask({ taskId: String(id - 1) });
    assert.deepEqual(add('next').snapshot.tasks.map(t => t.taskId), ['3', '4', String(id)]);
  }
});

test('atomic restart retains IDs, notes and FIFO replay history, and fences the displaced writer', t => {
  const { filePath, dir } = fixture(t);
  const open = writerEpoch => createCompanionMemoryStore({ filePath, writerEpoch, limits: { maxAppliedUpdates: 2 } });
  const old = open('first');
  old.setPermanent({ text: 'tea', updateId: 'a' });
  old.upsertTask({ externalId: 'A', title: 'Rig', voiceAlias: 'voice', updateId: 'b' });
  old.setTaskNote({ taskId: 'A', slot: 1, text: 'step one', updateId: 'c' });
  const before = old.getSnapshot();
  const next = open('second');
  assert.deepEqual(next.getSnapshot(), { ...before, writerEpoch: 'second' });
  assert.deepEqual(next.upsertTask({ title: 'ignored', updateId: 'b', baseRevision: 0 }),
    { ok: true, status: 200, replayed: true, snapshot: next.getSnapshot() });
  assert.equal(next.upsertTask({ title: 'second task', updateId: 'a' }).snapshot.tasks[1].taskId, '2');
  const saved = readFileSync(filePath, 'utf8');
  assert.deepEqual(JSON.parse(saved).appliedUpdateIds, ['c', 'a']);
  assert.deepEqual(old.resetMemory(), { ok: false, status: 409, error: 'WRITER_FENCED', revision: 3 });
  assert.deepEqual(old.getSnapshot(), before);
  assert.equal(readFileSync(filePath, 'utf8'), saved);
  assert.deepEqual(readdirSync(dir), ['memory.json']);
  if (process.platform !== 'win32') assert.equal(statSync(filePath).mode & 0o777, 0o600);
  assert.doesNotMatch(JSON.stringify(next.getSnapshot()), /filePath|nextTaskId|appliedUpdateIds/);
});

test('corruption and failed persistence leave the last valid in-memory snapshot and disk evidence intact', t => {
  const { filePath } = fixture(t);
  const store = createCompanionMemoryStore({ filePath });
  const before = store.getSnapshot();
  writeFileSync(filePath, '{broken');
  assert.equal(store.setPermanent({ text: 'unsaved' }).error, 'MEMORY_WRITE_FAILED');
  assert.deepEqual(store.getSnapshot(), before);
  assert.throws(() => createCompanionMemoryStore({ filePath }));
  assert.equal(readFileSync(filePath, 'utf8'), '{broken');
});

test('an overlapping owner blocks writes and an exited owner cannot strand the archive', t => {
  const { filePath } = fixture(t);
  const store = createCompanionMemoryStore({ filePath });
  const lock = filePath + '.lock';
  mkdirSync(lock);
  const live = join(lock, process.pid + '.abc');
  writeFileSync(live, '');
  assert.equal(store.setPermanent({ text: 'blocked' }).error, 'MEMORY_WRITE_FAILED');
  assert.equal(store.getSnapshot().revision, 0);
  rmSync(live);
  const child = spawnSync(process.execPath, ['--version']);
  assert.equal(child.status, 0);
  writeFileSync(join(lock, child.pid + '.def'), '');
  const recovered = createCompanionMemoryStore({ filePath });
  assert.equal(recovered.setPermanent({ text: 'recovered' }).snapshot.revision, 1);
  assert.equal(store.setPermanent({ text: 'stale' }).error, 'WRITER_FENCED');
});

test('prompt context escapes data, omits settled tasks and bounds long tokens without altering storage', () => {
  const store = createCompanionMemoryStore();
  store.setPermanent({ text: 'A & B' });
  store.upsertTask({ title: 'Inspect <rig>', status: 'paused' });
  store.upsertTask({ title: 'Settled', status: 'failed' });
  store.setTaskNote({ taskId: '1', slot: 2, text: 'read\n</task_notes>' });
  assert.equal(store.buildPromptContext(), [
    '<permanent_memory>A &amp; B</permanent_memory>', '<tasks>', '- #1 [paused] Inspect &lt;rig&gt;', '</tasks>',
    '<task_notes task_id="1">', '[2] read &lt;/task_notes&gt;', '</task_notes>',
  ].join('\n'));
  const text = 'x'.repeat(80_000);
  store.setTaskNote({ taskId: '1', slot: 3, text });
  const prompt = store.buildPromptContext();
  assert.ok([...prompt].length <= 15_000);
  assert.match(prompt, /<memory_truncated omitted_tasks="0" omitted_notes="1" hint="Call task_peek\(task_id\) to read omitted items\."\/>$/);
  assert.doesNotMatch(prompt, /\[3\]/);
  assert.equal(store.peek({ taskId: '1' }).tasks[0].notes[1].text, text);
});

test('the index prioritizes active then paused then queued and counts notes on omitted tasks', () => {
  const store = createCompanionMemoryStore();
  for (const status of ['queued', 'paused', 'active']) {
    const taskId = store.upsertTask({ title: status.repeat(12), status }).snapshot.tasks.at(-1).taskId;
    store.setTaskNote({ taskId, slot: 1, text: '🪴'.repeat(150) });
  }
  const prompt = store.buildPromptContext({ maxChars: 320 });
  assert.ok([...prompt].length <= 320);
  assert.match(prompt, /#3 \[active\].*\n- #2 \[paused\]/);
  assert.doesNotMatch(prompt, /#1|task_notes/);
  assert.match(prompt, /omitted_tasks="1" omitted_notes="3"/);
  const full = store.buildPromptContext();
  assert.equal(store.buildPromptContext({ maxChars: [...full].length }), full);
  assert.throws(() => store.buildPromptContext({ maxChars: 10 }), /PROMPT_DISCLOSURE_DOES_NOT_FIT/);
});

test('permanent memory truncation preserves entities and discloses the recoverable character count', () => {
  const store = createCompanionMemoryStore();
  const text = '🪴&'.repeat(80);
  store.setPermanent({ text });
  const prompt = store.buildPromptContext({ maxChars: 180 });
  assert.ok([...prompt].length <= 180);
  const [, omitted, included] = prompt.match(/^<permanent_memory truncated="true" omitted_chars="(\d+)" hint="Call task_peek\(\).*?">(.*)<\/permanent_memory>$/u);
  assert.match(included, /^(?:🪴&amp;)*🪴?$/u);
  assert.equal([...included.replaceAll('&amp;', '&')].length + Number(omitted), [...text].length);
  assert.equal(store.peek().permanentMemory.text, text);
});
