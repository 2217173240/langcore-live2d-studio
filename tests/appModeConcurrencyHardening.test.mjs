import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultParams } from '../src/types/live2d.ts';
import langcore from '../src/characters/langcore/pack.json' with { type: 'json' };
import {
  addGuest,
  createInitialCastHydrationPlan,
  createSoloCast,
  linkOnly,
  patchActor,
  prunePendingCastRepo,
  recoverIfUnlinked,
} from '../src/stage/castCore.ts';
import { resolveEffectiveManualMouth } from '../src/hooks/renderLoopCore.ts';
import { resolveSingingMouthPriority } from '../src/engine/singingLipSync.ts';
import {
  createPackageRepoLoadRegistry,
  partitionEvictedPackages,
} from '../src/packages/packageRepoLoadRegistry.ts';

test('createPackageRepoLoadRegistry aborts superseded loads and prevents late overwrite', () => {
  const reg = createPackageRepoLoadRegistry();
  const load1 = reg.begin('owner/repo-a');
  assert.equal(load1.isStale(), false);
  assert.equal(load1.signal.aborted, false);

  const load2 = reg.begin('owner/repo-a');
  assert.equal(load1.signal.aborted, true);
  assert.equal(load1.isStale(), true);
  assert.equal(load2.signal.aborted, false);
  assert.equal(load2.isStale(), false);

  // Finishing stale load1 must not disturb load2's entry
  load1.finish();
  assert.equal(load2.isStale(), false);

  const load3 = reg.begin('owner/repo-a');
  assert.equal(load2.isStale(), true);
  assert.equal(load3.isStale(), false);
  load3.finish();
});

test('cancelling one package cannot revive it or abort a different package', () => {
  const reg = createPackageRepoLoadRegistry();
  const inFlight = reg.begin('owner/repo-a');
  const other = reg.begin('owner/repo-b');

  reg.cancel('owner/repo-a');
  assert.equal(inFlight.signal.aborted, true);
  assert.equal(inFlight.isStale(), true);
  assert.equal(other.signal.aborted, false);
  assert.equal(other.isStale(), false);

  inFlight.finish();
  assert.equal(inFlight.isStale(), true);

  // Starting a fresh load for repo-a after unload works cleanly
  const reload = reg.begin('owner/repo-a');
  assert.equal(reload.signal.aborted, false);
  assert.equal(reload.isStale(), false);

  // cancelAll aborts every active repo load
  reg.cancelAll();
  assert.equal(reload.isStale(), true);
  assert.equal(other.isStale(), true);
  assert.equal(reload.signal.aborted, true);
  assert.equal(other.signal.aborted, true);
});

test('createPackageRepoLoadRegistry respects external AbortSignal', () => {
  const reg = createPackageRepoLoadRegistry();
  const external = new AbortController();
  const load = reg.begin('owner/repo-a', external.signal);
  assert.equal(load.isStale(), false);
  external.abort();
  assert.equal(load.signal.aborted, true);
  assert.equal(load.isStale(), true);
  load.finish();

  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  const skipped = reg.begin('owner/repo-b', alreadyAborted.signal);
  assert.equal(skipped.signal.aborted, true);
  assert.equal(skipped.isStale(), true);
  skipped.finish();

  // Once completed, a panel cancellation must not abort downstream work on its signal.
  const panel = new AbortController();
  const completed = reg.begin('owner/repo-a', panel.signal);
  completed.finish();
  panel.abort();
  reg.cancelAll();
  assert.equal(completed.isStale(), true);
  assert.equal(completed.signal.aborted, false);
});

test('partitionEvictedPackages returns evicted oldest repos and handles updates without eviction', () => {
  const pkg = (spec) => ({ repo: { spec } });
  const initial = [pkg('a/1'), pkg('a/2'), pkg('a/3')];

  const added = partitionEvictedPackages(initial, pkg('a/4'), 3);
  assert.deepEqual(
    added.evicted.map((p) => p.repo.spec),
    ['a/1']
  );
  assert.deepEqual(
    added.next.map((p) => p.repo.spec),
    ['a/2', 'a/3', 'a/4']
  );

  // Refreshing an already-loaded repo moves it to the end without evicting another repo
  const updated = partitionEvictedPackages(initial, pkg('a/1'), 3);
  assert.deepEqual(updated.evicted, []);
  assert.deepEqual(
    updated.next.map((p) => p.repo.spec),
    ['a/2', 'a/3', 'a/1']
  );

  // Enforces minimum capacity of 1 even if given <= 0
  const minCap = partitionEvictedPackages(initial, pkg('a/4'), 0);
  assert.deepEqual(
    minCap.evicted.map((p) => p.repo.spec),
    ['a/1', 'a/2', 'a/3']
  );
  assert.deepEqual(
    minCap.next.map((p) => p.repo.spec),
    ['a/4']
  );
});

test('prunePendingCastRepo removes only matching repo guests and preserves unrelated pending repos', () => {
  const plan = createInitialCastHydrationPlan({
    rawUrlCast: '_~0~0~1~l,gh:org/repo-a:char1~0.34~0~1~l,gh:org/repo-b:char2~-0.34~0~1~l',
    rawStoredCast: null,
    isObsMode: false,
    hasInitialPackages: true,
    resolvePackId: () => undefined,
  });
  assert.ok(plan.pending);
  assert.equal(plan.pending.parsed.guests.length, 2);

  // Unrelated repo leaves pending untouched
  const unchanged = prunePendingCastRepo(plan.pending, 'org/repo-c');
  assert.equal(unchanged, plan.pending);

  // Blank spec leaves pending untouched
  assert.equal(prunePendingCastRepo(plan.pending, '   '), plan.pending);

  // Unloading repo-a keeps repo-b pending
  const afterA = prunePendingCastRepo(plan.pending, 'org/repo-a');
  assert.ok(afterA);
  assert.deepEqual(
    afterA.parsed.guests.map((g) => g.characterId),
    ['gh:org/repo-b:char2']
  );

  // Unloading the last remaining remote repo clears pending to null
  assert.equal(prunePendingCastRepo(afterA, 'org/repo-b'), null);
});

test('the same held pair stays still by choice and regains controls when its only driver is filtered out', () => {
  const pair = addGuest(createSoloCast(), langcore.id);
  const held = patchActor(linkOnly(pair, null), null, { linked: false });
  const mirrored = recoverIfUnlinked(held, held.guests);
  assert.equal(mirrored.main.linked, false);
  assert.equal(mirrored.guests[0].linked, false);

  const withDriver = addGuest(held, langcore.id);
  const recovered = recoverIfUnlinked(held, withDriver.guests);
  assert.equal(recovered.main.linked, true);
  assert.equal(recovered.guests[0].linked, true);
  assert.equal(recoverIfUnlinked({ main: held.main, guests: [] }, held.guests).main.linked, true);
});

test('resolveEffectiveManualMouth merges pending expression targets so singing yields immediately', () => {
  const manual = createDefaultParams();
  manual.ParamMouthOpenY = 0.0;
  manual.ParamMouthForm = 0.25;
  const out = {
    ParamMouthOpenY: 0,
    ParamMouthForm: 0.25,
    ParamMouthFunnel: 0,
    ParamMouthPucker: 0,
    ParamMouthTongueOut: 0,
    ParamMouthPress: 0,
    ParamMouthShrug: 0,
    ParamMouthUpperUp: 0,
    ParamMouthLowerDown: 0,
  };

  // Early blend frame: manual mouth is still closed, target expression opens it to 0.72
  resolveEffectiveManualMouth(manual, { ParamMouthOpenY: 0.72, ParamMouthForm: 0.85 }, out);
  assert.equal(out.ParamMouthOpenY, 0.72);
  assert.equal(out.ParamMouthForm, 0.85);
  assert.equal(
    resolveSingingMouthPriority({
      ttsActive: false,
      micActive: false,
      mode: 'manual',
      manualMouthOpenY: out.ParamMouthOpenY,
      manualMouthForm: out.ParamMouthForm,
      faceTrackingActive: false,
      allowDuringFaceTracking: true,
    }),
    'manual'
  );

  // Settling frame: manual mouth is still open (0.6), target closes to 0 -> stay manual until settled
  manual.ParamMouthOpenY = 0.6;
  resolveEffectiveManualMouth(manual, { ParamMouthOpenY: 0 }, out);
  assert.equal(out.ParamMouthOpenY, 0.6);

  // Null target uses manual values directly
  manual.ParamMouthOpenY = 0;
  manual.ParamMouthForm = 0.25;
  resolveEffectiveManualMouth(manual, null, out);
  assert.equal(out.ParamMouthOpenY, 0);
  assert.equal(out.ParamMouthForm, 0.25);
});
