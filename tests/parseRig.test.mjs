import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRigManifest, resolveRigBust } from '../src/characters/parseRig.ts';

function minimalRig(extra = {}) {
  return {
    schema: 2,
    modelName: 'Bust Test Rig',
    version: '1.0.0',
    canvasWidth: 864,
    canvasHeight: 1152,
    headPivot: [432, 340],
    neckPivot: [432, 376],
    eyeLCenter: [480, 272],
    eyeRCenter: [384, 272],
    mouthCenter: [432, 326],
    parts: [
      {
        id: 'body_inner',
        name: 'Body',
        group: 'body',
        zIndex: 1,
        pivot: [432, 560],
        meshCols: 8,
        meshRows: 8,
        src: './parts/body_inner.png',
        bounds: { x: 300, y: 380, w: 264, h: 420 },
        visible: true,
        opacity: 1,
      },
    ],
    ...extra,
  };
}

test('omitting bust keeps bust off (null) instead of estimating from face landmarks', () => {
  const omitted = parseRigManifest(minimalRig(), 'bust-test');
  assert.equal(omitted.bust, null);
  assert.equal(omitted.capabilities.bust, false);

  const disabledFalse = parseRigManifest(minimalRig({ bust: false }), 'bust-test');
  assert.equal(disabledFalse.bust, null);
  assert.equal(disabledFalse.capabilities.bust, false);
  assert.equal(disabledFalse.contentHash, omitted.contentHash);

  const disabledNull = parseRigManifest(minimalRig({ bust: null }), 'bust-test');
  assert.equal(disabledNull.bust, null);
  assert.equal(disabledNull.capabilities.bust, false);
  assert.equal(disabledNull.contentHash, omitted.contentHash);
});

test('explicit bust config parses schema-2 pixel coords, schema-1 normalized coords, and validates errors', () => {
  const explicit = parseRigManifest(
    minimalRig({
      bust: { left: [490, 485], right: [374, 485], radius: [58, 53], amount: 0.6 },
    }),
    'bust-test'
  );
  assert.deepEqual(explicit.bust, {
    left: [490, 485],
    right: [374, 485],
    radius: [58, 53],
    amount: 0.6,
    explicit: true,
  });
  assert.equal(explicit.capabilities.bust, true);

  const omitted = parseRigManifest(minimalRig(), 'bust-test');
  assert.notEqual(explicit.contentHash, omitted.contentHash);

  const zeroAmount = parseRigManifest(
    minimalRig({
      bust: { left: [490, 485], right: [374, 485], radius: [58, 53], amount: 0 },
    }),
    'bust-test'
  );
  assert.equal(zeroAmount.bust?.amount, 0);
  assert.equal(zeroAmount.capabilities.bust, false);

  const normSchema1 = resolveRigBust(
    { left: [0.55, 0.45], right: [0.45, 0.45], radius: [0.08, 0.06] },
    1,
    1000,
    1000
  );
  assert.deepEqual(normSchema1, {
    left: [550, 450],
    right: [450, 450],
    radius: [80, 60],
    amount: 1,
    explicit: true,
  });

  for (const bad of ['yes', 1, [], true]) {
    assert.throws(() => parseRigManifest(minimalRig({ bust: bad }), 'bust-test'), /Invalid "bust"/);
  }
});
