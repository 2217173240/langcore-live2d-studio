import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';
import { Live2DPhysicsEngine } from '../src/engine/physics.ts';
import {
  createArticulatedArmFrame,
  prepareArticulatedArmFrameInto,
} from '../src/engine/armKinematics.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

const WORKSPACE = path.resolve(import.meta.dirname, '..');

const QUIET_PHYSICS = {
  enabled: true,
  hairStiffness: 1.0,
  hairDamping: 0.72,
  eyeJellyIntensity: 1.15,
  clothIntensity: 1.15,
  earBounce: 1.1,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: false,
  breathSpeed: 1.0,
  breathAmp: 1.0,
  autoBlink: false,
  blinkInterval: 3.4,
  ledPulse: false,
};

function stepDeltaSeries(hz, paramKey, delta, channels, seconds = 2.0, tuning = undefined) {
  const run = (val) => {
    const engine = new Live2DPhysicsEngine();
    if (tuning) engine.setChainTuning(tuning);
    const input = createDefaultParams();
    for (let i = 0; i < Math.round(0.5 * hz); i++) engine.update(1 / hz, input, QUIET_PHYSICS, false);
    input[paramKey] += val;
    const out = Object.fromEntries(channels.map((c) => [c, []]));
    for (let i = 0; i < Math.round(seconds * hz); i++) {
      const frame = engine.update(1 / hz, input, QUIET_PHYSICS, false);
      for (const c of channels) out[c].push(frame[c]);
    }
    return out;
  };
  const a = run(delta);
  const b = run(0);
  return Object.fromEntries(channels.map((c) => [c, a[c].map((v, i) => v - b[c][i])]));
}

function peakAbs(arr) {
  let m = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = Math.abs(arr[i]);
    if (v > m) m = v;
  }
  return m;
}

test('E1 isolation: pure head yaw leaves skirt, ribbon, and both arm chains completely undisturbed', () => {
  const channels = [
    'ParamSkirtSway',
    'ParamRibbonSway',
    'ParamArmLSway1',
    'ParamArmLSway2',
    'ParamArmRSway1',
    'ParamArmRSway2',
  ];
  const res = stepDeltaSeries(60, 'ParamAngleX', 30, channels, 2.0);
  for (const ch of channels) {
    assert.ok(peakAbs(res[ch]) < 1e-6, `expected ${ch} isolated from pure ParamAngleX, got peak ${peakAbs(res[ch])}`);
  }
});

test('torso yaw couples subtly into side/back hair and drives both arms with matching body-inertia polarity', () => {
  const channels = ['ParamHairSide2', 'ParamHairBack2', 'ParamArmLSway1', 'ParamArmRSway1'];
  const res = stepDeltaSeries(60, 'ParamBodyAngleX', 10, channels, 2.0);
  assert.ok(peakAbs(res.ParamHairSide2) > 0.08, `expected ParamHairSide2 > 0.08 on BodyAngleX step, got ${peakAbs(res.ParamHairSide2)}`);
  assert.ok(peakAbs(res.ParamHairBack2) > 0.08, `expected ParamHairBack2 > 0.08 on BodyAngleX step, got ${peakAbs(res.ParamHairBack2)}`);
  assert.ok(res.ParamArmLSway1[0] < -0.02, `expected ParamArmLSway1 initial -X lag, got ${res.ParamArmLSway1[0]}`);
  assert.ok(res.ParamArmRSway1[0] < -0.02, `expected ParamArmRSway1 initial -X lag, got ${res.ParamArmRSway1[0]}`);
  assert.ok(Math.abs(res.ParamArmLSway1[0] - res.ParamArmRSway1[0]) < 1e-6, 'L/R arms should receive symmetric body inertia');
});

test('arm pendulum chains lag behind motion with symmetric L/R signs and 60 vs 144 Hz invariance', () => {
  const channels = ['ParamArmLSway1', 'ParamArmLSway2', 'ParamArmRSway1', 'ParamArmRSway2'];
  const left60 = stepDeltaSeries(60, 'ParamArmL', 1.0, channels, 1.5);
  const left144 = stepDeltaSeries(144, 'ParamArmL', 1.0, channels, 1.5);
  const right60 = stepDeltaSeries(60, 'ParamArmR', 1.0, channels, 1.5);
  const right144 = stepDeltaSeries(144, 'ParamArmR', 1.0, channels, 1.5);

  // Left arm (+ParamArmL swings toward +X) lags negatively; right arm stays untouched.
  assert.ok(left60.ParamArmLSway1[0] < -0.02, `expected ParamArmLSway1[0] < -0.02, got ${left60.ParamArmLSway1[0]}`);
  assert.ok(left60.ParamArmLSway2[0] < -0.01, `expected ParamArmLSway2[0] < -0.01, got ${left60.ParamArmLSway2[0]}`);
  assert.ok(Math.min(...left60.ParamArmLSway1) < -0.1, `expected ParamArmLSway1 peak < -0.1, got ${Math.min(...left60.ParamArmLSway1)}`);
  assert.ok(Math.min(...left60.ParamArmLSway2) < -0.1, `expected ParamArmLSway2 peak < -0.1, got ${Math.min(...left60.ParamArmLSway2)}`);
  assert.ok(peakAbs(left60.ParamArmRSway1) < 1e-6 && peakAbs(left60.ParamArmRSway2) < 1e-6, 'ParamArmL must not leak into armR');

  // Right arm (+ParamArmR swings toward -X) lags positively; left arm stays untouched.
  assert.ok(right60.ParamArmRSway1[0] > 0.02, `expected ParamArmRSway1[0] > 0.02, got ${right60.ParamArmRSway1[0]}`);
  assert.ok(right60.ParamArmRSway2[0] > 0.01, `expected ParamArmRSway2[0] > 0.01, got ${right60.ParamArmRSway2[0]}`);
  assert.ok(Math.max(...right60.ParamArmRSway1) > 0.1, `expected ParamArmRSway1 peak > 0.1, got ${Math.max(...right60.ParamArmRSway1)}`);
  assert.ok(Math.max(...right60.ParamArmRSway2) > 0.1, `expected ParamArmRSway2 peak > 0.1, got ${Math.max(...right60.ParamArmRSway2)}`);
  assert.ok(peakAbs(right60.ParamArmLSway1) < 1e-6 && peakAbs(right60.ParamArmLSway2) < 1e-6, 'ParamArmR must not leak into armL');

  // Peak amplitudes stay within 5% between 60 Hz and 144 Hz.
  for (const ch of ['ParamArmLSway1', 'ParamArmLSway2']) {
    const p60 = peakAbs(left60[ch]);
    const p144 = peakAbs(left144[ch]);
    assert.ok(Math.abs(p144 - p60) / p60 < 0.05, `${ch} peak drifted >5% between 60 Hz (${p60}) and 144 Hz (${p144})`);
  }
  for (const ch of ['ParamArmRSway1', 'ParamArmRSway2']) {
    const p60 = peakAbs(right60[ch]);
    const p144 = peakAbs(right144[ch]);
    assert.ok(Math.abs(p144 - p60) / p60 < 0.05, `${ch} peak drifted >5% between 60 Hz (${p60}) and 144 Hz (${p144})`);
  }

  // Disabling physics resets arm sway cleanly to zero.
  const engine = new Live2DPhysicsEngine();
  const input = createDefaultParams();
  engine.update(1 / 60, input, QUIET_PHYSICS, false);
  input.ParamArmL = 1;
  input.ParamArmR = 1;
  const active = engine.update(1 / 60, input, QUIET_PHYSICS, false);
  assert.ok(Math.abs(active.ParamArmLSway1) > 0.02 && Math.abs(active.ParamArmRSway1) > 0.02);
  const off = engine.update(1 / 60, input, { ...QUIET_PHYSICS, enabled: false }, false);
  for (const ch of channels) assert.equal(off[ch], 0, `${ch} should reset to 0 when physics disabled`);
});

test('arm kinematics gives clear outward forearm swing and subtle inward wrist relaxation', () => {
  const frame = createArticulatedArmFrame();
  // Outward raise (+1): upper (-0.19 rad) + elbow (+0.11 rad) => net forearm swing ~4.58 deg (> 4 deg).
  prepareArticulatedArmFrameInto(500, 360, 340, 480, 560, 500, 360, 0, 1.0, 1, 0.5, 0, 0, 1, frame);
  const upperRad = Math.atan2(frame.su, frame.cu);
  const netForearmDeg = (Math.abs(upperRad + frame.elbowAngle) * 180) / Math.PI;
  assert.ok(netForearmDeg > 4.0, `expected outward forearm swing > 4 deg, got ${netForearmDeg.toFixed(2)} deg`);

  // Inward swing (-0.8): wrist should relax rather than freezing at 0.
  prepareArticulatedArmFrameInto(500, 360, 340, 480, 560, 500, 360, 0, -0.8, 1, 0.5, 0, 0, 1, frame);
  assert.ok(Math.abs(frame.wristAngle) > 0.05, `expected inward wrist relaxation > 0.05 rad, got ${frame.wristAngle}`);
});

// ---- Renderer headless deformation tests (single-pack safe, synthetic rig) ----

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

function makePart(id, group, bounds, pivot, extra = {}) {
  return {
    id,
    name: id,
    group,
    zIndex: 10,
    pivot,
    meshCols: 8,
    meshRows: 12,
    src: `./parts/${id}.png`,
    bounds,
    visible: true,
    opacity: 1,
    ...extra,
  };
}

function syntheticCohesionRig() {
  // Non-faceTurn, unpinned rig with full-body LOWER_BODY reaching below fBodyPivotY = 0.88 * 1000 = 880.
  return {
    schema: 2,
    modelName: 'Cohesion Test Rig',
    version: '1.0.0',
    canvasWidth: 800,
    canvasHeight: 1000,
    headPivot: [400, 260],
    neckPivot: [400, 310],
    eyeLCenter: [440, 200],
    eyeRCenter: [360, 200],
    mouthCenter: [400, 250],
    bust: false,
    parts: [
      makePart('leg_L', 'body', { x: 310, y: 620, w: 180, h: 360 }, [400, 880], { meshCols: 8, meshRows: 16 }),
      makePart('body_inner', 'body', { x: 320, y: 260, w: 160, h: 385 }, [400, 310], { meshCols: 10, meshRows: 24 }),
      makePart('neck_shadow', 'body', { x: 368, y: 274, w: 64, h: 42 }, [400, 280], { meshCols: 8, meshRows: 8 }),
      makePart('body_neck_choker', 'body', { x: 360, y: 292, w: 80, h: 36 }, [400, 310], { meshCols: 6, meshRows: 8 }),
      makePart('face_base', 'head', { x: 320, y: 120, w: 160, h: 160 }, [400, 260], { meshCols: 10, meshRows: 12 }),
      makePart('arm_L', 'body', { x: 480, y: 340, w: 120, h: 360 }, [500, 360]),
      makePart('sleeve_L_back', 'body', { x: 480, y: 340, w: 120, h: 360 }, [500, 360]),
    ],
  };
}

const OPTS = {
  showMeshWireframe: false,
  showPivots: false,
  showBounds: false,
  head9AxisEnabled: true,
  backgroundStyle: 'transparent',
  zoom: 1,
  panX: 0,
  panY: 0,
};

async function loadSyntheticRenderer(renderConfig) {
  const win = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  const gl = stubGl();
  const canvas = {
    getContext: () => gl,
    clientWidth: 800,
    clientHeight: 1000,
    width: 0,
    height: 0,
    ownerDocument: { defaultView: win },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 1000 }),
  };
  const r = new mod.Live2DWebGLRenderer(canvas);
  await r.loadRig(mod.parseRigManifest(syntheticCohesionRig(), 'cohesion'), renderConfig);
  return r;
}

function renderPose(r, over, t = 1.0) {
  clockSec = t;
  r.render({ ...mod.createDefaultParams(), ...over }, OPTS);
}

test('LOWER_BODY pins ankles/soles to 0.00 px under BodyAngleZ/X, Breath, and 6DoF BodyPosX/Y/Z without fold-over', async () => {
  const r = await loadSyntheticRenderer();
  const lower = r.parts.find((p) => p.meta.id === 'leg_L');
  const pivotY = 1000 * 0.88; // fBodyPivotY = 880

  const poses = [
    { ParamBodyAngleZ: 10 },
    { ParamBodyAngleZ: -10 },
    { ParamBodyAngleX: 12, ParamBreath: 1 },
    { ParamBodyPosX: 0.6, ParamBodyPosY: 0.5, ParamBodyPosZ: 0.6 },
    { ParamBodyPosX: -0.6, ParamBodyPosY: -0.5, ParamBodyPosZ: -0.6, ParamBodyAngleZ: 10 },
  ];

  for (const pose of poses) {
    renderPose(r, pose);
    let maxSoleSlip = 0;
    let maxThighMove = 0;
    const base = lower.basePositions;
    const def = lower.deformedPositions;
    for (let i = 0; i < base.length; i += 2) {
      const slip = Math.hypot(def[i] - base[i], def[i + 1] - base[i + 1]);
      if (base[i + 1] >= pivotY - 1e-4) {
        if (slip > maxSoleSlip) maxSoleSlip = slip;
      } else if (base[i + 1] <= 660) {
        if (slip > maxThighMove) maxThighMove = slip;
      }
    }
    assert.ok(maxSoleSlip < 1e-3, `expected 0.00 px sole slip for ${JSON.stringify(pose)}, got ${maxSoleSlip.toFixed(4)} px`);
    if (pose.ParamBodyAngleZ || pose.ParamBodyPosX || pose.ParamBodyPosZ) {
      assert.ok(maxThighMove > 1.0, `expected upper thighs to follow pelvis for ${JSON.stringify(pose)}, got ${maxThighMove.toFixed(2)} px`);
    }

    // Verify monotonicity along every vertical mesh column (no fold-over).
    const cols = lower.grid.cols + 1;
    const rows = lower.grid.rows + 1;
    for (let c = 0; c < cols; c++) {
      for (let row = 1; row < rows; row++) {
        const yPrev = def[((row - 1) * cols + c) * 2 + 1];
        const yCur = def[(row * cols + c) * 2 + 1];
        assert.ok(yCur > yPrev, `LOWER_BODY folded over at col ${c} row ${row} for ${JSON.stringify(pose)}`);
      }
    }
  }
});

test('non-faceTurn neck cross-section roll and unpinned NECK_SHADOW track head roll and mouth open cleanly', async () => {
  const r = await loadSyntheticRenderer();
  const body = r.parts.find((p) => p.meta.id === 'body_inner');
  const shadow = r.parts.find((p) => p.meta.id === 'neck_shadow');

  // 1. Neutral rest pose must remain exact 0.00 px identity.
  renderPose(r, { ParamBreath: 0, ParamMouthForm: 0 });
  for (const part of [body, shadow]) {
    let worst = 0;
    for (let i = 0; i < part.basePositions.length; i++) {
      worst = Math.max(worst, Math.abs(part.deformedPositions[i] - part.basePositions[i]));
    }
    assert.ok(worst < 1e-3, `expected rest identity on ${part.meta.id}, got ${worst.toFixed(4)} px`);
  }

  // 2. Under AngleZ = ±12 deg, neck top cross-section tilts with head roll (0.78 * AngleZ) instead of lagging at 0.32.
  for (const az of [12, -12]) {
    renderPose(r, { ParamAngleZ: az, ParamBreath: 0, ParamMouthForm: 0 });
    // Find body_inner vertices near y = headPivot[1] = 260 on left (x ≈ 370) and right (x ≈ 430) of neck.
    const rowVerts = [];
    for (let i = 0; i < body.basePositions.length; i += 2) {
      if (Math.abs(body.basePositions[i + 1] - 260) < 9 && Math.abs(body.basePositions[i] - 400) <= 36) {
        rowVerts.push({ bx: body.basePositions[i], by: body.basePositions[i + 1], dx: body.deformedPositions[i], dy: body.deformedPositions[i + 1] });
      }
    }
    assert.ok(rowVerts.length >= 2, 'expected neck-top row vertices');
    rowVerts.sort((a, b) => a.bx - b.bx);
    const leftV = rowVerts[0];
    const rightV = rowVerts[rowVerts.length - 1];
    const actualTilt = Math.atan2(rightV.dy - leftV.dy, rightV.dx - leftV.dx);
    const expectedHeadRoll = ((az * Math.PI) / 180) * 0.78;
    const vertMismatchPx = Math.abs(Math.sin(actualTilt - expectedHeadRoll)) * (rightV.bx - leftV.bx) * 0.5;
    assert.ok(
      vertMismatchPx < 1.5,
      `expected neck-top roll mismatch < 1.5 px at AngleZ=${az}, got ${vertMismatchPx.toFixed(3)} px`
    );
  }

  // 3. Unpinned NECK_SHADOW top edge tracks faceRestToLive under AngleZ, AngleX, AngleY, and MouthOpenY.
  const shadowCols = shadow.grid.cols + 1;
  for (const pose of [
    { ParamAngleZ: 12 },
    { ParamAngleZ: -12 },
    { ParamAngleX: 30 },
    { ParamAngleY: -15 },
    { ParamMouthOpenY: 1.0 },
  ]) {
    renderPose(r, { ParamBreath: 0, ParamMouthForm: 0, ...pose });
    let maxTopErr = 0;
    for (let c = 0; c < shadowCols; c++) {
      const bx = shadow.basePositions[c * 2];
      const by = shadow.basePositions[c * 2 + 1];
      r.faceRestToLiveInPlace(bx, by);
      const err = Math.hypot(shadow.deformedPositions[c * 2] - r.tmpX, shadow.deformedPositions[c * 2 + 1] - r.tmpY);
      if (err > maxTopErr) maxTopErr = err;
    }
    assert.ok(
      maxTopErr < 1.5,
      `expected NECK_SHADOW top edge to track jaw within 1.5 px for ${JSON.stringify(pose)}, got ${maxTopErr.toFixed(3)} px`
    );
  }
});

test('collarTop refines BODY_GENERIC neck sub-parts and bare arms ignore skirt/ribbon sway while hanging sleeves blend', async () => {
  const r = await loadSyntheticRenderer({ collarTop: 0.31 });
  const choker = r.parts.find((p) => p.meta.id === 'body_neck_choker');
  const chokerRows = choker.grid.rows;
  assert.ok(chokerRows > 8, `expected collarTop 3px mesh refinement on neck sub-part (>8 rows), got ${chokerRows}`);

  const arm = r.parts.find((p) => p.meta.id === 'arm_L');
  const sleeve = r.parts.find((p) => p.meta.id === 'sleeve_L_back');

  renderPose(r, { ParamBreath: 0.5 });
  const armRest = Array.from(arm.deformedPositions);
  const sleeveRest = Array.from(sleeve.deformedPositions);

  // Skirt/ribbon sway must NOT leak into bare arm_L, but SHOULD gently drape hanging sleeve_L_back (0.45 cloth blend).
  renderPose(r, { ParamBreath: 0.5, ParamSkirtSway: 0.8, ParamRibbonSway: -0.9 });
  let maxArmLeak = 0;
  let maxSleeveCloth = 0;
  for (let i = 0; i < armRest.length; i += 2) {
    maxArmLeak = Math.max(maxArmLeak, Math.hypot(arm.deformedPositions[i] - armRest[i], arm.deformedPositions[i + 1] - armRest[i + 1]));
    maxSleeveCloth = Math.max(maxSleeveCloth, Math.hypot(sleeve.deformedPositions[i] - sleeveRest[i], sleeve.deformedPositions[i + 1] - sleeveRest[i + 1]));
  }
  assert.ok(maxArmLeak < 1e-4, `expected 0.00 px skirt/ribbon leak into bare arm_L, got ${maxArmLeak.toFixed(4)} px`);
  assert.ok(maxSleeveCloth > 1.0, `expected hanging sleeve drape from cloth blend (>1 px), got ${maxSleeveCloth.toFixed(2)} px`);

  // Arm sway drives BOTH bare arm_L and hanging sleeve_L_back.
  renderPose(r, { ParamBreath: 0.5, ParamArmLSway1: 0.6, ParamArmLSway2: -0.5 });
  let maxArmSway = 0;
  let maxSleeveArm = 0;
  for (let i = 0; i < armRest.length; i += 2) {
    maxArmSway = Math.max(maxArmSway, Math.hypot(arm.deformedPositions[i] - armRest[i], arm.deformedPositions[i + 1] - armRest[i + 1]));
    maxSleeveArm = Math.max(maxSleeveArm, Math.hypot(sleeve.deformedPositions[i] - sleeveRest[i], sleeve.deformedPositions[i + 1] - sleeveRest[i + 1]));
  }
  assert.ok(maxArmSway > 5.0, `expected ParamArmLSway1/2 to drive bare arm_L (>5 px), got ${maxArmSway.toFixed(2)} px`);
  assert.ok(maxSleeveArm > 2.0, `expected ParamArmLSway1/2 to drive hanging sleeve (>2 px), got ${maxSleeveArm.toFixed(2)} px`);
});
