import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import {
  MOUTH_ARCHETYPES,
  PROPORTION_PRESETS,
  cleanAlphaDust,
  createAtomicPackWriter,
  deriveHeadRange,
  deriveJawMeshFromLandmarks,
  deriveMouthProfile,
  derivePhase0RigPatch,
  getMouthArchetypeMeta,
  saveNativePart,
  suggestChainFrequency,
  validatePhase0Anatomy,
} from '../scripts/rigkit/index.mjs';
import { auditRigDirectory } from '../scripts/rigkit/audit-layers.mjs';
import { KNOWN_RIG_PART_KEYS } from '../src/characters/parseRig.ts';

function makePng(w, h, paint) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [r, g, b, a = 255] = paint(x, y);
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = a;
    }
  }
  return png;
}

function readPixel(png, x, y) {
  const i = (y * png.width + x) * 4;
  return Array.from(png.data.subarray(i, i + 4));
}

function writeSyntheticRig(dir, rig, partFiles) {
  const partsDir = path.join(dir, 'parts');
  fs.mkdirSync(partsDir, { recursive: true });
  for (const [filename, content] of Object.entries(partFiles)) {
    const buf = Buffer.isBuffer(content) ? content : PNG.sync.write(content);
    fs.writeFileSync(path.join(partsDir, filename), buf);
  }
  fs.writeFileSync(path.join(dir, 'rig.json'), JSON.stringify(rig, null, 2));
}

function makeCleanSyntheticRigFixture(dir) {
  const W = 256;
  const H = 320;
  const facePng = makePng(80, 80, (x, y) => {
    const dx = x - 40;
    const dy = y - 40;
    return dx * dx + dy * dy <= 34 * 34 ? [245, 215, 195, 255] : [0, 0, 0, 0];
  });
  const scleraPng = makePng(32, 20, (x, y) => {
    const dx = (x - 16) / 13;
    const dy = (y - 10) / 7;
    return dx * dx + dy * dy <= 1 ? [250, 250, 252, 255] : [0, 0, 0, 0];
  });
  const irisPng = makePng(16, 16, (x, y) => {
    const dx = x - 8;
    const dy = y - 8;
    return dx * dx + dy * dy <= 6 * 6 ? [60, 120, 210, 255] : [0, 0, 0, 0];
  });
  const bodyInnerPng = makePng(96, 140, (x, y) =>
    x >= 8 && x < 88 && y >= 8 && y < 132 ? [235, 205, 190, 255] : [0, 0, 0, 0]
  );
  const jacketPng = makePng(96, 120, (x, y) =>
    x >= 6 && x < 90 && y >= 6 && y < 114 ? [55, 70, 110, 255] : [0, 0, 0, 0]
  );
  // Minimal valid RIFF/WEBP header bytes to assert .webp part tolerance without decoding pixel data
  const minimalWebp = Buffer.from('RIFF\x1a\x00\x00\x00WEBPVP8L\x0e\x00\x00\x00\x2f\x00\x00\x00\x00\x00\x00\x00\x00\x00', 'binary');

  const rig = {
    schema: 2,
    modelName: 'Synthetic Clean Rig',
    version: '1.0.0',
    canvasWidth: W,
    canvasHeight: H,
    headPivot: [128, 102],
    neckPivot: [128, 120],
    eyeLCenter: [148, 86],
    eyeRCenter: [108, 86],
    mouthCenter: [128, 108],
    parts: [
      {
        id: 'body_inner',
        name: 'Body Inner',
        nameZh: 'Body Inner',
        group: 'body',
        zIndex: 0,
        pivot: [128, 130],
        meshCols: 8,
        meshRows: 8,
        src: './parts/body_inner.png',
        bounds: { x: 80, y: 120, w: 96, h: 140 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'jacket_torso',
        name: 'Jacket Torso',
        nameZh: 'Jacket Torso',
        group: 'body',
        zIndex: 1,
        pivot: [128, 135],
        meshCols: 8,
        meshRows: 8,
        src: './parts/jacket_torso.png',
        bounds: { x: 80, y: 125, w: 96, h: 120 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'face_base',
        name: 'Face Base',
        nameZh: 'Face Base',
        group: 'head',
        zIndex: 2,
        pivot: [128, 92],
        meshCols: 8,
        meshRows: 8,
        src: './parts/face_base.png',
        bounds: { x: 88, y: 52, w: 80, h: 80 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'eye_L_sclera',
        name: 'Left Sclera',
        nameZh: 'Left Sclera',
        group: 'face',
        zIndex: 3,
        pivot: [148, 86],
        meshCols: 4,
        meshRows: 4,
        src: './parts/eye_L_sclera.png',
        bounds: { x: 132, y: 76, w: 32, h: 20 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'eye_L_iris',
        name: 'Left Iris',
        nameZh: 'Left Iris',
        group: 'face',
        zIndex: 4,
        pivot: [148, 86],
        meshCols: 4,
        meshRows: 4,
        clipBy: 'eye_L_sclera',
        src: './parts/eye_L_iris.png',
        bounds: { x: 140, y: 78, w: 16, h: 16 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'prop_badge_L',
        name: 'WebP Badge',
        nameZh: 'WebP Badge',
        group: 'accessory',
        zIndex: 5,
        pivot: [152, 160],
        meshCols: 4,
        meshRows: 4,
        src: './parts/prop_badge_L.webp',
        bounds: { x: 144, y: 152, w: 16, h: 16 },
        visible: true,
        opacity: 1,
      },
    ],
  };

  writeSyntheticRig(dir, rig, {
    'body_inner.png': bodyInnerPng,
    'jacket_torso.png': jacketPng,
    'face_base.png': facePng,
    'eye_L_sclera.png': scleraPng,
    'eye_L_iris.png': irisPng,
    'prop_badge_L.webp': minimalWebp,
  });
}

test('cleanAlphaDust zeroes alpha <= 7 while preserving alpha >= 8', () => {
  const png = makePng(4, 2, (x, y) => {
    if (y === 0) {
      // alphas 0, 1, 7, 8
      const alphas = [0, 1, 7, 8];
      return [120, 140, 160, alphas[x]];
    }
    // alphas 3, 6, 9, 255
    const alphas = [3, 6, 9, 255];
    return [50, 90, 200, alphas[x]];
  });

  const cleaned = cleanAlphaDust(png, 7);
  assert.equal(cleaned, 4);

  // Zeroed pixels (alpha <= 7)
  assert.deepEqual(readPixel(png, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(readPixel(png, 1, 0), [0, 0, 0, 0]);
  assert.deepEqual(readPixel(png, 2, 0), [0, 0, 0, 0]);
  assert.deepEqual(readPixel(png, 0, 1), [0, 0, 0, 0]);
  assert.deepEqual(readPixel(png, 1, 1), [0, 0, 0, 0]);

  // Preserved pixels (alpha >= 8)
  assert.deepEqual(readPixel(png, 3, 0), [120, 140, 160, 8]);
  assert.deepEqual(readPixel(png, 2, 1), [50, 90, 200, 9]);
  assert.deepEqual(readPixel(png, 3, 1), [50, 90, 200, 255]);
});

test('createAtomicPackWriter preserves native resolution, logical bounds, and declarative part fields', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rigkit-native-'));
  try {
    const targetDir = path.join(root, 'pack');
    const sanityPath = path.join(root, 'sanity.png');
    const writer = createAtomicPackWriter(targetDir, 'synthetic', 256, 320);

    // 4x native crop (128x96 pixels) mapped onto 32x24 logical bounds
    const nativeEye = makePng(128, 96, (x, y) =>
      x >= 16 && x < 112 && y >= 12 && y < 84 ? [40, 110, 230, 255] : [0, 0, 0, 0]
    );
    const angleOpacity = { x: { minOpacity: 0, maxOpacity: 1, fadeInStart: -15, fadeInEnd: -5 } };
    const zShiftByAngleX = { neg: -2, pos: 2, threshold: 10 };

    writer.registerPart({
      id: 'eye_L_iris',
      name: 'Left Iris Native',
      nameZh: 'Left Iris Native',
      group: 'face',
      nativePng: nativeEye,
      bounds: { x: 140, y: 80, w: 32, h: 24 },
      pivotPx: [156, 92],
      physicsScale: 0.75,
      attach: 'head',
      overBangs: false,
      hairMode: 'tuft',
      angleOpacity,
      zShiftByAngleX,
      glowOverlay: true,
      glowPhase: 1.5,
      ledGlow: false,
    });

    // Legacy full-canvas part without declarative extras keeps minimal schema
    const legacySheet = makePng(256, 320, (x, y) =>
      x >= 40 && x < 80 && y >= 140 && y < 200 ? [200, 120, 90, 255] : [0, 0, 0, 0]
    );
    writer.registerPart({
      id: 'ribbon_L',
      name: 'Left Ribbon',
      nameZh: 'Left Ribbon',
      group: 'accessory',
      png: legacySheet,
      pivotPx: [60, 145],
    });

    // Native part with autoCropNative + cleanDust
    const nativeDusty = makePng(100, 100, (x, y) => {
      if (x === 0 && y === 0) return [200, 200, 200, 4]; // stray dust
      if (x >= 25 && x < 75 && y >= 25 && y < 75) return [180, 60, 120, 255];
      return [0, 0, 0, 0];
    });
    writer.registerPart({
      id: 'hair_tuft_L',
      name: 'Hair Tuft',
      nameZh: 'Hair Tuft',
      group: 'hair',
      nativePng: nativeDusty,
      bounds: { x: 50, y: 20, w: 50, h: 50 },
      pivotPx: [75, 45],
      cleanDust: true,
      autoCropNative: true,
      hairMode: 'tuft',
    });

    const rig = writer.commit(
      {
        modelName: 'Synthetic Pack',
        version: '1.0.0',
        headPivot: [128, 100],
        neckPivot: [128, 120],
        eyeLCenter: [156, 92],
        eyeRCenter: [100, 92],
        mouthCenter: [128, 110],
      },
      sanityPath
    );

    const irisMeta = rig.parts.find((p) => p.id === 'eye_L_iris');
    assert.ok(irisMeta);
    assert.deepEqual(irisMeta.bounds, { x: 140, y: 80, w: 32, h: 24 });
    assert.equal(irisMeta.physicsScale, 0.75);
    assert.equal(irisMeta.attach, 'head');
    assert.equal(irisMeta.overBangs, false);
    assert.equal(irisMeta.hairMode, 'tuft');
    assert.deepEqual(irisMeta.angleOpacity, angleOpacity);
    assert.deepEqual(irisMeta.zShiftByAngleX, zShiftByAngleX);
    assert.equal(irisMeta.glowOverlay, true);
    assert.equal(irisMeta.glowPhase, 1.5);
    assert.equal(irisMeta.ledGlow, false);

    // Written PNG stays at full 128x96 native resolution
    const writtenIris = PNG.sync.read(fs.readFileSync(path.join(targetDir, 'parts', 'eye_L_iris.png')));
    assert.equal(writtenIris.width, 128);
    assert.equal(writtenIris.height, 96);

    // Legacy part omits undefined declarative fields
    const ribbonMeta = rig.parts.find((p) => p.id === 'ribbon_L');
    assert.ok(ribbonMeta);
    assert.equal('physicsScale' in ribbonMeta, false);
    assert.equal('attach' in ribbonMeta, false);
    assert.equal('overBangs' in ribbonMeta, false);
    assert.equal('hairMode' in ribbonMeta, false);
    assert.equal('glowOverlay' in ribbonMeta, false);
    assert.equal('ledGlow' in ribbonMeta, false);

    // autoCropNative + cleanDust removed corner dust and mapped bounds proportionally
    const tuftMeta = rig.parts.find((p) => p.id === 'hair_tuft_L');
    assert.ok(tuftMeta);
    const writtenTuft = PNG.sync.read(fs.readFileSync(path.join(targetDir, 'parts', 'hair_tuft_L.png')));
    assert.equal(writtenTuft.width, 54); // 50px + 2px pad on both sides
    assert.equal(writtenTuft.height, 54);
    assert.equal(tuftMeta.bounds.x, 61.5); // 50 + (23 / 100) * 50
    assert.equal(tuftMeta.bounds.y, 31.5); // 20 + (23 / 100) * 50
    assert.equal(tuftMeta.bounds.w, 27);   // (54 / 100) * 50
    assert.equal(tuftMeta.bounds.h, 27);

    // Sanity composite was written and contains native iris pixels
    assert.equal(fs.existsSync(sanityPath), true);
    const sanityPng = PNG.sync.read(fs.readFileSync(sanityPath));
    assert.equal(readPixel(sanityPng, 156, 92)[3], 255);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('saveNativePart validates inputs and leaves caller buffer untouched when cleanDust is true', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rigkit-save-native-'));
  try {
    const src = makePng(16, 16, (x, y) => (x === 0 && y === 0 ? [100, 100, 100, 5] : [200, 80, 90, 255]));
    const res = saveNativePart(dir, 'sample', src, { x: 10, y: 20, w: 8, h: 8 }, { cleanDust: true });
    assert.equal(res.cleanedPixels, 1);
    assert.equal(res.width, 16);
    assert.equal(res.height, 16);
    assert.deepEqual(res.bounds, { x: 10, y: 20, w: 8, h: 8 });
    // Caller PNG was not mutated
    assert.equal(readPixel(src, 0, 0)[3], 5);
    // Saved PNG has dust cleaned
    const saved = PNG.sync.read(fs.readFileSync(path.join(dir, 'sample.png')));
    assert.equal(readPixel(saved, 0, 0)[3], 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditRigDirectory returns 0 errors and 0 warnings on a clean synthetic rig (including .webp)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-audit-clean-'));
  try {
    makeCleanSyntheticRigFixture(dir);
    const result = auditRigDirectory(dir);
    assert.equal(result.ok, true);
    assert.deepEqual(result.findings, []);
    assert.equal(result.metrics.webpPartCount, 1);
    assert.equal(result.metrics.pngPartCount, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditRigDirectory catches duplicate overlap, alpha dust, sclera pinhole, and semantic pitfalls', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-audit-issues-'));
  try {
    // 1. Two nearly identical overlapping body/accessory ribbons
    const ribbonA = makePng(64, 96, (x, y) =>
      x >= 8 && x < 56 && y >= 8 && y < 88 ? [210, 60, 90, 255] : [0, 0, 0, 0]
    );
    const ribbonB = makePng(64, 96, (x, y) =>
      x >= 10 && x < 58 && y >= 8 && y < 88 ? [215, 65, 92, 255] : [0, 0, 0, 0]
    );

    // 2. Part with stray corner alpha dust inflating bounds by 12px
    const dustyPart = makePng(48, 48, (x, y) => {
      if (x === 0 && y === 0) return [180, 180, 180, 4];
      if (x >= 12 && x < 36 && y >= 12 && y < 36) return [100, 160, 200, 255];
      return [0, 0, 0, 0];
    });

    // 3. Sclera with an enclosed 3x3 interior pinhole (alpha = 0 inside opaque oval)
    const pinholeSclera = makePng(40, 28, (x, y) => {
      if (x >= 18 && x <= 20 && y >= 12 && y <= 14) return [0, 0, 0, 0];
      const dx = (x - 20) / 16;
      const dy = (y - 14) / 10;
      return dx * dx + dy * dy <= 1 ? [252, 252, 255, 255] : [0, 0, 0, 0];
    });

    const tinySolid = makePng(16, 16, () => [240, 240, 240, 255]);

    const rig = {
      schema: 2,
      modelName: 'Synthetic Faulty Rig',
      version: '1.0.0',
      canvasWidth: 256,
      canvasHeight: 320,
      headPivot: [128, 100],
      neckPivot: [128, 120],
      eyeLCenter: [148, 48], // ratio 0.15 < 0.20 -> framing warning
      eyeRCenter: [108, 48],
      mouthCenter: [128, 108],
      parts: [
        {
          id: 'ribbon_front_L',
          name: 'Ribbon Front',
          nameZh: 'Ribbon Front',
          group: 'accessory',
          zIndex: 0,
          pivot: [128, 160],
          meshCols: 4,
          meshRows: 4,
          src: './parts/ribbon_front_L.png',
          bounds: { x: 96, y: 150, w: 64, h: 96 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'bodice_ribbon_dup',
          name: 'Bodice Ribbon Dup',
          nameZh: 'Bodice Ribbon Dup',
          group: 'body',
          zIndex: 1,
          pivot: [128, 160],
          meshCols: 4,
          meshRows: 4,
          src: './parts/bodice_ribbon_dup.png',
          bounds: { x: 96, y: 150, w: 64, h: 96 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'hair_dusty_tuft',
          name: 'Dusty Tuft',
          nameZh: 'Dusty Tuft',
          group: 'hair',
          zIndex: 2,
          pivot: [40, 40],
          meshCols: 4,
          meshRows: 4,
          src: './parts/hair_dusty_tuft.png',
          bounds: { x: 16, y: 16, w: 48, h: 48 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'eye_L_sclera',
          name: 'Left Sclera',
          nameZh: 'Left Sclera',
          group: 'face',
          zIndex: 3,
          pivot: [148, 86],
          meshCols: 4,
          meshRows: 4,
          src: './parts/eye_L_sclera.png',
          bounds: { x: 128, y: 72, w: 40, h: 28 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'mouth_teeth_upper',
          name: 'Upper Teeth',
          nameZh: 'Upper Teeth',
          group: 'face',
          zIndex: 4,
          pivot: [128, 108],
          meshCols: 4,
          meshRows: 2,
          clipBy: 'mouth_cavity',
          src: './parts/mouth_teeth_upper.png',
          bounds: { x: 120, y: 100, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'mouth_cavity',
          name: 'Mouth Cavity',
          nameZh: 'Mouth Cavity',
          group: 'face',
          zIndex: 3,
          pivot: [128, 108],
          meshCols: 4,
          meshRows: 2,
          src: './parts/mouth_cavity.png',
          bounds: { x: 120, y: 100, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'prop_chat_bubble',
          name: 'Chat Bubble',
          nameZh: 'Chat Bubble',
          group: 'accessory',
          zIndex: 5,
          pivot: [220, 60],
          meshCols: 4,
          meshRows: 4,
          src: './parts/prop_chat_bubble.png',
          bounds: { x: 210, y: 50, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'cat_ear_L',
          name: 'Cat Ear L',
          nameZh: 'Cat Ear L',
          group: 'accessory',
          zIndex: 6,
          pivot: [170, 30],
          meshCols: 4,
          meshRows: 4,
          src: './parts/cat_ear_L.png',
          bounds: { x: 162, y: 22, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
      ],
    };

    writeSyntheticRig(dir, rig, {
      'ribbon_front_L.png': ribbonA,
      'bodice_ribbon_dup.png': ribbonB,
      'hair_dusty_tuft.png': dustyPart,
      'eye_L_sclera.png': pinholeSclera,
      'mouth_teeth_upper.png': tinySolid,
      'mouth_cavity.png': tinySolid,
      'prop_chat_bubble.png': tinySolid,
      'cat_ear_L.png': tinySolid,
    });

    const result = auditRigDirectory(dir);
    assert.equal(result.ok, true);

    const warnCodes = new Set(result.findings.filter((f) => f.severity === 'warning').map((f) => f.ruleId));
    assert.ok(warnCodes.has('DUPLICATE_OVERLAP_PAIR'), 'expected DUPLICATE_OVERLAP_PAIR warning');
    assert.ok(warnCodes.has('ALPHA_DUST'), 'expected ALPHA_DUST warning');
    assert.ok(warnCodes.has('SCLERA_PINHOLE'), 'expected SCLERA_PINHOLE warning');
    assert.ok(warnCodes.has('TEETH_UPPER_CLIPPED'), 'expected TEETH_UPPER_CLIPPED warning');
    assert.ok(warnCodes.has('PROP_HAT_SUBSTRING'), 'expected PROP_HAT_SUBSTRING warning');
    assert.ok(warnCodes.has('EYE_FRAMING_OUT_OF_RANGE'), 'expected EYE_FRAMING_OUT_OF_RANGE warning');

    const pinhole = result.findings.find((f) => f.ruleId === 'SCLERA_PINHOLE');
    assert.equal(pinhole.measured.pinholeCount, 9);
    assert.deepEqual(pinhole.partIds, ['eye_L_sclera']);

    const glow = result.findings.find((f) => f.ruleId === 'CAT_EAR_LED_GLOW');
    assert.equal(glow.severity, 'note');
    assert.deepEqual(glow.partIds, ['cat_ear_L']);

    // CLI --json & --overlap-warn smoke test (CWD-independent path)
    const auditCliPath = fileURLToPath(new URL('../scripts/rigkit/audit-layers.mjs', import.meta.url));
    const stdout = execFileSync(
      process.execPath,
      [auditCliPath, dir, '--json', '--overlap-warn', '0.35'],
      { encoding: 'utf-8' }
    );
    const cliReport = JSON.parse(stdout);
    assert.equal(cliReport.ok, true);
    assert.ok(cliReport.findings.some((f) => f.ruleId === 'DUPLICATE_OVERLAP_PAIR'));

    // Dimension hard limit and VRAM budget hard/warn thresholds
    const budgetFail = auditRigDirectory(dir, { maxPartDimHard: 60, packVramHardBytes: 1024 });
    assert.equal(budgetFail.ok, false);
    const errCodes = new Set(budgetFail.findings.filter((f) => f.severity === 'error').map((f) => f.ruleId));
    assert.ok(errCodes.has('PART_DIM_EXCEEDED'));
    assert.ok(errCodes.has('PACK_VRAM_HARD'));

    const budgetWarn = auditRigDirectory(dir, { packVramWarnBytes: 1024, packVramHardBytes: 1024 * 1024 * 64 });
    assert.equal(budgetWarn.ok, true);
    assert.ok(budgetWarn.findings.some((f) => f.ruleId === 'PACK_VRAM_WARN' && f.severity === 'warning'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeOverlapPairRig(dir, sideTexture, bangsTexture) {
  const side = { x: 60, y: 60, w: 120, h: 160 };
  const bangs = { x: 70, y: 70, w: 120, h: 160 };
  const paint = (bounds, texture) =>
    makePng(bounds.w, bounds.h, (x, y) => {
      const l = texture(bounds.x + x, bounds.y + y);
      return [l, Math.round(l * 0.8), Math.round(l * 0.6), 255];
    });
  const part = (id, zIndex, bounds) => ({
    id,
    name: id,
    nameZh: id,
    group: 'hair',
    zIndex,
    pivot: [bounds.x + bounds.w / 2, bounds.y],
    meshCols: 4,
    meshRows: 4,
    src: `./parts/${id}.png`,
    bounds,
  });
  writeSyntheticRig(
    dir,
    {
      schema: 2,
      modelName: 'Overlap Pair',
      version: '1.0.0',
      canvasWidth: 256,
      canvasHeight: 320,
      headPivot: [128, 100],
      neckPivot: [128, 120],
      eyeLCenter: [148, 80],
      eyeRCenter: [108, 80],
      mouthCenter: [128, 108],
      parts: [part('hair_side_R', 1, side), part('hair_bangs', 2, bangs)],
    },
    { 'hair_side_R.png': paint(side, sideTexture), 'hair_bangs.png': paint(bangs, bangsTexture) }
  );
}

const strandTexture = (x, y) => Math.round(128 + 30 * Math.sin(x * 0.7) * Math.cos(y * 0.4));
const otherTexture = (x, y) => Math.round(128 + 30 * Math.sin(y * 0.9 + 1.3) * Math.cos(x * 0.23));

test('auditRigDirectory reports a pixel-copied ghost layer as DUPLICATE_OVERLAP_PAIR', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-audit-ghost-'));
  try {
    writeOverlapPairRig(dir, strandTexture, strandTexture);
    const result = auditRigDirectory(dir);
    const dup = result.findings.filter((f) => f.ruleId === 'DUPLICATE_OVERLAP_PAIR');
    assert.equal(dup.length, 1);
    assert.equal(dup[0].severity, 'warning');
    assert.deepEqual(dup[0].partIds, ['hair_side_R', 'hair_bangs']);
    assert.ok(dup[0].measured.lumCorr > 0.99, `lumCorr ${dup[0].measured.lumCorr}`);
    assert.ok(dup[0].measured.overlapRatio >= dup[0].expected.overlapRatio.max);
    assert.ok(dup[0].measured.largeOverlapRatio > 0 && dup[0].measured.largeOverlapRatio <= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditRigDirectory does not report an underlayer with its own texture as DUPLICATE_OVERLAP_PAIR', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-audit-underlayer-'));
  try {
    writeOverlapPairRig(dir, otherTexture, strandTexture);
    const result = auditRigDirectory(dir);
    assert.deepEqual(
      result.findings.filter((f) => f.ruleId === 'DUPLICATE_OVERLAP_PAIR'),
      []
    );

    // The pair passes the overlap and colour gates; only the luminance correlation clears it.
    const ungated = auditRigDirectory(dir, { lumCorrWarn: -1 });
    const dup = ungated.findings.find((f) => f.ruleId === 'DUPLICATE_OVERLAP_PAIR');
    assert.ok(dup, 'expected the pair to report with the correlation gate disabled');
    assert.ok(Math.abs(dup.measured.lumCorr) < 0.2, `lumCorr ${dup.measured.lumCorr}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const FINDING_KEYS = new Set(['ruleId', 'severity', 'partIds', 'message', 'measured', 'expected', 'remediation']);

function assertReportShape(report) {
  assert.deepEqual(Object.keys(report).sort(), ['findings', 'metrics', 'ok', 'rigDir']);
  assert.equal(typeof report.rigDir, 'string');
  assert.equal(report.ok, !report.findings.some((f) => f.severity === 'error'));
  for (const f of report.findings) {
    for (const key of Object.keys(f)) assert.ok(FINDING_KEYS.has(key), `${f.ruleId}: unexpected key ${key}`);
    assert.match(f.ruleId, /^[A-Z][A-Z0-9_]+$/);
    assert.ok(['error', 'warning', 'note'].includes(f.severity), `${f.ruleId}: severity ${f.severity}`);
    assert.ok(Array.isArray(f.partIds) && f.partIds.every((id) => typeof id === 'string'), `${f.ruleId}: partIds`);
    assert.ok(typeof f.message === 'string' && f.message.length > 0, `${f.ruleId}: message`);
    assert.ok(typeof f.remediation === 'string' && f.remediation.length > 0, `${f.ruleId}: remediation`);
    for (const key of ['measured', 'expected']) {
      if (key in f) assert.ok(f[key] && typeof f[key] === 'object' && !Array.isArray(f[key]), `${f.ruleId}: ${key}`);
    }
  }
}

test('every audit finding uses one JSON shape with a severity and remediation per rule', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-audit-shape-'));
  try {
    const reports = [];
    const mk = (name) => {
      const d = path.join(root, name);
      fs.mkdirSync(d, { recursive: true });
      return d;
    };

    reports.push(auditRigDirectory(mk('no-rig')));
    const badJson = mk('bad-json');
    fs.writeFileSync(path.join(badJson, 'rig.json'), '{');
    reports.push(auditRigDirectory(badJson));
    const badCanvas = mk('bad-canvas');
    fs.writeFileSync(path.join(badCanvas, 'rig.json'), JSON.stringify({ canvasWidth: 0, canvasHeight: 10, parts: [] }));
    reports.push(auditRigDirectory(badCanvas));
    const noParts = mk('no-parts');
    fs.writeFileSync(path.join(noParts, 'rig.json'), JSON.stringify({ canvasWidth: 10, canvasHeight: 10 }));
    reports.push(auditRigDirectory(noParts));

    const broken = mk('broken-parts');
    const solid = makePng(8, 8, () => [200, 200, 200, 255]);
    const at = (x) => ({ x, y: 200, w: 8, h: 8 });
    writeSyntheticRig(
      broken,
      {
        schema: 2,
        canvasWidth: 256,
        canvasHeight: 320,
        eyeLCenter: [148, 80],
        eyeRCenter: [108, 80],
        parts: [
          { id: 'unsafe_src', group: 'body', src: '../escape.png', bounds: at(0) },
          { id: 'missing_src', group: 'body', src: './parts/nope.png', bounds: at(20) },
          { id: 'corrupt_png', group: 'body', src: './parts/corrupt_png.png', bounds: at(40) },
          { id: 'gif_part', group: 'body', src: './parts/gif_part.gif', bounds: at(60) },
          { id: 'pendant_loose', group: 'accessory', src: './parts/solid.png', bounds: at(80) },
          { id: 'clip_orphan', group: 'body', clipBy: 'clip_mask_typo', src: './parts/solid.png', bounds: at(100) },
        ],
      },
      {
        'corrupt_png.png': Buffer.from('not a png'),
        'gif_part.gif': Buffer.from('GIF89a'),
        'solid.png': solid,
      }
    );
    reports.push(auditRigDirectory(broken));

    const ghost = mk('ghost');
    writeOverlapPairRig(ghost, strandTexture, strandTexture);
    reports.push(auditRigDirectory(ghost, { maxPartDimHard: 60, packVramHardBytes: 1024 }));
    reports.push(auditRigDirectory(ghost, { packVramWarnBytes: 1024 }));

    const auditCliPath = fileURLToPath(new URL('../scripts/rigkit/audit-layers.mjs', import.meta.url));
    const issues = mk('issues');
    const dusty = makePng(48, 48, (x, y) => {
      if (x === 0 && y === 0) return [180, 180, 180, 4];
      return x >= 12 && x < 36 && y >= 12 && y < 36 ? [100, 160, 200, 255] : [0, 0, 0, 0];
    });
    const pinholeSclera = makePng(40, 28, (x, y) => {
      if (x >= 18 && x <= 20 && y >= 12 && y <= 14) return [0, 0, 0, 0];
      const dx = (x - 20) / 16;
      const dy = (y - 14) / 10;
      return dx * dx + dy * dy <= 1 ? [252, 252, 255, 255] : [0, 0, 0, 0];
    });
    writeSyntheticRig(
      issues,
      {
        schema: 2,
        canvasWidth: 256,
        canvasHeight: 320,
        eyeLCenter: [148, 20],
        eyeRCenter: [108, 20],
        parts: [
          { id: 'hair_dusty', group: 'hair', src: './parts/dusty.png', bounds: { x: 10, y: 10, w: 48, h: 48 } },
          { id: 'eye_L_sclera', group: 'face', src: './parts/sclera.png', bounds: { x: 128, y: 72, w: 40, h: 28 } },
          { id: 'mouth_cavity', group: 'face', src: './parts/solid.png', bounds: at(100) },
          { id: 'mouth_teeth_upper', group: 'face', clipBy: 'mouth_cavity', src: './parts/solid.png', bounds: at(100) },
          { id: 'prop_chat', group: 'accessory', src: './parts/solid.png', bounds: at(120) },
          { id: 'cat_ear_L', group: 'accessory', src: './parts/solid.png', bounds: at(140) },
        ],
      },
      { 'dusty.png': dusty, 'sclera.png': pinholeSclera, 'solid.png': solid }
    );
    const cliReport = JSON.parse(execFileSync(process.execPath, [auditCliPath, issues, '--json'], { encoding: 'utf-8' }));
    reports.push(cliReport);

    const seen = new Map();
    for (const report of reports) {
      assertReportShape(report);
      for (const f of report.findings) seen.set(f.ruleId, f.severity);
    }
    assert.deepEqual(Object.fromEntries([...seen].sort()), {
      ALPHA_DUST: 'warning',
      CAT_EAR_LED_GLOW: 'note',
      CLIPBY_TARGET_MISSING: 'error',
      CORRUPT_PNG: 'error',
      DUPLICATE_OVERLAP_PAIR: 'warning',
      EYE_FRAMING_OUT_OF_RANGE: 'warning',
      INVALID_CANVAS_DIMENSIONS: 'error',
      INVALID_PART_SRC: 'error',
      INVALID_RIG_JSON: 'error',
      INVALID_RIG_PARTS: 'error',
      MISSING_PART_FILE: 'error',
      MISSING_RIG_JSON: 'error',
      NON_PNG_SKIPPED: 'note',
      PACK_VRAM_HARD: 'error',
      PACK_VRAM_WARN: 'warning',
      PART_DIM_EXCEEDED: 'error',
      PENDANT_WITHOUT_GRIP: 'error',
      PROP_HAT_SUBSTRING: 'warning',
      SCLERA_PINHOLE: 'warning',
      TEETH_UPPER_CLIPPED: 'warning',
    });

    const text = execFileSync(process.execPath, [auditCliPath, issues], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.match(text, /PASS: Layer audit passed \(0 errors, 5 warning\(s\), 1 note\(s\)\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('auditRigDirectory enforces mouth-profile and Phase 0 anatomy contracts in unified JSON shape', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-audit-phase4-'));
  try {
    const solid = makePng(16, 16, () => [220, 180, 160, 255]);
    const mkPack = (name, rigOverrides, extraFiles = {}) => {
      const dir = path.join(root, name);
      const baseRig = {
        schema: 2,
        modelName: name,
        version: '1.0.0',
        canvasWidth: 256,
        canvasHeight: 320,
        headPivot: [128, 100],
        neckPivot: [128, 120],
        eyeLCenter: [148, 86],
        eyeRCenter: [108, 86],
        mouthCenter: [128, 108],
        parts: [
          {
            id: 'face_base',
            group: 'head',
            zIndex: 0,
            pivot: [128, 92],
            meshCols: 4,
            meshRows: 4,
            src: './parts/face_base.png',
            bounds: { x: 88, y: 52, w: 80, h: 80 },
            visible: true,
            opacity: 1,
          },
          {
            id: 'mouth_cavity',
            group: 'face',
            zIndex: 1,
            pivot: [128, 108],
            meshCols: 4,
            meshRows: 4,
            src: './parts/mouth_cavity.png',
            bounds: { x: 118, y: 102, w: 20, h: 12 },
            visible: true,
            opacity: 1,
          },
          {
            id: 'mouth_pout',
            group: 'face',
            zIndex: 2,
            pivot: [128, 108],
            meshCols: 4,
            meshRows: 4,
            src: './parts/mouth_pout.png',
            bounds: { x: 120, y: 104, w: 16, h: 10 },
            visible: true,
            opacity: 1,
          },
          {
            id: 'mouth_closed',
            group: 'face',
            zIndex: 3,
            pivot: [128, 108],
            meshCols: 4,
            meshRows: 4,
            src: './parts/mouth_closed.png',
            bounds: { x: 118, y: 106, w: 20, h: 6 },
            visible: true,
            opacity: 1,
          },
        ],
        ...rigOverrides,
      };
      writeSyntheticRig(dir, baseRig, {
        'face_base.png': solid,
        'mouth_cavity.png': solid,
        'mouth_pout.png': solid,
        'mouth_closed.png': solid,
      });
      for (const [rel, content] of Object.entries(extraFiles)) {
        fs.writeFileSync(path.join(dir, rel), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
      }
      return dir;
    };

    // 1. Out-of-range mouth profile fields & unknown key -> error
    const outOfRangeDir = mkPack('out-of-range', {
      mouth: { hingeV: 0, openGain: 2.5, pxScale: 0, extraKey: 1 },
    });
    const outOfRange = auditRigDirectory(outOfRangeDir);
    assertReportShape(outOfRange);
    assert.equal(outOfRange.ok, false);
    const rangeFindings = outOfRange.findings.filter((f) => f.ruleId === 'MOUTH_PROFILE_OUT_OF_RANGE');
    assert.equal(rangeFindings.length, 4);
    assert.ok(rangeFindings.every((f) => f.severity === 'error'));

    // 2. MOUTH_POUT_WITH_ZERO_ROUND_GAIN + MOUTH_OPEN_ZERO_WITH_ACTIVE_CAVITY + MOUTH_FALLBACK_JAW_WITH_JAW_MESH
    const contractWarnDir = mkPack('mouth-contracts', {
      jawMesh: { dropPx: 12, pivotY: 104, width: 52, bottomY: 132 },
      mouth: { openGain: 0, roundGain: 0, fallbackJawGain: 0 },
    });
    const contractWarn = auditRigDirectory(contractWarnDir);
    assertReportShape(contractWarn);
    assert.equal(contractWarn.ok, true);
    const warnIds = new Set(contractWarn.findings.filter((f) => f.severity === 'warning').map((f) => f.ruleId));
    assert.ok(warnIds.has('MOUTH_FALLBACK_JAW_WITH_JAW_MESH'));
    assert.ok(warnIds.has('MOUTH_POUT_WITH_ZERO_ROUND_GAIN'));
    assert.ok(warnIds.has('MOUTH_OPEN_ZERO_WITH_ACTIVE_CAVITY'));

    // Hidden pout/cavity should NOT trigger warnings
    const hiddenDir = mkPack('hidden-mouth', {
      mouth: { openGain: 0, roundGain: 0 },
      parts: [
        {
          id: 'face_base',
          group: 'head',
          zIndex: 0,
          pivot: [128, 92],
          meshCols: 4,
          meshRows: 4,
          src: './parts/face_base.png',
          bounds: { x: 88, y: 52, w: 80, h: 80 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'mouth_cavity',
          group: 'face',
          zIndex: 1,
          pivot: [128, 108],
          meshCols: 4,
          meshRows: 4,
          src: './parts/mouth_cavity.png',
          bounds: { x: 118, y: 102, w: 20, h: 12 },
          visible: false,
          opacity: 0,
        },
        {
          id: 'mouth_pout',
          group: 'face',
          zIndex: 2,
          pivot: [128, 108],
          meshCols: 4,
          meshRows: 4,
          src: './parts/mouth_pout.png',
          bounds: { x: 120, y: 104, w: 16, h: 10 },
          visible: false,
          opacity: 0,
        },
      ],
    });
    const hiddenRes = auditRigDirectory(hiddenDir);
    assertReportShape(hiddenRes);
    assert.equal(hiddenRes.findings.length, 0);

    // 3. Invalid anatomy.json -> INVALID_ANATOMY_JSON error
    const badAnatomyDir = mkPack('bad-anatomy', {}, {
      'anatomy.json': { schema: 2, mouthArchetype: 'dragon', unknownField: true },
    });
    const badAnatomy = auditRigDirectory(badAnatomyDir);
    assertReportShape(badAnatomy);
    assert.equal(badAnatomy.ok, false);
    assert.ok(badAnatomy.findings.some((f) => f.ruleId === 'INVALID_ANATOMY_JSON' && f.severity === 'error'));

    // 4. Valid anatomy.json mismatch + non-humanoid note + CLI --anatomy flag
    const mismatchDir = mkPack('anatomy-mismatch', {
      mouth: deriveMouthProfile('muzzle'),
    });
    const externalAnatomyPath = path.join(root, 'muzzle-anatomy.json');
    fs.writeFileSync(
      externalAnatomyPath,
      JSON.stringify({
        schema: 1,
        proportion: 'standard',
        mouthArchetype: 'muzzle',
        jawDriven: true,
        expectedParts: ['face_base', 'missing_jaw_extra'],
      })
    );
    const auditCliPath = fileURLToPath(new URL('../scripts/rigkit/audit-layers.mjs', import.meta.url));
    const cliOut = execFileSync(
      process.execPath,
      [auditCliPath, mismatchDir, '--json', '--anatomy', externalAnatomyPath],
      { encoding: 'utf-8' }
    );
    const cliReport = JSON.parse(cliOut);
    assertReportShape(cliReport);
    assert.equal(cliReport.ok, true);
    assert.ok(cliReport.findings.some((f) => f.ruleId === 'ANATOMY_CONTRACT_MISMATCH' && f.severity === 'warning'));
    assert.ok(cliReport.findings.some((f) => f.ruleId === 'UNVALIDATED_MOUTH_ARCHETYPE' && f.severity === 'note'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('rigkit anatomy helpers emit pure numeric rig patches without species enums', () => {
  // All 5 archetypes emit pure finite numeric RigMouthProfile values
  for (const archetype of MOUTH_ARCHETYPES) {
    const profile = deriveMouthProfile(archetype, { mouthWidthPx: 40 });
    for (const [k, v] of Object.entries(profile)) {
      assert.equal(typeof v, 'number', `${archetype}.${k} must be numeric`);
      assert.ok(Number.isFinite(v), `${archetype}.${k} must be finite`);
    }
    const meta = getMouthArchetypeMeta(archetype);
    if (archetype === 'humanoid') {
      assert.equal(meta.validated, true);
    } else {
      assert.equal(meta.validated, false);
      assert.match(meta.note, /unvalidated starting point; verify with capture-motion/);
    }
  }
  assert.throws(() => deriveMouthProfile('unknown'), /Unknown mouth archetype/);

  // hasJawMesh omits fallbackJawGain
  const muzzleWithJaw = deriveMouthProfile('muzzle', { hasJawMesh: true });
  assert.equal('fallbackJawGain' in muzzleWithJaw, false);
  assert.equal(muzzleWithJaw.hingeV, 0.05);
  assert.equal(muzzleWithJaw.openGain, 1.3);

  // Head range presets + headToBodyRatio
  for (const preset of PROPORTION_PRESETS) {
    const hr = deriveHeadRange({ proportion: preset });
    assert.ok(hr.x > 0.1 && hr.x <= 1.5 && hr.y > 0.1 && hr.y <= 1.5 && hr.z > 0.1 && hr.z <= 1.5);
  }
  assert.ok(deriveHeadRange({ proportion: 'chibi' }).x < deriveHeadRange({ proportion: 'standard' }).x);
  assert.ok(deriveHeadRange({ headToBodyRatio: 0.36 }).x < deriveHeadRange({ headToBodyRatio: 0.16 }).x);

  // Jaw mesh geometry derivation
  const jaw = deriveJawMeshFromLandmarks({
    faceBounds: { x: 350, y: 210, w: 164, h: 170 },
    mouthCenter: [432, 348],
    anatomy: { mouthArchetype: 'muzzle' },
    canvasWidth: 864,
    canvasHeight: 1152,
  });
  assert.ok(jaw.dropPx >= 10 && jaw.dropPx <= 80);
  assert.ok(jaw.pivotY >= 210 && jaw.pivotY < jaw.bottomY && jaw.bottomY <= 1152);
  assert.ok(jaw.width >= 20 && jaw.width <= 864);

  // Phase 0 rig patch combines geometry, mouth, and physics hints without leaking species enums
  const validation = validatePhase0Anatomy({
    schema: 1,
    proportion: 'chibi',
    mouthArchetype: 'muzzle',
    jawDriven: true,
    bust: false,
    figureHeightM: 1.5,
  });
  assert.equal(validation.ok, true);

  const { rigPatch, metadata } = derivePhase0RigPatch(validation.normalized, {
    canvasWidth: 864,
    canvasHeight: 1152,
    figureHeightPx: 1000,
    faceBounds: { x: 350, y: 210, w: 164, h: 170 },
    mouthCenter: [432, 348],
    mouthBounds: { x: 410, y: 338, w: 44, h: 22 },
    strands: { hairBack: 420, tail: { lengthPx: 300, dampingRatio: 0.35 } },
  });

  const serializedPatch = JSON.stringify(rigPatch);
  for (const speciesToken of ['humanoid', 'muzzle', 'beak', 'slit', 'visor', 'chibi']) {
    assert.equal(serializedPatch.includes(speciesToken), false, `rigPatch must not contain "${speciesToken}"`);
  }
  assert.ok(rigPatch.jawMesh && rigPatch.headRange && rigPatch.mouth && rigPatch.physics?.chains?.hairBack);
  assert.equal('fallbackJawGain' in rigPatch.mouth, false);
  assert.equal(rigPatch.bust, false);
  assert.ok(
    Math.abs(
      rigPatch.physics.chains.hairBack.frequencyHz -
        suggestChainFrequency({ strandLengthPx: 420, figureHeightPx: 1000, figureHeightM: 1.5 })
    ) < 0.002
  );
  assert.equal(rigPatch.physics.chains.tail.dampingRatio, 0.35);
  assert.equal(metadata.mouthArchetype.validated, false);
});

test('auditRigDirectory flags UNKNOWN_PART_KEY warnings and stays clean on valid fixtures', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-audit-unknown-keys-'));
  try {
    const cleanDir = path.join(root, 'clean');
    makeCleanSyntheticRigFixture(cleanDir);
    const cleanReport = auditRigDirectory(cleanDir);
    assertReportShape(cleanReport);
    assert.deepEqual(
      cleanReport.findings.filter((f) => f.ruleId === 'UNKNOWN_PART_KEY'),
      []
    );

    const dirtyDir = path.join(root, 'dirty');
    makeCleanSyntheticRigFixture(dirtyDir);
    const dirtyRigPath = path.join(dirtyDir, 'rig.json');
    const dirtyRig = JSON.parse(fs.readFileSync(dirtyRigPath, 'utf-8'));
    dirtyRig.parts[0].tipSwing = 0.2;
    dirtyRig.parts[0].bogusKey = true;
    fs.writeFileSync(dirtyRigPath, JSON.stringify(dirtyRig, null, 2));

    const dirtyReport = auditRigDirectory(dirtyDir);
    assertReportShape(dirtyReport);
    assert.equal(dirtyReport.ok, true);
    const unknownFindings = dirtyReport.findings.filter((f) => f.ruleId === 'UNKNOWN_PART_KEY');
    assert.equal(unknownFindings.length, 1);
    assert.equal(unknownFindings[0].severity, 'warning');
    assert.deepEqual(unknownFindings[0].partIds, ['body_inner']);
    assert.deepEqual(unknownFindings[0].measured.unknownKeys, ['tipSwing', 'bogusKey']);
    assert.deepEqual(unknownFindings[0].expected.allowedKeys, [...KNOWN_RIG_PART_KEYS]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('all bundled character rigs have zero UNKNOWN_PART_KEY warnings', () => {
  const modelDir = fileURLToPath(new URL('../public/model', import.meta.url));
  const modelReport = auditRigDirectory(modelDir);
  assert.deepEqual(
    modelReport.findings.filter((f) => f.ruleId === 'UNKNOWN_PART_KEY'),
    [],
    'public/model/rig.json has unknown part keys'
  );

  const charsDir = fileURLToPath(new URL('../public/characters', import.meta.url));
  if (!fs.existsSync(charsDir)) return;

  for (const entry of fs.readdirSync(charsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const packDir = path.join(charsDir, entry.name);
    if (!fs.existsSync(path.join(packDir, 'rig.json'))) continue;
    const report = auditRigDirectory(packDir);
    const unknown = report.findings.filter((f) => f.ruleId === 'UNKNOWN_PART_KEY');
    assert.deepEqual(unknown, [], `public/characters/${entry.name}/rig.json has unknown part keys`);
  }
});
