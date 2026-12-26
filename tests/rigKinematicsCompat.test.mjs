import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveOutfitAccessoryIds } from '../src/characters/outfitAccessories.ts';
import { Role, resolveRole } from 'banana-live2d-player';
import { loadCharacterRigWithFallback } from '../src/characters/remoteRigLoader.ts';
import { buildPhysicsToggleItems, filterParamDefinitionsForCapabilities } from '../src/components/studioPanelModel.ts';

async function loadPackAndRig(id, expectedGlow) {
  const pack = JSON.parse(
    readFileSync(new URL(`../src/characters/${id}/pack.json`, import.meta.url), 'utf8')
  );
  const assetBaseRel = String(pack.assetBase || `./characters/${id}`)
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
  const rigFile = typeof pack.rig === 'string' && pack.rig.length > 0 ? pack.rig : 'rig.json';
  const bytes = readFileSync(new URL(`../public/${assetBaseRel}/${rigFile}`, import.meta.url));
  const { manifest: rig } = await loadCharacterRigWithFallback({
    pack: { ...pack, rigUrl: `data:application/json;base64,${bytes.toString('base64')}` },
    loadIntoRenderer: async ({ capabilities }) => {
      const params = filterParamDefinitionsForCapabilities(null, capabilities);
      const toggles = buildPhysicsToggleItems(capabilities, { ledGlow: 'Glow Pulse' });
      assert.equal(params.some(p => p.id === 'ParamCatEarGlow'), expectedGlow, `${id}: glow parameter`);
      assert.equal(toggles.some(t => t.key === 'ledPulse'), expectedGlow, `${id}: glow toggle`);
    },
  });
  const propIds = Array.isArray(pack.props) ? pack.props.map((p) => p.id) : [];
  return { pack, rig, propIds };
}

const GOLDEN_CHARACTERS = [
  {
    id: 'langcore',
    capabilities: {
      ledGlow: true,
      whaleTail: false,
      headFins: false,
      catEars: true,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: ['ribbon_R', 'strap_R', 'strap_L', 'hip_pouch_ribbon_L'],
    expectedRoles: {
      cat_ear_R: Role.CAT_EAR,
      cat_ear_L: Role.CAT_EAR,
    },
    nonTailPartIds: [],
  },
  {
    id: 'dafeiyu',
    capabilities: {
      ledGlow: false,
      whaleTail: true,
      headFins: true,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: [],
    expectedRoles: {
      whale_tail: Role.WHALE_TAIL,
      head_fin_R: Role.HEAD_FIN,
      head_fin_L: Role.HEAD_FIN,
      prop_iron_basin_hat: Role.PROP_HEAD,
      prop_white_rice_bowl: Role.PROP_HAND,
      prop_begging_basin: Role.PROP_HAND,
      prop_fat_fish_plush: Role.PROP_FLOAT,
      prop_server_busy: Role.PROP_FLOAT,
      prop_deepthink_bubble: Role.PROP_FLOAT,
    },
    nonTailPartIds: [],
  },
  {
    id: 'sori',
    capabilities: {
      ledGlow: false,
      whaleTail: false,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: ['strap_zipper_R', 'strap_zipper_L', 'collar_headphones'],
    expectedRoles: {
      twintail_R: Role.TWINTAIL,
      twintail_L: Role.TWINTAIL,
    },
    nonTailPartIds: ['twintail_R', 'twintail_L'],
  },
  {
    id: 'idunn',
    capabilities: {
      ledGlow: false,
      whaleTail: false,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: ['waist_ribbon'],
    expectedRoles: {
      twintail_R: Role.TWINTAIL,
      twintail_L: Role.TWINTAIL,
    },
    nonTailPartIds: ['twintail_R', 'twintail_L'],
  },
  {
    id: 'moling',
    capabilities: {
      ledGlow: true,
      whaleTail: false,
      headFins: false,
      catEars: true,
      starryEyes: true,
      bust: false,
      head9Axis: false,
    },
    outfitAccessories: ['ribbon_tail', 'ribbon_collar_R', 'ribbon_collar_L'],
    expectedRoles: {
      ribbon_tail: Role.RIBBON,
      cat_ear_R: Role.CAT_EAR,
      cat_ear_L: Role.CAT_EAR,
    },
    nonTailPartIds: ['ribbon_tail'],
  },
  {
    id: 'murasame',
    capabilities: {
      ledGlow: false,
      whaleTail: false,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: ['ribbon_R', 'strap_R', 'strap_L', 'hip_pouch_L', 'ribbon_L'],
    expectedRoles: {
      prop_unit_tag: Role.PROP_FLOAT,
      prop_t_particle_alert: Role.PROP_FLOAT,
      prop_old_photo: Role.PROP_FLOAT,
      prop_paintbrush: Role.PROP_FLOAT,
    },
    nonTailPartIds: [],
  },
  {
    id: 'yukishi',
    capabilities: {
      ledGlow: false,
      whaleTail: false,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: [],
    expectedRoles: {
      prop_sleeping_cat: Role.PROP_FLOAT,
    },
    nonTailPartIds: [],
  },
  {
    id: 'lana',
    capabilities: {
      ledGlow: false,
      whaleTail: false,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: ['waist_ribbon'],
    expectedRoles: {},
    nonTailPartIds: ['jacket_back_tail'],
  },
  {
    id: 'ai-gemini',
    capabilities: {
      ledGlow: false,
      whaleTail: true,
      headFins: false,
      catEars: false,
      starryEyes: true,
      bust: true,
      head9Axis: false,
    },
    outfitAccessories: ['skirt_ribbons'],
    expectedRoles: {
      cat_tail: Role.WHALE_TAIL,
    },
    nonTailPartIds: [],
  },
];

test(
  'bundled character kinematics compatibility golden invariants (roles, capabilities, outfit accessories)',
  async () => {
    let checkedCount = 0;
    for (const spec of GOLDEN_CHARACTERS) {
      if (!existsSync(new URL(`../src/characters/${spec.id}/pack.json`, import.meta.url))) {
        continue;
      }
      checkedCount++;
      const { pack, rig, propIds } = await loadPackAndRig(spec.id, spec.capabilities.ledGlow);
      const partById = new Map(rig.parts.map((p) => [p.id, p]));

      for (const [key, expected] of Object.entries(spec.capabilities)) {
        assert.equal(rig.capabilities[key], expected, `${spec.id}: capabilities.${key} mismatch`);
      }

      const outfitAccessories = resolveOutfitAccessoryIds(rig, propIds, pack.extraOutfitAccessoryIds);
      assert.deepEqual(
        outfitAccessories,
        spec.outfitAccessories,
        `${spec.id}: resolveOutfitAccessoryIds mismatch`
      );

      for (const [partId, expectedRole] of Object.entries(spec.expectedRoles)) {
        const part = partById.get(partId);
        assert.ok(part, `${spec.id}: expected part "${partId}" to exist in rig.json`);
        assert.equal(
          resolveRole(part).role,
          expectedRole,
          `${spec.id}: role mismatch for "${partId}"`
        );
      }

      for (const partId of spec.nonTailPartIds) {
        const part = partById.get(partId);
        assert.ok(part, `${spec.id}: expected non-tail part "${partId}" to exist in rig.json`);
        assert.notEqual(
          resolveRole(part).role,
          Role.WHALE_TAIL,
          `${spec.id}: "${partId}" must never be classified as Role.WHALE_TAIL`
        );
      }
    }
    assert.ok(checkedCount > 0, 'expected at least one golden character pack to be present');
  }
);

test('opting into outfit toggles cannot remove anatomy declared under custom part identifiers', () => {
  const parts = ['whale_tail', 'cat_ear', 'head_fin', 'ribbon'].map((role, i) => ({
    id: `layer_${i}`, group: 'accessory', role, visible: true, bounds: { x: 5, y: 5, w: 10, h: 10 },
  }));
  const rig = { neckPivot: [50, 40], parts };
  assert.deepEqual(resolveOutfitAccessoryIds(rig, [], parts.map(p => p.id)), ['layer_3']);
});
