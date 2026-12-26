import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('a blocked clipboard leaves the OBS link selected and Studio usable even offline', async (_, { page, context, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore', { waitUntil: 'domcontentloaded' });
  const copy = page.getByRole('button', { name: 'Copy OBS Transparent URL', exact: true });
  await copy.waitFor();
  await page.locator('main .animate-spin').waitFor({ state: 'hidden' });
  await page.locator('[data-expr-id="happy"]').click();
  assert.equal(await page.evaluate(() => document.featurePolicy.allowsFeature('clipboard-write')), false);
  await context.setOffline(true);
  await copy.click();
  const link = page.getByRole('dialog').locator('textarea[readonly]');
  await link.or(page.getByRole('alert')).first().waitFor();
  assert.equal(await link.isVisible(), true, 'the fallback must be available without another download');
  assert.equal(await link.evaluate(field => field === document.activeElement), true);
  const selected = await link.evaluate(field => field.value.slice(field.selectionStart, field.selectionEnd));
  const url = new URL(selected);
  assert.equal(url.origin, origin);
  assert.equal(url.searchParams.get('obs'), '1');
  assert.equal(url.searchParams.get('char'), 'langcore');
  await page.keyboard.press('Escape');
  assert.equal(await copy.evaluate(button => button === document.activeElement), true);
  assert.equal(await page.locator('[data-expr-id="happy"]').getAttribute('aria-pressed'), 'true');
});
