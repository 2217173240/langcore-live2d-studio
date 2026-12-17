import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_WORN_ACCESSORIES,
  accessoryAnchorOrigin,
  accessoryPartGeometry,
  accessoryPartId,
  accessoryStructureSignature,
  augmentRigManifest,
  buildAccessoryLayerGeometries,
  buildAccessoryParts,
  calibrateLayerGeometry,
  isUserAccessoryPartId,
  parseWorn,
  resolveRigLandmarks,
  rigEyeUnit,
  serializeWorn,
  wearAccessory,
  wornFromLibraryItem,
} from '../src/accessories/userAccessories.ts';

const RIG = {
  packId: 'demo',
  contentHash: 'abc',
  canvasWidth: 800,
  canvasHeight: 1200,
  neckPivot: [400, 420],
  eyeLCenter: [450, 300],
  eyeRCenter: [350, 300],
  parts: [
    { id: 'body_inner', group: 'body', zIndex: 10, bounds: { x: 250, y: 400, w: 300, h: 600 } },
    { id: 'ear_R', group: 'head', zIndex: 20, bounds: { x: 260, y: 280, w: 40, h: 60 } },
    { id: 'ear_L', group: 'head', zIndex: 21, bounds: { x: 500, y: 280, w: 40, h: 60 } },
    { id: 'face_base', group: 'head', zIndex: 30, bounds: { x: 300, y: 200, w: 200, h: 200 } },
    { id: 'hair_side_R', group: 'hair', zIndex: 50, bounds: { x: 240, y: 200, w: 80, h: 350 } },
    { id: 'hair_side_L', group: 'hair', zIndex: 51, bounds: { x: 480, y: 200, w: 80, h: 350 } },
    { id: 'hair_bangs', group: 'hair', zIndex: 80, bounds: { x: 280, y: 160, w: 240, h: 160 } },
  ],
};

const worn = (over = {}) => ({
  key: 'a1b2c3d4e5f60718',
  libraryId: 'a1b2c3d4e5f60718',
  name: 'Top Hat',
  anchor: 'head',
  placement: { x: 0, y: 0, size: 2 },
  src: '/api/accessories/a1b2c3d4e5f60718/image',
  width: 200,
  height: 100,
  ...over,
});

const REMOTE_BASE = 'https://raw.githubusercontent.com/Misakago/demo/main/assets';

const headphoneWorn = (over = {}) => ({
  key: '0f1e2d3c4b5a6978',
  libraryId: null,
  name: 'Studio Headphones',
  anchor: 'head',
  placement: { x: 0, y: 0, size: 1 },
  src: `${REMOTE_BASE}/hp-band.png`,
  width: 256,
  height: 256,
  layers: [
    {
      id: 'band',
      src: `${REMOTE_BASE}/hp-band.png`,
      width: 256,
      height: 128,
      depth: -0.1,
      zAnchor: { above: 'face', below: 'hair_bangs' },
      calibrate: [
        { uv: [0.1, 0.9], landmark: 'ear_R' },
        { uv: [0.9, 0.9], landmark: 'ear_L' },
      ],
      gripMode: 'rigid',
    },
    {
      id: 'cup_r',
      src: `${REMOTE_BASE}/hp-cup-r.png`,
      width: 128,
      height: 128,
      depth: -0.3,
      zAnchor: { above: 'ear', below: 'hair_side' },
      zShiftByAngleX: { neg: -12, pos: 8, threshold: 4 },
      calibrate: [{ uv: [0.5, 0.5], landmark: 'ear_R' }],
      gripMode: 'rigid',
    },
    {
      id: 'cup_l',
      src: `${REMOTE_BASE}/hp-cup-l.png`,
      width: 128,
      height: 128,
      depth: -0.3,
      zAnchor: { above: 'ear', below: 'hair_side' },
      zShiftByAngleX: { neg: 8, pos: -12, threshold: 4 },
      calibrate: [{ uv: [0.5, 0.5], landmark: 'ear_L' }],
      gripMode: 'rigid',
    },
  ],
  ...over,
});

test('eye unit and anchor origins scale with the rig', () => {
  assert.equal(rigEyeUnit(RIG), 100);
  assert.equal(rigEyeUnit({ ...RIG, eyeLCenter: [400, 300], eyeRCenter: [400, 300] }), 96);
  assert.deepEqual(accessoryAnchorOrigin(RIG, 'head'), [400, 185]);
  assert.deepEqual(accessoryAnchorOrigin(RIG, 'body'), [400, 510]);
  assert.deepEqual(accessoryAnchorOrigin(RIG, 'float'), [630, 250]);
});

test('canonical part ids use neutral user_acc_* prefix and isUserAccessoryPartId stays backward compatible', () => {
  assert.equal(accessoryPartId('head', 'beef'), 'user_acc_beef');
  assert.equal(accessoryPartId('body', 'beef'), 'user_acc_beef');
  assert.equal(accessoryPartId('float', 'beef', 'cup_r'), 'user_acc_beef_cup_r');
  assert.equal(accessoryPartId('float', 'hat/../x'), 'user_acc_0');
  assert.equal(accessoryPartId('head', 'beef', '../evil'), 'user_acc_beef_0');
  assert.ok(isUserAccessoryPartId('user_acc_beef'));
  assert.ok(isUserAccessoryPartId('user_acc_beef_band'));
  assert.ok(isUserAccessoryPartId('prop_user_hat_beef'));
  assert.ok(isUserAccessoryPartId('badge_user_beef'));
  assert.ok(!isUserAccessoryPartId('prop_whale_plush'));
});

test('geometry: head accessories rest on their bottom edge, others are centred', () => {
  const head = accessoryPartGeometry(RIG, worn());
  assert.deepEqual(head.bounds, { x: 300, y: 85, w: 200, h: 100 });
  assert.deepEqual(head.pivot, [400, 185]);

  const body = accessoryPartGeometry(RIG, worn({ anchor: 'body', placement: { x: 0.5, y: -0.2, size: 1 } }));
  assert.deepEqual(body.bounds, { x: 400, y: 465, w: 100, h: 50 });
  assert.deepEqual(body.pivot, [450, 490]);
});

test('resolveRigLandmarks deterministically extracts ear, eye, crown, temple, neck, and chest landmarks', () => {
  const lm = resolveRigLandmarks(RIG);
  assert.deepEqual(lm.eye_L, { pt: [450, 300], partId: 'face_base' });
  assert.deepEqual(lm.eye_R, { pt: [350, 300], partId: 'face_base' });
  assert.deepEqual(lm.ear_R, { pt: [280, 310], partId: 'ear_R' });
  assert.deepEqual(lm.ear_L, { pt: [520, 310], partId: 'ear_L' });
  assert.deepEqual(lm.crown, { pt: [400, 185], partId: 'face_base' });
  assert.deepEqual(lm.neck, { pt: [400, 420], partId: 'body_inner' });
  assert.deepEqual(lm.chest, { pt: [400, 510], partId: 'body_inner' });

  // Fallback when rig has no explicit ear parts: uses face_base lateral rim
  const noEarRig = { ...RIG, parts: RIG.parts.filter((p) => !p.id.startsWith('ear_')) };
  const lmFallback = resolveRigLandmarks(noEarRig);
  assert.equal(lmFallback.ear_R.partId, 'face_base');
  assert.equal(lmFallback.ear_R.pt[0], 300);
  assert.equal(lmFallback.ear_L.partId, 'face_base');
  assert.equal(lmFallback.ear_L.pt[0], 500);
});

test('calibrateLayerGeometry fits 2-point ear_R/ear_L span and emits 2-point similarity grip', () => {
  const lm = resolveRigLandmarks(RIG);
  const res = calibrateLayerGeometry(
    RIG,
    lm,
    {
      anchor: 'head',
      width: 256,
      height: 128,
      calibrate: [
        { uv: [0.1, 0.9], landmark: 'ear_R' },
        { uv: [0.9, 0.9], landmark: 'ear_L' },
      ],
      gripMode: 'rigid',
    },
    { x: 0, y: 0, size: 1 }
  );
  // rigSpan = 520 - 280 = 240px, imgSpan = 0.8 -> w = 300, h = 150
  assert.ok(Math.abs(res.bounds.w - 300) < 1e-6);
  assert.ok(Math.abs(res.bounds.h - 150) < 1e-6);
  assert.deepEqual(res.pivot, [400, 310]);
  assert.deepEqual(res.grip, {
    part: 'ear_R',
    at: [280, 310],
    part2: 'ear_L',
    at2: [520, 310],
    mode: 'rigid',
  });
});

test('augmentRigManifest assigns explicit roles, resolves relative zAnchors for multi-layer headphones, and keeps placement reload-free', () => {
  assert.equal(augmentRigManifest(RIG, []), RIG);

  // Legacy single-PNG items get neutral user_acc_* IDs + explicit roles
  const hat = worn();
  const badge = worn({ key: 'ff00', libraryId: null, anchor: 'body', src: 'blob:x', name: 'Pin' });
  const legacyOut = augmentRigManifest(RIG, [hat, badge]);
  assert.equal(RIG.parts.length, 7, 'base manifest untouched');
  const addedHat = legacyOut.parts.find((p) => p.id === 'user_acc_a1b2c3d4e5f60718');
  const addedBadge = legacyOut.parts.find((p) => p.id === 'user_acc_ff00');
  assert.ok(addedHat && addedBadge);
  assert.equal(addedHat.role, 'prop_head');
  assert.equal(addedHat.zIndex, 81);
  assert.equal(addedBadge.role, 'chest_accessory');
  assert.equal(addedBadge.zIndex, 82);

  // Moving placement does not alter contentHash
  const moved = augmentRigManifest(RIG, [worn({ placement: { x: 1, y: 1, size: 3 } }), badge]);
  assert.equal(moved.contentHash, legacyOut.contentHash);
  assert.notEqual(augmentRigManifest(RIG, [hat]).contentHash, legacyOut.contentHash);

  // Multi-layer calibrated headphones
  const hp = headphoneWorn();
  const hpOut = augmentRigManifest(RIG, [hp]);
  const band = hpOut.parts.find((p) => p.id === 'user_acc_0f1e2d3c4b5a6978_band');
  const cupR = hpOut.parts.find((p) => p.id === 'user_acc_0f1e2d3c4b5a6978_cup_r');
  const cupL = hpOut.parts.find((p) => p.id === 'user_acc_0f1e2d3c4b5a6978_cup_l');
  assert.ok(band && cupR && cupL);

  // Depth/grip head accessories default to fallback_head (no unwanted cat-ear bounce)
  assert.equal(band.role, 'fallback_head');
  assert.equal(cupR.role, 'fallback_head');
  assert.equal(cupL.role, 'fallback_head');
  assert.equal(band.depth, -0.1);
  assert.equal(cupR.depth, -0.3);
  assert.deepEqual(cupR.zShiftByAngleX, { neg: -12, pos: 8, threshold: 4 });
  assert.deepEqual(band.grip, {
    part: 'ear_R',
    at: [280, 310],
    part2: 'ear_L',
    at2: [520, 310],
    mode: 'rigid',
  });
  assert.deepEqual(cupR.grip, { part: 'ear_R', at: [280, 310], mode: 'rigid' });

  // zAnchor sorted both cups between ear_L (21) and hair_side_R (50), and band between face_base (30) and hair_bangs (80)
  assert.ok(cupR.zIndex > 21 && cupR.zIndex < cupL.zIndex && cupL.zIndex < 50);
  assert.ok(band.zIndex > 30 && band.zIndex < 80);
  assert.equal(
    hpOut.parts.every((p, idx) => idx === 0 || hpOut.parts[idx - 1].zIndex <= p.zIndex),
    true
  );

  // Live geometry update iterates all 3 layers cleanly and reflects placement tweak without changing structure signature
  const shiftedHp = headphoneWorn({ placement: { x: 0.25, y: -0.1, size: 1.1 } });
  assert.equal(accessoryStructureSignature(hp), accessoryStructureSignature(shiftedHp));
  const geomsA = buildAccessoryLayerGeometries(RIG, hp);
  const geomsB = buildAccessoryLayerGeometries(RIG, shiftedHp);
  assert.equal(geomsA.length, 3);
  assert.equal(geomsB.length, 3);
  assert.ok(geomsB[0].pivot[0] > geomsA[0].pivot[0]);
  assert.ok(geomsB[0].bounds.w > geomsA[0].bounds.w);

  // Changing structural fields (depth) changes signature & contentHash
  const deeperHp = headphoneWorn({
    layers: hp.layers.map((l, idx) => (idx === 0 ? { ...l, depth: 0.4 } : l)),
  });
  assert.notEqual(accessoryStructureSignature(hp), accessoryStructureSignature(deeperHp));
  assert.notEqual(augmentRigManifest(RIG, [deeperHp]).contentHash, hpOut.contentHash);
  assert.equal(buildAccessoryParts(RIG, hp, 90).length, 3);
});

test('wearAccessory replaces by key and enforces the limit', () => {
  let list = [];
  for (let i = 0; i < MAX_WORN_ACCESSORIES; i++) {
    list = wearAccessory(list, worn({ key: `a${i}` }));
  }
  assert.equal(list.length, MAX_WORN_ACCESSORIES);
  assert.equal(wearAccessory(list, worn({ key: 'ffff' })), null);
  const replaced = wearAccessory(list, worn({ key: 'a0', name: 'Renamed' }));
  assert.equal(replaced.length, MAX_WORN_ACCESSORIES);
  assert.equal(replaced.at(-1).name, 'Renamed');
});

test('persistence round-trips legacy and multi-layer calibrated accessories and rejects tampered entries', () => {
  const item = {
    id: 'a1b2c3d4e5f60718',
    name: 'Top Hat',
    anchor: 'head',
    placement: { x: 0.1, y: -0.2, size: 2 },
    width: 200,
    height: 100,
    bytes: 1,
    createdAt: 1,
  };
  const hp = headphoneWorn();
  const list = [
    wornFromLibraryItem(item),
    hp,
    worn({ key: 'd1', libraryId: null, src: 'blob:draft' }),
  ];
  const restored = parseWorn(serializeWorn(list));
  assert.deepEqual(restored, [wornFromLibraryItem(item), hp]);

  assert.deepEqual(parseWorn('not json'), []);
  assert.deepEqual(parseWorn('{"id":"x"}'), []);
  const tampered = JSON.stringify([
    { ...item, id: '../../evil' },
    { ...item, anchor: 'tail' },
    { ...item, width: 99999 },
    { ...item, name: '<img src=x>' },
    { ...hp, layers: [{ ...hp.layers[0], src: 'https://evil.example/assets/x.png' }] },
    { ...hp, depth: 99 },
    { ...hp, calibrate: [{ uv: [2, 0.5], landmark: 'ear_L' }] },
  ]);
  const cleaned = parseWorn(tampered);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].name, 'img src=x');
  assert.equal(cleaned[0].src, '/api/accessories/a1b2c3d4e5f60718/image');
});
