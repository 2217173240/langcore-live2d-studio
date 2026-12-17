import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';
import { SkullSurface } from '../src/engine/skullSurface.ts';
import { PartRole } from '../src/engine/partRole.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { parseRigManifest } from '../src/characters/parseRig.ts';

function mkPart(id, extra = {}) {
  return {
    id,
    name: id,
    nameZh: id,
    group: 'accessory',
    zIndex: 10,
    pivot: [100, 80],
    meshCols: 4,
    meshRows: 4,
    src: `./p/${id}.png`,
    bounds: { x: 60, y: 50, w: 80, h: 60 },
    visible: true,
    opacity: 1,
    ...extra,
  };
}

function mkRig(parts) {
  return {
    schema: 2,
    modelName: 'Part Depth Test',
    version: '1.0.0',
    canvasWidth: 200,
    canvasHeight: 300,
    headPivot: [100, 100],
    neckPivot: [100, 140],
    eyeLCenter: [130, 80],
    eyeRCenter: [70, 80],
    mouthCenter: [100, 120],
    bust: false,
    parts,
  };
}

test('parseRigManifest validates depth in [-1, 1.5] and reflects it in contentHash', () => {
  const base = parseRigManifest(mkRig([mkPart('prop_a')]), 'pack');
  const dNeg = parseRigManifest(mkRig([mkPart('prop_a', { depth: -1 })]), 'pack');
  const dZero = parseRigManifest(mkRig([mkPart('prop_a', { depth: 0 })]), 'pack');
  const dPos = parseRigManifest(mkRig([mkPart('prop_a', { depth: 1.5 })]), 'pack');

  assert.equal(base.parts[0].depth, undefined);
  assert.equal(dNeg.parts[0].depth, -1);
  assert.equal(dZero.parts[0].depth, 0);
  assert.equal(dPos.parts[0].depth, 1.5);
  assert.notEqual(base.contentHash, dZero.contentHash);
  assert.notEqual(dNeg.contentHash, dPos.contentHash);

  for (const bad of [-1.01, 1.51, NaN, Infinity, -Infinity, '0.5', null]) {
    assert.throws(
      () => parseRigManifest(mkRig([mkPart('prop_a', { depth: bad })]), 'pack'),
      /Invalid depth/i
    );
  }
});

test('SkullSurface depthOverride is bit-identical when NaN, reverses sign between negative and positive depth, and bypasses headwear keyforms', () => {
  const skull = new SkullSurface();
  const manifest = {
    eyeLCenter: [130, 80],
    eyeRCenter: [70, 80],
    mouthCenter: [100, 120],
  };
  skull.prepare(manifest, 60, 0.85, 0);
  skull.pivotU = 0.075 * 0.85;

  // Bit-identical when omitted vs NaN
  skull.project(100, 80, PartRole.PROP_HEAD, false);
  const baseX = skull.x;
  const baseY = skull.y;
  skull.project(100, 80, PartRole.PROP_HEAD, false, NaN);
  assert.equal(skull.x, baseX);
  assert.equal(skull.y, baseY);

  // Positive depth (+0.84) moves toward +X on positive yaw, negative depth (-0.3) moves toward -X
  skull.project(100, 80, PartRole.PROP_HEAD, false, 0.84);
  const dxPos = skull.x - 100;
  skull.project(100, 80, PartRole.PROP_HEAD, false, -0.3);
  const dxNeg = skull.x - 100;
  assert.ok(dxPos > 10, `expected strong +X shift for depth +0.84, got ${dxPos}`);
  assert.ok(dxNeg < -2, `expected -X shift for depth -0.3, got ${dxNeg}`);
  assert.ok(dxPos > dxNeg);

  // Explicit depth bypasses hairKindOf('headwear') and face/ear silhouette contour reshaping
  const alphaData = new Uint8Array(32 * 32).fill(255);
  skull.prepare(manifest, 60, 0, 0);
  skull.profile = skull.buildProfile({ w: 32, h: 32, data: alphaData }, { x: 50, y: 40, w: 100, h: 100 });
  skull.prepare(manifest, 60, 0.85, 0);
  skull.project(100, 80, PartRole.EAR, false, -0.3);
  const earWithProfileX = skull.x;
  skull.profile = null;
  skull.project(100, 80, PartRole.EAR, false, -0.3);
  assert.equal(earWithProfileX, skull.x);
});

test('Live2DWebGLRenderer applies part.meta.depth in both legacy parallax and SkullSurface modes and resets on throw', async (t) => {
  const vite = await createServer({
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  const { Live2DWebGLRenderer } = await vite
    .ssrLoadModule('/src/engine/webglRenderer.ts')
    .finally(() => vite.close());

  const anchors = {
    headBase0X: 100, headBase0Y: 80, neckBase0X: 100, neckBase0Y: 140,
    tailSpine: {}, hairRoots: [], eyeGazeScaleX: 1, eyeGazeScaleY: 1,
  };
  const params = { ...createDefaultParams(), ParamAngleX: 25 };

  const makeRenderer = (skullActive) => {
    const gl = new Proxy(
      { getShaderParameter: () => true, getProgramParameter: () => true, getExtension: () => null, isContextLost: () => false },
      { get: (target, key) => (key in target ? target[key] : () => ({})) }
    );
    const renderer = new Live2DWebGLRenderer({ getContext: () => gl, addEventListener() {}, ownerDocument: {} });
    renderer.manifest = {
      canvasWidth: 200, canvasHeight: 300, parts: [], faceTurn: skullActive ? {} : undefined,
      eyeLCenter: [130, 80], eyeRCenter: [70, 80], mouthCenter: [100, 120],
    };
    renderer.prepareFrameKinematics(params, renderer.manifest, anchors, 0, false);
    assert.equal(renderer.skull.active, skullActive);
    return renderer;
  };

  const makeBoxPart = (depth) => {
    const base = new Float32Array([100, 80]);
    return {
      role: PartRole.FALLBACK_HEAD,
      sideSign: 0,
      hashPhase: 0,
      rootX: 100,
      rootY: 80,
      gripMode: null,
      meta: { id: 'probe', opacity: 1, bounds: { x: 90, y: 70, w: 20, h: 20 }, ...(depth !== undefined ? { depth } : {}) },
      basePositions: base,
      deformedPositions: new Float32Array(2),
      uvs: new Float32Array([0.5, 0.5]),
    };
  };

  for (const skullActive of [false, true]) {
    const renderer = makeRenderer(skullActive);
    const front = makeBoxPart(0.84);
    const mid = makeBoxPart(0);
    const back = makeBoxPart(-0.3);
    renderer.deformPart(front, params, anchors);
    renderer.deformPart(mid, params, anchors);
    renderer.deformPart(back, params, anchors);
    const relFront = front.deformedPositions[0] - mid.deformedPositions[0];
    const relBack = back.deformedPositions[0] - mid.deformedPositions[0];
    assert.ok(relFront > 5, `skull=${skullActive}: expected positive parallax vs depth=0 for +0.84, got ${relFront}`);
    assert.ok(relBack < -2, `skull=${skullActive}: expected negative parallax vs depth=0 for -0.3, got ${relBack}`);
  }

  // Exception safety: depth override must not leak into subsequent parts
  const renderer = makeRenderer(true);
  const plainExpected = makeBoxPart(undefined);
  renderer.deformPart(plainExpected, params, anchors);
  const projMock = t.mock.method(renderer.skull, 'project', () => {
    throw new Error('boom');
  });
  assert.throws(() => renderer.deformPart(makeBoxPart(-0.8), params, anchors), /boom/);
  projMock.mock.restore();
  const plainAfter = makeBoxPart(undefined);
  renderer.deformPart(plainAfter, params, anchors);
  assert.deepEqual(plainAfter.deformedPositions, plainExpected.deformedPositions);
});
