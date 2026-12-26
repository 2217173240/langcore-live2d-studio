import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  createDefaultTrackingConfig,
  DEFAULT_FACE_TRACKING_CONFIG,
  mergeTrackingConfig,
} from '../src/types/live2d.ts';

test('FaceTrackingConfig.micLipSpeed defaults to 0.75 and clamps to [0.3, 1.5]', () => {
  assert.equal(DEFAULT_FACE_TRACKING_CONFIG.micLipSpeed, 0.75);
  assert.equal(createDefaultTrackingConfig().micLipSpeed, 0.75);
  assert.equal(mergeTrackingConfig(DEFAULT_FACE_TRACKING_CONFIG, { micLipSpeed: 0.1 }).micLipSpeed, 0.3);
  assert.equal(mergeTrackingConfig(DEFAULT_FACE_TRACKING_CONFIG, { micLipSpeed: 3.5 }).micLipSpeed, 1.5);
  assert.equal(mergeTrackingConfig(DEFAULT_FACE_TRACKING_CONFIG, { micLipSpeed: Number.NaN }).micLipSpeed, 0.75);
  assert.equal(mergeTrackingConfig(DEFAULT_FACE_TRACKING_CONFIG, { micLipSpeed: 0.45 }).micLipSpeed, 0.45);
});

test('the tracking dock exposes a localized speed slider only when the mic is active', async t => {
  const vite = await createServer({
    configFile: false, logLevel: 'error',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  const previous = globalThis.window;
  t.after(async () => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
    await vite.close();
  });
  const { I18nProvider, useI18n } = await vite.ssrLoadModule('/src/i18n/translations.tsx');
  const { TrackingDock } = await vite.ssrLoadModule('/src/components/TrackingDock.tsx');
  for (const locale of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']) {
    globalThis.window = { localStorage: { getItem: () => locale } };
    let label;
    function Dock({ audioActive }) {
      const { t, locale: selected } = useI18n();
      assert.equal(selected, locale);
      label = t.micLipSpeed.trim();
      return createElement(TrackingDock, {
        audioActive, trackingConfig: createDefaultTrackingConfig(), trackingSource: 'webcam',
        characterProps: [], partStates: {}, outfitAccessoryIds: [], micDevices: [],
        telemetry: { active: false }, iphoneStatus: { connected: false, receiving: false },
      });
    }
    const render = audioActive => renderToStaticMarkup(
      createElement(I18nProvider, null, createElement(Dock, { audioActive }))
    );
    const active = render(true);
    assert.ok(label, locale);
    const accessibleName = 'aria-label="' + label + '"';
    assert.ok(active.includes(accessibleName), locale);
    assert.ok(!render(false).includes(accessibleName), locale);
  }
});
