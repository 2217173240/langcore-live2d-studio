import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { EXPRESSION_PRESETS, parseRigManifest } from 'banana-live2d-player';
import { createAtomicPackWriter } from '../scripts/rigkit/index.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const recipe = path.join(repo, 'scripts/recipes/ai-girls.recipe.mjs');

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
  // Memo has a 1:1 side-hair texture whose authored margin is wider than the automatic crop.
  const ids = ['ai-mimo', 'ai-deepseek-memo'];
  const run = (...args) => execFileSync(process.execPath, [recipe, ...args], {
    cwd: work,
    env: { ...process.env, AI_GIRLS_SRC_DIR: path.join(work, 'sheets') },
    stdio: 'pipe',
  });
  run('--unpack', 'sheets', ...ids);
  assert.throws(() => run('--unpack', 'sheets', ...ids), /directory must be empty/);
  run('--out', 'rebuilt');
  assert.throws(() => run('--out', 'rebuilt'), /directory must be empty/);

  for (const id of ids) {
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
    assertDirTreesMatch(repo, path.join(work, 'rebuilt'), [
      path.join('src', 'characters', id, 'pack.json'),
      ...['avatar.png', 'rig.json', 'LICENSE.md'].map(file => path.join(assets, file)),
      ...rig.parts.map(p => path.join(assets, 'parts', p.id + '.png')),
    ]);
  }
});

test('AI Girls round-trips supersampled nativePng parts, Schema 2 fields, and pack metadata', (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-girls-hd-test-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  // Gemini combines supersampled facial layers, a 1:1 body sheet and an authored hand grip.
  const id = 'ai-gemini';
  const assets = path.join('public', 'characters', id);
  const packPath = path.join('src', 'characters', id, 'pack.json');
  const srcDir = path.join(work, 'sheets', id);
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const run = (env, ...args) => execFileSync(process.execPath, [recipe, ...args, id], {
    cwd: work,
    env: { ...process.env, AI_GIRLS_PACK_ROOT: repo, AI_GIRLS_SRC_DIR: path.join(work, 'sheets'), ...env },
    stdio: 'pipe',
  });
  run({}, '--unpack', 'sheets');
  const meta = read(path.join(srcDir, 'pack-meta.json'));
  const spec = read(path.join(srcDir, 'parts.json'));
  const part = name => spec.parts.find(p => p.id === name);
  const source = read(path.join(repo, assets, 'rig.json'));
  for (const name of ['back_hair', 'face_base']) {
    const native = fs.readFileSync(path.join(repo, assets, 'parts', name + '.png'));
    const { width, height } = PNG.sync.read(native);
    const { bounds } = source.parts.find(p => p.id === name);
    assert.ok(width > bounds.w && height > bounds.h);
    assert.ok(native.equals(fs.readFileSync(path.join(srcDir, name + '.png'))));
    assert.deepEqual(part(name).bounds, bounds);
  }
  assert.equal('bounds' in part('body_inner'), false);

  meta.transform = { target: 'ai-gpt', icon: '✨', label: { 'zh-CN': '切换形态', en: 'Transform' }, keywords: 'switch' };
  meta.expressions = [EXPRESSION_PRESETS[0]];
  meta.props = read(path.join(repo, 'src/characters/nukoruku/pack.json')).props;
  const rear = part('back_hair');
  Object.assign(rear, {
    role: 'back_hair_warp', side: 'C', followBody: 0.3, strandGroup: true,
    drape: { cols: 1, rows: 1, weights: [0, 0, 1, 1], amp: 12 },
    swing: { amp: 0.4, follow: 0.2, bend: 0.15 },
    strand: { path: [rear.pivot, [rear.pivot[0], rear.bounds.y + rear.bounds.h]], outer: 0.5, amp: 0.3 },
    zAnchor: { below: 'body_inner' }, headAnchor: { at: rear.pivot, kind: 'back' }, globeLayer: 'base',
  });
  Object.assign(part('face_base'), {
    role: 'face_base', rideHead: true, ledGlow: false, maskOnly: false,
    angleOpacity: { x: { minOpacity: 0.2, maxOpacity: 1, fadeInStart: -20, fadeInEnd: -5 } },
  });
  Object.assign(part('neck_shadow'), { blend: 'multiply', clipInvert: false });
  part('nose').roleAs = 'face_base';
  Object.assign(part('arm_R').grip, { part2: 'back_hair', at2: [550, 334] });
  fs.writeFileSync(path.join(srcDir, 'pack-meta.json'), JSON.stringify(meta));
  fs.writeFileSync(path.join(srcDir, 'parts.json'), JSON.stringify(spec));

  run({}, '--out', 'built');
  const built = path.join(work, 'built');
  const rig = read(path.join(built, assets, 'rig.json'));
  const pack = read(path.join(built, packPath));
  const parsed = parseRigManifest(rig, id);
  const z = name => parsed.parts.find(p => p.id === name).zIndex;
  assert.ok(z('cat_tail') < z('back_hair') && z('back_hair') < z('body_inner'));
  assert.deepEqual(pack.render, read(path.join(repo, packPath)).render);
  for (const key of ['render', 'transform', 'expressions', 'props']) assert.deepEqual(pack[key], meta[key], key);
  for (const expected of spec.parts) {
    const actual = rig.parts.find(p => p.id === expected.id);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(actual[key], value, expected.id + '.' + key);
  }
  const pngs = source.parts.map(p => path.join(assets, 'parts', p.id + '.png'));
  assertDirTreesMatch(repo, built, pngs);
  run({ AI_GIRLS_PACK_ROOT: built }, '--unpack', 'unpacked');
  const unpacked = read(path.join(work, 'unpacked', id, 'parts.json'));
  assert.deepEqual(unpacked.parts, spec.parts);
  run({ AI_GIRLS_SRC_DIR: path.join(work, 'unpacked') }, '--out', 'rebuilt');
  assertDirTreesMatch(built, path.join(work, 'rebuilt'), [
    packPath, ...['avatar.png', 'rig.json', 'LICENSE.md'].map(file => path.join(assets, file)), ...pngs,
  ]);

  // A single missing native texel under the left eye must fail the full-resolution coverage check.
  const badRearPath = path.join(srcDir, 'back_hair.png');
  const originalRear = fs.readFileSync(badRearPath);
  const hole = PNG.sync.read(originalRear);
  const [x, y] = spec.header.eyeLCenter;
  const u = Math.floor((x - rear.bounds.x) / rear.bounds.w * hole.width);
  const v = Math.floor((y - rear.bounds.y) / rear.bounds.h * hole.height);
  const alpha = (v * hole.width + u) * 4 + 3;
  assert.ok(hole.data[alpha] >= 128);
  hole.data[alpha] = 0;
  fs.writeFileSync(badRearPath, PNG.sync.write(hole));
  assert.throws(() => run({}, '--out', 'bad-hole'), /missing rear hair under face/);
  fs.writeFileSync(badRearPath, originalRear);

  const grip = part('arm_R').grip;
  for (const key of ['at', 'at2']) {
    const point = grip[key];
    grip[key] = [10, 10];
    fs.writeFileSync(path.join(srcDir, 'parts.json'), JSON.stringify(spec));
    assert.throws(() => run({}, '--out', 'bad-grip-' + key), /grip on arm_R misses/);
    grip[key] = point;
  }
  rear.zAnchor = 'body_inner';
  fs.writeFileSync(path.join(srcDir, 'parts.json'), JSON.stringify(spec));
  assert.throws(() => run({}, '--out', 'bad-anchor'), /RUNTIME_PARSE_FAILED.*zAnchor/);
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
