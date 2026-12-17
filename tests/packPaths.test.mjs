import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { evaluatePerfBudget } from '../scripts/check-perf-budget.mjs';
import { DEFAULT_PERF_BUDGET_CONFIG } from '../scripts/perf-budget-config.mjs';
import { resolvePartFile, resolveRigFile } from '../scripts/packPaths.mjs';
import { auditRigDirectory } from '../scripts/rigkit/audit-layers.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live2d-pack-paths-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writePng(file, w, h) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const png = new PNG({ width: w, height: h });
  png.data.fill(255);
  fs.writeFileSync(file, PNG.sync.write(png));
}

// Package-format pack as served by ?pkg= or a local folder: pack.json with assetBase ".", parts relative to rig.json.
function writePackagePack(dir) {
  const part = (id, group, src, x, y, w, h, zIndex) => ({
    id, name: id, group, zIndex, pivot: [x + w / 2, y], meshCols: 4, meshRows: 4, src, bounds: { x, y, w, h },
  });
  const parts = [
    part('body_inner', 'body', './parts/body_inner.png', 80, 140, 96, 140, 0),
    part('face_base', 'head', 'parts/face_base.png', 88, 60, 80, 80, 1),
    part('hair_bangs', 'hair', './characters/pkgdemo/parts/hair_bangs.png', 84, 50, 88, 40, 2),
  ];
  for (const p of parts) writePng(path.join(dir, 'parts', `${p.id}.png`), p.bounds.w, p.bounds.h);
  fs.writeFileSync(path.join(dir, 'rig.json'), JSON.stringify({
    schema: 2, modelName: 'pkgdemo', version: '1.0.0', canvasWidth: 256, canvasHeight: 320,
    headPivot: [128, 102], neckPivot: [128, 120], eyeLCenter: [148, 86], eyeRCenter: [108, 86], mouthCenter: [128, 108], parts,
  }));
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({ schema: 1, id: 'pkgdemo', assetBase: '.' }));
}

test('bundled rig: web-root, ./ and backslash srcs all resolve under public/; ".." is unsafe', () => {
  withTempDir((root) => {
    const publicDir = path.join(root, 'public');
    const rigFile = path.join(publicDir, 'characters', 'demo', 'rig.json');
    const part = path.join(publicDir, 'characters', 'demo', 'parts', 'a.png');
    writePng(part, 4, 4);
    for (const src of ['/characters/demo/parts/a.png', './characters/demo/parts/a.png?v=2', 'characters\\demo\\parts\\a.png']) {
      assert.deepEqual(resolvePartFile({ rigFile, src, publicDir }).filePath, part, src);
    }
    assert.equal(resolvePartFile({ rigFile, src: './parts/a.png', publicDir }).kind, 'missing');
    assert.equal(resolvePartFile({ rigFile, src: './characters/../../a.png', publicDir }).kind, 'unsafe');
    assert.equal(resolvePartFile({ rigFile, src: 'https://cdn.jsdelivr.net/gh/o/r/a.png', publicDir }).kind, 'remote');
    assert.equal(resolveRigFile({ pack: { assetBase: '../outside' }, baseDir: publicDir }), null);
  });
});

test('package rig outside public/: srcs are rig-relative, "/", "\\" and ".." are unsafe', () => {
  withTempDir((dir) => {
    const publicDir = path.join(dir, 'public');
    const pkgDir = path.join(dir, 'pkgdemo');
    writePackagePack(pkgDir);
    const rigFile = resolveRigFile({ pack: { assetBase: '.' }, baseDir: pkgDir });
    assert.equal(rigFile, path.join(pkgDir, 'rig.json'));
    const bangs = path.join(pkgDir, 'parts', 'hair_bangs.png');
    for (const src of ['./parts/hair_bangs.png', 'parts/hair_bangs.png', './characters/pkgdemo/parts/hair_bangs.png']) {
      assert.deepEqual(resolvePartFile({ rigFile, src, publicDir }), { kind: 'local', cleanSrc: src, filePath: bangs });
    }
    for (const src of ['/parts/hair_bangs.png', 'parts\\hair_bangs.png', '../pkgdemo/parts/hair_bangs.png', '']) {
      assert.equal(resolvePartFile({ rigFile, src, publicDir }).kind, 'unsafe', src);
    }
    assert.equal(resolvePartFile({ rigFile, src: './parts/nope.png', publicDir }).kind, 'missing');
  });
});

test('a package-format pack in a temp folder passes check-perf-budget --pack, audit-layers, and bench-deform', () => {
  withTempDir((dir) => {
    const pkgDir = path.join(dir, 'pkgdemo');
    writePackagePack(pkgDir);

    const budget = evaluatePerfBudget(repoRoot, { ...DEFAULT_PERF_BUDGET_CONFIG, PACK_BASELINES: {} }, { packDir: pkgDir });
    assert.deepEqual(budget.errors, []);
    assert.equal(budget.packCount, 1);
    assert.equal(budget.packs[0].rigPath, 'pkgdemo/rig.json');
    assert.equal(budget.packs[0].uniquePartSrcCount, 3);
    assert.equal(budget.totals.totalVramMipBytes, Math.round(((96 * 140 + 80 * 80 + 88 * 40) * 16) / 3));

    const audit = auditRigDirectory(pkgDir);
    assert.deepEqual(audit.findings.filter((f) => f.severity === 'error'), []);
    assert.equal(audit.metrics.pngPartCount, 3);

    const out = execFileSync(process.execPath, [
      path.join(repoRoot, 'scripts', 'bench-deform.mjs'),
      '--json', '--runs', '1', '--frames', '40', '--warmup', '0', '--rigs', pkgDir,
    ], { encoding: 'utf8', maxBuffer: 1 << 24 });
    const bench = JSON.parse(out).summary.find((s) => s.rig === 'pkgdemo');
    assert.equal(bench?.parts, 3);
  });
});
