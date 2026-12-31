import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { browserTest } from '../helpers/browser.mjs';

browserTest('both toolbars keep the character picker and community links without a separate brand label', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) await page.locator('[data-tour=tabs]').waitFor();
    const header = page.getByRole('banner');
    const picker = header.getByRole('button', { name: 'Switch Character · LangCore' });
    await picker.waitFor();
    const portrait = picker.locator('img');
    await portrait.evaluate(img => img.decode());
    const labels = await header.getByText('LangCore', { exact: true }).allTextContents();
    assert.deepEqual(labels, ['LangCore']);
    await header.getByRole('button', { name: 'More', exact: true }).click();
    const tools = page.getByRole('dialog', { name: 'More' });
    await tools.waitFor();
    const hosts = await tools.getByRole('link').evaluateAll(links => links.map(a => a.hostname));
    for (const host of ['qm.qq.com', 'github.com', 'x.com', 'www.bilibili.com', 'discord.gg']) {
      assert.ok(hosts.includes(host), host);
    }
    assert.ok(!hosts.includes('mp.weixin.qq.com'));
    await page.keyboard.press('Escape');
    await tools.waitFor({ state: 'hidden' });
  }
});

browserTest('a missing menu thumbnail falls back to the original avatar in the toolbar and picker', async (_, { page, origin }) => {
  const hasThumbnail = existsSync(new URL('../../src/characters/langcore/avatar.webp', import.meta.url));
  let blocked = false;
  await page.route('**/langcore/avatar.webp*', route => {
    if (route.request().resourceType() !== 'image') return route.continue();
    blocked = true;
    return route.abort();
  });
  await page.goto(origin + '/?mode=manual&char=langcore');
  const trigger = page.getByRole('button', { name: 'Switch Character · LangCore' });
  await trigger.click();
  const card = page.getByRole('dialog').getByRole('button', { name: 'LangCore', exact: true });
  for (const owner of [trigger, card]) {
    const original = owner.locator('img[src$="/model/avatar.png"]');
    await original.evaluate(img => img.decode());
  }
  assert.equal(blocked, hasThumbnail);
});

async function scrollIn(target) {
  for (const deltaY of [-25, -75]) await target.dispatchEvent('wheel', { deltaY });
}

browserTest('two fractional wheel events zoom the stage and layer preview by one notch each', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&zoom=1');
  const hud = page.locator('[data-tour=hud]');
  await hud.getByText('100%', { exact: true }).waitFor();
  await scrollIn(page.locator('main canvas.stage-canvas-transition'));
  await hud.getByText('107%', { exact: true }).waitFor();
  const inspector = page.locator('[data-tour=inspector]');
  await inspector.getByRole('button', { name: 'Layers', exact: true }).click();
  await inspector.getByRole('searchbox').fill('Back Hair');
  await inspector.getByRole('button', { name: /Inspect Layer.*Back Hair/ }).first().click();
  const preview = page.getByRole('dialog');
  await preview.getByText('115%', { exact: true }).waitFor();
  await scrollIn(preview.getByRole('img', { name: /Back Hair/ }));
  await preview.getByText('137%', { exact: true }).waitFor();
});

browserTest('small wheel deltas in the floating stage are reversed by one opposite notch', async (t, { page, origin }) => {
  await page.route('**/api/pet/status', route => route.abort());
  await page.goto(origin + '/?mode=manual');
  if (!await page.evaluate(() => typeof window.documentPictureInPicture?.requestWindow === 'function')) {
    return t.skip('Document Picture-in-Picture is unavailable in this browser');
  }
  await page.getByRole('button', { name: /Pop out an always-on-top Mini Stage/ }).click();
  await page.bringToFront();
  // PiP has no zoom label. Compare the character's projected area, independent of window size.
  const area = async (min, max) => {
    const measured = await page.waitForFunction(([min, max]) => {
      const canvas = window.documentPictureInPicture.window?.document.querySelector('canvas');
      if (!canvas) return false;
      const probe = document.createElement('canvas').getContext('2d');
      probe.drawImage(canvas, 0, 0, probe.canvas.width, probe.canvas.height);
      const pixels = probe.getImageData(0, 0, probe.canvas.width, probe.canvas.height).data;
      let sum = 0;
      for (let i = 3; i < pixels.length; i += 4) sum += pixels[i];
      return sum > min && sum < max && sum;
    }, [min, max]);
    return measured.jsonValue();
  };
  const wheel = deltas => page.evaluate(values => {
    const pip = window.documentPictureInPicture.window;
    const canvas = pip.document.querySelector('canvas');
    for (const deltaY of values) canvas.dispatchEvent(new pip.WheelEvent('wheel', { deltaY, bubbles: true }));
  }, deltas);
  const original = await area(0, Number.MAX_VALUE);
  await wheel([25, 25, 25, 25]);
  await area(original * 0.78, original * 0.95);
  await wheel([-100]);
  await area(original * 0.96, original * 1.04);
}, { nativePopups: true });
