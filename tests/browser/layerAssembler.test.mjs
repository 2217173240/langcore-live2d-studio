import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { extractLocalZipEntries } from '../../src/packages/localZipEntries.ts';
import { browserTest } from '../helpers/browser.mjs';

browserTest('the mobile extension panel keeps local imports reachable when space runs out', async (_, { page, context, origin }) => {
  const cdp = await context.newCDPSession(page);
  await page.emulateMedia({ reducedMotion: 'reduce', contrast: 'more' });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(origin + '/?mode=manual');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.locator('[data-accessory-library-toggle]').click();
  const hub = page.locator('[data-extension-hub]');
  await hub.getByRole('button', { name: /^Accessories \(/ }).click();
  const assemble = hub.getByRole('button', { name: /Assemble Layers/ });
  const close = hub.getByRole('button', { name: 'Close', exact: true });
  for (const [width, height, font] of [[844, 240, 16], [568, 320, 32]]) {
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: font } });
    await page.setViewportSize({ width, height });
    await assemble.click();
    const dialog = page.getByRole('dialog', { name: 'Assemble Local Layers' });
    await dialog.getByText('Cancel', { exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    // Automatic scroll-into-view can hide a nested scroller that traps real wheel input.
    await assemble.hover();
    await page.mouse.wheel(0, -1000);
    await page.waitForFunction(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }, await close.elementHandle());
  }
  await close.click();
  await hub.waitFor({ state: 'detached' });
});

browserTest('real PNG and WebP files retain painted bounds, alpha thresholds and crop pixels', async (_t, { origin, page }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    const { decodeLayerImageFile, encodeRgbaCropToPng, buildAvatarPng } = await import('/src/packages/layerAssemblerBrowser.ts');
    const { assembleRigFromLayers, guessPartRoleFromFilename, validateAssemblyLayers } = await import('/src/packages/layerAssembler.ts');
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 120;
    const ctx = canvas.getContext('2d');
    const decode = async (ext) => {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/' + ext));
      const fileName = 'face_base.' + ext;
      const file = new File([blob], fileName, { type: blob.type });
      const source = await createImageBitmap(file);
      const original = new OffscreenCanvas(160, 120).getContext('2d');
      original.drawImage(source, 0, 0);
      source.close();
      return {
        ...await decodeLayerImageFile(file), assignment: guessPartRoleFromFilename(fileName),
        original: [...original.getImageData(33, 18, 1, 1).data],
      };
    };
    const blank = await decode('png');
    let blankError;
    try { validateAssemblyLayers([blank]); } catch (err) { blankError = err.code; }
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(33, 18, 86, 72);
    ctx.fillStyle = '#0000ff08';
    ctx.fillRect(2, 3, 1, 1);
    const crops = [];
    for (const ext of ['png', 'webp']) {
      const layer = await decode(ext);
      const assemble = (alphaThreshold) => assembleRigFromLayers({
        characterName: 'Painted', layers: [layer], alphaThreshold,
        encodeCrop: encodeRgbaCropToPng, encodeAvatar: buildAvatarPng,
      });
      const normal = await assemble(8);
      const crop = normal.entries.find((entry) => entry.path === 'parts/face_base.png');
      const bitmap = await createImageBitmap(new Blob([crop.data], { type: 'image/png' }));
      const pixel = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      pixel.drawImage(bitmap, 0, 0);
      crops.push({
        region: layer.region, complete: (await assemble(0)).rigJson.parts[0].bounds,
        bounds: normal.rigJson.parts[0].bounds, size: [bitmap.width, bitmap.height],
        original: layer.original, corner: [...pixel.getImageData(0, 0, 1, 1).data],
        center: [...pixel.getImageData(43, 36, 1, 1).data],
      });
      bitmap.close();
    }
    return { blankError, blankBytes: blank.rgba.byteLength, crops };
  });
  assert.equal(result.blankError, 'EMPTY_LAYER');
  assert.equal(result.blankBytes, 0);
  for (const crop of result.crops) {
    assert.deepEqual(crop.region, { x: 2, y: 3, w: 117, h: 87 });
    assert.deepEqual(crop.complete, crop.region);
    assert.deepEqual(crop.bounds, { x: 33, y: 18, w: 86, h: 72 });
    assert.deepEqual(crop.size, [86, 72]);
    assert.deepEqual(crop.corner, crop.original);
    const [r, g, b, a] = crop.center;
    assert.ok(r > 220 && g < 30 && b < 30 && a === 255);
  }
});

browserTest('cancel releases layer previews and a retry downloads a pack that can be previewed and unloaded', async (_t, { origin, page }) => {
  await page.goto(origin + '/?mode=manual');
  const hub = page.locator('[data-extension-hub]');
  const showWearing = async () => {
    if (!await hub.isVisible()) await page.locator('button[data-accessory-library-toggle]:visible').first().click();
    await hub.getByRole('button', { name: /^Accessories \(/ }).click();
  };
  await showWearing();
  const dialog = page.getByRole('dialog', { name: 'Assemble Local Layers' });
  const image = new PNG({ width: 160, height: 120 });
  for (let y = 12; y < 100; y++) {
    for (let x = 30; x < 130; x++) image.data.set([210, 60, 45, 255], (y * 160 + x) * 4);
  }
  const addLayer = async () => {
    await hub.getByRole('button', { name: /Assemble Layers/ }).click();
    await dialog.getByRole('textbox').fill('Ruby Portrait');
    await dialog.locator('input[type="file"]').setInputFiles({
      name: 'face_base.png', mimeType: 'image/png', buffer: PNG.sync.write(image),
    });
    await dialog.getByRole('img', { name: 'face_base.png' }).waitFor();
  };
  await addLayer();
  const preview = dialog.getByRole('button', { name: 'Preview in Studio' });
  const localUrl = await dialog.getByRole('img').getAttribute('src');
  // Start the asynchronous canvas encoder, then cancel before it can deliver a Blob.
  await preview.evaluate((button) => {
    const cancel = button.closest('dialog').querySelector('button[aria-label="Cancel"]');
    button.click();
    cancel.click();
  });
  await dialog.waitFor({ state: 'detached' });
  const canRead = (url) => page.evaluate(async (src) => {
    try { return (await fetch(src)).ok; } catch { return false; }
  }, url);
  assert.equal(await canRead(localUrl), false);
  await addLayer();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download ZIP' }).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), 'ruby-portrait.zip');
  const entries = await extractLocalZipEntries(new Blob([await readFile(await file.path())]));
  const png = (path) => PNG.sync.read(Buffer.from(entries.find((e) => e.path === path).bytes));
  const face = png('parts/face_base.png');
  assert.deepEqual([face.width, face.height], [100, 88]);
  assert.deepEqual([...face.data.subarray(0, 4)], [210, 60, 45, 255]);
  const avatar = png('avatar.png');
  assert.deepEqual([avatar.width, avatar.height], [256, 256]);
  assert.equal(avatar.data[3], 0);
  assert.equal(avatar.data[(128 * 256 + 128) * 4 + 3], 255);
  await preview.click();
  await dialog.waitFor({ state: 'detached' });
  await showWearing();
  const label = hub.getByText('Ruby Portrait', { exact: true });
  await label.waitFor();
  assert.equal(await label.count(), 1);
  const avatarUrl = await hub.getByRole('img', { name: 'Ruby Portrait' }).getAttribute('src');
  assert.equal(await canRead(avatarUrl), true);
  await hub.getByRole('button', { name: 'Unload', exact: true }).click();
  await label.waitFor({ state: 'detached' });
  assert.equal(await canRead(avatarUrl), false);
});
