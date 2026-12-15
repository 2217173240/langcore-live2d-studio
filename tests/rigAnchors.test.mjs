import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BustMode,
  buildAxisBreaks,
  classifyBustMode,
  computeUnifiedAnchors,
  hashIdToPhase,
  refineAxisBreaks,
} from '../src/engine/rigAnchors.ts';
import { PartRole } from '../src/engine/partRole.ts';

function makeManifest(overrides = {}) {
  return {
    canvasWidth: 1000,
    canvasHeight: 1600,
    headPivot: [500, 420],
    neckPivot: [500, 500],
    eyeLCenter: [560, 380],
    eyeRCenter: [440, 380],
    ...overrides,
  };
}

function makePart(id, role, bounds, overrides = {}) {
  return {
    role,
    sideSign: 0,
    isSkirtRibbon: false,
    rootX: bounds.x + bounds.w * 0.5,
    rootY: bounds.y,
    meta: {
      id,
      visible: true,
      bounds,
    },
    ...overrides,
  };
}

function toPartMap(parts) {
  return new Map(parts.map((p) => [p.meta.id, p]));
}

test('computeUnifiedAnchors distinguishes single-side tails from bilateral wide tails and filters hidden tail segments', () => {
  const manifest = makeManifest();

  // Single-side tail extending to the right and downward from root (500, 900)
  const singleTail = [
    makePart('tail_base', PartRole.TAIL, { x: 495, y: 900, w: 60, h: 120 }, { rootX: 500, rootY: 900 }),
    makePart('tail_tip', PartRole.TAIL, { x: 540, y: 1000, w: 120, h: 150 }, { rootX: 550, rootY: 1000 }),
    // Hidden alternate tail on the far left must NOT corrupt visible spine metrics
    makePart(
      'tail_alt_hidden',
      PartRole.TAIL,
      { x: 100, y: 900, w: 300, h: 200 },
      { rootX: 500, rootY: 900, meta: { id: 'tail_alt_hidden', visible: false, bounds: { x: 100, y: 900, w: 300, h: 200 } } }
    ),
  ];

  const singleAnchors = computeUnifiedAnchors(manifest, singleTail, toPartMap(singleTail));
  assert.equal(singleAnchors.tailSpine.bilateral, false);
  assert.equal(singleAnchors.tailSpine.rootX, 500);
  assert.equal(singleAnchors.tailSpine.rootY, 900);
  assert.ok(singleAnchors.tailSpine.dirX > 0, 'single-side right tail should point toward +X');
  assert.ok(singleAnchors.tailSpine.dirY > 0, 'hanging tail should point downward (+Y)');
  assert.ok(singleAnchors.tailSpine.perpX > 0, 'perpendicular polarity must align with +X for downward tail');

  // Bilateral wide tail spanning symmetrically across rootX = 500
  const bilateralTail = [
    makePart('tail_base', PartRole.TAIL, { x: 450, y: 900, w: 100, h: 80 }, { rootX: 500, rootY: 900 }),
    makePart('tail_fluke_L', PartRole.TAIL, { x: 520, y: 960, w: 200, h: 180 }, { rootX: 520, rootY: 960 }),
    makePart('tail_fluke_R', PartRole.TAIL, { x: 280, y: 960, w: 200, h: 180 }, { rootX: 480, rootY: 960 }),
  ];

  const bilateralAnchors = computeUnifiedAnchors(manifest, bilateralTail, toPartMap(bilateralTail));
  assert.equal(bilateralAnchors.tailSpine.bilateral, true);
  assert.ok(bilateralAnchors.tailSpine.maxProj >= 240, `expected maxProj >= 240, got ${bilateralAnchors.tailSpine.maxProj}`);
  assert.ok(bilateralAnchors.tailSpine.maxRadius >= 240, `expected maxRadius >= 240, got ${bilateralAnchors.tailSpine.maxRadius}`);

  // When all tail parts are hidden, fall back to all tail parts rather than collapsing to defaults
  const allHiddenTail = [
    makePart(
      'tail',
      PartRole.TAIL,
      { x: 520, y: 920, w: 160, h: 200 },
      { rootX: 520, rootY: 920, meta: { id: 'tail', visible: false, bounds: { x: 520, y: 920, w: 160, h: 200 } } }
    ),
  ];
  const hiddenAnchors = computeUnifiedAnchors(manifest, allHiddenTail, toPartMap(allHiddenTail));
  assert.equal(hiddenAnchors.tailSpine.rootX, 520);
  assert.equal(hiddenAnchors.tailSpine.rootY, 920);
});

test('computeUnifiedAnchors computes unified HEAD_FIN spans/scales and skirt bounds excluding ribbons', () => {
  const manifest = makeManifest();
  const parts = [
    makePart(
      'head_fin_L',
      PartRole.HEAD_FIN,
      { x: 580, y: 240, w: 80, h: 90 },
      { sideSign: 1, rootX: 580, rootY: 330, meta: { id: 'head_fin_L', visible: true, bounds: { x: 580, y: 240, w: 80, h: 90 }, physicsScale: 1.35 } }
    ),
    makePart(
      'head_fin_L_tip',
      PartRole.HEAD_FIN,
      { x: 640, y: 170, w: 90, h: 90 },
      { sideSign: 1, rootX: 640, rootY: 260 }
    ),
    makePart(
      'head_fin_R',
      PartRole.HEAD_FIN,
      { x: 340, y: 250, w: 80, h: 80 },
      { sideSign: -1, rootX: 420, rootY: 330, meta: { id: 'head_fin_R', visible: true, bounds: { x: 340, y: 250, w: 80, h: 80 }, physicsScale: 0.85 } }
    ),
    makePart('skirt_pleated', PartRole.SKIRT_PLEATED, { x: 380, y: 800, w: 240, h: 220 }),
    makePart('skirt_train_back', PartRole.CLOTH_SWAY, { x: 300, y: 780, w: 400, h: 420 }),
    makePart('skirt_ribbon_L', PartRole.CLOTH_SWAY, { x: 100, y: 600, w: 50, h: 150 }, { isSkirtRibbon: true }),
  ];

  const anchors = computeUnifiedAnchors(manifest, parts, toPartMap(parts));

  assert.equal(anchors.hasHeadFinL, true);
  assert.equal(anchors.headFinLPScale, 1.35);
  // Multi-part fin L tip reaches (730, 170) from root (580, 330): hypot(150, 160) ~ 219.3
  const expectedSpanL = Math.hypot(730 - 580, 330 - 170);
  assert.ok(
    Math.abs(anchors.headFinLSpan - expectedSpanL) < 1e-6,
    `expected unified headFinLSpan=${expectedSpanL}, got ${anchors.headFinLSpan}`
  );

  assert.equal(anchors.hasHeadFinR, true);
  assert.equal(anchors.headFinRPScale, 0.85);
  const expectedSpanR = Math.hypot(340 - 420, 330 - 250);
  assert.ok(
    Math.abs(anchors.headFinRSpan - expectedSpanR) < 1e-6,
    `expected unified headFinRSpan=${expectedSpanR}, got ${anchors.headFinRSpan}`
  );

  // Unified skirt bounds merge skirt_pleated + skirt_train_back while ignoring skirt_ribbon_L
  assert.equal(anchors.hasSkirtBounds, true);
  assert.equal(anchors.skirtX, 300);
  assert.equal(anchors.skirtY, 780);
  assert.equal(anchors.skirtW, 400);
  assert.equal(anchors.skirtH, 420);
});

test('hashIdToPhase unifies upper/lower/tip hair segment suffixes into one seamless phase in [-1, 1)', () => {
  const base = hashIdToPhase('hair_back_strand_3');
  assert.ok(base >= -1 && base < 1, `expected phase in [-1, 1), got ${base}`);
  assert.equal(hashIdToPhase('hair_back_strand_3_upper'), base);
  assert.equal(hashIdToPhase('hair_back_strand_3_lower'), base);
  assert.equal(hashIdToPhase('hair_back_strand_3_tip_upper'), base);
  assert.equal(hashIdToPhase('hair_back_strand_3_tip_lower'), base);

  const other = hashIdToPhase('hair_back_strand_4');
  assert.ok(other >= -1 && other < 1);
  assert.notEqual(other, base);
});

test('classifyBustMode and axis break helpers stay pure and preserve endpoints', () => {
  const bust = { left: [470, 620], right: [530, 620], radius: [45, 45], amount: 1 };
  const chestBounds = { x: 400, y: 550, w: 200, h: 180 };
  const farBounds = { x: 100, y: 100, w: 50, h: 50 };

  assert.equal(classifyBustMode(PartRole.BODY_INNER, { id: 'body_inner', group: 'body', bounds: chestBounds }, bust), BustMode.SOFT);
  assert.equal(classifyBustMode(PartRole.CHEST_ACCESSORY, { id: 'chest_brooch', group: 'accessory', bounds: chestBounds }, bust), BustMode.RIGID);
  assert.equal(classifyBustMode(PartRole.CHEST_ACCESSORY, { id: 'bodice_lace', group: 'accessory', bounds: chestBounds }, bust), BustMode.SOFT);
  assert.equal(classifyBustMode(PartRole.BODY_INNER, { id: 'body_inner', group: 'body', bounds: farBounds }, bust), BustMode.NONE);

  const breaks = buildAxisBreaks(500, 200, 4, 575, 625, 10);
  assert.equal(breaks[0], 0);
  assert.equal(breaks[breaks.length - 1], 1);
  assert.ok(breaks.length > 5, 'expected chest band to be subdivided');

  const refined = refineAxisBreaks(breaks, 500, 200, 500, 520, 5);
  assert.equal(refined[0], 0);
  assert.equal(refined[refined.length - 1], 1);
  assert.ok(refined.length > breaks.length, 'expected collar band refinement to add breaks');
});
