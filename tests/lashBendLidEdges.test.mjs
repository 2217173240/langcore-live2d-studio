import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';

const WORKSPACE = path.resolve(import.meta.dirname, '..');
const saved = {};
let vite;
let mod;

const SCLERA = { w: 48, h: 32 };

// A soft-edged ellipse, so the white's top and bottom edges change from column to column.
function scleraAlpha(w, h) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const u = ((i + 0.5) / w) * 2 - 1;
      const v = ((j + 0.5) / h) * 2 - 1;
      const a = Math.max(0, Math.min(1, (1 - Math.sqrt(u * u + v * v)) * 6));
      d.fill(255, (j * w + i) * 4, (j * w + i) * 4 + 3);
      d[(j * w + i) * 4 + 3] = Math.round(a * 255);
    }
  }
  return d;
}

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
    set src(url) {
      this.sclera = url.includes('sclera');
      this.naturalWidth = this.width = this.sclera ? SCLERA.w : 64;
      this.naturalHeight = this.height = this.sclera ? SCLERA.h : 64;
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
      getContext: () => {
        let img = null;
        return {
          drawImage(i) {
            img = i;
          },
          getImageData: (_x, _y, w, h) => ({
            data: img?.sclera ? scleraAlpha(w, h) : new Uint8ClampedArray(w * h * 4).fill(255),
          }),
        };
      },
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
    meshCols: 8, meshRows: 4, src: `./parts/${id}.png`, bounds, visible: true, opacity: 1,
  };
}

function eyeRig(modelName = 'Lash Bend') {
  return {
    schema: 2,
    modelName,
    version: '1.0.0',
    canvasWidth: 864,
    canvasHeight: 1152,
    headPivot: [432, 330],
    neckPivot: [432, 400],
    eyeLCenter: [470, 280],
    eyeRCenter: [394, 280],
    mouthCenter: [432, 348],
    bust: false,
    parts: [
      part('face_base', 'head', 10, { x: 350, y: 210, w: 164, h: 170 }),
      part('eye_L_sclera', 'face', 20, { x: 452, y: 268, w: 36, h: 24 }),
      part('eye_L_lashes_upper', 'face', 21, { x: 446, y: 260, w: 48, h: 14 }),
      part('eye_L_lashes_lower', 'face', 22, { x: 450, y: 286, w: 40, h: 8 }),
    ],
  };
}

const OPTS = {
  showMeshWireframe: false, showPivots: false, showBounds: false, head9AxisEnabled: true,
  backgroundStyle: 'transparent', zoom: 1, panX: 0, panY: 0,
};

function newRenderer() {
  const win = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  const gl = stubGl();
  return new mod.Live2DWebGLRenderer({
    getContext: () => gl, clientWidth: 864, clientHeight: 1152, width: 0, height: 0,
    ownerDocument: { defaultView: win }, addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 864, height: 1152 }),
  });
}

const LASH_BEND = { bangsShadow: { alpha: 0.2, offsetY: 11 }, lashBend: true };

function lashes(r) {
  const now = performance.now;
  performance.now = () => 1000;
  try {
    r.render({ ...mod.createDefaultParams(), ParamEyeLOpen: 0.3, ParamEyeLSmile: 0.4 }, OPTS);
  } finally {
    performance.now = now;
  }
  const at = (id, i) => Array.from(r.getPartPositions(id).deformed.subarray(2 * i, 2 * i + 2));
  // Upper: a middle and a wing vertex on the top row; lower: a middle vertex on the bottom row.
  return [...at('eye_L_lashes_upper', 4), ...at('eye_L_lashes_upper', 8), ...at('eye_L_lashes_lower', 40)];
}

// Recorded on the build that looked the eye white up per vertex.
const GOLDEN = [470, 268.6012878417969, 494, 258.752685546875, 470, 283.6486511230469];

function assertClose(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) <= 1e-12 * Math.max(1, Math.abs(expected[i])),
      `component ${i}: ${actual[i]} vs ${expected[i]}`);
  }
}

test('bent lashes follow the eye white edges as before', async () => {
  const r = newRenderer();
  await r.loadRig(mod.parseRigManifest(eyeRig(), 'lash-bend'), LASH_BEND);
  const bent = lashes(r);
  assertClose(bent, GOLDEN);

  const flat = newRenderer();
  await flat.loadRig(mod.parseRigManifest(eyeRig(), 'lash-bend'));
  const unbent = lashes(flat);
  assert.ok(bent.some((v, i) => Math.abs(v - unbent[i]) > 0.5), 'lashBend moves the lashes');
});

test('switching back to a cached rig keeps its eye white edges', async () => {
  const r = newRenderer();
  const manifest = mod.parseRigManifest(eyeRig(), 'lash-bend');
  await r.loadRig(manifest, LASH_BEND);
  await r.loadRig(mod.parseRigManifest(eyeRig('Other'), 'other'));
  await r.loadRig(manifest, LASH_BEND);
  assertClose(lashes(r), GOLDEN);
});
