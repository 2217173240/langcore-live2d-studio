import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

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
