// Inspect real swaps in a production build. Run once with the optional catalog enabled as well.
// The WebGL probes below make this a resource/correctness test, separate from timing benchmarks.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';

const { chromium } = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_ENTRY)).href : 'playwright');
const root = resolve(process.env.TEST_REPO || '.');
const source = root + '/src/characters';
const roster = readdirSync(source).map(id => source + '/' + id + '/pack.json').filter(existsSync)
  .map(file => JSON.parse(readFileSync(file, 'utf8')))
  .filter(p => !p.disabled && (p.id !== 'dafeiyu' || process.env.VITE_SHOW_DAFEIYU === '1'))
  .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
const prefixes = Object.fromEntries(roster.map(p => [p.assetBase.slice(1) + '/parts/', p.id]));
const app = await preview({
  root, configFile: root + '/config/vite.config.ts', logLevel: 'error',
  build: { outDir: process.env.TEST_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 0, open: false },
});
const browser = await chromium.launch({ headless: true, args: process.platform === 'darwin'
  ? ['--use-gl=angle', '--use-angle=metal', '--enable-webgl'] : [] });
const errors = [], records = [];
try {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } });
  const cdp = await page.context().newCDPSession(page);
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => {
    if (r.status() >= 400 && !r.url().endsWith('/api/presence')) errors.push([r.status(), new URL(r.url()).pathname]);
  });
  await page.addInitScript(prefixes => {
    for (const [key, value] of Object.entries({
      'tour-done': '1', 'bgm-consent': 'off', 'qq-support-seen': '1', 'brand-guide-dismissed': '1',
    })) localStorage.setItem('live2d-studio-' + key, value);
    const current = new WeakMap(), textures = new Map();
    const stat = window.swap = { created: 0, deleted: 0, pixels: 0, peak: 0, draws: 0, swaps: 0, lost: 0, localDraws: 0 };
    const proto = WebGL2RenderingContext.prototype;
    const stage = gl => gl.canvas?.classList?.contains('stage-canvas-transition');
    function wrap(name, watch) {
      const original = proto[name];
      proto[name] = function (...args) {
        const value = original.apply(this, args);
        if (stage(this)) watch(this, args, value);
        return value;
      };
    }
    document.addEventListener('webglcontextlost', () => stat.lost++, true);
    window.addEventListener('keydown', e => { if (e.key === 'm') stat.started = performance.now(); }, true);
    wrap('createTexture', (_, args, texture) => {
      if (texture) { stat.created++; textures.set(texture, { pixels: 0 }); }
    });
    wrap('deleteTexture', (_, [texture]) => {
      const meta = textures.get(texture);
      if (!meta) return;
      stat.deleted++;
      stat.pixels -= meta.pixels;
      textures.delete(texture);
    });
    wrap('bindTexture', (gl, [, texture]) => current.set(gl, texture));
    wrap('texImage2D', (gl, args) => {
      const m = textures.get(current.get(gl)), img = args.at(-1);
      if (!m || !img?.src) return;
      m.local = img.src.startsWith('blob:');
      const path = new URL(img.src).pathname;
      m.id = prefixes[path.slice(0, path.lastIndexOf('/') + 1)];
      const pixels = img.naturalWidth * img.naturalHeight;
      stat.pixels += pixels - m.pixels;
      m.pixels = pixels;
      stat.peak = Math.max(stat.peak, stat.pixels);
    });
    wrap('drawElements', gl => {
      const texture = textures.get(current.get(gl));
      if (texture?.local) stat.localDraws++;
      const id = texture?.id;
      stat.draws++;
      if (!id || stat.shown === id) return;
      if (stat.shown) stat.swaps++;
      stat.shown = id;
      stat.submit = performance.now() - (stat.started ?? 0);
    });
    window.liveRigs = () => [...new Set([...textures.values()].map(t => t.id))];
  }, prefixes);
  await page.goto('http://127.0.0.1:' + app.httpServer.address().port + '/?mode=demo');
  const count = Math.max(50, roster.length * 2);
  for (let i = 0; i <= count; ++i) {
    const expected = roster[i % roster.length].id;
    if (i) await page.keyboard.press('m');
    await page.waitForFunction(id => window.swap.shown === id, expected, { timeout: 6500 });
    const row = await page.evaluate(async () => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const canvas = document.querySelector('canvas.stage-canvas-transition');
      const gl = canvas.getContext('webgl2'), pixels = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let ink = 0;
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) ink++;
      const hash = await crypto.subtle.digest('SHA-256', pixels);
      return { ...window.swap, live: window.liveRigs(), ink, total: pixels.length / 4,
        hash: Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join(''), error: gl.getError() };
    });
    assert.ok(row.ink && row.ink < row.total && !row.error && !row.lost, expected + ' incomplete or lost');
    assert.equal(row.swaps, i, expected + ' swapped to a stale rig');
    assert.ok(row.live.includes(expected) && row.live.length <= 4, 'unexpected owners ' + row.live);
    if (row.live.length > 1) assert.ok(row.pixels <= 24 * 1024 * 1024, 'residency over budget');
    if (i % roster.length === 0) {
      await cdp.send('HeapProfiler.collectGarbage');
      row.heap = (await cdp.send('Runtime.getHeapUsage')).usedSize;
    }
    records.push(row);
  }
  assert.deepEqual(errors, []);
  assert.equal(new Set(records.map(row => row.hash)).size, records.length);
  // Remove a real PNG just as the renderer starts loading it. The probe delegates to the native
  // setter so a missed cancellation would upload the image and keep drawing it every frame.
  await page.getByRole('button', { name: /自定义配饰/ }).click();
  await page.getByText(/配饰 & 本地/).first().click();
  const picker = page.locator('input[accept="image/png"]');
  const image = resolve(root, 'public/icon-192.png');
  const remove = page.getByRole('button', { name: '摘下', exact: true });
  await page.evaluate(() => {
    const proto = HTMLImageElement.prototype;
    const src = Object.getOwnPropertyDescriptor(proto, 'src');
    Object.defineProperty(proto, 'src', { ...src, set(url) {
      src.set.call(this, url);
      if (this.crossOrigin !== 'anonymous' || !url.startsWith('blob:')) return;
      const button = document.querySelector('button[aria-label="摘下"]');
      if (!button) return;
      Object.defineProperty(proto, 'src', src);
      queueMicrotask(() => { button.click(); window.swap.cancelled = true; });
    } });
  });
  const draws = () => page.evaluate(async () => {
    for (let i = 0; i < 8; ++i) await new Promise(requestAnimationFrame);
    return window.swap.localDraws;
  });
  await picker.setInputFiles(image);
  await page.waitForFunction(() => window.swap.cancelled);
  await remove.waitFor({ state: 'hidden' });
  assert.equal(await draws(), 0, 'Stale accessory was drawn after immediate removal');
  await picker.setInputFiles(image);
  await page.waitForFunction(() => window.swap.localDraws > 0);
  await remove.click();
  assert.equal(await draws(), await draws(), 'Accessory remained visible after removal');
  assert.deepEqual(errors, []);
  const last = records.at(-1);
  assert.ok(last.deleted > 0);
  console.log('OK', roster.length, 'rigs,', last.swaps, 'swaps,', last.created, 'textures,', last.deleted,
    'released,', last.live.length, 'rigs retained');
} finally {
  if (process.env.TEST_RESULT) writeFileSync(process.env.TEST_RESULT, JSON.stringify({ errors, records }, null, 2), { flag: 'wx' });
  await browser.close();
  await app.close();
}
