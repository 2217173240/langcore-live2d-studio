import assert from 'node:assert/strict';
import { devices } from 'playwright-core';
import { browserTest } from '../helpers/browser.mjs';

async function openPhone({ page, context, origin }, userAgent) {
  await page.setViewportSize({ width: 390, height: 844 });
  const client = await context.newCDPSession(page);
  if (userAgent) await client.send('Emulation.setUserAgentOverride', { userAgent });
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await page.goto(origin + '/');
  await page.getByRole('button', { name: 'Tour the studio' }).waitFor();
  // CDP expects epoch seconds. Keep the finger cadence independent of GPU and command latency.
  let timeMs = Date.now();
  const touch = (type, ...points) => {
    timeMs += 75;
    return client.send('Input.dispatchTouchEvent', {
      type, timestamp: timeMs / 1000, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
  };
  const tap = async (point, { pauseMs = 0, holdMs = 0 } = {}) => {
    timeMs += pauseMs;
    await touch('touchStart', point);
    timeMs += holdMs;
    await touch('touchEnd');
  };
  return { touch, tap };
}

// Read the same framing a recipient would get when opening the shared scene.
async function shareView(page) {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const params = new URL(await page.locator('dialog textarea[readonly]').inputValue()).searchParams;
  await page.keyboard.press('Escape');
  return { zoom: Number(params.get('zoom')), x: Number(params.get('panX')), y: Number(params.get('panY')) };
}

async function pinchStage(app) {
  const { page } = app;
  const { touch, tap } = await openPhone(app);
  const home = await shareView(page);
  await touch('touchStart', [115, 422], [275, 422]);
  await touch('touchMove', [95, 400], [335, 400]);
  await touch('touchEnd');
  const pinched = await shareView(page);
  assert.ok(pinched.zoom > home.zoom && pinched.x > home.x);
  return { home, pinched, touch, tap };
}

browserTest('only two completed taps recenter a pinched view, even after cancellation or a drag', async (_, app) => {
  const { page } = app;
  const { home, pinched, touch, tap } = await pinchStage(app);
  await touch('touchStart', [90, 365]);
  await touch('touchCancel');
  await tap([90, 365]);
  assert.deepEqual(await shareView(page), pinched);

  await page.getByRole('button', { name: 'Manual', exact: true }).click();
  await tap([180, 320]);
  await touch('touchStart', [180, 320]);
  await touch('touchMove', [220, 320]);
  await touch('touchEnd');
  const dragged = await shareView(page);
  assert.equal(dragged.zoom, pinched.zoom);
  assert.ok(dragged.x > pinched.x);
  await tap([180, 400]);
  await tap([192, 400]);
  assert.deepEqual(await shareView(page), home);
});

browserTest('spaced taps and a held second touch keep the view, while a mouse double-click resets it', async (_, app) => {
  const { page } = app;
  const { home, pinched, tap } = await pinchStage(app);
  await tap([100, 400]);
  await tap([100, 400], { pauseMs: 1200 });
  await tap([260, 400]);
  await tap([260, 400], { holdMs: 350 });
  assert.deepEqual(await shareView(page), pinched);
  await page.mouse.dblclick(180, 400);
  assert.deepEqual(await shareView(page), home);
});

browserTest('opposite one- and two-finger pans cancel on a stage extending behind Safari bars', async (_, app) => {
  const { page } = app;
  const { touch } = await openPhone(app, devices['iPhone 15'].userAgent);
  await page.getByRole('button', { name: 'Manual', exact: true }).click();
  const home = await shareView(page);
  await touch('touchStart', [180, 420]);
  await touch('touchMove', [180, 340]);
  await touch('touchEnd');
  assert.ok((await shareView(page)).y > home.y);
  await touch('touchStart', [130, 340], [230, 340]);
  await touch('touchMove', [130, 420], [230, 420]);
  await touch('touchEnd');
  assert.deepEqual(await shareView(page), home);
});

browserTest('a finger on the mobile panel cannot pinch the stage or borrow a swipe from it', async (_, app) => {
  const { page } = app;
  const { touch } = await openPhone(app);
  await page.setViewportSize({ width: 844, height: 280 });
  const home = await shareView(page);
  await page.getByRole('button', { name: /^Emotes/ }).click();
  const panel = page.getByRole('region', { name: 'Control panel' });
  const headerPoint = async () => {
    const title = panel.getByRole('heading');
    await title.click({ trial: true });
    const { x, y, width, height } = await title.boundingBox();
    return [x + width / 2, y + height / 2];
  };
  const heading = await headerPoint();
  await touch('touchStart', heading);
  await touch('touchStart', heading, [120, 130]);
  await touch('touchMove', heading, [160, 130]);
  await touch('touchEnd');
  assert.deepEqual(await shareView(page), home);

  await page.setViewportSize({ width: 390, height: 844 });
  const [x, y] = await headerPoint();
  await touch('touchStart', [160, 200]);
  await touch('touchStart', [160, 200], [x, y]);
  await touch('touchEnd');
  assert.ok(await panel.isVisible(), 'a stationary touch on the title should keep the panel open');
  await touch('touchStart', [x, y]);
  await touch('touchMove', [x, y + 80]);
  await touch('touchEnd');
  await panel.waitFor({ state: 'hidden' });
});
