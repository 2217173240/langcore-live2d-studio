import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { browserTest } from '../helpers/browser.mjs';

const pair = '_~-0.34~0.00~1.00~l,langcore~0.34~0.00~1.00~l';
const storageKey = 'live2d-studio-stage-cast';

// Mount the shipped standalone pack at two distinct repository paths. All other
// origins remain blocked, so discovery, parsing, texture loading and retries run offline.
async function mountPackages(page, beforePack) {
  await page.route(/^https:\/\/raw\.githubusercontent\.com\/Studio\/(a|b)\/main\//, async route => {
    const [, , repo, , ...rest] = new URL(route.request().url()).pathname.split('/');
    const path = rest.join('/');
    if (path === 'pack.json') {
      await beforePack?.(repo);
    } else if (!/^(?:model\/)+(?:parts\/)?[\w.-]+\.(?:json|webp|png)$/.test(path)) {
      return route.abort();
    }
    const local = path === 'pack.json' ? 'src/characters/langcore/pack.json'
      : 'public/' + path.replace(/^(?:model\/)+/, 'model/');
    return route.fulfill({
      path: fileURLToPath(new URL('../../' + local, import.meta.url)),
      headers: { 'Access-Control-Allow-Origin': '*' },
    });
  });
}

async function share(page) {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const url = new URL(await page.locator('dialog textarea[readonly]').inputValue());
  await page.keyboard.press('Escape');
  return url;
}

browserTest('a shared lead belongs to its exact package even with a same-name built-in and guest', async (_, { page, origin }) => {
  await mountPackages(page);
  const lead = 'gh:Studio/b:langcore';
  const cast = pair.replace('langcore', 'gh:Studio/a:langcore');
  await page.goto(origin + '/?' + new URLSearchParams({ pkg: 'Studio/a,Studio/b', char: lead, cast }));
  await page.locator('.character-trigger img[src*="/Studio/b/"]').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-stage-guest]')?.style.opacity === '1');
  const shared = await share(page);
  assert.equal(shared.searchParams.get('char'), lead);
  assert.equal(shared.searchParams.get('pkg'), 'Studio/a,Studio/b');
  assert.equal(shared.searchParams.get('cast'), cast);
});

browserTest('adding a guest before a package finishes keeps both the edit and the explicitly chosen built-in lead', async (_, { page, origin }) => {
  const { promise, resolve } = Promise.withResolvers();
  await mountPackages(page, () => promise);
  const cast = pair.replace('langcore', 'gh:Studio/a:langcore');
  await page.goto(origin + '/?' + new URLSearchParams({ pkg: 'Studio/a', char: 'langcore', cast }));
  await page.locator('[data-stage-cast-toggle]').first().click();
  await page.locator('[data-stage-cast-panel]').getByRole('button', { name: /LangCore/i }).click();
  await page.waitForFunction(key => localStorage.getItem(key)?.includes(',langcore~'), storageKey);
  resolve();
  await page.locator('[data-stage-add="gh:Studio/a:langcore"]').waitFor();
  const url = await share(page);
  assert.equal(url.searchParams.get('char'), 'langcore');
  assert.equal(url.searchParams.get('pkg'), 'Studio/a');
  assert.equal(url.searchParams.get('cast'), pair);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), pair);
});

browserTest('Eyes Only stops head and body movement on a shared stage and can be turned off', async (_, { page, origin }) => {
  await page.goto(origin + '/');
  await page.locator('[data-stage-cast-toggle]').first().click();
  await page.locator('[data-stage-cast-panel]').getByRole('button', { name: /LangCore/i }).click();
  await page.waitForFunction(() => document.querySelector('[data-stage-guest]')?.style.opacity === '1');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__studioDemo.setCursorTarget(0, 0));
  const moving = () => page.waitForFunction(() => window.__studioDemo.getMusicStats().bodyAngleX > 1);
  await moving();
  await page.keyboard.press('e');
  await page.waitForFunction(() => {
    const { angleZ, bodyAngleX } = window.__studioDemo.getMusicStats();
    return Math.abs(angleZ) < 0.01 && Math.abs(bodyAngleX) < 0.01;
  });
  await page.keyboard.press('e');
  await moving();
});
