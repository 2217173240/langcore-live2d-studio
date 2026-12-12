import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createServer } from 'vite';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { PARAM_DEFINITIONS } from '../src/types/live2d.ts';
import { buildPoseChecks, buildPoseGrid } from '../src/export/poseChecks.ts';
import { checkInputs } from '../src/export/vtsKit/check-vts.mjs';
import { expressionsFor } from '../src/characters/expressions.ts';
import { GESTURES } from '../src/characters/gestures.ts';
import { compileAgentKeyframes } from '../src/engine/agentTimeline.ts';
import { gestureFiles } from '../src/export/gestureMotions.ts';

const legacy = PARAM_DEFINITIONS.filter(p => !p.expressiveOnly);
const load = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));

test('Studio gestures and Cubism Bézier curves agree at every key and at 120 Hz without owning the lips or eyelids', () => {
  const clips = gestureFiles();
  assert.equal(clips.length, 12);
  assert.equal(new Set(clips.map(c => c.file.toLowerCase())).size, 12);
  for (const [i, { motion, duration, frames, id }] of clips.entries()) {
    assert.equal(id, GESTURES[i].id);
    const sample = compileAgentKeyframes(GESTURES[i].frames);
    const keys = new Set(frames.flatMap(f => Object.keys(f.params)));
    assert.deepEqual(new Set(motion.Curves.map(c => c.Id)), keys);
    const times = new Set(frames.map(k => k.t));
    for (let n = 0; n <= duration * 120; n++) times.add(n / 120);
    let count = 0;
    for (const { Id, Segments: s } of motion.Curves) {
      assert.match(Id, /^Param(Angle[XYZ]|BodyAngle[XYZ]|EyeBall[XY]|Arm[LR])$/);
      assert.deepEqual(s.slice(0, 2), [0, 0]);
      assert.deepEqual(s.slice(-2), [duration, 0]);
      for (let j = 0; j < s.length - 2; j += 7) {
        const [a, v, kind, t1, c1, t2, c2, b, w] = s.slice(j, j + 9);
        assert.equal(kind, 1);
        assert.ok(a < t1 && t1 < t2 && t2 < b);
        assert.ok(Math.abs(3 * (t1 - a) - (b - a)) < 1e-9 && Math.abs(3 * (b - t2) - (b - a)) < 1e-9);
        count++;
        for (const t of times) {
          if (t < a || t > b) continue;
          const u = (t - a) / (b - a), r = 1 - u;
          const actual = r ** 3 * v + 3 * r * r * u * c1 + 3 * r * u * u * c2 + u ** 3 * w;
          assert.ok(Math.abs(actual - sample(t)[Id]) < 1e-8, id + '/' + Id + ' at ' + t);
        }
      }
    }
    assert.equal(motion.Meta.TotalSegmentCount, count);
    assert.equal(motion.Meta.TotalPointCount, keys.size + 3 * count);
    assert.equal(motion.Meta.CurveCount, keys.size);
    assert.equal(motion.Meta.Loop, false);
  }
});

test('VTS exports keep the seven classic expressions and all expressive controls on opt-in rigs', async t => {
  const vite = await createServer({
    configFile: false, server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { buildExpressionFile } = await vite.ssrLoadModule('/src/export/cubismExport.ts');
  const files = (enhanced, definitions) => expressionsFor(enhanced)
    .map(p => ({ id: p.id, file: buildExpressionFile(p, definitions) })).filter(row => row.file);
  const classic = files(false, legacy);
  const enhanced = files(true, PARAM_DEFINITIONS);
  assert.equal(classic.length, 7);
  assert.deepEqual(enhanced.slice(0, 7), classic);
  assert.equal(enhanced.length, 25);
  const source = Object.fromEntries(PARAM_DEFINITIONS.map(p => [p.id, p.defaultValue]));
  const target = { ...source, ParamMouthForm: 0, ParamCheek: 0, ParamBreath: 0 };
  // Exercise the actual conversion helper, including zero offsets omitted from Studio's sparse files.
  const program = `
import json, runpy, sys
bind = runpy.run_path("src/export/vtsKit/bind-studio.py")
source, target, clips = json.load(sys.stdin)
def convert(clip):
    values = bind["expression_offsets"](clip["file"]["Parameters"], source, target)
    return [bind["expression_rows"](values, target, live) for live in [False, True]]
print(json.dumps([convert(c) for c in clips]))`;
  const profiles = JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', program], {
    input: JSON.stringify([source, target, enhanced]), encoding: 'utf8',
  }));
  for (const [i, [performance, tracking]] of profiles.entries()) {
    const { id } = enhanced[i];
    const native = expressionsFor(true).find(p => p.id === id).params;
    const offsets = Object.fromEntries(performance.map(p => [p.Id, p]));
    for (const key of ['ParamMouthForm', 'ParamCheek']) {
      assert.equal(offsets[key].Blend, 'Add');
      assert.equal(target[key] + offsets[key].Value, native[key], id + '/' + key);
    }
    for (const key of ['ParamEyeLOpen', 'ParamEyeROpen']) {
      assert.equal(offsets[key].Blend, 'Multiply');
      assert.ok(Math.abs(offsets[key].Value - native[key]) < 1e-6);
    }
    assert.ok(!offsets.ParamBreath);
    assert.deepEqual(tracking, performance.filter(p => /^Param(Eye|Brow|CatEarGlow|Cheek$)/.test(p.Id)));
    assert.ok(tracking.length > 0);
  }
  assert.equal(new Set(enhanced.map(row => row.id.toLowerCase())).size, 25);
  const used = new Set(enhanced.flatMap(({ file }) => file.Parameters.map(p => p.Id)));
  for (const def of PARAM_DEFINITIONS.filter(p => p.expressiveOnly)) assert.ok(used.has(def.id), def.id);
  for (const { id, file } of enhanced) {
    assert.match(id, /^[a-zA-Z0-9_-]+$/);
    const expected = expressionsFor(true).find(p => p.id === id).params;
    for (const p of file.Parameters) {
      const def = PARAM_DEFINITIONS.find(d => d.id === p.Id);
      assert.equal(p.Blend, 'Add');
      assert.ok(Math.abs(p.Value + def.defaultValue - expected[p.Id]) < 0.0001, id + '/' + p.Id);
    }
  }
});

test('the 1,960 acceptance poses use stable, absolute inputs alongside the original 35 cases', () => {
  const grid = buildPoseGrid(PARAM_DEFINITIONS, [864, 1152], true);
  const original = buildPoseChecks(PARAM_DEFINITIONS);
  assert.equal(original.cases.length, 35);
  assert.deepEqual(original.cases, buildPoseChecks(legacy).cases);
  assert.equal(grid.requiredMissing, 'FAIL');
  assert.equal(grid.unavailable, 'UNVERIFIED');
  assert.equal(grid.reset.ParamMouthForm, 0);
  assert.equal(grid.reset.ParamHairFront, undefined);
  const observed = new Set();
  for (const { state, parameters, id } of grid.cases) {
    const { ParamAngleX: x, ParamAngleY: y, ParamAngleZ: z } = parameters;
    observed.add([x, y, z, state].join('/'));
    assert.match(id, /^P\d{4}$/);
  }
  assert.equal(grid.cases.length, 1960);
  assert.equal(observed.size, 1960);
  assert.equal(grid.cases[976].id, 'P0977');
  assert.deepEqual(grid.cases[976].parameters, { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0 });
  assert.equal(grid.cases[979].parameters.ParamEyeLOpen, 0);
  assert.equal(grid.cases[980].parameters.ParamEyeROpen, 0);
  assert.equal(grid.cases[983].parameters.ParamMouthFunnel, 1);
  assert.equal(grid.cases[983].parameters.ParamMouthOpenY, 0.4);
  assert.equal(grid.controls.length, 7);
  assert.deepEqual(grid.expressiveControls,
    ['ParamLowerBite', 'ParamTongueUp', 'ParamLipPress', 'ParamMouthSmileL', 'ParamMouthSmileR']);
  const classic = buildPoseGrid(legacy, [864, 1152], false);
  assert.deepEqual(classic.cases, grid.cases);
  assert.deepEqual(classic.expressiveControls, []);
  assert.ok(!classic.controls.includes('ParamCatEarGlow'));
  assert.throws(() => buildPoseGrid(legacy.filter(d => d.id !== 'ParamMouthFunnel'), [864, 1152], true), /ParamMouthFunnel/);
  assert.throws(() => checkInputs(grid, original, []), /Empty/);
});

test('exported layers keep contact points and masks in PSD coordinates without turning mouth states into props', async t => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { describePart } = await vite.ssrLoadModule('/src/export/cubismExport.ts');
  const { loadVtsKitFiles } = await vite.ssrLoadModule('/src/export/vtsKitFiles.ts');
  const helpers = await loadVtsKitFiles();
  for (const file of ['bind-studio.py', 'check-vts.mjs']) {
    assert.equal(helpers.find(row => row.path === file)?.text, readFileSync(new URL('../src/export/vtsKit/' + file, import.meta.url), 'utf8'));
  }
  const partsFor = (id, scale) => {
    const pack = load('src/characters/' + id + '/pack.json');
    const raw = load('public/' + pack.assetBase + '/' + pack.rig);
    const rig = parseRigManifest(raw, id);
    return new Map(rig.parts.map((p, order) => {
      const png = readFileSync(new URL('../public/' + p.src, import.meta.url));
      return [p.id, describePart(p, order, scale, [png.readUInt32BE(16), png.readUInt32BE(20)], pack.props?.find(prop => prop.id === p.id)?.attach)];
    }));
  };
  const scaled = partsFor('ai-claude-work', 3);
  assert.deepEqual(scaled.get('arm_L').grip, { part: 'held_cable', at: [1176, 1887] });
  assert.deepEqual(scaled.get('arm_R').grip, { part: 'held_cable', at: [1500, 1659] });
  assert.deepEqual(scaled.get('arm_L').pivot, [1980, 1161]);
  assert.deepEqual(scaled.get('arm_L').textureSize, [350, 320]);
  assert.equal(scaled.get('mouth_teeth').clipBy, 'mouth_cavity');
  const lanA = [...partsFor('lana', 1).values()].filter(p => !p.sourceVisible);
  assert.equal(lanA.length, 9);
  assert.ok(lanA.every(p => p.role === 'expression' && !p.hidden));
  const bowl = partsFor('dafeiyu', 1).get('prop_white_rice_bowl');
  assert.equal(bowl.role, 'prop');
  assert.equal(bowl.hidden, true);
  assert.equal(bowl.attach, 'hand_R');
});
