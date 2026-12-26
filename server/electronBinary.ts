import { accessSync, constants, statSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** Windows leaves executable format checks to spawn. X_OK also checks POSIX permissions. */
export function resolveElectronBinary(): string | null {
  try {
    const executable: unknown = require('electron');
    if (typeof executable !== 'string' || !statSync(executable).isFile()) return null;
    accessSync(executable, constants.X_OK);
    return executable;
  } catch {
    // The optional package or its platform binary can be absent or inaccessible.
    return null;
  }
}
