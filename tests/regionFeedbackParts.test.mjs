import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseRigManifest } from 'banana-live2d-player';
import { initializeRigParts } from '../src/characters/partVisibility.ts';
import { findHitParts } from '../src/components/regionFeedbackParts.ts';

test('a forehead note only includes layers visible when the user drew the box', () => {
  const rig = parseRigManifest(
    JSON.parse(readFileSync(new URL('../public/model/rig.json', import.meta.url), 'utf8')),
    'langcore'
  );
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
