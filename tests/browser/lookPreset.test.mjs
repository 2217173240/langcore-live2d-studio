import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserTest } from '../helpers/browser.mjs';

browserTest('importing a version 1 look restores visibility overrides and undo returns to the previous look', async (_t, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const command = async (name) => {
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog');
    await palette.getByRole('combobox').fill(name);
    await palette.getByRole('option', { name: new RegExp(name, 'i') }).first().click();
  };
  const exportLook = async () => {
    const ready = page.waitForEvent('download');
    await command('Export look');
    return JSON.parse(await readFile(await (await ready).path(), 'utf8'));
  };
  const before = await exportLook();
  const incoming = structuredClone(before);
  incoming.preset.partStates.strap_L.visible = false;
  incoming.preset.exprPartOverrides = { strap_L: false };
  const chooser = page.waitForEvent('filechooser');
  await command('Import look');
  await (await chooser).setFiles({
    name: 'portrait.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(incoming)),
  });
  await page.getByText('Look restored', { exact: true }).waitFor();
  const restored = await exportLook();
  assert.equal(restored.preset.partStates.strap_L.visible, false);
  assert.deepEqual(restored.preset.exprPartOverrides, { strap_L: false });
  await page.keyboard.press('Control+z');
  const undone = await exportLook();
  assert.deepEqual(undone.preset.partStates, before.preset.partStates);
  assert.deepEqual(undone.preset.exprPartOverrides, before.preset.exprPartOverrides);
});
