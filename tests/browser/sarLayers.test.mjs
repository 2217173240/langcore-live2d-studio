import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('SAR maps actual live art and restores default occlusion after repeated custom frames', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    const { Live2DWebGLRenderer, parseRigManifest } = await import('/node_modules/banana-live2d-player/dist/index.js');
    const { DEFAULT_CHARACTER_ID, findCharacterPack } = await import('/src/characters/registry.ts');
    const { createSarLayers } = await import('/src/sarCard/sarLayers.ts');
    const pack = findCharacterPack(DEFAULT_CHARACTER_ID);
    const manifest = parseRigManifest(await (await fetch(pack.rigUrl)).json(), pack.id);
    const actor = document.createElement('canvas');
    actor.width = actor.height = 800;
    const renderer = new Live2DWebGLRenderer(actor);
    try {
      await renderer.loadRig(manifest, pack.render);
      const layers = createSarLayers({ renderer, actor, manifest, city: null, body: null });
      const paint = () => layers.paintChar(0.125, 0.2, -0.1, 0, 80);
      const live = paint();
      const read = c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      const map = read(live.map);
      let lit = 0, shadow = 0;
      for (let i = 0; i < map.length; i += 4) {
        if (map[i] && map[i + 1] && map[i + 2] && map[i + 3]) lit++;
        if (map[i + 3] && map[i + 3] < 255) shadow++;
      }

      const src = document.createElement('canvas');
      src.getContext('2d').fillRect(0, 0, src.width, src.height);
      const image = new Image();
      image.src = src.toDataURL('image/webp');
      await image.decode();
      const face = {
        title: 'Workshop', rarity: 'SR', background: null,
        character: image, fit: { scale: 1.2, x: 0, y: 0 },
      };
      const samples = frame => {
        layers.setFace({ ...face, frame });
        const { map, fresh } = paint();
        const [left, top, width, height] = layers.charRect;
        const pixel = (x, y) => [...map.getContext('2d').getImageData(
          (left + width * x) * map.width, (top + height * y) * map.height, 1, 1,
        ).data];
        // Points inside the emblem, chevron above the lower strip, nameplate and open art window.
        const breakout = [[0.11, 0.113], [0.987, 0.784], [0.5, 0.9], [0.5, 0.45]].map(([x, y]) => pixel(x, y)[1]);
        return { breakout, fresh, redraw: paint().fresh, center: pixel(0.5, 0.45) };
      };
      const initial = samples(null);
      const custom = samples(image);
      const repeated = samples(image);
      const broken = new Image();
      broken.src = 'data:image/png;base64,AAAA';
      await broken.decode().catch(() => {});
      let failure;
      try {
        samples(broken);
      } catch (error) {
        failure = error.name;
      }
      const restored = samples(null);
      layers.setFit({ scale: 0.3, x: 0, y: 0 });
      const moved = paint();
      const afterFit = moved.map.getContext('2d').getImageData(moved.map.width / 2, moved.map.height / 2, 1, 1).data[3];
      return { lit, shadow, initial, custom, repeated, failure, restored, refreshed: moved.fresh, afterFit };
    } finally {
      renderer.dispose({ releaseContext: true });
    }
  });
  assert.ok(result.lit > 0 && result.shadow > 0);
  assert.deepEqual(result.initial.breakout, [0, 0, 0, 255]);
  assert.deepEqual(result.custom.breakout, [255, 255, 0, 255]);
  assert.deepEqual(result.repeated, result.custom);
  assert.equal(result.failure, 'InvalidStateError');
  assert.deepEqual(result.restored, result.initial);
  assert.ok(result.initial.center[0] > 0 && result.initial.center[2] === 255 && result.initial.center[3] === 255);
  assert.ok(result.initial.fresh && !result.initial.redraw && result.refreshed);
  assert.equal(result.afterFit, 0);
});
