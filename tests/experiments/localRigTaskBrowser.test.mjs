import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { browserTest } from '../helpers/browser.mjs';

const root = new URL('../../public/', import.meta.url);
const rig = JSON.parse(await readFile(new URL('model/rig.json', root), 'utf8'));
const textures = new Set(rig.parts.map(part => part.src));
let bytes = 0;
for (const src of textures) bytes += (await stat(new URL(src, root))).size;
const expected = { modelName: rig.modelName, layers: rig.parts.length, textures: textures.size, bytes };

browserTest('a native delegation requires explicit approval, survives a speech cut and reads each bundled texture once',
  async (t, { page, origin }) => {
    const reads = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/model/')) reads.push(path);
    });
    await page.goto(origin + '/__blank');
    const run = await page.evaluate(async () => {
      const { createLocalRigTask } = await import('/scripts/experiments/local-rig-task.mjs');
      const { createVoiceProviderHost } = await import('/scripts/experiments/voice-provider-registry.mjs');
      const host = createVoiceProviderHost(new OfflineAudioContext(1, 24000, 24000), () => true);
      const events = [];
      let cut = false;
      const task = createLocalRigTask({ onEvent(event) {
        events.push(event);
        if (event.type === 'task-progress' && event.checked === 1) {
          host.cancel();
          cut = true;
        }
      } });
      const { adapter } = host.select('openai-live', { onTask: task.onTask });
      adapter.event({ type: 'session.started', session: { id: 'local' } });
      const delegation = { type: 'session.delegation.created', offset_ms: 0,
        delegation: { type: 'delegation', id: 'inspect', target: 'client' } };
      adapter.event({ ...delegation, event_id: 'first' });
      adapter.event({ ...delegation, event_id: 'duplicate' });
      const beforeApproval = events.map(event => event.type);
      const { proposal } = events[0];
      const copyRejected = task.start({ ...proposal }) === null;
      const handle = task.start(proposal);
      const duplicate = task.start(proposal) === handle;
      const outcome = await handle.done;
      const replayRejected = task.start(proposal) === null;
      host.dispose();
      await task.close();
      return { beforeApproval, copyRejected, duplicate, replayRejected, outcome, cut, events };
    });
    assert.deepEqual(run.beforeApproval, ['task-proposed']);
    assert.ok(run.copyRejected && run.duplicate && run.replayRejected && run.cut);
    assert.deepEqual(run.outcome, { accepted: true, result: expected });
    assert.deepEqual(run.events.filter(e => e.type === 'task-progress').map(e => [e.checked, e.total]),
      Array.from({ length: textures.size }, (_, i) => [i + 1, textures.size]));
    assert.deepEqual(reads.sort(), ['/model/rig.json', ...Array.from(textures, src => new URL(src, origin).pathname)].sort());
    t.diagnostic(JSON.stringify(run.outcome));
  });

browserTest('cancel during real decoding stops further reads and an immediate retry owns the only result',
  async (t, { page, origin }) => {
    await page.goto(origin + '/__blank');
    let reads = 0;
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/model/parts/')) reads++;
    });
    const run = await page.evaluate(async () => {
      const { createLocalRigTask } = await import('/scripts/experiments/local-rig-task.mjs');
      const events = [];
      let retry, cancelled;
      const task = createLocalRigTask({ onEvent(event) {
        events.push(event);
        if (event.type === 'task-progress' && !retry) {
          cancelled = task.cancel();
          retry = task.start();
        }
      } });
      const first = task.start();
      const duplicate = task.start() === first;
      const old = await first.done;
      const fresh = await retry.done;
      await task.close();
      return { old, fresh, cancelled, duplicate, events };
    });
    assert.ok(run.cancelled && run.duplicate);
    assert.deepEqual(run.old, { accepted: false });
    assert.deepEqual(run.fresh, { accepted: true, result: expected });
    assert.equal(reads, textures.size + 1);
    assert.deepEqual(run.events.filter(e => e.type === 'task-completed').map(e => e.revision), [2]);
    assert.deepEqual(run.events.filter(e => e.type === 'task-late-result-ignored').map(e => e.revision), [1]);
    t.diagnostic(JSON.stringify({ reads, old: run.old, fresh: run.fresh }));
  });

browserTest('Qwen revisions replace pending approval and MOSS cancellation is scoped to the owning session and task',
  async (_, { page, origin }) => {
    await page.goto(origin + '/__blank');
    const run = await page.evaluate(async () => {
      const { createLocalRigTask } = await import('/scripts/experiments/local-rig-task.mjs');
      const { createVoiceProviderHost } = await import('/scripts/experiments/voice-provider-registry.mjs');
      const proposals = [];
      const task = createLocalRigTask({ onEvent(event) {
        if (event.type === 'task-proposed') proposals.push(event.proposal);
      } });
      const host = createVoiceProviderHost(new OfflineAudioContext(1, 48000, 48000), () => true);
      const { adapter: qwen } = host.select('qwen-live', { onTask: task.onTask });
      qwen.event({ type: 'session.created', session: { id: 'q' } });
      qwen.event({ type: 'session.updated', session: { id: 'q', model: 'qwen-audio-4.0-realtime-preview',
        turn_detection: { type: 'duplex' }, delegation: { type: 'client' } } });
      for (const event_id of ['one', 'two']) {
        qwen.event({ type: 'session.delegation.created', delegation_id: 'd', offset_ms: 0, event_id });
      }
      const stale = task.start(proposals[0]) === null;
      host.retire();
      const { adapter: moss } = host.select('moss', { onTask: task.onTask });
      moss.event({ action: 'session_attached', data: { session_id: 'm', memory_scope: 'session', delegation: 'client' } });
      moss.event({ action: 'session.updated' });
      moss.event({ action: 'session.delegation.created', data: { event_id: 'one', owner_turn_id: 'turn',
        delegation: { id: 'd', type: 'delegation', target: 'client' }, objective: 'Inspect the local rig' } });
      const handle = task.start(proposals[2]);
      task.onTask({ kind: 'cancelled', provider: 'moss', taskId: 'd', sessionId: 'other', ownerTurnId: 'turn' });
      const stillActive = task.start(proposals[2]) === handle;
      moss.event({ action: 'session.delegation.cancelled', data: { event_id: 'two', delegation_id: 'd' } });
      const cancelled = await handle.done;
      const retired = task.start(proposals[2]) === null;
      const approved = await task.start(proposals[1]).done;
      host.dispose();
      await task.close();
      return { stale, stillActive, cancelled, retired, approved, count: proposals.length };
    });
    assert.deepEqual(run, { stale: true, stillActive: true, cancelled: { accepted: false }, retired: true,
      approved: { accepted: true, result: expected }, count: 3 });
  });
