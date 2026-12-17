import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { createDefaultParams } from '../src/types/live2d.ts';
import { PartRole } from '../src/engine/partRole.ts';
import { TURN_NEAR, TURN_ROWS, turnShift } from '../src/engine/skullSurface.ts';

const vite = await createServer({
  configFile: false,
  logLevel: 'silent',
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const { Live2DWebGLRenderer } = await vite.ssrLoadModule('/src/engine/webglRenderer.ts')
  .finally(() => vite.close());

const anchors = {
  headBase0X: 100, headBase0Y: 80, neckBase0X: 100, neckBase0Y: 140,
  tailSpine: {}, hairRoots: [], eyeGazeScaleX: 1, eyeGazeScaleY: 1,
};

// Let the renderer initialize its own buffers and frame state. Only stub the GPU.
function makeRenderer(params, skull) {
  const gl = new Proxy(
    { getShaderParameter: () => true, getProgramParameter: () => true, getExtension: () => null, isContextLost: () => false },
    { get: (target, key) => (key in target ? target[key] : () => ({})) }
  );
  const renderer = new Live2DWebGLRenderer({ getContext: () => gl, addEventListener() {}, ownerDocument: {} });
  renderer.manifest = {
    canvasWidth: 200, canvasHeight: 300, parts: [], faceTurn: skull ? {} : undefined,
    eyeLCenter: [140, 80], eyeRCenter: [60, 80], mouthCenter: [100, 130],
  };
  renderer.prepareFrameKinematics(params, renderer.manifest, anchors, 4.25, false);
  assert.equal(renderer.skull.active, skull);
  return renderer;
}

const sampleMeta = { id: 'sample', opacity: 1, bounds: { x: 40, y: 60, w: 80, h: 40 } };

// A 3x3 mesh over an 80x40 box, so u spans both wings of a centered bow.
function makePart(role, extra = {}) {
  const base = [];
  const uvs = [];
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3; i++) {
      base.push(40 + 40 * i, 60 + 20 * j);
      uvs.push(i / 2, j / 2);
    }
  }
  return {
    role, sideSign: 1, hashPhase: 0.5, rootX: 80, rootY: 60,
    meta: { ...sampleMeta },
    basePositions: new Float32Array(base),
    deformedPositions: new Float32Array(base.length),
    uvs: new Float32Array(uvs),
    ...extra,
  };
}

const posed = () => ({
  ...createDefaultParams(), ParamAngleX: 12, ParamAngleY: -6, ParamAngleZ: 5, ParamBodyAngleZ: 7, ParamBreath: 0.6,
  ParamRibbonSway: 0.3, ParamSkirtSway: -0.2, ParamCatEarBounce: 0.45, ParamEyeLSmile: 0.3, ParamEyeRSmile: 0.1,
  ParamBrowLAngle: 0.7, ParamBrowRAngle: -0.44,
});

const close = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected) <= 1e-12 * Math.max(1, Math.abs(expected)), `${label}: got ${actual}, expected ${expected}`);

test('part-constant rotations keep every role on its recorded pose', () => {
  // First and last vertex (opposite corners) in canvas pixels, recorded from fork main 8101afb before the hoist.
  const cases = [
    [false, 'CAT_EAR', { rootY: 100 }, [60.019290924072266, 48.237117767333984, 130.40481567382812, 105.70064544677734]],
    [false, 'CAT_EAR', { rootY: 100, sideSign: -1 }, [53.86216735839844, 55.59121322631836, 128.55702209472656, 97.40049743652344]],
    [true, 'STRAP', {}, [47.16231918334961, 57.34612274169922, 133.75564575195312, 98.77320861816406]],
    [true, 'HIP_POUCH', {}, [47.17247009277344, 56.940311431884766, 132.2879180908203, 98.81594848632812]],
    [true, 'WAIST_RIBBON', {}, [47.17161560058594, 56.991432189941406, 136.66717529296875, 98.11849975585938]],
    [true, 'WAIST_RIBBON', { meta: { ...sampleMeta, physicsScale: 0.5 } }, [47.176578521728516, 56.81149673461914, 130.9248046875, 99.30906677246094]],
    [true, 'RIBBON', {}, [47.174354553222656, 57.053077697753906, 136.36618041992188, 97.65314483642578]],
    [true, 'MAID_HEADDRESS', {}, [50.1715087890625, 57.721160888671875, 116.54341888427734, 100.30047607421875]],
    [true, 'MAID_HEADDRESS', { isBowHead: true, sideSign: 0 }, [49.2994270324707, 60.31063461303711, 116.36756896972656, 101.57711791992188]],
    [true, 'MAID_HEADDRESS', { isBowHead: true, sideSign: -1 }, [49.2994270324707, 60.31063461303711, 117.84420013427734, 98.46920013427734]],
    [true, 'EYE_STARRY', {}, [84.60477447509766, 74.8487777709961, 126.44586944580078, 95.77660369873047]],
    [true, 'EYE_STARRY', { sideSign: -1 }, [82.64543914794922, 73.3752212524414, 128.15835571289062, 97.21971893310547]],
    [true, 'BROW', {}, [64.90262603759766, 69.0941390991211, 142.96507263183594, 100.16749572753906]],
    [true, 'BROW', { sideSign: -1 }, [65.87637329101562, 66.74824523925781, 142.1120147705078, 102.54389953613281]],
    [true, 'CAT_EAR', { rootY: 100 }, [64.56230163574219, 61.27275085449219, 138.90560913085938, 107.27069854736328]],
    [true, 'CAT_EAR', { rootY: 100, sideSign: -1 }, [58.11738586425781, 63.554256439208984, 138.90560913085938, 107.27069854736328]],
  ];
  const params = posed();
  const renderers = new Map([[false, makeRenderer(params, false)], [true, makeRenderer(params, true)]]);
  for (const [skull, role, extra, expected] of cases) {
    const part = makePart(PartRole[role], extra);
    renderers.get(skull).deformPart(part, params, anchors);
    const d = part.deformedPositions;
    const label = `${skull ? 'skull' : 'flat'} ${role} ${JSON.stringify(extra)}`;
    [d[0], d[1], d[16], d[17]].forEach((value, i) => close(value, expected[i], `${label} [${i}]`));
  }
});

test('an interrupted cat-ear deformation does not anchor the next hair part', (t) => {
  const params = posed();
  const fresh = makeRenderer(params, true);
  const bangs = makePart(PartRole.HAIR_BANGS);
  fresh.deformPart(bangs, params, anchors);

  const renderer = makeRenderer(params, true);
  const project = t.mock.method(renderer.skull, 'project', () => { throw new Error('projection failed'); });
  assert.throws(() => renderer.deformPart(makePart(PartRole.CAT_EAR, { rootY: 100 }), params, anchors), /projection failed/);
  project.mock.restore();
  const after = makePart(PartRole.HAIR_BANGS);
  renderer.deformPart(after, params, anchors);
  assert.deepEqual(Array.from(after.deformedPositions), Array.from(bangs.deformedPositions));
});

test('turnShift reads the measured rows at the pitch keyframes and blends between them', () => {
  // Rows of TURN_NEAR: 2 * pitch index + (0 for AngleX 15, 1 for AngleX 30); pitch -1, -0.5, 0, 0.5, 1.
  for (let k = 0; k < TURN_ROWS.length; k++) {
    const f = TURN_ROWS[k];
    close(turnShift(TURN_NEAR, 1, 0, f), TURN_NEAR[5][k], `full turn level f=${f}`);
    close(turnShift(TURN_NEAR, -0.5, 0, f), TURN_NEAR[4][k], `half turn level f=${f}`);
    close(turnShift(TURN_NEAR, 1, -1, f), TURN_NEAR[1][k], `full turn up f=${f}`);
    close(turnShift(TURN_NEAR, 0.25, 0.5, f), TURN_NEAR[6][k] * 0.5, `quarter turn down f=${f}`);
    close(turnShift(TURN_NEAR, 1, 0.25, f), (TURN_NEAR[5][k] + TURN_NEAR[7][k]) / 2, `between pitches f=${f}`);
  }
});
