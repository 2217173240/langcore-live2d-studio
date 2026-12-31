import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';
import { PNG } from 'pngjs';
import { SAR_CARD_COPY } from '../../src/sarCard/sarCardI18n.ts';
import { SAR_WORKSHOP_COPY } from '../../src/sarCard/sarWorkshopI18n.ts';
import { itemFromFile, itemSlug } from '../../src/sarCard/sarPresets.ts';
import { browserTest } from '../helpers/browser.mjs';
import { download, restoreContext } from '../helpers/cardWebgl.mjs';

const copy = SAR_CARD_COPY.en;
const ws = SAR_WORKSHOP_COPY.en;
const button = (root, name) => root.getByRole('button', { name, exact: true });
const cardFile = (name, extra = {}) => ({
  name: name + '.sarcard.json',
  mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify({
    format: 'langcore-sar-card', version: 1, kind: 'card', name,
    face: { title: name, rarity: 'SR' },
    settings: { back: 2, angle: 0, motion: 0, speed: 200 },
    effect: { material: 5, holo: 0, glass: 0, sand: 0, depth: 20 },
    ...extra,
  })),
});

async function openStage(page, origin) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(origin + '/?mode=manual');
  await button(page, copy.tooltip).click();
  await page.locator('.sar-play:enabled').waitFor({ timeout: 30_000 });
  return page.locator('.sar-lib');
}

browserTest('SAR restores live and imported art after GPU loss, saves the selection and releases both contexts on close', async (_, { page, origin }) => {
  const lib = await openStage(page, origin);
  const display = page.locator('.sar-canvas canvas');
  const actor = page.locator('.sar-actor');
  const canExport = page.locator('.sar-aside .sar-primary:enabled');
  const cannotExport = page.locator('.sar-aside .sar-primary:disabled');
  await canExport.waitFor();
  await restoreContext(actor, 'webgl2', () => cannotExport.waitFor());
  await canExport.waitFor();

  const png = new PNG({ width: 80, height: 100 });
  png.data.fill(Buffer.from([255, 0, 0, 255]));
  const face = { title: 'Rose', character: 'data:image/png;base64,' + PNG.sync.write(png).toString('base64') };
  const input = page.locator('.sar-root input[type=file][hidden]');
  await input.setInputFiles([cardFile('Rose', { face }), cardFile('Future', { version: 999 })]);
  await lib.getByText(ws.newer, { exact: false }).waitFor();
  await lib.locator('[title="Rose"][aria-pressed=true]').waitFor();
  const displayHandle = await display.elementHandle();
  const redSubject = () => page.waitForFunction(canvas => {
    const gl = canvas.getContext('webgl');
    const pixel = new Uint8Array(4);
    gl.readPixels(canvas.width / 2, canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return pixel[0] > 130 && pixel[0] > 2 * Math.max(pixel[1], pixel[2]);
  }, displayHandle);
  await redSubject();
  await restoreContext(display, 'webgl', () => cannotExport.waitFor());
  await canExport.waitFor();
  await redSubject();

  // The shader should have no stars to visit when glitter is off, even after a GPU reset.
  const glints = enabled => page.waitForFunction(([canvas, on]) => {
    const gl = canvas.getContext('webgl');
    const program = gl.getParameter(gl.CURRENT_PROGRAM);
    const count = gl.getUniform(program, gl.getUniformLocation(program, 'u_glintCount'));
    return on ? count > 0 : count === 0;
  }, [displayHandle, enabled]);
  const glitter = page.getByRole('slider', { name: copy.sliders.sand, exact: true });
  await glints(false);
  await glitter.press('ArrowRight');
  await glints(true);
  await glitter.press('Home');
  await glints(false);

  await button(lib, ws.tabInUse).click();
  const exported = await download(page, button(lib, ws.exportFile));
  const current = itemFromFile(JSON.parse(exported.data));
  assert.equal(current.name, 'Rose');
  assert.equal(current.face.character, face.character);
  assert.equal(current.effect.depth, 20);
  assert.equal(current.effect.sand, 0);
  assert.equal(current.settings.back, 2);

  const actorHandle = await actor.elementHandle();
  await page.keyboard.press('Escape');
  await page.locator('.sar-root').waitFor({ state: 'detached' });
  for (const [handle, api] of [[displayHandle, 'webgl'], [actorHandle, 'webgl2']]) {
    assert.ok(await handle.evaluate((canvas, api) => !canvas.isConnected && canvas.getContext(api).isContextLost(), api));
  }
  await page.reload();
  const stored = await page.evaluate(async () => (await import('/src/sarCard/sarWorkshopStore.ts')).listItems());
  assert.deepEqual(stored.map(item => item.name), ['Rose']);
  assert.equal(stored[0].face.character, face.character);
}, { timeout: 120_000 });

async function watchSarDraws(page) {
  await page.addInitScript(() => {
    window.__sarDrawCount = 0;
    const draw = WebGLRenderingContext.prototype.drawArrays;
    WebGLRenderingContext.prototype.drawArrays = function (...args) {
      const sar = this.canvas.parentElement?.classList.contains('sar-canvas');
      if (sar) window.__sarDrawCount++;
      return draw.apply(this, args);
    };
  });
}

browserTest('SAR opens a narrow preview without drawing hidden covers and restores it after showing the library', async (_, { page, origin }) => {
  await watchSarDraws(page);
  await page.setViewportSize({ width: 760, height: 900 });
  const lib = await openStage(page, origin);
  assert.equal(await lib.count(), 0);
  const preview = page.locator('.sar-canvas canvas');
  const readPreview = () => preview.evaluate(canvas => {
    const gl = canvas.getContext('webgl');
    const pixels = new Uint8Array(4 * canvas.width);
    gl.readPixels(0, canvas.height / 2, canvas.width, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return { draws: window.__sarDrawCount, pixels: [...new Uint32Array(pixels.buffer)] };
  });
  const before = await readPreview();
  assert.ok(before.draws > 0 && before.draws <= 2, `hidden library used ${before.draws} draws`);
  assert.ok(new Set(before.pixels).size > 1, 'the preview must show more than a blank canvas');
  await button(page.locator('.sar-head'), ws.library).click();
  const tiles = lib.locator('.sar-tile-pick i');
  await lib.locator('.sar-tile-pick i[style*="data:image/"]').nth(copy.crafts.length).waitFor();
  const covers = await tiles.evaluateAll(async nodes => {
    const urls = nodes.map(el => el.style.backgroundImage.slice(5, -2));
    const sizes = await Promise.all(urls.map(async src => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }));
    return { sizes, distinct: new Set(urls).size };
  });
  assert.equal(covers.distinct, 1 + copy.crafts.length);
  assert.deepEqual(covers.sizes, [[240, 336], ...copy.crafts.map(() => [160, 160])]);
  await page.keyboard.press('Escape');
  await lib.waitFor({ state: 'detached' });
  assert.deepEqual((await readPreview()).pixels, before.pixels);
});

browserTest('SAR keeps the built-in cover when Upload is opened while the narrow preview loads', async (t, { page, origin }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 760, height: 900 });
  await page.goto(origin + '/?mode=manual');
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/model/rig.json*', async route => {
    await gate.promise;
    await route.continue();
  });
  await button(page, copy.tooltip).click();
  const lib = page.locator('.sar-lib');
  await button(page.locator('.sar-head'), ws.library).click();
  await button(lib, ws.tabUpload).click();
  const upload = button(lib, ws.uploadFace);
  assert.ok(await upload.isDisabled());
  gate.resolve();
  await upload.click();
  await lib.getByLabel(ws.name, { exact: true }).fill('Avatar');
  await lib.getByLabel(`${ws.choose} · ${ws.character}`, { exact: true })
    .setInputFiles(fileURLToPath(new URL('../../public/model/avatar.png', import.meta.url)));
  await lib.getByRole('slider', { name: ws.size, exact: true }).waitFor();
  await button(lib, ws.save).click();

  const cover = async name => {
    const image = lib.locator(`.sar-tile-pick[title="${name}"] i[style*="data:image/"]`);
    await image.waitFor();
    return image.evaluate(node => node.style.backgroundImage);
  };
  const saved = await cover('Avatar');
  assert.ok(await cover(ws.defaultFace) !== saved, 'the built-in tile must not show the uploaded portrait');
});

browserTest('SAR saves a stale edit separately and keeps the author and favorites from both tabs', async (_, { page, context, origin }) => {
  const lib = await openStage(page, origin);
  await page.locator('.sar-root input[type=file][hidden]').setInputFiles([
    cardFile('Portrait', { kind: 'face', author: 'Artist', face: { title: 'Original', rarity: 'SR' } }),
    cardFile('Landscape'),
  ]);
  await button(lib, `${ws.favorite}: Portrait`).click();
  await lib.locator('.sar-tile-pick[title="Portrait"]').click();
  await button(lib, ws.tabInUse).click();
  await button(lib, ws.edit).click();
  await lib.getByLabel(ws.titleText, { exact: true }).fill('Other draft');

  // Use the second tab's real IndexedDB and localStorage without launching a second 3D renderer.
  const other = await context.newPage();
  other.setDefaultTimeout(15_000);
  await other.goto(origin + '/__blank');
  const changed = await other.evaluate(async () => {
    const { getItem, listItems, saveItem } = await import('/src/sarCard/sarWorkshopStore.ts');
    const { loadFavorites, saveFavorites } = await import('/src/sarCard/sarLibraryStore.ts');
    const items = await listItems();
    const original = items.find(item => item.name === 'Portrait');
    const favorites = loadFavorites();
    saveFavorites(favorites.add(items.find(item => item.name === 'Landscape').id));
    await saveItem({ ...original, face: { ...original.face, title: 'New portrait' } }, original);
    return { favorite: favorites.has(original.id), title: (await getItem(original.id)).face.title };
  });
  assert.deepEqual(changed, { favorite: true, title: 'New portrait' });
  await button(lib, ws.save).click();
  await button(lib, ws.tabLibrary).waitFor();
  const retained = await other.evaluate(async () => {
    const { listItems } = await import('/src/sarCard/sarWorkshopStore.ts');
    return (await listItems()).find(item => item.name === 'Portrait').face.title;
  });
  assert.equal(retained, 'New portrait');
  const copyName = ws.copyName('Portrait');
  assert.equal(await lib.locator('p[role=status]').innerText(), ws.savedCopy(copyName));
  await button(lib, `${ws.exportFile}: ${copyName}`).waitFor();
  const saved = [];
  for (const name of ['Portrait', copyName]) {
    const { data } = await download(page, button(lib, `${ws.exportFile}: ${name}`));
    const { author, face } = JSON.parse(data);
    saved.push([face.title, author]);
  }
  assert.deepEqual(saved, [['New portrait', 'Artist'], ['Other draft', 'Artist']]);
  for (const name of ['Portrait', 'Landscape']) await button(lib, `${ws.unfavorite}: ${name}`).waitFor();
});

browserTest('SAR publishes the selected batch in the displayed manifest, link and downloaded ZIP', async (_, { page, origin }) => {
  await watchSarDraws(page);
  await page.goto(origin + '/__blank');
  const files = Array.from({ length: 25 }, (_, i) => cardFile('Set ' + i).buffer.toString());
  const changes = await page.evaluate(async entries => {
    const { importFiles, onItemsChange, listItems } = await import('/src/sarCard/sarWorkshopStore.ts');
    const snapshots = [];
    const off = onItemsChange(() => snapshots.push(listItems().then(items => items.length)));
    await importFiles(entries.map((text, i) => new File([text], i + '.sarcard.json')));
    off();
    return Promise.all(snapshots);
  }, files);
  assert.deepEqual(changes, [files.length]);
  const lib = await openStage(page, origin);
  // Reduced-motion opens paused. After art is ready, it must not spend dozens
  // of full shader draws springing toward an idle pose that is already fixed.
  await page.locator('.sar-aside .sar-primary:enabled').waitFor();
  const draws = await page.evaluate(async () => {
    const before = window.__sarDrawCount;
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    return { before, during: window.__sarDrawCount - before };
  });
  // Allow one legitimate art/context redraw, not a sustained animation.
  assert.ok(draws.before > 0, 'preview must have rendered a real frame');
  assert.ok(draws.during <= 1, `paused preview drew ${draws.during} times over four frames`);
  await button(lib, ws.tabUpload).click();
  const publish = lib.locator('.sar-publish');
  const snippet = async () => JSON.parse('{' + await publish.locator('pre').first().innerText() + '}').sarCards;
  const first = await snippet();
  assert.equal(first.length, 24);
  await publish.getByLabel(ws.publishBatch).selectOption('1');
  const second = await snippet();
  assert.equal(second.length, 1);
  assert.ok(!first.includes(second[0]));
  await publish.getByPlaceholder(ws.repoInput).fill('Team/Cards@release');
  const url = new URL(await publish.locator('pre').last().innerText());
  assert.equal(url.searchParams.get('pkg'), 'Team/Cards@release');
  assert.equal(url.searchParams.get('sar'), itemSlug(second[0]));
  const archive = await download(page, publish.getByRole('button', { name: ws.exportBatch }));
  assert.equal(archive.name, 'sar-cards-batch-2.zip');
  const entries = unzipSync(archive.data);
  assert.deepEqual(Object.keys(entries), second);
  const card = itemFromFile(JSON.parse(new TextDecoder().decode(entries[second[0]])));
  const selected = await publish.getByLabel(ws.publishItem).locator('option:checked').textContent();
  assert.ok(selected.endsWith(' · ' + card.name));
  assert.equal(card.settings.back, 2);
}, { timeout: 120_000 });

browserTest('SAR preview keeps playback and both actions reachable on a short screen and restores focus on Escape', async (_, { page, origin }) => {
  await openStage(page, origin);
  const png = new PNG({ width: 50, height: 70 });
  png.data.fill(Buffer.from([64, 100, 255, 255]));
  const face = { title: 'Preview', character: 'data:image/png;base64,' + PNG.sync.write(png).toString('base64') };
  await page.locator('.sar-root input[type=file][hidden]').setInputFiles(cardFile('Preview', { face }));
  await page.locator('[title="Preview"][aria-pressed=true]').waitFor();
  const fps = page.getByRole('combobox', { name: copy.frameRate });
  assert.equal(await fps.inputValue(), '30');
  await fps.selectOption('15');
  const trigger = button(page, copy.exportVideo);
  await trigger.click();
  const preview = page.getByRole('dialog', { name: copy.preview });
  await preview.waitFor({ timeout: 150_000 });
  const close = button(preview, copy.close);
  assert.ok(await close.evaluate(el => el === document.activeElement));
  assert.equal(await preview.getAttribute('aria-modal'), 'true');
  const editor = page.locator('.sar-head button[aria-pressed]').first();
  await editor.evaluate(el => el.focus());
  assert.ok(await close.evaluate(el => el === document.activeElement), 'the editor must be inert behind the modal');
  await page.setViewportSize({ width: 760, height: 360 });
  const video = preview.locator('video');
  await page.waitForFunction(el => el.readyState >= 2 && el.videoWidth > 0, await video.elementHandle());
  const clip = await video.evaluate(el => [el.videoWidth, el.videoHeight, el.duration]);
  assert.deepEqual(clip.slice(0, 2), [1000, 1400]);
  assert.ok(Math.abs(clip[2] - 2) < 0.05, 'the faster export must preserve the two-second loop');
  for (const control of [close, video, preview.getByRole('link')]) {
    assert.ok(await control.evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth &&
        el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }));
  }
  const { data } = await download(page, preview.getByRole('link'));
  const input = new Input({ source: new BufferSource(data), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    assert.equal((await track.computePacketStats()).packetCount, 30, 'two seconds at 15 FPS');
  } finally {
    input.dispose();
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'detached' });
  await page.waitForFunction(el => document.activeElement === el, await trigger.elementHandle());
}, { timeout: 210_000 });
