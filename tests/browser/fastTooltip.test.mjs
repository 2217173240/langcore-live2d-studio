import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('Studio installs tooltips on real controls and removes the keyboard description on Escape', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  const recenter = page.locator('.hud-recenter');
  const tooltip = page.getByRole('tooltip');
  await recenter.hover();
  await tooltip.waitFor();
  assert.equal(await tooltip.locator('kbd').textContent(), '0');
  assert.equal(await recenter.getAttribute('aria-describedby'), await tooltip.getAttribute('id'));
  const anchor = await recenter.boundingBox();
  const box = await tooltip.boundingBox();
  assert.ok(box.y + box.height <= anchor.y);
  await page.keyboard.press('Escape');
  await tooltip.waitFor({ state: 'hidden' });
  assert.equal(await recenter.getAttribute('aria-describedby'), null);
});

browserTest('delegated hover distinguishes brushing, dragging and touch from moving between controls', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  await page.setContent('<button data-tooltip="Snapshot">A</button><button data-tooltip="Wireframe (W)">B</button>');
  await page.evaluate(async () => {
    const { installFastTooltips } = await import('/src/utils/fastTooltip.ts');
    installFastTooltips(document);
  });
  const snapshot = page.getByRole('button', { name: 'A' });
  const tooltip = page.getByRole('tooltip');
  await snapshot.hover();
  await tooltip.waitFor();
  assert.equal(await tooltip.innerText(), 'Snapshot');
  const anchor = await snapshot.boundingBox();
  assert.ok((await tooltip.boundingBox()).y >= anchor.y + anchor.height);

  // Read immediately in the same browser task, before any delayed hover could fire.
  const transitions = await page.evaluate(() => {
    const [a, b] = document.querySelectorAll('button');
    const fire = (target, type, init = {}) => {
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', ...init }));
      return Boolean(document.querySelector('[role=tooltip][aria-hidden=false]'));
    };
    const left = fire(a, 'pointerout', { relatedTarget: document.body });
    const touching = fire(b, 'pointerover', { pointerType: 'touch' });
    const dragging = fire(b, 'pointerover', { buttons: 1 });
    const hovering = fire(b, 'pointerover');
    const clicked = fire(b, 'pointerdown');
    fire(b, 'pointerout', { relatedTarget: a });
    const afterClick = fire(a, 'pointerover');
    fire(a, 'pointerout', { relatedTarget: b });
    const afterBrush = fire(b, 'pointerover');
    return { left, touching, dragging, hovering, clicked, afterClick, afterBrush };
  });
  assert.deepEqual(transitions, {
    left: false, touching: false, dragging: false, hovering: true,
    clicked: false, afterClick: false, afterBrush: false,
  });
  await tooltip.waitFor();
  assert.equal(await tooltip.locator('kbd').textContent(), 'W');
  assert.equal(await snapshot.getAttribute('aria-describedby'), null);
});

browserTest('keyboard tooltips preserve descriptions, skip open menus and detach cleanly', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  await page.setContent(`
    <button data-tooltip="Undo (⌘Z)" aria-describedby="details">Undo</button>
    <button data-tooltip="Share" aria-label="Share"></button>
    <button data-tooltip="Menu" aria-haspopup="listbox" aria-expanded="true">Menu</button>
    <span id="details">Last change</span>`);
  const cleanup = await page.evaluateHandle(async () => {
    const { installFastTooltips } = await import('/src/utils/fastTooltip.ts');
    const dispose = installFastTooltips(document);
    installFastTooltips(document);
    return dispose;
  });
  const undo = page.getByRole('button', { name: 'Undo' });
  const share = page.getByRole('button', { name: 'Share' });
  const tooltip = page.getByRole('tooltip');
  await page.keyboard.press('Tab');
  await tooltip.waitFor();
  const id = await tooltip.getAttribute('id');
  assert.equal(await undo.getAttribute('aria-describedby'), 'details ' + id);
  await share.dispatchEvent('pointerout', { pointerType: 'mouse' });
  assert.ok(await tooltip.isVisible());
  await page.keyboard.press('Escape');
  assert.equal(await undo.getAttribute('aria-describedby'), 'details');
  await undo.hover();
  await tooltip.waitFor();
  await page.mouse.click(300, 200);
  await tooltip.waitFor({ state: 'hidden' });
  await page.keyboard.press('Tab');
  await share.focus();
  await tooltip.waitFor();
  assert.equal(await tooltip.innerText(), 'Share');
  assert.equal(await share.getAttribute('aria-describedby'), null);
  await page.keyboard.press('Tab');
  assert.equal(await tooltip.count(), 0);
  await undo.focus();
  await tooltip.waitFor();
  await cleanup.evaluate(dispose => dispose());
  assert.equal(await undo.getAttribute('aria-describedby'), 'details');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('[role=tooltip]').count(), 0);
});
