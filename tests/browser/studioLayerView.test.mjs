import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('the first layer group is ready to open without scrolling on a narrow phone', async (_, { page, origin }) => {
  await page.setViewportSize({ width: 320, height: 658 });
  await page.goto(origin + '/?mode=manual&char=langcore');
  const tabs = page.getByRole('navigation');
  await tabs.getByRole('button', { name: 'Layers', exact: true }).click();
  const editor = page.getByRole('group', { name: 'Layers', exact: true });
  const first = editor.locator('button[aria-expanded]').first();
  await first.waitFor();
  await page.getByRole('region', { name: 'Control panel' }).evaluate(panel =>
    Promise.all(panel.getAnimations().map(animation => animation.finished)));
  // A locator click would automatically scroll an off-screen group into view.
  const { x, y, width, height } = await first.boundingBox();
  const panel = await editor.boundingBox();
  assert.ok(y >= panel.y && y + height <= panel.y + panel.height);
  assert.ok(panel.y + panel.height <= (await tabs.boundingBox()).y);
  await page.mouse.click(x + width / 2, y + height / 2);
  assert.equal(await first.getAttribute('aria-expanded'), 'true');
});

browserTest('leaving a layer preview returns to the original thumbnail after browsing', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  const inspector = page.locator('[data-tour=inspector]');
  await inspector.getByRole('button', { name: 'Layers', exact: true }).press('Enter');
  await inspector.getByRole('searchbox').fill('iris');
  const thumbnail = inspector.getByRole('button', { name: /Inspect Layer.*Left Iris/ });
  await thumbnail.press('Enter');
  await page.getByRole('dialog', { name: /Left Iris/ }).waitFor();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('dialog', { name: /Right Iris/ }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.ok(await thumbnail.evaluate(button => button === document.activeElement));
});

browserTest('group actions affect only matching layers and clearing filters restores the open list', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  const inspector = page.locator('[data-tour=inspector]');
  await inspector.getByRole('button', { name: 'Layers', exact: true }).click();
  const search = inspector.getByRole('searchbox');
  const groups = inspector.locator('button[aria-expanded]');
  const face = groups.filter({ hasText: 'Face' });
  await face.click();
  const readLayers = () => inspector.getByRole('button', { name: /^Show layer/ }).evaluateAll(buttons =>
    Object.fromEntries(buttons.map(button => [button.getAttribute('aria-label'), button.getAttribute('aria-pressed')])));
  const original = await readLayers();
  const iris = Object.keys(original).filter(label => label.includes('Iris'));
  assert.ok(iris.length && iris.length < Object.keys(original).length);
  assert.ok(iris.every(label => original[label] === 'true'));
  await search.fill('iris');
  assert.deepEqual(Object.keys(await readLayers()), iris);
  await inspector.getByRole('button', { name: 'Toggle group visibility: Face' }).click();
  await search.fill('');
  const hidden = await readLayers();
  assert.deepEqual(hidden, { ...original, ...Object.fromEntries(iris.map(label => [label, 'false'])) });
  await face.focus();
  await page.keyboard.press('Control+z');
  assert.deepEqual(await readLayers(), original);

  await inspector.getByRole('button', { name: 'Face', exact: true }).click();
  await inspector.getByRole('button', { name: 'Collapse all' }).click();
  assert.deepEqual(await readLayers(), {});
  await inspector.getByRole('button', { name: 'Expand all' }).click();
  assert.ok(Object.keys(await readLayers()).length > Object.keys(original).length);
  await inspector.getByRole('button', { name: 'All', exact: true }).click();
  assert.deepEqual(await readLayers(), original);
});
