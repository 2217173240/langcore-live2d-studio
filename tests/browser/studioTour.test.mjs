import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('tabbing through the first visit leaves the tour available until a real action', async (_, { page, origin }) => {
  await page.goto(origin + '/');
  const invite = page.getByRole('button', { name: 'Tour the studio' });
  await invite.waitFor();
  await page.keyboard.press('Tab');
  assert.ok(await invite.isVisible());
  await page.reload();
  await invite.waitFor();
  await page.keyboard.press('Shift+Tab');
  assert.ok(await invite.isVisible());
  await invite.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Next' }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await invite.count(), 0);
});

browserTest('the phone tour points to usable controls through rotation and can be replayed after dismissal', async (_, { page, origin }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(origin + '/');
  const invite = page.getByRole('button', { name: 'Tour the studio' });
  const dialog = page.getByRole('dialog');
  const button = name => dialog.getByRole('button', { name, exact: true });
  await invite.waitFor();
  assert.equal(await dialog.count(), 0);
  assert.equal(await invite.evaluate(el => el.contains(document.activeElement)), false);
  await invite.click();
  await button('Next').waitFor();
  const emotes = page.locator('[data-tour=tabs] button').first();
  const demo = page.locator('[data-tour=hud] button[aria-label="Demo"]');
  assert.ok((await dialog.innerText()).includes(await emotes.innerText()));
  assert.ok(await button('Next').evaluate(el => el === document.activeElement));
  await button('Next').click();
  await button('Done').waitFor();
  assert.ok((await dialog.innerText()).includes(await demo.innerText()));
  for (const size of [{ width: 844, height: 280 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(size);
    await button('Done').click({ trial: true });
    const bottom = await button('Done').boundingBox();
    assert.ok(bottom.y + bottom.height <= (await demo.boundingBox()).y);
    assert.ok((await dialog.getByRole('heading').boundingBox()).y >= 0);
  }
  await button('Back').click();
  assert.ok(await button('Next').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Enter');
  await button('Done').click();
  await demo.click();
  assert.equal(await demo.getAttribute('aria-pressed'), 'true');
  await emotes.click();
  await page.locator('[data-expr-id=happy]').click();
  assert.equal(await page.locator('[data-expr-id=happy]').getAttribute('aria-pressed'), 'true');
  await emotes.click();
  await page.reload();
  await demo.waitFor();
  assert.equal(await invite.count(), 0);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await invite.click();
  await button('Skip').click();
  assert.equal(await dialog.count(), 0);
});

browserTest('the tour invitation leaves the first Studio action in control', async (_, { page, origin }) => {
  await page.goto(origin + '/');
  const invite = page.getByRole('button', { name: 'Tour the studio' });
  await invite.waitFor();
  const demo = page.getByRole('button', { name: 'Demo', exact: true });
  await demo.click();
  assert.equal(await demo.getAttribute('aria-pressed'), 'true');
  assert.equal(await invite.count(), 0);
  assert.equal(await page.getByRole('dialog').count(), 0);
});

browserTest('dismissing the invitation keeps the tour closed on the next visit', async (_, { page, origin }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(origin + '/');
  const invite = page.getByRole('button', { name: 'Tour the studio' });
  await invite.waitFor();
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  assert.equal(await invite.count(), 0);
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('[data-tour=tabs]').waitFor();
  assert.equal(await invite.count(), 0);
  assert.equal(await page.getByRole('dialog').count(), 0);
});
