import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('stopping a showcase clears the last face overlay without another tracking frame', async (t, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.waitForFunction(() => typeof window.__studioDemo?.setMockTracking === 'function');
  await page.evaluate(async () => {
    const { portraitLandmarks } = await import('/tests/helpers/portraitLandmarks.mjs');
    window.__studioDemo.setMockTracking({ enabled: true, landmarks: await portraitLandmarks() });
  });
  const overlay = await page.locator('video + canvas').elementHandle();
  const expectPaint = painted => page.waitForFunction(({ canvas, painted }) => {
    const rgba = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    return rgba.some((value, index) => index % 4 === 3 && value > 0) === painted;
  }, { canvas: overlay, painted });
  await expectPaint(true);
  await page.evaluate(() => window.__studioDemo.setMockTracking(null));
  await expectPaint(false);
});

browserTest('skipped animation frames accrue time and stopping also retires the OBS worker', async (t, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    const { createLoopScheduler } = await import('/src/hooks/renderLoopCore.ts');
    const { createBackgroundTicker } = await import('/src/bridge/obsBridgeClient.ts');
    const ticks = [];
    const frames = [];
    const firstBackground = Promise.withResolvers();
    let ticker;
    let backgroundFrames = 0;
    const loop = createLoopScheduler({
      targetWindow: window,
      shouldSkipFrame(now, background) {
        if (background) return false;
        ticks.push(now);
        // Also hold one frame long enough to exercise recovery from a tab hitch.
        return ticks.length % 2 === 0 || (ticks.length > 3 && now - ticks[2] < 80);
      },
      setupBackground(step) {
        ticker = createBackgroundTicker(step);
        return ticker.dispose;
      },
      onFrame(now, dt, background) {
        if (background) {
          backgroundFrames++;
          firstBackground.resolve();
          return;
        }
        frames.push({ now, dt });
        if (frames.length === 5) ticker.start();
      },
    });
    loop.start();
    await firstBackground.promise;
    loop.stop();
    const stoppedAt = frames.length;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return { ticks, frames, stoppedAt, backgroundFrames, tickerRunning: ticker.isRunning() };
  });
  assert.equal(result.backgroundFrames, 1);
  assert.equal(result.tickerRunning, false);
  assert.equal(result.frames.length, result.stoppedAt);
  assert.ok(result.frames.length >= 5);
  assert.deepEqual(result.frames.slice(0, 2).map(frame => frame.now), [result.ticks[0], result.ticks[2]]);
  assert.ok(result.frames[2].now - result.frames[1].now >= 80);
  assert.equal(result.frames[2].dt, 0.05);
  // The first timestamp can precede performance.now() at startup. Compare settled frames.
  for (let i = 2; i < result.frames.length; i++) {
    const elapsed = (result.frames[i].now - result.frames[i - 1].now) / 1000;
    assert.ok(Math.abs(result.frames[i].dt - Math.min(elapsed, 0.05)) < 1e-6);
  }
});

browserTest('render cleanup tolerates a target window that has become inaccessible', async (t, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    const { createLoopScheduler } = await import('/src/hooks/renderLoopCore.ts');
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const targetWindow = frame.contentWindow;
    let painted = 0;
    const loop = createLoopScheduler({ targetWindow, onFrame: () => { painted++; } });
    loop.start();
    await new Promise(resolve => targetWindow.requestAnimationFrame(resolve));
    // A sandboxed navigation revokes access to the original window's animation APIs.
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
    frame.setAttribute('sandbox', '');
    frame.srcdoc = '<!doctype html>';
    await loaded;
    const inaccessible = frame.contentDocument === null;
    loop.stop();
    frame.remove();
    return { inaccessible, painted };
  });
  assert.equal(result.inaccessible, true);
  assert.ok(result.painted > 0);
});
