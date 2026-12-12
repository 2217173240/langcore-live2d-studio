import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Script } from 'node:vm';
import { PNG } from 'pngjs';
import { buildStandaloneHoloCardHtml } from '../src/engine/holoCardExport.ts';
import {
  canReuseCardFrame,
  computeCardSourceCrop,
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
