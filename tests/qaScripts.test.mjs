import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReviewArgs } from '../scripts/qa/review-motion.mjs';
import { createDefaultParams, createDefaultPhysicsConfig, Live2DPhysicsEngine } from 'banana-live2d-player';
import { hasSustainedMotion, loadPhysics } from '../scripts/qa/physics-probe.mjs';

const captureScript = fileURLToPath(new URL('../scripts/qa/capture-motion.mjs', import.meta.url));
const script = fileURLToPath(new URL('../scripts/qa/check-physics.mjs', import.meta.url));
const run = (...args) => {
  const r = spawnSync(process.execPath, [script, '--json', ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, report: JSON.parse(r.stdout) };
};

let cachedRun;
const getBaseRun = () => (cachedRun ??= run());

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

test('check-physics --json reports every gate condition and exits with its verdict', () => {
  const { status, report } = getBaseRun();
  assert.equal(report.tool, 'check-physics');
  assert.deepEqual(report.config.rates, [30, 60, 120, 144, 240]);
  const kinds = new Set(report.checks.map((c) => c.id.split(':')[0]));
  assert.deepEqual([...kinds].sort(), ['amplitude', 'damping', 'freq', 'lead', 'stable30', 'trackerRms']);
  for (const c of report.checks) {
    assert.equal(typeof c.pass, 'boolean', c.id);
    assert.ok(c.value === null || Number.isFinite(c.value), c.id);
  }
  assert.ok(Object.keys(report.step.angleX).includes('ParamHairFront'));
  assert.deepEqual(report.failures, report.checks.filter((c) => !c.pass).map((c) => c.id));
  assert.equal(report.pass, report.newFailures.length === 0);
  assert.equal(status, report.pass ? 0 : 1);
  assert.ok(report.reference.breathsPerMin > 0);
});

test('check-physics is deterministic and --baseline turns known failures into a pass', () => {
  const a = getBaseRun();
  const dir = mkdtempSync(join(tmpdir(), 'qa-physics-'));
  try {
    const base = join(dir, 'base.json');
    writeFileSync(base, a.stdout);
    const c = run('--baseline', base);
    assert.equal(c.status, 0);
    assert.equal(c.report.pass, true);
    assert.deepEqual(c.report.known, a.report.failures);
    assert.deepEqual(c.report.newFailures, []);
    const { baseline: _b, known: _k, newFailures: _n, pass: _p, summary: cSummary, ...cCore } = c.report;
    const { baseline: _b2, known: _k2, newFailures: _n2, pass: _p2, summary: aSummary, ...aCore } = a.report;
    assert.deepEqual(cCore, aCore);
    assert.equal(cSummary.checks, aSummary.checks);
    assert.equal(cSummary.failed, aSummary.failed);
    assert.equal(cSummary.newFailures, 0);
    assert.equal(cSummary.known, a.report.failures.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

test('review-motion parseReviewArgs rejects missing flag values and invalid --sheet-fps cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-review-args-'));
  try {
    const clip = join(dir, 'idle.mp4');
    writeFileSync(clip, 'stub');

    for (const flag of ['--clip', '--master', '--rig', '--model', '--timeout', '--sheet-fps', '--crop', '--out']) {
      const args = flag === '--clip' ? [flag] : ['--clip', clip, flag];
      assert.throws(() => parseReviewArgs(args), new RegExp(`missing value for ${flag}`));
    }

    for (const badFps of ['0', '-5', 'abc', 'Infinity']) {
      assert.throws(() => parseReviewArgs(['--clip', clip, '--sheet-fps', badFps]), /invalid --sheet-fps/);
    }

    const parsed = parseReviewArgs(['--clip', clip, '--sheet-fps', '12', '--dry-run']);
    assert.equal(parsed.clip, clip);
    assert.equal(parsed.sheetFps, 12);
    assert.equal(parsed.dry, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
