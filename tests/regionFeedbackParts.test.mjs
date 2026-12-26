import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseRigManifest } from 'banana-live2d-player';
import {
  composePartStates,
  computePartVisibilityPatch,
  initializeRigParts,
  resolveEffectivePartVisibility,
} from '../src/characters/partVisibility.ts';
import { countWornOutfitAccessories, resolveOutfitAccessoryIds } from '../src/characters/outfitAccessories.ts';
import { findHitParts } from '../src/components/regionFeedbackParts.ts';

const rig = parseRigManifest(
  JSON.parse(readFileSync(new URL('../public/model/rig.json', import.meta.url), 'utf8')),
  'langcore'
);

test('a forehead note only includes layers visible when the user drew the box', () => {
  const { initialParts } = initializeRigParts(rig.parts);
  const box = { x: 341, y: 105, w: 172, h: 139 };
  const capture = () => findHitParts(rig.parts, initialParts, box);
  const includesBangs = hits => hits.some(hit => hit.part.id === 'hair_bangs');

  const first = capture();
  assert.ok(includesBangs(first));
  initialParts.hair_bangs.visible = false;
  const hidden = capture();
  assert.ok(!includesBangs(hidden));
  assert.ok(hidden.some(hit => hit.part.id === 'face_base'));
  initialParts.hair_bangs.visible = true;
  initialParts.hair_bangs.opacity = 0;
  assert.ok(!includesBangs(capture()));
  initialParts.hair_bangs.opacity = 0.5;
  assert.ok(includesBangs(capture()));
  assert.ok(includesBangs(first));
  assert.ok(!includesBangs(hidden));
});

test('the outfit count and feedback candidates follow an expression and the subsequent manual edit', () => {
  const { initialParts, initialDefaults } = initializeRigParts(rig.parts);
  const ids = resolveOutfitAccessoryIds(rig);
  const ribbon = rig.parts.find(part => part.id === 'ribbon_R');
  assert.ok(ids.includes(ribbon.id));
  const expressionVisibility = Object.fromEntries(ids.map(id => [id, false]));
  const display = (base, overrides) => composePartStates(base, resolveEffectivePartVisibility({
    rigDefaults: initialDefaults,
    baseVisibility: Object.fromEntries(Object.entries(base).map(([id, state]) => [id, state.visible])),
    expressionVisibility,
    exprPartOverrides: overrides,
  }));
  const before = display(initialParts, {});
  assert.equal(countWornOutfitAccessories(ids, before), 0);
  const captured = findHitParts(rig.parts, before, ribbon.bounds);
  const { nextBase, nextOverrides } = computePartVisibilityPatch({
    partStates: initialParts,
    entries: { [ribbon.id]: true },
    exprPartOverrides: {},
    expressionVisibility,
  });
  const after = display(nextBase, nextOverrides);
  assert.equal(countWornOutfitAccessories(ids, after), 1);
  const current = findHitParts(rig.parts, after, ribbon.bounds);
  assert.equal(current.find(hit => hit.part.id === ribbon.id)?.boxShare, 1);
  assert.ok(!captured.some(hit => hit.part.id === ribbon.id));
});
