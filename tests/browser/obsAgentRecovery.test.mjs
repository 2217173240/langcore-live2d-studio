import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { browserTest } from '../helpers/browser.mjs';

// Keep this bridge free of Studio snapshots. A disconnected mirror intentionally
// replays the last Studio selection, even when that character is absent from the URL.
for (const command of ['perform', 'state']) {
  browserTest(`a standalone OBS source recovers a missing character via Agent ${command} and drains queued clips`, async (t, { page, origin }) => {
    const api = origin + '/api/agent/';
    const send = async (action, data) => {
      const receipt = await (await page.request.post(api + action, { data })).json();
      assert.equal(receipt.deliveredTo, 1);
      return receipt.requestId;
    };
    const until = async check => {
      const end = Date.now() + 15_000;
      let state;
      do {
        state = await (await page.request.get(api + 'status')).json();
        if (check(state)) return;
        await delay(100);
      } while (Date.now() < end);
      assert.fail(JSON.stringify({ lastEvent: state.lastEvent, queued: state.queueLength, active: state.activeRequestId }));
    };
    const gate = Promise.withResolvers();
    t.after(() => gate.resolve());
    await page.route('**/model/rig.json*', async route => {
      await gate.promise;
      await route.continue();
    });
    await page.goto(origin + '/?obs=1&mode=manual&char=local:unavailable');
    const alert = page.getByRole('alert');
    await alert.waitFor();
    await until(state => state.clients.length === 1 && state.clients[0].characterId);
    const invalid = await send('state', { characterId: 'still-missing' });
    await until(state => state.lastEvent?.requestId === invalid);
    assert.ok(await alert.isVisible());
    await send(command, { characterId: 'langcore', durationSec: 0.1 });
    if (command === 'state') await send('perform', { durationSec: 0.1 });
    const next = await send('perform', { durationSec: 0.1 });
    await until(state => state.queueLength === 1);
    gate.resolve();
    await until(state => state.lastEvent?.requestId === next && state.lastEvent.event === 'done' && !state.queueLength);
    await page.locator('main > canvas').first().waitFor();
    assert.equal(await alert.count(), 0);
  });
}
