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
  const pcm = Buffer.alloc(3 * rate * 2);
  for (let frame = 0; frame < rate * 1.5; frame++) {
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
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const status = async () => (await fetch('/api/agent/status')).json();
    const waitFor = async check => {
      const deadline = performance.now() + 8000;
      while (!check(await status())) {
        if (performance.now() >= deadline) throw new Error('Timed out during pet audio playback');
        await wait(20);
      }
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
        }),
      });
      if (!response.ok) throw new Error(await response.text());
      await waitFor(s => s.activeRequestId === 'voice');
      const pose = createDefaultParams();
      const resume = () => {
        engine.setFrameLoopSuspended(false);
        engine.sample(pose, 0.001);
        engine.setFrameLoopSuspended(true);
        return pose.ParamMouthOpenY;
      };
      await wait(450);
      const audible = resume();
      await wait(1550);
      const silent = resume();
      const active = (await status()).activeRequestId;
      await waitFor(s => s.activeRequestId === null);
      return { audible, silent, active, finished: (await status()).lastEvent?.event };
    } finally {
      engine.dispose();
    }
  }, pcm16ToWav(pcm, rate).toString('base64'));
  assert.ok(result.audible > 0.8, JSON.stringify(result));
  assert.ok(result.silent < 0.1, JSON.stringify(result));
  assert.equal(result.active, 'voice');
  assert.equal(result.finished, 'done');
});
