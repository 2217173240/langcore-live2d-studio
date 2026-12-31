import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const full = { docsOnly: false, needsPython: true };

function isUntestedDoc(path) {
  if (/^(?:\.agents|\.github\/ISSUE_TEMPLATE)\//.test(path)) return true;
  if (['AGENTS.md', 'CLAUDE.md', '.github/CONTRIBUTING.md'].includes(path)) return true;
  return /^docs\/[^/]+\.md$/i.test(path) &&
    !/^docs\/(?:ASSETS_LICENSE|DEPLOYMENT|README\.(?:zh-TW|ja|ko))\.md$/i.test(path);
}

export function classifyChanges(files, expected) {
  // GitHub caps the files endpoint at 3,000. A partial list cannot justify skipping work.
  if (!Array.isArray(files) || !files.length || files.length !== expected || files.length >= 3000) return full;
  const paths = [];
  for (const file of files) {
    if (!file?.filename || (file.status === 'renamed' && !file.previous_filename)) return full;
    paths.push(file.filename);
    if (file.previous_filename) paths.push(file.previous_filename);
  }
  return {
    docsOnly: paths.every(isUntestedDoc),
    needsPython: paths.some(p => p.startsWith('scripts/nb3-batch-split/') ||
      ['pyproject.toml', 'uv.lock', '.python-version', 'tests/batchSplit.test.mjs', '.github/workflows/pr-check.yml'].includes(p)),
  };
}

function plan(event) {
  const pr = event.pull_request;
  if (!pr) return full;
  try {
    const route = `repos/${process.env.GITHUB_REPOSITORY}/pulls/${pr.number}/files?per_page=100`;
    const rows = execFileSync('gh', ['api', '--paginate', route, '--jq',
      '.[] | {filename, previous_filename, status} | @json'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 45_000 });
    return classifyChanges(rows.trim().split('\n').map(line => JSON.parse(line)), pr.changed_files);
  } catch (error) {
    console.warn('Unable to classify the change. Running all checks.', error.message);
    return full;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { docsOnly, needsPython } = plan(JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')));
  appendFileSync(process.env.GITHUB_OUTPUT, `docs_only=${docsOnly}\nneeds_python=${needsPython}\n`);
}
