import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserTest } from '../helpers/browser.mjs';

async function exportLook(page) {
  await page.keyboard.press('Control+k');
  const command = page.getByRole('dialog').getByRole('combobox');
  await command.fill('Export look');
  const [file] = await Promise.all([page.waitForEvent('download'), command.press('Enter')]);
  return JSON.parse(await readFile(await file.path(), 'utf8')).preset;
}

browserTest('reselecting an unchanged expression keeps a single undo step, but reapplying after a vowel is an edit', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const happy = page.locator('[data-expr-id="happy"]');
  const neutral = page.locator('[data-expr-id="default"]');
  const vowel = page.getByRole('button', { name: 'A', exact: true });
  await happy.click();
  await page.keyboard.press('2');
  await page.keyboard.press('Control+z');
  assert.equal(await neutral.getAttribute('aria-pressed'), 'true');
  assert.equal((await exportLook(page)).activeExpressionId, 'default');
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await happy.getAttribute('aria-pressed'), 'true');
  const expression = await exportLook(page);
  await vowel.click();
  await happy.click();
  assert.deepEqual(await exportLook(page), expression);
  await page.keyboard.press('Control+z');
  assert.equal(await vowel.getAttribute('aria-pressed'), 'true');
  assert.equal((await exportLook(page)).activeVowelId, 'A');
  await page.keyboard.press('Control+Shift+z');
  const eye = page.locator('[data-parameter="ParamEyeLOpen"] input');
  await eye.press('Home');
  assert.equal((await exportLook(page)).params.ParamEyeLOpen, 0);
  await happy.click();
  assert.deepEqual(await exportLook(page), expression);
  await page.keyboard.press('Control+z');
  assert.equal((await exportLook(page)).params.ParamEyeLOpen, 0);
});

browserTest('a mode switch, another tab and the same vowel leave the original redo and exported pose intact', async (_, { page, context, origin }) => {
  await page.goto(origin + '/');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Manual').click();
  await button('A').click();
  await button('O').click();
  const chosen = await exportLook(page);
  await button('Undo').click();
  assert.equal(await button('A').getAttribute('aria-pressed'), 'true');
  await button('Demo').click();
  const other = await context.newPage();
  await other.goto(origin + '/?mode=manual');
  await other.getByTestId('outfit-accessories-toggle').waitFor();
  await other.getByRole('button', { name: 'I', exact: true }).click();
  await page.bringToFront();
  await button('Manual').click();
  await button('A').click();
  assert.ok(await button('Redo').isEnabled());
  await button('Redo').click();
  assert.equal(await button('O').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await exportLook(page), chosen);
  await other.bringToFront();
  assert.equal((await exportLook(other)).activeVowelId, 'I');
});

browserTest('holding the outfit shortcut performs one edit and inline Undo restores the whole outfit', async (_, { page, origin }) => {
  await page.goto(origin + '/');
  const toggle = page.getByTestId('outfit-accessories-toggle');
  await toggle.waitFor();
  const before = await exportLook(page);
  await page.keyboard.down('a');
  await page.keyboard.down('a');
  await page.keyboard.up('a');
  assert.equal(await toggle.innerText(), 'Put Back');
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  assert.equal(await toggle.innerText(), 'Take Off');
  assert.deepEqual(await exportLook(page), before);
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await toggle.innerText(), 'Put Back');
  const removed = await exportLook(page);
  assert.equal(removed.partStates.strap_L.visible, false);
});
