import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('Traditional Chinese locale detection, persisted preference, language menu and part labels', async (t) => {
  const vite = await createServer({ configFile: false, logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
  t.after(() => vite.close());
  const i18n = await vite.ssrLoadModule('/src/i18n/translations.tsx');
  const { LanguageSwitcher } = await vite.ssrLoadModule('/src/components/LanguageSwitcher.tsx');
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let saved = null;
  globalThis.window = { localStorage: { getItem: () => saved } };
  try {
    for (const [language, expected] of [
      ['zh-TW', 'zh-TW'], ['zh-HK', 'zh-TW'], ['zh-MO', 'zh-TW'], ['zh-Hant', 'zh-TW'],
      ['zh-Hant-CN', 'zh-TW'], ['zh-Hans-HK', 'zh-CN'], ['zh-CN', 'zh-CN'], ['en-US', 'en'],
    ]) {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language } });
      assert.equal(i18n.detectInitialLocale(), expected, language);
    }
    saved = 'zh-TW';
    assert.equal(i18n.detectInitialLocale(), 'zh-TW');
    let copy;
    function Probe() { copy = i18n.useI18n(); return createElement(LanguageSwitcher); }
    const html = renderToStaticMarkup(createElement(i18n.I18nProvider, null, createElement(Probe)));
    assert.match(html, /<option value="zh-TW" lang="zh-TW" selected="">繁體中文<\/option>/);
    assert.equal(copy.t.switchLanguage, '切換語言');
    assert.equal(copy.getPartLabel({ name: 'Eye', nameZh: '右眼闭合线' }), '右眼閉合線');
    assert.equal(copy.getPartLabel({ name: 'Custom', nameZh: '原創零件（備註）' }), '原創零件');
    saved = 'zh-CN';
    renderToStaticMarkup(createElement(i18n.I18nProvider, null, createElement(Probe)));
    assert.equal(copy.getPartLabel({ name: 'Eye', nameZh: '右眼闭合线' }), '右眼闭合线');
  } finally {
    delete globalThis.window;
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete globalThis.navigator;
  }
});
