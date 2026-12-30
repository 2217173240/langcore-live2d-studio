import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { bridge, until } from '../agentPlaybackBridge.mjs';
import ts from 'typescript';
import { createTaskController, inspectLocalRig, createAvatarToolDispatcher } from '../../scripts/experiments/task-controller.mjs';

const spec = (taskId, revision = 1) => ({ taskId, revision, idempotencyKey: taskId + '-' + revision });

test('loopback gestures use queued clips that return to neutral without overwriting gaze', async t => {
  const { base, url } = await bridge(t);
  const ws = new WebSocket(url('studio'));
  await once(ws, 'message');
  const frames = [];
  ws.on('message', raw => frames.push(JSON.parse(raw)));
  for (const [host, gesture, axis, peak] of [
    ['localhost', 'nod', 'ParamAngleY', -12], ['127.0.0.1', 'tilt', 'ParamAngleZ', 10],
  ]) {
    const dispatch = createAvatarToolDispatcher(new URL(base).origin.replace('127.0.0.1', host));
    const call = { name: 'avatar_gesture', call_id: gesture, arguments: JSON.stringify({ gesture }) };
    assert.deepEqual(await dispatch(call), { dispatched: true });
    await dispatch(call);
    await until(() => frames.length > 0);
    const clip = frames.shift();
    assert.equal(clip.type, 'perform');
    const { version, target, track, mode, durationSec, keyframes } = clip.payload;
    assert.deepEqual([version, target, track, mode, durationSec], [1, 'primary', 'gesture', 'queue', 0.42]);
    assert.deepEqual(keyframes.map(k => k.params), [{ [axis]: 0 }, { [axis]: peak }, { [axis]: 0 }]);
    assert.equal(keyframes.at(-1).t, durationSec);
  }
  assert.deepEqual(frames, []);
});

test('the browser task controller has no static node: imports', async () => {
  const url = new URL('../../scripts/experiments/task-controller.mjs', import.meta.url);
  const source = ts.createSourceFile(url.pathname, await readFile(url, 'utf8'), ts.ScriptTarget.Latest);
  const imports = source.statements.filter(s => ts.isImportDeclaration(s) || ts.isExportDeclaration(s));
  assert.deepEqual(imports.map(s => s.moduleSpecifier?.text).filter(name => name?.startsWith('node:')), []);
});

test('independent approvals run concurrently, stopSpeech leaves both tasks and results alone', async () => {
  const running = new Set();
  const release = Promise.withResolvers();
  const both = Promise.withResolvers();
  let stops = 0;
  const tasks = createTaskController({
    stopSpeech: () => ++stops,
    async execute(task, context) {
      running.add(task.taskId);
      if (running.size === 2) both.resolve();
      await release.promise;
      return inspectLocalRig(task, context);
    },
  });
  const a = tasks.proposeTask(spec('A'));
  assert.equal(a.status, 'proposed');
  assert.equal(tasks.approveTask('A', 2), null);
  const first = tasks.approveTask('A', 1);
  assert.equal(tasks.getTask('A').status, 'approved');
  assert.equal(tasks.startTask(spec('A')), first);
  const second = tasks.startTask(spec('B'));
  await both.promise;
  tasks.stopSpeech();
  assert.equal(stops, 1);
  assert.deepEqual(['A', 'B'].map(id => tasks.getTask(id).status), ['running', 'running']);
  const cancelling = tasks.cancelTask('A');
  assert.equal(tasks.cancelTask('A'), cancelling);
  assert.equal(tasks.getTask('A').status, 'cancelling');
  assert.equal(tasks.getTask('A').delivery, 'suppressed');
  release.resolve();
  assert.equal((await cancelling).status, 'cancelled');
  assert.equal((await first.done).accepted, false);
  assert.ok((await second.done).result.layers > 0);
  assert.equal(tasks.getTask('B').status, 'succeeded');
  assert.equal(tasks.getTask('B').delivery, 'held');
});

test('revision identity persists across same-id reuse, late settlement and duplicate delivery', async () => {
  const release = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const tasks = createTaskController({
    async execute(task, context) {
      const result = await inspectLocalRig(task, context);
      if (task.revision === 1) {
        ready.resolve(context.signal);
        await release.promise;
      }
      return { ...result, revision: task.revision };
    },
  });
  const first = tasks.startTask(spec('A'));
  const signal = await ready.promise;
  assert.throws(() => tasks.reviseTask('A', spec('A', 3)), /Stale revision/);
  assert.equal(signal.aborted, false);
  const revised = tasks.reviseTask('A', spec('A', 2));
  assert.equal(revised.status, 'proposed');
  assert.equal(signal.aborted, true);
  assert.equal(tasks.startTask(spec('A')), null);
  assert.equal(await tasks.cancelTask('A', 1), null);
  assert.throws(() => tasks.startTask({ ...spec('A', 2), objective: 'changed' }), /Idempotency conflict/);
  const second = tasks.approveTask('A', 2);
  assert.equal((await second.done).accepted, true);
  release.resolve();
  assert.equal((await first.done).accepted, false);
  assert.equal(tasks.getTask('A').result.revision, 2);
  const sent = [];
  assert.equal(tasks.deliver('A', 1, message => sent.push(message)), false);
  assert.equal(tasks.deliver('A', 2, message => sent.push(message)), true);
  assert.equal(tasks.deliver('A', 2, message => sent.push(message)), false);
  assert.equal(sent.length, 1);
  assert.equal(tasks.getTask('A').delivery, 'sent');
  assert.equal(tasks.acknowledge({ delegation_id: 'A', client_event_id: 'old' }), false);
  assert.equal(tasks.acknowledge({ delegation_id: 'A', client_event_id: sent[0].event_id }), true);
  assert.equal(tasks.getTask('A').delivery, 'acknowledged');
});

test('unsettled abort reports unknown and cannot publish, even after late completion', async () => {
  const release = Promise.withResolvers();
  const started = Promise.withResolvers();
  const tasks = createTaskController({
    cancelTimeoutMs: 10,
    async execute(task, context) {
      const result = await inspectLocalRig(task, context);
      started.resolve();
      await release.promise;
      return result;
    },
  });
  const handle = tasks.startTask(spec('A'));
  await started.promise;
  const outcome = await tasks.cancelTask('A');
  assert.equal(outcome.status, 'unknown');
  release.resolve();
  assert.deepEqual(await handle.done, { accepted: false });
  assert.equal(tasks.getTask('A').delivery, 'suppressed');
  assert.equal(tasks.deliver('A', 1, assert.fail), false);
});

test('only the fixed read-only inspection runs and only counts leave the executor', async () => {
  const tasks = createTaskController();
  assert.throws(() => tasks.startTask({ ...spec('A'), operation: 'write' }), /Invalid task/);
  const handle = tasks.startTask({ ...spec('A'), path: '/untrusted', objective: 'Untrusted proposal' });
  const { result } = await handle.done;
  assert.ok(result.textures > 0 && result.layers >= result.textures);
  assert.deepEqual(Object.keys(result).sort(), ['layers', 'textures']);
  assert.equal(tasks.deliver('A', 1, () => false), false);
  assert.equal(tasks.getTask('A').delivery, 'unknown');
  assert.equal(tasks.startTask(spec('B')).taskId, 'B');
  await tasks.cancelTask('B');
  assert.equal(tasks.getTask('B').status, 'cancelled');
  assert.throws(() => createAvatarToolDispatcher('http://127.0.0.1@invalid.example'), /loopback/);
  const dispatch = createAvatarToolDispatcher('http://127.0.0.1:1');
  await assert.rejects(dispatch({ call_id: 'c', name: 'avatar_look_at', arguments: '{"x":99,"y":0}' }),
    /Unsupported avatar command/);
});

test('failed work is settled separately from failed or unconfirmed delivery', async () => {
  const tasks = createTaskController({ execute: (task, context) =>
    inspectLocalRig({ ...task, operation: 'unsupported' }, context) });
  const { done } = tasks.startTask(spec('A'));
  assert.equal((await done).status, 'failed');
  const messages = [];
  tasks.deliver('A', 1, m => messages.push(m));
  assert.equal(messages[0].status, 'failed');
  await tasks.cancelTask('A');
  assert.equal(tasks.getTask('A').delivery, 'unknown');
  assert.equal(tasks.acknowledge({ delegation_id: 'A', client_event_id: messages[0].event_id }), false);
});
