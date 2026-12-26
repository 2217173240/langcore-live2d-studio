import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRACKING_CONFIG_STORAGE_KEY,
  TRACKING_SLIDER_DEFAULTS,
  loadTrackingConfig,
  saveTrackingConfig,
} from '../src/engine/trackingConfigStorage.ts';
import {
  DEFAULT_FACE_TRACKING_CONFIG,
  createDefaultTrackingConfig,
  mergeTrackingConfig,
} from '../src/types/live2d.ts';

function installStorage(t, initial) {
  const store = new Map(initial === undefined ? [] : [[TRACKING_CONFIG_STORAGE_KEY, initial]]);
  const prev = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value),
    },
  };
  t.after(() => {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  });
  return store;
}

const CHANGED = {
  smoothing: 0.55,
  headSensitivity: 1.6,
  eyeSensitivity: 0.8,
  mouthSensitivity: 0.9,
  micLipSpeed: 1.2,
  mirror: false,
  webcamFpsLimit: 30,
};

test('changed tracking settings survive a reload', (t) => {
  installStorage(t);
  assert.deepEqual(loadTrackingConfig(), createDefaultTrackingConfig());
  saveTrackingConfig(createDefaultTrackingConfig(CHANGED));
  assert.deepEqual(loadTrackingConfig(), createDefaultTrackingConfig(CHANGED));
});

test('turning Privacy Mode off is never saved and never restored', (t) => {
  const store = installStorage(t);
  saveTrackingConfig(createDefaultTrackingConfig({ ...CHANGED, privacyMode: false, showLandmarks: false }));
  const saved = store.get(TRACKING_CONFIG_STORAGE_KEY);
  assert.deepEqual(Object.keys(JSON.parse(saved)).sort(), Object.keys(CHANGED).sort());
  assert.doesNotMatch(saved, /privacy/i);
  assert.equal(loadTrackingConfig().privacyMode, true);

  store.set(TRACKING_CONFIG_STORAGE_KEY, JSON.stringify({ ...CHANGED, privacyMode: false }));
  assert.equal(loadTrackingConfig().privacyMode, true);
});

test('damaged, mistyped and out-of-range values cannot break tracking', (t) => {
  const store = installStorage(t);
  for (const raw of ['{', 'null', '5', '"x"', '[]', '{}']) {
    store.set(TRACKING_CONFIG_STORAGE_KEY, raw);
    assert.deepEqual(loadTrackingConfig(), createDefaultTrackingConfig(), raw);
  }

  store.set(
    TRACKING_CONFIG_STORAGE_KEY,
    JSON.stringify({ smoothing: 'x', headSensitivity: null, mirror: 0, webcamFpsLimit: 45 })
  );
  assert.deepEqual(loadTrackingConfig(), createDefaultTrackingConfig());

  store.set(
    TRACKING_CONFIG_STORAGE_KEY,
    JSON.stringify({ smoothing: 4, headSensitivity: -3, eyeSensitivity: 99, mouthSensitivity: 0, micLipSpeed: 50 })
  );
  const { smoothing, headSensitivity, eyeSensitivity, mouthSensitivity, micLipSpeed } = loadTrackingConfig();
  assert.deepEqual(
    { smoothing, headSensitivity, eyeSensitivity, mouthSensitivity, micLipSpeed },
    { smoothing: 0.85, headSensitivity: 0.5, eyeSensitivity: 2, mouthSensitivity: 0.5, micLipSpeed: 1.5 }
  );
});

test('blocked storage falls back to the defaults without throwing', (t) => {
  installStorage(t);
  const denied = () => {
    throw new Error('denied');
  };
  globalThis.window.localStorage = { getItem: denied, setItem: denied };
  assert.deepEqual(loadTrackingConfig(), createDefaultTrackingConfig());
  assert.doesNotThrow(() => saveTrackingConfig(createDefaultTrackingConfig()));
});

test('resetting the sliders keeps mirror, frame rate cap and Privacy Mode as they are', () => {
  const current = createDefaultTrackingConfig({ ...CHANGED, privacyMode: false });
  const reset = mergeTrackingConfig(current, TRACKING_SLIDER_DEFAULTS);
  assert.deepEqual(reset, {
    ...DEFAULT_FACE_TRACKING_CONFIG,
    mirror: false,
    webcamFpsLimit: 30,
    privacyMode: false,
  });
});
