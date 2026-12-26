import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { PNG } from 'pngjs';
import { browserTest } from '../helpers/browser.mjs';
import { readPsd } from '../helpers/readPsd.mjs';

async function exportOption(page, name) {
  await page.keyboard.press('Control+k');
  const menu = page.getByRole('dialog');
  await menu.getByRole('combobox').fill(name);
  const option = menu.getByRole('option', { name: new RegExp(name, 'i') }).first();
  await option.waitFor();
  return option;
}

async function exportCommand(page, name) {
  await (await exportOption(page, name)).click();
}

browserTest('a first VTS export explains why the character is not ready', async (t, { page, origin }) => {
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/model/rig.json*', async route => {
    await gate.promise;
    await route.continue();
  });
  const downloads = [];
  page.on('download', file => downloads.push(file.suggestedFilename()));
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.getByText('Loading model...').waitFor();
  await exportCommand(page, 'VTube Studio');
  await page.getByRole('status').filter({ hasText: /load the selected character/i }).waitFor();
  gate.resolve();
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  assert.deepEqual(downloads, []);
});

browserTest('stage exports wait for the selected character and recover after a failed switch', async (t, { page, origin }) => {
  const source = new URL('../../public/characters/sori/rig.json', import.meta.url);
  if (!existsSync(source)) return t.skip('The single-character source ZIP omits Sori');
  const expected = JSON.parse(await readFile(source, 'utf8'));
  const rigPath = '**/characters/sori/rig.json*';
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route(rigPath, async route => {
    await gate.promise;
    await route.abort();
  });
  const names = [];
  page.on('download', file => names.push(file.suggestedFilename()));
  const snap = page.getByRole('button', { name: 'Snap', exact: true });
  const notice = page.getByRole('status').filter({ hasText: /load the selected character/i });
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  await page.getByRole('button', { name: /Switch Character · LangCore/ }).click();
  const request = page.waitForRequest(rigPath);
  await page.getByRole('dialog').getByRole('button', { name: 'Sori', exact: true }).click();
  await request;
  await exportCommand(page, 'Export rig.json');
  await notice.waitFor();
  await snap.click();
  gate.resolve();
  const error = page.getByRole('alert');
  await error.getByText(/Failed to load model/).waitFor();
  await exportCommand(page, 'VTube Studio');
  await notice.waitFor();
  await page.unroute(rigPath);
  await error.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.getByRole('button', { name: /Switch Character · Sori/ }).waitFor();
  assert.deepEqual(names, []);

  async function download(button) {
    // Arm the listener at the export action, after finding the menu item.
    const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
    return readFile(await file.path());
  }
  const rig = JSON.parse(await download(await exportOption(page, 'Export rig.json')));
  assert.equal(rig.packId, 'sori');
  assert.equal(rig.modelName, expected.modelName);
  const png = PNG.sync.read(await download(snap));
  assert.ok(png.data.some((value, i) => i % 4 === 3 && value > 0));
  const files = unzipSync(await download(await exportOption(page, 'VTube Studio')));
  const parts = JSON.parse(Buffer.from(files['parts.json']));
  assert.equal(parts.character, expected.modelName);
  assert.equal(parts.parts.length, expected.parts.length);
  const { layers } = readPsd(files[parts.psd]);
  const artwork = [...expected.parts].sort((a, b) => a.zIndex - b.zIndex);
  assert.equal(layers.length, artwork.length);
  for (const [i, part] of artwork.entries()) {
    const layer = layers[i];
    assert.equal(layer.width, Math.round(part.bounds.w * parts.scale));
    assert.equal(layer.height, Math.round(part.bounds.h * parts.scale));
    // Compare straight RGBA, including edge colours lost by premultiplication.
    // Only native-size PNGs have an exact reference in the Node PNG decoder.
    if (!part.src.endsWith('.png')) continue;
    const original = PNG.sync.read(await readFile(new URL('../../public/' + part.src, import.meta.url)));
    if (original.width === layer.width && original.height === layer.height) {
      assert.ok(layer.rgba.equals(original.data), `PSD changed pixels in ${part.id}`);
    }
  }
  assert.equal(names.length, 3);
  assert.ok(names.every(name => name.startsWith('sori-')));
});
