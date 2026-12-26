import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('the feedback command moves focus into the panel and Escape returns to Commands', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  const commands = page.getByRole('button', { name: 'Commands', exact: true });
  await commands.press('Enter');
  const input = page.getByRole('dialog').getByRole('combobox');
  await input.fill('feedback');
  await input.press('Enter');
  const feedback = page.getByRole('dialog', { name: /Feedback/ });
  await feedback.waitFor();
  await page.keyboard.press('Tab');
  assert.ok(await feedback.evaluate(panel => panel.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await feedback.waitFor({ state: 'hidden' });
  assert.ok(await commands.evaluate(trigger => trigger === document.activeElement));
});

browserTest('Escape closes the active background menu before the feedback panel', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  await page.getByRole('button', { name: 'Box feedback' }).press('Enter');
  const feedback = page.getByRole('dialog', { name: /Feedback/ });
  await feedback.waitFor();
  const background = page.getByRole('button', { name: 'Background', exact: true });
  await background.press('ArrowDown');
  const menu = page.getByRole('menu', { name: 'Background' });
  await menu.waitFor();
  await page.keyboard.press('Escape');
  assert.ok(!await menu.isVisible() && await feedback.isVisible());
  assert.ok(await background.evaluate(trigger => trigger === document.activeElement));
  await page.keyboard.press('Escape');
  await feedback.waitFor({ state: 'hidden' });
  assert.ok(await background.evaluate(trigger => trigger === document.activeElement));
});

browserTest('a held Enter cannot activate the newly focused action in a menu or prompt', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  const button = name => page.getByRole('button', { name, exact: true });
  const holdEnter = async (trigger, opened) => {
    await trigger.focus();
    await page.keyboard.down('Enter');
    await opened.waitFor();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.ok(await opened.isVisible());
  };
  const switcher = page.getByRole('button', { name: /^Switch Character ·/ });
  await holdEnter(switcher, page.getByRole('dialog', { name: 'Switch Character' }));
  await page.keyboard.press('Escape');

  const colors = button('Choose MD3 background color');
  const menu = page.getByRole('menu', { name: 'Choose MD3 background color' });
  await holdEnter(colors, menu);
  await page.keyboard.press('Escape');
  assert.ok(await colors.evaluate(element => element === document.activeElement));

  const privacy = button('Privacy');
  await holdEnter(privacy, button('Keep Privacy On').and(page.locator(':focus')));
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await privacy.getAttribute('aria-pressed'), 'true');
  assert.ok(await privacy.evaluate(element => element === document.activeElement));
});

browserTest('Escape during Chinese composition keeps Commands open until composition ends', async (_, { context, page, origin }) => {
  await page.goto(origin + '/?mode=manual&char=langcore');
  const trigger = page.getByRole('button', { name: 'Commands', exact: true });
  await trigger.press('Enter');
  const command = page.getByRole('dialog').getByRole('combobox');
  await command.waitFor();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: '手动', selectionStart: 2, selectionEnd: 2 });
  assert.equal(await command.inputValue(), '手动');
  await page.keyboard.press('Escape');
  assert.ok(await command.isVisible());
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  await page.keyboard.press('Escape');
  await command.waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate(button => button === document.activeElement));
});

for (const device of ['desktop', 'mobile']) {
  browserTest(`${device} keyboard users can search layers directly from Commands without triggering stage shortcuts`, async (_, { page, origin }) => {
    if (device === 'mobile') await page.setViewportSize({ width: 420, height: 850 });
    await page.goto(origin + '/?mode=manual&char=langcore');
    await page.getByRole('button', { name: 'Commands', exact: true }).waitFor();
    const command = page.getByRole('dialog').getByRole('combobox');
    await page.keyboard.press('Control+k');
    await command.waitFor();
    await page.keyboard.type('Layers');
    await page.keyboard.press('Enter');
    const search = page.getByRole('searchbox');
    await search.waitFor();
    assert.ok(await search.evaluate(input => input === document.activeElement));
    await page.keyboard.type('iris');
    assert.equal(await search.inputValue(), 'iris');
    await page.getByRole('button', { name: /Show layer.*Left Iris/ }).waitFor();
    if (device === 'mobile') {
      await page.keyboard.press('Escape');
      assert.ok(await search.isVisible(), 'the first Escape should only clear the query');
      assert.equal(await search.inputValue(), '');
      await page.keyboard.press('Escape');
      await search.waitFor({ state: 'hidden' });
      const trigger = page.getByRole('navigation').getByRole('button', { name: 'Layers', expanded: false });
      assert.ok(await trigger.evaluate(button => document.activeElement === button));
    }
  });
}

async function openParameter(page, id) {
  await page.keyboard.press('Control+k');
  const input = page.locator('dialog[open] [role=combobox]');
  await input.fill(id);
  await input.press('Enter');
  await input.waitFor({ state: 'hidden' });
}

browserTest('parameter commands reveal collapsed groups and focus editable and read-only rows', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  await page.locator('[data-parameter="ParamAngleX"]').waitFor();
  await openParameter(page, 'ParamBrowLY');
  await page.locator('[data-parameter="ParamBrowLY"] input:focus').waitFor();
  await page.keyboard.press('ArrowRight');
  assert.ok(Number(await page.locator('[data-parameter="ParamBrowLY"] input').inputValue()) > 0);
  await openParameter(page, 'ParamHairFront');
  await page.locator('[data-parameter="ParamHairFront"]:focus input:disabled').waitFor();
});

for (const [outcome, expected] of [
  ['load', 'keeps its target until the mobile editor loads'],
  ['cancel', 'can be cancelled while the mobile editor loads'],
  ['fail', 'does not steal desktop focus after the mobile editor fails to load'],
]) {
  browserTest(`a parameter command ${expected}`, async (_, { page, origin }) => {
    const pending = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route('**/MobileStudioChrome.tsx*', async route => {
      pending.resolve();
      await release.promise;
      if (outcome === 'fail') await route.abort('failed');
      else await route.continue();
    });
    try {
      await page.goto(origin + '/?mode=manual');
      await page.locator('[data-parameter="ParamAngleX"]').waitFor();
      await page.setViewportSize({ width: 420, height: 850 });
      await pending.promise;
      await openParameter(page, 'ParamBrowLY');
      if (outcome === 'cancel') await page.keyboard.press('Escape');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    } finally {
      release.resolve();
    }
    if (outcome === 'fail') {
      await page.getByRole('alert').filter({ hasText: 'Failed to load panel' }).waitFor();
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.locator('[data-parameter="ParamAngleX"]').waitFor();
      assert.equal(await page.locator('[data-parameter="ParamBrowLY"]').count(), 0);
    } else if (outcome === 'cancel') {
      await page.locator('.studio-more').waitFor();
      await page.keyboard.press('i');
      await page.locator('[data-parameter="ParamAngleX"]').waitFor();
      assert.equal(await page.locator('[data-parameter="ParamBrowLY"]').count(), 0);
    } else {
      await page.locator('[data-parameter="ParamBrowLY"] input:focus').waitFor();
    }
  });
}
