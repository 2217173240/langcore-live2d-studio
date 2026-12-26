import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { WebSocket } from 'ws';
import { browserTest } from '../helpers/browser.mjs';

async function command(page, name) {
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog');
  await palette.getByRole('combobox').fill(name);
  await palette.getByRole('option', { name: new RegExp(name, 'i') }).first().click();
}

async function tools(page, name) {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
}

async function exportLook(page) {
  const ready = page.waitForEvent('download');
  await command(page, 'Export look');
  return JSON.parse(await readFile(await (await ready).path(), 'utf8'));
}

browserTest('look actions wait for the selected character and work after a failed first load is retried', async (t, { page, origin }) => {
  const rig = '**/model/rig.json*';
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route(rig, async (route) => {
    await gate.promise;
    await route.abort();
  });
  const downloads = [];
  const pickers = [];
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  page.on('filechooser', (picker) => pickers.push(picker));
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.getByText('Loading model...').waitFor();
  await tools(page, 'Export look');
  const feedback = page.locator('.studio-toast > span');
  assert.match(await feedback.innerText(), /load the selected character/i);
  await command(page, 'Import look');
  gate.resolve();
  await page.getByRole('alert').getByText(/Failed to load model/).waitFor();
  await command(page, 'Export look');
  await tools(page, 'Import look');
  assert.match(await feedback.innerText(), /load the selected character/i);
  await page.unroute(rig);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  assert.deepEqual(downloads, []);
  assert.deepEqual(pickers, []);
  const { preset } = await exportLook(page);
  assert.equal(preset.partStates.strap_L.visible, true);
  assert.equal(downloads.length, 1);
});

browserTest('importing a version 1 look restores visibility overrides and undo returns to the previous look', async (_t, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const before = await exportLook(page);
  const incoming = structuredClone(before);
  incoming.preset.partStates.strap_L.visible = false;
  incoming.preset.exprPartOverrides = { strap_L: false };
  const chooser = page.waitForEvent('filechooser');
  await command(page, 'Import look');
  await (await chooser).setFiles({
    name: 'portrait.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(incoming)),
  });
  await page.getByText('Look restored', { exact: true }).waitFor();
  const restored = await exportLook(page);
  assert.equal(restored.preset.partStates.strap_L.visible, false);
  assert.deepEqual(restored.preset.exprPartOverrides, { strap_L: false });
  await page.keyboard.press('Control+z');
  const undone = await exportLook(page);
  assert.deepEqual(undone.preset.partStates, before.preset.partStates);
  assert.deepEqual(undone.preset.exprPartOverrides, before.preset.exprPartOverrides);
});

browserTest('a look from a missing expression still applies its pose and keeps a selectable expression', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const focused = page.locator('[data-expr-id=focused]');
  await focused.click();
  const original = await exportLook(page);
  const imported = structuredClone(original);
  imported.preset.activeExpressionId = 'winter-frost';
  imported.preset.params.ParamAngleX = 7;
  const chooser = page.waitForEvent('filechooser');
  await command(page, 'Import look');
  await (await chooser).setFiles({
    name: 'winter.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(imported)),
  });
  await page.getByRole('status').filter({ hasText: /saved expression is unavailable/i }).waitFor();
  assert.equal(await focused.getAttribute('aria-pressed'), 'true');
  const restored = await exportLook(page);
  assert.equal(restored.preset.activeExpressionId, 'focused');
  assert.equal(restored.preset.params.ParamAngleX, 7);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await exportLook(page), original);
});

browserTest('reselecting the same look file preserves the previous manual edit and the redo stack', async (_t, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  const outfit = page.getByTestId('outfit-accessories-toggle');
  await outfit.waitFor();
  const original = await exportLook(page);
  await outfit.click();
  const edited = await exportLook(page);
  assert.equal(edited.preset.partStates.strap_L.visible, false);
  const select = async (open, doc) => {
    const ready = page.waitForEvent('filechooser');
    await open(page, 'Import look');
    await (await ready).setFiles({
      name: '冬装.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
    });
  };
  await select(tools, original);
  await page.getByText('Look restored', { exact: true }).waitFor();
  await select(command, original);
  await page.getByText('No changes to the current look.', { exact: true }).waitFor();
  assert.equal(await page.locator('.studio-toast button').count(), 0);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await exportLook(page), edited);
  await select(tools, edited);
  await page.getByText('No changes to the current look.', { exact: true }).waitFor();
  await page.keyboard.press('Control+Shift+z');
  assert.deepEqual(await exportLook(page), original);
});

browserTest('look history and OBS follow a local PNG as it is worn, moved to another anchor and removed', async (t, { page, origin }) => {
  const obs = new WebSocket(origin.replace('http:', 'ws:') + '/ws/obs-mirror?role=obs');
  t.after(() => obs.terminate());
  const messages = on(obs, 'message', { signal: t.signal });
  await once(obs, 'open', { signal: t.signal });
  async function firstWornAt(anchor) {
    for (;;) {
      const { value } = await messages.next();
      const msg = JSON.parse(value[0].toString());
      if (msg.type === 'state:sync' && msg.state.wornAccessories[0]?.anchor === anchor) return msg.state;
    }
  }
  await page.goto(origin + '/?mode=manual&char=langcore');
  const outfit = page.getByTestId('outfit-accessories-toggle');
  await outfit.waitFor();
  // OBS receives the snapshots throughout this journey, so Studio can stop drawing locally.
  await page.getByRole('button', { name: 'Pause Studio drawing', exact: true }).press('Enter');
  const original = (await exportLook(page)).preset.partStates;
  await outfit.click();
  const inspector = page.locator('[data-tour=inspector]');
  await inspector.getByRole('button', { name: 'Layers', exact: true }).click();
  await inspector.getByRole('searchbox').fill('Winter pin');
  const layer = inspector.getByRole('button', { name: 'Show layer · Winter pin' });
  const toggle = page.locator('[data-accessory-library-toggle]');
  const hub = page.locator('[data-extension-hub]');
  const open = async () => {
    await toggle.click();
    await hub.getByRole('button', { name: /^Accessories \(/ }).click();
  };
  await open();
  const picker = page.waitForEvent('filechooser');
  await hub.getByRole('button', { name: 'Choose PNG' }).click();
  await (await picker).setFiles({
    name: 'Winter pin.png', mimeType: 'image/png',
    buffer: await readFile(new URL('../../public/model/parts/cat_ear_L.png', import.meta.url)),
  });
  await layer.waitFor();
  await toggle.click();
  const worn = (await exportLook(page)).preset.partStates;
  const extras = parts => Object.keys(parts).filter(id => !Object.hasOwn(original, id));
  const [head] = extras(worn);
  assert.equal(extras(worn).length, 1);
  assert.deepEqual((await firstWornAt('head')).partStates[head], worn[head]);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await exportLook(page)).preset.partStates, { ...original, [head]: worn[head] });
  await page.keyboard.press('Control+Shift+z');
  await layer.click();
  await open();
  await hub.getByRole('button', { name: 'Body', exact: true }).last().click();
  await toggle.click();
  await inspector.getByRole('searchbox').fill(head);
  await inspector.getByText('No matching layers').waitFor();
  await inspector.getByRole('searchbox').fill('Winter pin');
  await layer.waitFor();
  const moved = (await exportLook(page)).preset.partStates;
  const [body] = extras(moved);
  assert.equal(extras(moved).length, 1);
  assert.notEqual(body, head);
  assert.equal(moved[body].visible, false);
  // A later correction cannot take back a frame that exposed a hidden picture.
  assert.deepEqual((await firstWornAt('body')).partStates[body], moved[body]);
  assert.equal(await layer.getAttribute('aria-pressed'), 'false');
  await layer.press('Control+z');
  assert.deepEqual((await exportLook(page)).preset.partStates, { ...moved, [body]: worn[head] });
  await layer.press('Control+Shift+z');
  assert.deepEqual((await exportLook(page)).preset.partStates, moved);
  await open();
  await hub.getByRole('button', { name: 'Take off', exact: true }).click();
  await layer.waitFor({ state: 'detached' });
  await toggle.click();
  await page.keyboard.press('Control+z');
  assert.deepEqual(extras((await exportLook(page)).preset.partStates), []);
});
