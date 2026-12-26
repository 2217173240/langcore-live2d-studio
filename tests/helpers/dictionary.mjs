import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

export const locales = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko'];

// Compare the messages returned to consumers, including nested labels.
function assertDictionary(copy, baseline, path) {
  assert.deepEqual(Object.keys(copy).sort(), Object.keys(baseline).sort(), path);
  for (const [key, expected] of Object.entries(baseline)) {
    const name = path + '.' + key;
    const value = copy[key];
    if (typeof expected === 'object') assertDictionary(value, expected, name);
    else if (typeof expected === 'function') assert.equal(typeof value, 'function', name);
    else assert.ok(typeof value === 'string' && value.trim(), name);
  }
}

export function assertTranslations(dictionaries) {
  assert.deepEqual(Object.keys(dictionaries).sort(), [...locales].sort());
  for (const [index, locale] of locales.entries()) {
    const copy = dictionaries[locale];
    assertDictionary(copy, dictionaries['zh-CN'], locale);
    for (const other of locales.slice(0, index)) {
      assert.ok(!isDeepStrictEqual(copy, dictionaries[other]), locale + ' duplicates ' + other);
    }
  }
}
