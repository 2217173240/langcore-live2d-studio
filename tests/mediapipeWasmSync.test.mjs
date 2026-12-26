import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { syncMediapipeWasm } from '../scripts/mediapipeWasmSync.mjs';

const srcDir = fileURLToPath(new URL('../node_modules/@mediapipe/tasks-vision/wasm/', import.meta.url));
const runtimeFiles = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
  'vision_wasm_nosimd_internal.js',
  'vision_wasm_nosimd_internal.wasm',
];

function assertRuntime(dstDir) {
  assert.deepEqual(readdirSync(dstDir).sort(), runtimeFiles);
  for (const name of runtimeFiles) {
    assert.ok(readFileSync(join(srcDir, name)).equals(readFileSync(join(dstDir, name))), name);
  }
}

test('fresh and incremental builds restore the installed MediaPipe runtime, including same-size damage', t => {
  const root = mkdtempSync(join(tmpdir(), 'mediapipe-wasm-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dstDir = join(root, 'public', 'mediapipe', 'wasm');
  const sync = () => syncMediapipeWasm({ srcDir, dstDir });
  sync();
  assertRuntime(dstDir);

  const target = join(dstDir, 'vision_wasm_internal.wasm');
  const damaged = readFileSync(target);
  damaged[1] ^= 0xff;
  writeFileSync(target, damaged);
  sync();
  assertRuntime(dstDir);

  for (const ext of ['js', 'wasm']) {
    const name = 'vision_wasm_module_internal.' + ext;
    writeFileSync(join(dstDir, name), readFileSync(join(srcDir, name)));
  }
  sync();
  assertRuntime(dstDir);
});

test('checked-in tracking assets match the installed runtime before building', t => {
  const dstDir = fileURLToPath(new URL('../public/mediapipe/wasm/', import.meta.url));
  if (!existsSync(dstDir) && !existsSync(new URL('../docs/SOURCE_ZIP.txt', import.meta.url))) {
    return t.skip('The single-character ZIP restores tracking assets at build time');
  }
  assertRuntime(dstDir);
});
