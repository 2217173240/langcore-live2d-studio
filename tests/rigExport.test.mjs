import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { DEFAULT_PHYSICS_CHAINS, parseRigManifest } from 'banana-live2d-player';
import { augmentRigManifest, DEFAULT_PLACEMENT } from '../src/accessories/userAccessories.ts';
import { loadCharacterRigWithFallback } from '../src/characters/remoteRigLoader.ts';
import { prepareRigExport } from '../src/packages/localCharacterPack.ts';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url));
const pack = JSON.parse(read('src/characters/langcore/pack.json'));
const langcore = JSON.parse(read('public/model/rig.json'));

function reopen(pack, base, manifest = base) {
  const json = JSON.stringify(prepareRigExport(pack, manifest, base));
  assert.doesNotMatch(json, /blob:/);
  return parseRigManifest(JSON.parse(json), pack.id);
}

test('Studio rig export keeps the badge attached to its authored shirt region', {
  skip: !existsSync(new URL('../public/characters/ai-seed/rig.json', import.meta.url)),
}, () => {
  const seed = JSON.parse(read('src/characters/ai-seed/pack.json'));
  const base = parseRigManifest(JSON.parse(read('public/characters/ai-seed/rig.json')), seed.id);
  assert.deepEqual(reopen(seed, base).glue, base.glue);
});

test('reopening a hosted rig preserves off-center mirrored seams and expression brushes', async (t) => {
  const raw = structuredClone(langcore);
  raw.mirrorAxisX = 420;
  raw.glue = [
    { id: 'ear_L', a: 'cat_ear_L', b: 'face_base', near: 10, within: [480, 180, 40, 20] },
    { id: 'ear_R', mirrorOf: 'ear_L' },
  ];
  raw.blends = [
    { id: 'raise_L', param: 'ParamBrowLY', keys: [0, 1],
      parts: { brow_L: { 1: { brushes: [{ at: [482, 230], r: 12, move: [2, -3] }] } } } },
    { id: 'raise_R', mirrorOf: 'raise_L' },
  ];
  const rigUrl = URL.createObjectURL(new Blob([JSON.stringify(raw)], { type: 'application/json' }));
  t.after(() => URL.revokeObjectURL(rigUrl));
  const { baseData } = await loadCharacterRigWithFallback({
    pack: { ...pack, rigUrl },
    loadIntoRenderer: async (rig) => {
      assert.equal(rig.glue[1].within.x, 320);
      assert.deepEqual(rig.blends[1].parts[0].shapes[1].brushes[0].at, [358, 230]);
    },
  });
  const saved = reopen(pack, baseData);
  assert.deepEqual(saved.glue, baseData.glue);
  assert.deepEqual(saved.blends, baseData.blends);
});

test('rig export keeps persistent accessories and excludes the local PNG after the session', (t) => {
  const base = parseRigManifest(langcore, pack.id);
  const src = URL.createObjectURL(new Blob([read('public/model/parts/cat_ear_L.png')], { type: 'image/png' }));
  t.after(() => URL.revokeObjectURL(src));
  const ear = { key: 'a1', name: 'Ear', anchor: 'head', placement: DEFAULT_PLACEMENT.head, width: 125, height: 169, src };
  const persistent = { ...ear, key: 'a2', src: './model/parts/cat_ear_L.png' };
  const worn = augmentRigManifest(base, [ear, persistent]);
  const saved = reopen(pack, base, worn);
  assert.deepEqual(saved.parts, [...base.parts, worn.parts.at(-1)]);
  assert.equal(worn.parts.at(-2).src, src);
});

test('reopening a rig preserves authored glow keyframes and the physics step rate', () => {
  const raw = structuredClone(langcore);
  const ear = raw.parts.find(p => p.id === 'cat_ear_L');
  ear.opacity = 0;
  raw.blends = [{
    id: 'neon', param: 'ParamCatEarGlow', keys: [0, 1.5], parts: { [ear.id]: { 1: { opacity: 1 } } },
  }];
  raw.physics = { chains: DEFAULT_PHYSICS_CHAINS, fps: 60 };
  const base = parseRigManifest(raw, pack.id);
  const saved = reopen(pack, base);
  assert.deepEqual(saved.blends, base.blends);
  assert.deepEqual(saved.physics, base.physics);
  assert.equal(saved.physicsFps, 60);
});

test('a blend still drives the same deformer and part at the same key after export', () => {
  const raw = structuredClone(langcore);
  const face = raw.parts.find(p => p.id === 'face_base');
  const { x, y, w, h } = face.bounds;
  const origin = [x + w / 2, y + h / 2];
  raw.deformers = [{
    id: 'turn', type: 'rotation', origin, parts: [face.id], bounds: face.bounds,
    keyforms: { axes: ['ParamAngleX'], keys: [[0]], forms: [{ dx: [0], dy: [0] }] },
  }];
  raw.blends = [{
    id: 'tilt', param: 'ParamAngleX', keys: [0, 15, 30],
    parts: { [face.id]: { 2: { brushes: [{ at: origin, r: 12, move: [1, 2] }] } } },
    deformers: { turn: { 2: { dx: [3], dy: [1], angle: 10 } } },
  }];
  const base = parseRigManifest(raw, pack.id);
  const saved = reopen(pack, base);
  assert.deepEqual(saved.head9Axis, base.head9Axis);
  assert.deepEqual(saved.blends, base.blends);
});
