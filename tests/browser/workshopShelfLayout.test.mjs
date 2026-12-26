import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('Workshop keeps its header and scrollable works accessible on a short desktop', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  const trigger = page.getByRole('button', { name: /^Workshop\./ });
  const drawer = page.getByRole('region', { name: 'Workshop' });
  await trigger.click();
  await drawer.waitFor();
  const tall = await drawer.boundingBox();
  await page.setViewportSize({ width: 1366, height: 300 });
  const header = await page.locator('[data-tour=header]').boundingBox();
  const short = await drawer.boundingBox();
  assert.ok(short.y >= header.y + header.height);
  assert.ok(short.height < tall.height && short.y + short.height <= 300);
  const lastLink = drawer.getByRole('link', { name: 'Every work in the thread' });
  await lastLink.scrollIntoViewIfNeeded();
  const link = await lastLink.boundingBox();
  assert.ok(link.y >= short.y && link.y + link.height <= short.y + short.height);
  await page.keyboard.press('Escape');
  await trigger.waitFor();
  assert.ok(await trigger.evaluate(button => button === document.activeElement));
});

browserTest('open Workshop follows mobile rotation, safe areas and the mode controls', async (_, { page, origin, context }) => {
  const cdp = await context.newCDPSession(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34 } });
  await page.goto(origin + '/?mode=manual');
  await page.getByRole('button', { name: /^Workshop\./ }).click();
  const drawer = page.getByRole('region', { name: 'Workshop' });
  await drawer.waitFor();
  const modes = page.locator('[data-tour=hud]');
  const portrait = await drawer.boundingBox();
  assert.ok(portrait.y >= 47 && portrait.y + portrait.height <= (await modes.boundingBox()).y);

  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 20, bottom: 21, left: 47, right: 32 } });
  for (const height of [390, 240]) {
    await page.setViewportSize({ width: 844, height });
    const hud = await modes.boundingBox();
    await page.waitForFunction(y => document.querySelector('section[data-tour=workshop]')?.getBoundingClientRect().bottom > y, hud.y);
    const box = await drawer.boundingBox();
    assert.ok(box.x >= 47 && box.x + box.width <= 844 - 32);
    assert.ok(box.y >= 20 && box.y + box.height <= height - 21);
    assert.ok(box.height > height / 2, 'compact layout should make room for the works');
    await drawer.getByRole('button', { name: 'Close', exact: true }).click({ trial: true });
  }
  await page.mouse.click(1, 1);
  await drawer.waitFor({ state: 'hidden' });
});
