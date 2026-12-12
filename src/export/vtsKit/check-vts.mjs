// Run in the unzipped Studio package with Node.js 18+. Never installs software or modifies the model.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve, isAbsolute, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

function asset(dir, name) {
  const parts = name.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[\\:]/.test(p))) throw Error('Unsafe reference: ' + name);
  let f = dir;
  for (const part of parts) {
    if (!readdirSync(f).includes(part)) throw Error('Missing file or case mismatch: ' + name);
    f = join(f, part);
    const rel = relative(realpathSync(dir), realpathSync(f));
    if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw Error('External link: ' + name);
  }
  if (!statSync(f).isFile() || !statSync(f).size) throw Error('Empty or invalid file: ' + name);
  return f;
}

const read = (dir, name) => JSON.parse(readFileSync(asset(dir, name), 'utf8'));
const index = (rows, key = 'id') => {
  const entries = new Map(rows.map(row => [row[key], row]));
  if (!rows.length || entries.size !== rows.length || entries.has(undefined)) throw Error('Empty or duplicate ' + key);
  return entries;
};

// Compare the *actual requested values* with real vts-kit/param_probe.mjs observations.
// A live endpoint is a prerequisite, not proof it controls the correct part.
export function checkInputs(suite, legacy, observations, aliases = {}) {
  const byId = index(observations);
  const failures = new Map();
  const mapped = new Map();
  const controls = [...suite.controls, ...(suite.expressiveControls ?? [])];
  const required = new Set([...controls, 'ParamMouthForm']);
  for (const pose of legacy.cases) for (const id of Object.keys(pose.values)) required.add(id);
  for (const pose of suite.cases) for (const id of Object.keys(pose.parameters)) required.add(id);
  for (const id of required) {
    const target = aliases[id] ?? id;
    const p = byId.get(target);
    if (mapped.has(target)) failures.set(id, 'also mapped by ' + mapped.get(target));
    mapped.set(target, id);
    if (!p) failures.set(id, 'missing ' + target);
    else if (![p.atMin, p.atMax].some(d => d.moved.length || d.faded.length || d.colored?.length)) failures.set(id, 'no recorded mesh, opacity or color change');
    else if (![p.min, p.def, p.max].every(Number.isFinite) || p.min > p.def || p.def > p.max) failures.set(id, 'invalid range');
  }
  // Keep a range miss local to its requested value. Visiting a larger angle first must not
  // mark all the in-range inputs that follow it as unavailable.
  const unavailable = new Set(failures.keys());
  function blocked(id, value) {
    if (unavailable.has(id)) return true;
    const p = byId.get(aliases[id] ?? id);
    if (!p || !Number.isFinite(value) || value < p.min - 1e-5 || value > p.max + 1e-5) {
      failures.set(id, 'outside target range: ' + value);
      return true;
    }
    return false;
  }
  for (const id of controls) {
    blocked(id, 0);
    blocked(id, 1);
  }
  for (const id of required) blocked(id, suite.reset[id]);
  const affected = rows => rows.filter(row => {
    const bad = Object.entries(row.parameters ?? row.values).filter(([id, value]) => blocked(id, value));
    return bad.length > 0;
  }).map(row => row.id);
  const grid = affected(suite.cases);
  const previous = affected(legacy.cases);
  return { failures: Object.fromEntries(failures), blockedGrid: grid, blockedLegacy: previous };
}

function inspectTarget(dir, problems, presets, gestures) {
  function only(ext) {
    const matches = readdirSync(dir).filter(f => f.endsWith(ext));
    if (matches.length !== 1) throw Error('Expected exactly one ' + ext);
    return matches[0];
  }
  const model = only('.model3.json');
  const refs = read(dir, model).FileReferences;
  const config = read(dir, only('.vtube.json'));
  if (config.FileReferences.Model !== model) problems.push('VTS model name mismatch');
  const outputs = (config.ParameterSettings ?? []).map(s => s.OutputLive2D).filter(Boolean);
  if (!outputs.length) problems.push('Missing VTS input mappings');
  if (new Set(outputs).size !== outputs.length) problems.push('Multiple drivers for one output');
  const idle = [config.FileReferences.IdleAnimation, config.FileReferences.IdleAnimationWhenTrackingLost].filter(Boolean);
  for (const name of idle) asset(dir, name);
  const actions = (config.Hotkeys ?? []).filter(h => h.Action === 'TriggerAnimation' && h.IsActive);
  for (const h of actions) asset(dir, h.File);
  const chord = h => [h.Triggers.Trigger1, h.Triggers.Trigger2, h.Triggers.Trigger3].filter(Boolean).join('+');
  const keys = (config.Hotkeys ?? []).filter(h => h.IsActive).map(chord).filter(Boolean);
  if (new Set(keys).size !== keys.length) problems.push('Duplicate active hotkey');
  const unbound = actions.filter(h => !h.Triggers.Trigger1 && !(h.Triggers.ScreenButton > 0)).map(h => h.Name);
  if (!refs.Physics || !refs.Textures?.length) problems.push('Missing physics or textures');
  const motions = Object.values(refs.Motions ?? {}).flat();
  for (const gesture of gestures) {
    const file = 'gesture_' + gesture.id + '.motion3.json';
    if (!motions.some(m => m.File === file)) problems.push('Missing gesture ' + file);
    else if (!readFileSync(asset(dir, file)).equals(readFileSync(asset(root, gesture.file)))) problems.push('Changed gesture ' + file);
    if (!actions.some(h => h.File === file && !h.IsGlobal && chord(h))) problems.push('Missing local gesture hotkey ' + file);
  }
  for (const file of [refs.Moc, ...(refs.Textures ?? []), refs.Physics, refs.DisplayInfo, refs.Pose, refs.UserData,
    ...motions.map(m => m.File)].filter(Boolean)) asset(dir, file);
  if (!refs.Moc) problems.push('Missing moc3');
  // Local builds prefix Studio presets with "studio_". Check identities, not just the file count:
  // a missing expression can otherwise be masked by an extra prop toggle.
  const studio = new Map((refs.Expressions ?? []).filter(e => e.File.startsWith('studio_')).map(e => [e.File, e]));
  if (studio.size) {
    const keys = new Set((config.Hotkeys ?? []).filter(h => h.IsActive && h.Action === 'ToggleExpression').map(h => h.File));
    for (const preset of presets) {
      const file = 'studio_' + preset.id + '.exp3.json';
      if (!studio.has(file)) problems.push('Missing expression ' + file);
      else if (!keys.has(file)) problems.push('Missing expression action ' + file);
    }
  }
  for (const { File } of refs.Expressions ?? []) {
    const exp = read(dir, File);
    for (const p of exp.Parameters) {
      if (/^ParamMouth(OpenY|Form|X)$/.test(p.Id) && (p.Blend === 'Overwrite' || (p.Blend === 'Multiply' && p.Value === 0))) {
        problems.push(File + ' locks ' + p.Id);
      }
    }
  }
  return { model, motions: motions.length, expressions: refs.Expressions?.length ?? 0,
    idle, actionKeys: actions.map(chord), unbound, mappings: outputs.length };
}

function verify(target, aliasFile) {
  const source = read(root, 'parts.json');
  const parts = index(source.parts);
  const suite = read(root, 'reference/poses-1960.json');
  const legacy = read(root, 'reference/pose-checks.json');
  const expressions = read(root, 'reference/expressions.json').expressions;
  const gestures = source.rigUnits?.render?.expressive ? read(root, 'reference/gestures.json').gestures : [];
  if (source.rigUnits?.render?.expressive && index(gestures).size !== 12) throw Error('Incomplete gesture suite');
  for (const gesture of gestures) asset(root, gesture.file);
  asset(root, source.psd);
  if (index(suite.cases).size !== 1960 || index(legacy.cases).size !== 35) throw Error('Incomplete pose suite');
  const problems = [];
  const review = { grips: [], clips: [], toggles: [], resampled: [], inferred: [] };
  for (const p of source.parts) {
    if (p.role === 'expression' && p.hidden) problems.push(p.id + ' treated as a prop');
    if (p.hidden) review.toggles.push(p.id);
    if (p.textureSize[0] !== p.bounds.w || p.textureSize[1] !== p.bounds.h) review.resampled.push(p.id);
    if (p.clipBy) review.clips.push([p.id, p.clipBy]);
    if (p.grip) review.grips.push([p.id, p.grip.part, p.grip.at]);
    for (const other of [p.clipBy, p.grip?.part]) {
      if (other && (other === p.id || !parts.has(other))) problems.push(p.id + ' invalid reference ' + other);
    }
  }
  const result = { pack: source.packId, rig: source.rigHash, layers: parts.size, review, problems,
    target: 'UNVERIFIED', visualReview: 'UNVERIFIED', vtsLive: 'UNVERIFIED' };
  if (target === '--source') return result;
  if (!target) throw Error('Use --source, a vts-build/run-NN directory or a model directory');
  const dir = resolve(target);
  const run = existsSync(join(dir, 'report.json')) ? read(dir, 'report.json') : null;
  if (run && (!run.model_name || /[\\/:]/.test(run.model_name) || ['.', '..'].includes(run.model_name))) throw Error('Invalid model folder');
  if (run && (realpathSync(run.package) !== realpathSync(root) || realpathSync(run.run) !== realpathSync(dir))) throw Error('Report belongs to another package or run');
  const modelDir = run ? join(dir, run.model_name) : dir;
  if (run && relative(realpathSync(dir), realpathSync(modelDir)) !== run.model_name) throw Error('Unexpected target location');
  result.files = inspectTarget(modelDir, problems, expressions, gestures);
  if (result.files.expressions < expressions.length) problems.push('Missing exported expressions');
  if (!run) return result;
  if (run.result !== 'automatic checks passed') problems.push('Conversion failed');
  for (const id of ['build', 'atlas', 'assemble', 'core', 'sheets']) {
    if (!run.steps.some(s => s.id === id && s.status === 'pass')) problems.push('Missing evidence: ' + id);
  }
  for (const step of run.steps) if (step.status === 'fail' || step.status === 'skipped') problems.push(step.id + ': ' + step.status);
  const tags = index(read(dir, 'tags.json'), 'layer');
  for (const p of source.parts) {
    const tag = tags.get(p.id);
    if (!tag) problems.push('Missing target layer ' + p.id);
    else if (tag.how !== 'rule') review.inferred.push([p.id, tag.tags, p.attach ?? null]);
  }
  const converted = index(read(dir, 'expressions-report.json'));
  for (const { id } of expressions) {
    const row = converted.get(id);
    if (!row?.parameters.length) problems.push('Empty or missing expression ' + id);
    for (const note of row?.notes ?? []) if (note.kind === 'dropped') problems.push(id + ' dropped ' + note.id);
  }
  const core = read(dir, 'core-check.json');
  const probe = read(dir, 'param_probe.json');
  if (!core.ok || core.model3 !== result.files.model || !core.physicsGroups || probe.length !== core.parameters) problems.push('Incomplete Core results');
  const aliases = aliasFile ? JSON.parse(readFileSync(aliasFile, 'utf8')) : {};
  result.inputs = checkInputs(suite, legacy, probe, aliases);
  if (Object.keys(result.inputs.failures).length) problems.push('Unmapped, inactive or clamped inputs');
  result.target = problems.length ? 'FAILED' : 'PRECHECK_ONLY';
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = verify(process.argv[2], process.argv[3]);
  console.log(JSON.stringify(report, null, 2));
  if (report.problems.length) process.exitCode = 1;
  else if (process.argv[2] !== '--source' && report.target === 'UNVERIFIED') process.exitCode = 2;
}
