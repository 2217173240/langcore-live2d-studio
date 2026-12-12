// Render real Yuhe layers twice at the same pose. Hiding an already occluded layer must change no pixel.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';

const { chromium } = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_ENTRY)).href : 'playwright');
const pack = JSON.parse(readFileSync('src/characters/langcore/pack.json', 'utf8'));
const server = await createServer({
  configFile: false, logLevel: 'error', cacheDir: process.env.TEST_CACHE_DIR,
  server: { watch: null, hmr: false }, optimizeDeps: { noDiscovery: true },
});
const http = server.httpServer;
http.listen(0, '127.0.0.1');
await once(http, 'listening');
const browser = await chromium.launch({ headless: true, args: process.platform === 'darwin'
  ? ['--use-gl=angle', '--use-angle=metal', '--enable-webgl'] : [] });
try {
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1160, height: 1200 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + http.address().port + '/model/rig.json');
  const result = await page.evaluate(async pack => {
    // Match the Studio document root for relative texture paths without starting the full UI.
    history.replaceState(null, '', '/');
    const [{ Live2DWebGLRenderer }, { parseRigManifest }, { createDefaultParams }, physics] = await Promise.all([
      import('/src/engine/webglRenderer.ts'), import('/src/characters/parseRig.ts'), import('/src/types/live2d.ts'),
      import('/src/engine/physics.ts'),
    ]);
    const raw = await (await fetch('/model/rig.json')).json();
    const manifest = parseRigManifest(raw, pack.id);
    const canvas = document.createElement('canvas');
    document.body.replaceChildren(canvas);
    const w = manifest.canvasWidth, h = manifest.canvasHeight;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    const renderer = new Live2DWebGLRenderer(canvas);
    await renderer.loadRig(manifest, pack.render);
    const gl = canvas.getContext('webgl2');
    const opts = { zoom: 1, panX: 0, panY: 0, backgroundStyle: 'transparent', showMeshWireframe: false };
    const normal = createDefaultParams();
    const eyeLayers = side => ['iris', 'highlight_main', 'highlight_sub', 'starry', 'sclera']
      .map(name => 'eye_' + side + '_' + name);
    const oral = ['mouth_tongue', 'mouth_teeth', 'mouth_cavity', 'mouth_pout', 'mouth_lip_open'];
    const arrays = [new Uint8Array(w * h * 4), new Uint8Array(w * h * 4)];
    const failed = [];
    let eyes = 0, mouth = 0, blinks = 0;
    function contribution(pose, ids) {
      // Change only visibility, never opacity, pose, clip geometry, shader or source image.
      const restore = {};
      for (const id of ids) {
        const part = manifest.parts.find(p => p.id === id);
        if (!part?.visible) throw Error('Required visible layer missing: ' + id);
        restore[id] = { visible: true, opacity: part.opacity };
      }
      const draw = buffer => {
        renderer.render(pose, opts);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buffer);
        if (gl.getError() || gl.isContextLost()) throw Error('WebGL readback failed');
      };
      draw(arrays[0]);
      renderer.updatePartState(Object.fromEntries(ids.map(id => [id, { ...restore[id], visible: false }])));
      draw(arrays[1]);
      renderer.updatePartState(restore);
      let changed = 0;
      const a = new Uint32Array(arrays[0].buffer), b = new Uint32Array(arrays[1].buffer);
      for (let i = 0; i < a.length; ++i) if (a[i] !== b[i]) changed++;
      return changed;
    }
    // Freeze animated glints only in this visual check, outside performance measurement.
    Object.defineProperty(performance, 'now', { value: () => 6820, configurable: true });
    try {
      const controls = Object.fromEntries(['L', 'R'].map(side => [side, contribution(normal, eyeLayers(side))]));
      for (const id of ['mouth_teeth', 'mouth_tongue']) {
        controls[id] = contribution({ ...normal, ParamMouthOpenY: 0.82, ParamMouthFunnel: 1, ParamMouthPucker: 0.48 }, [id]);
      }
      for (const side of ['L', 'R']) for (const smile of [0, 1]) for (const yaw of [-30, 0, 30]) {
        for (const open of [0, 0.01, 0.03, 0.04, 0.05, 0.06]) {
          const pose = { ...normal, ParamAngleX: yaw, ParamEyeBallX: -yaw / 30, ParamEyeStarry: 1,
            ['ParamEye' + side + 'Open']: open, ['ParamEye' + side + 'Smile']: smile };
          const changed = contribution(pose, eyeLayers(side));
          if (changed) failed.push({ side, open, smile, yaw, changed });
          eyes++;
        }
      }
      for (const yaw of [-30, 0, 30]) for (const funnel of [0, 0.15, 0.5, 1]) {
        for (const puck of [0, 0.48, 1]) for (const [open, press] of [[0, 0], [0, 1], [0.5, 1], [1, 1]]) {
          const pose = { ...normal, ParamAngleX: yaw, ParamMouthOpenY: open, ParamMouthFunnel: funnel,
            ParamMouthPucker: puck, ParamLipPress: press, ParamTongueUp: 1, ParamLowerBite: 1 };
          const changed = contribution(pose, oral);
          if (changed) failed.push({ open, press, funnel, puck, yaw, changed });
          mouth++;
        }
      }
      const engine = new physics.Live2DPhysicsEngine();
      engine.setExpressive(true);
      let closed = false;
      for (let i = 0; i < 120 * 600 && blinks < 100; ++i) {
        const pose = engine.update(1 / 120, normal, physics.DEFAULT_PHYSICS_CONFIG, true);
        if (pose.ParamEyeLOpen < 0.01 && !closed) {
          const changed = contribution(pose, [...eyeLayers('L'), ...eyeLayers('R')]);
          if (changed) failed.push({ blink: blinks, changed });
          closed = true;
          blinks++;
        } else if (pose.ParamEyeLOpen >= 0.9) closed = false;
      }
      return { size: [canvas.width, canvas.height], controls, eyes, mouth, blinks, failed };
    } finally {
      delete performance.now;
      renderer.dispose();
    }
  }, pack);
  console.log({ ...result, failed: result.failed.slice(0, 5) });
  if (process.env.TEST_RESULT) writeFileSync(process.env.TEST_RESULT, JSON.stringify({ errors, result }, null, 2), { flag: 'wx' });
  assert.deepEqual(errors, []);
  assert.ok(Object.values(result.controls).every(n => n > 0), 'Open eyes, teeth and tongue must be visible');
  assert.equal(result.blinks, 100);
  assert.equal(result.failed.length, 0);
} finally {
  await browser.close();
  await server.close();
}
