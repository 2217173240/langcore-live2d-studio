import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/qa/pose-hash-diff.mjs', import.meta.url));
const benchScript = fileURLToPath(new URL('../scripts/bench-deform.mjs', import.meta.url));
const bench = (rigs) => JSON.stringify({ node: 'v22.0.0', summary: Object.entries(rigs)
  .map(([rig, poseHashes]) => ({ rig, poseHashes, deterministic: true })) });

function diff(base, head) {
  const dir = mkdtempSync(join(tmpdir(), 'pose-hash-diff-'));
  try {
    const files = [['base.json', base], ['head.json', head]].map(([name, body]) => {
      const file = join(dir, name);
      if (body !== null) writeFileSync(file, body);
      return file;
    });
    return spawnSync(process.execPath, [script, ...files], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('pose-hash-diff lists only rigs whose pose hashes changed, plus added and removed rigs', () => {
  const r = diff(bench({ same: ['a', 'b'], moved: ['a', 'b'], gone: ['a', 'b'] }),
    bench({ same: ['a', 'b'], moved: ['a', 'c'], added: ['a', 'b'] }));
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^\| moved \| 1\/2 poses \| 1 \|$/m);
  assert.match(r.stdout, /^\| added \| only in head \|/m);
  assert.match(r.stdout, /^\| gone \| only in base \|/m);
  assert.doesNotMatch(r.stdout, /\| same \|/);
});

test('pose-hash-diff reports identical runs and unreadable inputs without failing', () => {
  const same = bench({ x: ['a'], y: ['b'] });
  const ok = diff(same, same);
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /All 2 rigs have identical pose hashes/);
  const missing = diff(same, null);
  assert.equal(missing.status, 0);
  assert.match(missing.stdout, /Could not compare pose hashes: .*head\.json/);
  assert.equal(spawnSync(process.execPath, [script], { encoding: 'utf8' }).status, 2);
});

test('bench-deform --hashes-only skips Pass B while keeping poseHashes bit-identical', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-hashes-only-'));
  try {
    const runBench = (extra) => {
      const subTmp = mkdtempSync(join(dir, 'run-'));
      return spawnSync(
        process.execPath,
        [benchScript, '--runs', '1', '--frames', '280', '--warmup', '140', '--rigs', '__none__', '--json', ...extra],
        { encoding: 'utf8', env: { ...process.env, TMPDIR: subTmp } }
      );
    };
    const full = runBench([]);
    assert.equal(full.status, 0, full.stderr);
    const fast = runBench(['--hashes-only']);
    assert.equal(fast.status, 0, fast.stderr);

    const fullData = JSON.parse(full.stdout);
    const fastData = JSON.parse(fast.stdout);
    assert.equal(fullData.summary.length, 1);
    assert.equal(fastData.summary.length, 1);
    const [a] = fullData.summary;
    const [b] = fastData.summary;
    assert.equal(a.rig, 'synthetic');
    assert.equal(b.rig, 'synthetic');
    assert.equal(b.deterministic, true);
    assert.deepEqual(b.poseHashes, a.poseHashes);
    assert.ok(a.deformPerFrame && a.deformCall && a.prepPerFrame);
    assert.equal(b.deformPerFrame, undefined);
    assert.equal(b.deformCall, undefined);
    assert.equal(b.prepPerFrame, undefined);
    assert.equal(b.callsPerFrame, undefined);

    const diffRes = diff(full.stdout, fast.stdout);
    assert.equal(diffRes.status, 0, diffRes.stderr);
    assert.match(diffRes.stdout, /All 1 rigs have identical pose hashes/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
