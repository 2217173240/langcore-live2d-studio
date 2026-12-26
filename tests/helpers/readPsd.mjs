import assert from 'node:assert/strict';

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

// PSD layer records precede the planes for all layers, in the same order.
export function readPsd(psd) {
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
  const layerCount = -bytes.readInt16BE(pos);
  assert.ok(layerCount > 0, 'layers with merged transparency');
  pos += 2;
  const records = Array.from({ length: layerCount }, () => {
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
    return { top, left, width: w, height: h, visible, opacity, channels };
  });
  const layers = records.map(({ channels, ...layer }) => {
    const rgba = Buffer.alloc(layer.width * layer.height * 4);
    for (const { id, size } of channels) {
      readPlanes(bytes.subarray(pos, pos + size), layer.width, layer.height, [id === -1 ? 3 : id], rgba);
      pos += size;
    }
    return { ...layer, rgba };
  });
  assert.ok(layerEnd === pos || layerEnd === pos + 1, 'layer data ends on an even boundary');
  const merged = Buffer.alloc(width * height * 4);
  readPlanes(bytes.subarray(mergedAt), width, height, [0, 1, 2, 3], merged);
  return { width, height, merged, layers };
}
