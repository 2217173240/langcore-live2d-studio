import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { createAtomicPackWriter } from '../scripts/rigkit/index.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const recipe = path.join(repo, 'scripts/recipes/ai-girls.recipe.mjs');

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

function writePng(file, png) {
  fs.writeFileSync(file, PNG.sync.write(png));
}

function assertDirTreesMatch(dirA, dirB, relFiles) {
  for (const file of relFiles) {
    const source = fs.readFileSync(path.join(dirA, file));
    const rebuilt = fs.readFileSync(path.join(dirB, file));
    if (file.endsWith('.png')) {
      // zlib encoding may differ across platforms, so compare RGBA pixel by pixel.
      const a = PNG.sync.read(source);
      const b = PNG.sync.read(rebuilt);
      assert.equal(a.width, b.width, file);
      assert.equal(a.height, b.height, file);
      assert.ok(a.data.equals(b.data), file);
    } else {
      // Git may check out text with CRLF on Windows.
      assert.equal(rebuilt.toString().replaceAll('\r\n', '\n'), source.toString().replaceAll('\r\n', '\n'), file);
    }
  }
}

test('AI Girls can rebuild a complete rig from the distributed parts in an empty workspace', (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-girls-test-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const id = 'ai-mimo';
  const run = (...args) => execFileSync(process.execPath, [recipe, ...args], {
    cwd: work,
    env: { ...process.env, AI_GIRLS_SRC_DIR: path.join(work, 'sheets') },
    stdio: 'pipe',
  });
  run('--unpack', 'sheets', id);
  assert.throws(() => run('--unpack', 'sheets', id), /directory must be empty/);
  run('--out', 'rebuilt');
  assert.throws(() => run('--out', 'rebuilt'), /directory must be empty/);

  const assets = path.join('public', 'characters', id);
  const rig = JSON.parse(fs.readFileSync(path.join(repo, assets, 'rig.json'), 'utf8'));
  const unpackedSpec = JSON.parse(fs.readFileSync(path.join(work, 'sheets', id, 'parts.json'), 'utf8'));
  const backHairSpec = unpackedSpec.parts.find((p) => p.id === 'back_hair');
  const sheet = PNG.sync.read(fs.readFileSync(path.join(work, 'sheets', id, 'back_hair.png')));
  if (backHairSpec.bounds) {
    assert.ok(sheet.width >= backHairSpec.bounds.w && sheet.height >= backHairSpec.bounds.h);
  } else {
    assert.equal(sheet.width, rig.canvasWidth);
    assert.equal(sheet.height, rig.canvasHeight);
  }
  const files = [
    path.join('src', 'characters', id, 'pack.json'),
    ...['avatar.png', 'rig.json', 'LICENSE.md'].map(file => path.join(assets, file)),
    ...rig.parts.map(p => path.join(assets, 'parts', p.id + '.png')),
  ];
  assertDirTreesMatch(repo, path.join(work, 'rebuilt'), files);
});

test('AI Girls round-trips supersampled nativePng parts, Schema 2 fields, and pack metadata', (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-girls-hd-test-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const id = 'ai-synth-hd';
  const srcDir = path.join(work, 'src-sheets', id);
  fs.mkdirSync(srcDir, { recursive: true });

  // 2x supersampled back_hair & face_base (logical 40x40 -> native 80x80) plus 1:1 full-canvas arm_R
  const rearNative = makePng(80, 80, (x, y) => {
    const dx = x - 40;
    const dy = y - 40;
    return dx * dx + dy * dy <= 34 * 34 ? [40, 50, 90, 255] : [0, 0, 0, 0];
  });
  const faceNative = makePng(64, 64, (x, y) => {
    const dx = x - 32;
    const dy = y - 32;
    return dx * dx + dy * dy <= 24 * 24 ? [250, 220, 200, 255] : [0, 0, 0, 0];
  });
  const armSheet = makePng(100, 100, (x, y) =>
    x >= 44 && x < 64 && y >= 48 && y < 78 ? [80, 110, 180, 255] : [0, 0, 0, 0]
  );
  const avatarPng = makePng(32, 32, (x, y) =>
    x >= 4 && x < 28 && y >= 4 && y < 28 ? [250, 220, 200, 255] : [0, 0, 0, 0]
  );
  writePng(path.join(srcDir, 'back_hair.png'), rearNative);
  writePng(path.join(srcDir, 'face_base.png'), faceNative);
  writePng(path.join(srcDir, 'arm_R.png'), armSheet);
  writePng(path.join(srcDir, 'avatar.png'), avatarPng);

  const render = { bangsShadow: { alpha: 0.16, offsetY: 4 }, lashBend: true, cheekCurve: 1.4 };
  const transform = {
    target: 'ai-synth-alt',
    icon: 'sparkles',
    label: { 'zh-CN': '切换形态', en: 'Transform' },
    keywords: 'switch alt',
  };
  const expressions = [{ id: 'wink', label: 'Wink', icon: 'eye', params: { ParamEyeLOpen: 0 } }];
  const props = [{
    id: 'prop_bow',
    icon: 'bow',
    attach: 'head',
    label: { 'zh-CN': '蝴蝶结', en: 'Bow' },
    keywords: 'bow ribbon',
  }];
  const meta = {
    id,
    creator: { name: 'Tester', url: 'https://example.com' },
    order: 999,
    collection: 'ai-girls',
    accent: '#8899FF',
    modelName: 'ai-synth-hd',
    version: '1.0.0',
    license: 'Test License',
    licenseMarkdown: '# Test\n',
    render,
    transform,
    expressions,
    props,
    i18n: {
      'zh-CN': { name: '测试', studioTitle: '测试 Studio', tagline: 'tag', featureHint: 'hint', keywords: 'kw' },
      en: { name: 'Test', studioTitle: 'Test Studio', tagline: 'tag', featureHint: 'hint', keywords: 'kw' },
    },
  };
  const drape = { cols: 1, rows: 1, weights: [0, 0, 1, 1], amp: 12 };
  const swing = { amp: 0.4, follow: 0.2, bend: 0.15 };
  const strand = { path: [[50, 20], [50, 60]], outer: 0.5, amp: 0.3 };
  const angleOpacity = { x: { minOpacity: 0.2, maxOpacity: 1, fadeInStart: -20, fadeInEnd: -5 } };
  const spec = {
    canvas: [100, 100],
    header: { headPivot: [50, 60], neckPivot: [50, 68], eyeLCenter: [56, 44], eyeRCenter: [44, 44], mouthCenter: [50, 52] },
    parts: [
      {
        id: 'back_hair',
        name: 'Back Hair',
        nameZh: '后发',
        group: 'hair',
        bounds: { x: 30, y: 26, w: 40, h: 40 },
        pivot: [50, 34],
        meshCols: 8,
        meshRows: 8,
        role: 'hair_back',
        side: 'C',
        drape,
        followBody: 0.3,
        swing,
        strand,
        strandGroup: 'rear',
        zAnchor: 'body_inner',
        headAnchor: true,
        globeLayer: 0.5,
      },
      {
        id: 'face_base',
        name: 'Face Base',
        nameZh: '脸部底图',
        group: 'head',
        bounds: { x: 34, y: 30, w: 32, h: 32 },
        pivot: [50, 60],
        meshCols: 6,
        meshRows: 6,
        role: 'face',
        rideHead: true,
        ledGlow: false,
        clipInvert: false,
        maskOnly: false,
        blend: 'normal',
        angleOpacity,
      },
      {
        id: 'arm_R',
        name: 'Right Arm',
        nameZh: '右臂',
        group: 'body',
        pivot: [54, 50],
        meshCols: 4,
        meshRows: 4,
        roleAs: 'prop_hand',
        grip: { part: 'face_base', at: [50, 50], part2: 'back_hair', at2: [52, 54] },
      },
    ],
  };
  fs.writeFileSync(path.join(srcDir, 'pack-meta.json'), JSON.stringify(meta, null, 2) + '\n');
  fs.writeFileSync(path.join(srcDir, 'parts.json'), JSON.stringify(spec, null, 2) + '\n');

  const run = (env, ...args) => execFileSync(process.execPath, [recipe, ...args], {
    cwd: work,
    env: { ...process.env, ...env },
    stdio: 'pipe',
  });

  run({ AI_GIRLS_SRC_DIR: path.join(work, 'src-sheets') }, '--out', 'built', id);
  const builtRig = JSON.parse(fs.readFileSync(path.join(work, 'built/public/characters', id, 'rig.json'), 'utf8'));
  const builtPack = JSON.parse(fs.readFileSync(path.join(work, 'built/src/characters', id, 'pack.json'), 'utf8'));
  assert.deepEqual(builtPack.render, render);
  assert.deepEqual(builtPack.transform, transform);
  assert.deepEqual(builtPack.expressions, expressions);
  assert.deepEqual(builtPack.props, props);

  const builtBack = builtRig.parts.find(p => p.id === 'back_hair');
  const builtFace = builtRig.parts.find(p => p.id === 'face_base');
  const builtArm = builtRig.parts.find(p => p.id === 'arm_R');
  assert.deepEqual(builtBack.bounds, { x: 30, y: 26, w: 40, h: 40 });
  assert.deepEqual(builtBack.drape, drape);
  assert.deepEqual(builtBack.swing, swing);
  assert.deepEqual(builtBack.strand, strand);
  assert.equal(builtBack.role, 'hair_back');
  assert.equal(builtBack.side, 'C');
  assert.equal(builtBack.followBody, 0.3);
  assert.equal(builtBack.strandGroup, 'rear');
  assert.equal(builtBack.zAnchor, 'body_inner');
  assert.equal(builtBack.headAnchor, true);
  assert.equal(builtBack.globeLayer, 0.5);
  assert.equal(builtFace.rideHead, true);
  assert.equal(builtFace.ledGlow, false);
  assert.equal(builtFace.clipInvert, false);
  assert.equal(builtFace.maskOnly, false);
  assert.equal(builtFace.blend, 'normal');
  assert.deepEqual(builtFace.angleOpacity, angleOpacity);
  assert.equal(builtArm.roleAs, 'prop_hand');

  const builtRearPng = PNG.sync.read(fs.readFileSync(path.join(work, 'built/public/characters', id, 'parts/back_hair.png')));
  assert.equal(builtRearPng.width, 80);
  assert.equal(builtRearPng.height, 80);

  // Unpack -> rebuild must stay 100% bit-exact lossless for native crops and metadata.
  run({ AI_GIRLS_PACK_ROOT: path.join(work, 'built') }, '--unpack', 'unpacked', id);
  const unpackedSpec = JSON.parse(fs.readFileSync(path.join(work, 'unpacked', id, 'parts.json'), 'utf8'));
  assert.deepEqual(unpackedSpec.parts.find(p => p.id === 'back_hair').bounds, { x: 30, y: 26, w: 40, h: 40 });
  assert.equal('bounds' in unpackedSpec.parts.find(p => p.id === 'arm_R'), false);
  run({ AI_GIRLS_SRC_DIR: path.join(work, 'unpacked') }, '--out', 'rebuilt', id);

  const assets = path.join('public', 'characters', id);
  const files = [
    path.join('src', 'characters', id, 'pack.json'),
    ...['avatar.png', 'rig.json', 'LICENSE.md'].map(file => path.join(assets, file)),
    ...builtRig.parts.map(p => path.join(assets, 'parts', p.id + '.png')),
  ];
  assertDirTreesMatch(path.join(work, 'built'), path.join(work, 'rebuilt'), files);

  // Verify logical-space coverage check rejects rear hair missing under supersampled face_base.
  const badHoleDir = path.join(work, 'bad-hole', id);
  fs.cpSync(srcDir, badHoleDir, { recursive: true });
  const holeRear = makePng(80, 80, (x, y) => {
    const dx = x - 40;
    const dy = y - 40;
    if (dx * dx + dy * dy <= 10 * 10) return [0, 0, 0, 0];
    return dx * dx + dy * dy <= 34 * 34 ? [40, 50, 90, 255] : [0, 0, 0, 0];
  });
  writePng(path.join(badHoleDir, 'back_hair.png'), holeRear);
  assert.throws(
    () => run({ AI_GIRLS_SRC_DIR: path.join(work, 'bad-hole') }, '--out', 'bad-out-1', id),
    /missing rear hair under face/,
  );

  // Verify logical-space grip check rejects a grip coordinate missing the target part.
  const badGripDir = path.join(work, 'bad-grip', id);
  fs.cpSync(srcDir, badGripDir, { recursive: true });
  const badSpec = structuredClone(spec);
  badSpec.parts.find(p => p.id === 'arm_R').grip = { part: 'face_base', at: [10, 10] };
  fs.writeFileSync(path.join(badGripDir, 'parts.json'), JSON.stringify(badSpec, null, 2) + '\n');
  assert.throws(
    () => run({ AI_GIRLS_SRC_DIR: path.join(work, 'bad-grip') }, '--out', 'bad-out-2', id),
    /grip on arm_R misses/,
  );
});

test('a rejected rig leaves the playable pack intact', (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-girls-replace-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const id = 'ai-mimo';
  const original = path.join(repo, 'public', 'characters', id);
  const target = path.join(work, id);
  fs.cpSync(original, target, { recursive: true });
  const { parts, ...header } = JSON.parse(fs.readFileSync(path.join(original, 'rig.json'), 'utf8'));
  const { eyeLCenter, ...missingEye } = header;
  for (const [candidate, layers, valid] of [
    [missingEye, parts, false],
    [header, parts.filter(p => p.id !== 'eye_L_sclera'), false],
    [header, parts, true],
  ]) {
    const writer = createAtomicPackWriter(target, id, header.canvasWidth, header.canvasHeight);
    try {
      for (const part of layers) {
        const nativePng = PNG.sync.read(fs.readFileSync(path.join(original, 'parts', part.id + '.png')));
        writer.registerPart({ ...part, pivotPx: part.pivot, nativePng, includeInSanity: false });
      }
      writer.writeAvatar(PNG.sync.read(fs.readFileSync(path.join(original, 'avatar.png'))));
      if (valid) {
        writer.commit(candidate);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, 'rig.json'), 'utf8')).parts, parts);
        continue;
      }
      assert.throws(() => writer.commit(candidate));
    } finally {
      writer.abort();
    }
    for (const file of ['rig.json', 'LICENSE.md', 'avatar.png', ...parts.map(p => 'parts/' + p.id + '.png')]) {
      assert.ok(fs.readFileSync(path.join(original, file)).equals(fs.readFileSync(path.join(target, file))), file);
    }
  }
});
