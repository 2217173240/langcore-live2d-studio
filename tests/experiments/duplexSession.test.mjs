import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createDuplexSession, createLocalAvatarBridge } from '../../scripts/experiments/duplex-session.mjs';

test('queued obsolete clips never dispatch; in-flight send precedes interrupt; duplicate callbacks cannot replay', async () => {
  const firstSend = Promise.withResolvers();
  const started = Promise.withResolvers();
  const dispatches = [];
  const session = createDuplexSession({
    avatar: {
      async perform(id) {
        dispatches.push(id);
        if (dispatches.length === 1) {
          started.resolve();
          await firstSend.promise;
        }
        return { deliveredTo: 1 };
      },
      async interrupt(id) { dispatches.push(id); return {}; },
    },
    runReadOnlyTask: async () => null,
  });
  const g1 = session.beginSpeech();
  const first = session.publishSpeech(g1, {});
  await started.promise;
  assert.equal(await session.publishSpeech(g1, {}), false);
  const g2 = session.beginSpeech();
  const queued = session.publishSpeech(g2, {});
  const stopped = session.cutSpeech();
  assert.equal(await session.publishSpeech(g2, {}), false);
  const g3 = session.beginSpeech();
  const replacement = session.publishSpeech(g3, {});
  firstSend.resolve();
  await first;
  assert.equal(await queued, false);
  await stopped;
  await replacement;
  assert.deepEqual(dispatches.map(id => id.match(/-(speech|stop)-\d+$/)[0]),
    ['-speech-1', '-stop-3', '-speech-4']);
  const close = session.close();
  assert.equal(session.close(), close);
  await close;
  assert.throws(() => session.publishSpeech(g3, {}), /closed/i);
});

test('unconfirmed prior playback blocks subsequent speech, rather than treating a failed receipt as silence', async () => {
  const calls = [];
  const session = createDuplexSession({
    avatar: {
      async perform(id) { calls.push(id); throw new Error('connection lost'); },
      async interrupt(id) { calls.push(id); return {}; },
    },
    runReadOnlyTask: async () => null,
  });
  await assert.rejects(session.publishSpeech(session.beginSpeech(), {}), /connection lost/);
  await session.cutSpeech();
  await assert.rejects(session.publishSpeech(session.beginSpeech(), {}), /dispatch uncertain/);
  assert.equal(calls.length, 2);
  await session.close();
});

test('read-only revision invalidates an earlier result even if the old task ignores abort; speech has an independent generation', async () => {
  const work = [Promise.withResolvers(), Promise.withResolvers()];
  const dispatches = [];
  const seen = [];
  const events = [];
  const session = createDuplexSession({
    avatar: {
      async perform() { dispatches.push('speak'); return {}; },
      async interrupt() { dispatches.push('cut'); return {}; },
    },
    runReadOnlyTask(input, { signal }) {
      seen.push({ input, signal });
      return work[seen.length - 1].promise;
    },
    onEvent: event => events.push(event),
  });
  const old = session.startTask({ name: '日报', format: '表格' });
  const speech = session.beginSpeech();
  await session.publishSpeech(speech, {});
  await session.cutSpeech();
  assert.equal(seen[0].signal.aborted, false);
  const next = session.reviseTask({ name: '周报' });
  await Promise.resolve();
  assert.equal(seen[0].signal.aborted, true);
  assert.deepEqual(seen[1].input, { name: '周报', format: '表格' });
  work[1].resolve('new');
  assert.deepEqual(await next.done, { accepted: true, result: 'new' });
  work[0].resolve('old');
  assert.deepEqual(await old.done, { accepted: false });
  assert.deepEqual(events.filter(e => e.type === 'task-completed').map(e => e.result), ['new']);
  assert.deepEqual(dispatches, ['speak', 'cut']);
  await session.close();
});

test('the bridge is loopback only', () => {
  for (const url of ['https://127.0.0.1', 'http://example.com', 'http://localhost@evil.invalid', 'http://localhost/other']) {
    assert.throws(() => createLocalAvatarBridge(url), /loopback/);
  }
});

test('a task-only session closes without a playback owner and ignores a late read failure', async () => {
  const started = Promise.withResolvers();
  const events = [];
  const session = createDuplexSession({
    onEvent: event => events.push(event),
    runReadOnlyTask(_, { signal }) {
      started.resolve(signal);
      return readFile(new URL('./missing-duplex-file', import.meta.url));
    },
  });
  const task = session.startTask({});
  const signal = await started.promise;
  const closing = session.close();
  assert.equal(session.close(), closing);
  await closing;
  assert.equal(signal.aborted, true);
  assert.deepEqual(await task.done, { accepted: false });
  assert.equal(events.some(e => ['task-failed', 'task-completed', 'stop-dispatched'].includes(e.type)), false);
  assert.throws(() => session.startTask({}), /closed/i);
});

test('closing from an abort listener prevents a replacement read from starting', async () => {
  const started = Promise.withResolvers();
  const reads = [];
  let closing;
  const session = createDuplexSession({
    runReadOnlyTask({ file }, { signal }) {
      reads.push(file);
      signal.addEventListener('abort', () => { closing = session.close(); });
      started.resolve();
      return readFile(new URL(file, import.meta.url));
    },
  });
  const task = session.startTask({ file: '../../package.json' });
  await started.promise;
  assert.throws(() => session.reviseTask({ file: '../../tsconfig.json' }), /closed/i);
  await closing;
  assert.deepEqual(await task.done, { accepted: false });
  assert.deepEqual(reads, ['../../package.json']);
});

test('superseded work from an abort listener never begins its read', async () => {
  const started = Promise.withResolvers();
  const reads = [];
  let nested;
  const session = createDuplexSession({
    runReadOnlyTask({ file }, { signal }) {
      reads.push(file);
      if (reads.length === 1) {
        signal.addEventListener('abort', () => { nested = session.startTask({ file: '../../AGENTS.md' }); });
        started.resolve();
      }
      return readFile(new URL(file, import.meta.url), { signal });
    },
  });
  const first = session.startTask({ file: '../../package.json' });
  await started.promise;
  const last = session.reviseTask({ file: '../../tsconfig.json' });
  assert.deepEqual(await first.done, { accepted: false });
  assert.deepEqual(await nested.done, { accepted: false });
  assert.ok((await last.done).result.byteLength > 0);
  assert.deepEqual(reads, ['../../package.json', '../../tsconfig.json']);
  await session.close();
});

test('disable voice and work cancellation are separate; reopening voice does not resurrect the retired permit', async () => {
  const work = Promise.withResolvers();
  const seen = Promise.withResolvers();
  let cuts = 0;
  const session = createDuplexSession({
    avatar: {
      async perform() { return {}; },
      async interrupt() { cuts++; return {}; },
    },
    runReadOnlyTask(_, { signal }) { seen.resolve(signal); return work.promise; },
  });
  const task = session.startTask({});
  const signal = await seen.promise;
  const generation = session.beginSpeech();
  const disable = session.disableVoice();
  assert.equal(session.disableVoice(), disable);
  assert.equal(session.cutSpeech(), disable);
  await disable;
  assert.equal(signal.aborted, false);
  assert.equal(await session.publishSpeech(generation, {}), false);
  assert.throws(() => session.beginSpeech(), /voice disabled/i);
  work.resolve('done');
  assert.deepEqual(await task.done, { accepted: true, result: 'done' });
  session.enableVoice();
  assert.equal(await session.publishSpeech(generation, {}), false);
  await session.publishSpeech(session.beginSpeech(), {});
  await session.close();
  assert.equal(cuts, 2);
});
