import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { browserTest } from '../helpers/browser.mjs';

const read = path => readFileSync(new URL('../../' + path, import.meta.url));

function outfitPack() {
  const pack = JSON.parse(read('src/characters/langcore/pack.json'));
  const rig = read('public/model/rig.json');
  pack.id = 'outfit-visibility';
  pack.i18n.en.name = 'Outfit preview';
  pack.expressions = [
    {
      id: 'unworn', name: 'Unworn',
      partVisibility: { hip_pouch_ribbon_L: false, ribbon_R: false, strap_L: false, strap_R: false },
    },
    { id: 'worn', name: 'Worn', partVisibility: { ribbon_R: true } },
  ];
  const files = {
    'pack.json': strToU8(JSON.stringify(pack)),
    'avatar.png': read('public/model/avatar.png'),
    'rig.json': rig,
  };
  for (const { src } of JSON.parse(rig).parts) {
    files['parts/' + src.split('/').at(-1)] = read('public/' + src);
  }
  return Buffer.from(zipSync(files, { level: 0 }));
}

browserTest('outfit actions and undo follow the layers shown by a local expression', async (t, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  const outfit = page.getByTestId('outfit-accessories-toggle');
  await outfit.waitFor();
  assert.match(await page.title(), /LangCore/);

  const toggle = page.locator('[data-accessory-library-toggle]');
  await toggle.click();
  const hub = page.locator('[data-extension-hub]');
  await hub.getByRole('button', { name: /^Accessories \(/ }).click();
  await hub.getByTestId('local-pack-zip-input').setInputFiles({
    name: 'outfit.zip', mimeType: 'application/zip', buffer: outfitPack(),
  });
  await hub.getByRole('button', { name: 'Active Main', exact: true }).waitFor();
  await toggle.click();
  await page.locator('[data-expr-id=unworn]').click();
  assert.match(await page.title(), /Outfit preview/);
  const expectCount = async n => {
    await page.getByText(`Outfit Accessories (${n}/4)`, { exact: true }).waitFor();
    assert.equal(await outfit.innerText(), n > 0 ? 'Take Off' : 'Put Back');
  };
  await expectCount(0);
  await outfit.click();
  await expectCount(4);
  await page.locator('[data-expr-id=default]').click();
  await outfit.click();
  await expectCount(0);
  await page.locator('[data-expr-id=worn]').click();
  await expectCount(1);
  await outfit.click();
  await expectCount(0);
  await page.keyboard.press('Control+z');
  await expectCount(1);
  await page.keyboard.press('Control+Shift+z');
  await expectCount(0);
});

browserTest('the workshop defers gallery metadata and lazy-loads expanded covers', async (t, { page, origin }) => {
  const gallery = JSON.parse(read('src/workshop/pieces.json'));
  const requests = new Set();
  page.on('request', request => requests.add(new URL(request.url()).pathname));
  await page.goto(origin + '/?mode=manual&char=langcore');
  const open = page.getByRole('button', { name: /^Workshop\./ });
  await open.waitFor();
  assert.equal(requests.has('/src/workshop/pieces.json'), false);
  await open.click();
  const drawer = page.getByRole('region', { name: 'Workshop' });
  await drawer.getByText(gallery[0].title.en, { exact: true }).first().waitFor();
  assert.ok(requests.has('/src/workshop/pieces.json'));
  const covers = drawer.locator('a img');
  // The single-character source archive omits workshop art.
  const available = gallery.filter(piece => existsSync(new URL('../../docs/workshop/' + piece.cover, import.meta.url)));
  assert.equal(await covers.count(), available.length);
  const nonDeferred = drawer.locator('a img:not([loading="lazy"][decoding="async"])');
  assert.equal(await nonDeferred.count(), 0);
});
