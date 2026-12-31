import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = new URL('../', import.meta.url);

test('built-in packs offer their small WebP avatar first and keep the pack.json candidates as fallback', async (t) => {
  const server = await createServer({
    root: fileURLToPath(root),
    configFile: false,
    logLevel: 'error',
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  t.after(() => server.close());
  const { CHARACTER_PACKS } = await server.ssrLoadModule('/src/characters/registry.ts');

  assert.ok(CHARACTER_PACKS.length > 0);
  for (const { id, assetBase, avatar } of CHARACTER_PACKS) {
    const declared = JSON.parse(readFileSync(new URL(`src/characters/${id}/pack.json`, root), 'utf8'))
      .avatar.candidates.map(path => /^(?:\.\/|\/)/.test(path) ? path : `${assetBase}/${path}`);
    const webp = `src/characters/${id}/avatar.webp`;
    // Packs without a WebP copy, and the source ZIP, use the original files.
    if (!existsSync(new URL(webp, root))) {
      assert.deepEqual(avatar.candidates, declared, id);
      continue;
    }
    const [thumbnail, ...fallbacks] = avatar.candidates;
    assert.ok(new URL(thumbnail, root).pathname.endsWith('/' + webp), id);
    assert.deepEqual(fallbacks, declared, id);
    assert.ok(statSync(new URL(webp, root)).size <= 64 * 1024, `${webp} exceeds 64 KB`);
  }
});
