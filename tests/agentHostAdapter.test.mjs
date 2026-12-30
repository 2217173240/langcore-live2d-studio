import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentHostAdapter } from '../src/engine/agentHostAdapter.ts';

function createHost() {
  const loads = [];
  const updates = [];
  const looks = [];
  const allowed = new Set(['a', 'b']);
  const caps = {
    role: 'pet', characterId: 'a', availableCharacters: ['a', 'b', 'local'],
    expressions: ['default'], props: [{ id: 'hat', label: 'Hat', visible: true }], canRecord: true,
  };
  const frame = { canvas: { width: 200, height: 300 } };
  const adapter = new AgentHostAdapter({
    requestCharacter: (id, revision, signal) => loads.push({ id, revision, signal }),
    readCanvas: () => frame.canvas,
    readCapabilities: () => caps,
    canExposeCharacter: id => allowed.has(id),
    onCapabilitiesChanged: value => updates.push(value),
    onAppearanceChanged: value => looks.push(value),
  });
  function install(id) {
    adapter.prepareCharacter(id);
    const revision = loads.at(-1).revision;
    caps.characterId = id;
    assert.equal(adapter.markInstalled(revision), true);
    assert.equal(adapter.markDrawn(revision), true);
    return revision;
  }
  return { adapter, loads, updates, looks, caps, frame, allowed, install };
}

test('recording requires installation and an actual first draw of the selected rig', async () => {
  const { adapter, frame, loads } = createHost();
  assert.equal(adapter.ready, 'unavailable');
  assert.equal(adapter.getCanvas(), null);
  const controller = new AbortController();
  const ready = adapter.prepareCharacter('a', controller.signal);
  const { revision } = loads[0];
  assert.equal(adapter.ready, 'loading');
  assert.equal(adapter.getCanvas(), undefined);
  assert.equal(adapter.getCanvas('b'), null);
  assert.equal(adapter.markDrawn(revision), false);
  adapter.markInstalled(revision);
  assert.equal(await ready, true);
  assert.equal(adapter.ready, 'installed');
  assert.equal(adapter.getCanvas('a'), undefined);
  adapter.markDrawn(revision);
  assert.equal(adapter.ready, 'drawn');
  assert.equal(adapter.getCanvas('a'), frame.canvas);
  frame.canvas = null;
  assert.equal(adapter.getCanvas(), null);
  adapter.markUnavailable(revision);
  assert.equal(adapter.ready, 'unavailable');
  assert.equal(adapter.getCanvas(), null);
});

test('aborting a clip-only switch restores the drawn rig and rejects late load, draw and look callbacks', async () => {
  const { adapter, install, loads, frame } = createHost();
  const first = install('a');
  adapter.patchAppearance(first, { expression: 'calm' });
  const controller = new AbortController();
  const ready = adapter.prepareCharacter('b', controller.signal);
  const abandoned = loads.at(-1);
  assert.ok(abandoned.revision > first);
  adapter.onExpression('surprised', controller.signal);
  assert.equal(adapter.getCanvas('a'), null);
  controller.abort();
  assert.equal(await ready, false);
  assert.equal(abandoned.signal.aborted, true);
  assert.ok(adapter.rigRevision > abandoned.revision);
  assert.equal(adapter.markInstalled(abandoned.revision), false);
  assert.equal(adapter.markDrawn(abandoned.revision), false);
  assert.equal(adapter.patchAppearance(abandoned.revision, { expression: 'late' }), false);
  assert.equal(adapter.ready, 'drawn');
  assert.equal(adapter.getCanvas('a'), frame.canvas);
  assert.deepEqual(adapter.appearance, { persistent: { expression: 'calm' }, clip: null });
  assert.equal(adapter.prepareCharacter('b', controller.signal), false);
  assert.equal(loads.length, 2);
});

test('an interrupted clip that joined a state switch leaves persistent edits and the load intact', async () => {
  const { adapter, loads, looks, install } = createHost();
  install('a');
  const count = looks.length;
  adapter.prepareCharacter('b');
  const load = loads.at(-1);
  adapter.onExpression('calm');
  adapter.onProps({ hat: true });
  const controller = new AbortController();
  const ready = adapter.prepareCharacter(undefined, controller.signal);
  adapter.onExpression('alert', controller.signal);
  adapter.onProps({ hat: false }, controller.signal);
  adapter.onProps({ light: false });
  assert.equal(looks.length, count);
  assert.equal(loads.length, 2);
  controller.abort();
  assert.equal(await ready, false);
  assert.equal(load.signal.aborted, false);
  assert.equal(adapter.ready, 'loading');
  adapter.markInstalled(load.revision);
  assert.deepEqual(looks.at(-1), {
    persistent: { expression: 'calm', props: { hat: true, light: false } },
    clip: null,
  });
});

test('an unavailable load retires the clip and a retry requires its own installation and draw', async () => {
  const { adapter, loads } = createHost();
  const first = adapter.prepareCharacter('a', new AbortController().signal);
  const failed = loads[0].revision;
  assert.equal(adapter.markUnavailable(failed), true);
  assert.equal(await first, false);
  assert.equal(adapter.ready, 'unavailable');
  assert.equal(adapter.getCanvas(), null);
  const retry = adapter.prepareCharacter('a', new AbortController().signal);
  assert.equal(adapter.markInstalled(failed), false);
  assert.equal(adapter.markInstalled(loads[1].revision), true);
  assert.equal(await retry, true);
  assert.equal(adapter.markDrawn(failed), false);
  assert.equal(adapter.getCanvas(), undefined);
});

test('clip props and expression are separate from persistent appearance through first draw and completion', async () => {
  const { adapter, looks, loads } = createHost();
  const { signal } = new AbortController();
  const ready = adapter.prepareCharacter('a', signal);
  adapter.onProps({ hat: false }, signal);
  adapter.onExpression('alert', signal);
  adapter.onProps({ hat: true });
  adapter.onExpression('calm');
  adapter.markInstalled(loads[0].revision);
  assert.equal(await ready, true);
  adapter.markDrawn(adapter.rigRevision);
  assert.deepEqual(looks.at(-1), {
    persistent: { expression: 'calm', props: { hat: true } },
    clip: { expression: 'alert', props: { hat: false } },
  });
  looks.at(-1).persistent.props.hat = false;
  adapter.releaseClip(signal);
  assert.deepEqual(looks.at(-1), {
    persistent: { expression: 'calm', props: { hat: true } }, clip: null,
  });
  assert.equal(adapter.patchAppearance(adapter.rigRevision, { expression: 'late' }, signal), false);
});

test('concurrent claims share a rig, retire old waiters and ignore superseded revisions', async () => {
  const { adapter, loads, install } = createHost();
  const old = install('a');
  const first = new AbortController();
  const second = new AbortController();
  const obsolete = adapter.prepareCharacter('b', first.signal);
  adapter.onExpression('alert', first.signal);
  const next = adapter.prepareCharacter('b', second.signal);
  const again = adapter.prepareCharacter('b', second.signal);
  assert.equal(await obsolete, false);
  first.abort();
  assert.equal(loads.length, 2);
  assert.equal(adapter.patchAppearance(old, { expression: 'late' }), false);
  assert.equal(adapter.patchAppearance(adapter.rigRevision, { expression: 'late' }, first.signal), false);
  assert.equal(adapter.markUnavailable(old), false);
  adapter.markInstalled(loads[1].revision);
  assert.equal(await next, true);
  assert.equal(await again, true);
  assert.deepEqual(adapter.appearance.clip, {});
  adapter.prepareCharacter('a');
  assert.equal(adapter.appearance.clip, null);
  assert.equal(adapter.patchAppearance(loads[1].revision, { props: { hat: false } }), false);
});

test('capability events deduplicate public snapshots, including changes to in-place prop visibility', () => {
  const { adapter, caps, updates, install } = createHost();
  install('a');
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].availableCharacters, ['a', 'b']);
  caps.availableCharacters.push('hidden');
  caps.props = [{ visible: true, label: 'Hat', id: 'hat' }];
  assert.equal(adapter.notifyCapabilitiesChanged(), false);
  caps.props[0].visible = false;
  assert.equal(adapter.notifyCapabilitiesChanged(), true);
  assert.equal(updates[0].props[0].visible, true);
  assert.equal(updates[1].props[0].visible, false);
  assert.equal(adapter.notifyCapabilitiesChanged(), false);
  assert.equal(updates.length, 2);
});

test('local pack identity and metadata stay private until the host grants access', () => {
  const { adapter, caps, updates, allowed, install } = createHost();
  caps.expressions = ['local-expression'];
  caps.props[0].label = 'local-label';
  install('local');
  assert.equal(JSON.stringify(updates).includes('local'), false);
  assert.equal(adapter.getCapabilities().characterId, '');
  assert.equal(adapter.getCapabilities().canRecord, false);
  allowed.add('local');
  assert.equal(adapter.notifyCapabilitiesChanged(), true);
  assert.equal(updates.at(-1).characterId, 'local');
  assert.ok(updates.at(-1).availableCharacters.includes('local'));
  const closed = new AgentHostAdapter({ readCapabilities: () => caps });
  assert.deepEqual(closed.getCapabilities().availableCharacters, []);
});
