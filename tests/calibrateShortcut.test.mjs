import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const WORKSPACE = path.resolve(import.meta.dirname, '..');
const APP_SRC = readFileSync(path.join(WORKSPACE, 'src/App.tsx'), 'utf8');

test('command menu and shortcut guide offer calibration in every locale', async (t) => {
  const vite = await createServer({
    root: WORKSPACE,
    configFile: false,
    logLevel: 'error',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  const prevWindow = globalThis.window;
  t.after(async () => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    await vite.close();
  });

  const { I18nProvider, LOCALES } = await vite.ssrLoadModule('/src/i18n/translations.tsx');
  const { useStudioExtras } = await vite.ssrLoadModule('/src/components/studioI18nExtras.ts');
  const { CommandPalette } = await vite.ssrLoadModule('/src/components/CommandPalette.tsx');

  assert.equal(LOCALES.length, 5);
  for (const { id: locale } of LOCALES) {
    globalThis.window = { localStorage: { getItem: () => locale } };
    const extras = useStudioExtras(locale);

    const rows = extras.shortcutItems.filter((item) => item.keys.length === 1 && item.keys[0] === 'C');
    assert.deepEqual(rows.map((item) => item.label), [extras.calibrateTracking], locale);

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(CommandPalette, {
          capabilities: {},
          characterProps: [],
          partStates: {},
          outfitAccessoryIds: [],
          trackingMode: 'webcam',
          backgroundStyle: 'studio',
          musicChoice: 'off',
          theme: 'light',
        })
      )
    );
    const command = html.match(/data-command="action-calibrate".*?<\/button>/s)?.[0];
    assert.ok(command, `${locale}: calibration command is listed`);
    assert.ok(command.includes(extras.calibrateTracking), locale);
    assert.match(command, /<kbd class="studio-kbd">C<\/kbd>/, locale);
  }
});

test('C calibrates once per press and never while typing or with a modifier', () => {
  const start = APP_SRC.indexOf('// Global keyboard-first studio shortcuts');
  const handler = APP_SRC.slice(start, APP_SRC.indexOf("window.addEventListener('keydown', onKey)", start));

  assert.equal(handler.match(/lower === 'c'/g)?.length, 1, 'C has a single binding');
  const binding = handler.search(
    /lower === 'c' && !e\.repeat\) \{\s*e\.preventDefault\(\);\s*handleCalibrate\(\);/
  );
  assert.ok(binding > 0, 'C ignores auto-repeat');
  for (const guard of [
    'if (e.isComposing',
    "closest('textarea, input:not([type=range]), select, [contenteditable=true]')) return;",
    'if (mod || e.altKey) return;',
  ]) {
    const at = handler.indexOf(guard);
    assert.ok(at > 0 && at < binding, `${guard} runs before the C binding`);
  }
});
