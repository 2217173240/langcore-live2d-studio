import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';
import { evaluateAngleOpacity } from '../src/engine/head9Axis.ts';
import { blendPoutCoverage, mouthPoutCoverage } from '../src/engine/mouthJawDeform.ts';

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

function part(id, group, zIndex, bounds, extra = {}) {
  return {
    id, name: id, group, zIndex, pivot: [bounds.x + bounds.w / 2, bounds.y + bounds.h / 2],
    meshCols: 8, meshRows: 6, src: `./parts/${id}.png`, bounds, visible: true, opacity: 1, ...extra,
  };
}

const MOUTH = { x: 416, y: 338, w: 32, h: 20 };

function mouthRig({ pout = {}, withPout = true } = {}) {
  return {
    schema: 2,
    modelName: 'Pout Coverage',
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
      part('mouth_cavity', 'face', 20, MOUTH),
      part('mouth_closed', 'face', 21, { x: 416, y: 344, w: 32, h: 10 }),
      ...(withPout ? [part('mouth_pout', 'face', 22, { x: 420, y: 340, w: 24, h: 16 }, pout)] : []),
    ],
  };
}

async function loadRenderer(rig) {
  const win = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  const gl = stubGl();
  const canvas = {
    getContext: () => gl, clientWidth: 864, clientHeight: 1152, width: 0, height: 0,
    ownerDocument: { defaultView: win }, addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 864, height: 1152 }),
  };
  const r = new mod.Live2DWebGLRenderer(canvas);
  await r.loadRig(mod.parseRigManifest(rig, 'pout-coverage'));
  return r;
}

const OPTS = {
  showMeshWireframe: false, showPivots: false, showBounds: false, head9AxisEnabled: true,
  backgroundStyle: 'transparent', zoom: 1, panX: 0, panY: 0,
};

function vowel(id) {
  return { ...mod.createDefaultParams(), ...mod.VOWEL_PRESETS.find((v) => v.id === id).params };
}

function byId(r, id) {
  return r.parts.find((p) => p.meta.id === id);
}

function cavityWidth(r) {
  const d = r.getPartPositions('mouth_cavity').deformed;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < d.length; i += 2) {
    lo = Math.min(lo, d[i]);
    hi = Math.max(hi, d[i]);
  }
  return hi - lo;
}

test('only a drawn mouth_pout covers the open mouth, by its strongest opacity times angle fade', () => {
  const pout = (meta) => ({ meta: { visible: true, opacity: 1, ...meta } });
  const fade = { x: { minOpacity: 0, maxOpacity: 1, fadeOutStart: 10, fadeOutEnd: 20 } };
  assert.equal(mouthPoutCoverage([]), 0);
  assert.equal(
    mouthPoutCoverage([pout({ visible: false }), pout({ opacity: 0 }), pout({ opacity: 0.002 })]),
    0
  );
  assert.equal(mouthPoutCoverage([pout({ visible: false }), pout({})]), 1);
  assert.equal(mouthPoutCoverage([pout({ opacity: 0.4 }), pout({ opacity: 0.25 })]), 0.4);
  const half = evaluateAngleOpacity(fade, 15, 0, true);
  assert.ok(half > 0 && half < 1);
  assert.equal(mouthPoutCoverage([pout({ angleOpacity: fade })], 15, 0, true), half);
  assert.equal(mouthPoutCoverage([pout({ angleOpacity: fade })], 15, 0, false), 1);
  assert.equal(mouthPoutCoverage([pout({ clipBy: 'mask' })], 0, 0, true, () => false), 0);
  assert.equal(mouthPoutCoverage([pout({ clipBy: 'mask' })], 0, 0, true, () => true), 1);
});

test('blendPoutCoverage returns each endpoint unchanged and mixes linearly between', () => {
  for (const [a, b] of [[0.1 + 0.2, 0.3], [-0.45, 0.86], [0.38, 0.28]]) {
    assert.ok(Object.is(blendPoutCoverage(a, b, 1), a));
    assert.ok(Object.is(blendPoutCoverage(a, b, 0), b));
    assert.ok(Math.abs(blendPoutCoverage(a, b, 0.25) - (b + (a - b) * 0.25)) < 1e-15);
  }
});

test('fading mouth_pout opacity 1 -> 0 changes the open-mouth width continuously', async () => {
  const r = await loadRenderer(mouthRig());
  for (const id of ['U', 'O']) {
    const p = vowel(id);
    const widths = [];
    const steps = 200;
    for (let i = 0; i <= steps; i++) {
      r.updatePartState({ mouth_pout: { visible: true, opacity: 1 - i / steps } });
      r.render(p, OPTS);
      widths.push(cavityWidth(r));
    }
    const total = Math.abs(widths[steps] - widths[0]);
    assert.ok(total > 1, `${id}: pout and single-topology widths should differ (got ${total}px)`);
    let maxJump = 0;
    for (let i = 1; i <= steps; i++) maxJump = Math.max(maxJump, Math.abs(widths[i] - widths[i - 1]));
    // A yes/no switch moves the whole distance in one step; a blend spreads it out.
    assert.ok(maxJump <= total / 20, `${id}: width jumped ${maxJump}px of ${total}px in one ${1 / steps} opacity step`);
  }
});

test('zero coverage reproduces the rig without a pout and full coverage ignores partial extra layers', async () => {
  const withPout = await loadRenderer(mouthRig());
  const noPout = await loadRenderer(mouthRig({ withPout: false }));
  for (const id of ['A', 'U', 'O']) {
    const p = vowel(id);
    withPout.updatePartState({ mouth_pout: { visible: true, opacity: 0 } });
    withPout.render(p, OPTS);
    noPout.render(p, OPTS);
    for (const pid of ['mouth_cavity', 'mouth_closed', 'face_base']) {
      assert.deepEqual(
        Array.from(withPout.getPartPositions(pid).deformed),
        Array.from(noPout.getPartPositions(pid).deformed),
        `${id}/${pid}`
      );
    }
  }
});

test('restoring or hiding mouth_pout switches the opening on identical params', async () => {
  const r = await loadRenderer(mouthRig());
  const p = vowel('O');
  const cavity = byId(r, 'mouth_cavity');
  const pout = byId(r, 'mouth_pout');
  r.render(p, OPTS);
  assert.ok(pout.liveOpacity > 0.99 && cavity.liveOpacity < 0.01);
  r.updatePartState({ mouth_pout: { visible: false, opacity: 1 } });
  r.render(p, OPTS);
  assert.ok(cavity.liveOpacity > 0.99);
  r.updatePartState({ mouth_pout: { visible: true, opacity: 1 } });
  r.render(p, OPTS);
  assert.ok(pout.liveOpacity > 0.99 && cavity.liveOpacity < 0.01);
  r.updatePartState({ mouth_pout: { visible: true, opacity: 0.002 } });
  r.render(p, OPTS);
  assert.ok(cavity.liveOpacity > 0.99, `sub-threshold pout should fall back, got ${cavity.liveOpacity}`);
});

test('U/O use the current angle fade and clip mask when the pout replaces the cavity', async () => {
  const angleOpacity = { x: { fadeOutStart: 10, fadeOutEnd: 20 } };
  const r = await loadRenderer(mouthRig({ pout: { clipBy: 'face_base', angleOpacity } }));
  const cavity = byId(r, 'mouth_cavity');
  const pout = byId(r, 'mouth_pout');
  for (const id of ['U', 'O']) {
    const p = vowel(id);
    for (const angle of [10, 15, 20, 10]) {
      r.render({ ...p, ParamAngleX: angle }, OPTS);
      const fade = evaluateAngleOpacity(pout.meta.angleOpacity, angle, 0, true);
      assert.ok(Math.abs(pout.liveOpacity - fade) < 1e-12, `${id}@${angle}: pout ${pout.liveOpacity} vs ${fade}`);
      assert.ok(Math.abs(cavity.liveOpacity + pout.liveOpacity - 1) < 1e-12, `${id}@${angle}`);
    }
    for (const opacity of [0, 1]) {
      r.updatePartState({ face_base: { visible: true, opacity } });
      r.render({ ...p, ParamAngleX: 10 }, OPTS);
      assert.ok(Math.abs(cavity.liveOpacity - (1 - opacity)) < 1e-12, `${id} mask ${opacity}: ${cavity.liveOpacity}`);
    }
  }
});
