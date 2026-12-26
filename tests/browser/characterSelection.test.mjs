import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('closing the character picker returns keyboard focus to Switch Character', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  const trigger = page.getByRole('button', { name: /^Switch Character ·/ });
  await trigger.press('Enter');
  const picker = page.getByRole('dialog', { name: 'Switch Character' });
  await picker.waitFor();
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate(button => button === document.activeElement));
});

browserTest('aborting an in-flight texture load or a cached switch leaves the installed rig ready', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const installed = await page.evaluate(async () => {
    const { Live2DWebGLRenderer, parseRigManifest } = await import('/node_modules/banana-live2d-player/dist/index.js');
    const { DEFAULT_CHARACTER_ID, findCharacterPack } = await import('/src/characters/registry.ts');
    const { isRendererManifestActive } = await import('/src/stage/guestRuntime.ts');
    const pack = findCharacterPack(DEFAULT_CHARACTER_ID);
    const rig = await (await fetch(pack.rigUrl)).json();
    const first = parseRigManifest(rig, pack.id);
    const next = parseRigManifest(rig, 'gh:Studio/a:' + pack.id);
    const renderer = new Live2DWebGLRenderer(document.createElement('canvas'));
    const current = () => [first, next].findIndex(manifest => isRendererManifestActive(renderer, manifest));
    try {
      await renderer.loadRig(first, pack.render);
      const controller = new AbortController();
      const pending = renderer.loadRig(next, pack.render, controller.signal);
      controller.abort();
      await pending;
      const afterAbort = current();
      await renderer.loadRig(next, pack.render);
      const afterRetry = current();
      await renderer.loadRig(first, pack.render, controller.signal);
      const afterCancelledReturn = current();
      await renderer.loadRig(first, pack.render);
      return [afterAbort, afterRetry, afterCancelledReturn, current()];
    } finally {
      renderer.dispose({ releaseContext: true });
    }
  });
  assert.deepEqual(installed, [0, 1, 1, 0]);
});

browserTest('the first rig can be retried after an outage and produces a snapshot without a previous character', async (_, { page, origin }) => {
  const rig = '**/model/rig.json*';
  await page.route(rig, route => route.abort());
  await page.goto(origin + '/');
  const error = page.getByRole('alert');
  await error.getByText(/Failed to load model/).waitFor();
  assert.equal(await error.getByRole('button', { name: /Back to/ }).count(), 0);
  await page.unroute(rig);
  await Promise.all([
    page.waitForResponse(response => response.url().includes('/model/rig.json') && response.ok()),
    error.getByRole('button', { name: 'Retry' }).click(),
  ]);
  await page.getByText('Loading model...').waitFor({ state: 'hidden' });
  await error.waitFor({ state: 'hidden' });
  const [snapshot] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Snap', exact: true }).click(),
  ]);
  assert.equal(await snapshot.failure(), null);
  assert.match(snapshot.suggestedFilename(), /^langcore-.*\.png$/);
});
