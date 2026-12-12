// node tests/faceInference.browser.mjs · Playwright setup follows scripts/benchmark-live2d/README.md.
// Exercise the real built MediaPipe module, including its Worker, without requesting camera permission.
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

const { chromium } = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_ENTRY)).href : 'playwright');
const result = await build({
  configFile: false, publicDir: false, logLevel: 'error',
  build: {
    write: false,
    rollupOptions: { input: 'src/engine/faceInference.ts', preserveEntrySignatures: 'strict' },
  },
});
const entry = result.output.find(chunk => chunk.isEntry);
assert.ok(entry);
const server = createServer((req, res) => {
  const url = req.url;
  if (url === '/' || url === '/blocked') {
    if (url === '/blocked') res.setHeader('Content-Security-Policy', "worker-src 'none'");
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><video muted autoplay playsinline></video>');
  } else if (url === '/inference.js') {
    res.setHeader('Content-Type', 'application/javascript');
    res.end(entry.code);
  } else if (/^\/mediapipe\/wasm\/vision_wasm_\w+\.(js|wasm)$/.test(url)
    || url === '/mediapipe/face_landmarker.task' || url === '/model/avatar.png') {
    const mime = { js: 'application/javascript', wasm: 'application/wasm', png: 'image/png' };
    res.setHeader('Content-Type', mime[url.split('.').pop()] ?? 'application/octet-stream');
    createReadStream('public' + url).on('error', err => res.destroy(err)).pipe(res);
  } else {
    res.writeHead(404).end();
  }
});

const browser = await chromium.launch({
  headless: true,
  args: process.platform === 'darwin' ? ['--use-gl=angle', '--use-angle=metal', '--enable-webgl'] : [],
});
try {
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  for (const blocked of [false, true]) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + server.address().port + (blocked ? '/blocked' : '/'));
    const timeout = setTimeout(() => void page.close(), 30_000);
    timeout.unref();
    const counts = await page.evaluate(async () => {
      const { createFaceInference } = await import('/inference.js');
      const img = new Image();
      img.src = '/model/avatar.png';
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 480;
      const ctx = canvas.getContext('2d');
      const video = document.querySelector('video');
      const stream = canvas.captureStream(0);
      video.srcObject = stream;
      let failed = false;
      const detector = await createFaceInference(() => { failed = true; });
      let worker = false;
      try {
        async function detect(showFace) {
          const displayed = new Promise(done => video.requestVideoFrameCallback(done));
          ctx.fillStyle = 'white';
          ctx.fillRect(0, 0, 640, 480);
          if (showFace) ctx.drawImage(img, 80, 0, 480, 480);
          stream.getVideoTracks()[0].requestFrame();
          await displayed;
          await video.play();
          const direct = detector.detectForVideo(video, performance.now());
          worker = !direct;
          while (detector.busy && !failed) await new Promise(done => requestAnimationFrame(done));
          if (failed) throw new Error('Face inference failed');
          return direct ?? detector.completed;
        }
        async function findFace() {
          for (let i = 0; i < 10; i++) {
            const result = await detect(true);
            if (result.faceLandmarks.length) return result;
          }
          throw new Error('No landmarks found in the original character portrait');
        }
        const first = await findFace();
        let lost = false;
        for (let i = 0; i < 10 && !lost; i++) lost = !(await detect(false)).faceLandmarks.length;
        const next = await findFace();
        return { worker, points: first.faceLandmarks[0].length, lost, channels: next.faceBlendshapes[0].categories.length };
      } finally {
        stream.getTracks().forEach(track => track.stop());
        detector.close();
      }
    });
    clearTimeout(timeout);
    assert.deepEqual(errors, []);
    assert.deepEqual(counts, { worker: !blocked, points: 478, lost: true, channels: 52 });
    console.log(counts);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
