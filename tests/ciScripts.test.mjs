import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { classifyChanges } from '../scripts/ci-scope.mjs';
import { buildTasks } from '../scripts/ci-run-checks.mjs';

const full = { docsOnly: false, needsPython: true };
const classify = (...paths) => classifyChanges(paths.map(filename => ({ filename })), paths.length);

test('docs skip only when no delivered file or consumer relies on the change', () => {
  assert.deepEqual(classify('AGENTS.md', 'docs/FAQ_REMAKE.en.md', '.github/CONTRIBUTING.md'),
    { docsOnly: true, needsPython: false });
  for (const path of [
    'docs/DEPLOYMENT.md', 'docs/SOURCE_ZIP.txt', 'docs/ASSETS_LICENSE.md', 'docs/README.ja.md',
    'docs/README.ko.md', 'docs/workshop/a.jpg', 'README.md', 'src/App.tsx', 'tests/browser/stage.test.mjs',
  ]) {
    assert.deepEqual(classify('AGENTS.md', path), { docsOnly: false, needsPython: false }, path);
  }
  for (const path of ['scripts/nb3-batch-split/README.md', 'scripts/nb3-batch-split/batch_split.py',
    'pyproject.toml', 'uv.lock', '.python-version', 'tests/batchSplit.test.mjs', '.github/workflows/pr-check.yml']) {
    assert.deepEqual(classify(path), full, path);
  }
});

test('renames keep both paths relevant, and incomplete input never suppresses checks', () => {
  const moved = { status: 'renamed', filename: 'docs/moved.md' };
  assert.deepEqual(classifyChanges([{ ...moved, previous_filename: 'src/App.tsx' }], 1),
    { docsOnly: false, needsPython: false });
  assert.deepEqual(classifyChanges([{ ...moved, previous_filename: 'scripts/nb3-batch-split/old.py' }], 1), full);
  assert.deepEqual(classifyChanges([moved], 1), full);
  assert.deepEqual(classifyChanges([], 0), full);
  assert.deepEqual(classifyChanges([{ filename: 'AGENTS.md' }], 2), full);
  assert.deepEqual(classifyChanges(Array(3000).fill({ filename: 'AGENTS.md' }), 3000), full);
});

const workflows = new URL('../.github/workflows/', import.meta.url);
const workflow = name => parse(readFileSync(new URL(name + '.yml', workflows), 'utf8'));

test('validation and publication have separate triggers and bundled files can refresh',
  { skip: !existsSync(workflows) && 'The single-pack archive contains no GitHub workflows' }, () => {
    const check = workflow('pr-check');
    const deploy = workflow('deploy');
    const branchMatches = (patterns, ref) => patterns.some(p => matchesGlob(ref, p));
    assert.ok(branchMatches(check.on.pull_request.branches, 'main'));
    assert.ok(branchMatches(check.on.push.branches, 'ci/verify'));
    assert.ok(!branchMatches(deploy.on.push.branches, 'ci/verify'));
    assert.ok(branchMatches(deploy.on.push.branches, 'main'));
    assert.equal(deploy.concurrency['cancel-in-progress'], false);
    assert.ok(deploy.on.release.types.includes('published'));
    assert.ok('workflow_dispatch' in deploy.on);
    for (const path of ['docs/SOURCE_ZIP.txt', 'docs/ASSETS_LICENSE.md', 'docs/workshop/a.jpg',
      'scripts/nb3-batch-split/README.en.md', 'tests/sourceArchive.test.mjs', 'scripts/qa/check-physics.mjs',
      'scripts/rigkit/index.mjs', 'scripts/texture-viewer/index.html']) {
      assert.ok(!branchMatches(deploy.on.push['paths-ignore'], path), path);
    }
  });

test('the PR build and tests can run independently, while deploy only builds validated sources', () => {
  const tasks = options => new Set(buildTasks(options).map(task => task.name));
  const gates = tasks({ buildAndGates: true });
  assert.deepEqual(tasks({}), new Set([...gates, 'tests']));
  assert.ok(!gates.has('tests'));
  for (const name of ['check-physics', 'check-perf-budget', 'check:packs', 'tsc', 'vite-build']) {
    assert.ok(gates.has(name), name);
  }
  assert.deepEqual(tasks({ deploy: true }), new Set(['check:packs', 'tsc', 'vite-build']));
  assert.throws(() => buildTasks({ deploy: true, buildAndGates: true }));
});
