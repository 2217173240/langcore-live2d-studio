import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import {
  cleanAlphaDust,
  createAtomicPackWriter,
  saveNativePart,
} from '../scripts/rigkit/index.mjs';
import { auditRigDirectory } from '../scripts/rigkit/audit-layers.mjs';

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
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.warnings, []);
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
          id: 'prop_price_tag',
          name: 'Price Tag',
          nameZh: 'Price Tag',
          group: 'accessory',
          zIndex: 6,
          pivot: [220, 80],
          meshCols: 4,
          meshRows: 4,
          src: './parts/prop_price_tag.png',
          bounds: { x: 210, y: 70, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'prop_handbag_explicit',
          name: 'Handbag Explicit',
          nameZh: 'Handbag Explicit',
          group: 'accessory',
          role: 'prop_float',
          zIndex: 7,
          pivot: [220, 100],
          meshCols: 4,
          meshRows: 4,
          src: './parts/prop_handbag_explicit.png',
          bounds: { x: 210, y: 90, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'prop_legacy_attach',
          name: 'Legacy Attach',
          nameZh: 'Legacy Attach',
          group: 'accessory',
          attach: 'head',
          zIndex: 8,
          pivot: [220, 120],
          meshCols: 4,
          meshRows: 4,
          src: './parts/prop_legacy_attach.png',
          bounds: { x: 210, y: 110, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'cat_ear_L',
          name: 'Cat Ear L',
          nameZh: 'Cat Ear L',
          group: 'accessory',
          zIndex: 9,
          pivot: [170, 30],
          meshCols: 4,
          meshRows: 4,
          src: './parts/cat_ear_L.png',
          bounds: { x: 162, y: 22, w: 16, h: 16 },
          visible: true,
          opacity: 1,
        },
        {
          id: 'cat_ear_R',
          name: 'Cat Ear R',
          nameZh: 'Cat Ear R',
          group: 'accessory',
          ledGlow: false,
          glowOverlay: false,
          zIndex: 10,
          pivot: [90, 30],
          meshCols: 4,
          meshRows: 4,
          src: './parts/cat_ear_R.png',
          bounds: { x: 82, y: 22, w: 16, h: 16 },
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
      'prop_chat_bubble.png': tinySolid,
      'prop_price_tag.png': tinySolid,
      'prop_handbag_explicit.png': tinySolid,
      'prop_legacy_attach.png': tinySolid,
      'cat_ear_L.png': tinySolid,
      'cat_ear_R.png': tinySolid,
    });

    const result = auditRigDirectory(dir);
    assert.equal(result.ok, true);

    const warnCodes = new Set(result.warnings.map((w) => w.code));
    assert.ok(warnCodes.has('DUPLICATE_OVERLAP_PAIR'), 'expected DUPLICATE_OVERLAP_PAIR warning');
    assert.ok(warnCodes.has('ALPHA_DUST'), 'expected ALPHA_DUST warning');
    assert.ok(warnCodes.has('SCLERA_PINHOLE'), 'expected SCLERA_PINHOLE warning');
    assert.ok(warnCodes.has('TEETH_UPPER_CLIPPED'), 'expected TEETH_UPPER_CLIPPED warning');
    assert.ok(warnCodes.has('PROP_HAND_SUBSTRING'), 'expected PROP_HAND_SUBSTRING warning for prop_price_tag');
    assert.ok(warnCodes.has('DEPRECATED_PART_ATTACH'), 'expected DEPRECATED_PART_ATTACH warning');
    assert.ok(warnCodes.has('DEPRECATED_GLOW_OVERLAY'), 'expected DEPRECATED_GLOW_OVERLAY warning');
    assert.ok(warnCodes.has('EYE_FRAMING_OUT_OF_RANGE'), 'expected EYE_FRAMING_OUT_OF_RANGE warning');
    assert.equal(
      result.warnings.some((w) => w.partId === 'prop_chat_bubble'),
      false,
      'prop_chat_bubble must not falsely trigger a prop_head warning under banana-live2d-player 0.10.0'
    );
    assert.equal(
      result.warnings.some((w) => w.partId === 'prop_handbag_explicit'),
      false,
      'explicit role: "prop_float" must suppress PROP_HAND_SUBSTRING warning'
    );
    const handWarn = result.warnings.find((w) => w.code === 'PROP_HAND_SUBSTRING');
    assert.equal(handWarn.partId, 'prop_price_tag');
    assert.match(handWarn.message, /"role"/);
    assert.doesNotMatch(handWarn.message, /"attach"/);

    const pinhole = result.warnings.find((w) => w.code === 'SCLERA_PINHOLE');
    assert.equal(pinhole.details.pinholeCount, 9);

    assert.ok(
      result.notes.some((n) => n.includes('cat_ear_L') && n.includes('ledGlow')),
      'expected cat_ear_L ledGlow note'
    );
    assert.equal(
      result.notes.some((n) => n.includes('glowOverlay')),
      false,
      'notes must reference ledGlow instead of removed glowOverlay'
    );
    assert.equal(
      result.notes.some((n) => n.includes('cat_ear_R')),
      false,
      'explicit ledGlow: false must suppress the cat_ear_R note'
    );

    // CLI --json & --overlap-warn smoke test (CWD-independent path)
    const auditCliPath = fileURLToPath(new URL('../scripts/rigkit/audit-layers.mjs', import.meta.url));
    const stdout = execFileSync(
      process.execPath,
      [auditCliPath, dir, '--json', '--overlap-warn', '0.35'],
      { encoding: 'utf-8' }
    );
    const cliReport = JSON.parse(stdout);
    assert.equal(cliReport.ok, true);
    assert.ok(cliReport.warnings.some((w) => w.code === 'DUPLICATE_OVERLAP_PAIR'));

    // Dimension hard limit and VRAM budget hard/warn thresholds
    const budgetFail = auditRigDirectory(dir, { maxPartDimHard: 60, packVramHardBytes: 1024 });
    assert.equal(budgetFail.ok, false);
    const errCodes = new Set(budgetFail.errors.map((e) => e.code));
    assert.ok(errCodes.has('PART_DIM_EXCEEDED'));
    assert.ok(errCodes.has('PACK_VRAM_HARD'));

    const budgetWarn = auditRigDirectory(dir, { packVramWarnBytes: 1024, packVramHardBytes: 1024 * 1024 * 64 });
    assert.equal(budgetWarn.ok, true);
    assert.ok(budgetWarn.warnings.some((w) => w.code === 'PACK_VRAM_WARN'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
