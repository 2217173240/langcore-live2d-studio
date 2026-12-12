// node tests/micCadence.browser.mjs [speech.wav] · Playwright setup follows scripts/benchmark-live2d/README.md.
// This offline page feeds the actual analyser with a file-backed Web Audio stream. No microphone access.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const { chromium } = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_ENTRY)).href : 'playwright');
const audio = readFileSync(process.argv[2] || 'public/bgm/default.m4a').toString('base64');
const bundle = await build({
  stdin: { contents: "export { AudioLipSyncAnalyzer } from './src/engine/faceTracker.ts'", resolveDir: process.cwd() },
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', write: false,
});
const browser = await chromium.launch({ args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ offline: true, permissions: [] });
  const result = await page.evaluate(async ({ code, audio }) => {
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const { AudioLipSyncAnalyzer } = await import(url);
    URL.revokeObjectURL(url);
    const player = new AudioContext();
    const reader = new AudioContext();
    const mouth = new AudioLipSyncAnalyzer();
    try {
      const source = player.createBufferSource();
      source.buffer = await player.decodeAudioData(Uint8Array.from(atob(audio), c => c.charCodeAt(0)).buffer);
      source.loop = true;
      const output = player.createMediaStreamDestination();
      source.connect(output);
      mouth.stream = output.stream;
      mouth.analyser = reader.createAnalyser();
      mouth.analyser.fftSize = 256;
      mouth.data = new Uint8Array(mouth.analyser.frequencyBinCount);
      reader.createMediaStreamSource(mouth.stream).connect(mouth.analyser);
      await Promise.all([player.resume(), reader.resume()]);
      source.start();
      const cases = [undefined, 1 / 30, 1 / 60, 1 / 75, 1 / 100, 1 / 120, 0.05, 0, -1, NaN, Infinity];
      const covered = new Set();
      let previous = 0;
      const start = performance.now();
      for (let index = 0; covered.size < cases.length; index++) {
        if (performance.now() - start > 8000) throw new Error('No active voice sample for every cadence');
        await new Promise(done => setTimeout(done, 8));
        const dt = cases[index % cases.length];
        const current = dt === undefined ? mouth.getMouthOpen() : mouth.getMouthOpen(dt);
        let expected = previous;
        if (dt === undefined || (Number.isFinite(dt) && dt > 0)) {
          let power = 0;
          for (const value of mouth.data) power += ((value - 128) / 128) ** 2;
          const raw = Math.min(1, Math.max(0, (Math.sqrt(power / mouth.data.length) - 0.018) * 6.5));
          if (dt === undefined || dt === 1 / 60) {
            expected += (raw - previous) * 0.38;
            if (current !== expected) throw new Error('60 Hz and no-argument calls must keep the legacy response');
          } else {
            expected = raw + (previous - raw) * Math.exp(Math.log(0.62) * 60 * dt);
          }
          if (Math.abs(previous - raw) > 0.001) covered.add(dt);
        } else if (previous > 0.03) covered.add(dt);
        if (!Number.isFinite(current) || Math.abs(current - expected) > 1e-12) {
          throw new Error('Unexpected microphone response for dt=' + dt);
        }
        previous = current;
      }
      source.stop();
      mouth.stop();
      return { cases: covered.size, running: mouth.isRunning(), afterStop: mouth.getMouthOpen() };
    } finally {
      mouth.stop();
      await Promise.all([player.close(), reader.close()]);
    }
  }, { code: bundle.outputFiles[0].text, audio });
  assert.deepEqual(result, { cases: 11, running: false, afterStop: 0 });
  console.log(result);
} finally {
  await browser.close();
}
