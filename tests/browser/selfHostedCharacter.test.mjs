import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';
import { localCharacter } from '../helpers/localCharacter.mjs';

// The optional avatars directory is enabled only in this test file's Vite process.
process.env.VITE_LOCAL_AVATARS = '1';

async function startWithDelayedAvatar(t, page, origin) {
  const files = localCharacter('shelf-star');
  const pack = JSON.parse(Buffer.from(files['pack.json']));
  pack.i18n.en.name = 'Shelf Star';
  files['pack.json'] = Buffer.from(JSON.stringify(pack));
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  await page.route('**/avatars/**', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/avatars/index.json') {
      return route.fulfill({ json: { packs: ['star'] } });
    }
    // Keep the index available while the first model draws. Only the linked pack arrives late.
    if (pathname === '/avatars/star/pack.json') await gate.promise;
    const file = files[pathname.slice('/avatars/star/'.length)];
    if (!file) return route.fulfill({ status: 404 });
    await route.fulfill({ body: Buffer.from(file), contentType: pathname.endsWith('.json') ? 'application/json' : 'image/png' });
  });
  const pending = page.waitForRequest('**/avatars/star/pack.json');
  await page.goto(origin + '/?mode=manual&char=shelf-star');
  await pending;
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  return gate;
}

browserTest('a self-hosted avatar opens from a link unless the viewer has chosen another lead', async (t, { page, origin }) => {
  const gate = await startWithDelayedAvatar(t, page, origin);
  const trigger = page.getByRole('button', { name: /Switch Character · LangCore/ });
  await trigger.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'LangCore', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'A', exact: true }).press('Enter');
  gate.resolve();
  await page.locator('[data-accessory-library-toggle]').first().click();
  const hub = page.locator('[data-extension-hub]');
  await hub.getByRole('button', { name: /^Accessories \(/ }).click();
  await hub.getByText('Shelf Star', { exact: true }).waitFor();
  assert.ok(await trigger.isVisible());
  assert.equal(await page.getByRole('button', { name: 'A', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.reload();
  await page.getByRole('button', { name: /Switch Character · Shelf Star/ }).waitFor();
});

browserTest('a late directory cannot replace the character explicitly selected for an Agent performance', async (t, { page, origin }) => {
  const gate = await startWithDelayedAvatar(t, page, origin);
  const response = await page.request.post(origin + '/api/agent/perform', {
    data: { characterId: 'langcore', expression: 'happy', durationSec: 20 },
  });
  const receipt = await response.json();
  assert.equal(receipt.deliveredTo, 1);
  await page.locator('[data-expr-id="happy"][aria-pressed="true"]').waitFor();
  gate.resolve();
  await page.locator('[data-accessory-library-toggle]').first().click();
  const hub = page.locator('[data-extension-hub]');
  await hub.getByRole('button', { name: /^Accessories \(/ }).click();
  await hub.getByText('Shelf Star', { exact: true }).waitFor();
  assert.ok(await hub.getByRole('button', { name: 'Set as Main', exact: true }).isVisible());
  const status = await (await page.request.get(origin + '/api/agent/status')).json();
  assert.equal(status.activeRequestId, receipt.requestId);
  assert.equal(status.clients[0].characterId, 'langcore');
});
