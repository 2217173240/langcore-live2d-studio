import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { browserTest } from '../helpers/browser.mjs';

const target = 'nukoruku';

function petSwitch(name, run) {
  const loading = Promise.withResolvers();
  const release = Promise.withResolvers();
  let held = true;
  browserTest(name, async (t, { page, origin, context }) => {
    if (!existsSync(new URL('../../public/characters/nukoruku/rig.json', import.meta.url))) {
      return t.skip('The single-character ZIP has no second rig');
    }
    t.after(() => release.resolve());
    const api = origin + '/api/agent/';
    await page.request.post(api + 'interrupt', { data: { resetState: true } });
    const stream = new EventEmitter();
    const events = [];
    page.on('websocket', socket => {
      if (new URL(socket.url()).pathname !== '/ws/agent-driver') return;
      socket.on('framesent', ({ payload }) => {
        const msg = JSON.parse(payload);
        if (msg.type !== 'event') return;
        events.push([msg.requestId, msg.event]);
        stream.emit('event');
      });
    });
    const received = async (id, event) => {
      const signal = AbortSignal.timeout(10_000);
      while (!events.some(([r, e]) => r === id && e === event)) {
        await once(stream, 'event', { signal });
      }
    };
    const send = async (action, requestId, data = {}) => {
      const res = await page.request.post(api + action, { data: { target: 'primary', requestId, ...data } });
      const delivery = await res.json();
      assert.equal(delivery.deliveredTo, 1, JSON.stringify(delivery));
    };
    await page.goto(origin + '/?mode=pet&character=langcore');
    await page.waitForFunction(() => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return false;
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(canvas, 0, 0, 32, 32);
      return ctx.getImageData(0, 0, 32, 32).data.some((v, i) => i % 4 === 3 && v > 0);
    });
    await page.waitForFunction(async () => {
      const status = await (await fetch('/api/agent/status')).json();
      return status.clients.some(c => c.primary && c.role === 'pet' && c.characterId === 'langcore');
    });
    const primary = async () => (await (await page.request.get(api + 'status')).json()).clients.find(c => c.primary);
    await run({ send, received, events, primary, loading: loading.promise, release: release.resolve, context, origin });
    const current = await primary();
    assert.equal(current.characterId, target);
    assert.equal(current.props.find(p => p.id === 'glasses').visible, false);
    assert.equal(current.props.find(p => p.id === 'bow_head_L').visible, true);
  }, { middleware(req, res, next) {
    if (!held || !req.url.startsWith('/characters/nukoruku/rig.json')) return next();
    held = false;
    loading.resolve();
    release.promise.then(code => {
      if (res.destroyed) return;
      if (code) res.writeHead(code).end();
      else next();
    });
  } });
}

petSwitch('Pet waits for the requested rig and a queued explicit retry recovers from a failed load',
  async ({ send, received, events, primary, loading, release }) => {
    await send('perform', 'failed', { characterId: target, props: { bow_head_L: false } });
    await loading;
    await send('perform', 'retry', { characterId: target, props: { glasses: false }, durationSec: 0.15 });
    await received('retry', 'queued');
    assert.equal((await primary()).characterId, 'langcore');
    release(503);
    await received('failed', 'error');
    await received('retry', 'done');
    assert.deepEqual(events.filter(([id]) => id === 'failed'), [['failed', 'error']]);
  });

petSwitch('an interrupted Pet clip cannot overwrite a pending state selection or its props',
  async ({ send, received, loading, release }) => {
    await send('state', 'base', { characterId: target, props: { glasses: false } });
    await loading;
    await send('perform', 'cancel', { expression: 'happy', props: { bow_head_L: false } });
    await send('interrupt', 'stop');
    await received('cancel', 'interrupted');
    await send('perform', 'next', { durationSec: 0.15 });
    release();
    await received('next', 'done');
  });

petSwitch('a browser Pet performance leaves the independent Studio character and its undo intact',
  async ({ send, received, loading, release, context, origin }) => {
    const studio = await context.newPage();
    await studio.goto(origin + '/?mode=manual&char=langcore');
    await studio.getByTestId('outfit-accessories-toggle').waitFor();
    const status = async () => (await studio.request.get(origin + '/api/pet/status')).json();
    const before = await status();
    assert.equal(before.open, false);
    await send('perform', 'pet-only', { target: 'pet', characterId: target, props: { glasses: false }, durationSec: 0.3 });
    await loading;
    const vowel = studio.getByRole('button', { name: 'A', exact: true });
    await vowel.click();
    release();
    await received('pet-only', 'done');
    assert.equal((await status()).characterId, before.characterId);
    assert.ok(await studio.getByRole('button', { name: /Switch Character · LangCore/ }).isVisible());
    assert.equal(await vowel.getAttribute('aria-pressed'), 'true');
    assert.ok(await studio.getByRole('button', { name: 'Undo', exact: true }).isEnabled());
  });
