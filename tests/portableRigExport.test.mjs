import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import {
  accessoryPartGeometry, augmentRigManifest, DEFAULT_PLACEMENT, newLocalAccessoryKey, parseWorn, serializeWorn,
} from '../src/accessories/userAccessories.ts';
import { snapshotRig } from '../src/export/snapshotRig.ts';

const source = rel => new URL('../' + rel, import.meta.url);
const read = rel => JSON.parse(readFileSync(source(rel), 'utf8'));
const base = parseRigManifest(read('public/model/rig.json'), 'langcore');

function draft(t, name) {
  const bytes = readFileSync(source('public/model/parts/' + name + '.png'));
  const src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
  t.after(() => URL.revokeObjectURL(src));
  return {
    key: newLocalAccessoryKey(), libraryId: null, name, src, width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20), anchor: 'head', placement: { ...DEFAULT_PLACEMENT.head },
  };
}

test('snapshot preserves unmodified built-in manifests', async () => {
  const packs = readdirSync(fileURLToPath(source('src/characters')), { withFileTypes: true });
  for (const dir of packs.filter(entry => entry.isDirectory())) {
    const pack = read('src/characters/' + dir.name + '/pack.json');
    const manifest = parseRigManifest(read('public/' + pack.assetBase + '/' + pack.rig), pack.id);
    assert.equal(await snapshotRig(manifest, manifest, []), manifest);
  }
});

test('two moved accessories survive immediate removal, JSON round trip and session change', async t => {
  const worn = [draft(t, 'cat_ear_L'), draft(t, 'hair_bangs')];
  const displayed = augmentRigManifest(base, worn);
  const moved = worn.map((item, i) => ({
    ...item, placement: { x: i ? 0.75 : -0.75, y: 0.3, size: 1.25 },
  }));
  const pending = snapshotRig(base, displayed, moved);
  for (const item of worn) URL.revokeObjectURL(item.src);
  const snapshot = await pending;
  const payload = JSON.stringify(snapshot);
  assert.doesNotMatch(payload, /blob:|file:\/\//);
  assert.equal(parseRigManifest(JSON.parse(payload), base.packId).contentHash, snapshot.contentHash);
  assert.equal(serializeWorn(moved), '[]');
  for (const [i, item] of moved.entries()) {
    const part = snapshot.parts[base.parts.length + i];
    const { bounds, pivot } = accessoryPartGeometry(base, item);
    assert.deepEqual(part.bounds, bounds);
    assert.deepEqual(part.pivot, pivot);
    assert.match(part.src, /^data:image\/png;base64,/);
    assert.deepEqual(Buffer.from(part.src.split(',')[1], 'base64'),
      readFileSync(source('public/model/parts/' + item.name + '.png')));
    assert.match(displayed.parts[base.parts.length + i].src, /^blob:/);
  }
  const second = moved.map(item => ({ ...item, src: draft(t, item.name).src }));
  const again = await snapshotRig(base, augmentRigManifest(base, second), second);
  assert.equal(again.contentHash, snapshot.contentHash);
});

test('unready, expired or invalid inputs fail closed and remote validation remains strict', async t => {
  const draftItem = draft(t, 'cat_ear_L');
  const ready = augmentRigManifest(base, [draftItem]);
  await assert.rejects(snapshotRig(null, base, []));
  await assert.rejects(snapshotRig(base, base, [draftItem]));
  await assert.rejects(snapshotRig(base, ready, []));
  await assert.rejects(snapshotRig(base, ready, [{ ...draftItem, anchor: 'body' }]));
  await assert.rejects(snapshotRig(base, ready, [draftItem, draftItem]));
  const packaged = await snapshotRig(base, ready, [draftItem]);
  assert.throws(() => parseRigManifest(packaged, base.packId, { assetBaseUrl: 'https://cdn.jsdelivr.net/gh/Misakago/langcore-live2d-studio@main' }));
  URL.revokeObjectURL(draftItem.src);
  await assert.rejects(snapshotRig(base, ready, [draftItem]));
  const invalid = URL.createObjectURL(new Blob([readFileSync(source('public/model/rig.json'))], { type: 'image/png' }));
  t.after(() => URL.revokeObjectURL(invalid));
  const localFile = source('public/model/parts/cat_ear_L.png').href;
  for (const src of [invalid, localFile, 'javascript:void(0)', 'data:text/plain,invalid', '/api/accessories/../../image']) {
    const worn = [{ ...draftItem, src }];
    await assert.rejects(snapshotRig(base, augmentRigManifest(base, worn), worn));
  }
});

test('an unavailable legacy library entry cannot turn into an exported API path', async t => {
  const image = draft(t, 'cat_ear_L');
  const worn = parseWorn(JSON.stringify([{ ...image, id: image.key, src: undefined }]));
  assert.equal(worn[0].src, `/api/accessories/${image.key}/image`);
  // Node has no library server or document origin. A successful export would be a dangling link.
  await assert.rejects(snapshotRig(base, augmentRigManifest(base, worn), worn));
});
