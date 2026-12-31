import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('real Studio PCM preserves native 48k duration and mouth clock', async (t, { page, origin }) => {
  if (process.env.LC_PCM_COMPACT === '1') await page.setViewportSize({ width: 320, height: 240 });
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.locator('canvas').first().waitFor();
  await page.mouse.click(4, 4);
  await page.evaluate(async () => {
    const { AgentDriverEngine } = await import('/src/engine/agentDriver.ts');
    const { createPcmPlayout } = await import('/scripts/experiments/pcm-playout.mjs');
    const { decodePcm16LeBytes } = await import('/scripts/experiments/provider-audio.mjs');
    const original = AgentDriverEngine.prototype.sample;
    window.sampleCount = 0;
    AgentDriverEngine.prototype.sample = function (working, dt) {
      window.actual = this;
      const result = original.call(this, working, dt);
      window.mouth = working.ParamMouthOpenY;
      window.sampleCount++;
      // Observe both values on the actual render frame. A subsequent DevTools
      // poll can land after this entire 200ms buffer has already drained.
      if (window.fixture && !window.playingFrame && window.mouth > 0.05) {
        const output = window.fixture.player.observe();
        if (output.rms > 0.05) window.playingFrame = { ...output, mouth: window.mouth };
      }
      return result;
    };
    window.openFixture = async () => {
      const player = window.actual.attachDevPcmSource((ctx, ownsOutput) =>
        createPcmPlayout(ctx, ownsOutput, { sampleRate: 48000 }));
      await player.resume();
      const bytes = new Uint8Array(9600 * 2); // 200ms native
      const data = new DataView(bytes.buffer);
      for (let i = 0; i < bytes.length / 2; i++) data.setInt16(i * 2, Math.round(14000 * Math.sin(2 * Math.PI * 240 * i / 48000)), true);
      const samples = decodePcm16LeBytes(bytes);
      if (!player.begin(1)) throw Error('No owner');
      const block = player.append(1, 0, samples);
      if (!block || !player.end(1)) throw Error('PCM rejected');
      window.fixture = { player, block };
    };
  });
  await page.waitForFunction(() => window.actual && window.sampleCount >= 12);
  await page.evaluate(() => window.openFixture());
  const block = await page.evaluate(() => window.fixture.block);
  assert.ok(Math.abs(block.end - block.start - 0.2) < 1e-9);
  assert.equal(await page.evaluate(() => window.fixture.player.sampleRate), 48000);
  await page.waitForFunction(() => window.playingFrame);
  const playing = await page.evaluate(() => window.playingFrame);
  assert.ok(playing.rms > 0.05 && playing.mouth > 0.05);
  assert.equal(playing.activeGeneration, 1);
  await page.waitForFunction(() => window.fixture.player.observe().terminal?.kind === 'drained' &&
    window.fixture.player.observe().rms < 0.001 && window.mouth < 0.001);
  const drained = await page.evaluate(() => ({ ...window.fixture.player.observe(), mouth: window.mouth }));
  // Actual node-ended time is callback-observed, not an estimate of device playback.
  assert.ok(drained.terminal.at >= block.end && drained.terminal.at - block.end < 0.2);
  console.log('48k native clock', JSON.stringify({block, playing, drained}));
});
