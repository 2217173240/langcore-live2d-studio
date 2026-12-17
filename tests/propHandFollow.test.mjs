import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';

const WORKSPACE = path.resolve(import.meta.dirname, '..');
const saved = {};
let vite;
let mod;
let clockSec = 0;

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
  for (const k of ['Image', 'document', 'window', 'performance']) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  }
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
  Object.defineProperty(globalThis, 'performance', {
    value: { now: () => clockSec * 1000 },
    configurable: true,
    writable: true,
  });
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

function part(id, group, bounds, pivot, extra = {}) {
  return {
    id, name: id, group, zIndex: 10, pivot, meshCols: 8, meshRows: 12,
    src: `./parts/${id}.png`, bounds, visible: true, opacity: 1, ...extra,
  };
}

// arm_R hangs on the image left, arm_L on the image right; each hand ends near y = 820.
function heldPropRig(armPScale) {
  const arm = armPScale === undefined ? {} : { physicsScale: armPScale };
  return {
    schema: 2,
    modelName: 'Held Prop',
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
      part('body_inner', 'body', { x: 300, y: 300, w: 200, h: 500 }, [400, 320]),
      part('face_base', 'head', { x: 320, y: 120, w: 160, h: 170 }, [400, 260]),
      part('arm_R', 'body', { x: 180, y: 340, w: 140, h: 480 }, [300, 360], arm),
      part('arm_L', 'body', { x: 480, y: 340, w: 140, h: 480 }, [500, 360], arm),
      part('prop_rice_bowl', 'accessory', { x: 140, y: 740, w: 140, h: 120 }, [210, 760], { attach: 'hand' }),
      part('prop_hand_fan_L', 'accessory', { x: 540, y: 700, w: 90, h: 160 }, [585, 760]),
    ],
  };
}

async function loadRenderer(armPScale) {
  const win = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  const gl = stubGl();
  const canvas = {
    getContext: () => gl, clientWidth: 800, clientHeight: 1000, width: 0, height: 0,
    ownerDocument: { defaultView: win }, addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 1000 }),
  };
  const r = new mod.Live2DWebGLRenderer(canvas);
  await r.loadRig(mod.parseRigManifest(heldPropRig(armPScale), 'held-prop'));
  return r;
}

const OPTS = {
  showMeshWireframe: false, showPivots: false, showBounds: false, head9AxisEnabled: true,
  backgroundStyle: 'transparent', zoom: 1, panX: 0, panY: 0,
};

function render(r, timeSec, over) {
  clockSec = timeSec;
  r.render({ ...mod.createDefaultParams(), ...over }, OPTS);
}

// Hand-band arm vertices (bottom 10 % of the arm) move as one rigid piece. Fit that motion from two
// of them and return how far the prop's vertices land from where the hand would carry them.
function makeHandTracker(r, propId, armId) {
  const prop = r.parts.find((p) => p.meta.id === propId);
  const arm = r.parts.find((p) => p.meta.id === armId);
  const pb = prop.basePositions;
  const ab = arm.basePositions;
  const handY = arm.meta.bounds.y + arm.meta.bounds.h * 0.9;
  let a = -1;
  let c = -1;
  for (let j = 0; j < ab.length; j += 2) {
    if (ab[j + 1] < handY) continue;
    if (a < 0 || ab[j] < ab[a]) a = j;
    if (c < 0 || ab[j] > ab[c]) c = j;
  }
  assert.ok(a >= 0 && c !== a, 'arm mesh should have hand-band vertices');
  const restAng = Math.atan2(ab[c + 1] - ab[a + 1], ab[c] - ab[a]);
  return () => {
    const pd = prop.deformedPositions;
    const ad = arm.deformedPositions;
    const th = Math.atan2(ad[c + 1] - ad[a + 1], ad[c] - ad[a]) - restAng;
    const cs = Math.cos(th);
    const sn = Math.sin(th);
    let worst = 0;
    for (let i = 0; i < pb.length; i += 2) {
      const rx = pb[i] - ab[a];
      const ry = pb[i + 1] - ab[a + 1];
      const ex = ad[a] + rx * cs - ry * sn;
      const ey = ad[a + 1] + rx * sn + ry * cs;
      worst = Math.max(worst, Math.hypot(pd[i] - ex, pd[i + 1] - ey));
    }
    return worst;
  };
}

function propSnapshot(r, id) {
  return Array.from(r.parts.find((p) => p.meta.id === id).deformedPositions);
}

const SWING = Array.from({ length: 24 }, (_, f) => {
  const s = Math.sin((f / 24) * Math.PI * 2);
  return { ParamArmL: s, ParamArmR: -s, ParamRibbonSway: s * 0.4, ParamSkirtSway: -s * 0.3, ParamBodyAngleZ: s * 8 };
});

for (const armPScale of [undefined, 0.08]) {
  test(`held props stay on the holding hand through an arm swing (arm physicsScale ${armPScale ?? 1})`, async () => {
    const r = await loadRenderer(armPScale);
    const bowl = makeHandTracker(r, 'prop_rice_bowl', 'arm_R');
    const fan = makeHandTracker(r, 'prop_hand_fan_L', 'arm_L');
    let handTravel = 0;
    const arm = r.parts.find((p) => p.meta.id === 'arm_R');
    SWING.forEach((over, f) => {
      render(r, 3 + f / 30, over);
      assert.ok(bowl() < 0.5, `rice bowl left arm_R's hand by ${bowl().toFixed(2)}px at frame ${f}`);
      assert.ok(fan() < 0.5, `fan left arm_L's hand by ${fan().toFixed(2)}px at frame ${f}`);
      const i = arm.basePositions.length - 2;
      handTravel = Math.max(
        handTravel,
        Math.hypot(arm.deformedPositions[i] - arm.basePositions[i], arm.deformedPositions[i + 1] - arm.basePositions[i + 1])
      );
    });
    assert.ok(handTravel > 2, `the swing should move the hand (moved ${handTravel.toFixed(2)}px)`);
  });
}

test('a held prop has no motion of its own while the arm is still', async () => {
  const r = await loadRenderer();
  const pose = { ParamArmL: 0.6, ParamArmR: -0.4 };
  render(r, 1, pose);
  const early = propSnapshot(r, 'prop_rice_bowl');
  render(r, 1, { ...pose, ParamArmR: 0 });
  render(r, 7.3, pose);
  const late = propSnapshot(r, 'prop_rice_bowl');
  for (let i = 0; i < early.length; i++) {
    assert.ok(Math.abs(late[i] - early[i]) < 1e-3, `vertex ${i >> 1} drifted ${late[i] - early[i]}px with time alone`);
  }
});
