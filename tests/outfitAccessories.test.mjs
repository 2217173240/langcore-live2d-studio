import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  countWornOutfitAccessories,
  resolveOutfitAccessoryIds,
} from '../src/characters/outfitAccessories.ts';
import {
  parseExtraOutfitAccessoryIds,
  sanitizeExtraOutfitAccessoryIds,
} from '../src/characters/packSpecParsers.ts';

function part(id, group, y, h, visible = true) {
  return { id, group, visible, bounds: { x: 0, y, w: 100, h } };
}

function loadRig(relPath) {
  const raw = JSON.parse(readFileSync(new URL(relPath, import.meta.url), 'utf8'));
  // Mirror parseRigManifest: schema 1 pivots may be normalized (0..1) and scale by the canvas.
  const neck = raw.neckPivot ?? [0.5, 0.358];
  const normalized = raw.schema !== 2 && neck[0] <= 1.5 && neck[1] <= 1.5;
  return {
    neckPivot: normalized ? [neck[0] * raw.canvasWidth, neck[1] * raw.canvasHeight] : neck,
    parts: raw.parts.map((p) => ({ ...p, visible: p.visible !== false })),
  };
}

test('resolveOutfitAccessoryIds keeps only default-on accessory layers below the neck', () => {
  const rig = {
    neckPivot: [400, 400],
    parts: [
      part('strap_L', 'accessory', 420, 300),
      part('charm_bag', 'accessory', 700, 120),
      part('bow_head_L', 'accessory', 140, 90),
      part('jacket_torso', 'body', 300, 500),
      part('hair_side_L', 'hair', 300, 500),
    ],
  };
  assert.deepEqual(resolveOutfitAccessoryIds(rig), ['strap_L', 'charm_bag']);
});

test('resolveOutfitAccessoryIds skips props, hidden layers and anatomy features', () => {
  const rig = {
    neckPivot: [400, 400],
    parts: [
      part('tail', 'accessory', 840, 290),
      part('tail_base', 'accessory', 840, 290),
      part('tail_glow', 'accessory', 840, 290),
      part('whale_tail', 'accessory', 840, 290),
      part('whale_tail_base', 'accessory', 840, 290),
      part('whale_tail_glow', 'accessory', 840, 290),
      part('cat_ear_L', 'accessory', 500, 100),
      part('head_fin_R', 'accessory', 500, 100),
      part('prop_rice_bowl', 'accessory', 570, 190, false),
      part('held_fan', 'accessory', 570, 190),
      part('spare_badge', 'accessory', 570, 190, false),
      part('ribbon_R', 'accessory', 850, 300),
    ],
  };
  assert.deepEqual(resolveOutfitAccessoryIds(rig, ['held_fan']), ['ribbon_R']);
});

test('resolveOutfitAccessoryIds on the bundled rigs', () => {
  const langcore = loadRig('../public/model/rig.json');
  assert.deepEqual(resolveOutfitAccessoryIds(langcore).sort(), [
    'hip_pouch_ribbon_L',
    'ribbon_R',
    'strap_L',
    'strap_R',
  ]);

  const dafeiyu = loadRig('../public/characters/dafeiyu/rig.json');
  assert.deepEqual(resolveOutfitAccessoryIds(dafeiyu), []);
});

test('countWornOutfitAccessories treats missing state as worn', () => {
  const ids = ['strap_L', 'strap_R', 'ribbon_R'];
  assert.equal(countWornOutfitAccessories(ids, {}), 3);
  assert.equal(
    countWornOutfitAccessories(ids, {
      strap_L: { visible: false },
      strap_R: { visible: true },
    }),
    2
  );
  assert.equal(
    countWornOutfitAccessories(ids, {
      strap_L: { visible: false },
      strap_R: { visible: false },
      ribbon_R: { visible: false },
    }),
    0
  );
});

test('resolveOutfitAccessoryIds opts head-area ids into the toggle via extraIds', () => {
  const rig = {
    neckPivot: [400, 400],
    parts: [
      part('strap_L', 'accessory', 420, 300),
      part('bow_head_L', 'accessory', 140, 90),
      part('headdress', 'accessory', 100, 80),
    ],
  };
  assert.deepEqual(resolveOutfitAccessoryIds(rig), ['strap_L']);
  assert.deepEqual(
    resolveOutfitAccessoryIds(rig, [], ['bow_head_L', 'headdress']),
    ['strap_L', 'bow_head_L', 'headdress']
  );
});

test('resolveOutfitAccessoryIds extraIds cannot override props, tails or anatomy exclusions', () => {
  const rig = {
    neckPivot: [400, 400],
    parts: [
      part('tail', 'accessory', 840, 290),
      part('cat_ear_L', 'accessory', 500, 100),
      part('head_fin_R', 'accessory', 500, 100),
      part('prop_rice_bowl', 'accessory', 570, 190),
      part('bow_head_L', 'accessory', 140, 90),
    ],
  };
  assert.deepEqual(
    resolveOutfitAccessoryIds(rig, [], ['tail', 'cat_ear_L', 'head_fin_R', 'prop_rice_bowl', 'bow_head_L']),
    ['bow_head_L']
  );
});

test('resolveOutfitAccessoryIds ignores extraIds that are not accessory parts in the rig', () => {
  const rig = {
    neckPivot: [400, 400],
    parts: [part('strap_L', 'accessory', 420, 300)],
  };
  assert.deepEqual(resolveOutfitAccessoryIds(rig, [], ['nonexistent', 'bow_head_L']), ['strap_L']);
});

test('resolveOutfitAccessoryIds combines propIds and extraIds', () => {
  const rig = {
    neckPivot: [400, 400],
    parts: [
      part('strap_L', 'accessory', 420, 300),
      part('held_fan', 'accessory', 570, 190),
      part('bow_head_L', 'accessory', 140, 90),
    ],
  };
  assert.deepEqual(
    resolveOutfitAccessoryIds(rig, ['held_fan'], ['bow_head_L']),
    ['strap_L', 'bow_head_L']
  );
});

test('parseExtraOutfitAccessoryIds rejects non-arrays and empty/non-string entries', () => {
  assert.deepEqual(parseExtraOutfitAccessoryIds(['bow_head_L', 'headdress'], 'f'), ['bow_head_L', 'headdress']);
  assert.throws(() => parseExtraOutfitAccessoryIds('bow_head_L', 'f'), /expected string array/);
  assert.throws(() => parseExtraOutfitAccessoryIds(['bow_head_L', ''], 'f'), /f\[1\]/);
  assert.throws(() => parseExtraOutfitAccessoryIds(['bow_head_L', 3], 'f'), /f\[1\]/);
});

test('sanitizeExtraOutfitAccessoryIds trims, deduplicates, caps, and drops invalid entries', () => {
  assert.equal(sanitizeExtraOutfitAccessoryIds(undefined), undefined);
  assert.equal(sanitizeExtraOutfitAccessoryIds('not-an-array'), undefined);
  assert.equal(sanitizeExtraOutfitAccessoryIds(['', '   ', null, 42]), undefined);
  assert.deepEqual(
    sanitizeExtraOutfitAccessoryIds(['bow_head_L', 'bow_head_L', ' headdress ', '\u0000evil', 'strap_L']),
    ['bow_head_L', 'headdress', 'evil', 'strap_L']
  );
  assert.equal(sanitizeExtraOutfitAccessoryIds(Array.from({ length: 40 }, (_, i) => `id_${i}`), 32).length, 32);
});
