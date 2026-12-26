import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { WebSocket } from 'ws';
import { browserTest } from '../helpers/browser.mjs';

browserTest('Studio remembers the camera cap and mirror, restores privacy and permits retry after failed capture', async (_t, { page, origin }) => {
  await page.goto(origin + '/?character=langcore');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const cap = page.locator('[data-webcam-fps-cap]').getByRole('button', { name: '30 FPS' });
  const camera = page.locator('[data-camera-panel]');
  const privacy = button('Privacy');
  await cap.click();
  await button('Mirror').click();
  await privacy.click();
  await button('Turn Off').click();
  assert.equal(await privacy.getAttribute('aria-pressed'), 'false');
  await page.reload();
  assert.equal(await cap.getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Mirror').getAttribute('aria-pressed'), 'false');
  assert.equal(await privacy.getAttribute('aria-pressed'), 'true');

  await privacy.click();
  await button('Turn Off').click();
  await camera.click();
  await page.getByRole('alert').filter({ hasText: /camera/i }).first().waitFor();
  assert.equal(await privacy.getAttribute('aria-pressed'), 'true');
  assert.equal(await camera.getAttribute('aria-busy'), 'false');
  assert.equal(await camera.textContent(), 'Start Tracking');
  await button('Audio').click();
  await page.getByRole('status').filter({ hasText: /microphone/i }).first().waitFor();
  assert.equal(await button('Audio').getAttribute('aria-pressed'), 'false');
  assert.equal(await button('Audio').getAttribute('aria-busy'), 'false');
});

browserTest('Pet reports a failed camera handoff, returns to Follow and keeps independent modes', async (t, { page, origin }) => {
  const studio = new WebSocket(origin.replace('http:', 'ws:') + '/pet-ws?role=studio', { origin });
  t.after(() => studio.terminate());
  await once(studio, 'open');
  const updates = on(studio, 'message', { signal: t.signal });
  t.after(() => updates.return());

  async function handoff(trackingMode, webcamEnabled) {
    studio.send(JSON.stringify({
      type: 'state:sync',
      state: {
        characterId: 'langcore', activeExpressionId: 'default', partStates: {}, locale: 'en',
        trackingMode, webcamEnabled, audioLipSyncEnabled: !webcamEnabled,
      },
    }));
    for (;;) {
      const { value: [data] } = await updates.next();
      const msg = JSON.parse(data);
      if (msg.type === 'pet:telemetry' && msg.telemetry.error) return msg;
    }
  }

  // The bridge retains the initial handoff while the Pet page starts.
  const first = handoff('webcam', true);
  await page.goto(origin + '/?mode=pet&character=langcore');
  const failed = await first;
  assert.equal(failed.cameraEnded, true);
  assert.equal(failed.telemetry.active, false);
  assert.equal(failed.telemetry.faceDetected, false);
  await page.getByText('cursor', { exact: true }).waitFor({ state: 'attached' });

  const audio = await handoff('demo', false);
  assert.ok(!audio.cameraEnded);
  await page.getByText('demo', { exact: true }).waitFor({ state: 'attached' });

  const retry = await handoff('manual', true);
  assert.equal(retry.cameraEnded, true);
  assert.equal(retry.telemetry.active, false);
  await page.getByText('manual', { exact: true }).waitFor({ state: 'attached' });
});
