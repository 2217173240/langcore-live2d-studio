import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import test from 'node:test';
import { createServer } from 'vite';
import { petBridgePlugin } from '../server/petBridgePlugin.ts';

test('an unusable Electron install never reports a successful pet launch', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pet-launch-'));
  const previous = process.env.ELECTRON_OVERRIDE_DIST_PATH;
  process.env.ELECTRON_OVERRIDE_DIST_PATH = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.ELECTRON_OVERRIDE_DIST_PATH;
    else process.env.ELECTRON_OVERRIDE_DIST_PATH = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const server = await createServer({
    configFile: false, envFile: false, logLevel: 'silent', cacheDir: join(dir, 'cache'),
    plugins: [petBridgePlugin()],
    server: { host: '127.0.0.1', port: 0, ws: false, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => server.close());
  await server.listen();
  const root = 'http://127.0.0.1:' + server.httpServer.address().port + '/api/pet/';
  const status = async () => (await fetch(root + 'status')).json();
  const open = async () => {
    const response = await fetch(root + 'open', { method: 'POST', body: '{}' });
    const result = await response.json();
    assert.equal(response.ok, false);
    assert.equal(result.ok, false);
    assert.equal(result.status.open, false);
  };
  const require = createRequire(import.meta.url);
  let binary;
  try {
    binary = require('electron');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    assert.equal((await status()).electronAvailable, false);
    await open();
    return;
  }
  assert.ok(binary.startsWith(dir + sep));
  mkdirSync(dirname(binary), { recursive: true });
  mkdirSync(binary);
  assert.equal((await status()).electronAvailable, false);
  rmdirSync(binary);
  // The OS rejects this launch even though the file has execute permission.
  writeFileSync(binary, '#!' + join(dir, 'missing-interpreter') + '\n', { mode: 0o600 });
  if (process.platform !== 'win32') {
    assert.equal((await status()).electronAvailable, false);
    chmodSync(binary, 0o700);
  }
  await Promise.all([open(), open()]);
  assert.equal((await status()).open, false);
});
