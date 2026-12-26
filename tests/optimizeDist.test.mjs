import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { zipSync } from 'fflate';
import {
  assertExactRgbaMatch,
  filterDeploymentPacks,
  optimizeDist,
  parseCliArgs,
  parsePam,
  resolveBinary,
  scanPngChunks,
} from '../scripts/deploy/optimize-dist.mjs';
import { resolvePartDownloadHref } from '../src/utils/optimizedPartSrc.ts';
import { packVisibility } from '../src/characters/packVisibility.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPTIMIZE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'deploy', 'optimize-dist.mjs');
const PUBLIC_HEADERS_PATH = path.join(REPO_ROOT, 'public', '_headers');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function injectChunkBeforeIdat(pngBuffer, type, data) {
  let offset = 8;
  while (offset + 8 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const chunkType = pngBuffer.toString('ascii', offset + 4, offset + 8);
    if (chunkType === 'IDAT') {
      return Buffer.concat([
        pngBuffer.subarray(0, offset),
        makePngChunk(type, data),
        pngBuffer.subarray(offset),
      ]);
    }
    offset += 12 + length;
  }
  throw new Error('IDAT chunk not found');
}

function createSyntheticRgbaPng(width, height, pixelFn) {
  const png = new PNG({ width, height, colorType: 6 });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y);
      const idx = (y * width + x) * 4;
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = a;
    }
  }
  return PNG.sync.write(png, { colorType: 6 });
}

function createSyntheticRgbPng(width, height, pixelFn) {
  const png = new PNG({ width, height, colorType: 2, inputHasAlpha: false });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelFn(x, y);
      const idx = (y * width + x) * 4;
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png, { colorType: 2 });
}

function makePamBuffer(width, height, depth, pixels) {
  const tupltype = depth === 4 ? 'RGB_ALPHA' : 'RGB';
  const header = Buffer.from(
    `P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH ${depth}\nMAXVAL 255\nTUPLTYPE ${tupltype}\nENDHDR\n`,
    'ascii',
  );
  return Buffer.concat([header, Buffer.from(pixels)]);
}

function snapshotDist(dir, base = dir, out = new Map()) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      snapshotDist(full, base, out);
    } else if (entry.isFile()) {
      const rel = path.relative(base, full).split(path.sep).join('/');
      const hash = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      out.set(rel, hash);
    }
  }
  return out;
}

function writeFileEnsureDir(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function deploymentFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-visibility-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = rel => path.join(root, 'dist', rel);
  const png = fs.readFileSync(path.join(REPO_ROOT, 'public/model/avatar.png'));
  function pack(id, { disabled = false, avatar = 'avatar.png', part = `./characters/${id}/face.png` } = {}) {
    const base = `characters/${id}`;
    writeFileEnsureDir(path.join(root, 'src', base, 'pack.json'), JSON.stringify({
      id, disabled, schema: 1, assetBase: `./${base}`, avatar: { candidates: [avatar] },
    }));
    writeFileEnsureDir(file(`${base}/rig.json`), JSON.stringify({ parts: [{ src: part }] }));
    writeFileEnsureDir(file(`${base}/avatar.png`), png);
    writeFileEnsureDir(file(`${base}/face.png`), png);
  }
  return { root, file, pack };
}

test('deployment follows the resolved Studio flag and removes only exact hidden pack trees', t => {
  for (const flag of [undefined, 'false', '0', false, '1', 'true', true, 'unknown']) {
    const { root, file, pack } = deploymentFixture(t);
    pack('dafeiyu');
    pack('dafeiyu-q');
    pack('murasame', { disabled: true });
    const derived = 'assets/opt/characters/dafeiyu/face.1234abcd.webp';
    writeFileEnsureDir(file(derived), 'previous build');
    for (const rel of ['characters/CREDITS.md', 'characters/unknown/avatar.png', '_headers', 'downloads/README.txt']) {
      writeFileEnsureDir(file(rel), rel);
    }
    const visible = [true, 'true', '1'].includes(flag);
    assert.equal(packVisibility({ id: 'dafeiyu' }, flag) === true, visible);
    assert.equal(packVisibility({ id: 'dafeiyu', disabled: true }, flag), false);
    filterDeploymentPacks(root, flag);
    assert.equal(fs.existsSync(file('characters/dafeiyu')), visible || flag === 'unknown');
    assert.equal(fs.existsSync(file(derived)), visible || flag === 'unknown');
    assert.equal(fs.existsSync(file('characters/murasame')), false);
    assert.ok(fs.existsSync(file('characters/dafeiyu-q/rig.json')));
    for (const rel of ['characters/CREDITS.md', 'characters/unknown/avatar.png', '_headers', 'downloads/README.txt']) {
      assert.equal(fs.readFileSync(file(rel), 'utf8'), rel);
    }
  }
});

test('visible avatars and transitive part references keep shared deployment assets', t => {
  const { root, file, pack } = deploymentFixture(t);
  pack('visible', { avatar: './characters/dafeiyu/avatar.png' });
  pack('dafeiyu', { part: '/characters/shared/face.png' });
  pack('shared', { disabled: true });
  const before = snapshotDist(file(''));
  filterDeploymentPacks(root, 'false');
  assert.deepEqual(snapshotDist(file('')), before);
});

test('missing visible rigs, avatars, textures and original downloads fail the deployment build', t => {
  for (const name of ['rig.json', 'avatar.png', 'face.png', 'download.png']) {
    const { root, file, pack } = deploymentFixture(t);
    if (name === 'download.png') {
      const src = './assets/opt/characters/visible/download.1234abcd.webp';
      pack('visible', { part: src });
      writeFileEnsureDir(file(src), 'optimized texture');
    } else {
      pack('visible');
      fs.unlinkSync(file(`characters/visible/${name}`));
    }
    assert.throws(() => filterDeploymentPacks(root, 'true'), /Missing or empty deployment asset/);
  }
});

test('a linked output directory cannot remove source assets', t => {
  const { root, file, pack } = deploymentFixture(t);
  pack('archive', { disabled: true });
  const source = path.join(root, 'public/characters');
  fs.mkdirSync(path.dirname(source));
  fs.renameSync(file('characters'), source);
  fs.symlinkSync(source, file('characters'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => filterDeploymentPacks(root, 'false'), /unsafe deployment directory/);
  assert.ok(fs.existsSync(path.join(source, 'archive/rig.json')));
});

function hasRealLibwebp() {
  if (process.env.CWEBP || process.env.DWEBP) return true;
  try {
    resolveBinary('CWEBP', 'cwebp', process.env);
    resolveBinary('DWEBP', 'dwebp', process.env);
    return true;
  } catch {
    return false;
  }
}

test('resolveBinary fails loudly when libwebp binary is absent (no silent fallback)', () => {
  assert.throws(
    () => resolveBinary('CWEBP', 'cwebp', { PATH: '' }),
    /Required libwebp binary "cwebp" was not found/,
  );
  assert.throws(
    () => resolveBinary('DWEBP', 'dwebp', { DWEBP: '/nonexistent/path/to/dwebp', PATH: process.env.PATH }),
    /Configured DWEBP=/,
  );
});

test('CLI exits non-zero with clear error when cwebp/dwebp are missing from PATH', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-dist-cli-miss-'));
  try {
    writeFileEnsureDir(path.join(tmpDir, 'model', 'rig.json'), JSON.stringify({ parts: [] }));
    assert.throws(
      () =>
        execFileSync(process.execPath, [OPTIMIZE_SCRIPT, tmpDir], {
          env: { PATH: '' },
          stdio: 'pipe',
        }),
      (err) => {
        assert.notEqual(err.status, 0);
        assert.match(String(err.stderr), /cwebp|dwebp/i);
        return true;
      },
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanPngChunks blocks iCCP, gAMA, cHRM, cICP and allows sRGB and sBIT', () => {
  const basePng = createSyntheticRgbaPng(4, 4, () => [10, 20, 30, 255]);
  assert.deepEqual(scanPngChunks(basePng).forbiddenChunks, []);

  // sRGB and sBIT are permitted.
  const withAllowed = injectChunkBeforeIdat(
    injectChunkBeforeIdat(basePng, 'sRGB', Buffer.from([0])),
    'sBIT',
    Buffer.from([8, 8, 8, 8]),
  );
  const allowedScan = scanPngChunks(withAllowed);
  assert.ok(allowedScan.chunks.includes('sRGB'));
  assert.ok(allowedScan.chunks.includes('sBIT'));
  assert.deepEqual(allowedScan.forbiddenChunks, []);

  // Each forbidden color-profile chunk must be caught.
  for (const [chunkType, payload] of [
    ['iCCP', Buffer.from('ICC\0\0x')],
    ['gAMA', Buffer.from([0, 0, 0xb1, 0x8f])],
    ['cHRM', Buffer.alloc(32)],
    ['cICP', Buffer.from([1, 13, 0, 1])],
  ]) {
    const mutated = injectChunkBeforeIdat(basePng, chunkType, payload);
    assert.deepEqual(scanPngChunks(mutated).forbiddenChunks, [chunkType]);
  }
});

test('parsePam parses both 4-channel RGB_ALPHA and 3-channel RGB PAM outputs', () => {
  const pam4 = makePamBuffer(2, 1, 4, [11, 22, 33, 44, 55, 66, 77, 0]);
  const parsed4 = parsePam(pam4);
  assert.equal(parsed4.width, 2);
  assert.equal(parsed4.height, 1);
  assert.deepEqual([...parsed4.rgba], [11, 22, 33, 44, 55, 66, 77, 0]);

  const pam3 = makePamBuffer(2, 1, 3, [10, 20, 30, 40, 50, 60]);
  const parsed3 = parsePam(pam3);
  assert.equal(parsed3.width, 2);
  assert.equal(parsed3.height, 1);
  assert.deepEqual([...parsed3.rgba], [10, 20, 30, 255, 40, 50, 60, 255]);

  assert.throws(() => parsePam(Buffer.from('P6\n10 10\n255\n0123456789')), /Invalid PAM magic/);
});

test('assertExactRgbaMatch catches 1-byte mismatches including RGB where alpha === 0', () => {
  const expected = { width: 2, height: 1, data: Buffer.from([10, 20, 30, 255, 123, 45, 67, 0]) };
  const exact = { width: 2, height: 1, rgba: Buffer.from([10, 20, 30, 255, 123, 45, 67, 0]) };
  assert.doesNotThrow(() => assertExactRgbaMatch(expected, exact, 'part.png'));

  // Zeroed RGB on a transparent pixel (what happens if -exact is omitted!) MUST fail.
  const transparentRgbCorrupted = { width: 2, height: 1, rgba: Buffer.from([10, 20, 30, 255, 0, 0, 0, 0]) };
  assert.throws(
    () => assertExactRgbaMatch(expected, transparentRgbCorrupted, 'part.png'),
    /pixel \(1, 0\).*\[123,45,67,0\] != decoded \[0,0,0,0\]/,
  );

  // Dimension mismatch MUST fail.
  const wrongDim = { width: 1, height: 2, rgba: Buffer.from(exact.rgba) };
  assert.throws(() => assertExactRgbaMatch(expected, wrongDim, 'part.png'), /dimension mismatch/i);
});

test('resolvePartDownloadHref restores original .png href ONLY for anchored ./assets/opt/<rel>.<sha8>.webp paths', () => {
  assert.equal(
    resolvePartDownloadHref('./assets/opt/model/parts/face.1234abcd.webp'),
    './model/parts/face.png',
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/characters/seria/parts/face_base.00ff11aa.webp'),
    './characters/seria/parts/face_base.png',
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/characters/ai-claude-work/parts/face-base.12345678.webp'),
    './characters/ai-claude-work/parts/face-base.png',
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/a.1234abcd.webp'),
    './a.png',
  );

  // Non-matching, unanchored, traversal, and malformed local/remote URLs MUST remain untouched.
  const untouched = [
    './model/parts/face.png',
    './foo.webp',
    './assets/opt/model/parts/face.webp',
    './assets/opt/model/parts/face.1234abc.webp',
    './assets/opt/model/parts/face.1234ABCD.webp',
    './assets/opt/model/parts/face.1234abcd.webp?v=1',
    'https://raw.githubusercontent.com/org/repo/main/parts/face.webp',
    'https://cdn.jsdelivr.net/gh/org/repo@abc/assets/opt/model/parts/face.1234abcd.webp',
    'https://cdn.example/./assets/opt/a.1234abcd.webp',
    'prefix./assets/opt/a.1234abcd.webp',
    './assets/opt/../etc/passwd.12345678.webp',
    './assets/opt/model/../etc/passwd.12345678.webp',
    './assets/opt/./model/face.12345678.webp',
    './assets/opt/..12345678.webp',
    './assets/opt/...12345678.webp',
    './assets/opt//evil.com/x.12345678.webp',
    './assets/opt/model//face.12345678.webp',
    './assets/opt/..\\..\\secret.12345678.webp',
  ];
  for (const url of untouched) {
    assert.equal(resolvePartDownloadHref(url), url, `Must not rewrite "${url}"`);
  }
});

test('optimizeDist post-condition rejects missing/0-byte local assets, rejects symlink escapes, and strips query/hash', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-dist-hardening-'));
  try {
    const distDir = path.join(tmpRoot, 'dist');
    const cacheDir = path.join(tmpRoot, 'cache');
    const run = () => optimizeDist({ distDir, cacheDir, env: { PATH: '' } });
    const samplePng = createSyntheticRgbaPng(4, 4, () => [10, 20, 30, 255]);

    writeFileEnsureDir(path.join(distDir, '_headers'), fs.readFileSync(PUBLIC_HEADERS_PATH, 'utf8'));

    // 1. Missing non-PNG local asset MUST abort in post-condition.
    writeFileEnsureDir(
      path.join(distDir, 'model', 'rig.json'),
      JSON.stringify({ parts: [{ id: 'missing_webp', src: './model/parts/missing.webp' }] }),
    );
    await assert.rejects(
      run,
      /Post-condition failed[\s\S]*missing\.webp[\s\S]*does not exist/,
    );

    // 2. 0-byte non-PNG local asset MUST abort in post-condition.
    writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'empty.webp'), Buffer.alloc(0));
    writeFileEnsureDir(
      path.join(distDir, 'model', 'rig.json'),
      JSON.stringify({ parts: [{ id: 'empty_webp', src: './model/parts/empty.webp' }] }),
    );
    await assert.rejects(
      run,
      /Post-condition failed[\s\S]*empty\.webp[\s\S]*not a non-empty file/,
    );

    // 3. Symlink inside dist/ pointing outside dist/ MUST be rejected (both PNG and non-PNG).
    const outsidePng = path.join(tmpRoot, 'outside.png');
    const outsideWebp = path.join(tmpRoot, 'outside.webp');
    fs.writeFileSync(outsidePng, samplePng);
    fs.writeFileSync(outsideWebp, Buffer.from('OUTSIDE_WEBP'));
    let symlinksCreated = false;
    try {
      fs.symlinkSync(outsidePng, path.join(distDir, 'model', 'parts', 'escape.png'));
      fs.symlinkSync(outsideWebp, path.join(distDir, 'model', 'parts', 'escape.webp'));
      symlinksCreated = true;
    } catch (err) {
      if (!(err?.code === 'EPERM' && process.platform === 'win32')) throw err;
    }

    if (symlinksCreated) {
      writeFileEnsureDir(
        path.join(distDir, 'model', 'rig.json'),
        JSON.stringify({ parts: [{ id: 'escape_png', src: './model/parts/escape.png' }] }),
      );
      await assert.rejects(
        run,
        /escapes dist root/i,
      );

      writeFileEnsureDir(
        path.join(distDir, 'model', 'rig.json'),
        JSON.stringify({ parts: [{ id: 'escape_webp', src: './model/parts/escape.webp' }] }),
      );
      await assert.rejects(
        run,
        /escapes dist root/i,
      );
    }

    // 4. Existing local asset with ?query or #hash MUST pass post-condition statSync.
    writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'q.png'), samplePng);
    writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'original.PNG'), samplePng);
    writeFileEnsureDir(path.join(distDir, 'model', 'parts', 'face front.png'), samplePng);
    writeFileEnsureDir(
      path.join(distDir, 'model', 'rig.json'),
      JSON.stringify({
        parts: [
          { id: 'query_png', src: './model/parts/q.png?v=1' },
          { id: 'hash_png', src: './model/parts/q.png#frag' },
          { id: 'root', src: '/model/parts/face%20front.png?v=2' },
          { id: 'case', src: './model/parts/original.PNG' },
          { id: 'suffix', src: './model/parts/q.png?name=preview.png' },
        ],
      }),
    );
    const summary = await run();
    assert.equal(summary.skippedNonPngOrRemote, 5);
    assert.equal(summary.verifiedLocalRefs, 5);
    assert.equal(summary.rigsRewritten, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('a forbidden color profile aborts before writing any release assets', async t => {
  const { root, file } = deploymentFixture(t);
  const png = createSyntheticRgbaPng(4, 4, () => [91, 82, 73, 64]);
  const icc = injectChunkBeforeIdat(png, 'iCCP', Buffer.from('sRGB\0\0x'));
  writeFileEnsureDir(file('model/parts/bad_icc.png'), icc);
  writeFileEnsureDir(file('model/rig.json'), JSON.stringify({ parts: [{ src: './model/parts/bad_icc.png' }] }));
  const before = snapshotDist(file(''));
  await assert.rejects(
    optimizeDist({ distDir: file(''), cacheDir: path.join(root, 'cache'), env: { PATH: '' } }),
    /bad_icc\.png: iCCP/,
  );
  assert.deepEqual(snapshotDist(file('')), before);
});

test('CLI accepts cache settings from arguments and environment', () => {
  assert.equal(parseCliArgs(['dist', '--cache-dir', 'cache'], {}).cacheDir, 'cache');
  assert.equal(parseCliArgs(['dist', '--cache-dir=cache'], {}).cacheDir, 'cache');
  assert.equal(parseCliArgs(['dist'], { OPTIMIZE_DIST_CACHE_DIR: 'cache' }).cacheDir, 'cache');
});

const libwebp = { skip: !hasRealLibwebp() && 'install cwebp and dwebp for lossless conversion checks' };

test('released WebPs decode exactly, restore original downloads and survive warm and corrupt caches', libwebp, async t => {
  const { root, file } = deploymentFixture(t);
  const cacheDir = path.join(root, 'cache');
  const source = path.join(root, 'input');
  const stage = (rel, data) => writeFileEnsureDir(path.join(source, rel), data);
  const face = createSyntheticRgbaPng(64, 64, (x, y) => {
    if (x < 16 && y < 16) return [201, 77, 33, 0];
    if (x < 32 && y < 32) return [120, 180, 240, 128];
    return [x * 4, y * 4, 200, 255];
  });
  const rgba = injectChunkBeforeIdat(injectChunkBeforeIdat(face, 'sRGB', Buffer.from([0])), 'sBIT', Buffer.from([8, 8, 8, 8]));
  const rgb = createSyntheticRgbPng(64, 64, (x, y) => [x * 3, (y * 5) % 256, (x + y) * 2]);
  const noise = createSyntheticRgbaPng(16, 16, (x, y) =>
    createHash('sha256').update(String(x + 16 * y)).digest().subarray(0, 4));
  const native = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
  const remote = 'https://example.org/parts/hair.webp';
  stage('model/parts/face front #1.png', rgba);
  stage('model/parts/noise.png', noise);
  stage('model/parts/original.webp', native);
  stage('characters/alpha/parts/eye.png', rgb);
  stage('_headers', fs.readFileSync(PUBLIC_HEADERS_PATH));
  stage('downloads/langcore-source.zip', zipSync({ LICENSE: fs.readFileSync(path.join(REPO_ROOT, 'LICENSE')) }));
  stage('downloads/rig.json', JSON.stringify({ parts: [{ src: './downloads/missing.png' }] }));
  stage('model/rig.json', JSON.stringify({ parts: [
    { id: 'face', src: './model/parts/face%20front%20%231.png' },
    { id: 'noise', src: './model/parts/noise.png' },
    { id: 'native', src: './model/parts/original.webp' },
    { id: 'remote', src: remote },
  ] }));
  stage('characters/alpha/rig.json', JSON.stringify({ parts: [{ id: 'eye', src: './characters/alpha/parts/eye.png' }] }));

  const distDir = file('');
  fs.cpSync(source, distDir, { recursive: true });
  const cold = JSON.parse(execFileSync(process.execPath, [OPTIMIZE_SCRIPT, distDir, '--cache-dir', cacheDir, '--json']));
  assert.equal(cold.rgbaVerifiedCount, 3);
  assert.equal(cold.cacheHits, 0);
  assert.equal(cold.cacheMisses, 3);
  assert.equal(cold.rigsRewritten, 2);
  assert.equal(cold.verifiedLocalRefs, 4);

  const model = JSON.parse(fs.readFileSync(file('model/rig.json'))).parts;
  const character = JSON.parse(fs.readFileSync(file('characters/alpha/rig.json'))).parts;
  for (const [part, original, png] of [
    [model[0], 'model/parts/face front #1.png', rgba],
    [character[0], 'characters/alpha/parts/eye.png', rgb],
  ]) {
    const optimized = file(decodeURIComponent(part.src));
    const webp = fs.readFileSync(optimized);
    const hash = createHash('sha256').update(webp).digest('hex').slice(0, 8);
    assert.equal(decodeURIComponent(part.src), './assets/opt/' + original.slice(0, -4) + '.' + hash + '.webp');
    assert.ok(webp.length < png.length);
    // Decode the actual published bytes to PNG independently of the optimizer's PAM path.
    const decoded = PNG.sync.read(execFileSync(resolveBinary('DWEBP', 'dwebp'), [optimized, '-quiet', '-o', '-']));
    const expected = PNG.sync.read(png);
    assert.deepEqual([decoded.width, decoded.height], [expected.width, expected.height]);
    assert.ok(decoded.data.equals(expected.data), original);
    const download = file(decodeURIComponent(resolvePartDownloadHref(part.src)));
    assert.equal(download, file(original));
    assert.ok(fs.readFileSync(download).equals(png));
  }
  assert.deepEqual(model.slice(1).map(part => part.src), ['./model/parts/noise.png', './model/parts/original.webp', remote]);
  for (const [name, hash] of snapshotDist(source)) {
    if (name === 'model/rig.json' || name === 'characters/alpha/rig.json') continue;
    assert.equal(createHash('sha256').update(fs.readFileSync(file(name))).digest('hex'), hash, name);
  }
  const expected = snapshotDist(distDir);
  await optimizeDist({ distDir, cacheDir });
  assert.deepEqual(snapshotDist(distDir), expected, 'optimizing an existing release is idempotent');

  const warmDir = path.join(root, 'warm');
  fs.cpSync(source, warmDir, { recursive: true });
  const warm = await optimizeDist({ distDir: warmDir, cacheDir, env: { PATH: '' } });
  assert.equal(warm.rgbaVerifiedCount, 0);
  assert.equal(warm.cacheHits, 3);
  assert.equal(warm.cacheMisses, 0);
  assert.deepEqual(snapshotDist(warmDir), expected, 'warm cache works without either binary');

  const entries = fs.readdirSync(cacheDir);
  const webp = path.join(cacheDir, entries.find(name => name.endsWith('.webp')));
  const damaged = fs.readFileSync(webp);
  damaged[0] ^= 0xff;
  fs.writeFileSync(webp, damaged);
  const verdict = entries.find(name => name.endsWith('.json') && !JSON.parse(fs.readFileSync(path.join(cacheDir, name))).useWebp);
  fs.writeFileSync(path.join(cacheDir, verdict), '{');
  const repairedDir = path.join(root, 'repaired');
  fs.cpSync(source, repairedDir, { recursive: true });
  const repaired = await optimizeDist({ distDir: repairedDir, cacheDir });
  assert.equal(repaired.rgbaVerifiedCount, 2);
  assert.equal(repaired.cacheMisses, 2);
  assert.deepEqual(snapshotDist(repairedDir), expected, 'corrupt bytes and metadata are regenerated');
});
