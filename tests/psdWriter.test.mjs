import test from 'node:test';
import assert from 'node:assert/strict';

import { writePsd } from '../src/export/psdWriter.ts';

/** Straightforward PackBits encoder defining the packet boundaries that exported PSDs must keep. */
function referencePackBits(samples) {
  const out = [];
  let i = 0;
  while (i < samples.length) {
    let run = 1;
    while (i + run < samples.length && run < 128 && samples[i + run] === samples[i]) run++;
    if (run >= 3) {
      out.push(257 - run, samples[i]);
      i += run;
      continue;
    }
    const literal = [];
    while (i < samples.length && literal.length < 128) {
      const v = samples[i];
      if (i + 2 < samples.length && samples[i + 1] === v && samples[i + 2] === v) break;
      literal.push(v);
      i++;
    }
    out.push(literal.length - 1, ...literal);
  }
  return out;
}

function referencePlane(rgba, width, height, channel) {
  const counts = [];
  const rows = [];
  for (let y = 0; y < height; y++) {
    const samples = [];
    for (let x = 0; x < width; x++) samples.push(rgba[(y * width + x) * 4 + channel]);
    const packed = referencePackBits(samples);
    counts.push(packed.length >> 8, packed.length & 0xff);
    rows.push(...packed);
  }
  return { counts, rows };
}

test('writePsd keeps the exact PackBits packets for layers and the merged image', () => {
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
      layers: [{ name: 'part', left: -3, top: 0, width: layerWidth, height, rgba, visible: true, opacity: 1 }],
    });

    const merged = [0, 1, 2, 3].map((channel) => referencePlane(composite, width, height, channel));
    const expectedMerged = [0, 1, ...merged.flatMap((p) => p.counts), ...merged.flatMap((p) => p.rows)];
    assert.deepEqual([...psd.subarray(psd.length - expectedMerged.length)], expectedMerged, `merged, width ${width}`);

    // Layer channels are stored alpha first, each with its own compression tag.
    const expectedLayer = [3, 0, 1, 2].flatMap((channel) => {
      const plane = referencePlane(rgba, layerWidth, height, channel);
      return [0, 1, ...plane.counts, ...plane.rows];
    });
    assert.ok(Buffer.from(psd).includes(Buffer.from(expectedLayer)), `layer channels, width ${width}`);
  }
});
