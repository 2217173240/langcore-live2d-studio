// Run after npm run build. Playwright setup follows scripts/benchmark-live2d/README.md.
import assert from 'node:assert/strict';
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

// Exercise the app's own preventDefault, rebuild and drawing paths.
async function recover(canvas) {
  return canvas.evaluate(async el => {
    const gl = el.getContext('webgl2'), ext = gl.getExtension('WEBGL_lose_context');
    if (!ext) throw Error('No WEBGL_lose_context extension');
    const wait = event => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error(event + ' was not delivered')), 4000);
      el.addEventListener(event, () => { clearTimeout(timeout); resolve(); }, { once: true });
    });
    const advance = () => new Promise(requestAnimationFrame);
    const lost = wait('webglcontextlost');
    ext.loseContext();
    await lost;
    await advance();
    const restored = wait('webglcontextrestored');
    ext.restoreContext();
    await restored;
    const out = new Uint8Array(96 * 96 * 4);
    const start = performance.now();
    for (let attempt = 0; attempt < 100; ++attempt) {
      await advance();
      gl.readPixels((el.width >> 1) - 48, (el.height >> 1) - 48, 96, 96, gl.RGBA, gl.UNSIGNED_BYTE, out);
      if (out.some((v, i) => i % 4 === 3 && v > 0)) return {
        ink: true, ms: Math.round(performance.now() - start), error: gl.getError(),
      };
    }
    return { ink: false, error: gl.getError() };
  });
}

const checks = [];
try {
  for (const mode of ['manual', 'pet', 'demo&obs=1']) {
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      for (const [key, value] of Object.entries({
        'tour-done':'1', 'bgm-consent':'off', 'qq-support-seen':'1', 'brand-guide-dismissed':'1',
      })) localStorage.setItem('live2d-studio-' + key, value);
    });
    await page.goto('http://127.0.0.1:' + app.httpServer.address().port + '/?mode=' + mode);
    const sel = mode === 'pet' ? 'canvas' : 'canvas.stage-canvas-transition';
    await page.waitForFunction(s => document.querySelector(s)?.width > 500, sel);
    const outfit = page.getByTestId('outfit-accessories-toggle');
    const motion = page.getByRole('combobox', {name:'更多表情'});
    if (mode === 'manual') {
      await motion.selectOption('playful');
      await outfit.click();
      assert.equal(await outfit.getAttribute('aria-pressed'), 'true');
    }
    const row = await recover(page.locator(sel));
    await page.waitForTimeout(150);
    if (mode === 'manual') {
      row.preset = await motion.inputValue();
      row.held = await outfit.getAttribute('aria-pressed') === 'true';
      await page.keyboard.press('Control+z');
      row.undo = await outfit.getAttribute('aria-pressed') === 'false';
      await page.keyboard.press('Control+Shift+z');
      row.redo = await outfit.getAttribute('aria-pressed') === 'true';
    }
    console.log(mode, row, errors);
    checks.push({mode,...row,errors});
    await page.close();
  }
  for (const row of checks) {
    assert.ok(row.ink && !row.error && !row.errors.length, 'Frame did not recover in ' + row.mode);
    if (row.mode === 'manual') assert.ok(row.held && row.undo && row.redo && row.preset === 'playful', 'Lost edits or history');
  }
} finally {
  await browser.close();
  await app.close();
}
