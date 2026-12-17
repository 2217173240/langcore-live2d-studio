import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { createServer } from 'vite';
import { resolveMouthProfile } from '../src/engine/mouthProfile.ts';
import { auditRigDirectory } from '../scripts/rigkit/audit-layers.mjs';

const WORKSPACE = path.resolve(import.meta.dirname, '..');
const saved = {};
let vite;
let mod;

before(async () => {
  vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  mod = {
    ...(await vite.ssrLoadModule('/src/engine/webglRenderer.ts')),
    ...(await vite.ssrLoadModule('/src/characters/parseRig.ts')),
    ...(await vite.ssrLoadModule('/src/types/live2d.ts')),
  };
  for (const k of ['Image', 'document', 'window']) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  globalThis.Image = class {
    set src(_url) {
      this.naturalWidth = this.width = 64;
      this.naturalHeight = this.height = 64;
      setImmediate(() => this.onload?.());
    }
    decode() {
      return Promise.resolve();
    }
  };
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage() {},
        getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
      }),
    }),
  };
  globalThis.window = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
});

after(async () => {
  for (const [k, d] of Object.entries(saved)) {
    if (d) Object.defineProperty(globalThis, k, d);
    else delete globalThis[k];
  }
  await vite?.close();
});

function stubGl() {
  let nConst = 0;
  const shared = {};
  return Object.create(
    new Proxy({}, {
      get(_, k, recv) {
        if (typeof k !== 'string') return undefined;
        const v = /^[A-Z0-9_]+$/.test(k)
          ? ++nConst
          : k === 'isContextLost'
            ? () => false
            : k.startsWith('create')
              ? () => ({})
              : k.startsWith('get')
                ? () => shared
                : () => {};
        Object.defineProperty(recv, k, { value: v, writable: true });
        return v;
      },
    })
  );
}

function part(id, group, zIndex, bounds) {
  return {
    id, name: id, group, zIndex, pivot: [bounds.x + bounds.w / 2, bounds.y + bounds.h / 2],
    meshCols: 8, meshRows: 6, src: `./parts/${id}.png`, bounds, visible: true, opacity: 1,
  };
}

const CAVITY = { x: 416, y: 338, w: 32, h: 20 };
const MOUTH_LAYERS = ['mouth_cavity', 'mouth_teeth', 'mouth_closed', 'mouth_pout'];

function rig({ mouth, layers = MOUTH_LAYERS, jawMesh } = {}) {
  const boxes = {
    mouth_cavity: CAVITY,
    mouth_teeth: { x: 418, y: 338, w: 28, h: 8 },
    mouth_closed: { x: 416, y: 344, w: 32, h: 10 },
    mouth_pout: { x: 420, y: 340, w: 24, h: 16 },
  };
  return {
    schema: 2,
    modelName: 'Mouth Profile',
    version: '1.0.0',
    canvasWidth: 864,
    canvasHeight: 1152,
    headPivot: [432, 330],
    neckPivot: [432, 400],
    eyeLCenter: [470, 280],
    eyeRCenter: [394, 280],
    mouthCenter: [432, 348],
    bust: false,
    ...(mouth === undefined ? {} : { mouth }),
    ...(jawMesh ? { jawMesh } : {}),
    parts: [
      part('face_base', 'head', 10, { x: 350, y: 210, w: 164, h: 170 }),
      ...layers.map((id, i) => part(id, 'face', 20 + i, boxes[id])),
    ],
  };
}

async function load(raw) {
  const win = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  const gl = stubGl();
  const canvas = {
    getContext: () => gl, clientWidth: 864, clientHeight: 1152, width: 0, height: 0,
    ownerDocument: { defaultView: win }, addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 864, height: 1152 }),
  };
  const r = new mod.Live2DWebGLRenderer(canvas);
  await r.loadRig(mod.parseRigManifest(raw, 'mouth-profile'));
  return r;
}

const OPTS = {
  showMeshWireframe: false, showPivots: false, showBounds: false, head9AxisEnabled: true,
  backgroundStyle: 'transparent', zoom: 1, panX: 0, panY: 0,
};

const MOUTH_ZERO = {
  ParamMouthOpenY: 0, ParamMouthForm: 0, ParamMouthFunnel: 0, ParamMouthPucker: 0, ParamMouthX: 0,
  ParamMouthTongueOut: 0, ParamMouthPress: 0, ParamMouthShrug: 0, ParamMouthUpperUp: 0, ParamMouthLowerDown: 0,
};

function params(extra = {}) {
  return { ...mod.createDefaultParams(), ...MOUTH_ZERO, ...extra };
}

function vowel(id) {
  return { ...mod.createDefaultParams(), ...mod.VOWEL_PRESETS.find((v) => v.id === id).params };
}

/** Deformed vertices and draw opacity of every listed part after rendering `p`. */
function snapshot(r, p, ids) {
  r.render(p, OPTS);
  return Object.fromEntries(ids.map((id) => {
    const lp = r.parts.find((x) => x.meta.id === id);
    return [id, { xy: Array.from(r.getPartPositions(id).deformed), opacity: lp.liveOpacity }];
  }));
}

function parseError(mouth) {
  try {
    mod.parseRigManifest(rig({ mouth }), 'mouth-profile');
  } catch (err) {
    return err.message;
  }
  return null;
}

test('resolveMouthProfile fills omitted fields with the old literals and freezes the result', () => {
  const defaults = {
    hingeV: 0.24, openGain: 1, formGain: 1, roundGain: 1, pressGain: 1, shiftGain: 1, pxScale: 1, fallbackJawGain: 1,
  };
  assert.deepEqual({ ...resolveMouthProfile(undefined) }, defaults);
  assert.deepEqual({ ...resolveMouthProfile({}) }, defaults);
  const r = resolveMouthProfile({ hingeV: 0.5, openGain: 0 });
  assert.deepEqual({ ...r }, { ...defaults, hingeV: 0.5, openGain: 0 });
  assert.ok(Object.isFrozen(r) && Object.isFrozen(resolveMouthProfile(undefined)));
});

test('parseRigManifest rejects unknown mouth keys and out-of-range values by field name', () => {
  assert.match(parseError({ jawGain: 1 }), /Unknown key "jawGain" in "mouth"/);
  assert.match(parseError([]), /Invalid "mouth"/);
  assert.match(parseError({ openGain: '1' }), /"mouth\.openGain"/);
  assert.match(parseError({ pxScale: Number.NaN }), /"mouth\.pxScale"/);
  const bad = {
    hingeV: [0, 1, -0.1], openGain: [-0.01, 2.01], formGain: [-1, 3], roundGain: [-0.5, 2.5],
    pressGain: [-0.1, 2.1], shiftGain: [-0.1, 2.1], pxScale: [0, -1, 4.01], fallbackJawGain: [-0.1, 2.1],
  };
  for (const [key, values] of Object.entries(bad)) {
    for (const v of values) assert.match(parseError({ [key]: v }), new RegExp(`"mouth\\.${key}"`), `${key}=${v}`);
  }
  const edge = { hingeV: 0.999, openGain: 2, formGain: 0, roundGain: 0, pressGain: 2, shiftGain: 0, pxScale: 4, fallbackJawGain: 0 };
  assert.equal(parseError(edge), null);
  assert.deepEqual(mod.parseRigManifest(rig({ mouth: edge }), 'mouth-profile').mouth, edge);
});

test('an omitted mouth block keeps the manifest and cache key unchanged; a declared one changes the key', () => {
  const plain = mod.parseRigManifest(rig(), 'mouth-profile');
  assert.equal('mouth' in plain, false);
  const declared = mod.parseRigManifest(rig({ mouth: { pxScale: 1.5 } }), 'mouth-profile');
  const other = mod.parseRigManifest(rig({ mouth: { pxScale: 2 } }), 'mouth-profile');
  assert.notEqual(declared.contentHash, plain.contentHash);
  assert.notEqual(declared.contentHash, other.contentHash);
  assert.equal(
    mod.parseRigManifest(rig({ mouth: { openGain: 1, pxScale: 1.5 } }), 'mouth-profile').contentHash,
    mod.parseRigManifest(rig({ mouth: { pxScale: 1.5, openGain: 1 } }), 'mouth-profile').contentHash
  );
});

test('a block that spells out every default renders bit-identically to no block', async () => {
  const ids = ['face_base', ...MOUTH_LAYERS];
  const plain = await load(rig());
  const explicit = await load(rig({ mouth: { ...resolveMouthProfile(undefined) } }));
  const poses = [
    ...['REST', 'A', 'I', 'U', 'E', 'O'].map(vowel),
    params({ ParamMouthOpenY: 1, ParamMouthForm: -1, ParamMouthX: 0.7, ParamMouthPress: 0.4, ParamMouthShrug: 0.6,
      ParamMouthUpperUp: 0.8, ParamMouthLowerDown: 0.5, ParamAngleX: 12 }),
  ];
  for (const [i, p] of poses.entries()) {
    assert.deepEqual(snapshot(explicit, p, ids), snapshot(plain, p, ids), `pose ${i}`);
  }
});

// Each gain at 0 makes its inputs a no-op for every mouth layer: the "on" pose renders like the "off" pose.
const GAIN_INPUTS = {
  openGain: { ParamMouthOpenY: 0.9, ParamMouthUpperUp: 0.7, ParamMouthLowerDown: 0.6 },
  formGain: { ParamMouthForm: 1 },
  roundGain: { ParamMouthFunnel: 0.9, ParamMouthPucker: 0.8 },
  pressGain: { ParamMouthPress: 0.8, ParamMouthShrug: 0.9 },
  shiftGain: { ParamMouthX: -0.8 },
};

for (const [gain, inputs] of Object.entries(GAIN_INPUTS)) {
  test(`${gain} 0 removes exactly the effect of ${Object.keys(inputs).join(', ')} on the mouth`, async () => {
    const context = gain === 'openGain' ? { ParamMouthForm: 0.4 } : { ParamMouthOpenY: 0.6 };
    const off = params(context);
    const on = params({ ...context, ...inputs });
    const muted = await load(rig({ mouth: { [gain]: 0 } }));
    assert.deepEqual(snapshot(muted, on, MOUTH_LAYERS), snapshot(muted, off, MOUTH_LAYERS));
    const plain = await load(rig());
    assert.notDeepEqual(snapshot(plain, on, MOUTH_LAYERS), snapshot(plain, off, MOUTH_LAYERS));
  });
}

test('openGain 0 never fades the cavity in, while the fallback chin still follows the open input', async () => {
  const r = await load(rig({ mouth: { openGain: 0 } }));
  const rest = snapshot(r, params(), ['face_base']).face_base.xy;
  for (const id of ['A', 'E', 'O']) {
    const s = snapshot(r, vowel(id), ['mouth_cavity', 'mouth_teeth', 'mouth_closed', 'face_base']);
    assert.equal(s.mouth_cavity.opacity, 0, id);
    assert.ok(s.mouth_closed.opacity > 0.99, id);
    assert.notDeepEqual(s.face_base.xy, rest, `${id}: chin pull is fallbackJawGain's, not openGain's`);
  }
});

test('fallbackJawGain 0 keeps face_base still on open; the default pulls the chin', async () => {
  const open = params({ ParamMouthOpenY: 1, ParamMouthLowerDown: 1 });
  const still = await load(rig({ mouth: { fallbackJawGain: 0 } }));
  assert.deepEqual(snapshot(still, open, ['face_base']), snapshot(still, params(), ['face_base']));
  const plain = await load(rig());
  const a = snapshot(plain, params(), ['face_base']).face_base.xy;
  const b = snapshot(plain, open, ['face_base']).face_base.xy;
  let maxDy = 0;
  for (let i = 1; i < a.length; i += 2) maxDy = Math.max(maxDy, b[i] - a[i]);
  assert.ok(maxDy > 1, `default chin pull moved ${maxDy}px`);
});

test('pxScale 2 doubles the corner lift of the closed, open, and teeth layers', async () => {
  const ids = ['mouth_closed', 'mouth_cavity', 'mouth_teeth'];
  const ctx = { ParamMouthOpenY: 0.6 };
  const lift = async (pxScale) => {
    const r = await load(rig({ mouth: { pxScale }, layers: ['mouth_cavity', 'mouth_teeth', 'mouth_closed'] }));
    const flat = snapshot(r, params(ctx), ids);
    const smile = snapshot(r, params({ ...ctx, ParamMouthForm: 1 }), ids);
    return Object.fromEntries(ids.map((id) => [id, smile[id].xy.map((v, i) => v - flat[id].xy[i])]));
  };
  const one = await lift(1);
  const two = await lift(2);
  for (const id of ids) {
    let maxDy = 0;
    for (let i = 0; i < one[id].length; i++) {
      if (i % 2 === 1) {
        maxDy = Math.max(maxDy, Math.abs(one[id][i]));
        assert.ok(Math.abs(two[id][i] - 2 * one[id][i]) < 2e-3, `${id}[${i}]: ${two[id][i]} vs 2 x ${one[id][i]}`);
      } else {
        assert.ok(Math.abs(two[id][i] - one[id][i]) < 2e-3, `${id}[${i}]: width does not scale with pxScale`);
      }
    }
    assert.ok(maxDy > 0.5, `${id}: smile lifted corners by ${maxDy}px`);
  }
});

test('hingeV moves the cavity and teeth rows that stay fixed while the mouth opens', async () => {
  const rowDrift = async (mouth, partId, box) => {
    const rowY = box.y + box.h * 0.5;
    const r = await load(rig({ mouth, layers: ['mouth_cavity', 'mouth_teeth', 'mouth_closed'] }));
    const base = r.getPartPositions(partId).base;
    const a = snapshot(r, params({ ParamMouthOpenY: 0.2 }), [partId])[partId].xy;
    const b = snapshot(r, params({ ParamMouthOpenY: 1 }), [partId])[partId].xy;
    let rows = 0;
    let drift = 0;
    for (let i = 1; i < base.length; i += 2) {
      if (Math.abs(base[i] - rowY) > 1e-3) continue;
      rows++;
      drift = Math.max(drift, Math.abs(b[i] - a[i]));
    }
    assert.ok(rows > 0, `${partId} mesh has a row at v = 0.5`);
    return drift;
  };
  assert.ok(await rowDrift({ hingeV: 0.5 }, 'mouth_cavity', CAVITY) < 1e-3);
  assert.ok(await rowDrift(undefined, 'mouth_cavity', CAVITY) > 1);
  const TEETH = { x: 418, y: 338, w: 28, h: 8 };
  assert.ok(await rowDrift({ hingeV: 0.5 }, 'mouth_teeth', TEETH) < 1e-3);
  assert.ok(await rowDrift(undefined, 'mouth_teeth', TEETH) > 0.5);
});

function span(xy, axis) {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = axis; i < xy.length; i += 2) {
    if (xy[i] < lo) lo = xy[i];
    if (xy[i] > hi) hi = xy[i];
  }
  return hi - lo;
}

test('gains above 1 scale mouth_cavity, mouth_teeth, and mouth_closed beyond default 1.0 without clipping', async () => {
  const cavitySpan = async (mouth, p) => {
    const r = await load(rig({ mouth, layers: ['mouth_cavity', 'mouth_teeth', 'mouth_closed'] }));
    const s = snapshot(r, params(p), ['mouth_cavity', 'mouth_teeth', 'mouth_closed']);
    return {
      cavityY: span(s.mouth_cavity.xy, 1),
      cavityX: span(s.mouth_cavity.xy, 0),
      cavityOpacity: s.mouth_cavity.opacity,
      teethY: span(s.mouth_teeth.xy, 1),
      teethOpacity: s.mouth_teeth.opacity,
      closedX: span(s.mouth_closed.xy, 0),
      cavityMinY: Math.min(...s.mouth_cavity.xy.filter((_, i) => i % 2 === 1)),
    };
  };

  // openGain > 1 expands mouth_cavity Y-span at ParamMouthOpenY = 1 (not clipped to 1.0)
  const open10 = await cavitySpan({ openGain: 1.0 }, { ParamMouthOpenY: 1.0 });
  const open13 = await cavitySpan({ openGain: 1.3 }, { ParamMouthOpenY: 1.0 });
  const open20 = await cavitySpan({ openGain: 2.0 }, { ParamMouthOpenY: 1.0 });
  assert.ok(open13.cavityY > open10.cavityY + 3, `openGain 1.3 cavityY ${open13.cavityY} <= 1.0 ${open10.cavityY}`);
  assert.ok(open20.cavityY > open13.cavityY + 6, `openGain 2.0 cavityY ${open20.cavityY} <= 1.3 ${open13.cavityY}`);
  assert.ok(open13.teethY > open10.teethY && open20.teethY > open13.teethY);

  // roundGain > 1 amplifies funnel expansion and pucker compression while staying non-inverted at pucker=2
  const funnel10 = await cavitySpan({ roundGain: 1.0 }, { ParamMouthOpenY: 0.25, ParamMouthFunnel: 1.0 });
  const funnel15 = await cavitySpan({ roundGain: 1.5 }, { ParamMouthOpenY: 0.25, ParamMouthFunnel: 1.0 });
  assert.ok(funnel15.cavityY > funnel10.cavityY + 0.1, `roundGain 1.5 funnel cavityY ${funnel15.cavityY} vs ${funnel10.cavityY}`);
  const pucker10 = await cavitySpan({ roundGain: 1.0 }, { ParamMouthOpenY: 0.6, ParamMouthPucker: 1.0 });
  const pucker15 = await cavitySpan({ roundGain: 1.5 }, { ParamMouthOpenY: 0.6, ParamMouthPucker: 1.0 });
  assert.ok(pucker15.cavityY < pucker10.cavityY - 0.5, `roundGain 1.5 pucker cavityY ${pucker15.cavityY} vs ${pucker10.cavityY}`);
  const pucker20Closed = await cavitySpan({ roundGain: 2.0 }, { ParamMouthOpenY: 0, ParamMouthPucker: 1.0 });
  assert.ok(pucker20Closed.cavityY > 0, `roundGain 2.0 pucker at open=0 must stay positive, got ${pucker20Closed.cavityY}`);

  // pressGain > 1 strengthens press compression/opacity damping and shrug lift while keeping valid opacity
  const press10 = await cavitySpan({ pressGain: 1.0 }, { ParamMouthOpenY: 0.8, ParamMouthPress: 1.0 });
  const press15 = await cavitySpan({ pressGain: 1.5 }, { ParamMouthOpenY: 0.8, ParamMouthPress: 1.0 });
  const press20 = await cavitySpan({ pressGain: 2.0 }, { ParamMouthOpenY: 0.8, ParamMouthPress: 1.0 });
  assert.ok(press15.cavityY < press10.cavityY - 1, `pressGain 1.5 cavityY ${press15.cavityY} vs ${press10.cavityY}`);
  assert.ok(press20.cavityY > 0 && press20.cavityY < press15.cavityY);
  assert.ok(press15.cavityOpacity < press10.cavityOpacity && press20.cavityOpacity > 0 && press20.cavityOpacity < press15.cavityOpacity);
  assert.ok(press15.teethOpacity < press10.teethOpacity && press20.teethOpacity >= 0.08 && press20.teethOpacity <= 1);
  const shrug10 = await cavitySpan({ pressGain: 1.0 }, { ParamMouthOpenY: 0.8, ParamMouthShrug: 1.0 });
  const shrug15 = await cavitySpan({ pressGain: 1.5 }, { ParamMouthOpenY: 0.8, ParamMouthShrug: 1.0 });
  assert.ok(shrug15.cavityMinY < shrug10.cavityMinY - 0.5, `pressGain 1.5 shrug should lift cavity higher`);

  // formGain > 1 widens mouth_cavity and mouth_closed beyond 1.0 at ParamMouthForm = 1
  const form10 = await cavitySpan({ formGain: 1.0 }, { ParamMouthOpenY: 0.6, ParamMouthForm: 1.0 });
  const form15 = await cavitySpan({ formGain: 1.5 }, { ParamMouthOpenY: 0.6, ParamMouthForm: 1.0 });
  assert.ok(form15.cavityX > form10.cavityX + 2, `formGain 1.5 cavityX ${form15.cavityX} vs ${form10.cavityX}`);
  assert.ok(form15.closedX > form10.closedX + 2, `formGain 1.5 closedX ${form15.closedX} vs ${form10.closedX}`);
});

const ARCHETYPES = [
  { name: 'flat humanoid', mouth: { hingeV: 0.24, openGain: 1, formGain: 1, roundGain: 1, pressGain: 1, fallbackJawGain: 1 } },
  {
    name: 'wide muzzle, jaw-driven',
    mouth: { hingeV: 0.05, openGain: 1.3, formGain: 0.6, roundGain: 0.3, pressGain: 0.5, fallbackJawGain: 0 },
    layers: ['mouth_cavity', 'mouth_teeth', 'mouth_closed'],
    jawMesh: { dropPx: 14, pivotY: 336, width: 120 },
  },
  {
    name: 'narrow beak, front view',
    mouth: { hingeV: 0.5, openGain: 0.6, formGain: 0, roundGain: 0, pressGain: 0, fallbackJawGain: 0.3 },
    layers: ['mouth_cavity', 'mouth_closed'],
  },
  {
    name: 'slit or line',
    mouth: { hingeV: 0.24, openGain: 0, formGain: 0.6, roundGain: 0, pressGain: 0.5, fallbackJawGain: 0 },
    layers: ['mouth_closed'],
  },
  {
    name: 'masked or visor',
    mouth: { openGain: 0, formGain: 0, roundGain: 0, pressGain: 0, fallbackJawGain: 0 },
    layers: [],
  },
];

test('every archetype row from the RFC parses and renders finite vertices across the mouth range', async () => {
  const poses = [
    ...['REST', 'A', 'I', 'U', 'E', 'O'].map(vowel),
    params({ ParamMouthOpenY: 1, ParamMouthForm: -1, ParamMouthFunnel: 1, ParamMouthPucker: 1, ParamMouthX: 1,
      ParamMouthTongueOut: 1, ParamMouthPress: 1, ParamMouthShrug: 1, ParamMouthUpperUp: 1, ParamMouthLowerDown: 1 }),
  ];
  for (const a of ARCHETYPES) {
    const layers = a.layers ?? MOUTH_LAYERS;
    const r = await load(rig({ mouth: a.mouth, layers, jawMesh: a.jawMesh }));
    for (const [i, p] of poses.entries()) {
      const s = snapshot(r, p, ['face_base', ...layers]);
      for (const [id, { xy, opacity }] of Object.entries(s)) {
        assert.ok(xy.every(Number.isFinite) && Number.isFinite(opacity), `${a.name} pose ${i} ${id}`);
      }
    }
  }
});

function writeAuditRig(dir, extra) {
  fs.mkdirSync(path.join(dir, 'parts'), { recursive: true });
  const png = new PNG({ width: 16, height: 16 });
  png.data.fill(255);
  fs.writeFileSync(path.join(dir, 'parts', 'face_base.png'), PNG.sync.write(png));
  fs.writeFileSync(path.join(dir, 'rig.json'), JSON.stringify({
    schema: 2, canvasWidth: 256, canvasHeight: 320, eyeLCenter: [148, 80], eyeRCenter: [108, 80],
    parts: [{ id: 'face_base', group: 'head', src: './parts/face_base.png', bounds: { x: 100, y: 60, w: 16, h: 16 } }],
    ...extra,
  }));
}

test('audit-layers warns when mouth.fallbackJawGain is declared next to jawMesh', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mouth-profile-audit-'));
  try {
    const jawMesh = { dropPx: 10, pivotY: 70, width: 40 };
    const cases = [
      [{ jawMesh, mouth: { fallbackJawGain: 0 } }, true],
      [{ jawMesh, mouth: { openGain: 1.2 } }, false],
      [{ mouth: { fallbackJawGain: 0 } }, false],
    ];
    for (const [i, [extra, expected]] of cases.entries()) {
      const dir = path.join(root, String(i));
      writeAuditRig(dir, extra);
      const report = auditRigDirectory(dir);
      const hits = report.findings.filter((f) => f.ruleId === 'MOUTH_FALLBACK_JAW_WITH_JAW_MESH');
      assert.equal(hits.length, expected ? 1 : 0, JSON.stringify(extra));
      if (expected) {
        assert.equal(hits[0].severity, 'warning');
        assert.deepEqual(hits[0].measured, { fallbackJawGain: 0 });
        assert.ok(hits[0].remediation.length > 0);
        assert.equal(report.ok, true);
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
