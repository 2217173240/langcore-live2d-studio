import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { browserTest } from '../helpers/browser.mjs';

const selection = { characterId: 'nukoruku', props: { glasses: false } };

function duringSwitch(name, run) {
  const gate = Promise.withResolvers();
  const loading = Promise.withResolvers();
  browserTest(name, async (t, { page, origin }) => {
    if (!existsSync(new URL('../../public/characters/nukoruku/rig.json', import.meta.url))) {
      return t.skip('The single-character source ZIP omits Nukoruku');
    }
    t.after(() => gate.resolve());
    const api = origin + '/api/agent/';
    await page.request.post(api + 'interrupt', { data: { resetState: true } });
    const events = [];
    page.on('websocket', socket => {
      if (new URL(socket.url()).pathname !== '/ws/agent-driver') return;
      socket.on('framesent', ({ payload }) => {
        const { type, requestId, event } = JSON.parse(payload);
        if (type === 'event') events.push([requestId, event]);
      });
    });
    const send = async (action, requestId, data) => {
      const reply = await (await page.request.post(api + action, { data: { requestId, ...data } })).json();
      assert.equal(reply.deliveredTo, 1);
    };
    const until = async check => {
      const end = Date.now() + 15_000;
      while (Date.now() < end) {
        if (check()) return;
        await delay(60);
      }
      assert.fail(JSON.stringify(events));
    };
    const received = (id, kind) => until(() => events.some(([request, event]) => request === id && event === kind));
    await page.goto(origin + '/?mode=manual&char=langcore');
    await page.getByTestId('outfit-accessories-toggle').waitFor();
    await until(() => events.some(([, event]) => event === 'state'));
    await run({ send, received, loading: loading.promise, release: gate.resolve });
    await page.getByRole('button', { name: /Switch Character · Nukoruku/ }).waitFor();
    await page.keyboard.press('Control+k');
    const menu = page.getByRole('dialog').getByRole('combobox');
    await menu.fill('Export look');
    const [file] = await Promise.all([page.waitForEvent('download'), menu.press('Enter')]);
    const { preset } = JSON.parse(await readFile(await file.path(), 'utf8'));
    assert.equal(preset.activeExpressionId, 'default');
    assert.equal(preset.partStates.glasses.visible, false);
    assert.equal(preset.partStates.bow_head_L.visible, true);
  }, { middleware(req, res, next) {
    if (!req.url.startsWith('/characters/nukoruku/rig.json')) return next();
    loading.resolve();
    gate.promise.then(() => { if (!res.destroyed) next(); });
  } });
}

duringSwitch('a same-character interruption and state update preserve the replacement and its queue', async ({ send, received, loading, release }) => {
  await send('perform', 'old', { characterId: 'nukoruku', expression: 'happy', props: { bow_head_L: false } });
  await loading;
  await send('perform', 'new', { ...selection, mode: 'interrupt', speech: { text: 'Hello' } });
  await received('old', 'interrupted');
  await send('state', 'refresh', { characterId: 'nukoruku', state: 'idle' });
  await received('refresh', 'state');
  await send('perform', 'tail', { durationSec: 0.1 });
  await received('tail', 'queued');
  release();
  await received('new', 'done');
  await received('tail', 'done');
});

duringSwitch('a stopped clip leaves the preceding state selection and its props intact', async ({ send, received, loading, release }) => {
  await send('state', 'base', selection);
  await loading;
  await send('perform', 'clip', { expression: 'happy', props: { bow_head_L: false } });
  await send('interrupt', 'stop', {});
  await received('clip', 'interrupted');
  release();
});
