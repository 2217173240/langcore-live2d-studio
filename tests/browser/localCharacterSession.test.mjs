import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { zipSync } from 'fflate';
import { parseRawCast } from '../../src/stage/castCore.ts';
import { browserTest } from '../helpers/browser.mjs';
import { localCharacter } from '../helpers/localCharacter.mjs';

async function openLibrary(page) {
  const hub = page.locator('[data-extension-hub]');
  await page.locator('[data-accessory-library-toggle]').first().click();
  await hub.getByRole('button', { name: /^Accessories \(/ }).click();
  return hub;
}

async function importFolder(t, page) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-character-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entries = localCharacter('paper-portrait');
  const pack = JSON.parse(Buffer.from(entries['pack.json']));
  pack.i18n.en.name = 'Paper Portrait';
  entries['pack.json'] = Buffer.from(JSON.stringify(pack));
  for (const [name, bytes] of Object.entries(entries)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
  const hub = await openLibrary(page);
  await hub.getByTestId('local-pack-folder-input').setInputFiles(dir);
  await hub.getByRole('button', { name: 'Active Main', exact: true }).waitFor();
  return hub;
}

async function selectBuiltIn(page) {
  await page.getByRole('button', { name: /Switch Character · Paper Portrait/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'LangCore', exact: true }).click();
  await page.getByRole('button', { name: /Switch Character · LangCore/ }).waitFor();
}

browserTest('a late ZIP stays in the library without replacing a newer choice or its exported rig', async (t, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const hub = await importFolder(t, page);
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const worker = '**/localZipWorker.ts*';
  await page.route(worker, async route => {
    await gate.promise;
    await route.continue();
  });
  const started = page.waitForRequest(worker);
  await hub.getByTestId('local-pack-zip-input').setInputFiles({
    name: 'later.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync(localCharacter('later'))),
  });
  await started;
  await page.locator('[data-accessory-library-toggle]').first().click();
  await selectBuiltIn(page);
  gate.resolve();
  await openLibrary(page);
  await hub.getByText('later.zip', { exact: true }).waitFor();
  await page.locator('[data-accessory-library-toggle]').first().click();
  await page.keyboard.press('Control+k');
  const menu = page.getByRole('dialog');
  await menu.getByRole('combobox').fill('Export rig.json');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    menu.getByRole('option', { name: /Export rig.json/i }).first().click(),
  ]);
  assert.equal(JSON.parse(readFileSync(await download.path())).packId, 'langcore');
});

browserTest('private leads stay local and sharing a mixed cast keeps only restorable guests', async (t, { page, origin }) => {
  const storage = 'live2d-studio-stage-cast';
  const pair = '_~-0.34~0.00~1.00~l,langcore~0.34~0.00~1.00~l';
  await page.goto(origin + '/?mode=manual&cast=' + pair);
  await page.waitForFunction(([key, pair]) => localStorage.getItem(key) === pair, [storage, pair]);
  await page.goto(origin + '/?mode=manual&cast=_~0.00~0.00~1.00~l');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const hub = await importFolder(t, page);
  await page.locator('[data-accessory-library-toggle]').first().click();
  const share = page.getByRole('button', { name: 'Share', exact: true });
  await share.click();
  await page.getByRole('status').filter({ hasText: /current tab.*Snapshot/ }).waitFor();
  assert.equal(await page.locator('dialog textarea[readonly]').count(), 0);
  await selectBuiltIn(page);
  await openLibrary(page);
  await hub.getByRole('button', { name: 'Add to Stage', exact: true }).click();
  const guests = page.locator('canvas[data-stage-guest]');
  await guests.first().waitFor();
  const savedCast = () => page.evaluate(key => localStorage.getItem(key), storage);
  assert.equal(await savedCast(), pair, 'a temporary guest must not replace a saved group');
  await page.locator('[data-stage-add="langcore"]').click();
  await guests.nth(1).waitFor();
  await share.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/excludes locally imported guest characters/).waitFor();
  const link = new URL(await dialog.locator('textarea[readonly]').inputValue());
  assert.equal(link.searchParams.get('char'), 'langcore');
  assert.deepEqual(parseRawCast(link.searchParams.get('cast')).guests.map(g => g.characterId), ['langcore']);
  assert.equal(await savedCast(), link.searchParams.get('cast'));
  assert.equal(await guests.count(), 2, 'sharing must not remove the local guest from the live stage');
  await page.goto(origin + '/?mode=manual');
  await guests.first().waitFor();
  assert.equal(await guests.count(), 1);
});
