// npm run build && node tests/sarRuntime.browser.mjs. Playwright setup: scripts/benchmark-live2d/README.md.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';
import { DEFAULT_FACE, itemToFile } from '../src/sarCard/sarPresets.ts';

const { chromium } = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_ENTRY)).href : 'playwright');
const server = await preview({
  configFile: 'config/vite.config.ts', logLevel: 'error',
  build: { outDir: process.argv[2] ?? 'dist' },
  preview: { host: '127.0.0.1', port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    args: process.platform === 'darwin' ? ['--use-gl=angle', '--use-angle=metal', '--enable-webgl'] : [],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('live2d-studio-tour-done', '1');
    localStorage.setItem('live2d-studio-bgm-consent', 'off');
    localStorage.setItem('live2d-studio-brand-guide-dismissed', '1');
    const revoke = URL.revokeObjectURL;
    window.revoked = [];
    URL.revokeObjectURL = url => {
      window.revoked.push(url);
      revoke.call(URL, url);
    };
    const getAll = IDBObjectStore.prototype.getAll;
    window.libraryReads = 0;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.transaction.db.name === 'langcore-sar-workshop') window.libraryReads++;
      return getAll.apply(this, args);
    };
    const draw = WebGLRenderingContext.prototype.drawArrays;
    window.sarDraws = 0;
    WebGLRenderingContext.prototype.drawArrays = function (...args) {
      if (this.canvas.closest('.sar-canvas')) window.sarDraws++;
      return draw.apply(this, args);
    };
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/?char=langcore');
  await page.getByRole('button', { name: /语核酱 SAR/ }).click();
  const generate = page.getByRole('button', { name: '生成预览视频', exact: true });
  await generate.waitFor();
  // A paused stage must settle, preserve its pixels and react to a subsequent scrub.
  const settled = () => page.evaluate(async () => {
    let count = window.sarDraws, still = 0;
    const start = performance.now();
    while (still < 12 && performance.now() - start < 6000) {
      await new Promise(done => requestAnimationFrame(done));
      still = count === window.sarDraws ? still + 1 : 0;
      count = window.sarDraws;
    }
    const canvas = document.querySelector('.sar-canvas canvas');
    const gl = canvas.getContext('webgl');
    const pixels = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    if (!pixels.some((n, i) => i % 4 === 0 && n > 120) || gl.getError()) throw new Error('No usable SAR frame');
    return { still, count, hash: [...new Uint8Array(await crypto.subtle.digest('SHA-256', pixels))] };
  });
  const paused = await settled();
  assert.equal(paused.still, 12);
  assert.ok(paused.count < 20, 'reduced motion should open directly on the resting pose');
  // A failed file must not hide the valid entries or trigger a full library read per file.
  const reads = await page.evaluate(() => window.libraryReads);
  const cards = ['moling', 'ai-gpt'].map(id => {
    const png = readFileSync(resolve('public/characters', id, 'avatar.png'));
    const face = { ...DEFAULT_FACE, character: 'data:image/png;base64,' + png.toString('base64') };
    const buffer = Buffer.from(itemToFile({ kind: 'face', name: id, face }));
    return { name: id + '.sarcard.json', mimeType: 'application/json', buffer };
  });
  const broken = { ...cards[0], name: 'broken.sarcard.json', buffer: cards[0].buffer.subarray(0, 20) };
  await page.locator('.sar-main input[hidden]').setInputFiles([...cards, broken]);
  await page.locator('.sar-tile-pick[title="moling"]').waitFor();
  await page.locator('.sar-tile-pick[title="ai-gpt"]').waitFor();
  await page.getByText(/broken\.sarcard\.json/).first().waitFor();
  assert.equal(await page.evaluate(() => window.libraryReads), reads + 1);
  await page.locator('.sar-bar input').fill('320');
  const moved = await settled();
  assert.equal(moved.still, 12);
  assert.ok(moved.count > paused.count);
  assert.ok(moved.count - paused.count < 10, 'a reduced-motion seek should not animate between poses');
  assert.notDeepEqual(moved.hash, paused.hash);
  for (const [selector, type] of [['.sar-canvas canvas', 'webgl'], ['.sar-actor', 'webgl2']]) {
    const original = await page.locator('.sar-canvas canvas').elementHandle();
    await page.locator(selector).evaluate((node, context) => {
      node.getContext(context).getExtension('WEBGL_lose_context').loseContext();
    }, type);
    await page.waitForFunction(node => !node.isConnected, original);
    await generate.waitFor();
    const restored = await settled();
    assert.equal(restored.still, 12);
    assert.deepEqual(restored.hash, moved.hash);
  }
  await page.locator('.sar-aside .sar-sliders input').last().fill('200');
  await generate.click();
  await page.locator('.sar-progress button').waitFor();
  await page.keyboard.press('Escape');
  await generate.waitFor();
  assert.ok(await generate.evaluate(el => document.activeElement === el));
  await generate.click();
  const video = page.locator('.sar-modal video');
  await video.waitFor({ timeout: 90000 });
  await page.waitForFunction(() => document.querySelector('.sar-modal video')?.readyState >= 2);
  assert.deepEqual(await video.evaluate(v => [v.videoWidth, v.videoHeight, Math.round(v.duration * 30)]), [1000, 1400, 60]);
  const clip = () => video.evaluate(async v => {
    const bytes = await (await fetch(v.src)).arrayBuffer();
    return { url: v.src, hash: [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))] };
  });
  const first = await clip();
  await page.keyboard.press('Escape');
  await video.waitFor({ state: 'detached' });
  assert.ok(await page.evaluate(url => window.revoked.includes(url), first.url));
  // A second preview may reuse the exact encoded bytes without redrawing a single frame.
  const resumed = await settled();
  await generate.click();
  await video.waitFor();
  const reopened = await clip();
  assert.notEqual(reopened.url, first.url);
  assert.deepEqual(reopened.hash, first.hash);
  assert.equal(await page.evaluate(() => window.sarDraws), resumed.count);
  await page.keyboard.press('Escape');
  await video.waitFor({ state: 'detached' });
  assert.ok(await page.evaluate(url => window.revoked.includes(url), reopened.url));
  // A changed loop duration must start a fresh, cancellable job.
  await page.locator('.sar-aside .sar-sliders input').last().fill('100');
  await generate.click();
  await page.locator('.sar-progress button').waitFor();
  await page.keyboard.press('Escape');
  await generate.waitFor();
  assert.ok(await generate.evaluate(el => document.activeElement === el));
  // Editing an open draft while encoding must not publish a clip containing two effects.
  await page.locator('.sar-lib-tabs button').last().click();
  await page.locator('.sar-make button').last().click();
  await generate.click();
  await page.locator('.sar-progress button').waitFor();
  await page.locator('.sar-lib .sar-two select').first().selectOption('1');
  await generate.waitFor();
  assert.equal(await video.count(), 0);
  await page.keyboard.press('Escape');
  await page.locator('.sar-head button').last().click();
  await page.locator('.sar-actor').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
