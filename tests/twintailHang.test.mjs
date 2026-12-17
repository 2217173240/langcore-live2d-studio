import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';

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

function part(id, group, bounds, pivot) {
  return {
    id, name: id, group, zIndex: 10, pivot, meshCols: 6, meshRows: 12,
    src: `./parts/${id}.png`, bounds, visible: true, opacity: 1,
  };
}

// The braid hangs from a hair tie beside the head; its tip sits `braidLen` px below the tie.
function twinTailRig(braidLen) {
  const tieY = 200;
  return {
    schema: 2,
    modelName: 'Twin Tail Hang',
    version: '1.0.0',
    canvasWidth: 800,
    canvasHeight: 1000,
    headPivot: [400, 260],
    neckPivot: [400, 300],
    eyeLCenter: [440, 200],
    eyeRCenter: [360, 200],
    mouthCenter: [400, 250],
    bust: false,
    parts: [
      part('face_base', 'head', { x: 320, y: 120, w: 160, h: 170 }, [400, 260]),
      part('twintail_L', 'hair', { x: 500, y: tieY, w: 60, h: braidLen }, [530, tieY]),
      part('twintail_R', 'hair', { x: 240, y: tieY, w: 60, h: braidLen }, [270, tieY]),
    ],
  };
}

async function loadRenderer(braidLen) {
  const win = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  const gl = stubGl();
  const canvas = {
    getContext: () => gl, clientWidth: 800, clientHeight: 1000, width: 0, height: 0,
    ownerDocument: { defaultView: win }, addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 1000 }),
  };
  const r = new mod.Live2DWebGLRenderer(canvas);
  await r.loadRig(mod.parseRigManifest(twinTailRig(braidLen), 'twintail-hang'));
  return r;
}

const OPTS = {
  showMeshWireframe: false, showPivots: false, showBounds: false, head9AxisEnabled: true,
  backgroundStyle: 'transparent', zoom: 1, panX: 0, panY: 0,
};

function pose(r, over) {
  const p = { ...mod.createDefaultParams(), ...over };
  r.render(p, OPTS);
  const out = {};
  for (const pt of r.parts) out[pt.meta.id] = { base: pt.basePositions, def: Array.from(pt.deformedPositions) };
  return out;
}

// Angle of the segment from the top row's centroid to the bottom row's centroid (0 = straight down).
function chordAngle({ base, def }) {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 1; i < base.length; i += 2) {
    lo = Math.min(lo, base[i]);
    hi = Math.max(hi, base[i]);
  }
  const centroid = (y) => {
    let x = 0, yy = 0, n = 0;
    for (let i = 0; i < base.length; i += 2) {
      if (Math.abs(base[i + 1] - y) < 1e-3) {
        x += def[i];
        yy += def[i + 1];
        n++;
      }
    }
    return [x / n, yy / n];
  };
  const [rx, ry] = centroid(lo);
  const [tx, ty] = centroid(hi);
  return Math.atan2(tx - rx, ty - ry);
}

for (const braidLen of [140, 520]) {
  test(`a ${braidLen}px twin tail hangs part-way toward gravity under head roll`, async () => {
    const r = await loadRenderer(braidLen);
    const rest = pose(r, {});
    const rolled = pose(r, { ParamAngleZ: 20 });
    const rigid = chordAngle(rolled.face_base) - chordAngle(rest.face_base);
    assert.ok(Math.abs(rigid) > 0.1, `head roll should rotate the face (got ${rigid})`);
    for (const id of ['twintail_L', 'twintail_R']) {
      const turn = chordAngle(rolled[id]) - chordAngle(rest[id]);
      const hang = 1 - turn / rigid;
      assert.ok(hang >= 0.4 && hang <= 0.8, `${id} (${braidLen}px) hang ${hang.toFixed(3)} should be within [0.4, 0.8]`);
    }
  });
}
