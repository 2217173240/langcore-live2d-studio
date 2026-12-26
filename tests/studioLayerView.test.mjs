import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  INITIAL_LAYER_VIEW,
  buildPhysicsToggleItems,
  filterAndGroupParts,
  filterLayerView,
  filterParamDefinitionsForCapabilities,
  resolveHead9AxisStatus,
  toggleLayerGroup,
} from '../src/components/studioPanelModel.ts';

const { parts } = JSON.parse(readFileSync(new URL('../public/model/rig.json', import.meta.url), 'utf8'));
const results = ({ filter, query }) => filterAndGroupParts(parts, filter, query, p => p.name).groupedParts;

test('iris matches start open and can be collapsed and reopened without changing the full list', () => {
  const matches = filterLayerView(INITIAL_LAYER_VIEW, 'all', 'iris');
  const visible = results(matches).flatMap(group => group.items.map(part => part.id));
  assert.deepEqual(new Set(visible), new Set(['eye_L_iris', 'eye_R_iris']));
  assert.ok(matches.expanded.includes('face'));
  const collapsed = toggleLayerGroup(matches, 'face');
  assert.ok(!collapsed.expanded.includes('face'));
  assert.ok(toggleLayerGroup(collapsed, 'face').expanded.includes('face'));
  assert.deepEqual(filterLayerView(collapsed, 'all', ''), INITIAL_LAYER_VIEW);
});

test('clearing the last of a category and query restores the exact groups open before either filter', () => {
  const original = toggleLayerGroup(toggleLayerGroup(INITIAL_LAYER_VIEW, 'face'), 'hair');
  for (const order of ['query', 'category']) {
    const first = order === 'query' ? ['all', 'iris'] : ['face', ''];
    const filtered = filterLayerView(original, ...first);
    const both = filterLayerView(toggleLayerGroup(filtered, 'face'), 'face', 'iris');
    assert.ok(both.expanded.includes('face'));
    const oneLeft = filterLayerView(toggleLayerGroup(both, 'face'), ...first);
    assert.deepEqual(filterLayerView(oneLeft, 'all', ''), original);
  }
});

test('equivalent searches preserve collapsed groups and clearing empty results restores them', () => {
  const original = toggleLayerGroup(INITIAL_LAYER_VIEW, 'body');
  const face = filterLayerView(original, 'face', '');
  assert.deepEqual(results(face).map(g => g.group), ['head', 'face']);
  const collapsed = toggleLayerGroup(toggleLayerGroup(face, 'face'), 'head');
  assert.deepEqual(filterLayerView(collapsed, 'face', '  ').expanded, collapsed.expanded);
  assert.deepEqual(filterLayerView(collapsed, 'all', ''), original);
  const none = filterLayerView(collapsed, 'face', 'absent-part');
  assert.deepEqual(results(none), []);
  assert.deepEqual(filterLayerView(none, 'all', ''), original);
  const iris = toggleLayerGroup(filterLayerView(original, 'all', 'iris'), 'face');
  assert.deepEqual(filterLayerView(iris, 'all', ' IRIS ').expanded, iris.expanded);
});

const NO_CAPABILITIES = {
  ledGlow: false,
  whaleTail: false,
  bust: false,
  starryEyes: false,
  eyeHeart: false,
  pose: false,
  poseB: false,
  head9Axis: false,
};

test('each capability exposes only its own controls in the appropriate parameter group', () => {
  const ids = (group, capabilities) => new Set(
    filterParamDefinitionsForCapabilities(group, capabilities).map(def => def.id)
  );
  const base = ids(null, NO_CAPABILITIES);
  for (const [capability, group, expected] of [
    ['ledGlow', 'body', ['ParamCatEarGlow']],
    ['whaleTail', 'physics', ['ParamTailSway']],
    ['bust', 'physics', ['ParamBustX', 'ParamBustY']],
    ['starryEyes', 'eyes', ['ParamEyeStarry']],
    ['eyeHeart', 'eyes', ['ParamEyeHeart']],
    ['pose', 'body', ['ParamPose']],
    ['poseB', 'body', ['ParamPoseB']],
  ]) {
    const capabilities = { ...NO_CAPABILITIES, [capability]: true };
    for (const id of expected) assert.equal(base.has(id), false, id);
    const all = ids(null, capabilities);
    assert.deepEqual(all, new Set([...base, ...expected]), capability);
    const scoped = ids(group, capabilities);
    for (const id of expected) assert.ok(scoped.has(id), id);
    assert.equal(scoped.has('ParamAngleX'), false, 'group filtering excludes head controls');
  }
});

test('resolveHead9AxisStatus and buildPhysicsToggleItems reflect user toggle and rig capabilities', () => {
  assert.equal(resolveHead9AxisStatus(false, true), 'off');
  assert.equal(resolveHead9AxisStatus(false, false), 'off');
  assert.equal(resolveHead9AxisStatus(true, true), 'active');
  assert.equal(resolveHead9AxisStatus(true, false), 'fallback');

  const labels = {
    physicsEngine: 'Physics',
    autoBreath: 'Breath',
    autoBlink: 'Blink',
    ledGlow: 'LED',
  };
  assert.deepEqual(
    buildPhysicsToggleItems(NO_CAPABILITIES, labels).map((i) => i.key),
    ['enabled', 'breathEnabled', 'autoBlink']
  );
  assert.deepEqual(
    buildPhysicsToggleItems({ ...NO_CAPABILITIES, ledGlow: true }, labels).map((i) => i.key),
    ['enabled', 'breathEnabled', 'autoBlink', 'ledPulse']
  );
});
