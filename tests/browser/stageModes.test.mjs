import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('opening SAR exits Holo Card, pauses the same Studio agent and resumes it on close', async (_, { page, origin }) => {
  await page.goto(origin + '/?card=1');
  const holo = page.locator('.holo-studio');
  await holo.waitFor();
  const agent = async paused => {
    const state = await page.waitForFunction(async paused => {
      const response = await fetch('/api/agent/status', { cache: 'no-store' });
      const { clients } = await response.json();
      if (clients.length !== 1 || !clients[0].characterId || Boolean(clients[0].paused) !== paused) return false;
      return clients[0].clientId;
    }, paused, { polling: 200 });
    return state.jsonValue();
  };
  const id = await agent(false);
  await page.getByRole('button', { name: /LangCore SAR 3D card/ }).click();
  const sar = page.locator('dialog.sar-root');
  await sar.waitFor();
  assert.equal(await holo.count(), 0);
  assert.equal(await agent(true), id);
  // The dialog mounts before the first WebGL frame can be displayed.
  await sar.locator('.sar-play:enabled').waitFor();
  await sar.getByRole('button', { name: 'Close', exact: true }).first().click();
  await sar.waitFor({ state: 'hidden' });
  await page.locator('[data-stage-cast-toggle]').first().waitFor();
  assert.equal(await agent(false), id);
});

browserTest('narrow mobile sheets keep multi-line expression names readable and selectable', async (_, { page, origin }) => {
  await page.setViewportSize({ width: 320, height: 670 });
  await page.goto(origin + '/');
  await page.getByText('Emotes', { exact: true }).first().click();
  const buttons = page.locator('[data-expr-id]');
  await buttons.first().waitFor();
  // Emulate a reader who increases the browser's minimum font size.
  await page.addStyleTag({ content: '[data-expr-id] { font-size: 28px !important }' });
  const labels = await buttons.evaluateAll(items => items.map(button => {
    const range = document.createRange();
    range.selectNodeContents(button.firstElementChild);
    return {
      text: button.innerText,
      lines: range.getClientRects().length,
      clipped: button.scrollHeight > button.clientHeight || button.scrollWidth > button.clientWidth,
    };
  }));
  assert.ok(labels.every(label => !label.clipped), JSON.stringify(labels));
  const wrapped = labels.findIndex(label => label.lines > 1);
  assert.ok(wrapped >= 0, JSON.stringify(labels));
  await buttons.nth(wrapped).click();
  assert.equal(await buttons.nth(wrapped).getAttribute('aria-pressed'), 'true');
});
