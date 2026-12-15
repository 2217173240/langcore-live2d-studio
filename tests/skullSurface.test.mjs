import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HAIR_ATTEN_END_ABS_U,
  HAIR_ATTEN_END_V,
  HAIR_GRID_MAX_ABS_U,
  HAIR_GRID_MAX_V,
  SkullSurface,
} from '../src/engine/skullSurface.ts';
import { HAIR_KEYFORMS, hairKeyformOffset } from '../src/engine/hairKeyforms.ts';
import { PartRole } from '../src/engine/partRole.ts';

function makeManifest(overrides = {}) {
  return {
    eyeLCenter: [550, 400],
    eyeRCenter: [450, 400],
    mouthCenter: [500, 460],
    ...overrides,
  };
}

function makeSyntheticFaceAlpha(w = 64, h = 64) {
  const data = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) {
    const ny = (j / (h - 1)) * 2 - 1;
    const halfW = 0.85 * Math.sqrt(Math.max(0, 1 - ny * ny * 0.85));
    for (let i = 0; i < w; i++) {
      const nx = (i / (w - 1)) * 2 - 1;
      data[j * w + i] = Math.abs(nx) <= halfW ? 255 : 0;
    }
  }
  return { w, h, data };
}

test('edgesAtInto matches edgesAt with zero drift across clamped, interior, and packed offsets', () => {
  const skull = new SkullSurface();
  const manifest = makeManifest();
  const span = 100;
  skull.prepare(manifest, span, 0, 0);

  const profile = skull.buildProfile(makeSyntheticFaceAlpha(), { x: 400, y: 300, w: 200, h: 240 });
  assert.ok(profile, 'expected synthetic alpha map to yield a valid FaceProfile');
  skull.profile = profile;

  const sampleVs = [
    profile.top - 0.5,
    profile.top,
    profile.top + (profile.bot - profile.top) * 0.23,
    profile.top + (profile.bot - profile.top) * 0.5,
    profile.top + (profile.bot - profile.top) * 0.87,
    profile.bot,
    profile.bot + 0.5,
  ];

  const singleBuf = new Float32Array(2);
  const packedBuf = new Float32Array(sampleVs.length * 2);

  for (let idx = 0; idx < sampleVs.length; idx++) {
    const v = sampleVs[idx];
    const [el, er] = skull.edgesAt(v);
    skull.edgesAtInto(v, singleBuf);
    skull.edgesAtInto(v, packedBuf, idx * 2);

    assert.equal(singleBuf[0], el, `left edge mismatch at v=${v}`);
    assert.equal(singleBuf[1], er, `right edge mismatch at v=${v}`);
    assert.equal(packedBuf[idx * 2], el, `packed left edge mismatch at idx=${idx}`);
    assert.equal(packedBuf[idx * 2 + 1], er, `packed right edge mismatch at idx=${idx}`);
    assert.ok(er > el, `expected right edge > left edge at v=${v}`);
  }
});

test('short-hair back and side coordinates (|u| <= 2.4, v <= 1.6) stay 100% bit-identical to hairKeyformOffset baseline', () => {
  const skull = new SkullSurface();
  const manifest = makeManifest();
  const span = 100;
  const cx = 500;
  const cy = 400;
  const yaw = 0.8;
  const pitch = -0.45;
  skull.prepare(manifest, span, yaw, pitch);
  skull.neckU = 0.028;
  skull.neckV = -0.015;

  const cases = [
    { role: PartRole.BACK_HAIR_WARP, kind: 'back' },
    { role: PartRole.HAIR_BACK_STRAND, kind: 'back' },
    { role: PartRole.HAIR_SIDE, kind: 'side' },
  ];

  const coords = [
    [0, 0],
    [-1.2, 0.8],
    [1.6, -1.2],
    [HAIR_GRID_MAX_ABS_U, HAIR_GRID_MAX_V],
    [-HAIR_GRID_MAX_ABS_U, HAIR_GRID_MAX_V],
    [0, -2.4],
  ];

  const expected = { du: 0, dv: 0 };
  for (const { role, kind } of cases) {
    for (const [u, v] of coords) {
      const px = cx + u * span;
      const py = cy + v * span;
      skull.project(px, py, role, false);

      hairKeyformOffset(HAIR_KEYFORMS[kind], u, v, yaw, pitch, expected, false);
      const expectedX = px + (expected.du - skull.neckU) * span;
      const expectedY = py + (expected.dv - skull.neckV) * span;

      assert.equal(skull.x, expectedX, `bit-identical X failed for ${kind} at u=${u}, v=${v}`);
      assert.equal(skull.y, expectedY, `bit-identical Y failed for ${kind} at u=${u}, v=${v}`);
    }
  }
});

test('long-hair back and side points smoothly attenuate beyond the short-hair grid instead of hard-clamping', () => {
  const skull = new SkullSurface();
  const manifest = makeManifest();
  const span = 100;
  const cx = 500;
  const cy = 400;
  const yaw = 0.9;
  const pitch = -0.35;
  skull.prepare(manifest, span, yaw, pitch);
  skull.neckU = 0.03;
  skull.neckV = -0.01;

  for (const role of [PartRole.BACK_HAIR_WARP, PartRole.HAIR_SIDE]) {
    // Boundary baseline at v = 1.6
    const baseY = cy + HAIR_GRID_MAX_V * span;
    skull.project(cx, baseY, role, false);
    const baseDisp = Math.hypot(skull.x - cx, skull.y - baseY);
    assert.ok(baseDisp > 5, `expected non-trivial displacement at grid boundary for role=${role}`);

    // Mid-band at v = 2.6 should be cleanly attenuated to ~50% of boundary displacement
    const midV = (HAIR_GRID_MAX_V + HAIR_ATTEN_END_V) * 0.5;
    const midY = cy + midV * span;
    skull.project(cx, midY, role, false);
    const midDisp = Math.hypot(skull.x - cx, skull.y - midY);
    assert.ok(
      Math.abs(midDisp - baseDisp * 0.5) < 1e-6,
      `expected 50% smoothstep attenuation at midpoint v=${midV}, got ${midDisp} vs ${baseDisp * 0.5}`
    );

    // Deep long-hair point below chin (v > 3.6) must reach zero residual displacement
    const farY = cy + (HAIR_ATTEN_END_V + 0.5) * span;
    skull.project(cx, farY, role, false);
    assert.equal(skull.x, cx, `expected zero X displacement at v=${HAIR_ATTEN_END_V + 0.5}`);
    assert.equal(skull.y, farY, `expected zero Y displacement at v=${HAIR_ATTEN_END_V + 0.5}`);

    // Wide lateral point (|u| > 4.2) must also smoothly reach zero residual displacement
    const farX = cx + (HAIR_ATTEN_END_ABS_U + 0.4) * span;
    skull.project(farX, cy, role, false);
    assert.equal(skull.x, farX, `expected zero X displacement at |u|=${HAIR_ATTEN_END_ABS_U + 0.4}`);
    assert.equal(skull.y, cy, `expected zero Y displacement at |u|=${HAIR_ATTEN_END_ABS_U + 0.4}`);
  }
});
