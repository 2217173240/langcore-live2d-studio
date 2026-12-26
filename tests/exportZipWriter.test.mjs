import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 as referenceCrc32 } from 'node:zlib';
import { unzipSync } from 'fflate';

import { crc32 } from '../src/export/binary.ts';
import { writeZip } from '../src/export/zipWriter.ts';

test('ZIP readers recover UTF-8 paths, bytes and timestamps, including the invalid-date fallback', async () => {
  const entries = [
    { path: 'parts/data.bin', data: Uint8Array.of(0x50, 0x4b, 0x01, 0x02, 0xff) },
    { path: 'expressions/害羞.exp3.json', data: new TextEncoder().encode('{"name":"害羞"}') },
    { path: 'empty.txt', data: new Uint8Array() },
  ];
  const valid = new Date(2025, 4, 15, 10, 20, 30);
  const epoch = new Date(1980, 0, 1);
  for (const [input, expected] of [[valid, valid], [new Date(NaN), epoch], ['not-a-date', epoch]]) {
    const blob = writeZip(entries, input);
    assert.equal(blob.type, 'application/zip');
    const bytes = Buffer.from(await blob.arrayBuffer());
    const files = unzipSync(bytes, { filter: ({ mtime }) => {
      assert.deepEqual(mtime, expected);
      return true;
    } });
    assert.deepEqual(Object.keys(files).sort(), entries.map(entry => entry.path).sort());
    for (const { path, data } of entries) assert.deepEqual(files[path], data, path);

    // fflate reads the central directory but does not check CRCs or local timestamps.
    const end = bytes.lastIndexOf(Buffer.from('PK\x05\x06'));
    assert.ok(end >= 0);
    assert.equal(bytes.readUInt16LE(end + 10), entries.length);
    let central = bytes.readUInt32LE(end + 16);
    for (let i = 0; i < entries.length; i++) {
      assert.equal(bytes.readUInt32LE(central), 0x02014b50);
      const local = bytes.readUInt32LE(central + 42);
      assert.equal(bytes.readUInt32LE(local), 0x04034b50);
      assert.equal(bytes.readUInt32LE(local + 10), bytes.readUInt32LE(central + 12));
      const name = bytes.toString('utf8', local + 30, local + 30 + bytes.readUInt16LE(local + 26));
      const crc = referenceCrc32(files[name]);
      assert.equal(bytes.readUInt32LE(local + 14), crc, name);
      assert.equal(bytes.readUInt32LE(central + 16), crc, name);
      central += 46 + bytes.readUInt16LE(central + 28) + bytes.readUInt16LE(central + 30) + bytes.readUInt16LE(central + 32);
    }
  }
});

test('crc32 matches the standard check value and zlib at every block remainder', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);

  const bytes = Uint8Array.from({ length: 300 }, (_, i) => (i * 167 + (i >> 3) * 29 + 0x80) & 0xff);
  for (let length = 0; length <= 40; length++) {
    // Offsets cover views that do not start on a word boundary.
    for (let offset = 0; offset < 8; offset++) {
      const view = bytes.subarray(offset, offset + length);
      assert.equal(crc32(view), referenceCrc32(view), `offset ${offset}, length ${length}`);
    }
  }
  assert.equal(crc32(bytes), referenceCrc32(bytes));
  const ones = new Uint8Array(64).fill(0xff);
  assert.equal(crc32(ones), referenceCrc32(ones));
});
