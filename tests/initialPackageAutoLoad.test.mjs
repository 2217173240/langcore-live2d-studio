import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialPackageAutoLoadController,
  resolveInitialPackageSpecs,
} from '../src/packages/initialPackageAutoLoad.ts';
import { fetchGitHubPackage } from '../src/packages/githubPackageRepo.ts';


test('resolveInitialPackageSpecs merges ?pkg= and legacy ?accessories= in order without duplicates', () => {
  assert.deepEqual(
    resolveInitialPackageSpecs({
      packageRepos: ['Misakago/pkg-a', '  Misakago/pkg-b@v1.0.0  ', 'Misakago/pkg-a', ''],
      accessoriesRepo: 'Misakago/acc-c',
    }),
    ['Misakago/pkg-a', 'Misakago/pkg-b@v1.0.0', 'Misakago/acc-c']
  );

  // Legacy ?accessories= matching an already-listed ?pkg= repo must not be duplicated
  assert.deepEqual(
    resolveInitialPackageSpecs({
      packageRepos: ['Misakago/pkg-a'],
      accessoriesRepo: 'Misakago/pkg-a',
    }),
    ['Misakago/pkg-a']
  );

  assert.deepEqual(
    resolveInitialPackageSpecs({
      packageRepos: [],
      accessoriesRepo: null,
    }),
    []
  );
});

test('auto-load selects only the first unique package, wears all accessories and stays complete on remount', async () => {
  const controller = createInitialPackageAutoLoadController(['alice/a', ' alice/a ', 'alice/b']);
  const completed = Promise.withResolvers();
  const calls = [];
  const load = async (spec, { autoWear, autoSelectCharacter, signal }) => {
    calls.push([spec, autoWear, autoSelectCharacter, signal.aborted]);
  };
  const cleanup = controller.start(load, completed.resolve);
  assert.deepEqual(await completed.promise, { hadError: false });
  cleanup();
  controller.start(load, assert.fail);
  assert.deepEqual(calls, [
    ['alice/a', true, true, false],
    ['alice/b', true, false, false],
  ]);
});

test('cleanup aborts the pending request and a late completion cannot finish or advance the replacement run', async () => {
  const controller = createInitialPackageAutoLoadController(['alice/a', 'alice/b']);
  const first = Promise.withResolvers();
  const replacement = Promise.withResolvers();
  const completed = Promise.withResolvers();
  const runs = [];
  const summaries = [];
  const start = (name, gate) => controller.start(async (spec, { signal }) => {
    runs.push({ name, spec, signal });
    if (spec === 'alice/a') await gate.promise;
  }, summary => {
    summaries.push({ name, ...summary });
    completed.resolve();
  });

  const cleanup = start('aborted', first);
  const redundant = start('already running', first);
  redundant();
  assert.equal(runs[0].signal.aborted, false);
  cleanup();
  assert.equal(runs[0].signal.aborted, true);
  start('replacement', replacement);
  cleanup();
  first.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(summaries, []);
  assert.deepEqual(runs.map(r => [r.name, r.spec]), [['aborted', 'alice/a'], ['replacement', 'alice/a']]);
  assert.equal(runs[1].signal.aborted, false);

  replacement.resolve();
  await completed.promise;
  assert.deepEqual(summaries, [{ name: 'replacement', hadError: false }]);
  assert.deepEqual(runs.slice(1).map(r => r.spec), ['alice/a', 'alice/b']);
});

test('a rejected or failed package reports an error and still loads subsequent repositories once', async () => {
  for (const failure of ['reject', 'false']) {
    const controller = createInitialPackageAutoLoadController(['alice/broken', 'alice/healthy']);
    const summaries = [];
    const completed = Promise.withResolvers();
    const visited = [];
    const load = async spec => {
      visited.push(spec);
      if (spec === 'alice/healthy') return true;
      if (failure === 'reject') throw new Error('Unavailable');
      return false;
    };
    const finish = summary => {
      summaries.push(summary);
      completed.resolve();
    };
    controller.start(load, finish);
    await completed.promise;
    controller.start(load, finish);
    assert.deepEqual(visited, ['alice/broken', 'alice/healthy']);
    assert.deepEqual(summaries, [{ hadError: true }]);
  }
});

test('empty startup options neither load repositories nor emit a completion', async () => {
  const effects = [];
  createInitialPackageAutoLoadController(['', '   ']).start(
    async spec => effects.push(spec),
    summary => effects.push(summary)
  );
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(effects, []);
});

test('fetchGitHubPackage rejects immediately with AbortError when passed a pre-aborted signal', async () => {
  const abortCtrl = new AbortController();
  abortCtrl.abort();
  let fetchCalls = 0;

  await assert.rejects(
    () =>
      fetchGitHubPackage(
        'Misakago/demo',
        async () => {
          fetchCalls += 1;
          return { ok: false, status: 404 };
        },
        abortCtrl.signal
      ),
    (err) => err instanceof Error && err.name === 'AbortError'
  );
  assert.equal(fetchCalls, 0);
});

test('fetchGitHubPackage aborts immediately when signal is aborted without falling back to secondary manifests', async () => {
  const requestedUrls = [];
  const abortCtrl = new AbortController();

  const mockFetch = async (url, init) => {
    requestedUrls.push(String(url));
    abortCtrl.abort();
    if (init?.signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    return { ok: false, status: 404 };
  };

  await assert.rejects(
    () => fetchGitHubPackage('Misakago/demo', mockFetch, abortCtrl.signal),
    (err) => err instanceof Error && err.name === 'AbortError'
  );

  // Must stop after the first aborted request and never fall back to jsDelivr, accessories.json, or pack.json
  assert.equal(requestedUrls.length, 1);
  assert.ok(requestedUrls[0].endsWith('/langcore.json'));
});
