import test from 'node:test';
import assert from 'node:assert/strict';
import { headDirections } from '../src/components/headDirections.ts';
import { createLiveParamStore, LIVE_PARAM_EPS } from '../src/engine/liveParamStore.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

test('live snapshots isolate mutable frames and notify only changed controls', () => {
  const store = createLiveParamStore(createDefaultParams());
  const frame = { ...createDefaultParams(), ParamBreath: 0.4, ParamAngleX: 10 };
  store.syncLive(frame);
  const changes = [];
  store.subscribe('ParamBreath', () => changes.push('breath'));
  store.subscribe('ParamAngleX', () => changes.push('angle'));

  frame.ParamBreath = 0.8;
  frame.ParamAngleX += LIVE_PARAM_EPS / 2;
  frame.ParamMouthOpenY = 0.6;
  assert.equal(store.get('ParamBreath'), 0.4);
  store.syncLive(frame);
  assert.deepEqual(changes, ['breath']);
  assert.equal(store.get('ParamMouthOpenY'), 0.6, 'unmounted controls stay current');

  const invalid = { ParamAngleX: NaN, ParamBreath: Infinity, UnknownKey: 42 };
  store.patch(invalid);
  store.syncLive({ ...frame, ...invalid });
  store.replace({ ...frame, ...invalid });
  assert.equal(store.get('UnknownKey'), undefined);
  assert.equal(store.get('ParamAngleX'), 10);
  assert.equal(store.get('ParamBreath'), 0.8);
  assert.deepEqual(changes, ['breath']);
});

test('duplicate listeners share delivery but unsubscribe independently', () => {
  const store = createLiveParamStore(createDefaultParams());
  const seen = [];
  const read = () => seen.push(store.get('ParamAngleX'));
  const first = store.subscribe('ParamAngleX', read);
  const second = store.subscribe('ParamAngleX', read);
  store.patch({ ParamAngleX: 12 });
  first();
  first();
  store.replace(createDefaultParams());
  second();
  store.patch({ ParamAngleX: 24 });
  assert.deepEqual(seen, [12, 0]);
});

test('head pad publishes exact stops and departures once, even within epsilon', () => {
  for (const id of ['ParamAngleX', 'ParamAngleY']) {
    for (const stop of new Set(headDirections.map(direction => direction[id]))) {
      const delta = (stop > 0 ? -1 : 1) * LIVE_PARAM_EPS / 2;
      const frame = { ...createDefaultParams(), [id]: stop + delta };
      const store = createLiveParamStore(frame);
      const seen = [];
      store.subscribe(id, () => seen.push(store.get(id)));
      for (const value of [stop, stop, stop + delta, stop + delta / 2, stop]) {
        frame[id] = value;
        store.syncLive(frame);
      }
      assert.deepEqual(seen, [stop, stop + delta, stop], `${id} at ${stop}°`);
    }
  }
});

test('a combined head edit publishes a coherent pose and respects subscription changes during delivery', () => {
  const store = createLiveParamStore(createDefaultParams());
  const seen = [];
  const read = () => seen.push([store.get('ParamAngleX'), store.get('ParamAngleY')]);
  const added = () => seen.push('new');
  const edit = () => {
    read();
    remove();
    store.subscribe('ParamAngleY', added);
  };
  store.subscribe('ParamAngleX', edit);
  store.subscribe('ParamAngleY', edit);
  const remove = store.subscribe('ParamAngleY', () => seen.push('removed'));
  store.patch({ ParamAngleX: -30, ParamAngleY: 30 });
  assert.deepEqual(seen, [[-30, 30]]);
  store.replace(createDefaultParams());
  assert.deepEqual(seen, [[-30, 30], [0, 0], 'new']);
});

test('frame delivery is isolated from React while authoritative resets interrupt even an unchanged pose', () => {
  const initial = createDefaultParams();
  const store = createLiveParamStore(initial);
  const events = [];
  const id = 'ParamAngleX';
  const unsubscribe = store.subscribeFrame(id, (value, source) => events.push([value, source]));
  const reactValues = [];
  const stop = store.subscribe(id, () => reactValues.push(store.get(id)));
  const frame = { ...initial, [id]: 12 };
  store.syncFrame(frame);
  store.syncFrame(frame);
  assert.deepEqual(reactValues, []);
  store.syncLive(frame);
  store.patch({ [id]: 12 });
  store.replace(initial);
  store.replace(initial);
  assert.deepEqual(events, [[12, 'frame'], [12, 'patch'], [0, 'replace'], [0, 'replace']]);
  assert.deepEqual(reactValues, [12, 0]);
  unsubscribe();
  stop();
  assert.equal(store.hasFrameSubscribers(), false);
  store.syncFrame(frame);
  assert.equal(events.length, 4);
});

test('offscreen controls refresh at the slower cadence while a sibling is visible', () => {
  const initial = createDefaultParams();
  const store = createLiveParamStore(initial);
  const seen = [];
  const stop = store.subscribeFrame('ParamAngleX', value => seen.push(value));
  store.syncFrame({ ...initial, ParamAngleX: 6 });
  store.syncLive({ ...initial, ParamAngleY: 9 });
  assert.equal(store.getFrame('ParamAngleY'), 9);
  assert.equal(store.getFrame('ParamAngleX'), 6);
  assert.deepEqual(seen, [6]);
  stop();
});
