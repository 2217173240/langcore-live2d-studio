import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveObjectURL } from 'node:buffer';
import { PNG } from 'pngjs';
import { parseRigManifest, ROLE_NAMES } from 'banana-live2d-player';
import { writeZip } from '../src/export/zipWriter.ts';
import {
  ASSEMBLER_IGNORE_ROLE,
  ASSEMBLER_ROLE_GROUPS,
  assertCanvasDimensions,
  assembleRigFromLayers,
  computeTightAlphaBounds,
  defaultGroupForRole,
  defaultZOrderForRole,
  estimateRigAnchors,
  guessPartRoleFromFilename,
  LayerAssemblyError,
  sanitizePackId,
  validateAssemblyLayers,
  zipEntriesToLocalFiles,
} from '../src/packages/layerAssembler.ts';
import { extractLocalZipEntries } from '../src/packages/localZipEntries.ts';
import { browserCreateObjectUrl, parseLocalCharacterFiles } from '../src/packages/localCharacterPack.ts';

function makeRgba(width, height, rects = []) {
  const buf = new Uint8Array(width * height * 4);
  for (const r of rects) {
    const [red, green, blue, alpha] = r.color ?? [220, 140, 120, 255];
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const idx = (y * width + x) * 4;
        buf[idx] = red;
        buf[idx + 1] = green;
        buf[idx + 2] = blue;
        buf[idx + 3] = alpha;
      }
    }
  }
  return buf;
}

function encodeCropPng(rgba, srcW, _srcH, bounds) {
  const png = new PNG({ width: bounds.w, height: bounds.h });
  const rowBytes = bounds.w * 4;
  for (let row = 0; row < bounds.h; row++) {
    const srcStart = ((bounds.y + row) * srcW + bounds.x) * 4;
    png.data.set(rgba.subarray(srcStart, srcStart + rowBytes), row * rowBytes);
  }
  return new Uint8Array(PNG.sync.write(png));
}

function makeLayer(fileName, width, height, rects, assignment) {
  return {
    fileName,
    width,
    height,
    rgba: makeRgba(width, height, rects),
    assignment: assignment ?? guessPartRoleFromFilename(fileName),
  };
}

function buildSyntheticCharacter(dx = 0, dy = 0, size = { w: 400, h: 500 }) {
  const { w, h } = size;
  return [
    makeLayer('01_face_base.png', w, h, [{ x: 120 + dx, y: 80 + dy, w: 160, h: 180 }], {
      role: 'face_base',
      side: 'C',
    }),
    makeLayer('02_body_inner.png', w, h, [{ x: 100 + dx, y: 240 + dy, w: 200, h: 240 }], {
      role: 'body_inner',
      side: 'C',
    }),
    makeLayer('03_neck_shadow.png', w, h, [{ x: 160 + dx, y: 230 + dy, w: 80, h: 40 }], {
      role: 'neck_shadow',
      side: 'C',
    }),
    makeLayer('04_eye_white_L.png', w, h, [{ x: 210 + dx, y: 150 + dy, w: 44, h: 28 }], {
      role: 'eye_sclera',
      side: 'L',
    }),
    makeLayer('05_eye_iris_L.png', w, h, [{ x: 222 + dx, y: 154 + dy, w: 20, h: 20 }], {
      role: 'eye_iris',
      side: 'L',
    }),
    makeLayer('06_eye_white_R.png', w, h, [{ x: 146 + dx, y: 150 + dy, w: 44, h: 28 }], {
      role: 'eye_sclera',
      side: 'R',
    }),
    makeLayer('07_eye_iris_R.png', w, h, [{ x: 158 + dx, y: 154 + dy, w: 20, h: 20 }], {
      role: 'eye_iris',
      side: 'R',
    }),
    makeLayer('08_mouth_open.png', w, h, [{ x: 180 + dx, y: 210 + dy, w: 40, h: 24 }], {
      role: 'mouth_cavity',
      side: 'C',
    }),
    makeLayer('09_teeth.png', w, h, [{ x: 186 + dx, y: 212 + dy, w: 28, h: 8 }], {
      role: 'mouth_teeth',
      side: 'C',
    }),
    makeLayer('10_fringe.png', w, h, [{ x: 110 + dx, y: 50 + dy, w: 180, h: 90 }], {
      role: 'hair_bangs',
      side: 'C',
    }),
  ];
}

test('the assembler offers each player role exactly once with a valid group and z-order', () => {
  const grouped = ASSEMBLER_ROLE_GROUPS.flatMap((g) => g.roles);
  assert.deepEqual([...grouped].sort(), [...ROLE_NAMES].sort());
  for (const role of ROLE_NAMES) {
    assert.equal(Number.isFinite(defaultZOrderForRole(role)), true, role);
    assert.ok(['hair', 'head', 'face', 'accessory', 'body'].includes(defaultGroupForRole(role)), role);
  }
});

test('guessPartRoleFromFilename handles canonical names, Photoshop synonyms, sides, and prefixes', () => {
  const cases = [
    ['eye_L_sclera.png', { role: 'eye_sclera', side: 'L' }],
    ['01_hood.png', { role: 'back_hair_warp', side: 'C' }],
    ['layer-3-fringe.webp', { role: 'hair_bangs', side: 'C' }],
    ['04_eyewhite_left.png', { role: 'eye_sclera', side: 'L' }],
    ['05_eyewhite_right.png', { role: 'eye_sclera', side: 'R' }],
    ['06_smile.png', { role: 'mouth_closed', side: 'C' }],
    ['torso.png', { role: 'body_inner', side: 'C' }],
    ['upper_lash_L.png', { role: 'eye_lashes_upper', side: 'L' }],
    ['lower_lash_R.png', { role: 'eye_lashes_lower', side: 'R' }],
    ['mouth_open.png', { role: 'mouth_cavity', side: 'C' }],
    ['mouth_smile.png', { role: 'mouth_closed', side: 'C' }],
    ['eye_closed_R.png', { role: 'eye_closed', side: 'R' }],
    ['front_hair.png', { role: 'hair_bangs', side: 'C' }],
    ['side_hair_L.png', { role: 'hair_side', side: 'L' }],
    ['02_face_base.png', { role: 'face_base', side: 'C' }],
    ['dir/sub/09_jacket.png', { role: 'jacket_torso', side: 'C' }],
    ['mystery_layer.png', { role: 'fallback_body', side: 'C' }],
  ];
  for (const [fileName, expected] of cases) {
    assert.deepEqual(guessPartRoleFromFilename(fileName), expected, fileName);
  }
});

test('guessPartRoleFromFilename recognizes hair_front / hair_side word order and lashes without upper or lower', () => {
  const cases = [
    ['hair_front.png', { role: 'hair_bangs', side: 'C' }],
    ['Hair Front.png', { role: 'hair_bangs', side: 'C' }],
    ['03_HairFront.webp', { role: 'hair_bangs', side: 'C' }],
    ['hair_side.png', { role: 'hair_side', side: 'C' }],
    ['hair_side_L.png', { role: 'hair_side', side: 'L' }],
    ['eyelashes_L.png', { role: 'eye_lashes_upper', side: 'L' }],
    ['eyelash-right.png', { role: 'eye_lashes_upper', side: 'R' }],
    ['lash_R.png', { role: 'eye_lashes_upper', side: 'R' }],
    ['eye_lashes_L.png', { role: 'eye_lashes_upper', side: 'L' }],
    // More specific words still win over the rules above.
    ['eyelashes_lower_L.png', { role: 'eye_lashes_lower', side: 'L' }],
    ['eyelash_closed_L.png', { role: 'eye_closed', side: 'L' }],
    ['hair_front_ribbon.png', { role: 'ribbon', side: 'C' }],
    ['hair_front_accessory.png', { role: 'fallback_head', side: 'C' }],
  ];
  for (const [fileName, expected] of cases) {
    assert.deepEqual(guessPartRoleFromFilename(fileName), expected, fileName);
  }
});

test('computeTightAlphaBounds ignores faint anti-alias dust <= threshold', () => {
  const rgba = makeRgba(64, 64, [
    { x: 2, y: 2, w: 4, h: 4, color: [255, 0, 0, 6] }, // dust <= 8
    { x: 10, y: 20, w: 12, h: 15, color: [0, 255, 0, 255] },
    { x: 50, y: 50, w: 2, h: 2, color: [0, 0, 255, 8] }, // dust === 8
  ]);
  assert.deepEqual(computeTightAlphaBounds(rgba, 64, 64, 8), { x: 10, y: 20, w: 12, h: 15 });

  const dustOnly = makeRgba(32, 32, [{ x: 4, y: 4, w: 8, h: 8, color: [255, 255, 255, 8] }]);
  assert.equal(computeTightAlphaBounds(dustOnly, 32, 32, 8), null);
});

test('validateAssemblyLayers enforces all error codes and disambiguates duplicate IDs', () => {
  // NO_FILES (empty array)
  assert.throws(
    () => validateAssemblyLayers([]),
    (err) => err instanceof LayerAssemblyError && err.code === 'NO_FILES'
  );

  // NO_FILES (all ignored)
  assert.throws(
    () =>
      validateAssemblyLayers([
        makeLayer('ref.png', 100, 100, [{ x: 1, y: 1, w: 10, h: 10 }], {
          role: ASSEMBLER_IGNORE_ROLE,
          side: 'C',
        }),
      ]),
    (err) => err instanceof LayerAssemblyError && err.code === 'NO_FILES'
  );

  // TOO_MANY_PARTS
  const tooMany = Array.from({ length: 129 }, (_, i) =>
    makeLayer(`p_${i}.png`, 32, 32, [{ x: 1, y: 1, w: 4, h: 4 }], {
      role: i === 0 ? 'face_base' : 'fallback_body',
      side: 'C',
    })
  );
  assert.throws(
    () => validateAssemblyLayers(tooMany),
    (err) => err instanceof LayerAssemblyError && err.code === 'TOO_MANY_PARTS'
  );

  // CANVAS_TOO_LARGE
  assert.throws(
    () =>
      validateAssemblyLayers([
        {
          fileName: 'huge.png',
          width: 4097,
          height: 100,
          rgba: new Uint8Array(0),
          assignment: { role: 'face_base', side: 'C' },
        },
      ]),
    (err) => err instanceof LayerAssemblyError && err.code === 'CANVAS_TOO_LARGE'
  );

  // CANVAS_MISMATCH lists EVERY filename and its dimensions
  assert.throws(
    () =>
      validateAssemblyLayers([
        makeLayer('face_a.png', 200, 300, [{ x: 10, y: 10, w: 20, h: 20 }], {
          role: 'face_base',
          side: 'C',
        }),
        makeLayer('hair_b.png', 150, 250, [{ x: 10, y: 10, w: 20, h: 20 }], {
          role: 'hair_bangs',
          side: 'C',
        }),
      ]),
    (err) => {
      assert.ok(err instanceof LayerAssemblyError);
      assert.equal(err.code, 'CANVAS_MISMATCH');
      assert.deepEqual(err.details.layers, [
        { fileName: 'face_a.png', width: 200, height: 300 },
        { fileName: 'hair_b.png', width: 150, height: 250 },
      ]);
      return true;
    }
  );

  // INVALID_RGBA
  assert.throws(
    () =>
      validateAssemblyLayers([
        {
          fileName: 'short.png',
          width: 100,
          height: 100,
          rgba: new Uint8Array(16),
          assignment: { role: 'face_base', side: 'C' },
        },
      ]),
    (err) => err instanceof LayerAssemblyError && err.code === 'INVALID_RGBA'
  );

  // EMPTY_LAYER
  assert.throws(
    () =>
      validateAssemblyLayers([
        makeLayer('blank.png', 64, 64, [], { role: 'face_base', side: 'C' }),
      ]),
    (err) =>
      err instanceof LayerAssemblyError &&
      err.code === 'EMPTY_LAYER' &&
      err.details.fileName === 'blank.png'
  );

  // MISSING_BASE_LAYER
  assert.throws(
    () =>
      validateAssemblyLayers([
        makeLayer('hair.png', 64, 64, [{ x: 5, y: 5, w: 20, h: 20 }], {
          role: 'hair_bangs',
          side: 'C',
        }),
      ]),
    (err) => err instanceof LayerAssemblyError && err.code === 'MISSING_BASE_LAYER'
  );

  // Duplicate IDs produce `_2` + non-blocking warnings; body-only warns MISSING_FACE_BASE
  const dup = validateAssemblyLayers([
    makeLayer('body.png', 100, 100, [{ x: 10, y: 10, w: 40, h: 60 }], {
      role: 'body_inner',
      side: 'C',
    }),
    makeLayer('sclera_a.png', 100, 100, [{ x: 20, y: 20, w: 12, h: 8 }], {
      role: 'eye_sclera',
      side: 'L',
    }),
    makeLayer('sclera_b.png', 100, 100, [{ x: 21, y: 20, w: 12, h: 8 }], {
      role: 'eye_sclera',
      side: 'L',
    }),
  ]);
  const ids = dup.included.map((p) => p.id);
  assert.ok(ids.includes('eye_L_sclera'));
  assert.ok(ids.includes('eye_L_sclera_2'));
  assert.ok(dup.warnings.some((w) => w.code === 'DUPLICATE_ROLE'));
  assert.ok(dup.warnings.some((w) => w.code === 'MISSING_FACE_BASE'));
});

test('estimateRigAnchors shifts strictly with painted alpha boxes and wires clipBy/eyeGaze/bangsShadow', () => {
  const base = validateAssemblyLayers(buildSyntheticCharacter(0, 0));
  const shifted = validateAssemblyLayers(buildSyntheticCharacter(40, 30));

  const a1 = estimateRigAnchors(base.included, base.canvasWidth, base.canvasHeight);
  const a2 = estimateRigAnchors(shifted.included, shifted.canvasWidth, shifted.canvasHeight);

  assert.equal(a2.headPivot[0] - a1.headPivot[0], 40);
  assert.equal(a2.headPivot[1] - a1.headPivot[1], 30);
  assert.equal(a2.neckPivot[0] - a1.neckPivot[0], 40);
  assert.equal(a2.neckPivot[1] - a1.neckPivot[1], 30);
  assert.equal(a2.eyeLCenter[0] - a1.eyeLCenter[0], 40);
  assert.equal(a2.eyeLCenter[1] - a1.eyeLCenter[1], 30);
  assert.equal(a2.eyeRCenter[0] - a1.eyeRCenter[0], 40);
  assert.equal(a2.eyeRCenter[1] - a1.eyeRCenter[1], 30);
  assert.equal(a2.mouthCenter[0] - a1.mouthCenter[0], 40);
  assert.equal(a2.mouthCenter[1] - a1.mouthCenter[1], 30);

  // Auto clipBy wiring
  assert.equal(a1.clipByMap.get('eye_L_iris'), 'eye_L_sclera');
  assert.equal(a1.clipByMap.get('eye_R_iris'), 'eye_R_sclera');
  assert.equal(a1.clipByMap.get('mouth_teeth'), 'mouth_cavity');
  assert.equal(a1.clipByMap.get('neck_shadow'), 'body_inner');

  // The iris must be able to move without leaving the painted sclera.
  assert.ok(a1.eyeGaze);
  assert.ok(a1.eyeGaze.irisX > 0 && 20 + 2 * a1.eyeGaze.irisX <= 44);
  assert.ok(a1.eyeGaze.irisUpY > 0 && 20 + 2 * a1.eyeGaze.irisUpY <= 28);

  // Zero or negative sclera-iris clearance yields 0 gaze (never clamped up to 2 / 1.5)
  const tight = validateAssemblyLayers([
    makeLayer('face.png', 200, 200, [{ x: 40, y: 20, w: 120, h: 140 }], { role: 'face_base', side: 'C' }),
    makeLayer('sclera.png', 200, 200, [{ x: 60, y: 70, w: 30, h: 20 }], { role: 'eye_sclera', side: 'L' }),
    makeLayer('iris.png', 200, 200, [{ x: 60, y: 70, w: 30, h: 20 }], { role: 'eye_iris', side: 'L' }),
  ]);
  const aTight = estimateRigAnchors(tight.included, 200, 200);
  assert.equal(aTight.eyeGaze.irisX, 0);
  assert.equal(aTight.eyeGaze.irisUpY, 0);
  assert.deepEqual(aTight.bangsShadow, { alpha: 0, offsetY: 0 });
  assert.equal(aTight.clipByMap.has('neck_shadow'), false);
  assert.equal(aTight.clipByMap.has('mouth_teeth'), false);

  const oversizedIris = validateAssemblyLayers([
    makeLayer('face.png', 200, 200, [{ x: 40, y: 20, w: 120, h: 140 }], { role: 'face_base', side: 'C' }),
    makeLayer('sclera.png', 200, 200, [{ x: 60, y: 70, w: 24, h: 16 }], { role: 'eye_sclera', side: 'L' }),
    makeLayer('iris.png', 200, 200, [{ x: 56, y: 68, w: 32, h: 20 }], { role: 'eye_iris', side: 'L' }),
  ]);
  const aOver = estimateRigAnchors(oversizedIris.included, 200, 200);
  assert.equal(aOver.eyeGaze.irisX, 0);
  assert.equal(aOver.eyeGaze.irisUpY, 0);

  // Swapped L/R eye labels normalize so eyeLCenter[0] >= eyeRCenter[0]
  const swapped = validateAssemblyLayers([
    makeLayer('face.png', 200, 200, [{ x: 40, y: 20, w: 120, h: 140 }], { role: 'face_base', side: 'C' }),
    makeLayer('eye_L_wrong.png', 200, 200, [{ x: 55, y: 70, w: 20, h: 12 }], { role: 'eye_sclera', side: 'L' }),
    makeLayer('eye_R_wrong.png', 200, 200, [{ x: 125, y: 70, w: 20, h: 12 }], { role: 'eye_sclera', side: 'R' }),
  ]);
  const aSwapped = estimateRigAnchors(swapped.included, 200, 200);
  assert.ok(aSwapped.eyeLCenter[0] >= aSwapped.eyeRCenter[0]);
  assert.equal(aSwapped.eyeLCenter[0], 135);
  assert.equal(aSwapped.eyeRCenter[0], 65);
});

test('sanitizePackId produces ASCII IDs and preserves Unicode display names across all 5 locales', async () => {
  assert.equal(sanitizePackId('My Hero Cat!'), 'my-hero-cat');
  const unicodeId = sanitizePackId('小猫');
  assert.match(unicodeId, /^custom-[0-9a-f]{8}$/);
  assert.equal(unicodeId, sanitizePackId('小猫'));

  const assembled = await assembleRigFromLayers({
    characterName: '小猫',
    layers: buildSyntheticCharacter(),
    encodeCrop: encodeCropPng,
    encodeAvatar: encodeCropPng,
  });
  assert.equal(assembled.packJson.id, unicodeId);
  assert.equal(assembled.rigJson.modelName, '小猫');
  assert.equal(assembled.rigJson.bust, false);
  assert.equal('faceTurn' in assembled.rigJson, false);
  assert.equal('head9Axis' in assembled.rigJson, false);
  for (const locale of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']) {
    assert.equal(assembled.packJson.i18n[locale].name, '小猫');
  }
});

test('end-to-end round-trip: assembleRigFromLayers -> writeZip -> extractLocalZipEntries -> parseLocalCharacterFiles', async () => {
  const assembled = await assembleRigFromLayers({
    characterName: 'Synth Avatar',
    layers: buildSyntheticCharacter(),
    encodeCrop: encodeCropPng,
    encodeAvatar: encodeCropPng,
  });

  // Validates against player parseRigManifest (player normalizes bust: false -> null)
  const parsed = parseRigManifest(assembled.rigJson, assembled.packJson.id);
  assert.equal(parsed.parts.length, 10);
  assert.equal(assembled.rigJson.bust, false);
  assert.equal(parsed.bust, null);

  const allocated = [];
  const importPacks = (entries) => parseLocalCharacterFiles(entries, {
    sourceId: 'assembler:synth-avatar',
    label: 'synth-avatar.zip',
    createObjectUrl(bytes, mime) {
      const url = browserCreateObjectUrl(bytes, mime);
      allocated.push(url);
      return url;
    },
    revokeObjectUrl: (url) => URL.revokeObjectURL(url),
  });
  const [preview] = importPacks(zipEntriesToLocalFiles(assembled.entries));
  const [reloaded] = importPacks(await extractLocalZipEntries(writeZip(assembled.entries)));
  try {
    for (const pack of [preview, reloaded]) {
      assert.equal(pack.id, 'synth-avatar');
      const rig = pack.localSource.rigJson;
      const iris = rig.parts.find((part) => part.id === 'eye_L_iris');
      assert.equal(iris.clipBy, 'eye_L_sclera');
      assert.deepEqual(iris.bounds, { x: 222, y: 154, w: 20, h: 20 });
      const url = pack.localSource.assetUrls.get('parts/eye_L_iris.png');
      const png = PNG.sync.read(Buffer.from(await resolveObjectURL(url).arrayBuffer()));
      assert.deepEqual([png.width, png.height], [20, 20]);
      assert.deepEqual([...png.data.subarray(0, 4)], [220, 140, 120, 255]);
      const avatar = resolveObjectURL(pack.avatar.candidates[0]);
      assert.equal(avatar.type, 'image/png');
      const portrait = PNG.sync.read(Buffer.from(await avatar.arrayBuffer()));
      assert.deepEqual([portrait.width, portrait.height], [160, 180]);
    }
    assert.deepEqual(reloaded.localSource.rigJson, preview.localSource.rigJson);
    assert.deepEqual(reloaded.render, preview.render);
  } finally {
    preview.localSource.revoke();
    reloaded.localSource.revoke();
  }
  assert.ok(allocated.every((url) => !resolveObjectURL(url)));

  const brokenEntries = assembled.entries.filter((entry) => entry.path !== 'parts/eye_L_iris.png');
  const before = allocated.length;
  assert.throws(() => importPacks(zipEntriesToLocalFiles(brokenEntries)), /Missing local part texture/);
  assert.ok(allocated.length > before);
  assert.ok(allocated.slice(before).every((url) => !resolveObjectURL(url)));
});

test('assertCanvasDimensions rejects oversized or invalid dimensions', () => {
  assert.doesNotThrow(() => assertCanvasDimensions('ok.png', 4096, 4096));
  for (const [w, h] of [
    [0, 100],
    [-10, 100],
    [100.5, 100],
    [4097, 100],
    [100, 5000],
  ]) {
    assert.throws(
      () => assertCanvasDimensions('oversized.png', w, h),
      (err) =>
        err instanceof LayerAssemblyError &&
        err.code === 'CANVAS_TOO_LARGE' &&
        err.details?.fileName === 'oversized.png'
    );
  }
});
