import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('the folded lab leaves the Layers close button clear on a short phone', async (_, { page, origin }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(origin + '/?mode=manual&voiceLab=1');
  const lab = page.getByRole('complementary', { name: 'Offline voice lab' });
  await lab.getByRole('button', { name: 'Collapse' }).press('Enter');
  await page.getByRole('navigation').getByRole('button', { name: 'Layers' }).click();
  const sheet = page.getByRole('region', { name: 'Control panel' });
  await sheet.getByRole('searchbox').waitFor();
  await sheet.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
  const close = sheet.getByRole('button', { name: 'Close panel' });
  const { x, y, width, height } = await close.boundingBox();
  // The center can still work when the upper part of the target closes the lab instead.
  await page.mouse.click(x + width / 2, y + height / 4);
  assert.ok(await lab.getByRole('button', { name: 'Expand' }).isVisible());
  await sheet.waitFor({ state: 'hidden' });
});

browserTest('a folded lab keeps the playback status accessible through completion', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&voiceLab=1');
  const lab = page.getByRole('complementary', { name: 'Offline voice lab' });
  await lab.getByRole('button', { name: 'Test tone' }).press('Enter');
  await lab.getByRole('button', { name: 'Stop playback' }).waitFor();
  await lab.getByRole('button', { name: 'Collapse' }).press('Enter');
  assert.equal(await lab.getByRole('status').filter({ hasText: /^Playing/ }).count(), 1);
  await lab.getByRole('status').filter({ hasText: /^Finished/ }).waitFor();
  await page.keyboard.press('Enter');
  assert.ok(await lab.getByRole('button', { name: 'Choose WAV' }).isEnabled());
  assert.equal(await lab.getByRole('status').filter({ hasText: /^Finished/ }).count(), 1);
});

browserTest('keyboard focus in the voice lab isolates stage shortcuts and a held Enter starts just one replay',
  async (_, { page, origin }) => {
    await page.goto(origin + '/?mode=manual&voiceLab=1');
    const studio = page.getByRole('button', { name: 'Commands', exact: true });
    const lab = page.getByRole('complementary', { name: 'Offline voice lab' });
    const button = name => lab.getByRole('button', { name, exact: true });
    await studio.waitFor();
    await button('Check assets').press('Enter');
    await lab.getByRole('status').filter({ hasText: /^Done/ }).waitFor();

    await button('Test tone').press('h');
    await page.keyboard.down('Enter');
    await button('Accept asset check').waitFor();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.ok(await button('Stop playback').isVisible());
    assert.ok(await studio.isVisible());
    const task = lab.getByRole('status').filter({ hasText: /default character assets/i });
    assert.ok(await task.isVisible(), 'a new proposal must describe its target, not the previous result');

    await page.keyboard.press('Enter');
    await lab.getByRole('status').filter({ hasText: /^Stopped/ }).waitFor();
    await studio.press('h');
    await studio.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await studio.waitFor();
  });
