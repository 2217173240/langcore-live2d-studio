import assert from 'node:assert/strict';
import { PARAM_DEFINITIONS } from 'banana-live2d-player';
import { browserTest } from '../helpers/browser.mjs';
import { assertTranslations, locales } from '../helpers/dictionary.mjs';

browserTest('an explicit Chinese script takes precedence over the browser region on first visit', async (_, { browser, origin }) => {
  for (const [locale, expected] of [
    ['zh-TW', 'zh-TW'], ['zh-HK', 'zh-TW'], ['zh-MO', 'zh-TW'], ['zh-Hant', 'zh-TW'],
    ['zh-Hant-CN', 'zh-TW'], ['zh-Hans-HK', 'zh-CN'], ['zh-CN', 'zh-CN'], ['en-US', 'en'],
  ]) {
    const page = await browser.newPage({ locale });
    try {
      await page.goto(origin + '/__blank');
      const detected = await page.evaluate(async () => (await import('/src/i18n/translations.tsx')).detectInitialLocale());
      assert.equal(detected, expected, locale);
    } finally {
      await page.close();
    }
  }
});

browserTest('Studio language selections update control labels and persist complete dictionaries', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  const language = page.locator('[data-tour=header] select:has(option[value="zh-TW"])');
  await language.waitFor();
  const choices = await language.locator('option').evaluateAll(options => options.map(o => o.value));
  assert.deepEqual(choices.sort(), [...locales].sort());
  const yaw = page.locator('[data-parameter=ParamAngleX] input');
  const dictionaries = {};
  for (const id of locales) {
    await language.selectOption(id);
    await page.waitForFunction(locale => document.documentElement.lang === locale, id);
    const label = await yaw.getAttribute('aria-label');
    const saved = await page.evaluate(async () => (await import('/tests/helpers/savedLanguage.mjs')).savedLanguage([
      { name: 'Eye', nameZh: '右眼闭合线' },
      { name: 'Custom', nameZh: '原創零件（備註）' },
    ]));
    assert.equal(saved.locale, id);
    if (id === 'zh-TW') {
      const selected = language.locator('option:checked');
      assert.equal(await selected.getAttribute('lang'), 'zh-TW');
      assert.equal(await selected.textContent(), '繁體中文');
      assert.equal(await language.getAttribute('aria-label'), '切換語言');
      assert.deepEqual(saved.labels, ['右眼閉合線', '原創零件']);
    }
    if (id === 'zh-CN') assert.deepEqual(saved.labels, ['右眼闭合线', '原創零件']);
    dictionaries[id] = saved.t;
    for (const { id: param } of PARAM_DEFINITIONS) {
      assert.ok(saved.t.paramLabels[param]?.trim(), id + ' ' + param);
    }
    assert.equal(label, saved.t.paramLabels.ParamAngleX, id);
  }
  assertTranslations(dictionaries);
  await page.reload();
  await yaw.waitFor();
  assert.equal(await language.inputValue(), locales.at(-1));
});
