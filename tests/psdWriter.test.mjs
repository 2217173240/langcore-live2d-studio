import test from 'node:test';
import assert from 'node:assert/strict';

import { writePsd } from '../src/export/psdWriter.ts';
import { readPsd } from './helpers/readPsd.mjs';

function readSingleLayer(psd) {
  const { layers, ...document } = readPsd(psd);
  assert.equal(layers.length, 1);
  return { ...document, layer: layers[0] };
}

test('PSD readers recover all RGBA samples across literal and repeated PackBits row boundaries', () => {
  let seed = 1;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16;
  // One row per alphabet size: 1 to 3 values force runs and broken runs, 256 forces long literals.
  const alphabets = [1, 2, 3, 256];
  const height = alphabets.length;
  const fillRows = (rgba, width) => {
    for (let i = 0; i < rgba.length; i++) rgba[i] = next() % alphabets[Math.floor(i / (width * 4))];
    return rgba;
  };

  for (const width of [1, 2, 3, 4, 5, 127, 128, 129, 130, 131, 256, 257, 300]) {
    const layerWidth = width + 7; // wider than the canvas, as when a part overhangs it
    const composite = fillRows(new Uint8Array(width * height * 4), width);
    const rgba = fillRows(new Uint8ClampedArray(layerWidth * height * 4), layerWidth);
    const psd = writePsd({
      width,
      height,
      composite,
      layers: [{ name: 'part', left: -3, top: 1, width: layerWidth, height, rgba, visible: false, opacity: 0.65 }],
    });

    assert.deepEqual(readSingleLayer(psd), {
      width, height, merged: Buffer.from(composite),
      layer: { top: 1, left: -3, width: layerWidth, height, visible: false, opacity: 166, rgba: Buffer.from(rgba) },
    });
  }
});

test('non-finite layer opacity defaults to fully opaque without changing the pixel alpha', () => {
  const rgba = Uint8Array.of(1, 2, 3, 128);
  const { layer } = readSingleLayer(writePsd({
    width: 1, height: 1, composite: rgba,
    layers: [{ name: 'part', left: 0, top: 0, width: 1, height: 1, rgba, visible: true, opacity: NaN }],
  }));
  assert.equal(layer.opacity, 255);
  assert.equal(layer.visible, true);
  assert.equal(layer.rgba[3], 128);
});
