import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePartZAnchors } from '../src/engine/zAnchor.ts';
import { sortDrawOrderInPlace } from '../src/engine/head9Axis.ts';
import { parseRigManifest } from '../src/characters/parseRig.ts';

function mkPart(id, extra = {}) {
  return {
    id,
    name: id,
    nameZh: id,
    group: 'head',
    zIndex: 10,
    pivot: [50, 50],
    meshCols: 4,
    meshRows: 4,
    src: `./p/${id}.png`,
    bounds: { x: 10, y: 10, w: 80, h: 80 },
    visible: true,
    opacity: 1,
    ...extra,
  };
}

function mkRig(parts) {
  return {
    schema: 2,
    modelName: 'zAnchor Test',
    version: '1.0.0',
    canvasWidth: 200,
    canvasHeight: 200,
    headPivot: [100, 80],
    neckPivot: [100, 120],
    eyeLCenter: [120, 70],
    eyeRCenter: [80, 70],
    mouthCenter: [100, 95],
    bust: false,
    parts,
  };
}

test('resolvePartZAnchors resolves exact IDs and semantic tokens into fractional zIndex without mutating static parts', () => {
  const parts = [
    { id: 'back_hair', group: 'hair', zIndex: 2 },
    { id: 'body_inner', group: 'body', zIndex: 10 },
    { id: 'ear_R', group: 'head', zIndex: 18 },
    { id: 'ear_L', group: 'head', zIndex: 19 },
    { id: 'face_base', group: 'head', zIndex: 20 },
    { id: 'eye_L_sclera', group: 'face', zIndex: 25 },
    { id: 'eye_L_lashes_upper', group: 'face', zIndex: 30 },
    { id: 'hair_side_R', group: 'hair', zIndex: 35 },
    { id: 'hair_side_L', group: 'hair', zIndex: 36 },
    { id: 'hair_bangs', group: 'hair', zIndex: 40 },
    { id: 'maid_headdress', group: 'accessory', zIndex: 45 },
    // Anchored parts:
    { id: 'cup_R', group: 'accessory', zIndex: 99, zAnchor: { above: 'ear', below: 'hair_side' } },
    { id: 'cup_L', group: 'accessory', zIndex: 99, zAnchor: { above: 'ear', below: 'hair_side' } },
    { id: 'glasses_acc', group: 'accessory', zIndex: 99, zAnchor: { above: 'eyes', below: 'hair_bangs' } },
    { id: 'crown_acc', group: 'accessory', zIndex: 99, zAnchor: { above: 'headdress' } },
    { id: 'halo_acc', group: 'accessory', zIndex: 99, zAnchor: { below: 'back_hair' } },
    { id: 'exact_mid', group: 'accessory', zIndex: 99, zAnchor: { above: 'ear_R', below: 'ear_L' } },
  ];

  resolvePartZAnchors(parts);

  // Static parts untouched
  assert.equal(parts.find((p) => p.id === 'ear_R').zIndex, 18);
  assert.equal(parts.find((p) => p.id === 'hair_side_R').zIndex, 35);
  assert.equal(parts.find((p) => p.id === 'hair_bangs').zIndex, 40);

  // Interleaving within shared (19, 35) bracket in declaration order
  const cupR = parts.find((p) => p.id === 'cup_R').zIndex;
  const cupL = parts.find((p) => p.id === 'cup_L').zIndex;
  assert.ok(cupR > 19 && cupR < cupL && cupL < 35, `got cupR=${cupR}, cupL=${cupL}`);

  // Semantic 'eyes' uses max(25, 30) = 30 for `above`, below hair_bangs = 40 -> 35
  assert.equal(parts.find((p) => p.id === 'glasses_acc').zIndex, 35);

  // Above-only on top part (45): nextZ = 46 -> 45.5
  assert.equal(parts.find((p) => p.id === 'crown_acc').zIndex, 45.5);

  // Below-only on bottom part (2): prevZ = 1 -> 1.5
  assert.equal(parts.find((p) => p.id === 'halo_acc').zIndex, 1.5);

  // Exact IDs take precedence over semantic tokens
  assert.equal(parts.find((p) => p.id === 'exact_mid').zIndex, 18.5);
});

test('resolvePartZAnchors applies inversion rule (above wins) and preserves fallback when target is missing', () => {
  // Inverted rig: ear (38) is authored above hair_side (30)
  const parts = [
    { id: 'face_base', group: 'head', zIndex: 20 },
    { id: 'hair_side_R', group: 'hair', zIndex: 30 },
    { id: 'ear_R', group: 'head', zIndex: 38 },
    { id: 'hair_bangs', group: 'hair', zIndex: 42 },
    { id: 'cup', group: 'accessory', zIndex: 99, zAnchor: { above: 'ear', below: 'hair_side' } },
    { id: 'orphan', group: 'accessory', zIndex: 77, zAnchor: { above: 'nonexistent_part' } },
  ];

  resolvePartZAnchors(parts);

  // Inversion: above ('ear'=38) wins, placing cup between 38 and nextZ (42) -> 40
  const cupZ = parts.find((p) => p.id === 'cup').zIndex;
  assert.equal(cupZ, 40);
  // Missing target keeps fallback numeric zIndex
  assert.equal(parts.find((p) => p.id === 'orphan').zIndex, 77);
});

test('fractional zAnchor values compose cleanly with dynamic zShiftByAngleX draw sorting', () => {
  const parts = [
    { id: 'face_base', group: 'head', zIndex: 20, zShiftByAngleX: undefined, order: 0 },
    { id: 'ear_R', group: 'head', zIndex: 18, zShiftByAngleX: undefined, order: 1 },
    { id: 'hair_bangs', group: 'hair', zIndex: 40, zShiftByAngleX: undefined, order: 2 },
    {
      id: 'cup_R',
      group: 'accessory',
      zIndex: 99,
      zAnchor: { above: 'ear', below: 'face' },
      zShiftByAngleX: { neg: -10, pos: 5, threshold: 4 },
      order: 3,
    },
  ];
  resolvePartZAnchors(parts);
  const cup = parts.find((p) => p.id === 'cup_R');
  assert.equal(cup.zIndex, 19);

  const out = [...parts];
  const scratch = new Float64Array(parts.length);
  const baseZ = (p) => p.zIndex;
  const zShift = (p) => p.zShiftByAngleX;
  const order = (p) => p.order;

  // At AngleX = +20, cup_R shifts by +5 -> 24, rising above face_base (20)
  sortDrawOrderInPlace(parts, out, scratch, baseZ, zShift, order, 20, true);
  assert.equal(out.findIndex((p) => p.id === 'cup_R') > out.findIndex((p) => p.id === 'face_base'), true);

  // At AngleX = -20, cup_R shifts by -10 -> 9, tucking behind ear_R (18)
  sortDrawOrderInPlace(parts, out, scratch, baseZ, zShift, order, -20, true);
  assert.equal(out.findIndex((p) => p.id === 'cup_R') < out.findIndex((p) => p.id === 'ear_R'), true);
});

test('parseRigManifest allows omitted zIndex when zAnchor is present, sorts resolved z, validates schema, and updates contentHash', () => {
  const baseParts = [
    mkPart('ear_R', { zIndex: 10 }),
    mkPart('face_base', { zIndex: 20 }),
    mkPart('hair_bangs', { group: 'hair', zIndex: 30 }),
  ];

  // Omitted zIndex with valid zAnchor resolves between ear_R (10) and face_base (20) -> 15
  const withAnchored = parseRigManifest(
    mkRig([
      ...baseParts,
      { ...mkPart('headphone_cup', { group: 'accessory', zAnchor: { above: 'ear', below: 'face' } }), zIndex: undefined },
    ]),
    'pack'
  );
  assert.deepEqual(
    withAnchored.parts.map((p) => p.id),
    ['ear_R', 'headphone_cup', 'face_base', 'hair_bangs']
  );
  assert.equal(withAnchored.parts[1].zIndex, 15);

  // Omitted zIndex with missing zAnchor target falls back to maxNumericZ + 1 = 31
  const missingTarget = parseRigManifest(
    mkRig([
      ...baseParts,
      { ...mkPart('fallback_acc', { group: 'accessory', zAnchor: { above: 'missing_layer' } }), zIndex: undefined },
    ]),
    'pack'
  );
  assert.equal(missingTarget.parts.at(-1).id, 'fallback_acc');
  assert.equal(missingTarget.parts.at(-1).zIndex, 31);

  // contentHash sensitivity
  const plain = parseRigManifest(mkRig([...baseParts, mkPart('headphone_cup', { group: 'accessory', zIndex: 15 })]), 'pack');
  assert.notEqual(plain.contentHash, withAnchored.contentHash);

  // Reject invalid zAnchor shapes
  for (const bad of [
    null,
    'ear',
    {},
    { above: '' },
    { above: 'ear', extra: 'x' },
    { above: 'bad_acc' },
    { below: 'bad_acc' },
  ]) {
    assert.throws(
      () => parseRigManifest(mkRig([...baseParts, mkPart('bad_acc', { zAnchor: bad })]), 'pack'),
      /zAnchor/i
    );
  }
});
