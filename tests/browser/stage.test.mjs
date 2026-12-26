import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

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
