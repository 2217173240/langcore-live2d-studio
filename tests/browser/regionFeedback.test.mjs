import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('feedback retries a missing texture and measures the next box using the recovered pixels', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const src = origin + '/model/parts/face_base.png?feedback-retry';
  await page.route(src, route => route.abort(), { times: 1 });
  const result = await page.evaluate(async src => {
    const { createRegionHitTester, findHitParts } = await import('/src/components/regionFeedbackParts.ts');
    const measure = createRegionHitTester();
    const box = { x: 0, y: 0, w: 100, h: 100 };
    const parts = [1, 2].map(zIndex => ({
      id: String(zIndex), src, zIndex, bounds: box, visible: true, opacity: 1,
    }));
    const rough = findHitParts(parts, {}, box);
    const first = await measure(rough, box);
    const next = await measure(rough, box);
    return {
      fallback: first.map(hit => hit.boxShare),
      layers: next.map(hit => hit.part.id),
      coverage: next.map(hit => hit.boxShare),
    };
  }, src);
  assert.deepEqual(result.fallback, [1, 1]);
  assert.deepEqual(result.layers, ['2', '1']);
  for (const share of result.coverage) assert.ok(share > 0 && share < 1, 'use the painted portion of the recovered PNG');
});
