import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { isIncludedMediapipeWasmFile, syncMediapipeWasm } from '../scripts/mediapipeWasmSync.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

const EXPECTED_RUNTIME_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
  'vision_wasm_nosimd_internal.js',
  'vision_wasm_nosimd_internal.wasm',
];

function makeFakeMediapipeFixture(root) {
  const srcDir = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
  const pkgPath = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'package.json');
  const dstDir = join(root, 'public', 'mediapipe', 'wasm');
  const stampPath = join(root, 'node_modules', '.tmp', 'mediapipe-wasm.stamp');

  mkdirSync(srcDir, { recursive: true });
  writeFileSync(pkgPath, JSON.stringify({ name: '@mediapipe/tasks-vision', version: '0.10.35' }));
  for (const name of EXPECTED_RUNTIME_FILES) {
    writeFileSync(join(srcDir, name), `payload:${name}`);
  }
  writeFileSync(join(srcDir, 'vision_wasm_module_internal.js'), 'unused-module-js');
  writeFileSync(join(srcDir, 'vision_wasm_module_internal.wasm'), 'unused-module-wasm');

  return { srcDir, pkgPath, dstDir, stampPath };
}

test('syncMediapipeWasm copies only non-module SIMD and no-SIMD runtime files', () => {
  const root = mkdtempSync(join(tmpdir(), 'mediapipe-wasm-clean-'));
  try {
    const paths = makeFakeMediapipeFixture(root);
    const res = syncMediapipeWasm(paths);
    assert.equal(res.synced, true);
    assert.deepEqual(res.pruned, []);
    assert.deepEqual(readdirSync(paths.dstDir).sort(), EXPECTED_RUNTIME_FILES);
    assert.equal(readFileSync(paths.stampPath, 'utf8').trim(), '0.10.35');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('syncMediapipeWasm prunes stale vision_wasm_module_* files even on sizesMatch/stamp fast path', () => {
  const root = mkdtempSync(join(tmpdir(), 'mediapipe-wasm-dirty-'));
  try {
    const paths = makeFakeMediapipeFixture(root);
    // First sync creates a clean dstDir + matching version stamp.
    assert.equal(syncMediapipeWasm(paths).synced, true);

    // Simulate a dirty checkout or incremental build where stale module WASM files exist alongside valid files + stamp.
    writeFileSync(join(paths.dstDir, 'vision_wasm_module_internal.js'), 'stale-module-js');
    writeFileSync(join(paths.dstDir, 'vision_wasm_module_internal.wasm'), 'stale-module-wasm');

    const res = syncMediapipeWasm(paths);
    assert.equal(res.synced, false, 'should still take the sizesMatch/stamp fast path');
    assert.deepEqual(res.pruned, [
      'vision_wasm_module_internal.js',
      'vision_wasm_module_internal.wasm',
    ]);
    assert.deepEqual(readdirSync(paths.dstDir).sort(), EXPECTED_RUNTIME_FILES);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('tracked public/mediapipe/wasm matches non-module @mediapipe/tasks-vision runtime files', (t) => {
  const srcDir = join(REPO_ROOT, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
  const dstDir = join(REPO_ROOT, 'public', 'mediapipe', 'wasm');
  if (!existsSync(dstDir) || !existsSync(srcDir)) {
    t.skip('public/mediapipe/wasm or @mediapipe/tasks-vision is absent (e.g. single-pack source ZIP)');
    return;
  }

  const expected = readdirSync(srcDir).filter(isIncludedMediapipeWasmFile).sort();
  const actual = readdirSync(dstDir).sort();
  assert.deepEqual(actual, expected);
  for (const name of expected) {
    assert.ok(
      readFileSync(join(srcDir, name)).equals(readFileSync(join(dstDir, name))),
      `public/mediapipe/wasm/${name} must be byte-identical to @mediapipe/tasks-vision/wasm/${name}`
    );
  }
});
