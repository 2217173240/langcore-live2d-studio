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

// A damped step must lose at least 5% of its peak-to-peak excursion over
// equal halves of the recording. The range ignores a nonzero resting pose.
export function hasSustainedMotion(samples) {
  const half = Math.ceil(samples.length / 2);
  const range = (window) => Math.max(...window) - Math.min(...window);
  const early = range(samples.slice(0, half));
  const late = range(samples.slice(-half));
  return late > 0.95 * early;
}
