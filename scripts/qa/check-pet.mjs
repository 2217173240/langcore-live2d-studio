#!/usr/bin/env node
// Run after building dist/: node scripts/qa/check-pet.mjs
// Uses optional Electron and the real preload, without starting the desktop pet or its input poller.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveElectronBinary } from '../../server/electronBinary.ts';
import { createLazyChunkFixtureServer } from './lazy-chunk-fixture.mjs';

const electron = resolveElectronBinary();
if (!electron) {
  console.log('SKIP pet check: optional Electron executable unavailable.');
  process.exit(0);
}

const distDir = fileURLToPath(new URL('../../dist/', import.meta.url));
if (!existsSync(join(distDir, 'index.html'))) {
  console.error('Missing dist/index.html. Build the Studio first with pnpm run build.');
  process.exit(1);
}
const fixture = createLazyChunkFixtureServer({
  distDir,
  initialRules: [
    { match: '/assets/PetApp-', status: 503, remaining: 1 },
    { match: '/rig.json', status: 503, remaining: 1 },
  ],
});
fixture.server.prependListener('request', (_, res) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), gyroscope=(), accelerometer=()');
});
const profile = mkdtempSync(join(tmpdir(), 'pet-qa-'));
const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort());
try {
  const { url } = await fixture.listen();
  const { PATH, SystemRoot, DISPLAY, WAYLAND_DISPLAY, XDG_RUNTIME_DIR } = process.env;
  const { stdout } = await promisify(execFile)(electron, [
    '--user-data-dir=' + profile, '--disable-background-networking', '--mute-audio',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ...(process.platform === 'darwin' ? ['--enable-gpu', '--use-angle=metal'] : []),
    fileURLToPath(new URL('./pet-probe.cjs', import.meta.url)),
  ], {
    timeout: 35_000, killSignal: 'SIGKILL', signal: controller.signal,
    env: {
      PATH, SystemRoot, DISPLAY, WAYLAND_DISPLAY, XDG_RUNTIME_DIR,
      HOME: profile, CFFIXED_USER_HOME: profile, USERPROFILE: profile,
      APPDATA: profile, LOCALAPPDATA: profile, TMPDIR: profile, TEMP: profile, TMP: profile,
      XDG_CONFIG_HOME: profile, XDG_CACHE_HOME: profile, PET_QA_ORIGIN: url,
    },
  });
  const { rules, requests } = fixture.getLog();
  for (const { match } of rules) {
    const codes = requests.filter(r => r.pathname.includes(match)).map(r => r.status);
    assert.ok(codes[0] === 503 && codes.includes(200), `Expected recovery for ${match}, got ${codes}`);
  }
  const { version, character, opaque, transparent } = JSON.parse(stdout);
  const rig = new URL(character.rigUrl, url);
  assert.ok(rig.origin === url && requests.some(r => r.pathname === rig.pathname && r.status === 200),
    'The tray selection must match the rig that loaded');
  console.log(`PASS Electron ${version}: ${character.id}, preload IPC, reload, retry, ${opaque} opaque / ${transparent} transparent samples, teardown`);
} catch (error) {
  if (error.code !== 1 || !error.stdout) throw error;
  console.error(error.stdout);
  process.exitCode = 1;
} finally {
  await fixture.close();
  rmSync(profile, { recursive: true, force: true });
}
