import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { build } from 'vite';
import { assertMaterialCss } from './helpers/materialCss.mjs';

let output, zip;
const prefix = 'langcore-live2d-studio/';
const archive = 'downloads/langcore-source.zip';

before(async () => {
  ({ output } = await build({
    configFile: 'config/vite.config.ts',
    logLevel: 'error',
    build: { write: false },
  }));
  const bytes = output.find(file => file.fileName === archive)?.source;
  assert.ok(bytes?.length, 'Vite must publish the source ZIP');
  zip = unzipSync(bytes);
});

test('production entry links its CSS and versioned source package and defers optional panels', () => {
  const files = new Map(output.map(file => [file.fileName, file]));
  const html = files.get('index.html').source;
  const css = output.filter(file => file.fileName.endsWith('.css') && html.includes(file.fileName));
  assertMaterialCss(css.map(file => file.source).join('\n'));

  const entries = output.filter(file => file.type === 'chunk' && file.isEntry && html.includes(file.fileName));
  const reachable = new Set(entries);
  for (const file of reachable) {
    for (const name of [...file.imports, ...file.dynamicImports]) reachable.add(files.get(name));
  }
  const ownersOf = path => [...reachable].filter(file => file.moduleIds.some(id => id.endsWith(path)));
  const studio = ownersOf('/src/App.tsx');
  assert.ok(studio.length, 'Studio must be reachable from the HTML entry');
  const initial = new Set([...entries, ...studio]);
  for (const file of initial) {
    for (const name of file.imports) initial.add(files.get(name));
  }
  const version = createHash('sha256').update(files.get(archive).source).digest('hex').slice(0, 12);
  assert.ok(ownersOf('/components/StudioTools.tsx').some(file => file.code.includes(`./${archive}?v=${version}`)),
    'the Studio download must refer to the published bytes');
  for (const panel of ['PrivacyConfirmDialog', 'ShortcutHelpModal', 'MobileStudioChrome', 'CubismExportDialog']) {
    const owners = ownersOf('/components/' + panel + '.tsx');
    assert.ok(owners.length && owners.every(file => !initial.has(file)), panel + ' must be reachable on demand');
  }
});

test('production ZIP ships the single-character art, notices, README and runnable test sources', () => {
  const files = new Map(output.map(file => [file.fileName, file.source]));
  const paths = Object.keys(zip).map(key => {
    assert.ok(key.startsWith(prefix) && !key.includes('..'));
    return key.slice(prefix.length);
  });
  const read = path => Buffer.from(zip[prefix + path]);
  const rig = JSON.parse(read('public/model/rig.json'));
  const textures = rig.parts.map(part => 'public/' + part.src.slice(2));
  const images = paths.filter(path => /\.(png|jpe?g|webp|svg|gif|avif|mp4|webm|m4a|mp3|wav|mov)$/i.test(path));
  assert.deepEqual(new Set(images), new Set(['public/model/avatar.png', ...textures]));
  assert.deepEqual(paths.filter(path => path.endsWith('/pack.json')), ['src/characters/langcore/pack.json']);
  assert.equal(paths.some(path => path.startsWith('public/characters/')), false);
  for (const path of [
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'index.html', 'tsconfig.json', 'config/vite.config.ts',
    'scripts/texture-viewer/index.html', 'scripts/qa/slider-interaction.html',
    'LICENSE', 'docs/ASSETS_LICENSE.md', 'public/model/NOTICE.txt', 'public/model/rig.json',
    'public/mediapipe/face_landmarker.task', ...images,
  ]) {
    assert.ok(zip[prefix + path], path);
    assert.ok(read(path).equals(readFileSync(path)), path);
  }
  // Derive expected test and helper files from the checkout, independently of the ZIP manifest.
  const tests = existsSync('.git')
    ? execFileSync('git', ['ls-files', '-z', '--', 'tests'], { encoding: 'utf8' }).split('\0')
    : readdirSync('tests', { recursive: true }).map(name => 'tests/' + name.replaceAll('\\', '/'));
  const omitted = new Set(['sourceArchive', 'aiGirlsRecipe', 'characterCollection', 'workshopIndex']
    .map(name => 'tests/' + name + '.test.mjs'));
  for (const path of tests.filter(name => name.endsWith('.mjs') && !omitted.has(name))) {
    assert.ok(zip[prefix + path] && read(path).equals(readFileSync(path)), path);
  }
  for (const path of omitted) assert.ok(!zip[prefix + path], path);

  const instructions = readFileSync('docs/SOURCE_ZIP.txt', 'utf8');
  assert.equal(read('README.txt').toString(), instructions);
  assert.equal(files.get('downloads/README.txt'), instructions);
  assert.doesNotMatch(instructions, /<[^>]+>|!\[|\]\(|\.(gif|png|jpe?g|webp|mp4|webm)\b/i);
  for (const text of [instructions, read('public/model/NOTICE.txt').toString()]) {
    assert.match(text, /Copyright .*Misakago/);
    assert.match(text, /禁止商用/);
    assert.match(text, /CC BY-NC-ND 4\.0/);
  }
});

test('extracted ZIP passes pack validation and its standalone Node test suite', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'langcore-source-zip-'));
  try {
    for (const [key, data] of Object.entries(zip)) {
      assert.ok(key.startsWith(prefix) && !key.includes('..'));
      const outPath = join(tmp, key.slice(prefix.length));
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, data);
    }
    const nodeModulesPath = fileURLToPath(new URL('../node_modules', import.meta.url));
    if (existsSync(nodeModulesPath)) {
      symlinkSync(
        realpathSync(nodeModulesPath),
        join(tmp, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir'
      );
    }
    execFileSync(process.execPath, ['scripts/check-character-decoupling.mjs'], { cwd: tmp, stdio: 'pipe' });
    const testFiles = readdirSync(join(tmp, 'tests')).filter(name => name.endsWith('.test.mjs')).map(name => 'tests/' + name).sort();
    assert.ok(testFiles.length > 0, 'extracted ZIP must ship runnable tests');
    // Node skips recursive test runs with exit code 0 when it inherits the parent context.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_TEST_WORKER_ID;
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=2', ...testFiles], {
      cwd: tmp,
      env,
      encoding: 'utf8',
    });
    if (result.error) throw result.error;
    const diagnostics = [result.stdout, result.stderr].join('\n');
    assert.equal(result.status, 0, diagnostics);
    const total = Number(result.stdout.match(/^# tests (\d+)$/m)?.[1]);
    const passed = Number(result.stdout.match(/^# pass (\d+)$/m)?.[1]);
    const failed = Number(result.stdout.match(/^# fail (\d+)$/m)?.[1]);
    assert.ok(total > 0 && passed > 0, diagnostics);
    assert.equal(failed, 0, diagnostics);
    t.diagnostic(`Extracted ZIP: ${testFiles.length} files, ${total} tests, ${passed} passed, ${failed} failed`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
