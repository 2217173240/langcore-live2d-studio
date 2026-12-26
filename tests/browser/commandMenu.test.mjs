import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

async function openParameter(page, id) {
  await page.keyboard.press('Control+k');
  const input = page.locator('dialog[open] [role=combobox]');
  await input.fill(id);
  await input.press('Enter');
  await input.waitFor({ state: 'hidden' });
}

browserTest('parameter commands reveal collapsed groups and focus editable and read-only rows', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  await page.locator('[data-parameter="ParamAngleX"]').waitFor();
  await openParameter(page, 'ParamBrowLY');
  await page.locator('[data-parameter="ParamBrowLY"] input:focus').waitFor();
  await page.keyboard.press('ArrowRight');
  assert.ok(Number(await page.locator('[data-parameter="ParamBrowLY"] input').inputValue()) > 0);
  await openParameter(page, 'ParamHairFront');
  await page.locator('[data-parameter="ParamHairFront"]:focus input:disabled').waitFor();
});

for (const cancel of [false, true]) {
  browserTest(`a parameter command ${cancel ? 'can be cancelled' : 'keeps its target'} while the mobile editor loads`, async (_, { page, origin }) => {
    const pending = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route('**/MobileStudioChrome.tsx*', async route => {
      pending.resolve();
      await release.promise;
      await route.continue();
    });
    try {
      await page.goto(origin + '/?mode=manual');
      await page.locator('[data-parameter="ParamAngleX"]').waitFor();
      await page.setViewportSize({ width: 420, height: 850 });
      await pending.promise;
      await openParameter(page, 'ParamBrowLY');
      if (cancel) await page.keyboard.press('Escape');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    } finally {
      release.resolve();
    }
    if (cancel) {
      await page.locator('.studio-more').waitFor();
      await page.keyboard.press('i');
      await page.locator('[data-parameter="ParamAngleX"]').waitFor();
      assert.equal(await page.locator('[data-parameter="ParamBrowLY"]').count(), 0);
    } else {
      await page.locator('[data-parameter="ParamBrowLY"] input:focus').waitFor();
    }
  });
}
