import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserTest } from '../helpers/browser.mjs';

// Serve the bundled character as a standalone repository, with editable local manifests.
async function openRepository(t, page, origin) {
  const repo = 'local/wardrobe@v1.0.0';
  const dir = mkdtempSync(join(tmpdir(), 'wardrobe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = join(dir, 'langcore.json');
  const write = (characters, image) => writeFileSync(manifest, JSON.stringify({
    schema: 1, name: 'Wardrobe', characters: characters ? ['pack.json'] : [],
    accessories: image ? [{ file: `assets/${image}.png`, id: 'badge', name: image }] : [],
    plugins: [{ id: 'clock', kind: 'sandbox', entry: 'clock.html', permissions: ['storage:scoped'] }],
  }));
  const source = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
  const requests = [];
  await page.route(/^https:\/\/(?:raw\.githubusercontent\.com\/|cdn\.jsdelivr\.net\/gh\/)local\/wardrobe[@/]v1\.0\.0\//, async (route) => {
    const path = new URL(route.request().url()).pathname.split('v1.0.0/')[1];
    requests.push(path);
    if (path === 'clock.html') return route.abort();
    const file = path === 'langcore.json' ? manifest
      : path === 'pack.json' ? source('src/characters/langcore/pack.json')
      : source('public/' + path.replace(/^assets\//, 'model/parts/').replace(/^model\/model\//, 'model/'));
    await route.fulfill({ path: file, headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } });
  });
  await page.goto(origin + '/?mode=manual');
  const hub = page.locator('[data-extension-hub]');
  const button = (name) => hub.getByRole('button', { name, exact: true });
  const open = async () => {
    if (!await hub.isVisible()) await page.locator('button[data-accessory-library-toggle]:visible').first().click();
    await hub.waitFor();
  };
  const load = async () => {
    await open();
    await button('GitHub Repo').click();
    await hub.getByRole('textbox').fill(repo);
    await button('Load').click();
    await hub.getByRole('link', { name: repo, exact: true }).waitFor();
  };
  return { repo, hub, open, load, button, write, requests };
}

browserTest('refresh retains a temporarily unreadable character and reconciles the stage and wearables with a new manifest', async (t, { page, origin }) => {
  const { repo, hub, open, button, requests, load, write } = await openRepository(t, page, origin);
  write(true, 'cat_ear_L');
  await load();
  await button('Set as Main').click();
  await open();
  await button('Active Main').waitFor();
  await button('Add to Stage').click();
  const guest = page.locator('[data-stage-guest]');
  await guest.waitFor();
  await open();
  await button('Wear').click();
  await button('Take off').waitFor();
  await button('Trust & Run').click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.ok(!requests.includes('clock.html'));
  const broken = (route) => route.abort();
  await page.route('**/pack.json', broken);
  await load();
  await hub.getByRole('alert').waitFor();
  assert.equal(await button('Active Main').count(), 1);
  assert.equal(await button('Take off').count(), 1);
  assert.equal(await guest.count(), 1);
  await page.unroute('**/pack.json', broken);

  write(true, 'eye_L_closed');
  const reloads = Promise.withResolvers();
  let remaining = 2;
  const observe = (request) => {
    if (request.url().includes('/wardrobe@v1.0.0/model/rig.json') && --remaining === 0) reloads.resolve();
  };
  page.on('request', observe);
  await load();
  await reloads.promise;
  page.off('request', observe);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('live2d-studio-worn-accessories'))[0]?.src.endsWith('/eye_L_closed.png'));
  assert.equal(await hub.getByRole('alert').count(), 0);

  write(false, null);
  await load();
  await guest.waitFor({ state: 'detached' });
  await page.waitForFunction(() => !localStorage.getItem('live2d-studio-stage-cast') &&
    localStorage.getItem('live2d-studio-worn-accessories') === '[]');
  assert.equal(await page.evaluate(async (id) => {
    const { findCharacterPack } = await import('/src/characters/registry.ts');
    return Boolean(findCharacterPack(id));
  }, `gh:${repo}:langcore`), false);
});

browserTest('an accessory still decoding at uninstall cannot be worn after the repo is gone', async (t, { page, origin }) => {
  const { hub, button, write, load } = await openRepository(t, page, origin);
  write(false, 'cat_ear_L');
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/assets/cat_ear_L.png', async (route) => {
    await gate.promise;
    await route.fallback();
  });
  await load();
  await button('Wear').click();
  await hub.getByRole('button', { name: /^Installed \(/ }).click();
  await button('Unload Repo').click();
  await hub.getByRole('button', { name: 'Installed (0)' }).waitFor();
  gate.resolve();
  await load();
  await hub.getByRole('img', { name: 'cat_ear_L' }).evaluate((img) => img.decode());
  assert.equal(await button('Wear').count(), 1);
  assert.equal(await page.evaluate(() => localStorage.getItem('live2d-studio-worn-accessories')), '[]');
});
