import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { browserTest } from '../helpers/browser.mjs';

const path = '/model/parts/back_hair.png';
const png = readFileSync(new URL('../../public' + path, import.meta.url));

browserTest('accessory probes decode a slow PNG and stop transfers on abort or timeout', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const src = origin + path;
  const controller = await page.evaluateHandle(() => new AbortController());
  const started = page.waitForResponse(src + '?abort');
  const canceled = url => page.waitForEvent('requestfailed', request => request.url() === url);
  const [results] = await Promise.all([
    page.evaluate(async ({ src, controller }) => {
      const { probeImageDimensions, probeAccessoryImageWithFallback } = await import('/src/accessories/githubAccessoryRepo.ts');
      const probes = await Promise.allSettled([
        probeImageDimensions(src + '?complete'),
        probeAccessoryImageWithFallback(src + '?abort', { signal: controller.signal }),
        probeImageDimensions(src + '?timeout', { timeoutMs: 2000 }),
      ]);
      return probes.map(probe => probe.status === 'fulfilled' ? probe.value : probe.reason.message);
    }, { src, controller }),
    started.then(() => controller.evaluate(c => c.abort())),
    canceled(src + '?abort'),
    canceled(src + '?timeout'),
  ]);
  await controller.dispose();
  const { width, height } = PNG.sync.read(png);
  assert.deepEqual(results[0], { width, height });
  assert.match(results[1], /aborted/i);
  assert.match(results[2], /timed out/i);
}, {
  middleware(req, res, next) {
    if (!req.url.startsWith(path + '?')) return next();
    // The same valid PNG finishes after the short deadline and before the default one.
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length });
    res.write(png.subarray(0, 64));
    const finish = setTimeout(() => res.end(png.subarray(64)), 5000);
    res.once('close', () => clearTimeout(finish));
  },
});
