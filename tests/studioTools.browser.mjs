// Run after npm run build. Playwright setup follows scripts/benchmark-live2d/README.md.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';

const { chromium } = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_ENTRY)).href : 'playwright');

const app = await preview({
  configFile: 'config/vite.config.ts', logLevel: 'error',
  preview: { host: '127.0.0.1', port: 0, open: false },
});
const browser = await chromium.launch({
  headless: true,
  args: process.platform === 'darwin' ? ['--use-gl=angle', '--use-angle=metal', '--enable-webgl'] : [],
});
try {
  for (const mobile of [false, true]) {
    const page = await browser.newPage({
      locale: mobile ? 'zh-CN' : 'en', hasTouch: mobile, isMobile: mobile,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      localStorage.setItem('live2d-studio-tour-done', '1');
      localStorage.setItem('live2d-studio-bgm-consent', 'off');
      localStorage.setItem('live2d-studio-brand-guide-dismissed', '1');
      localStorage.setItem('live2d-studio-qq-support-seen', '1');
    });
    await page.goto('http://127.0.0.1:' + app.httpServer.address().port + '/?mode=manual');
    await page.waitForFunction(() => document.querySelector('canvas.stage-canvas-transition')?.width > 350);
    const commands = page.locator('input[role="combobox"]');
    const open = async () => {
      await page.keyboard.press('Control+k');
      await commands.waitFor();
    };
    await open();
    await page.locator('#command-tab-all').focus();
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('#command-tab-help').getAttribute('aria-selected'), 'true');
    await page.keyboard.press('ArrowDown');
    assert.ok(await commands.evaluate(el => el === document.activeElement));
    await commands.fill('feedback');
    assert.equal(await page.locator('[role="option"][aria-selected="true"]').getAttribute('data-command'), 'action-feedback');
    await page.keyboard.press('Enter');

    const overlay = page.locator('[data-feedback-canvas]');
    await overlay.waitFor();
    const drag = async (x, y, dx, dy) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 8 });
    };
    await drag(...(mobile ? [145, 135, 100, 125] : [625, 160, 175, 160]));
    await page.mouse.up();
    const panel = page.locator('.studio-feedback');
    const note = panel.locator('textarea');
    await note.fill('Check edge transition around the mouth.');
    const crop = panel.locator('.feedback-notes .touch-none');
    await crop.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const rect = await crop.boundingBox();
    await drag(rect.x + rect.width / 3, rect.y + rect.height / 3, 40, 25);
    const points = el => el.points.numberOfItems;
    const path = crop.locator('polyline');
    assert.equal(await path.evaluate(points), 9);
    assert.equal(await overlay.locator('polyline').evaluate(points), 9);
    await page.mouse.up();
    assert.equal(await path.evaluate(points), 9);
    await page.keyboard.press('Escape');
    await overlay.waitFor({ state: 'hidden' });
    await open();
    await page.locator('[data-command="action-feedback"]').click();
    assert.equal(await note.inputValue(), 'Check edge transition around the mouth.');
    assert.equal(await path.evaluate(points), 9);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      panel.locator('button:has(.lucide-download)').click(),
    ]);
    const image = await readFile(await download.path());
    assert.equal(image.toString('ascii', 1, 4), 'PNG');
    assert.equal(image.readUInt32BE(16), 1200);
    assert.equal(errors.length, 0, errors.join('\n'));
    await page.close();
    console.log('OK', mobile ? 'mobile' : 'desktop', 'command palette, pen preview, reopen, PNG download');
  }
} finally {
  await browser.close();
  await app.close();
}
