import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export const SKIPPED_MEDIAPIPE_WASM_PREFIX = 'vision_wasm_module_';

export function isIncludedMediapipeWasmFile(name) {
  return !name.startsWith(SKIPPED_MEDIAPIPE_WASM_PREFIX);
}

/**
 * Removes any stale `vision_wasm_module_*` files from `dstDir` (e.g. left behind in a dirty
 * checkout before this cleanup) so incremental builds never carry them into `dist/`.
 */
export function pruneStaleMediapipeWasmFiles(dstDir) {
  if (!existsSync(dstDir)) return [];
  const removed = [];
  for (const name of readdirSync(dstDir)) {
    if (!isIncludedMediapipeWasmFile(name)) {
      unlinkSync(join(dstDir, name));
      removed.push(name);
    }
  }
  return removed.sort();
}

/**
 * Syncs the non-module `@mediapipe/tasks-vision` WASM runtime files (SIMD + no-SIMD) into
 * `public/mediapipe/wasm/`, skipping `vision_wasm_module_internal.*` (~11 MiB) which
 * `FilesetResolver.forVisionTasks(wasmPath)` does not load by default.
 *
 * Always prunes stale `vision_wasm_module_*` files from `dstDir` before taking the
 * `sizesMatch`/stamp fast path.
 */
export function syncMediapipeWasm({
  srcDir = 'node_modules/@mediapipe/tasks-vision/wasm',
  dstDir = 'public/mediapipe/wasm',
  pkgPath = 'node_modules/@mediapipe/tasks-vision/package.json',
  stampPath = 'node_modules/.tmp/mediapipe-wasm.stamp',
} = {}) {
  const pruned = pruneStaleMediapipeWasmFiles(dstDir);
  if (!existsSync(srcDir)) return { synced: false, pruned };

  let version = '';
  try {
    version = String(JSON.parse(readFileSync(pkgPath, 'utf8')).version ?? '');
  } catch {
    version = '';
  }

  const writeStamp = () => {
    if (!version) return;
    const tmp = `${stampPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      mkdirSync(dirname(stampPath), { recursive: true });
      writeFileSync(tmp, `${version}\n`, 'utf8');
      renameSync(tmp, stampPath);
    } catch {
      try {
        unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  };

  const srcFiles = readdirSync(srcDir).filter(isIncludedMediapipeWasmFile);

  if (existsSync(dstDir)) {
    const sizesMatch = srcFiles.every((name) => {
      const dstFile = join(dstDir, name);
      return existsSync(dstFile) && statSync(dstFile).size === statSync(join(srcDir, name)).size;
    });
    if (sizesMatch) {
      let stampedVersion = '';
      try {
        stampedVersion = existsSync(stampPath) ? readFileSync(stampPath, 'utf8').trim() : '';
      } catch {
        stampedVersion = '';
      }
      if (version && stampedVersion === version) return { synced: false, pruned };
      const bytesMatch = srcFiles.every((name) =>
        readFileSync(join(srcDir, name)).equals(readFileSync(join(dstDir, name)))
      );
      if (bytesMatch) {
        writeStamp();
        return { synced: false, pruned };
      }
    }
  }

  mkdirSync(dstDir, { recursive: true });
  for (const name of srcFiles) {
    cpSync(join(srcDir, name), join(dstDir, name));
  }
  writeStamp();
  return { synced: true, pruned };
}
