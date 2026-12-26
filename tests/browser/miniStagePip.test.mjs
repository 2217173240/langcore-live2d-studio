import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('the mini stage respects screen-only and print-only styles, including linked stylesheets', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const state = await page.evaluate(async () => {
    const { syncDocumentStyles, syncMiniStageTheme } = await import('/src/bridge/miniStagePip.ts');
    const frame = document.body.appendChild(document.createElement('iframe'));
    const child = frame.contentWindow;
    const screen = document.createElement('style');
    screen.textContent = 'body { color: green }';
    const print = document.createElement('style');
    print.media = 'print';
    print.textContent = 'body { color: red }';
    document.head.append(screen, print);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/src/components/cardStudio.css?direct';
    const loaded = new Promise((resolve, reject) => { link.onload = resolve; link.onerror = reject; });
    document.head.append(link);
    await loaded;
    const reference = document.body.appendChild(document.createElement('div'));
    reference.className = 'holo-studio';
    syncDocumentStyles(document, child.document);
    syncMiniStageTheme(child, 'dark', 'ja');
    syncMiniStageTheme(child, 'light');
    const copy = child.document.body.appendChild(reference.cloneNode());
    return {
      foreground: child.getComputedStyle(child.document.body).color,
      source: getComputedStyle(document.body).color,
      display: child.getComputedStyle(copy).display,
      expectedDisplay: getComputedStyle(reference).display,
      theme: child.document.documentElement.dataset.theme,
      lang: child.document.documentElement.lang,
    };
  });
  assert.equal(state.source, 'rgb(0, 128, 0)');
  assert.equal(state.foreground, state.source);
  assert.equal(state.expectedDisplay, 'grid');
  assert.equal(state.display, state.expectedDisplay);
  assert.equal(state.theme, 'light');
  assert.equal(state.lang, 'ja');
  await page.emulateMedia({ media: 'print' });
  const printColor = await page.frameLocator('iframe').locator('body').evaluate(body => getComputedStyle(body).color);
  assert.equal(printColor, 'rgb(255, 0, 0)');
});

browserTest('a floating mini stage yields its window to Holo Card and Studio can be recalled', async (t, { page, origin }) => {
  await page.route('**/api/pet/status', route => route.abort());
  await page.goto(origin + '/?mode=manual');
  if (!await page.evaluate(() => typeof window.documentPictureInPicture?.requestWindow === 'function')) {
    return t.skip('Document Picture-in-Picture is unavailable in this browser');
  }
  const open = page.getByRole('button', { name: /Pop out an always-on-top Mini Stage/ });
  await open.click();
  await page.waitForFunction(() => window.documentPictureInPicture.window?.document.querySelector('.mini-stage-tools'));
  const tools = await page.evaluate(() => {
    const pip = window.documentPictureInPicture.window;
    const toolbar = pip.document.querySelector('.mini-stage-tools');
    return {
      theme: pip.document.documentElement.dataset.theme,
      studioTheme: document.documentElement.dataset.theme,
      lang: pip.document.documentElement.lang,
      layout: pip.getComputedStyle(toolbar).display,
      controls: toolbar.querySelectorAll('button').length,
    };
  });
  assert.equal(tools.theme, tools.studioTheme);
  assert.equal(tools.lang, 'en');
  assert.equal(tools.layout, 'flex');
  assert.ok(tools.controls > 0);
  await page.bringToFront();
  await page.getByRole('button', { name: /Toggle .*Holographic Card mode/ }).press('Enter');
  await page.waitForFunction(() => !window.documentPictureInPicture.window);
  await page.locator('.holo-studio').waitFor();
  await page.getByRole('button', { name: 'Exit card mode', exact: true }).first().click();
  await open.waitFor();
  await open.click();
  await page.bringToFront();
  await page.getByRole('button', { name: 'Recall to Studio', exact: true }).first().press('Enter');
  await page.waitForFunction(() => !window.documentPictureInPicture.window);
  await open.waitFor();
});
