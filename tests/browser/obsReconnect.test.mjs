import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { WebSocket } from 'ws';
import { browserTest } from '../helpers/browser.mjs';

browserTest('OBS reconnect delivers one current snapshot before the new live pose', async (t, { page, origin, httpServer }) => {
  let studio;
  const trackStudio = (request, socket) => {
    const url = new URL(request.url, origin);
    if (url.pathname === '/ws/obs-mirror' && url.searchParams.get('role') === 'studio') studio = socket;
  };
  httpServer.on('upgrade', trackStudio);
  t.after(() => httpServer.off('upgrade', trackStudio));

  const obs = new WebSocket(origin.replace('http:', 'ws:') + '/ws/obs-mirror?role=obs');
  t.after(() => obs.terminate());
  const messages = on(obs, 'message', { signal: t.signal });
  await once(obs, 'open', { signal: t.signal });
  async function receive(predicate) {
    for (;;) {
      const { value } = await messages.next();
      const msg = JSON.parse(value[0].toString());
      if (predicate(msg)) return msg;
    }
  }

  await page.goto(origin + '/?mode=manual', { waitUntil: 'domcontentloaded' });
  await receive(msg => msg.type === 'state:sync' && Object.keys(msg.state.partStates ?? {}).length);
  await page.locator('[data-expr-id="sleepy"]').click();
  await receive(msg => msg.type === 'state:sync' && msg.state.activeExpressionId === 'sleepy');
  await receive(msg => msg.type === 'frame:params');
  studio.destroy();
  await receive(msg => msg.type === 'studio:connection' && !msg.connected);
  await page.keyboard.press('1');
  await page.locator('[data-expr-id="default"][aria-pressed=true]').waitFor();
  await receive(msg => msg.type === 'studio:connection' && msg.connected);

  const snapshots = [];
  for (let frames = 0; frames < 3;) {
    const msg = await receive(() => true);
    if (msg.type === 'state:sync') snapshots.push(msg.state.activeExpressionId);
    if (msg.type === 'frame:params') {
      assert.deepEqual(snapshots, ['default']);
      frames++;
    }
  }
});

// Compare the two guest silhouettes on the same frame. Their head-to-torso offsets
// move in opposite directions under mirroring, regardless of stage position.
async function expectGuestTilt(page, direction, oppositeLead = false) {
  await page.waitForFunction(({ direction, oppositeLead }) => {
    const guests = document.querySelectorAll('main canvas[data-stage-guest]');
    if (guests.length !== 2) return false;
    const tilt = canvas => {
      if (!canvas.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return NaN;
      const ctx = new OffscreenCanvas(240, 160).getContext('2d');
      ctx.drawImage(canvas, 0, 0, 240, 160);
      const pixels = ctx.getImageData(0, 0, 240, 160).data;
      function center(start, end) {
        let x = 0, weight = 0;
        for (let i = start * 240; i < end * 240; i++) {
          const alpha = pixels[4 * i + 3];
          x += (i % 240) * alpha;
          weight += alpha;
        }
        return x / weight / 240;
      }
      return center(0, 80) - center(110, 160);
    };
    const first = tilt(guests[0]), second = tilt(guests[1]);
    if (!(direction * (first - second) > 0.01)) return false;
    if (!oppositeLead) return true;
    const lead = tilt(document.querySelector('main > canvas:not([data-stage-guest])'));
    // The lead must match the second guest. A neutral pose falls between the two.
    return direction * (first - lead) > 0.01 && Math.abs(lead - second) < Math.abs(first - second) / 3;
  }, { direction, oppositeLead });
}

browserTest('OBS restores mirrored guest holds even when Studio drawing is paused', async (_, { page, context, origin }) => {
  const cast = '_~0~0~0.92~l,langcore~-0.60~0~0.92~l,langcore~0.60~0~0.92~lm';
  await page.setViewportSize({ width: 1026, height: 684 });
  await page.goto(origin + '/?mode=manual&char=langcore&cast=' + cast, { waitUntil: 'domcontentloaded' });
  const angle = page.locator('[data-parameter="ParamAngleZ"] input');
  await angle.press('End');
  await expectGuestTilt(page, 1);
  const panel = page.locator('[data-stage-cast-toggle]').first();
  const holdGuests = async () => {
    await panel.press('Enter');
    await page.locator('[data-stage-actor="main"]').getByRole('button', { name: 'Control only this one' }).press('Enter');
    await page.keyboard.press('Escape');
  };
  await holdGuests();
  await angle.press('Home');
  await expectGuestTilt(page, 1);
  await page.getByRole('button', { name: 'Pause Studio drawing', exact: true }).press('Enter');

  const obs = await context.newPage();
  await obs.setViewportSize({ width: 480, height: 320 });
  const held = Promise.withResolvers();
  const offline = Promise.withResolvers();
  obs.on('websocket', socket => {
    if (new URL(socket.url()).pathname !== '/ws/obs-mirror') return;
    socket.on('framereceived', ({ payload }) => {
      const message = JSON.parse(payload);
      if (message.type === 'state:sync' && !message.state.stageCast.main.linked) held.resolve();
      if (message.type === 'studio:connection' && !message.connected) offline.resolve();
    });
  });
  await obs.goto(origin + '/?obs=1&char=langcore', { waitUntil: 'domcontentloaded' });
  await expectGuestTilt(obs, 1, true);
  await panel.press('Enter');
  await page.getByRole('button', { name: 'Control all together' }).press('Enter');
  await page.keyboard.press('Escape');
  await expectGuestTilt(obs, -1);
  // Only OBS drew the opposite tilt. It must hold while the lead changes direction again.
  await expectGuestTilt(page, 1);
  await holdGuests();
  await angle.press('End');
  await expectGuestTilt(obs, -1, true);

  // Once Studio closes, the next local draw must keep the lead's explicit hold.
  await panel.press('Enter');
  await page.locator('[data-stage-actor="main"]').getByRole('button', { name: 'Linked to controls' }).press('Enter');
  await held.promise;
  await page.close();
  await offline.promise;
  // A proportional resize forces a fresh offline drawing, excluding a stale live canvas.
  const widths = await obs.locator('main > canvas').evaluateAll(canvases => canvases.map(c => c.width));
  assert.equal(widths.length, 3);
  await obs.setViewportSize({ width: 510, height: 340 });
  await obs.waitForFunction(previous => {
    const canvases = document.querySelectorAll('main > canvas');
    return canvases.length === previous.length && [...canvases].every((c, i) => c.width > previous[i]);
  }, widths);
  await expectGuestTilt(obs, -1, true);
});
