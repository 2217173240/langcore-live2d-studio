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

test('long hair leaves the keyform grid without a crease: offset and its slope along v stay continuous at the edge', () => {
  const skull = new SkullSurface();
  const span = 100;
  const cx = 500;
  const cy = 400;
  const h = 1e-3;
  const offsetAt = (role, u, v) => {
    skull.project(cx + u * span, cy + v * span, role, false);
    return [(skull.x - cx) / span - u, (skull.y - cy) / span - v];
  };
  let worst = 0;
  for (const yaw of [-1, 1]) {
    for (const pitch of [-0.5, 0, 0.5]) {
      skull.prepare(makeManifest(), span, yaw, pitch);
      skull.neckU = 0.03;
      skull.neckV = -0.01;
      for (const role of [PartRole.BACK_HAIR_WARP, PartRole.HAIR_SIDE]) {
        for (const u of [-2, -1.2, 0, 0.8, 2]) {
          const v = HAIR_GRID_MAX_V;
          const l2 = offsetAt(role, u, v - 2 * h), l1 = offsetAt(role, u, v - h);
          const r1 = offsetAt(role, u, v + h), r2 = offsetAt(role, u, v + 2 * h);
          for (const c of [0, 1]) {
            const left = (l1[c] - l2[c]) / h, right = (r2[c] - r1[c]) / h;
            assert.ok(Math.abs(r1[c] - l1[c]) < 4 * h, `offset jumps at the edge: yaw=${yaw} u=${u}`);
            worst = Math.max(worst, Math.abs(right - left));
          }
        }
      }
    }
  }
  // A crease would jump by the slope of the edge row, up to ~0.36 spans per span on the reference keyforms.
  assert.ok(worst < 0.01, `slope along v jumps by ${worst} spans per span at the grid edge`);
});

test('inside the keyform grid long-hair falloff leaves back and side hair bit-identical to the keyforms', () => {
  const skull = new SkullSurface();
  const span = 100;
  const cx = 500;
  const cy = 400;
  const expected = { du: 0, dv: 0 };
  for (const yaw of [-1, 0.6]) {
    skull.prepare(makeManifest(), span, yaw, 0.3);
    skull.neckU = 0.02;
    skull.neckV = 0.01;
    for (const [role, kind] of [[PartRole.BACK_HAIR_WARP, 'back'], [PartRole.HAIR_SIDE, 'side']]) {
      // Eighths keep the canvas round trip exact.
      for (let v = -2.375; v < HAIR_GRID_MAX_V; v += 0.125) {
        for (const u of [-2.25, -0.75, 0.5, 1.875]) {
          const px = cx + u * span;
          const py = cy + v * span;
          skull.project(px, py, role, false);
          hairKeyformOffset(HAIR_KEYFORMS[kind], u, v, yaw, 0.3, expected, false);
          assert.equal(skull.x, px + (expected.du - skull.neckU) * span, `${kind} x at u=${u}, v=${v}`);
          assert.equal(skull.y, py + (expected.dv - skull.neckV) * span, `${kind} y at u=${u}, v=${v}`);
        }
      }
    }
  }
});
