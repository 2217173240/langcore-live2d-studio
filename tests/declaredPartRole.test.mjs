import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';
import {
  DECLARED_PART_ROLES,
  PartRole,
  classifyPartRole,
  isDeclaredPartRole,
  isHead9AxisEligiblePart,
  resolvePartClassification,
} from '../src/engine/partRole.ts';
import { BustMode, classifyBustMode, computeUnifiedAnchors } from '../src/engine/rigAnchors.ts';
import { parseRigManifest } from '../src/characters/parseRig.ts';

const WORKSPACE = path.resolve(import.meta.dirname, '..');
const saved = {};
let vite;
let mod;

before(async () => {
  vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    logLevel: 'silent',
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

function makePart(id, group, zIndex, bounds, extra = {}) {
  return {
    id,
    name: id,
    nameZh: id,
    group,
    zIndex,
    pivot: [bounds.x + bounds.w * 0.5, bounds.y],
    meshCols: 6,
    meshRows: 6,
    src: `./parts/${id}.png`,
    bounds,
    visible: true,
    opacity: 1,
    ...extra,
  };
}

function makeRig(parts, extra = {}) {
  return {
    schema: 2,
    modelName: 'Declared Role Rig',
    version: '1.0.0',
    canvasWidth: 864,
    canvasHeight: 1152,
    headPivot: [432, 340],
    neckPivot: [432, 390],
    eyeLCenter: [472, 290],
    eyeRCenter: [392, 290],
    mouthCenter: [432, 345],
    bust: { left: [470, 520], right: [394, 520], radius: [48, 44], amount: 1.0 },
    parts,
    ...extra,
  };
}

async function loadRenderer(raw, packId = 'declared-role') {
  const win = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  const gl = stubGl();
  const canvas = {
    getContext: () => gl,
    clientWidth: 864,
    clientHeight: 1152,
    width: 0,
    height: 0,
    ownerDocument: { defaultView: win },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 864, height: 1152 }),
  };
  const r = new mod.Live2DWebGLRenderer(canvas);
  await r.loadRig(mod.parseRigManifest(raw, packId));
  return r;
}

const RENDER_OPTS = {
  showMeshWireframe: false,
  showPivots: false,
  showBounds: false,
  head9AxisEnabled: false,
  backgroundStyle: 'transparent',
  zoom: 1,
  panX: 0,
  panY: 0,
};

function activePose() {
  return {
    ...mod.createDefaultParams(),
    ParamAngleX: 16,
    ParamAngleY: -9,
    ParamAngleZ: 7,
    ParamBodyAngleX: 6,
    ParamBodyAngleY: -4,
    ParamBodyAngleZ: 5,
    ParamEyeLOpen: 0.85,
    ParamEyeROpen: 0.45,
    ParamEyeLSmile: 0.35,
    ParamEyeRSmile: 0.5,
    ParamEyeBallX: 0.6,
    ParamEyeBallY: -0.3,
    ParamEyeStarry: 0.75,
    ParamBrowLY: 0.4,
    ParamBrowRY: -0.35,
    ParamBrowLAngle: 0.3,
    ParamBrowRAngle: -0.4,
    ParamMouthOpenY: 0.7,
    ParamMouthForm: 0.45,
    ParamArmL: 0.55,
    ParamArmR: -0.65,
    ParamBreath: 0.75,
    ParamCatEarGlow: 1.25,
    ParamCatEarBounce: 0.5,
    ParamHairFront: 0.3,
    ParamHairSide1: 0.4,
    ParamHairSide2: -0.25,
    ParamHairBack1: -0.35,
    ParamHairBack2: 0.45,
    ParamSkirtSway: 0.6,
    ParamRibbonSway: -0.45,
    ParamTailSway: 0.5,
    ParamBustX: 0.4,
    ParamBustY: -0.35,
  };
}

function snapshotPart(renderer, partId) {
  const pos = renderer.getPartPositions(partId);
  const lp = renderer.partMap.get(partId);
  assert.ok(pos && lp, `expected loaded part "${partId}"`);
  return {
    xy: Array.from(pos.deformed),
    opacity: lp.liveOpacity,
    ledGlow: lp.liveLedGlow,
    sparkleBoost: lp.liveSparkleBoost,
    cheekBlush: lp.liveCheekBlush,
  };
}

test('explicit part.role routes neutral IDs to identical roles, flags, and deformations as conventionally named parts', async () => {
  const specs = [
    // [legacyId, neutralId, group, declaredRole, bounds, extra]
    ['tail', 'custom_mesh_01', 'body', 'tail', { x: 430, y: 720, w: 180, h: 240 }, { pivot: [440, 730] }],
    ['tail_glow', 'custom_mesh_02', 'body', 'tail_glow', { x: 470, y: 790, w: 120, h: 140 }, { pivot: [440, 730] }],
    ['sleeve_R_back', 'custom_mesh_03', 'body', 'hanging_sleeve_R', { x: 250, y: 420, w: 120, h: 290 }, { pivot: [340, 430] }],
    ['arm_R', 'custom_mesh_04', 'body', 'arm_limb_R', { x: 270, y: 410, w: 110, h: 310 }, { pivot: [355, 420] }],
    ['arm_L', 'custom_mesh_05', 'body', 'arm_limb_L', { x: 484, y: 410, w: 110, h: 310 }, { pivot: [509, 420] }],
    ['skirt_back', 'custom_mesh_06', 'body', 'skirt_back', { x: 300, y: 650, w: 264, h: 320 }, {}],
    ['body_inner', 'custom_mesh_07', 'body', 'body_inner', { x: 350, y: 360, w: 164, h: 420 }, {}],
    ['body_neck_choker', 'custom_mesh_08', 'accessory', 'body_neck', { x: 405, y: 350, w: 54, h: 48 }, {}],
    ['bodice_chest', 'custom_mesh_09', 'accessory', 'chest_accessory_soft', { x: 368, y: 460, w: 128, h: 130 }, {}],
    ['collar_back', 'custom_mesh_10', 'accessory', 'chest_accessory_back', { x: 380, y: 390, w: 104, h: 70 }, {}],
    ['brooch_center', 'custom_mesh_11', 'accessory', 'chest_accessory', { x: 412, y: 495, w: 40, h: 40 }, {}],
    ['skirt_pleated', 'custom_mesh_12', 'body', 'skirt_pleated', { x: 330, y: 670, w: 204, h: 240 }, {}],
    ['skirt_ribbon_center', 'custom_mesh_13', 'body', 'skirt_ribbon', { x: 290, y: 690, w: 50, h: 170 }, {}],
    ['face_base', 'custom_mesh_14', 'head', 'face_base', { x: 352, y: 220, w: 160, h: 165 }, {}],
    ['eye_L_sclera', 'custom_mesh_15', 'face', 'eye_sclera_L', { x: 454, y: 278, w: 36, h: 24 }, {}],
    ['eye_R_sclera', 'custom_mesh_16', 'face', 'eye_sclera_R', { x: 374, y: 278, w: 36, h: 24 }, {}],
    ['eye_L_iris', 'custom_mesh_17', 'face', 'eye_iris_L', { x: 460, y: 280, w: 24, h: 22 }, {}],
    ['eye_R_iris', 'custom_mesh_18', 'face', 'eye_iris_R', { x: 380, y: 280, w: 24, h: 22 }, {}],
    ['eye_L_iris_glow', 'custom_mesh_19', 'face', 'eye_iris_glow_L', { x: 462, y: 282, w: 20, h: 18 }, {}],
    ['brow_L', 'custom_mesh_20', 'face', 'brow_L', { x: 450, y: 256, w: 42, h: 12 }, {}],
    ['brow_R', 'custom_mesh_21', 'face', 'brow_R', { x: 372, y: 256, w: 42, h: 12 }, {}],
    ['mouth_cavity', 'custom_mesh_22', 'face', 'mouth_cavity', { x: 416, y: 336, w: 32, h: 20 }, {}],
    ['mouth_closed', 'custom_mesh_23', 'face', 'mouth_closed', { x: 416, y: 342, w: 32, h: 10 }, {}],
    ['hair_side_L', 'custom_mesh_24', 'hair', 'hair_side_L', { x: 492, y: 220, w: 72, h: 290 }, {}],
    ['hair_side_R', 'custom_mesh_25', 'hair', 'hair_side_R', { x: 300, y: 220, w: 72, h: 290 }, {}],
    ['hair_bangs', 'custom_mesh_26', 'hair', 'hair_bangs', { x: 350, y: 200, w: 164, h: 130 }, {}],
    ['cat_ear_L', 'custom_mesh_27', 'accessory', 'cat_ear_L', { x: 472, y: 150, w: 70, h: 80 }, { pivot: [485, 225] }],
    ['head_fin_R', 'custom_mesh_28', 'accessory', 'head_fin_R', { x: 312, y: 155, w: 70, h: 80 }, { pivot: [370, 225] }],
    ['maid_headdress', 'custom_mesh_29', 'accessory', 'maid_headdress', { x: 365, y: 175, w: 134, h: 48 }, { pivot: [432, 200] }],
    ['bow_head_R', 'custom_mesh_30', 'accessory', 'bow_head_R', { x: 340, y: 178, w: 54, h: 44 }, { pivot: [368, 200] }],
    ['bow_head_center', 'custom_mesh_31', 'accessory', 'bow_head', { x: 404, y: 172, w: 56, h: 40 }, { pivot: [432, 192] }],
  ];

  const legacyRaw = makeRig(
    specs.map(([legacyId, _neutralId, group, _role, bounds, extra], idx) =>
      makePart(legacyId, group, idx + 1, bounds, extra)
    )
  );
  const declaredRaw = makeRig(
    specs.map(([_legacyId, neutralId, group, role, bounds, extra], idx) =>
      makePart(neutralId, group, idx + 1, bounds, { ...extra, role })
    )
  );

  // Capabilities derived from declared roles match legacy ID-derived capabilities 100%
  const legacyManifest = parseRigManifest(legacyRaw, 'legacy-pack');
  const declaredManifest = parseRigManifest(declaredRaw, 'declared-pack');
  assert.deepEqual(declaredManifest.capabilities, legacyManifest.capabilities);
  assert.deepEqual(declaredManifest.capabilities, {
    ledGlow: true,
    tail: true,
    headFins: true,
    catEars: true,
    starryEyes: false,
    bust: true,
    head9Axis: false,
  });

  const legacyRenderer = await loadRenderer(legacyRaw, 'legacy-pack');
  const declaredRenderer = await loadRenderer(declaredRaw, 'declared-pack');

  // Verify every resolved role, bustMode, and sub-role flag matches between legacy and declared rigs
  for (const [legacyId, neutralId] of specs) {
    const lp = legacyRenderer.partMap.get(legacyId);
    const dp = declaredRenderer.partMap.get(neutralId);
    assert.equal(dp.role, lp.role, `${neutralId} role`);
    assert.equal(dp.sideSign, lp.sideSign, `${neutralId} sideSign`);
    assert.equal(dp.bustMode, lp.bustMode, `${neutralId} bustMode`);
    assert.equal(dp.isBowHead, lp.isBowHead, `${neutralId} isBowHead`);
    assert.equal(dp.isNeckSubPart, lp.isNeckSubPart, `${neutralId} isNeckSubPart`);
    assert.equal(dp.isIrisGlow, lp.isIrisGlow, `${neutralId} isIrisGlow`);
    assert.equal(dp.isTailGlow, lp.isTailGlow, `${neutralId} isTailGlow`);
    assert.equal(dp.isSkirtPanel, lp.isSkirtPanel, `${neutralId} isSkirtPanel`);
    assert.equal(dp.isSkirtRibbon, lp.isSkirtRibbon, `${neutralId} isSkirtRibbon`);
    assert.equal(dp.isPrimarySkirt, lp.isPrimarySkirt, `${neutralId} isPrimarySkirt`);
    assert.equal(dp.isBackLayer, lp.isBackLayer, `${neutralId} isBackLayer`);
    assert.equal(dp.isHangingSleeve, lp.isHangingSleeve, `${neutralId} isHangingSleeve`);
  }

  // Render an expressive pose at the exact same timestamp and assert bit-identical deformation
  const p = activePose();
  const origNow = performance.now.bind(performance);
  performance.now = () => 4250;
  try {
    legacyRenderer.render(p, RENDER_OPTS);
    declaredRenderer.render(p, RENDER_OPTS);
  } finally {
    performance.now = origNow;
  }

  for (const [legacyId, neutralId] of specs) {
    const leg = snapshotPart(legacyRenderer, legacyId);
    const dec = snapshotPart(declaredRenderer, neutralId);
    assert.deepEqual(dec, leg, `part "${neutralId}" (declared) must deform identically to "${legacyId}"`);
  }

  legacyRenderer.dispose();
  declaredRenderer.dispose();
});

test('skirt_panel declared role sets isSkirtPanel + isPrimarySkirt and expands unified skirt bounds on neutral IDs', () => {
  const neutralPanel = {
    id: 'custom_mesh_panel',
    group: 'body',
    role: 'skirt_panel',
    visible: true,
    bounds: { x: 260, y: 640, w: 344, h: 360 },
  };
  const neutralRibbon = {
    id: 'custom_mesh_ribbon',
    group: 'body',
    role: 'skirt_ribbon',
    visible: true,
    bounds: { x: 100, y: 500, w: 60, h: 200 },
  };
  const panelCls = resolvePartClassification(neutralPanel);
  const ribbonCls = resolvePartClassification(neutralRibbon);

  assert.equal(panelCls.role, PartRole.CLOTH_SWAY);
  assert.equal(panelCls.isSkirtPanel, true);
  assert.equal(panelCls.isPrimarySkirt, true);
  assert.equal(ribbonCls.role, PartRole.CLOTH_SWAY);
  assert.equal(ribbonCls.isSkirtRibbon, true);
  assert.equal(ribbonCls.isPrimarySkirt, false);

  const parts = [
    { ...panelCls, rootX: 432, rootY: 640, meta: neutralPanel },
    { ...ribbonCls, rootX: 130, rootY: 500, meta: neutralRibbon },
  ];
  const anchors = computeUnifiedAnchors(
    {
      canvasWidth: 864,
      canvasHeight: 1152,
      headPivot: [432, 340],
      neckPivot: [432, 390],
      eyeLCenter: [472, 290],
      eyeRCenter: [392, 290],
    },
    parts,
    new Map(parts.map((p) => [p.meta.id, p]))
  );
  assert.equal(anchors.hasSkirtBounds, true);
  assert.equal(anchors.skirtX, 260);
  assert.equal(anchors.skirtY, 640);
  assert.equal(anchors.skirtW, 344);
  assert.equal(anchors.skirtH, 360);
});

test('explicit part.role bypasses contradictory ID heuristics, supports pendant + opacity normalization + head9Axis eligibility', () => {
  // Contradictory ID containing every legacy trigger token must obey declared role only
  const overridden = resolvePartClassification({
    id: 'skirt_panel_back_neck_iris_glow_bow_head_L',
    group: 'face',
    role: 'body_inner',
    attach: 'head',
  });
  assert.equal(overridden.role, PartRole.BODY_INNER);
  assert.equal(overridden.sideSign, 0);
  assert.equal(overridden.isBowHead, false);
  assert.equal(overridden.isNeckSubPart, false);
  assert.equal(overridden.isIrisGlow, false);
  assert.equal(overridden.isTailGlow, false);
  assert.equal(overridden.isSkirtPanel, false);
  assert.equal(overridden.isSkirtRibbon, false);
  assert.equal(overridden.isBackLayer, false);
  assert.equal(overridden.isHangingSleeve, false);
  assert.equal(overridden.isSoftChestAccessory, false);
  assert.equal(overridden.isPrimarySkirt, false);
  assert.equal(isHead9AxisEligiblePart({ id: 'hair_bangs', group: 'hair', role: 'body_inner' }), false);
  assert.equal(isHead9AxisEligiblePart({ id: 'body_inner', group: 'body', role: 'hair_bangs' }), true);

  // Bust classification uses resolved role flags instead of re-parsing IDs
  const bust = { left: [470, 520], right: [394, 520], radius: [48, 44], amount: 1, explicit: true };
  const chestBox = { x: 370, y: 470, w: 124, h: 110 };
  assert.equal(
    classifyBustMode(
      PartRole.CHEST_ACCESSORY,
      { id: 'custom_mesh_01', group: 'accessory', role: 'chest_accessory_soft', bounds: chestBox },
      bust
    ),
    BustMode.SOFT
  );
  assert.equal(
    classifyBustMode(
      PartRole.CHEST_ACCESSORY,
      { id: 'bodice_fake_rigid', group: 'accessory', role: 'chest_accessory', bounds: chestBox },
      bust
    ),
    BustMode.RIGID
  );

  // Neutral IDs with eye_closed / eye_starry / mouth_tongue_out normalize opacity 0 -> 1,
  // and neutral ID with role: "pendant" allows pivot === grip.at
  const parsed = parseRigManifest(
    makeRig([
      makePart('custom_ear', 'head', 1, { x: 320, y: 260, w: 40, h: 60 }, { role: 'ear_R' }),
      makePart('custom_charm', 'accessory', 2, { x: 325, y: 300, w: 30, h: 80 }, {
        role: 'pendant',
        pivot: [340, 310],
        grip: { part: 'custom_ear', at: [340, 310] },
      }),
      makePart('custom_closed', 'face', 3, { x: 454, y: 278, w: 36, h: 24 }, { role: 'eye_closed_L', opacity: 0 }),
      makePart('custom_star', 'face', 4, { x: 374, y: 278, w: 36, h: 24 }, { role: 'eye_starry_R', opacity: 0 }),
      makePart('custom_blep', 'face', 5, { x: 416, y: 340, w: 32, h: 20 }, { role: 'mouth_tongue_out', opacity: 0 }),
    ]),
    'neutral-special'
  );
  assert.equal(parsed.parts.find((p) => p.id === 'custom_closed')?.opacity, 1);
  assert.equal(parsed.parts.find((p) => p.id === 'custom_star')?.opacity, 1);
  assert.equal(parsed.parts.find((p) => p.id === 'custom_blep')?.opacity, 1);
  assert.equal(parsed.capabilities.starryEyes, true);
});

test('parseRigManifest rejects invalid part.role values cleanly', () => {
  const invalidValues = [
    '',
    'super_hair',
    'tail_left',
    'eye_L_iris',
    'BODY_INNER',
    'face_base_L',
    'body_inner_R',
    'skirt_pleated_L',
    'mouth_cavity_R',
    123,
    true,
    null,
    {},
    ['hair_bangs'],
  ];
  for (const bad of invalidValues) {
    assert.equal(isDeclaredPartRole(bad), false, `expected invalid: ${JSON.stringify(bad)}`);
    const raw = makeRig([
      makePart('custom_mesh_01', 'body', 1, { x: 360, y: 400, w: 140, h: 200 }, { role: bad }),
    ]);
    assert.throws(
      () => parseRigManifest(raw, 'bad-role'),
      /Invalid part role.*custom_mesh_01/,
      `expected parseRigManifest to reject role=${JSON.stringify(bad)}`
    );
  }
  assert.ok(DECLARED_PART_ROLES.length >= 100);
});

test('omitted part.role falls back to legacy inference and keeps contentHash unchanged while declared role alters it', () => {
  const baseRaw = makeRig([
    makePart('body_inner', 'body', 1, { x: 350, y: 360, w: 164, h: 420 }),
    makePart('hair_bangs', 'hair', 2, { x: 350, y: 200, w: 164, h: 130 }),
  ]);
  const baseParsed = parseRigManifest(baseRaw, 'hash-test');
  assert.equal('role' in baseParsed.parts[0], false);
  assert.deepEqual(classifyPartRole(baseParsed.parts[0]), {
    role: PartRole.BODY_INNER,
    sideSign: 0,
    isExactId: true,
  });

  // Explicit role changes contentHash so cache/CDN invalidates cleanly
  const withRoleRaw = makeRig([
    makePart('body_inner', 'body', 1, { x: 350, y: 360, w: 164, h: 420 }, { role: 'body_inner' }),
    makePart('hair_bangs', 'hair', 2, { x: 350, y: 200, w: 164, h: 130 }),
  ]);
  const withRoleParsed = parseRigManifest(withRoleRaw, 'hash-test');
  assert.equal(withRoleParsed.parts[0].role, 'body_inner');
  assert.notEqual(withRoleParsed.contentHash, baseParsed.contentHash);

  const differentRoleRaw = makeRig([
    makePart('body_inner', 'body', 1, { x: 350, y: 360, w: 164, h: 420 }, { role: 'body_generic' }),
    makePart('hair_bangs', 'hair', 2, { x: 350, y: 200, w: 164, h: 130 }),
  ]);
  const differentRoleParsed = parseRigManifest(differentRoleRaw, 'hash-test');
  assert.notEqual(differentRoleParsed.contentHash, withRoleParsed.contentHash);
});
