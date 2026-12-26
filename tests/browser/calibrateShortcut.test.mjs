import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';
import { useStudioExtras } from '../../src/components/studioI18nExtras.ts';

browserTest('the shortcut guide and command menu show the same calibration key in every language', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  const language = page.locator('.language-select select');
  const dialog = page.getByRole('dialog');
  const slider = page.locator('[data-parameter="ParamAngleX"] input');
  for (const locale of ['zh-CN', 'zh-TW', 'ja', 'ko', 'en']) {
    await language.selectOption(locale);
    const label = useStudioExtras(locale).calibrateTracking;
    await slider.press('?');
    await dialog.getByText(label, { exact: true }).waitFor();
    const guideKey = dialog.getByText(label, { exact: true }).locator('..').locator('kbd');
    assert.deepEqual(await guideKey.allTextContents(), ['C'], locale);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });

    await page.keyboard.press('Control+k');
    const command = dialog.getByRole('option').filter({ hasText: label });
    await command.waitFor();
    assert.deepEqual(await command.locator('kbd').allTextContents(), ['C'], locale);
    if (locale === 'en') await command.click();
    else await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  }

  // No hardware is active. Both entry points should report this without opening a camera.
  const notice = page.getByText('Start tracking before calibrating', { exact: true });
  await notice.waitFor();
  await notice.waitFor({ state: 'hidden' });
  await slider.press('c');
  await notice.waitFor();
});
