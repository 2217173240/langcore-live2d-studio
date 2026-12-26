import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

async function material(panel) {
  return panel.evaluate(element => {
    const css = getComputedStyle(element);
    const canvas = new OffscreenCanvas(1, 1).getContext('2d');
    canvas.fillStyle = css.backgroundColor;
    canvas.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data;
    return { filter: css.backdropFilter, alpha, brightness: (red + green + blue) / 3 };
  });
}

async function frosted(panel, cap) {
  const state = await material(panel);
  const radius = Number(state.filter.match(/blur\(([\d.]+)px\)/)?.[1]);
  assert.ok(radius > 0 && radius <= cap, panel + ' has filter ' + state.filter);
  assert.ok(state.alpha > 0 && state.alpha < 255, String(panel));
  return state;
}

async function solid(panel, rest) {
  const state = await material(panel);
  assert.equal(state.filter, 'none', String(panel));
  assert.ok(state.alpha > rest.alpha, String(panel));
  assert.equal(state.brightness > 128, rest.brightness > 128, String(panel));
}

browserTest('dense Studio panels suspend blur during a drag and restore it on release', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  const inspector = page.locator('[data-tour=inspector]');
  const dock = page.locator('[data-tour=dock] section').filter({ has: page.getByRole('slider') });
  const slider = inspector.locator('[data-parameter=ParamAngleX] input');
  await slider.hover();
  const rest = await frosted(inspector, 8);
  await page.mouse.down();
  await solid(inspector, rest);
  await frosted(dock, 8);
  await page.mouse.up();
  assert.deepEqual(await material(inspector), rest);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-tour=tabs]').getByRole('button', { name: 'Params' }).click();
  await frosted(page.locator('section').filter({ has: page.locator('[data-parameter=ParamAngleX]') }), 8);
});

browserTest('reduced transparency replaces glass with denser surfaces in both themes', async (_, { page, origin, context }) => {
  await page.goto(origin + '/?mode=manual');
  const cdp = await context.newCDPSession(page);
  const panels = [
    [page.locator('[data-tour=header]'), 12],
    [page.locator('[data-tour=inspector]'), 8],
    [page.locator('section[data-tour=workshop]'), 16],
  ];
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') {
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('button', { name: 'Toggle theme' }).click();
      await page.keyboard.press('Escape');
    }
    await page.locator('[data-tour=workshop] button').click();
    const rest = await Promise.all(panels.map(([panel, cap]) => frosted(panel, cap)));
    for (const state of rest) assert.equal(state.brightness > 128, theme === 'light');
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
    });
    for (const [i, [panel]] of panels.entries()) await solid(panel, rest[i]);
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    await page.keyboard.press('Escape');
  }
});
