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
