import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { createServer } from 'vite';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { auditRigDirectory } from '../scripts/rigkit/audit-layers.mjs';
import { createDefaultParams } from '../src/types/live2d.ts';

function makePart(id, extra = {}) {
  return {
    id,
    name: id,
    nameZh: id,
    group: 'body',
    src: `./parts/${id}.png`,
    zIndex: 10,
    pivot: [512, 600],
    bounds: { x: 400, y: 500, w: 224, h: 300 },
    meshCols: 4,
    meshRows: 4,
    visible: true,
    opacity: 1,
    ...extra,
  };
}

function rig(parts) {
  return {
    schema: 2,
    modelName: 'Synthetic clip',
    version: '1.0.0',
    canvasWidth: 1024,
    canvasHeight: 1536,
    headPivot: [512, 540],
    neckPivot: [512, 590],
    eyeLCenter: [576, 448],
    eyeRCenter: [448, 448],
    mouthCenter: [512, 520],
    bust: false,
    parts,
  };
}

test('a rig whose clipBy names a missing part still parses, and the audit reports CLIPBY_TARGET_MISSING', () => {
  const manifest = rig([
    makePart('body_inner', { bounds: { x: 0, y: 0, w: 8, h: 8 } }),
    makePart('patch_detail', { bounds: { x: 100, y: 0, w: 8, h: 8 }, clipBy: 'patch_mask' }),
  ]);
  assert.equal(parseRigManifest(manifest, 'synthetic_clip').parts.find((p) => p.id === 'patch_detail').clipBy, 'patch_mask');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipby-audit-'));
  try {
    fs.mkdirSync(path.join(dir, 'parts'));
    const png = new PNG({ width: 8, height: 8 });
    png.data.fill(255);
    for (const id of ['body_inner', 'patch_detail']) fs.writeFileSync(path.join(dir, 'parts', `${id}.png`), PNG.sync.write(png));
    fs.writeFileSync(path.join(dir, 'rig.json'), JSON.stringify(manifest));

    const result = auditRigDirectory(dir);
    const findings = result.findings.filter((f) => f.ruleId === 'CLIPBY_TARGET_MISSING');
    assert.equal(result.ok, false);
    assert.deepEqual(findings.map((f) => [f.severity, f.partIds]), [['error', ['patch_detail', 'patch_mask']]]);
    assert.match(findings[0].remediation, /clipBy/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createFakeWebGL2Canvas() {
  let nextId = 1;
  let activeUnit = 0;
  const boundByUnit = new Map();
  const drawnTextures = new Set();
  const gl = new Proxy(
    {
      TEXTURE0: 0x84c0,
      createShader: () => ({ id: nextId++ }),
      createProgram: () => ({ id: nextId++ }),
      getShaderParameter: () => true,
      getProgramParameter: () => true,
      getUniformLocation: (_prog, name) => ({ name }),
      createTexture: () => ({ id: nextId++ }),
      createBuffer: () => ({ id: nextId++ }),
      createVertexArray: () => ({ id: nextId++ }),
      createFramebuffer: () => ({ id: nextId++ }),
      activeTexture: (unit) => {
        activeUnit = unit - 0x84c0;
      },
      bindTexture: (_target, tex) => {
        boundByUnit.set(activeUnit, tex);
      },
      drawElements: () => {
        const tex = boundByUnit.get(0);
        if (tex) drawnTextures.add(tex);
      },
      getExtension: () => null,
      isContextLost: () => false,
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string' && /^[A-Z0-9_]+$/.test(prop)) return 1;
        return () => {};
      },
    },
  );
  const canvas = {
    width: 600,
    height: 800,
    clientWidth: 600,
    clientHeight: 800,
    ownerDocument: {
      defaultView: { devicePixelRatio: 1, addEventListener: () => {}, removeEventListener: () => {} },
    },
    getContext: (kind) => (kind === 'webgl2' ? gl : null),
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 800 }),
  };
  return { canvas, drawnTextures };
}

test('a part clipped by a hidden or fully transparent mask is not drawn, like an empty clip region', async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const oldImage = globalThis.Image;
  const oldWindow = globalThis.window;
  t.after(() => {
    if (oldImage === undefined) delete globalThis.Image;
    else globalThis.Image = oldImage;
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  });
  globalThis.Image = class FakeImage {
    width = 64;
    height = 64;
    set src(_url) {
      queueMicrotask(() => this.onload?.());
    }
  };
  globalThis.window = { devicePixelRatio: 1, addEventListener: () => {}, removeEventListener: () => {} };

  const { Live2DWebGLRenderer } = await vite.ssrLoadModule('/src/engine/webglRenderer.ts');
  const { canvas, drawnTextures } = createFakeWebGL2Canvas();
  const renderer = new Live2DWebGLRenderer(canvas);
  t.after(() => renderer.dispose());
  await renderer.loadRig(
    parseRigManifest(
      rig([
        makePart('body_inner', { zIndex: 1 }),
        makePart('patch_mask', { zIndex: 10 }),
        makePart('patch_detail', { zIndex: 11, clipBy: 'patch_mask' }),
        makePart('orphan_detail', { zIndex: 12, clipBy: 'mask_typo' }),
      ]),
      'synthetic_clip',
    ),
  );
  const detail = renderer.partMap.get('patch_detail').texture;
  const orphan = renderer.partMap.get('orphan_detail').texture;
  const params = createDefaultParams();
  const opts = { zoom: 1, panX: 0, panY: 0, wireframe: false, head9AxisEnabled: false };
  const drawDetail = (state) => {
    if (state) renderer.updatePartState(state);
    drawnTextures.clear();
    params.ParamAngleX += 0.5;
    renderer.render(params, opts);
    return drawnTextures.has(detail);
  };

  assert.equal(drawDetail(), true, 'drawn inside a visible mask');
  assert.equal(drawnTextures.has(orphan), false, 'a part clipped by a missing mask loads but is not drawn');
  assert.equal(drawDetail({ patch_mask: { visible: false, opacity: 1 } }), false, 'hidden mask hides the clipped part');
  assert.equal(drawDetail({ patch_mask: { visible: true, opacity: 1 } }), true, 'showing the mask brings the part back');
  assert.equal(drawDetail({ patch_mask: { visible: true, opacity: 0 } }), false, 'a fully transparent mask hides it too');
});
