import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const pet = read('src/PetApp.tsx');
const loop = read('src/hooks/useMainStageRenderLoop.ts');
const app = read('src/App.tsx');

test('Agent onProps drops the temporary auto expression before resolving parts', () => {
  const body = pet.slice(pet.indexOf('onProps: (propsPatch)'), pet.indexOf('onCharacter:'));
  assert.match(body, /autoActiveExpressionIdRef\.current = null/);
  assert.match(body, /resolveExpressionPreset\(activeExpressionIdRef\.current, pack\)/);
});

test('Studio pose sync interrupts an active auto expression even for the same expression', () => {
  assert.match(pet, /autoActiveExpressionIdRef\.current !== null && Boolean\(state\.manualParams\)/);
});

test('pet frame pauses auto expressions for webcam and Agent, and overlays after the manual pose', () => {
  assert.match(pet, /trackerRef\.current\.isRunning\(\) \|\| Boolean\(agentDriverRef\.current\?\.isActive\(\)\)/);
  const manualAt = pet.indexOf('Object.assign(working, manualParamsRef.current);');
  const overlayAt = pet.indexOf('applyPetAutoExpressionOverlay(', manualAt);
  assert.ok(manualAt > 0 && overlayAt > manualAt);
});

test('mini stage overlay renders on a copy so OBS, exports and UI keep the real final params', () => {
  assert.match(loop, /miniParams = opts\.onAutoExpressionFrame\(finalParams/);
  assert.match(loop, /miniStageRenderRef\.current\?\.\(miniParams\)/);
  assert.match(app, /Object\.assign\(miniStageAutoShownRef\.current, finalParams\)/);
  assert.match(app, /return shown;/);
});

test('mini stage resets the chain on open/close and on character switch', () => {
  assert.match(app, /\}, \[activePack\.id\]\);/);
  assert.match(app, /\}, \[miniStageOpen\]\);/);
});
test('mini stage yields to tracking, Agent and plugin motion, and reconciles live channels', () => {
  assert.match(app, /paused \|\| activePluginMotionRef\.current !== null/);
  assert.match(app, /if \(ownedElsewhere\) \{\s*clearPetAutoExpressionOverlay\(miniStageAutoOverlayRef\.current\);\s*return finalParams;/);
  assert.match(app, /reconcilePetAutoExpressionWithLive\(/);
  assert.match(loop, /onAutoExpressionFrame\(finalParams, working,/);
});