import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

const openHub = page => page.locator('button[data-accessory-library-toggle]:visible').first().click();
const yawInput = '[data-parameter="ParamAngleX"] input';

async function verifyPoseHistory(page, initial, edited) {
  // Holo remounts the inspector. Its slider may receive the pose after the history buttons update.
  for (const [key, value, next] of [['Control+z', initial, 'Redo'], ['Control+Shift+z', edited, 'Undo']]) {
    await page.keyboard.press(key);
    await page.waitForFunction(({ input, value, next }) =>
      document.querySelector(input)?.value === value && !!document.querySelector(`button[aria-label="${next}"]:enabled`),
      { input: yawInput, value, next });
    assert.equal(await page.locator(yawInput).inputValue(), value);
  }
}

async function openAssembler(page) {
  const hub = page.locator('[data-extension-hub]');
  if (!await hub.isVisible()) {
    await openHub(page);
    await hub.getByRole('button', { name: /^Accessories \(/ }).click();
  }
  await hub.getByRole('button', { name: /Assemble Layers/ }).click();
}

for (const [panel, open, ready] of [
  ['CommandPalette', page => page.keyboard.press('Control+k'), 'dialog[open] [role=combobox]'],
  ['ExtensionHubPanel', openHub, '[data-extension-hub]'],
  ['StudioTools', page => page.getByRole('button', { name: 'More', exact: true }).click(), 'dialog[open][aria-label="More"]'],
  ['LayerAssemblerModal', openAssembler, 'dialog[open] input[type=text]'],
  ['StageCastPanel', page => page.locator('[data-stage-cast-toggle]').first().click(), '[data-stage-cast-panel]'],
  ['HoloCardStage', page => page.getByRole('button', { name: /Toggle .*Holographic Card mode/ }).click(), '.holo-studio'],
  ['SarCardStage', page => page.getByRole('button', { name: /LangCore SAR 3D card/ }).click(), '.sar-play:enabled'],
]) {
  browserTest(`${panel} can retry or close offline without losing the pose or undo`, async (_, { origin, page }) => {
    // The narrow SAR preview opens without also rendering the library's cover gallery.
    const preview = panel === 'SarCardStage';
    if (preview) await page.setViewportSize({ width: 760, height: 900 });
    const pending = Promise.withResolvers();
    let offline = true;
    let first = true;
    await page.route(`**/${panel}.tsx*`, route => {
      if (!offline) return route.continue();
      if (!first) return route.abort('internetdisconnected');
      first = false;
      pending.resolve(route);
    });
    await page.goto(origin + '/?mode=manual');
    const angle = page.locator(yawInput);
    const showPose = async () => {
      if (preview) await page.getByRole('button', { name: 'Params', exact: true }).click();
      await angle.waitFor();
    };
    await showPose();
    await page.locator('.animate-spin').first().waitFor({ state: 'hidden' });
    const initial = await angle.inputValue();
    await angle.press('End');
    const edited = await angle.inputValue();
    assert.notEqual(edited, initial);
    await open(page);
    const request = await pending.promise;
    await page.getByText('Loading panel…', { exact: true }).waitFor();
    await request.abort('internetdisconnected');
    const alert = page.getByRole('alert');
    await alert.getByRole('button', { name: 'Close' }).click();
    await showPose();
    assert.equal(await angle.inputValue(), edited);
    await page.keyboard.press('?');
    const shortcuts = page.locator('dialog[open] kbd').first();
    await shortcuts.waitFor();
    await page.keyboard.press('Escape');
    await shortcuts.waitFor({ state: 'hidden' });
    await verifyPoseHistory(page, initial, edited);

    await open(page);
    await alert.waitFor();
    await alert.getByRole('button', { name: 'Reload' }).click();
    await alert.getByRole('button', { name: 'Cancel' }).click();
    offline = false;
    await alert.getByRole('button', { name: 'Retry' }).click();
    await page.locator(ready).waitFor();
    if (preview) await page.locator('.sar-canvas canvas').waitFor();
    await page.keyboard.press('Escape');
    await page.locator(ready).waitFor({ state: 'hidden' });
    await showPose();
    assert.equal(await angle.inputValue(), edited);
    await verifyPoseHistory(page, initial, edited);
  });
}

browserTest('a failed first tour leaves the invitation available until a real dismissal', async (_, { origin, page }) => {
  await page.route('**/StudioTour.tsx*', route => route.abort('internetdisconnected'), { times: 1 });
  await page.goto(origin + '/');
  const invite = page.getByRole('button', { name: 'Tour the studio' });
  await invite.click();
  await page.getByRole('alert').getByRole('button', { name: 'Close' }).click();
  await invite.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Skip' }).click();
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(await invite.count(), 0);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await invite.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Next' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Back' }).waitFor();
});
