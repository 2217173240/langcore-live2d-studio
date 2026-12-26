import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { pcm16ToWav } from '../../scripts/agent-gemini-live.mjs';
import { browserTest } from '../helpers/browser.mjs';

browserTest('the main and guest canvases resize together on every frame of a proportional resize', async (_, { page, origin }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await page.goto(origin + '/?mode=manual&char=langcore&cast=_~-0.25~0~0.8~l,langcore~0.25~0~0.8~l');
  await page.waitForFunction(() => {
    const canvases = [...document.querySelectorAll('main > canvas')];
    return canvases.length === 2 && canvases.every(el => el.width === 900 && el.height === 600);
  });
  await page.evaluate(() => {
    const canvases = [...document.querySelectorAll('main > canvas')];
    window.resizedFrames = [];
    function measure() {
      const sizes = canvases.map(el => [el.width, el.height]);
      window.resizedFrames.push(sizes);
      if (!sizes.every(([w, h]) => w === 750 && h === 500)) requestAnimationFrame(measure);
    }
    measure();
  });
  await page.setViewportSize({ width: 750, height: 500 });
  await page.waitForFunction(() => window.resizedFrames.at(-1).every(([w, h]) => w === 750 && h === 500));
  const frames = await page.evaluate(() => window.resizedFrames);
  for (const [guest, main] of frames) assert.deepEqual(main, guest);
});

browserTest('moving onto opaque pet pixels and off again updates the resize grip even if movement stops', async (_, { page, origin }) => {
  await page.setViewportSize({ width: 340, height: 460 });
  await page.goto(origin + '/?mode=pet&character=langcore');
  const canvas = page.locator('canvas');
  await canvas.waitFor();
  const gripAvailable = () =>
    getComputedStyle(document.elementFromPoint(innerWidth - 15, innerHeight - 15)).cursor === 'nwse-resize';
  // The canvas is mounted before its textures have been decoded.
  const deadline = Date.now() + 20_000;
  let x, y;
  do {
    const { data, width, height } = PNG.sync.read(await page.screenshot({ omitBackground: true }));
    x = Math.floor(width / 2);
    y = Math.floor(height / 2);
    while (y > 0 && data[(y * width + x) * 4 + 3] < 240) y--;
  } while (y === 0 && Date.now() < deadline);
  assert.ok(y > 0, 'a solid part of the pet must be visible');
  assert.equal(await page.evaluate(gripAvailable), false);
  await canvas.evaluate((el, [x, y]) => {
    for (const [clientX, clientY] of [[1, 1], [x, y]]) {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX, clientY }));
    }
  }, [x, y]);
  await page.waitForFunction(gripAvailable);
  await page.mouse.move(1, 1);
  await page.waitForFunction(() =>
    getComputedStyle(document.elementFromPoint(innerWidth - 15, innerHeight - 15)).cursor !== 'nwse-resize');
});

browserTest('hidden playback follows decoded audio and resumes with the current mouth opening', async (_, { page, origin }) => {
  const rate = 24000;
  // Three 800 ms regions, with a tone only in the middle.
  const pcm = Buffer.alloc(2.4 * rate * 2);
  for (let frame = 0.8 * rate; frame < 1.6 * rate; frame++) {
    pcm.writeInt16LE(Math.round(15000 * Math.sin(2 * Math.PI * 240 * frame / rate)), frame * 2);
  }
  await page.goto(origin + '/__blank');
  await page.mouse.click(10, 10);
  const result = await page.evaluate(async audioBase64 => {
    const { AgentDriverEngine } = await import('/src/engine/agentDriver.ts');
    const { createDefaultParams } = await import('/src/types/live2d.ts');
    const engine = new AgentDriverEngine({
      role: 'pet',
      getCapabilities: () => ({
        role: 'pet', characterId: 'langcore', availableCharacters: ['langcore'],
        expressions: [], props: [], canRecord: false,
      }),
    });
    const status = async () => (await fetch('/api/agent/status')).json();
    const waitFor = async check => {
      const deadline = performance.now() + 8000;
      while (performance.now() < deadline) {
        const state = await status();
        if (check(state)) return state;
        await new Promise(requestAnimationFrame);
      }
      throw new Error('Timed out during pet audio playback');
    };
    try {
      engine.setFrameLoopSuspended(true);
      engine.connect();
      await waitFor(s => s.clients.some(c => c.role === 'pet' && c.characterId === 'langcore'));
      const response = await fetch('/api/agent/perform', {
        method: 'POST',
        body: JSON.stringify({
          requestId: 'voice', target: 'pet', durationSec: 0.25,
          speech: { audioBase64, audioMime: 'audio/wav' },
          // A linear head turn exposes the player's media time in the sampled pose.
          keyframes: [
            { t: 0, params: { ParamAngleX: 0 } },
            { t: 2.4, ease: 'linear', params: { ParamAngleX: 24 } },
          ],
        }),
      });
      if (!response.ok) throw new Error(await response.text());
      await waitFor(s => s.activeRequestId === 'voice' && s.lastEvent?.event === 'started');
      const pose = createDefaultParams();
      const samples = [];
      const deadline = performance.now() + 8000;
      while (engine.isActive() && samples.length < 3 && performance.now() < deadline) {
        await new Promise(requestAnimationFrame);
        engine.setFrameLoopSuspended(false);
        engine.sample(pose, 0.001);
        engine.setFrameLoopSuspended(true);
        const time = pose.ParamAngleX / 10;
        // Record the first resumed frame inside each region, away from audio buffer boundaries.
        const offset = time - samples.length * 0.8;
        if (offset > 0.6) break;
        if (offset >= 0.2) {
          samples.push({ time, open: pose.ParamMouthOpenY, active: (await status()).activeRequestId });
        }
      }
      const finished = await waitFor(s => s.activeRequestId === null);
      return { samples, finished: finished.lastEvent };
    } finally {
      engine.dispose();
    }
  }, pcm16ToWav(pcm, rate).toString('base64'));
  const detail = JSON.stringify(result);
  assert.deepEqual(result.samples.map(sample => sample.active), ['voice', 'voice', 'voice'], detail);
  const [before, tone, after] = result.samples;
  assert.ok(before.open < 0.1 && tone.open > 0.8 && after.open < 0.1, detail);
  assert.equal(result.finished.requestId, 'voice');
  assert.equal(result.finished.event, 'done');
});
