import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolvePartFile } from '../scripts/packPaths.mjs';
import { auditRigDirectory } from '../scripts/rigkit/audit-layers.mjs';
import { resolvePartDownloadHref } from '../src/utils/optimizedPartSrc.ts';
import { PNG } from 'pngjs';

function withTempFixture(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live2d-webroot-paths-'));
  try {
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function writeFile(rootDir, relPath, content) {
  const fullPath = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
}

test('resolvePartDownloadHref restores .png for space and non-ASCII hashed names', () => {
  // optimize-dist.mjs emits ./assets/opt/<rel>.<sha8>.webp verbatim from dist
  // paths, so any segment character the filesystem allowed can appear here.
  assert.equal(
    resolvePartDownloadHref('./assets/opt/model/parts/hair%20front.12345678.webp'),
    './model/parts/hair%20front.png'
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/model/parts/hair front.12345678.webp'),
    './model/parts/hair front.png'
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/model/parts/髮前.12345678.webp'),
    './model/parts/髮前.png'
  );
  assert.equal(
    resolvePartDownloadHref('./assets/opt/characters/demo/parts/café+wing.00ff11aa.webp'),
    './characters/demo/parts/café+wing.png'
  );
});

test('resolvePartFile and auditRigDirectory enforce /parts/ segment boundary and reject scheme/control/absolute bypasses', () => {
  withTempFixture((rootDir) => {
    const pkgDir = path.join(rootDir, 'pkg');
    const rigFile = path.join(pkgDir, 'rig.json');
    writeFile(rootDir, 'pkg/parts/a.png', PNG.sync.write(new PNG({ width: 16, height: 16, fill: true })));
    writeFile(rootDir, 'pkg/my_parts/a.png', PNG.sync.write(new PNG({ width: 16, height: 16, fill: true })));

    assert.equal(
      resolvePartFile({ rigFile, src: 'my_parts/a.png' }).filePath,
      path.join(pkgDir, 'my_parts', 'a.png')
    );
    assert.equal(
      resolvePartFile({ rigFile, src: './characters/demo/parts/a.png' }).filePath,
      path.join(pkgDir, 'parts', 'a.png')
    );
    for (const bad of ['/abs/parts/a.png', './/parts/a.png', 'file:///parts/a.png', 'a\\parts/a.png', 'a\u0000/parts/a.png']) {
      assert.equal(resolvePartFile({ rigFile, src: bad }).kind, 'unsafe', `resolvePartFile must reject "${bad}"`);
    }

    writeFile(
      rootDir,
      'pkg/rig.json',
      JSON.stringify({
        schema: 2,
        canvasWidth: 64,
        canvasHeight: 64,
        parts: [
          { id: 'bad_scheme', group: 'body', src: 'file:///parts/a.png', bounds: { x: 0, y: 0, w: 16, h: 16 } },
          { id: 'bad_ctrl', group: 'body', src: 'a\u0000/parts/a.png', bounds: { x: 0, y: 0, w: 16, h: 16 } },
          { id: 'bad_dot_abs', group: 'body', src: './/parts/a.png', bounds: { x: 0, y: 0, w: 16, h: 16 } },
        ],
      })
    );
    const report = auditRigDirectory(pkgDir);
    const unsafeIds = report.errors.filter((e) => e.code === 'INVALID_PART_SRC').map((e) => e.partId).sort();
    assert.deepEqual(unsafeIds, ['bad_ctrl', 'bad_dot_abs', 'bad_scheme']);
  });
});
