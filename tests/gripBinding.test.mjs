import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import {
  applyGripOffsetInPlace,
  applySimilarityGripFromRestInPlace,
  gripAxisBreaks,
  gripWeight,
  resolveEffectiveGripMode,
  resolveGripOrder,
  sampleGridInto,
} from '../src/engine/gripBinding.ts';
import { PartRole } from '../src/engine/partRole.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { parseRigManifest } from '../src/characters/parseRig.ts';

function grid(x, y, w, h, cols, rows, shift = [0, 0]) {
  const positions = new Float32Array((cols + 1) * (rows + 1) * 2);
  let i = 0;
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      positions[i++] = x + (c / cols) * w + shift[0];
      positions[i++] = y + (r / rows) * h + shift[1];
    }
  }
  return { positions, cols, rows, uBreaks: null, vBreaks: null, x, y, w, h };
}

test('sampleGridInto follows the deformed mesh at an arbitrary rest-pose point', () => {
  const out = new Float32Array(2);
  const rest = grid(100, 200, 300, 400, 6, 8);
  sampleGridInto(rest, 237.5, 391.25, out);
  assert.ok(Math.abs(out[0] - 237.5) < 1e-3 && Math.abs(out[1] - 391.25) < 1e-3);

  const moved = grid(100, 200, 300, 400, 6, 8, [12, -5]);
  sampleGridInto(moved, 237.5, 391.25, out);
  assert.ok(Math.abs(out[0] - 249.5) < 1e-3 && Math.abs(out[1] - 386.25) < 1e-3);

  // refined (non-uniform) grids interpolate on their breaks
  const refined = { ...rest, cols: 3, rows: 1, uBreaks: [0, 0.1, 0.2, 1], vBreaks: [0, 1] };
  refined.positions = new Float32Array([100, 200, 130, 200, 160, 200, 400, 200, 100, 600, 130, 600, 160, 600, 400, 600]);
  sampleGridInto(refined, 145, 400, out);
  assert.ok(Math.abs(out[0] - 145) < 1e-3 && Math.abs(out[1] - 400) < 1e-3);
});

test('grip sampling follows the rendered TR–BL diagonal on both halves of a bent quad', () => {
  const mesh = grid(0, 0, 100, 100, 1, 1);
  mesh.positions.set([140, 80], 6);
  const out = new Float32Array(2);
  for (const [x, y, expected] of [[25, 25, [25, 25]], [25, 75, [25, 75]], [75, 75, [95, 65]]]) {
    sampleGridInto(mesh, x, y, out);
    assert.deepEqual([...out], expected);
  }
});

test('a grip between authored vertices follows the target exactly and leaves the shoulder fixed', () => {
  const root = [511.32, 288.66];
  const grip = [529.07, 275.42];
  const uBreaks = gripAxisBreaks([0, 0.1, 0.3, 1], 3, 400, 200, root[0], grip[0]);
  const vBreaks = gripAxisBreaks(null, 2, 200, 240, root[1], grip[1]);
  assert.deepEqual(gripAxisBreaks(null, 2, 0, 100, 50, 100), [0, 0.5, 1]);
  assert.ok(uBreaks.includes(0.1) && uBreaks.includes(0.3) && vBreaks.includes(0.5));
  const positions = new Float32Array(vBreaks.flatMap(v => uBreaks.flatMap(u => [400 + 200 * u, 200 + 240 * v])));
  const arm = { positions, cols: uBreaks.length - 1, rows: vBreaks.length - 1, uBreaks, vBreaks, x: 400, y: 200, w: 200, h: 240 };
  const base = positions.slice();
  const target = grid(450, 250, 100, 100, 1, 1);
  target.positions.set([578, 335], 6);
  const point = new Float32Array(2);
  const destination = new Float32Array(2);
  sampleGridInto(target, ...grip, destination);
  sampleGridInto(arm, ...grip, point);
  applyGripOffsetInPlace(positions, base, ...root, ...grip, destination[0] - point[0], destination[1] - point[1]);
  sampleGridInto(arm, ...grip, point);
  assert.deepEqual(point, destination);
  sampleGridInto(arm, ...root, point);
  assert.deepEqual(point, new Float32Array(root));
});

test('grip offset keeps the root fixed and lands the grip point exactly on the target', () => {
  assert.equal(gripWeight(10, 10, 10, 10, 10, 110), 0);
  assert.equal(gripWeight(10, 110, 10, 10, 10, 110), 1);
  assert.equal(gripWeight(10, 160, 10, 10, 10, 110), 1);
  assert.ok(gripWeight(10, 60, 10, 10, 10, 110) > 0.4 && gripWeight(10, 60, 10, 10, 10, 110) < 0.6);

  const arm = grid(0, 0, 40, 120, 2, 6);
  const base = arm.positions.slice();
  applyGripOffsetInPlace(arm.positions, base, 20, 0, 20, 120, 7, -3);
  // shoulder row unchanged, hand row moved by the full offset
  assert.equal(arm.positions[2], base[2]);
  assert.equal(arm.positions[3], base[3]);
  const last = arm.positions.length - 2;
  assert.ok(Math.abs(arm.positions[last] - (base[last] + 7)) < 1e-4);
  assert.ok(Math.abs(arm.positions[last + 1] - (base[last + 1] - 3)) < 1e-4);
});

test('parseRigManifest accepts a declarative grip and rejects malformed ones', () => {
  const part = (id, extra = {}) => ({
    id, name: id, nameZh: id, group: 'body', zIndex: 0, pivot: [10, 10], meshCols: 4, meshRows: 4,
    src: `./p/${id}.png`, bounds: { x: 0, y: 0, w: 50, h: 50 }, visible: true, opacity: 1, ...extra,
  });
  const rig = (arm) => ({
    schema: 2, modelName: 'm', version: '1', canvasWidth: 100, canvasHeight: 100,
    headPivot: [50, 30], neckPivot: [50, 40], eyeLCenter: [60, 20], eyeRCenter: [40, 20], mouthCenter: [50, 28],
    bust: false, parts: [part('skirt_pleated'), arm],
  });
  const ok = parseRigManifest(rig(part('arm_R', { grip: { part: 'skirt_pleated', at: [20, 40] } })), 'pack');
  assert.deepEqual(ok.parts.find((p) => p.id === 'arm_R').grip, { part: 'skirt_pleated', at: [20, 40] });
  const grip = { part: 'skirt_pleated', at: [20, 40] };
  for (const bad of [
    null, false, [], 'skirt_pleated', {}, { ...grip, at: [20] }, { ...grip, at: [20, 40, 60] },
    { ...grip, at: [Infinity, 10] }, { ...grip, at: [10, 10] }, { ...grip, part: 'arm_R' },
    { ...grip, part: 'missing' }, { ...grip, at: [20, 51] },
  ]) {
    assert.throws(() => parseRigManifest(rig(part('arm_R', { grip: bad })), 'pack'), /grip/i);
  }
  const arm = part('arm_R', { grip });
  const skirt = part('skirt_pleated');
  const parse = (...parts) => parseRigManifest({ ...rig(arm), parts }, 'pack');
  const bounds = { x: 0, y: 0, w: 10, h: 50 };
  assert.throws(() => parse({ ...arm, bounds }, skirt), /outside "arm_R"/);
  assert.throws(() => parse(arm, { ...skirt, bounds }), /outside "skirt_pleated"/);
  assert.throws(() => parse(arm, skirt, skirt), /unique target/);
  // Acyclic multi-hop chain (arm_R -> skirt_pleated -> body) is valid
  const twoHop = parse(arm, { ...skirt, grip: { ...grip, part: 'body' } }, part('body'));
  assert.deepEqual(twoHop.parts.find((p) => p.id === 'arm_R').grip, grip);
  assert.deepEqual(twoHop.parts.find((p) => p.id === 'skirt_pleated').grip, { ...grip, part: 'body' });
  // 2-cycle and 3-cycle are rejected
  assert.throws(() => parse(arm, { ...skirt, grip: { ...grip, part: 'arm_R' } }), /grip cycle/i);
  assert.throws(
    () =>
      parse(
        part('a', { grip: { part: 'b', at: [20, 40] } }),
        part('b', { grip: { part: 'c', at: [20, 40] } }),
        part('c', { grip: { part: 'a', at: [20, 40] } })
      ),
    /grip cycle/i
  );
  // Node feeding into a cycle is also rejected
  assert.throws(
    () =>
      parse(
        part('tail', { grip: { part: 'a', at: [20, 40] } }),
        part('a', { grip: { part: 'b', at: [20, 40] } }),
        part('b', { grip: { part: 'a', at: [20, 40] } })
      ),
    /grip cycle/i
  );
  assert.deepEqual(parse(arm, skirt).parts[0].grip, grip);
  assert.equal(parse(part('arm_R'), skirt).parts[0].grip, undefined);
  assert.notEqual(parse(arm, skirt).contentHash, parse(part('arm_R'), skirt).contentHash);
});

test('resolveGripOrder orders multi-hop DAG chains target-before-source and rejects cycles', () => {
  // Child listed before parent (simulating lower zIndex gripping higher zIndex)
  const nodes = [
    { id: 'charm', grip: { part: 'hand_prop' } },
    { id: 'hand_prop', grip: { part: 'skirt_pleated' } },
    { id: 'sleeve_trim', grip: { part: 'hand_prop' } },
    { id: 'skirt_pleated' },
  ];
  const ordered = resolveGripOrder(nodes).map((n) => n.id);
  assert.deepEqual(ordered, ['hand_prop', 'charm', 'sleeve_trim']);

  // Simulate multi-hop propagation: skirt shifts by (+14, -6), hand_prop grips skirt, charm grips hand_prop
  const skirt = grid(0, 0, 100, 100, 2, 2, [14, -6]);
  const hand = grid(0, 0, 100, 100, 2, 2);
  const handBase = hand.positions.slice();
  const charm = grid(0, 0, 100, 100, 2, 2);
  const charmBase = charm.positions.slice();
  const meshes = new Map([
    ['skirt', { grid: skirt, base: skirt.positions, root: [50, 0] }],
    ['hand', { grid: hand, base: handBase, root: [0, 0], grip: { part: 'skirt', at: [50, 50] } }],
    ['charm', { grid: charm, base: charmBase, root: [0, 0], grip: { part: 'hand', at: [50, 50] } }],
  ]);
  const execOrder = resolveGripOrder([
    { id: 'charm', grip: meshes.get('charm').grip },
    { id: 'hand', grip: meshes.get('hand').grip },
    { id: 'skirt' },
  ]);
  const dst = new Float32Array(2);
  const cur = new Float32Array(2);
  for (const item of execOrder) {
    const entry = meshes.get(item.id);
    const target = meshes.get(item.grip.part);
    const [gx, gy] = item.grip.at;
    sampleGridInto(target.grid, gx, gy, dst);
    sampleGridInto(entry.grid, gx, gy, cur);
    applyGripOffsetInPlace(
      entry.grid.positions,
      entry.base,
      entry.root[0],
      entry.root[1],
      gx,
      gy,
      dst[0] - cur[0],
      dst[1] - cur[1]
    );
  }
  sampleGridInto(charm, 50, 50, cur);
  sampleGridInto(skirt, 50, 50, dst);
  assert.ok(Math.abs(cur[0] - dst[0]) < 1e-4 && Math.abs(cur[1] - dst[1]) < 1e-4);

  // Cycle & duplicate target guards
  assert.throws(
    () => resolveGripOrder([{ id: 'a', grip: { part: 'b' } }, { id: 'b', grip: { part: 'a' } }]),
    /grip cycle/i
  );
  assert.throws(
    () => resolveGripOrder([{ id: 'a', grip: { part: 'dup' } }, { id: 'dup' }, { id: 'dup' }]),
    /unique target/i
  );
});

test('packaged grip points lie on both the gripping and target meshes', async (t) => {
  const root = new URL('../public/characters/', import.meta.url);
  for (const path of globSync('*/rig.json', { cwd: fileURLToPath(root) })) {
    const raw = JSON.parse(readFileSync(new URL(path, root), 'utf8'));
    if (!raw.parts.some(part => part.grip !== undefined)) continue;
    await t.test(path, () => parseRigManifest(raw, path));
  }
});

test('resolveEffectiveGripMode resolves explicit mode, 2-point rigid default, pendant default, and blend default', () => {
  assert.equal(resolveEffectiveGripMode({ part: 'skirt', at: [10, 10] }, false), 'blend');
  assert.equal(resolveEffectiveGripMode({ part: 'ear_R', at: [10, 10] }, true), 'pendulum');
  assert.equal(resolveEffectiveGripMode({ part: 'ear_R', at: [10, 10], at2: [50, 10] }, false), 'rigid');
  assert.equal(resolveEffectiveGripMode({ part: 'ear_R', at: [10, 10], mode: 'rigid' }, false), 'rigid');
  assert.equal(resolveEffectiveGripMode({ part: 'ear_R', at: [10, 10], mode: 'pendulum' }, false), 'pendulum');
  assert.equal(resolveEffectiveGripMode({ part: 'ear_R', at: [10, 10], mode: 'blend' }, true), 'blend');
});

test('applySimilarityGripFromRestInPlace preserves rest identity, fits 2D similarity, and clamps scale to [0.45, 2.2]', () => {
  const base = new Float32Array([0, 0, 100, 0, 50, -40, 100, 50]);
  const out = new Float32Array(base.length);

  // Bit-identical rest copy when live anchors equal rest anchors
  applySimilarityGripFromRestInPlace(out, base, 0, 0, 100, 0, 0, 0, 100, 0);
  assert.deepEqual(out, base);

  // Translation (+20, +30), 90° CCW rotation, and 1.5x isotropic scale:
  // rest (0,0)->(20,30), rest (100,0)->(20, 180)
  applySimilarityGripFromRestInPlace(out, base, 0, 0, 100, 0, 20, 30, 20, 180);
  const expected = [20, 30, 20, 180, 80, 105, -55, 180];
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(out[i] - expected[i]) < 1e-4, `idx ${i}: got ${out[i]}, expected ${expected[i]}`);
  }

  // Scale clamp lower bound (0.45): target span 10 vs rest span 100 -> clamped to 45
  applySimilarityGripFromRestInPlace(out, base, 0, 0, 100, 0, 10, 20, 20, 20);
  assert.ok(Math.abs(out[2] - 55) < 1e-4 && Math.abs(out[3] - 20) < 1e-4);

  // Scale clamp upper bound (2.2): target span 500 vs rest span 100 -> clamped to 220
  applySimilarityGripFromRestInPlace(out, base, 0, 0, 100, 0, 10, 20, 510, 20);
  assert.ok(Math.abs(out[2] - 230) < 1e-4 && Math.abs(out[3] - 20) < 1e-4);

  // Degenerate rest span falls back cleanly to rigid translation
  applySimilarityGripFromRestInPlace(out, base, 10, 10, 10, 10, 25, 15, 25, 15);
  assert.equal(out[0], 15);
  assert.equal(out[1], 5);
});

test('resolveGripOrder handles multi-target part2 DAGs and rejects cycles through part2', () => {
  const nodes = [
    { id: 'band', grip: { part: 'ear_R', part2: 'ear_L' } },
    { id: 'ear_L', grip: { part: 'face_base' } },
    { id: 'ear_R', grip: { part: 'face_base' } },
    { id: 'face_base' },
  ];
  const ordered = resolveGripOrder(nodes).map((n) => n.id);
  assert.equal(ordered.indexOf('ear_R') < ordered.indexOf('band'), true);
  assert.equal(ordered.indexOf('ear_L') < ordered.indexOf('band'), true);

  assert.throws(
    () =>
      resolveGripOrder([
        { id: 'band', grip: { part: 'ear_R', part2: 'ear_L' } },
        { id: 'ear_R' },
        { id: 'ear_L', grip: { part: 'band' } },
      ]),
    /grip cycle/i
  );
  assert.throws(
    () => resolveGripOrder([{ id: 'band', grip: { part: 'ear_R', part2: 'missing' } }, { id: 'ear_R' }]),
    /unique target/i
  );
});

test('parseRigManifest validates grip mode, at2, part2, unknown keys, and 2-point external bounds', () => {
  const mkPart = (id, extra = {}) => ({
    id, name: id, nameZh: id, group: 'head', zIndex: 0, pivot: [50, 50], meshCols: 4, meshRows: 4,
    src: `./p/${id}.png`, bounds: { x: 0, y: 0, w: 100, h: 100 }, visible: true, opacity: 1, ...extra,
  });
  const mkRig = (parts) => ({
    schema: 2, modelName: 'm', version: '1', canvasWidth: 200, canvasHeight: 200,
    headPivot: [100, 80], neckPivot: [100, 120], eyeLCenter: [120, 70], eyeRCenter: [80, 70], mouthCenter: [100, 95],
    bust: false, parts,
  });

  const earR = mkPart('ear_R', { bounds: { x: 20, y: 80, w: 30, h: 40 }, pivot: [35, 100] });
  const earL = mkPart('ear_L', { bounds: { x: 150, y: 80, w: 30, h: 40 }, pivot: [165, 100] });
  // Headband sits above both ears (at/at2 lie outside headband bounds, inside ear_R/ear_L bounds!)
  const band = mkPart('headband', {
    group: 'accessory',
    bounds: { x: 30, y: 10, w: 140, h: 50 },
    pivot: [100, 35],
    grip: { part: 'ear_R', at: [35, 100], part2: 'ear_L', at2: [165, 100], mode: 'rigid' },
  });
  const parsed = parseRigManifest(mkRig([earR, earL, band]), 'pack');
  assert.deepEqual(parsed.parts.find((p) => p.id === 'headband').grip, {
    part: 'ear_R',
    at: [35, 100],
    part2: 'ear_L',
    at2: [165, 100],
    mode: 'rigid',
  });

  // 1-point rigid and pendulum allow pivot === grip.at
  const pin = mkPart('ear_pin', {
    group: 'accessory',
    bounds: { x: 25, y: 90, w: 20, h: 20 },
    pivot: [35, 100],
    grip: { part: 'ear_R', at: [35, 100], mode: 'rigid' },
  });
  assert.equal(parseRigManifest(mkRig([earR, pin]), 'pack').parts.find((p) => p.id === 'ear_pin').grip.mode, 'rigid');

  const charm = mkPart('ear_charm', {
    group: 'accessory',
    bounds: { x: 25, y: 90, w: 20, h: 40 },
    pivot: [35, 100],
    grip: { part: 'ear_R', at: [35, 100], mode: 'pendulum' },
  });
  assert.equal(
    parseRigManifest(mkRig([earR, charm]), 'pack').parts.find((p) => p.id === 'ear_charm').grip.mode,
    'pendulum'
  );

  // contentHash stays sensitive to mode / at2 / part2
  const h1 = parseRigManifest(mkRig([earR, { ...pin, pivot: [35, 92], grip: { part: 'ear_R', at: [35, 100] } }]), 'pack').contentHash;
  const h2 = parseRigManifest(mkRig([earR, { ...pin, pivot: [35, 92], grip: { part: 'ear_R', at: [35, 100], mode: 'rigid' } }]), 'pack').contentHash;
  assert.notEqual(h1, h2);

  // Reject malformed combinations
  for (const badGrip of [
    { part: 'ear_R', at: [35, 100], extra: 1 },
    { part: 'ear_R', at: [35, 100], mode: 'elastic' },
    { part: 'ear_R', at: [35, 100], at2: [35.5, 100] },
    { part: 'ear_R', at: [35, 100], at2: [165, 100], part2: 'ear_L', mode: 'blend' },
    { part: 'ear_R', at: [35, 100], at2: [165, 100], part2: 'ear_L', mode: 'pendulum' },
    { part: 'ear_R', at: [35, 100], part2: 'ear_L' },
    { part: 'ear_R', at: [35, 100], part2: 'headband', at2: [165, 100] },
    { part: 'ear_R', at: [35, 100], part2: 'ear_L', at2: [195, 100] },
  ]) {
    assert.throws(() => parseRigManifest(mkRig([earR, earL, { ...band, grip: badGrip }]), 'pack'), /grip/i);
  }
});

test('Live2DWebGLRenderer runs generalized pendulum mode and 2-point similarity rigid grip without double-transform', async () => {
  const vite = await createServer({
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  const { Live2DWebGLRenderer } = await vite
    .ssrLoadModule('/src/engine/webglRenderer.ts')
    .finally(() => vite.close());

  const gl = new Proxy(
    { getShaderParameter: () => true, getProgramParameter: () => true, getExtension: () => null, isContextLost: () => false },
    { get: (target, key) => (key in target ? target[key] : () => ({})) }
  );
  const renderer = new Live2DWebGLRenderer({ getContext: () => gl, addEventListener() {}, ownerDocument: {} });
  const anchors = {
    headBase0X: 100, headBase0Y: 80, neckBase0X: 100, neckBase0Y: 140,
    tailSpine: {}, hairRoots: [], eyeGazeScaleX: 1, eyeGazeScaleY: 1,
  };
  const params = {
    ...createDefaultParams(),
    ParamAngleX: 15,
    ParamAngleZ: 10,
    ParamBodyPosX: 0.4,
    ParamHairSide1: 0.1,
    ParamHairSide2: 0.7,
  };
  renderer.manifest = {
    canvasWidth: 200, canvasHeight: 300, parts: [], faceTurn: {},
    eyeLCenter: [130, 80], eyeRCenter: [70, 80], mouthCenter: [100, 120],
  };
  renderer.prepareFrameKinematics(params, renderer.manifest, anchors, 1.0, false);

  const mkLoaded = (id, role, bounds, extra = {}) => {
    const positions = new Float32Array([
      bounds.x, bounds.y,
      bounds.x + bounds.w, bounds.y,
      bounds.x, bounds.y + bounds.h,
      bounds.x + bounds.w, bounds.y + bounds.h,
    ]);
    const deformed = positions.slice();
    return {
      role,
      sideSign: id.endsWith('_L') ? 1 : id.endsWith('_R') ? -1 : 0,
      hashPhase: 0,
      rootX: bounds.x + bounds.w * 0.5,
      rootY: bounds.y + bounds.h * 0.5,
      gripMode: null,
      pendantTargetIsHead: false,
      meta: { id, opacity: 1, visible: true, bounds, pivot: [bounds.x + bounds.w * 0.5, bounds.y + bounds.h * 0.5], ...extra.meta },
      basePositions: positions,
      deformedPositions: deformed,
      uvs: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
      grid: { positions: deformed, cols: 1, rows: 1, uBreaks: null, vBreaks: null, ...bounds },
      ...extra,
    };
  };

  const earR = mkLoaded('ear_R', PartRole.EAR, { x: 40, y: 70, w: 20, h: 30 });
  const earL = mkLoaded('ear_L', PartRole.EAR, { x: 140, y: 70, w: 20, h: 30 });
  const band = mkLoaded('band', PartRole.FALLBACK_HEAD, { x: 50, y: 20, w: 100, h: 40 }, {
    gripMode: 'rigid',
    meta: {
      id: 'band',
      opacity: 1,
      visible: true,
      bounds: { x: 50, y: 20, w: 100, h: 40 },
      pivot: [100, 40],
      grip: { part: 'ear_R', at: [50, 85], part2: 'ear_L', at2: [150, 85], mode: 'rigid' },
    },
  });
  const dropCharm = mkLoaded('drop_charm', PartRole.PROP_HEAD, { x: 42, y: 80, w: 16, h: 40 }, {
    gripMode: 'pendulum',
    pendantTargetIsHead: true,
    meta: {
      id: 'drop_charm',
      opacity: 1,
      visible: true,
      bounds: { x: 42, y: 80, w: 16, h: 40 },
      pivot: [50, 85],
      grip: { part: 'ear_R', at: [50, 85], mode: 'pendulum' },
    },
  });

  renderer.partMap = new Map([['ear_R', earR], ['ear_L', earL], ['band', band], ['drop_charm', dropCharm]]);
  renderer.gripParts = [band, dropCharm];

  renderer.deformPart(earR, params, anchors);
  renderer.deformPart(earL, params, anchors);
  renderer.deformPart(band, params, anchors);
  // Before applyGripBindings, 2-pt rigid part holds exact rest pose (zero double-transform)
  assert.deepEqual(band.deformedPositions, band.basePositions);
  renderer.deformPart(dropCharm, params, anchors);

  renderer.applyGripBindings();

  // Verify band maps rest anchors exactly onto ear_R and ear_L live anchors
  const liveEarR = new Float32Array(2);
  const liveEarL = new Float32Array(2);
  sampleGridInto(earR.grid, 50, 85, liveEarR);
  sampleGridInto(earL.grid, 150, 85, liveEarL);
  const expectedBand = new Float32Array(band.basePositions.length);
  applySimilarityGripFromRestInPlace(
    expectedBand,
    band.basePositions,
    50, 85, 150, 85,
    liveEarR[0], liveEarR[1], liveEarL[0], liveEarL[1]
  );
  assert.deepEqual(band.deformedPositions, expectedBand);

  // Verify non-PENDANT role with grip.mode='pendulum' stays attached at live ear_R anchor
  const liveCharmAt = new Float32Array(2);
  sampleGridInto(dropCharm.grid, 50, 85, liveCharmAt);
  assert.ok(Math.hypot(liveCharmAt[0] - liveEarR[0], liveCharmAt[1] - liveEarR[1]) < 1e-4);

  // When target2 is hidden, 2-pt rigid falls back to 1-point translation from ear_R without NaN/crash
  earL.meta.visible = false;
  renderer.deformPart(band, params, anchors);
  renderer.applyGripBindings();
  assert.ok(Math.abs(band.deformedPositions[0] - (band.basePositions[0] + liveEarR[0] - 50)) < 1e-4);
  assert.ok(Math.abs(band.deformedPositions[1] - (band.basePositions[1] + liveEarR[1] - 85)) < 1e-4);
});
