import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

// FilesetResolver.forVisionTasks uses the classic SIMD or no-SIMD loader.
const modulePrefix = 'vision_wasm_module_';

export function syncMediapipeWasm({
  srcDir = 'node_modules/@mediapipe/tasks-vision/wasm',
  dstDir = 'public/mediapipe/wasm',
} = {}) {
  const pruned = [];
  if (existsSync(dstDir)) {
    for (const name of readdirSync(dstDir)) {
      if (!name.startsWith(modulePrefix)) continue;
      unlinkSync(join(dstDir, name));
      pruned.push(name);
    }
  }
  let synced = false;
  if (existsSync(srcDir)) {
    mkdirSync(dstDir, { recursive: true });
    for (const name of readdirSync(srcDir)) {
      if (name.startsWith(modulePrefix)) continue;
      const source = join(srcDir, name);
      const target = join(dstDir, name);
      if (existsSync(target) && readFileSync(source).equals(readFileSync(target))) continue;
      copyFileSync(source, target);
      synced = true;
    }
  }
  return { synced, pruned: pruned.sort() };
}
