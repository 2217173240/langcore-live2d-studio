import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUITE = path.join(ROOT_DIR, 'scripts', 'nb3-batch-split');

function findPython3() {
  const candidates = [];
  if (existsSync(path.join(ROOT_DIR, '.venv'))) {
    const venvPython = path.join(
      ROOT_DIR,
      '.venv',
      process.platform === 'win32' ? 'Scripts' : 'bin',
      process.platform === 'win32' ? 'python.exe' : 'python'
    );
    candidates.push({ cmd: venvPython, prefixArgs: [] });
  }
  candidates.push(
    { cmd: 'python3', prefixArgs: [] },
    { cmd: 'python', prefixArgs: [] },
    { cmd: 'py', prefixArgs: ['-3'] },
    { cmd: 'uv', prefixArgs: ['run', '--no-project', '--offline', 'python'] }
  );
  for (const candidate of candidates) {
    const probe = spawnSync(candidate.cmd, [...candidate.prefixArgs, '--version'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    if (probe.status === 0 && /Python 3\./.test(`${probe.stdout}\n${probe.stderr}`)) {
      return candidate;
    }
  }
  return null;
}

test('nb3-batch-split Python suite', (t) => {
  const python = findPython3();
  const required = process.env.REQUIRE_PYTHON_TESTS === '1';
  if (!python) {
    assert.ok(!required, 'This change requires the Python suite. Run uv sync --frozen.');
    t.skip('Python 3 not available in PATH');
    return;
  }
  const run = spawnSync(python.cmd, [...python.prefixArgs, '-B', '-m', 'unittest', 'discover', '-s', SUITE], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    env: { ...process.env, GEMINI_API_KEY: '' },
  });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const total = Number(run.stderr.match(/^Ran (\d+) tests? in /m)?.[1]);
  assert.ok(total > 0, run.stderr);
  const skipped = Number(run.stderr.match(/^OK \(skipped=(\d+)/m)?.[1] ?? 0);
  const summary = `${total - skipped}/${total} Python tests passed`;
  if (required) assert.equal(skipped, 0, `${summary}. Run uv sync --frozen for the imaging tests.`);
  if (skipped) t.skip(`${summary}, ${skipped} skipped. Run uv sync for imaging tests.`);
  else t.diagnostic(summary);
});
