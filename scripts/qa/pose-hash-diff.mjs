#!/usr/bin/env node
// Markdown report of rigs whose bench-deform pose hashes differ between two runs (for example PR base vs head).
//   node scripts/qa/pose-hash-diff.mjs <base.json> <head.json>
// Inputs are `node scripts/bench-deform.mjs --json` outputs. Always exits 0 once both paths are given, because
// some changes intend to move poses; an unreadable input is reported in the Markdown. Exit 2 = usage error.
import { readFileSync } from 'node:fs';

const [basePath, headPath] = process.argv.slice(2);
if (!basePath || !headPath) {
  console.error('usage: pose-hash-diff.mjs <base.json> <head.json>');
  process.exit(2);
}

const load = (file) => {
  try {
    const { node, summary } = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(summary)) throw new Error('no summary array');
    return { node, rigs: new Map(summary.map((s) => [s.rig, s])) };
  } catch (err) {
    return { error: `${file}: ${err.message.split('\n')[0]}` };
  }
};

const base = load(basePath), head = load(headPath);
const out = ['### Pose hashes vs PR base', ''];
if (base.error || head.error) {
  out.push(`Could not compare pose hashes: ${[base.error, head.error].filter(Boolean).join('; ')}. See the job log.`);
} else {
  const rows = [];
  for (const rig of [...new Set([...base.rigs.keys(), ...head.rigs.keys()])].sort()) {
    const a = base.rigs.get(rig), b = head.rigs.get(rig);
    if (!a) rows.push([rig, 'only in head', '']);
    else if (!b) rows.push([rig, 'only in base', '']);
    else {
      const changed = b.poseHashes.map((h, i) => (h === a.poseHashes[i] ? null : i)).filter((i) => i !== null);
      const flaky = [a, b].some((s) => s.deterministic === false) ? ' (non-deterministic run)' : '';
      if (changed.length || flaky) rows.push([rig, `${changed.length}/${b.poseHashes.length} poses${flaky}`, changed.join(', ')]);
    }
  }
  const nodes = base.node === head.node ? `node ${head.node}` : `node ${base.node} vs ${head.node}, hashes not comparable`;
  if (!rows.length) out.push(`All ${head.rigs.size} rigs have identical pose hashes (${nodes}).`);
  else {
    out.push(`${rows.length} of ${new Set([...base.rigs.keys(), ...head.rigs.keys()]).size} rigs changed (${nodes}). Informational: check that the change intends these.`, '');
    out.push('| Rig | Changed | Pose indices |', '| --- | --- | --- |', ...rows.map((r) => `| ${r.join(' | ')} |`));
  }
}
console.log(out.join('\n'));
