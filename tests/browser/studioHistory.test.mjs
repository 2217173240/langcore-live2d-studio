import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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

browserTest('held theme and help shortcuts fire once even when focus moves into the dialog', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const theme = () => page.locator('html').getAttribute('data-theme');
  const before = await theme();
  await page.keyboard.down('d');
  await page.keyboard.down('d');
  await page.keyboard.up('d');
  const guide = page.getByRole('dialog').locator('kbd').first();
  await page.keyboard.down('?');
  await guide.waitFor();
  assert.notEqual(await theme(), before);
  await page.keyboard.down('?');
  await page.keyboard.up('?');
  assert.ok(await guide.isVisible());
  await page.keyboard.press('?');
  await guide.waitFor({ state: 'hidden' });
  await page.keyboard.press('d');
  await page.locator('html[data-theme="' + before + '"]').waitFor();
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

browserTest('Agent character changes keep the installed look and redo until the new rig can accept its expression and props', async (t, { page, origin }) => {
  if (!existsSync(new URL('../../public/characters/nukoruku/rig.json', import.meta.url))) {
    return t.skip('The single-character source ZIP omits Nukoruku');
  }
  const rig = '**/characters/nukoruku/rig.json*';
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route(rig, async route => {
    await gate.promise;
    await route.abort();
  });
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const button = name => page.getByRole('button', { name, exact: true });
  const status = (characterId, requestId) => page.evaluate(async ({ characterId, requestId }) => {
    const end = performance.now() + 15_000;
    while (performance.now() < end) {
      const state = await (await fetch('/api/agent/status')).json();
      const studio = state.clients.find(client => client.role === 'studio' && client.characterId === characterId);
      if (studio && (!requestId || state.lastEvent?.requestId === requestId)) return { ...state, studio };
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Agent did not confirm ' + characterId + ' / ' + requestId);
  }, { characterId, requestId });
  const lookRequest = { characterId: 'nukoruku', expression: 'happy', props: { glasses: false } };
  const send = async (endpoint, payload) => {
    const receipt = await page.evaluate(async ({ endpoint, payload }) => {
      const response = await fetch('/api/agent/' + endpoint, {
        method: 'POST', body: JSON.stringify({ target: 'studio', ...payload }),
      });
      return response.json();
    }, { endpoint, payload });
    assert.equal(receipt.deliveredTo, 1);
    return receipt.requestId;
  };
  await status('langcore');
  await button('A').click();
  const before = await exportLook(page);
  await button('O').click();
  await button('Undo').click();
  await Promise.all([page.waitForRequest(rig), send('state', lookRequest)]);
  // A separate performance with no character ID follows the pending state selection.
  const following = await send('perform', { expression: 'happy' });
  const barrier = await send('state', {});
  assert.equal((await status('langcore', barrier)).activeRequestId, null);
  assert.equal(await button('A').getAttribute('aria-pressed'), 'true');
  assert.ok(await button('Redo').isEnabled());
  gate.resolve();
  assert.equal((await status('langcore', following)).lastEvent.event, 'error');
  await page.getByRole('alert').getByRole('button', { name: /Back to LangCore/ }).click();
  assert.deepEqual(await exportLook(page), before);
  await button('Redo').click();
  assert.equal(await button('O').getAttribute('aria-pressed'), 'true');

  await page.unroute(rig);
  // Leave this request pending until the renderer cancels it.
  await page.route(rig, () => {});
  const [request, interrupted] = await Promise.all([page.waitForRequest(rig), send('perform', lookRequest)]);
  const cancelled = page.waitForEvent('requestfailed', failed => failed === request);
  await send('interrupt', { resetState: true });
  assert.equal((await status('langcore', interrupted)).lastEvent.event, 'interrupted');
  await cancelled;
  await page.unroute(rig);
  assert.equal((await exportLook(page)).activeVowelId, 'O');

  const unknown = await send('state', { ...lookRequest, characterId: 'missing-character' });
  await status('langcore', unknown);
  assert.equal((await exportLook(page)).activeVowelId, 'O');
  const ready = Promise.withResolvers();
  t.after(() => ready.resolve());
  await page.route(rig, async route => {
    await ready.promise;
    await route.continue();
  });
  const [, clip] = await Promise.all([page.waitForRequest(rig), send('perform', lookRequest)]);
  // A later state acknowledgement proves the renderer has processed the clip request.
  const ack = await send('state', { props: { bow_head_L: false } });
  assert.equal((await status('langcore', ack)).activeRequestId, null);
  ready.resolve();
  const installed = await status('nukoruku', clip);
  assert.ok(['started', 'done'].includes(installed.lastEvent.event));
  assert.equal(installed.studio.props.find(prop => prop.id === 'glasses').visible, false);
  const look = await exportLook(page);
  assert.equal(look.activeExpressionId, 'happy');
  assert.equal(look.activeVowelId, null);
  assert.equal(look.partStates.glasses.visible, false);
  assert.equal(look.partStates.bow_head_L.visible, false);
  assert.ok(await button('Undo').isDisabled());
});
