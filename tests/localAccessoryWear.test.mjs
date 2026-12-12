import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pngjs from 'pngjs';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import {
  DEFAULT_PLACEMENT, MAX_WORN_ACCESSORIES, accessoryPartId, augmentRigManifest,
  newLocalAccessoryKey, serializeWorn, wearWhenReady,
} from '../src/accessories/userAccessories.ts';

const read = file => readFileSync(new URL('../public/model/' + file, import.meta.url));
const rig = parseRigManifest(JSON.parse(read('rig.json')), 'langcore');

function draft(t, name) {
  const bytes = read('parts/' + name + '.png');
  const { data, width, height } = pngjs.PNG.sync.read(bytes);
  assert.ok(data.some((c, i) => i % 4 === 3 && c !== 0));
  const src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
  t.after(() => URL.revokeObjectURL(src));
  return {
    key: newLocalAccessoryKey(), libraryId: null, src, name, width, height,
    anchor: 'head', placement: { ...DEFAULT_PLACEMENT.head },
  };
}

test('two local PNGs on one anchor get distinct head parts without persisting blob URLs', t => {
  const a = draft(t, 'cat_ear_L'), b = draft(t, 'cat_ear_R');
  const addA = wearWhenReady(a), addB = wearWhenReady(b);
  for (const rows of [addA(addB([])), addB(addA([]))]) {
    const extra = augmentRigManifest(rig, rows).parts.slice(rig.parts.length);
    assert.equal(extra.length, 2);
    assert.notEqual(extra[0].id, extra[1].id);
    for (const [i, part] of extra.entries()) {
      assert.match(part.id, /^prop_user_hat_[0-9a-f]{16}$/);
      assert.equal(part.src, rows[i].src);
    }
    assert.equal(serializeWorn(rows), '[]');
  }
});

test('late probes respect edits, removals, the wearable limit and updater replay', t => {
  const a = draft(t, 'cat_ear_L'), b = draft(t, 'cat_ear_R');
  const finish = wearWhenReady(b);
  const adjusted = { ...a, placement: { ...a.placement, x: 0.75 } };
  const current = [adjusted];
  assert.deepEqual(finish(current), [adjusted, b]);
  assert.deepEqual(finish(current), [adjusted, b]);
  assert.deepEqual(current, [adjusted]);
  assert.deepEqual(finish([]), [b]);
  const full = Array.from({ length: MAX_WORN_ACCESSORIES }, () => draft(t, 'ear_R'));
  assert.equal(finish(full), full);
  assert.equal(accessoryPartId('head', 'bad/id'), 'prop_user_hat_0');
});
