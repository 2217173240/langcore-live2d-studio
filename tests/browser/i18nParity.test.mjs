import assert from 'node:assert/strict';
import { PARAM_DEFINITIONS } from 'banana-live2d-player';
import { browserTest } from '../helpers/browser.mjs';
import { assertTranslations, locales } from '../helpers/dictionary.mjs';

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
    const saved = await page.evaluate(async () => (await import('/tests/helpers/savedLanguage.mjs')).savedLanguage());
    assert.equal(saved.locale, id);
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
