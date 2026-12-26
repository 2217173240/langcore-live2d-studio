import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReviewArgs } from '../scripts/qa/review-motion.mjs';
import { createDefaultParams, createDefaultPhysicsConfig, Live2DPhysicsEngine } from 'banana-live2d-player';
import { hasSustainedMotion, loadPhysics } from '../scripts/qa/physics-probe.mjs';

const captureScript = fileURLToPath(new URL('../scripts/qa/capture-motion.mjs', import.meta.url));
const script = fileURLToPath(new URL('../scripts/qa/check-physics.mjs', import.meta.url));
const invoke = (...args) => spawnSync(process.execPath, [script, '--json', ...args], { encoding: 'utf8' });
function run(...args) {
  const r = invoke(...args);
  assert.ok(r.stdout, r.stderr);
  return { status: r.status, stdout: r.stdout, report: JSON.parse(r.stdout) };
}

test('checking a second checkout uses its own installed player and parameter defaults', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'qa-player-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = new URL('.', import.meta.resolve('banana-live2d-player/package.json'));
  cpSync(pkg, join(root, 'node_modules/banana-live2d-player'), { recursive: true });
  cpSync(new URL('../src/types/live2d.ts', import.meta.url), join(root, 'src/types/live2d.ts'));
  const current = await import('banana-live2d-player');
  const target = await loadPhysics(root);
  assert.notEqual(target.Live2DPhysicsEngine, current.Live2DPhysicsEngine);
  assert.notEqual(target.createDefaultParams, current.createDefaultParams);
  assert.deepEqual(target.createDefaultParams(), current.createDefaultParams());
});

test('30 Hz step distinguishes settling hair from sustained and growing motion', () => {
  const response = (hairDamping) => {
    const engine = new Live2DPhysicsEngine();
    const config = { ...createDefaultPhysicsConfig(), hairDamping, breathEnabled: false, autoBlink: false };
    const input = createDefaultParams();
    for (let i = 0; i < 15; i++) engine.update(1 / 30, input, config, false);
    input.ParamAngleX = 30;
    return Array.from({ length: 91 }, () => engine.update(1 / 30, input, config, false).ParamHairFront);
  };
  const settling = response(createDefaultPhysicsConfig().hairDamping);
  assert.equal(hasSustainedMotion(settling), false);
  assert.equal(hasSustainedMotion(settling.toReversed()), true);
  assert.equal(hasSustainedMotion(response(0)), true);
});

test('check-physics rejects missing checkout and baseline paths and non-finite tolerances as usage errors', () => {
  const pack = fileURLToPath(new URL('../src/characters/langcore/pack.json', import.meta.url));
  for (const args of [['--root'], ['--baseline'], ['--root', '--json'], ['--tol', 'Infinity'], ['--baseline', pack]]) {
    const r = invoke(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, new RegExp(args[0]));
    assert.equal(r.stdout, '');
  }
});

test('check-physics measures stable, responsive motion at the default tolerance', () => {
  const { status, report } = run();
  assert.equal(status, 0, report.failures.join(', '));
  assert.equal(report.pass, true);
  assert.deepEqual(report.failures, []);
  assert.equal(report.tool, 'check-physics');
  assert.deepEqual(report.config.rates, [30, 60, 120, 144, 240]);
  const kinds = new Set(report.checks.map((c) => c.id.split(':')[0]));
  assert.deepEqual([...kinds].sort(), ['amplitude', 'damping', 'freq', 'lead', 'stable30', 'trackerRms']);
  for (const c of report.checks) {
    assert.equal(c.pass, true, c.id);
    assert.ok(c.value === null || Number.isFinite(c.value), c.id);
  }
  for (const hz of [60, 144]) {
    assert.ok(report.step.angleX.ParamHairFront.amp[hz] > 0.1);
    assert.ok(report.tracker.bodyPosX.ParamBustX.holdRms[hz] > 0.1);
  }
  assert.ok(report.reference.breathsPerMin > 0);
});

test('check-physics excuses only reproducible baseline failures and still exits 1 on new ones', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-physics-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const base = join(dir, 'base.json');
  // The real player has small measurable differences below the normal 5% tolerance.
  const strict = run('--tol', '0.1');
  assert.equal(strict.status, 1);
  assert.equal(strict.report.pass, false);
  assert.ok(strict.report.failures.some(id => id.startsWith('amplitude:')));
  assert.deepEqual(strict.report.newFailures, strict.report.failures);
  writeFileSync(base, strict.stdout);

  const repeat = run('--tol', '0.1', '--baseline', base);
  assert.equal(repeat.status, 0);
  assert.equal(repeat.report.pass, true);
  assert.deepEqual(repeat.report.known, strict.report.failures);
  assert.deepEqual(repeat.report.newFailures, []);
  for (const key of ['step', 'tracker', 'reference', 'checks']) {
    assert.deepEqual(repeat.report[key], strict.report[key], key);
  }
  const tighter = run('--tol', '0.01', '--baseline', base);
  assert.equal(tighter.status, 1);
  assert.equal(tighter.report.pass, false);
  assert.deepEqual(tighter.report.known, strict.report.failures);
  assert.ok(tighter.report.newFailures.length > 0);
  assert.ok(tighter.report.newFailures.every(id => !strict.report.failures.includes(id)));
  assert.equal(tighter.report.summary.newFailures, tighter.report.newFailures.length);
  assert.equal(tighter.report.summary.known, strict.report.failures.length);
});

test('capture-motion rejects invalid options before checking Chrome or creating clips', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-args-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const capture = (...args) => spawnSync(process.execPath, [captureScript, '--scenario', 'idle', ...args], {
    encoding: 'utf8', cwd: dir,
    env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir, CHROME_PATH: join(dir, 'absent'), PATH: '' },
  });
  for (const args of [
    ['--repo'], ['--out', '--no-hud'], ['--pack', ''], ['--gl', 'other'], ['--scenario', 'idle,missing'],
    ['--fps', '0'], ['--fps', 'NaN'], ['--duration', 'Infinity'], ['--duration', '0.00001'],
    ['--warmup', '-1'], ['--warmup', 'Infinity'], ['--size', '0x8'], ['--size', '720x961'],
    ['--size', '4.5x8'], ['--size', '720x960x2'], ['--size', '9007199254740992x720'],
  ]) {
    const r = capture(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, new RegExp(args[0]));
    assert.deepEqual(readdirSync(dir), [], args.join(' '));
  }
  const valid = capture('--fps', '24.5', '--duration', '2.5', '--warmup', '0', '--size', '1280x720', '--gl', 'swiftshader');
  assert.match(valid.stderr, /CHROME_PATH/);
  assert.match(capture('--compose-only', '--out', dir).stderr, /--compare/);
  for (const side of ['A', 'B']) mkdirSync(join(dir, side, 'frames'), { recursive: true });
  const reuse = capture('--compose-only', '--compare', join(dir, 'other'), '--out', dir);
  assert.match(reuse.stderr, /ffmpeg/i);
});

test('capture-motion refuses a pack the app would replace with the default character', () => {
  const root = mkdtempSync(join(tmpdir(), 'qa-capture-'));
  try {
    const dir = join(root, 'repo', 'src', 'characters', 'off');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'pack.json'), JSON.stringify({ id: 'off', disabled: true }));
    for (const [pack, message] of [['missing', /unknown pack "missing"/], ['off', /pack "off" is disabled/]]) {
      const r = spawnSync(process.execPath, [captureScript, '--scenario', 'idle', '--pack', pack,
        '--repo', join(root, 'repo'), '--out', join(root, 'out')], { encoding: 'utf8' });
      assert.equal(r.status, 1);
      assert.match(r.stderr, message);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('review-motion never consumes --dry-run as a missing option value', () => {
  for (const flag of ['--clip', '--master', '--rig', '--model', '--timeout', '--sheet-fps', '--crop', '--out']) {
    const missing = new RegExp(`missing value for ${flag}`);
    assert.throws(() => parseReviewArgs([flag]), missing);
    assert.throws(() => parseReviewArgs([flag, '--dry-run']), missing);
  }
  for (const value of ['0', '-5', 'abc', 'Infinity']) {
    assert.throws(() => parseReviewArgs(['--sheet-fps', value]), /invalid --sheet-fps/);
  }
});
