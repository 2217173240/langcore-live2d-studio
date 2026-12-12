import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Script } from 'node:vm';
import { PNG } from 'pngjs';
import { buildStandaloneHoloCardHtml } from '../src/engine/holoCardExport.ts';
import {
  canReuseCardFrame,
  classifyImportedCardFiles,
  computeCardSourceCrop,
  sortParallaxLayerFiles,
  stepCardOrientation,
} from '../src/engine/holoCardMath.ts';

test('sealed card stops only after settling, wakes on drag, source change or refreshed textures', () => {
  for (const hz of [30, 60, 120]) {
    let pose = { x: 0, y: 0, tx: -6, ty: 204, base: 180 };
    const idle = () => canReuseCardFrame(pose, true, false, false);
    assert.equal(idle(), false);
    for (let i = 0; i < hz * 4; i++) pose = stepCardOrientation(pose, 1 / hz);
    assert.equal(idle(), true);
    assert.equal(canReuseCardFrame(pose, false, false, false), false);
    assert.equal(canReuseCardFrame(pose, true, true, false), false);
    assert.equal(canReuseCardFrame(pose, true, false, true), false);
    pose.ty += 12;
    assert.equal(idle(), false);
  }
});

test('holo imports preserve the original paths while matching alternate roles and excluding QA output', () => {
  const parts = ['A\\Fg.WeBp', 'A/BG.jpg', 'A/Frame.PNG', 'A/Contours.png', 'A/card-back.jpeg'];
  const result = classifyImportedCardFiles([...parts, 'A/QA/char.png', 'A\\qa\\frame.png', 'constructor.png']);
  assert.equal(result.kind, 'holo-pack');
  assert.deepEqual([result.character, result.background, result.ui, result.structure, result.back], parts);
  assert.deepEqual(Object.keys(result).sort(), ['back', 'background', 'character', 'kind', 'parallaxLayers', 'structure', 'ui']);
  const names = ['x/L10.png', 'x/L2.png', 'x/L02.png', 'x/L1.png'];
  assert.deepEqual(sortParallaxLayerFiles(names), ['x/L1.png', 'x/L02.png', 'x/L2.png', 'x/L10.png']);
  assert.equal(names[0], 'x/L10.png');
});

test('exported flat cards default to a useful thickness when switching modes and keep the minimum for explicit slabs', async () => {
  const image = await readFile(new URL('../public/model/avatar.png', import.meta.url));
  const characterDataUrl = 'data:image/png;base64,' + image.toString('base64');
  for (const [displayMode, thickness, expected] of [['flat', 0, 28], ['slab', 0, 8], ['slab', 99, 48], ['flat', 17.3, 17]]) {
    const html = buildStandaloneHoloCardHtml({
      name: '语核酱', displayMode, characterDataUrl, thickness, depth: 0, contourGlow: NaN, foilPower: 1, aspect: 1.4,
    });
    assert.equal(html.match(/<output for="thickness"[^>]*>([^<]+)/)?.[1], expected + 'mm');
    assert.equal(html.match(/<output for="glow"[^>]*>([^<]+)/)?.[1], '0.45×');
  }
});

test('shadow and exported layers share a centered, undistorted crop of the original image', async () => {
  const source = PNG.sync.read(await readFile(new URL('../public/model/avatar.png', import.meta.url)));
  for (const aspect of [0.75, 1, 1.4, 2]) {
    const { sx, sy, sw, sh } = computeCardSourceCrop(source, aspect);
    assert.ok(sw === source.width || sh === source.height);
    assert.ok(sx >= 0 && sy >= 0);
    assert.ok(Math.abs(sh / sw - aspect) < 1e-12);
    assert.equal(sx * 2 + sw, source.width);
    assert.equal(sy * 2 + sh, source.height);
  }
});

test('offline viewer carries the full image and an executable inline script in both modes', async () => {
  const image = await readFile(new URL('../public/model/avatar.png', import.meta.url));
  const characterDataUrl = 'data:image/png;base64,' + image.toString('base64');
  for (const displayMode of ['flat', 'slab']) {
    const html = buildStandaloneHoloCardHtml({
      name: '语核酱', displayMode, characterDataUrl, depth: 1, contourGlow: 0, foilPower: 1, aspect: 1.4,
    });
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 1);
    assert.ok(scripts[0][1].includes(characterDataUrl));
    assert.doesNotThrow(() => new Script(scripts[0][1]));
  }
});
