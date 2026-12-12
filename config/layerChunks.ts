import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';

// Split large rigs only. Keep originals for export, old players and recovery.
export function packPngs(assets: Map<string, Buffer>, publicDir: string, paths: readonly string[]): string[] {
  const root = realpathSync(publicDir);
  const limit = 12 * 1024 * 1024;
  const originals = paths.map(src => realpathSync(resolve(root, src)));
  if (originals.some(file => !file.startsWith(root + sep) || statSync(file).size > limit)) return [];
  const urls: string[] = [];
  let bytes = 0;
  const files = new Map<string, Buffer>();
  function flush() {
    if (!files.size) return;
    const index = Buffer.from(JSON.stringify([...files].map(([src, data]) => [src, data.length])));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(index.length);
    const source = Buffer.concat([header, index, ...files.values()]);
    const hash = createHash('sha256').update(source).digest('hex').slice(0, 24);
    const fileName = 'assets/layers-' + hash + '.bin';
    assets.set(fileName, source);
    urls.push('./' + fileName);
    files.clear();
    bytes = 0;
  }
  for (const [i, src] of paths.entries()) {
    const png = readFileSync(originals[i]);
    if (bytes + png.length > limit) flush();
    files.set(src, png);
    bytes += png.length;
  }
  flush();
  return urls;
}
