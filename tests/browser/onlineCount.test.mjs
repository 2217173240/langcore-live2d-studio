import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PresenceRoom } from '../../server/presence.ts';
import { browserTest } from '../helpers/browser.mjs';

const endpoint = '**/api/presence';
const home = readFileSync(new URL('../../index.html', import.meta.url));

browserTest('an unavailable presence service hides the last count and recovers on a later heartbeat', async (_, { page, origin }) => {
  const room = new PresenceRoom();
  await page.clock.install();
  await page.route(endpoint, async route => {
    const request = route.request();
    const response = await room.fetch(new Request(request.url(), {
      method: request.method(), body: request.postDataBuffer(),
    }));
    await route.fulfill({ contentType: 'application/json', body: await response.text() });
  });
  await page.goto(origin + '/?mode=manual');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  const count = page.getByRole('dialog').getByText(/1 online/);
  await count.waitFor();
  for (const fail of [
    route => route.abort('connectionreset'),
    route => route.fulfill({ contentType: 'text/html', body: home }),
  ]) {
    await page.route(endpoint, fail, { times: 1 });
    await page.clock.fastForward(95_000);
    await count.waitFor({ state: 'hidden' });
    await page.clock.fastForward(95_000);
    await count.waitFor();
  }
});

for (const missing of ['404', 'SPA fallback']) {
  browserTest(`a static host returning ${missing} receives no further presence heartbeats`, async (_, { page, origin }) => {
    await page.clock.install();
    let requests = 0;
    await page.route(endpoint, route => {
      requests++;
      return route.fulfill(missing === '404' ? { status: 404 } : { contentType: 'text/html', body: home });
    });
    await page.goto(origin + '/?mode=manual');
    await page.getByTestId('outfit-accessories-toggle').waitFor();
    const initial = requests;
    assert.ok(initial > 0);
    await page.clock.fastForward(95_000);
    await page.clock.fastForward(95_000);
    await page.getByRole('button', { name: 'More', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'More', exact: true });
    await dialog.waitFor();
    assert.equal(await dialog.getByText(/\d+ online/).count(), 0);
    assert.equal(requests, initial);
  });
}
