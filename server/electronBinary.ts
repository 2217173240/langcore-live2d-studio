import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** The optional package can be installed without its platform binary. */
export function resolveElectronBinary(): string | null {
  let executable: unknown;
  try {
    executable = require('electron');
  } catch {
    return null;
  }
  return typeof executable === 'string' && existsSync(executable) ? executable : null;
}
