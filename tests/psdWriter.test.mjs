import test from 'node:test';
import assert from 'node:assert/strict';

import { writePsd } from '../src/export/psdWriter.ts';

// Decode by row lengths and signed PackBits headers. A run can legally span several packets.
function readPlanes(bytes, width, height, channels, rgba) {
  assert.equal(bytes.readUInt16BE(), 1, 'PSD RLE compression');
  let count = 2;
  let pos = count + 2 * height * channels.length;
  for (const channel of channels) {
    for (let y = 0; y < height; y++) {
      const end = pos + bytes.readUInt16BE(count);
      count += 2;
      let x = 0;
      while (pos < end) {
        const header = bytes.readInt8(pos++);
        if (header === -128) continue;
        const length = Math.abs(header) + 1;
        const repeat = header < 0 ? bytes.readUInt8(pos++) : null;
        for (let i = 0; i < length; i++) {
          rgba[(y * width + x++) * 4 + channel] = repeat ?? bytes.readUInt8(pos++);
        }
      }
      assert.equal(pos, end, 'packet crosses a row boundary');
      assert.equal(x, width, 'decoded row width');
    }
  }
  assert.equal(pos, bytes.length, 'channel length');
}

// Read one raster layer from its record, including signed positions and the channel map.
function readSingleLayer(psd) {
  const bytes = Buffer.from(psd);
  assert.equal(bytes.toString('ascii', 0, 4), '8BPS');
  assert.equal(bytes.readUInt16BE(4), 1);
  assert.equal(bytes.readUInt16BE(12), 4);
  const height = bytes.readUInt32BE(14);
  const width = bytes.readUInt32BE(18);
  assert.equal(bytes.readUInt16BE(22), 8);
  assert.equal(bytes.readUInt16BE(24), 3, 'RGB');
  let pos = 26;
  // Skip color mode data and image resources using their declared lengths.
  for (let i = 0; i < 2; i++) pos += 4 + bytes.readUInt32BE(pos);
  const mergedAt = pos + 4 + bytes.readUInt32BE(pos);
  pos += 4;
  const layerEnd = pos + 4 + bytes.readUInt32BE(pos);
  pos += 4;
  assert.equal(bytes.readInt16BE(pos), -1, 'one layer with merged transparency');
  pos += 2;
  const top = bytes.readInt32BE(pos);
  const left = bytes.readInt32BE(pos + 4);
  const h = bytes.readInt32BE(pos + 8) - top;
  const w = bytes.readInt32BE(pos + 12) - left;
  const channels = Array.from({ length: bytes.readUInt16BE(pos + 16) }, (_, i) => ({
    id: bytes.readInt16BE(pos + 18 + 6 * i),
    size: bytes.readUInt32BE(pos + 20 + 6 * i),
  }));
  assert.deepEqual(channels.map(c => c.id).sort(), [-1, 0, 1, 2]);
  pos += 18 + 6 * channels.length;
  assert.equal(bytes.toString('ascii', pos, pos + 8), '8BIMnorm');
  const opacity = bytes.readUInt8(pos + 8);
  const visible = !(bytes.readUInt8(pos + 10) & 2);
  pos += 16 + bytes.readUInt32BE(pos + 12);
  const rgba = Buffer.alloc(w * h * 4);
  for (const { id, size } of channels) {
    readPlanes(bytes.subarray(pos, pos + size), w, h, [id === -1 ? 3 : id], rgba);
    pos += size;
  }
  assert.ok(layerEnd === pos || layerEnd === pos + 1, 'layer data ends on an even boundary');
  const merged = Buffer.alloc(width * height * 4);
  readPlanes(bytes.subarray(mergedAt), width, height, [0, 1, 2, 3], merged);
  return { width, height, merged, layer: { top, left, width: w, height: h, visible, opacity, rgba } };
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
