import test from 'node:test';
import assert from 'node:assert/strict';
import { launchPet } from './helpers/petWindow.mjs';

test('opening the macOS tray leaves visibility to the explicit show and hide commands', async t => {
  const { win, tray } = await launchPet(t);
  win.emit('ready-to-show');
  tray.emit('click');
  assert.equal(win.isVisible(), true);
  tray.menu.items.find(item => item.label === 'Hide Pet').click();
  assert.equal(win.isVisible(), false);
  tray.emit('click');
  assert.equal(win.isVisible(), false);
  tray.menu.items.find(item => item.label === 'Show Pet').click();
  assert.equal(win.isVisible(), true);
});

for (const platform of ['win32', 'linux']) {
  test(`clicking the tray icon toggles the pet on ${platform}`, async t => {
    const { win, tray } = await launchPet(t, { platform });
    win.emit('ready-to-show');
    assert.equal(win.isVisible(), true);
    tray.emit('click');
    assert.equal(win.isVisible(), false);
    tray.emit('click');
    assert.equal(win.isVisible(), true);
  });
}
