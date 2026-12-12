// Exercise the real packer and renderer using a built-in rig with an optional, initially hidden layer.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import { packPngs } from '../config/layerChunks.ts';

const { chromium } = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_ENTRY)).href : 'playwright');
const pack = JSON.parse(readFileSync('src/characters/yukishi/pack.json'));
const rig = JSON.parse(readFileSync(resolve('public', pack.assetBase, pack.rig)));
const files = rig.parts.map(part => part.src);
const assets = new Map();
const mid = Math.floor(files.length / 2);
const urls = [...packPngs(assets, 'public', files.slice(0, mid)), ...packPngs(assets, 'public', files.slice(mid))];
const browser = await chromium.launch({ headless: true, args: process.platform === 'darwin'
  ? ['--use-gl=angle', '--use-angle=metal', '--enable-webgl'] : [] });

async function check(mode) {
  const groups = mode === 'original' ? false : { [pack.id]: { count: files.length, urls } };
  const server = await createServer({
    configFile: false, logLevel: 'error', cacheDir: process.env.TEST_CACHE_DIR,
    server: { watch: null, hmr: false }, optimizeDeps: { noDiscovery: true },
    define: { __STUDIO_LAYER_CHUNKS__: JSON.stringify(groups) },
    plugins: [{ name: 'local-layer-files', configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        const bytes = assets.get(req.url.slice(1));
        if (!bytes) return next();
        const last = '.' + req.url === urls.at(-1);
        if (last && mode === 'cancel') return; // Keep this transfer open until the actual browser abort.
        if (last && mode === 'missing') { res.writeHead(404).end(); return; }
        res.setHeader('Content-Type', 'application/octet-stream');
        res.end(last && mode === 'truncated' ? bytes.subarray(0, -1) : bytes);
      });
    } }],
  });
  const http = server.httpServer;
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const page = await browser.newPage();
  const errors = [], warnings = [], requests = [];
  page.on('request', req => {
    const asset = new URL(req.url()).pathname.slice(1);
    if (assets.has(asset)) requests.push(asset);
  });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', event => {
    if (event.type() === 'warning' && event.text().includes('bundle error')) warnings.push(event.text());
  });
  try {
    await page.goto('http://127.0.0.1:' + http.address().port + '/model/rig.json');
    const row = await page.evaluate(async ({ pack, rig, mode }) => {
      history.replaceState(null, '', '/');
      // No index.html in this harness, so load the dev server's generated defines explicitly.
      await import('/@vite/env');
      const [{ Live2DWebGLRenderer }, { parseRigManifest }, { createDefaultParams }] = await Promise.all([
        import('/src/engine/webglRenderer.ts'), import('/src/characters/parseRig.ts'), import('/src/types/live2d.ts'),
      ]);
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'width:720px;height:860px';
      document.body.replaceChildren(canvas);
      const renderer = new Live2DWebGLRenderer(canvas);
      const gl = canvas.getContext('webgl2'), live = new Set();
      const create = gl.createTexture.bind(gl), remove = gl.deleteTexture.bind(gl), mip = gl.generateMipmap.bind(gl);
      let generated = 0, created = 0;
      gl.generateMipmap = target => { mip(target); generated++; };
      gl.createTexture = () => { const item = create(); if (item) { live.add(item); created++; } return item; };
      gl.deleteTexture = item => { live.delete(item); remove(item); };
      const manifest = parseRigManifest(rig, pack.id);
      const hidden = manifest.parts.filter(p => !p.visible);
      const loading = renderer.loadRig(manifest, pack.render);
      if (mode === 'cancel') {
        const start = performance.now();
        while (!created && performance.now() - start < 4000) await new Promise(requestAnimationFrame);
        renderer.cancelPendingLoad();
      }
      await loading;
      const active = renderer.hasRig(manifest);
      const first = generated, hashes = [];
      if (active) {
        const pose = createDefaultParams();
        Object.defineProperty(performance, 'now', { value: () => 1500, configurable: true });
        for (const visible of [false, true, false, true]) {
          renderer.updatePartState(Object.fromEntries(hidden.map(p => [p.id, { visible, opacity: p.opacity }])));
          renderer.render(pose, { zoom: 1, panX: 0, panY: 0, showMeshWireframe: false });
          const data = new Uint8Array(canvas.width * canvas.height * 4);
          gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
          if (gl.getError() || !data.some((v, i) => i % 4 === 3 && v)) throw Error('Invalid frame');
          const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
          hashes.push(Array.from(digest, v => v.toString(16).padStart(2, '0')).join(''));
        }
        delete performance.now;
      }
      renderer.dispose();
      return { mode, active, created, retained: live.size, first, generated, hidden: hidden.length, hashes };
    }, { pack, rig, mode });
    assert.deepEqual(errors, []);
    assert.equal(new Set(requests).size, mode === 'original' ? 0 : assets.size);
    assert.equal(warnings.length, Number(mode === 'missing' || mode === 'truncated'));
    assert.ok(row.created > 0);
    assert.equal(row.retained, 0);
    assert.equal(row.active, mode !== 'cancel');
    if (mode === 'packed') {
      assert.equal(row.first, files.length - row.hidden);
      assert.equal(row.generated, files.length, 'mipmaps must be generated exactly once');
    }
    return row;
  } finally {
    await page.close();
    await server.close();
  }
}

try {
  const original = await check('original');
  assert.equal(new Set(original.hashes).size, 2);
  const rows = [original];
  for (const mode of ['packed', 'missing', 'truncated', 'cancel']) {
    const row = await check(mode);
    if (row.active) assert.deepEqual(row.hashes, original.hashes);
    rows.push(row);
  }
  if (process.env.TEST_RESULT) writeFileSync(process.env.TEST_RESULT, JSON.stringify(rows, null, 2), { flag: 'wx' });
  console.table(rows.map(({ hashes, ...row }) => row));
} finally {
  await browser.close();
}
