import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserTest } from '../helpers/browser.mjs';

browserTest('keyboard, pointer and touch edits settle on release and cancel on reset or unmount', async (_, { page, origin }) => {
  await page.goto(origin + '/scripts/qa/slider-interaction.html');
  const verdict = page.locator('#result').filter({ hasText: /PASS|FAIL/ });
  assert.equal(await verdict.textContent(), 'PASS');
});

browserTest('the head pad keeps editing offscreen while focused and undo restores both axes', async (_, { page, origin }) => {
  await page.goto(origin + '/?mode=manual');
  const pad = page.getByRole('group', { name: 'Head', exact: true });
  const upperLeft = pad.getByRole('button').first();
  const yaw = page.locator('[data-parameter="ParamAngleX"] input');
  const pitch = page.locator('[data-parameter="ParamAngleY"] input');
  const angles = async () => [Number(await yaw.inputValue()), Number(await pitch.inputValue())];
  await upperLeft.click();
  assert.deepEqual(await angles(), [-30, 30]);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await angles(), [0, 0]);
  await page.keyboard.press('Control+Shift+z');
  assert.deepEqual(await angles(), [-30, 30]);

  const scroll = page.locator('[data-tour=inspector] .studio-scroll');
  await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.waitForFunction(() => {
    const control = document.activeElement;
    return control.closest('[role=group]') &&
      control.getBoundingClientRect().bottom < control.closest('.studio-scroll').getBoundingClientRect().top;
  });
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  assert.equal(await upperLeft.getAttribute('aria-pressed'), 'false');
  await scroll.evaluate(node => { node.scrollTop = 0; });
  await page.waitForFunction(() => document.querySelector('[data-parameter="ParamAngleX"] input').valueAsNumber === -29);
  assert.deepEqual(await angles(), [-29, 30]);
});

browserTest('edits made while the first rig loads keep their undo, redo and installed layers', async (_, { page, origin }) => {
  const ready = Promise.withResolvers();
  await page.route('**/model/rig.json*', async route => {
    await ready.promise;
    await route.continue();
  });
  const pad = page.getByRole('group', { name: 'Head', exact: true });
  try {
    await page.goto(origin + '/?mode=manual&char=langcore', { waitUntil: 'domcontentloaded' });
    await page.getByText('Loading model...', { exact: true }).waitFor();
    await pad.getByRole('button').first().click();
    await pad.getByRole('button').last().click();
    await page.keyboard.press('Control+z');
    assert.equal(await pad.getByRole('button').first().getAttribute('aria-pressed'), 'true');
  } finally {
    ready.resolve();
  }
  await page.getByTestId('outfit-accessories-toggle').waitFor();
  const rig = JSON.parse(await readFile(new URL('../../public/model/rig.json', import.meta.url), 'utf8'));
  const layers = Object.fromEntries(rig.parts.map(({ id, visible, opacity }) => [id, { visible, opacity }]));
  const expectLook = async (x, y) => {
    await page.keyboard.press('Control+k');
    const command = page.getByRole('dialog').getByRole('combobox');
    await command.fill('Export look');
    const [file] = await Promise.all([page.waitForEvent('download'), command.press('Enter')]);
    const { preset } = JSON.parse(await readFile(await file.path(), 'utf8'));
    assert.deepEqual([preset.params.ParamAngleX, preset.params.ParamAngleY], [x, y]);
    assert.deepEqual(preset.partStates, layers);
  };
  await page.keyboard.press('Control+z');
  await expectLook(0, 0);
  await page.keyboard.press('Control+Shift+z');
  await page.keyboard.press('Control+Shift+z');
  await expectLook(30, -30);
});

browserTest('observing an already focused control survives internal focus moves and stops on detach', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const states = await page.evaluate(async () => {
    const { observeLiveControl } = await import('/src/components/liveControlVisibility.ts');
    const group = document.createElement('div');
    group.style.cssText = 'position:fixed; top:150vh';
    const a = document.createElement('button');
    const b = document.createElement('button');
    group.append(a, b);
    document.body.append(group);
    a.focus({ preventScroll: true });
    const states = [];
    const visible = Promise.withResolvers();
    const hidden = Promise.withResolvers();
    const detach = observeLiveControl(group, live => {
      states.push(live);
      if (live && states.length > 1) visible.resolve();
      if (!live && states.length > 2) hidden.resolve();
    });
    b.focus({ preventScroll: true });
    b.blur();
    group.style.top = '0';
    await visible.promise;
    group.style.top = '150vh';
    await hidden.promise;
    detach();
    a.focus({ preventScroll: true });
    group.style.top = '0';
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return states;
  });
  assert.deepEqual(states, [true, false, true, false]);
});
