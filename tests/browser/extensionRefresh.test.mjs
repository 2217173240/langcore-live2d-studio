import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { browserTest } from '../helpers/browser.mjs';

browserTest('a temporary outage preserves worn accessories for the next load while confirmed deletions expire', async (_, { page, origin }) => {
  const storage = 'live2d-studio-worn-accessories';
  const png = readFileSync(new URL('../../public/model/parts/cat_ear_L.png', import.meta.url));
  const { width, height } = PNG.sync.read(png);
  const saved = ['limited', 'mixed', 'offline', 'busy', 'deleted'].map((name, i) => ({
    key: String(i + 1).repeat(16), id: null, name, anchor: 'head', width, height,
    placement: { x: 0.25, y: 0, size: 1.5 },
    src: `https://raw.githubusercontent.com/local/wardrobe/main/assets/${name}.png`,
  }));
  await page.goto(origin + '/__blank');
  await page.evaluate(({ storage, saved }) => localStorage.setItem(storage, JSON.stringify(saved)), { storage, saved });
  const readWorn = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), storage);
  let recovered = false;
  await page.route(/^https:\/\/(?:raw\.githubusercontent\.com\/|cdn\.jsdelivr\.net\/gh\/)local\/wardrobe[@/]main\/assets\//, route => {
    const url = new URL(route.request().url());
    const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    if (recovered) return route.fulfill({ headers, contentType: 'image/png', body: png });
    if (url.pathname.endsWith('/offline.png')) return route.abort();
    if (url.pathname.endsWith('/busy.png')) return route.fulfill({ headers, status: 503 });
    const missing = url.pathname.endsWith('/deleted.png') ||
      (url.pathname.endsWith('/mixed.png') && url.hostname === 'raw.githubusercontent.com');
    return route.fulfill({ headers, status: missing ? 404 : 429 });
  });

  await page.goto(origin + '/?mode=manual');
  await page.waitForFunction(key => !JSON.parse(localStorage.getItem(key)).some(item => item.name === 'deleted'), storage);
  const retained = saved.filter(item => item.name !== 'deleted');
  assert.deepEqual(await readWorn(), retained);
  // Finish the first Studio session before observing the retry's image requests.
  await page.goto(origin + '/__blank');
  recovered = true;
  const pictures = retained.map(item => page.waitForResponse(response =>
    response.url() === item.src && response.request().method() === 'GET' && response.ok()
  ));
  await page.goto(origin + '/?mode=manual');
  for (const response of await Promise.all(pictures)) assert.ok((await response.body()).equals(png));
  assert.deepEqual(await readWorn(), retained);
});

// Keep the bundled rig's canvas and face geometry. Two single-color revisions make
// the actual texture drawn by each actor independently observable.
function writeCharacter(dir, color) {
  const read = (path) => JSON.parse(readFileSync(new URL('../../' + path, import.meta.url), 'utf8'));
  const pack = read('src/characters/langcore/pack.json');
  const rig = read('public/model/rig.json');
  const face = rig.parts.find((part) => part.id === 'face_base');
  const png = new PNG({ width: face.bounds.w, height: face.bounds.h });
  const rgba = color === 'red' ? [255, 0, 0, 255] : [0, 0, 255, 255];
  for (let i = 0; i < png.data.length; i += 4) png.data.set(rgba, i);
  writeFileSync(join(dir, color + '.png'), PNG.sync.write(png));
  writeFileSync(join(dir, 'pack.json'), JSON.stringify({
    ...pack, assetBase: './', avatar: { candidates: [color + '.png'] }, props: [],
  }));
  writeFileSync(join(dir, 'rig.json'), JSON.stringify({
    ...rig, bust: false, faceTurn: undefined, parts: [{ ...face, src: './' + color + '.png' }],
  }));
}

async function expectActorColor(page, channel) {
  await page.waitForFunction((channel) => {
    const guest = document.querySelector('canvas[data-stage-guest]');
    const main = guest?.parentElement.querySelector('canvas:not([data-stage-guest])');
    if (!main || !guest || Number(getComputedStyle(guest).opacity) === 0) return false;
    const ctx = new OffscreenCanvas(128, 96).getContext('2d');
    return [main, guest].every((canvas) => {
      ctx.clearRect(0, 0, 128, 96);
      ctx.drawImage(canvas, 0, 0, 128, 96);
      const pixels = ctx.getImageData(0, 0, 128, 96).data;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + channel] > 240 && pixels[i + 2 - channel] < 15 &&
            pixels[i + 1] < 15 && pixels[i + 3] > 240) return true;
      }
      return false;
    });
  }, channel);
}

async function openRepository(t, page, origin) {
  const repo = 'local/wardrobe@v1.0.0';
  const dir = mkdtempSync(join(tmpdir(), 'wardrobe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = join(dir, 'langcore.json');
  mkdirSync(join(dir, 'assets'));
  for (const name of ['eye_L_closed.png', 'cat_ear_L.png']) {
    copyFileSync(new URL('../../public/model/parts/' + name, import.meta.url), join(dir, 'assets', name));
  }
  // An inert document exercises only Studio's own SDK. No plugin script runs.
  const document = join(dir, 'clock.html');
  writeFileSync(document, '<p>Local clock</p>');
  const write = (color, image, expressions) => {
    if (color) writeCharacter(dir, color);
    if (expressions) writeFileSync(join(dir, 'poses.json'), JSON.stringify({ schema: 1, expressions }));
    writeFileSync(manifest, JSON.stringify({
      schema: 1, name: 'Wardrobe', characters: color ? ['pack.json'] : [],
      accessories: image ? [{ file: `assets/${image}.png`, id: 'badge', name: image }] : [],
      plugins: expressions
        ? [{ id: 'poses', kind: 'declarative', entry: 'poses.json' }]
        : [{ id: 'clock', kind: 'sandbox', entry: 'clock.html', permissions: ['storage:scoped'] }],
    }));
  };
  const requests = [];
  await page.route(/^https:\/\/(?:raw\.githubusercontent\.com\/|cdn\.jsdelivr\.net\/gh\/)local\/wardrobe[@/]v1\.0\.0\//, async (route) => {
    const path = new URL(route.request().url()).pathname.split('v1.0.0/')[1];
    requests.push(path);
    await route.fulfill({ path: join(dir, path), headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } });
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

browserTest('reselecting a declarative expression preserves redo of the next pose', async (t, { page, origin }) => {
  const { hub, load, write } = await openRepository(t, page, origin);
  write(false, null, [
    { id: 'left', label: 'Turn left', params: { ParamAngleX: -12 } },
    { id: 'right', label: 'Turn right', params: { ParamAngleX: 12 } },
  ]);
  await load();
  const left = hub.getByRole('button', { name: /Turn left/ });
  const yaw = page.locator('[data-parameter="ParamAngleX"] input');
  await left.click();
  await hub.getByRole('button', { name: /Turn right/ }).click();
  await page.keyboard.press('Control+z');
  assert.equal(await yaw.inputValue(), '-12');
  await left.click();
  assert.ok(await page.getByRole('button', { name: 'Redo', exact: true }).isEnabled());
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await yaw.inputValue(), '12');
});

browserTest('a linked package wears a new pin but respects removal while the link reloads', async (t, { page, origin }) => {
  const { repo, hub, open, button, write } = await openRepository(t, page, origin);
  write(false, 'cat_ear_L');
  await page.goto(origin + '/?mode=manual&pkg=' + repo);
  await open();
  await button('Accessories (1)').click();
  await button('Take off').waitFor();
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/langcore.json*', async route => {
    await gate.promise;
    await route.fallback();
  });
  await page.reload();
  await open();
  await button('Accessories (1)').click();
  await button('Take off').click();
  await button('Accessories (0)').waitFor();
  gate.resolve();
  await button('GitHub Repo').click();
  await hub.getByRole('link', { name: repo, exact: true }).waitFor();
  assert.equal(await button('Wear').count(), 1);
  // Reopen without a fresh auto-wear instruction and check the user's saved selection.
  await page.goto(origin + '/?mode=manual');
  await open();
  await button('Accessories (0)').waitFor();
});

browserTest('a late URL package respects a manual return to the original character', async (t, { page, origin }) => {
  if (!existsSync(new URL('../../public/characters/sori/rig.json', import.meta.url))) {
    return t.skip('The single-character source ZIP omits Sori');
  }
  const { repo, hub, open, button, write, requests } = await openRepository(t, page, origin);
  write('red', null);
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/langcore.json*', async route => {
    await gate.promise;
    await route.fallback();
  });
  await page.goto(origin + '/?mode=manual&pkg=' + repo);
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const switcher = name => page.getByRole('button', { name: new RegExp('Switch Character · ' + name) });
  for (const [from, to] of [['LangCore', 'Sori'], ['Sori', 'LangCore']]) {
    await switcher(from).click();
    await page.getByRole('dialog').getByRole('button', { name: to, exact: true }).click();
    await switcher(to).waitFor();
  }
  await page.getByRole('button', { name: 'A', exact: true }).click();
  gate.resolve();
  await open();
  await button('GitHub Repo').click();
  await hub.getByRole('link', { name: repo, exact: true }).waitFor();
  assert.equal(requests.includes('rig.json'), false);
  assert.ok(await page.getByRole('button', { name: 'Undo', exact: true }).isEnabled());
  await button('Set as Main').click();
  await open();
  await button('Active Main').waitFor();
  assert.ok(requests.includes('rig.json'));
  // A fresh visit without an intervening selection still activates the linked pack.
  await page.reload();
  await open();
  await button('GitHub Repo').click();
  await button('Active Main').waitFor();
});

browserTest('approved SDK storage respects persisted quotas across stop, restart and uninstall', async (t, { page, origin }) => {
  const { repo, hub, button, write, load } = await openRepository(t, page, origin);
  write(false, null);
  await load();
  const start = async () => {
    await button('Trust & Run').click();
    await page.getByRole('button', { name: /I understand/ }).click();
    const frame = page.frameLocator('iframe[title="clock"]').locator('body');
    await frame.waitFor({ state: 'attached' });
    return frame;
  };
  const first = await start();
  const prefix = 'langcore:plugin:' + repo + ':clock:';
  assert.equal(await first.evaluate(() => window.LangCore.storage.set('a', 'x'.repeat(32767))), true);
  await button('Stop').click();
  await page.locator('iframe[title="clock"]').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate((key) => localStorage.getItem(key)?.length, prefix + 'a'), 32767);
  const next = await start();
  const result = await next.evaluate(async () => {
    const { storage } = window.LangCore;
    const size = (await storage.get('a')).length;
    const overBytes = await storage.set('b', '1').catch((e) => e.message);
    const rejected = await storage.get('b');
    await storage.set('a', 'small');
    for (let i = 1; i < 32; i++) await storage.set('k' + i, '1');
    const overCount = await storage.set('overflow', '1').catch((e) => e.message);
    await storage.set('a', null);
    await storage.set('overflow', '2');
    return { size, overBytes, rejected, overCount, retry: await storage.get('overflow') };
  });
  assert.equal(result.size, 32767);
  assert.match(result.overBytes, /quota exceeded/i);
  assert.equal(result.rejected, null);
  assert.match(result.overCount, /key limit/i);
  assert.equal(result.retry, '2');
  const unrelated = ['langcore:plugin:local/wardrobe:clock:a', 'langcore:plugin:local/wardrobe-extra:clock:a', 'theme'];
  await page.evaluate((keys) => keys.forEach((key) => localStorage.setItem(key, 'keep')), unrelated);
  await hub.getByRole('button', { name: /^Installed \(/ }).click();
  await button('Unload Repo').click();
  await page.locator('iframe[title="clock"]').waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate((keys) => keys.map((key) => localStorage.getItem(key)), unrelated),
    ['keep', 'keep', 'keep']);
  assert.equal(await page.evaluate((p) => Object.keys(localStorage).filter((k) => k.startsWith(p)).length, prefix), 0);
});

browserTest('offline plugin panels keep the pose and require fresh consent after a cancelled launch', async (t, { page, origin }) => {
  const { button, write, load, requests } = await openRepository(t, page, origin);
  const angle = page.locator('[data-parameter="ParamAngleX"] input');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const initial = await angle.inputValue();
  await angle.press('End');
  const edited = await angle.inputValue();
  assert.notEqual(edited, initial);
  write(false, null);
  await load();
  const offline = route => route.abort('internetdisconnected');
  await page.route('**/PluginConsentModal.tsx*', offline, { times: 1 });
  await page.route('**/PluginWidgetDock.tsx*', offline);
  const alert = page.getByRole('alert');
  const clock = page.locator('iframe[title="clock"]');
  await button('Trust & Run').click();
  await alert.getByRole('button', { name: 'Close' }).click();
  assert.ok(!requests.includes('clock.html'));
  assert.equal(await angle.inputValue(), edited);

  const approve = async () => {
    await button('Trust & Run').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('storage:scoped').waitFor();
    await dialog.getByRole('button', { name: /I understand/ }).click();
    await alert.waitFor();
    assert.equal(await clock.count(), 0);
  };
  await approve();
  await page.keyboard.press('Escape');
  await approve();
  await page.unroute('**/PluginWidgetDock.tsx*', offline);
  await alert.getByRole('button', { name: 'Retry' }).click();
  await clock.waitFor({ state: 'attached' });
  await button('Stop').click();
  await clock.waitFor({ state: 'detached' });
  assert.equal(await angle.inputValue(), edited);
  await page.keyboard.press('Control+z');
  assert.equal(await angle.inputValue(), initial);
});

browserTest('cancelling approval during the source read never starts a widget or a headless frame', async (t, { page, origin }) => {
  const { button, write, load } = await openRepository(t, page, origin);
  write(false, null);
  await load();
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/clock.html', async (route) => {
    await gate.promise;
    await route.fallback();
  });
  await button('Trust & Run').click();
  const source = page.waitForRequest('**/clock.html');
  await page.getByRole('button', { name: /I understand/ }).click();
  const request = await source;
  const failed = page.waitForEvent('requestfailed', (r) => r === request);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  gate.resolve();
  await failed;
  assert.equal(await page.locator('iframe[title="clock"]').count(), 0);
  assert.equal(await button('Trust & Run').count(), 1);
});

browserTest('refresh retains a temporarily unreadable character and reconciles the stage and wearables with a new manifest', async (t, { page, origin }) => {
  const { repo, hub, open, button, requests, load, write } = await openRepository(t, page, origin);
  write('red', 'cat_ear_L');
  await load();
  await button('Set as Main').click();
  await open();
  await button('Active Main').waitFor();
  await button('Add to Stage').click();
  const guest = page.locator('[data-stage-guest]');
  await guest.waitFor();
  await expectActorColor(page, 0);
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
  await expectActorColor(page, 0);
  await page.unroute('**/pack.json', broken);

  write('blue', 'eye_L_closed');
  await load();
  await expectActorColor(page, 2);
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
