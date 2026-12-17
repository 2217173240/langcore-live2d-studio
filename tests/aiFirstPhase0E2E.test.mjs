import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { createServer } from 'vite';
import {
  createAtomicPackWriter,
  derivePhase0RigPatch,
  getMouthArchetypeMeta,
} from '../scripts/rigkit/index.mjs';
import { resolveMouthProfile } from '../src/engine/mouthProfile.ts';
import {
  AudioLipSyncAnalyzer,
  applyAudioLipSyncToParams,
  createAudioLipSyncFrame,
} from '../src/engine/faceTracker.ts';

const WORKSPACE = path.resolve(import.meta.dirname, '..');
const AUDIT_CLI = fileURLToPath(new URL('../scripts/rigkit/audit-layers.mjs', import.meta.url));
const saved = {};
let vite;
let engineMod;

before(async () => {
  vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  engineMod = {
    ...(await vite.ssrLoadModule('/src/engine/webglRenderer.ts')),
    ...(await vite.ssrLoadModule('/src/engine/physics.ts')),
    ...(await vite.ssrLoadModule('/src/characters/parseRig.ts')),
    ...(await vite.ssrLoadModule('/src/types/live2d.ts')),
  };
  for (const k of ['Image', 'document', 'window']) {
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
    new Proxy(
      {},
      {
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
      }
    )
  );
}

function makeOpaquePng(w, h, rgba) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [r, g, b, a = 255] = typeof rgba === 'function' ? rgba(x, y) : rgba;
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = a;
    }
  }
  return png;
}

// Synthetic formant spectra (deterministic 48 kHz analyser frames matching AudioLipSyncAnalyzer)
const VOWEL_SHAPES = {
  quiet: { floor: -98, peaks: [[700, 10, 300]] },
  a: { floor: -80, peaks: [[780, 38, 180], [1220, 30, 220]] },
  i: { floor: -82, peaks: [[280, 34, 100], [2480, 38, 320]] },
  u: { floor: -84, peaks: [[310, 40, 110], [740, 20, 160]] },
};

function synthSpectrum(bins, sampleRate, shape, seed) {
  let s = seed >>> 0;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const { floor, peaks } = VOWEL_SHAPES[shape];
  const out = new Float32Array(bins);
  const hzPerBin = (sampleRate * 0.5) / bins;
  for (let i = 0; i < bins; i++) {
    const hz = i * hzPerBin;
    let db = floor + (rnd() - 0.5) * 4;
    for (const [f, gain, bw] of peaks) {
      db += gain * Math.exp(-(((hz - f) / bw) ** 2));
    }
    out[i] = db;
  }
  return out;
}

function synthTimeDomain(len, frame, amp) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    const t = (frame * 800 + i) / 48000;
    const v = amp * Math.sin(2 * Math.PI * 165 * t) + amp * 0.35 * Math.sin(2 * Math.PI * 495 * t);
    out[i] = Math.max(0, Math.min(255, Math.round(128 + v * 127)));
  }
  return out;
}

async function driveLipSyncStages() {
  const state = { frame: 0, shape: 'quiet', amp: 0.001 };
  class MockAudioContext {
    sampleRate = 48000;
    state = 'running';
    resume() {
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createAnalyser() {
      return {
        fftSize: 1024,
        frequencyBinCount: 512,
        smoothingTimeConstant: 0,
        disconnect() {},
        getByteTimeDomainData(buf) {
          buf.set(synthTimeDomain(buf.length, state.frame, state.amp));
        },
        getFloatFrequencyData(buf) {
          buf.set(synthSpectrum(buf.length, 48000, state.shape, state.frame + 17));
        },
      };
    }
  }
  const track = { stop() {}, addEventListener() {} };
  const analyzer = new AudioLipSyncAnalyzer({
    audioContextCtor: MockAudioContext,
    getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }),
  });

  await analyzer.start();
  const scratch = createAudioLipSyncFrame();
  const sampleStage = (shape, amp, steps = 20) => {
    state.shape = shape;
    state.amp = amp;
    for (let i = 0; i < steps; i++) {
      state.frame++;
      analyzer.getMouthStateInto(scratch, { dtSec: 1 / 60, smoothing: 0.25, sensitivity: 1.4 });
    }
    return { ...scratch };
  };

  try {
    const closed = sampleStage('quiet', 0.001, 12);
    const vowelA = sampleStage('a', 0.35, 22);
    const vowelI = sampleStage('i', 0.35, 22);
    const vowelU = sampleStage('u', 0.35, 22);
    return { closed, vowelA, vowelI, vowelU };
  } finally {
    analyzer.stop();
  }
}

function maxVertexDelta(a, b) {
  assert.equal(a.length, b.length);
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > max) max = d;
  }
  return max;
}

function buildBlankAgentFixture(rootDir, { packId, declaration, mouthLayers }) {
  const targetDir = path.join(rootDir, packId);
  const W = 864;
  const H = 1152;
  const faceBounds = { x: 350, y: 210, w: 164, h: 170 };
  const mouthCenter = [432, 348];
  const mouthBounds = { x: 416, y: 338, w: 32, h: 20 };

  const landmarks = {
    canvasWidth: W,
    canvasHeight: H,
    figureHeightPx: 1020,
    faceBounds,
    mouthCenter,
    mouthBounds,
    strands: {
      hairBack: 440,
      hairSide: 300,
    },
  };

  const { rigPatch, metadata } = derivePhase0RigPatch(declaration, landmarks);

  // Guard: rigPatch must remain 100% numeric/boolean (zero species/archetype strings in rig.json)
  const patchJson = JSON.stringify(rigPatch);
  for (const forbidden of ['humanoid', 'muzzle', 'beak', 'slit', 'visor']) {
    assert.equal(patchJson.includes(forbidden), false, `rigPatch leaked "${forbidden}"`);
  }

  const writer = createAtomicPackWriter(targetDir, packId, W, H);
  const addNative = (id, group, bounds, color, extra = {}) => {
    const nativePng = makeOpaquePng(bounds.w, bounds.h, color);
    writer.registerPart({
      id,
      name: id,
      nameZh: id,
      group,
      nativePng,
      bounds,
      pivotPx: [bounds.x + bounds.w * 0.5, bounds.y + bounds.h * 0.5],
      meshCols: 8,
      meshRows: 8,
      cleanDust: true,
      ...extra,
    });
  };

  addNative('back_hair', 'hair', { x: 300, y: 180, w: 264, h: 440 }, [70, 80, 120, 255]);
  addNative('body_inner', 'body', { x: 330, y: 380, w: 204, h: 480 }, [235, 205, 190, 255]);
  addNative('face_base', 'head', faceBounds, [245, 215, 195, 255], { meshCols: 12, meshRows: 12 });
  addNative('eye_R_sclera', 'face', { x: 380, y: 274, w: 32, h: 20 }, [250, 250, 252, 255]);
  addNative('eye_L_sclera', 'face', { x: 452, y: 274, w: 32, h: 20 }, [250, 250, 252, 255]);

  const mouthBoxes = {
    mouth_cavity: mouthBounds,
    mouth_teeth: { x: 418, y: 338, w: 28, h: 8 },
    mouth_tongue: { x: 422, y: 346, w: 20, h: 10 },
    mouth_lip_open: { x: 416, y: 338, w: 32, h: 20 },
    mouth_pout: { x: 420, y: 340, w: 24, h: 16 },
    mouth_closed: { x: 416, y: 344, w: 32, h: 10 },
  };
  const mouthColors = {
    mouth_cavity: [120, 35, 50, 255],
    mouth_teeth: [250, 250, 250, 255],
    mouth_tongue: [220, 110, 125, 255],
    mouth_lip_open: [190, 95, 105, 255],
    mouth_pout: [195, 90, 100, 255],
    mouth_closed: [150, 70, 80, 255],
  };

  for (const layerId of mouthLayers) {
    addNative(layerId, 'face', mouthBoxes[layerId], mouthColors[layerId], {
      ...(layerId === 'mouth_tongue' ? { clipBy: 'mouth_cavity' } : {}),
    });
  }

  writer.commit({
    modelName: `Phase0 ${packId}`,
    version: '1.0.0',
    headPivot: [432, 330],
    neckPivot: [432, 400],
    eyeLCenter: [468, 284],
    eyeRCenter: [396, 284],
    mouthCenter,
    ...rigPatch,
  });

  // Write Phase 0 anatomy declaration next to rig.json so audit-layers auto-validates it
  fs.writeFileSync(path.join(targetDir, 'anatomy.json'), JSON.stringify(declaration, null, 2));
  return { targetDir, rigPatch, metadata };
}

async function runRendererLipSync(rigDir, packId, lipStages, inspectIds) {
  const rawRig = JSON.parse(fs.readFileSync(path.join(rigDir, 'rig.json'), 'utf-8'));
  const manifest = engineMod.parseRigManifest(rawRig, packId);
  const resolvedMouth = resolveMouthProfile(manifest.mouth);

  const win = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  const gl = stubGl();
  const canvas = {
    getContext: () => gl,
    clientWidth: manifest.canvasWidth,
    clientHeight: manifest.canvasHeight,
    width: 0,
    height: 0,
    ownerDocument: { defaultView: win },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: manifest.canvasWidth, height: manifest.canvasHeight }),
  };

  const renderer = new engineMod.Live2DWebGLRenderer(canvas);
  await renderer.loadRig(manifest);

  const physics = new engineMod.Live2DPhysicsEngine();
  physics.setChainTuning(manifest.physics?.chains);
  const physCfg = {
    enabled: true,
    hairStiffness: 1.0,
    hairDamping: 0.72,
    eyeJellyIntensity: 0.5,
    clothIntensity: 0.5,
    earBounce: 0.5,
    bustIntensity: 0.5,
    bustSoftness: 0.5,
    breathEnabled: false,
    breathSpeed: 1,
    breathAmp: 0,
    autoBlink: false,
    blinkInterval: 4,
    ledPulse: false,
  };
  const renderOpts = {
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    head9AxisEnabled: true,
    backgroundStyle: 'transparent',
    zoom: 1,
    panX: 0,
    panY: 0,
  };

  const outputs = {};
  for (const [stageName, lipFrame] of Object.entries(lipStages)) {
    const params = {
      ...engineMod.createDefaultParams(),
      ParamMouthOpenY: 0,
      ParamMouthForm: 0,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
    };
    applyAudioLipSyncToParams(params, lipFrame);
    const frameParams = physics.update(1 / 60, params, physCfg, false);
    renderer.render(frameParams, renderOpts);

    outputs[stageName] = {};
    for (const id of inspectIds) {
      const part = renderer.parts.find((p) => p.meta.id === id);
      const pos = renderer.getPartPositions(id);
      assert.ok(part && pos, `expected loaded part "${id}"`);
      const xy = Array.from(pos.deformed);
      assert.ok(xy.every(Number.isFinite), `${packId}/${stageName}/${id}: non-finite vertex`);
      assert.ok(Number.isFinite(part.liveOpacity), `${packId}/${stageName}/${id}: non-finite opacity`);
      outputs[stageName][id] = { xy, opacity: part.liveOpacity };
    }
  }

  return { manifest, resolvedMouth, outputs };
}

test('zero-human Phase 0 E2E pipeline: humanoid + non-humanoid (muzzle, beak) through rigkit, audit, renderer, and formant lip-sync', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-first-phase0-e2e-'));
  try {
    // 1. Generate real formant lip-sync frames through AudioLipSyncAnalyzer
    const lipStages = await driveLipSyncStages();
    assert.equal(lipStages.closed.open, 0, 'silence keeps mouth closed');
    assert.ok(lipStages.vowelA.open > 0.35, `expected /a/ open > 0.35, got ${lipStages.vowelA.open}`);
    assert.ok(lipStages.vowelI.form > 0.1, `expected /i/ positive spread form, got ${lipStages.vowelI.form}`);
    assert.ok(
      lipStages.vowelU.form < lipStages.vowelI.form - 0.15 &&
        (lipStages.vowelU.funnel > 0.05 || lipStages.vowelU.pucker > 0.05),
      `expected /u/ rounded contrast vs /i/: I=${JSON.stringify(lipStages.vowelI)}, U=${JSON.stringify(lipStages.vowelU)}`
    );

    // 2. Humanoid fixture (full 6 mouth layers, validated archetype)
    const humanoidMeta = getMouthArchetypeMeta('humanoid');
    const humanoidDecl = {
      schema: 1,
      proportion: 'standard',
      mouthArchetype: 'humanoid',
      jawDriven: false,
      bust: false,
      expectedParts: ['face_base', ...humanoidMeta.recommendedLayers],
    };
    const humanoidBuilt = buildBlankAgentFixture(root, {
      packId: 'fixture-humanoid',
      declaration: humanoidDecl,
      mouthLayers: humanoidMeta.recommendedLayers,
    });
    assert.equal(humanoidBuilt.metadata.mouthArchetype.validated, true);

    const humanoidAudit = JSON.parse(
      execFileSync(process.execPath, [AUDIT_CLI, humanoidBuilt.targetDir, '--json'], { encoding: 'utf-8' })
    );
    assert.equal(humanoidAudit.ok, true, `humanoid audit errors: ${JSON.stringify(humanoidAudit.findings)}`);
    assert.equal(humanoidAudit.findings.filter((f) => f.severity === 'error').length, 0);
    assert.equal(humanoidAudit.findings.filter((f) => f.severity === 'warning').length, 0);

    const humanoidRun = await runRendererLipSync(
      humanoidBuilt.targetDir,
      'fixture-humanoid',
      lipStages,
      ['face_base', 'mouth_cavity', 'mouth_closed', 'mouth_pout']
    );
    assert.equal(humanoidRun.resolvedMouth.hingeV, 0.24);
    assert.equal(humanoidRun.resolvedMouth.openGain, 1);
    assert.ok(
      humanoidRun.outputs.vowelA.mouth_cavity.opacity > humanoidRun.outputs.closed.mouth_cavity.opacity + 0.5,
      'humanoid /a/ fades open mouth_cavity in relative to closed'
    );
    assert.ok(
      maxVertexDelta(humanoidRun.outputs.vowelA.mouth_cavity.xy, humanoidRun.outputs.closed.mouth_cavity.xy) > 2,
      'humanoid /a/ deforms mouth_cavity vertices relative to closed'
    );
    assert.ok(
      maxVertexDelta(humanoidRun.outputs.vowelI.mouth_cavity.xy, humanoidRun.outputs.vowelU.mouth_cavity.xy) > 1,
      'humanoid /i/ vs /u/ formant lip-sync produces distinct vowel mouth shapes'
    );

    // 3. Non-humanoid fixture: wide jaw-driven muzzle (no mouth_pout, derived jawMesh + physics chains)
    const muzzleMeta = getMouthArchetypeMeta('muzzle');
    const muzzleDecl = {
      schema: 1,
      proportion: 'compact',
      mouthArchetype: 'muzzle',
      jawDriven: true,
      bust: false,
      figureHeightM: 1.7,
      expectedParts: ['face_base', ...muzzleMeta.recommendedLayers],
    };
    const muzzleBuilt = buildBlankAgentFixture(root, {
      packId: 'fixture-muzzle',
      declaration: muzzleDecl,
      mouthLayers: muzzleMeta.recommendedLayers,
    });
    assert.equal(muzzleBuilt.metadata.mouthArchetype.validated, false);

    const muzzleAudit = JSON.parse(
      execFileSync(process.execPath, [AUDIT_CLI, muzzleBuilt.targetDir, '--json'], { encoding: 'utf-8' })
    );
    assert.equal(muzzleAudit.ok, true, `muzzle audit errors: ${JSON.stringify(muzzleAudit.findings)}`);
    assert.equal(muzzleAudit.findings.filter((f) => f.severity === 'error').length, 0);
    assert.equal(muzzleAudit.findings.filter((f) => f.severity === 'warning').length, 0);
    assert.ok(
      muzzleAudit.findings.some((f) => f.ruleId === 'UNVALIDATED_MOUTH_ARCHETYPE' && f.severity === 'note'),
      'non-humanoid archetype should emit UNVALIDATED_MOUTH_ARCHETYPE note'
    );

    const muzzleRun = await runRendererLipSync(
      muzzleBuilt.targetDir,
      'fixture-muzzle',
      lipStages,
      ['face_base', 'mouth_cavity', 'mouth_closed']
    );
    assert.equal(muzzleRun.resolvedMouth.hingeV, 0.05);
    assert.equal(muzzleRun.resolvedMouth.openGain, 1.3);
    assert.ok(muzzleRun.manifest.jawMesh && muzzleRun.manifest.jawMesh.dropPx > 10);
    assert.ok(muzzleRun.manifest.headRange && muzzleRun.manifest.headRange.x < 1);
    assert.ok(muzzleRun.manifest.physics?.chains?.hairBack?.frequencyHz > 0.2);

    // Muzzle jawMesh pulls lower face_base chin vertices down on /a/ open while keeping forehead stationary
    const muzzleClosedFace = muzzleRun.outputs.closed.face_base.xy;
    const muzzleOpenFace = muzzleRun.outputs.vowelA.face_base.xy;
    let chinDrop = 0;
    let topDrift = 0;
    for (let i = 1; i < muzzleClosedFace.length; i += 2) {
      const baseY = muzzleClosedFace[i];
      const dy = muzzleOpenFace[i] - baseY;
      if (baseY > muzzleRun.manifest.jawMesh.pivotY + 5) {
        if (dy > chinDrop) chinDrop = dy;
      } else if (baseY < muzzleRun.manifest.jawMesh.pivotY - 5) {
        topDrift = Math.max(topDrift, Math.abs(dy));
      }
    }
    assert.ok(chinDrop > 3, `muzzle jawMesh should drop chin vertices on /a/, got ${chinDrop}px`);
    assert.ok(topDrift < 0.01, `muzzle forehead above pivotY should stay locked, got ${topDrift}px`);
    assert.ok(
      maxVertexDelta(muzzleRun.outputs.vowelA.mouth_cavity.xy, muzzleRun.outputs.closed.mouth_cavity.xy) > 2,
      'muzzle /a/ opens mouth_cavity relative to closed'
    );
    assert.ok(
      maxVertexDelta(muzzleRun.outputs.vowelI.mouth_cavity.xy, muzzleRun.outputs.vowelU.mouth_cavity.xy) > 0.2,
      'muzzle /i/ vs /u/ produces distinct vowel vertex outputs'
    );

    // 4. Non-humanoid fixture: narrow beak (hingeV 0.5, formGain 0, roundGain 0)
    const beakMeta = getMouthArchetypeMeta('beak');
    const beakDecl = {
      schema: 1,
      proportion: 'standard',
      mouthArchetype: 'beak',
      jawDriven: false,
      bust: false,
      expectedParts: ['face_base', ...beakMeta.recommendedLayers],
    };
    const beakBuilt = buildBlankAgentFixture(root, {
      packId: 'fixture-beak',
      declaration: beakDecl,
      mouthLayers: beakMeta.recommendedLayers,
    });
    const beakAudit = JSON.parse(
      execFileSync(process.execPath, [AUDIT_CLI, beakBuilt.targetDir, '--json'], { encoding: 'utf-8' })
    );
    assert.equal(beakAudit.ok, true);
    assert.equal(beakAudit.findings.filter((f) => f.severity === 'error').length, 0);
    assert.equal(beakAudit.findings.filter((f) => f.severity === 'warning').length, 0);

    const beakRun = await runRendererLipSync(
      beakBuilt.targetDir,
      'fixture-beak',
      lipStages,
      ['face_base', 'mouth_cavity', 'mouth_closed']
    );
    assert.equal(beakRun.resolvedMouth.hingeV, 0.5);
    assert.equal(beakRun.resolvedMouth.formGain, 0);
    assert.equal(beakRun.resolvedMouth.roundGain, 0);
    assert.ok(
      maxVertexDelta(beakRun.outputs.vowelA.mouth_cavity.xy, beakRun.outputs.closed.mouth_cavity.xy) > 1,
      'beak /a/ opens mouth_cavity relative to closed'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
