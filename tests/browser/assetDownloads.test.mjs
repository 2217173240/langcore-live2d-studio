import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { zipSync } from 'fflate';
import { PNG } from 'pngjs';
import { browserTest } from '../helpers/browser.mjs';

const read = path => readFileSync(new URL('../../' + path, import.meta.url));
const bytes = async download => readFile(await download.path());
const sourcePath = '/downloads/langcore-source.zip';
// Vite consumes the build's archive URL when this test file's isolated server starts.
process.env.VITE_SOURCE_ZIP = '.' + sourcePath;

browserTest('source consent stays open on a missing ZIP and a retry saves the published bytes', async (_, { page, origin }) => {
  const archive = zipSync({ 'langcore-live2d-studio/LICENSE': read('LICENSE') });
  const downloads = [];
  page.on('download', file => downloads.push(file.suggestedFilename()));
  await page.route('**' + sourcePath, route => route.fulfill({
    contentType: 'text/html', body: read('index.html'),
  }), { times: 1 });
  await page.goto(origin + '/?mode=manual&download=source');
  const consent = page.getByRole('dialog', { name: /Source download/ });
  const agree = consent.getByRole('button', { name: 'Agree and download' });
  await agree.press('Enter');
  await consent.getByRole('alert').waitFor();
  assert.deepEqual(downloads, []);
  await page.route('**' + sourcePath, route => route.fulfill({
    contentType: 'application/octet-stream', body: Buffer.from(archive),
  }));
  const [file] = await Promise.all([page.waitForEvent('download'), agree.click()]);
  assert.deepEqual(await bytes(file), Buffer.from(archive));
  await consent.waitFor({ state: 'hidden' });
  assert.deepEqual(downloads, ['langcore-source.zip']);
});

browserTest('cancelling source consent stops the transfer without saving an incomplete ZIP', async (_, { page, origin }) => {
  const downloads = [];
  page.on('download', file => downloads.push(file.suggestedFilename()));
  await page.goto(origin + '/?mode=manual&download=source');
  const consent = page.getByRole('dialog', { name: /Source download/ });
  const pending = page.waitForResponse(origin + sourcePath);
  await consent.getByRole('button', { name: 'Agree and download' }).click();
  const request = (await pending).request();
  const cancelled = page.waitForEvent('requestfailed', failed => failed === request);
  await consent.getByRole('button', { name: 'Cancel' }).click();
  await cancelled;
  await consent.waitFor({ state: 'hidden' });
  assert.deepEqual(downloads, []);
}, {
  middleware(req, res, next) {
    if (req.url !== sourcePath) return next();
    const zip = zipSync({ 'langcore-live2d-studio/LICENSE': read('LICENSE') });
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip.length });
    res.write(zip.subarray(0, zip.length / 2));
  },
});

browserTest('Inspect Layer saves original PNG bytes and turns a native WebP into a decodable PNG', async (_, { page, origin }) => {
  const rig = JSON.parse(read('public/model/rig.json'));
  const hair = rig.parts.find(p => p.id === 'back_hair');
  const original = read('public/' + hair.src);
  await page.goto(origin + '/__blank');
  const { image, reference } = await page.evaluate(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    // A different colour with the same silhouette detects a fallback to the original PNG.
    ctx.filter = 'invert(1)';
    ctx.drawImage(image, 0, 0);
    const encoded = canvas.toDataURL('image/webp');
    image.src = encoded;
    await image.decode();
    ctx.filter = 'none';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0);
    return { image: encoded, reference: canvas.toDataURL() };
  }, hair.src);
  assert.ok(image.startsWith('data:image/webp;base64,'));
  hair.src = './model/parts/back_hair.webp';
  await page.route('**/model/rig.json*', route => route.fulfill({ json: rig }));
  await page.route('**/model/parts/back_hair.webp*', route => route.fulfill({
    contentType: 'image/webp', body: Buffer.from(image.split(',')[1], 'base64'),
  }));
  await page.goto(origin + '/?mode=manual&char=langcore');
  const inspector = page.locator('[data-tour=inspector]');
  await inspector.getByRole('button', { name: 'Layers', exact: true }).click();
  await inspector.getByRole('searchbox').fill('Back Hair');
  await inspector.getByRole('button', { name: /Inspect Layer.*Back Hair/ }).first().click();
  const save = page.getByText('Download PNG', { exact: true });
  const [file] = await Promise.all([page.waitForEvent('download'), save.click()]);
  assert.equal(file.suggestedFilename(), 'back_hair.png');
  const layer = PNG.sync.read(await bytes(file));
  const source = PNG.sync.read(original);
  assert.equal(layer.width, source.width);
  assert.equal(layer.height, source.height);
  const decoded = PNG.sync.read(Buffer.from(reference.split(',')[1], 'base64'));
  // Alpha round trips through a premultiplied canvas. Compare RGB only where
  // that conversion is lossless, and check the complete silhouette separately.
  let opaque = 0;
  for (let i = 0; i < layer.data.length; i += 4) {
    if (layer.data[i + 3] !== 255) continue;
    opaque++;
    if (layer.data.readUInt32BE(i) !== decoded.data.readUInt32BE(i)) {
      assert.fail(`PNG colour differs from the WebP at pixel ${i / 4}`);
    }
  }
  assert.ok(opaque > 0);
  assert.deepEqual(layer.data.filter((_, i) => i % 4 === 3), source.data.filter((_, i) => i % 4 === 3));

  await page.keyboard.press('Escape');
  await inspector.getByRole('searchbox').fill('Right Side Hair');
  await inspector.getByRole('button', { name: /Inspect Layer.*Right Side Hair/ }).first().click();
  const right = rig.parts.find(p => p.id === 'hair_side_R');
  const requests = [];
  page.on('download', file => requests.push(file.suggestedFilename()));
  await page.route('**/model/parts/hair_side_R.png*', route => route.fulfill({
    contentType: 'text/html', body: read('index.html'),
  }), { times: 1 });
  await save.click();
  await page.getByRole('dialog').getByRole('alert').waitFor();
  assert.deepEqual(requests, []);
  const [retry] = await Promise.all([page.waitForEvent('download'), save.click()]);
  assert.deepEqual(await bytes(retry), read('public/' + right.src));
  assert.deepEqual(requests, ['hair_side_R.png']);
});
