import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

for (const [mode, entry] of [['manual', 'App'], ['pet', 'PetApp']]) {
  browserTest(`${mode} loads only its own stage and recovers from a missing entry`, async (_, { page, origin }) => {
    const pending = Promise.withResolvers();
    const requested = [];
    let offline = true;
    await page.route(/\/src\/(?:Pet)?App\.tsx(?:\?|$)/, route => {
      requested.push(new URL(route.request().url()).pathname);
      if (requested.length === 1) return pending.resolve(route);
      return offline ? route.abort() : route.continue();
    });
    await page.goto(origin + '/?mode=' + mode, { waitUntil: 'domcontentloaded' });
    const request = await pending.promise;
    assert.deepEqual(requested, [`/src/${entry}.tsx`]);
    const transparent = await page.locator('#root').evaluate(root =>
      [document.documentElement, document.body, root, ...root.children]
        .every(el => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)'));
    assert.equal(transparent, mode === 'pet');
    await request.abort();
    const alert = page.getByRole('alert');
    const reload = alert.getByRole('button', { name: 'Reload' });
    await reload.waitFor();
    assert.deepEqual(await alert.getByRole('button').allTextContents(), ['Reload']);

    await Promise.all([page.waitForEvent('domcontentloaded'), reload.click()]);
    await reload.waitFor();
    assert.equal(requested.length, 2, 'an unavailable stage still offers recovery');
    offline = false;
    await reload.click();
    await page.locator('canvas').first().waitFor({ state: 'attached' });
    assert.equal(await alert.count(), 0);
    assert.deepEqual([...new Set(requested)], [`/src/${entry}.tsx`]);
  });
}
