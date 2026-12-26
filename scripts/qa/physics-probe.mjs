import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Older checkouts ship physics.ts. Newer ones use an import-only ESM package.
export async function loadPhysics(root) {
  const types = pathToFileURL(resolve(root, 'src/types/live2d.ts'));
  const { createDefaultParams } = await import(types);
  let engine = pathToFileURL(resolve(root, 'src/engine/physics.ts'));
  if (!existsSync(engine)) {
    const manifest = createRequire(types).resolve('banana-live2d-player/package.json');
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    engine = new URL(pkg.exports?.['.']?.import ?? pkg.module ?? pkg.main, pathToFileURL(manifest));
  }
  const { Live2DPhysicsEngine } = await import(engine);
  return { Live2DPhysicsEngine, createDefaultParams };
}
