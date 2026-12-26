import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

async function popOut(page, button) {
  await button.click();
  await page.waitForFunction(() => window.documentPictureInPicture.window?.document.querySelector('.mini-stage-tools'));
  await page.bringToFront();
}

async function closeFromStudio(page, button) {
  // The action closes the floating window. Studio itself does not navigate.
  await button.press('Enter', { noWaitAfter: true });
  await page.waitForFunction(() => !window.documentPictureInPicture.window);
}

browserTest('the local bridge offers Desktop Pet only when Electron can launch it', async (t, { page, origin }) => {
  const pending = page.waitForResponse(origin + '/api/pet/status');
  const launches = [];
  page.on('request', request => {
    if (request.url() === origin + '/api/pet/open') launches.push(request);
  });
  await page.goto(origin + '/');
  const status = await (await pending).json();
  assert.equal(status.available, true);
  assert.equal(status.open, false);
  const pet = page.getByRole('button', { name: 'Desktop Pet', exact: true });
  const mini = page.getByRole('button', { name: /Pop out an always-on-top Mini Stage/ });
  const supportsPip = await page.evaluate(() => typeof window.documentPictureInPicture?.requestWindow === 'function');
  t.diagnostic(`Electron available: ${status.electronAvailable}, Document PiP supported: ${supportsPip}`);
  if (status.electronAvailable !== false) {
    await pet.waitFor();
    assert.equal(await mini.count(), 0);
    // The test server blocks native launches after the real Studio handoff request.
    const request = page.waitForRequest(origin + '/api/pet/open');
    await pet.click();
    const launch = await request;
    assert.equal(launch.method(), 'POST');
    const { state } = launch.postDataJSON();
    assert.ok(state.characters.some(character => character.id === state.characterId));
    assert.equal(launches.length, 1);
    return;
  }
  if (supportsPip) {
    await pet.or(mini).first().waitFor();
    assert.equal(await pet.count(), 0);
    await popOut(page, mini);
    await closeFromStudio(page, page.getByRole('button', { name: 'Recall to Studio', exact: true }).first());
    await mini.waitFor();
  }
  assert.equal(await pet.count(), 0);
  assert.equal(launches.length, 0);
});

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

browserTest('a failed Mini Stage can be recalled or retried in the same floating window', async (t, { page, origin }) => {
  await page.route('**/api/pet/status', route => route.abort());
  await page.route('**/MiniStagePipView.tsx*', route => route.abort('internetdisconnected'));
  await page.goto(origin + '/?mode=manual');
  if (!await page.evaluate(() => typeof window.documentPictureInPicture?.requestWindow === 'function')) {
    return t.skip('Document Picture-in-Picture is unavailable in this browser');
  }
  const open = page.getByRole('button', { name: /Pop out an always-on-top Mini Stage/ });
  const alert = page.getByRole('alert');
  const angle = page.locator('[data-parameter="ParamAngleX"] input');
  await angle.waitFor();
  await page.locator('.animate-spin').first().waitFor({ state: 'hidden' });
  const initial = await angle.inputValue();
  await angle.press('End');
  const edited = await angle.inputValue();
  assert.notEqual(edited, initial);

  await open.click();
  await page.bringToFront();
  await closeFromStudio(page, alert.getByRole('button', { name: 'Close' }));
  await open.waitFor();
  assert.equal(await angle.inputValue(), edited);
  await open.click();
  await page.bringToFront();
  await alert.waitFor();
  const pip = await page.evaluateHandle(() => window.documentPictureInPicture.window);
  await page.unroute('**/MiniStagePipView.tsx*');
  await alert.getByRole('button', { name: 'Retry' }).click();
  await page.waitForFunction(() => window.documentPictureInPicture.window?.document.querySelector('.mini-stage-tools'));
  assert.ok(await pip.evaluate(win => win === window.documentPictureInPicture.window));
  await closeFromStudio(page, page.getByRole('button', { name: 'Recall to Studio', exact: true }).first());
  await open.waitFor();
  assert.equal(await angle.inputValue(), edited);
  await page.keyboard.press('Control+z');
  assert.equal(await angle.inputValue(), initial);
});

browserTest('a floating mini stage yields its window to Holo Card and Studio can be recalled', async (t, { page, origin }) => {
  await page.route('**/api/pet/status', route => route.abort());
  await page.goto(origin + '/?mode=manual');
  if (!await page.evaluate(() => typeof window.documentPictureInPicture?.requestWindow === 'function')) {
    return t.skip('Document Picture-in-Picture is unavailable in this browser');
  }
  const open = page.getByRole('button', { name: /Pop out an always-on-top Mini Stage/ });
  await popOut(page, open);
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
  await closeFromStudio(page, page.getByRole('button', { name: /Toggle .*Holographic Card mode/ }));
  await page.locator('.holo-studio').waitFor();
  await page.getByRole('button', { name: 'Exit card mode', exact: true }).first().click();
  await open.waitFor();
  await popOut(page, open);
  await closeFromStudio(page, page.getByRole('button', { name: 'Recall to Studio', exact: true }).first());
  await open.waitFor();
});
