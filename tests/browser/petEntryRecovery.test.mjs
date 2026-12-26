import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';
import { launchPet } from '../helpers/petWindow.mjs';

browserTest('a Pet entry failure accepts clicks on recovery controls without taking over the desktop', async (t, { page, origin }) => {
  const { win, api, cursor, ignored } = await launchPet(t, { trayThrows: true });
  const bounds = win.getBounds();
  await page.setViewportSize({ width: bounds.width, height: bounds.height });
  const request = Promise.withResolvers();
  await page.route(/\/src\/PetApp\.tsx(?:\?|$)/, route => request.resolve(route), { times: 1 });
  await page.goto(origin + '/?mode=pet', { waitUntil: 'domcontentloaded' });
  const chunk = await request.promise;
  win.emit('ready-to-show');
  win.webContents.emit('did-navigate');

  // Forward the host's real preload events into the isolated Chrome page and
  // return click-through requests through the same preload to the main process.
  await page.exposeFunction('setHostPassthrough', api.setMousePassthrough);
  await page.evaluate(() => {
    const listeners = new Set();
    let applied;
    window.petAPI = {
      onCursorTick(callback) {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      setMousePassthrough(...args) { applied = window.setHostPassthrough(...args); },
    };
    window.forwardHostTick = tick => {
      for (const listener of listeners) listener(tick);
      return applied;
    };
  });
  async function move(x, y) {
    cursor.x = bounds.x + x;
    cursor.y = bounds.y + y;
    const tick = await new Promise(resolve => {
      const off = api.onCursorTick(event => {
        if (event.local.x !== x || event.local.y !== y) return;
        off();
        resolve(event);
      });
    });
    await page.evaluate(event => window.forwardHostTick(event), tick);
    return ignored.at(-1)[0];
  }

  await chunk.abort();
  const reload = page.getByRole('alert').getByRole('button', { name: 'Reload' });
  await reload.waitFor();
  const box = await reload.boundingBox();
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  assert.equal(await move(x, y), false, 'the host must allow a click on Reload');
  assert.equal(await move(1, 1), true, 'the surrounding desktop stays click-through');
  api.setClickThroughLocked(true);
  assert.equal(await move(x, y), true, 'the recovery page respects an explicit lock');
  api.setClickThroughLocked(false);
  assert.equal(await move(x, y), false);
  await Promise.all([page.waitForEvent('domcontentloaded'), reload.click()]);
  win.webContents.emit('did-navigate');
  await page.locator('canvas').waitFor({ state: 'attached' });
  assert.equal(ignored.at(-1)[0], true);
  assert.equal(await page.getByRole('alert').count(), 0);
});
