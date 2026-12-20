import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseRenderConfig } from '../src/characters/packSpecParsers.ts';
import { parseRemoteCharacterPack } from '../src/packages/githubPackageRepo.ts';

const REPO = {
  owner: 'example',
  repo: 'packs',
  ref: 'main',
  spec: 'example/packs@main',
  repoUrl: 'https://github.com/example/packs',
  rawBaseUrl: 'https://raw.githubusercontent.com/example/packs/main',
  fallbackRawBaseUrl: 'https://cdn.jsdelivr.net/gh/example/packs@main',
};

test('parseRenderConfig defaults omitted render and rejects malformed values with context', () => {
  assert.deepEqual(parseRenderConfig(undefined, 'test.json'), {
    bangsShadow: { alpha: 0.2, offsetY: 11 },
  });
  assert.throws(() => parseRenderConfig('bad', 'pack.json'), /Invalid render in pack\.json/);
  assert.throws(
    () => parseRenderConfig({ bangsShadow: { alpha: '0.2', offsetY: 10 } }, 'pack.json'),
    /bangsShadow\.alpha/
  );
  assert.throws(
    () => parseRenderConfig({ bangsShadow: { alpha: 0.2, offsetY: 10 }, collarTop: 1.2 }, 'pack.json'),
    /collarTop/
  );
  assert.throws(
    () => parseRenderConfig({ bangsShadow: { alpha: 0.2, offsetY: 10 }, lashBend: 'yes' }, 'pack.json'),
    /lashBend/
  );
});

test('parseRenderConfig preserves banana-live2d-player extended CharacterRenderConfig fields', () => {
  const parsed = parseRenderConfig(
    {
      bangsShadow: { alpha: 0.22, offsetY: 12, soft: 3, singleLayer: true },
      lashBend: true,
      smileBend: true,
      mouthLine: true,
      frontHairUnified: true,
      hairHang: 0.85,
      hairPhysics: { damping: 1.2, impulse: 0.9 },
      sideHairThrough: 0.4,
      cheekCurve: 1.5,
      torsoTurn: { front: 0.35, clavicle: 0.12 },
    },
    'extended.json'
  );
  assert.equal(parsed.bangsShadow.alpha, 0.22);
  assert.equal(parsed.bangsShadow.offsetY, 12);
  assert.equal(parsed.bangsShadow.soft, 3);
  assert.equal(parsed.bangsShadow.singleLayer, true);
  assert.equal(parsed.lashBend, true);
  assert.equal(parsed.smileBend, true);
  assert.equal(parsed.mouthLine, true);
  assert.equal(parsed.frontHairUnified, true);
  assert.equal(parsed.hairHang, 0.85);
  assert.deepEqual(parsed.hairPhysics, { damping: 1.2, impulse: 0.9 });
  assert.equal(parsed.sideHairThrough, 0.4);
  assert.equal(parsed.cheekCurve, 1.5);
  assert.deepEqual(parsed.torsoTurn, { front: 0.35, clavicle: 0.12 });
});

test('bundled and GitHub pack loaders produce identical render configs for all present packs', () => {
  const charsDir = path.resolve('src/characters');
  const packDirs = readdirSync(charsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  let checked = 0;
  for (const dir of packDirs) {
    const packPath = path.join(charsDir, dir.name, 'pack.json');
    let raw;
    try {
      raw = JSON.parse(readFileSync(packPath, 'utf8'));
    } catch {
      continue;
    }
    const direct = parseRenderConfig(raw.render, packPath);
    const remote = parseRemoteCharacterPack(raw, {
      repo: REPO,
      packPath: `src/characters/${dir.name}/pack.json`,
      manifestBaseUrl: REPO.rawBaseUrl,
      assetBaseUrl: REPO.rawBaseUrl,
      fallbackAssetBaseUrl: REPO.fallbackRawBaseUrl,
    });
    assert.deepEqual(remote.render, direct, `render mismatch for ${dir.name}`);
    checked += 1;
  }
  assert.ok(checked >= 1, 'at least the default pack must be checked');
});
