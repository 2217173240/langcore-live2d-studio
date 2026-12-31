import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { browserTest } from '../helpers/browser.mjs';

const read = path => readFileSync(new URL('../../' + path, import.meta.url));

function outfitPack() {
  const pack = JSON.parse(read('src/characters/langcore/pack.json'));
  const rig = read('public/model/rig.json');
  const parts = JSON.parse(rig).parts;
  // Isolate the ribbon so its removal is observable in the WebGL output, even with idle motion.
  const onlyRibbon = Object.fromEntries(parts.map(({ id }) => [id, id === 'ribbon_R']));
  pack.id = 'outfit-visibility';
  pack.i18n.en.name = 'Outfit preview';
  pack.expressions = [
    {
      id: 'unworn', name: 'Unworn',
      partVisibility: { hip_pouch_ribbon_L: false, ribbon_R: false, strap_L: false, strap_R: false },
    },
    { id: 'worn', name: 'Worn', partVisibility: onlyRibbon },
  ];
  const files = {
    'pack.json': strToU8(JSON.stringify(pack)),
    'avatar.png': read('public/model/avatar.png'),
    'rig.json': rig,
  };
  for (const { src } of parts) {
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
  const expectPaint = visible => page.waitForFunction(expected => {
    const stage = document.querySelector('main canvas.stage-canvas-transition');
    if (!stage?.width || !stage.height) return false;
    const probe = document.createElement('canvas');
    const ctx = probe.getContext('2d');
    ctx.drawImage(stage, 0, 0, probe.width, probe.height);
    const pixels = ctx.getImageData(0, 0, probe.width, probe.height).data;
    return pixels.some((value, i) => i % 4 === 3 && value > 0) === expected;
  }, visible);
  await expectCount(0);
  await outfit.click();
  await expectCount(4);
  await page.locator('[data-expr-id=default]').click();
  await outfit.click();
  await expectCount(0);
  await page.locator('[data-expr-id=worn]').click();
  await expectCount(1);
  await expectPaint(true);
  await outfit.click();
  await expectCount(0);
  await expectPaint(false);
  await page.keyboard.press('Control+z');
  await expectCount(1);
  await expectPaint(true);
  await page.keyboard.press('Control+Shift+z');
  await expectCount(0);
  await expectPaint(false);
});

browserTest('the workshop loads covers as they become visible and defers gallery metadata until opened', async (_, { page, origin }) => {
  const gallery = JSON.parse(read('src/workshop/pieces.json'));
  // The single-character source archive omits workshop art.
  const available = gallery.filter(piece => existsSync(new URL('../../docs/workshop/' + piece.cover, import.meta.url)));
  const requests = new Set();
  const images = new Map();
  page.on('request', request => {
    requests.add(new URL(request.url()).pathname);
    if (request.resourceType() === 'image') images.set(request.url(), request);
  });
  await page.setViewportSize({ width: 1080, height: 768 });
  await page.goto(origin + '/?mode=manual&char=langcore');
  const open = page.getByRole('button', { name: /^Workshop\./ });
  await open.waitFor();
  const visibleCovers = () => open.locator('img:visible').evaluateAll(async covers => {
    await Promise.all(covers.map(cover => cover.decode()));
    return covers.map(cover => cover.src);
  });
  const compact = await visibleCovers();
  const beforeResize = new Set(images.keys());
  await page.setViewportSize({ width: 1440, height: 768 });
  const wide = await visibleCovers();
  const revealed = wide.filter(src => !compact.includes(src));
  if (available.length) {
    assert.ok(compact.length && revealed.length);
    const coverNames = new Set(available.map(piece => piece.cover));
    for (const src of new Set([...compact, ...wide])) {
      const name = new URL(src).pathname.split('/').at(-1);
      assert.ok(coverNames.has(name), src);
      const response = await images.get(src)?.response();
      assert.ok(response?.ok(), src);
      const bytes = (await response.body()).byteLength;
      assert.ok(bytes > 0 && bytes <= 8 * 1024, `Workshop thumbnail ${name} uses ${bytes} bytes`);
    }
    for (const src of revealed) {
      assert.equal(beforeResize.has(src), false, 'hidden workshop covers should wait for more space');
    }
  }
  assert.equal(requests.has('/src/workshop/pieces.json'), false);
  await open.click();
  const drawer = page.getByRole('region', { name: 'Workshop' });
  await drawer.getByText(gallery[0].title.en, { exact: true }).first().waitFor();
  assert.ok(requests.has('/src/workshop/pieces.json'));
  const covers = drawer.locator('a img');
  assert.equal(await covers.count(), available.length);
  const nonDeferred = drawer.locator('a img:not([loading="lazy"][decoding="async"])');
  assert.equal(await nonDeferred.count(), 0);
});
