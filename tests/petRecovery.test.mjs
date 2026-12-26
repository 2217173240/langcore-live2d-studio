import assert from 'node:assert/strict';
import test from 'node:test';
import { launchPet } from './helpers/petWindow.mjs';

test('a failed ready promise reports the cause and quits without opening a window', async t => {
  const { win, events, warnings } = await launchPet(t, { readyReject: new Error('gpu init failed') });
  assert.equal(win, undefined);
  assert.deepEqual(events, ['quit']);
  assert.match(warnings.join(''), /gpu init failed/);
});

test('a missing tray and window features still allow startup and report lost capture protection', async t => {
  const { win, tray, api, parent, warnings } = await launchPet(t, { trayThrows: true, capThrows: true });
  assert.equal(tray, undefined);
  assert.equal((await api.getMainState()).captureProtectionSupported, true);
  const changes = [];
  api.onMainAction(action => {
    if (action.type === 'capture-protection-changed') changes.push(action);
  });
  win.emit('ready-to-show');
  assert.equal(win.isVisible(), true);
  assert.equal(changes.at(-1)?.captureProtectionSupported, false);
  api.setClickThroughLocked(true);
  parent.emit('message', { type: 'command', action: 'toggle-capture-protection' });
  parent.emit('message', { type: 'show' });
  const state = await api.getMainState();
  assert.equal(state.captureProtectionSupported, false);
  assert.equal(state.captureProtected, false);
  assert.equal(state.clickThroughLocked, true);
  for (const reason of ['alwaysOnTop rejected', 'ignoreMouseEvents rejected',
    'contentProtection rejected', 'AppIndicator unavailable']) {
    assert.equal(warnings.filter(message => message.includes(reason)).length, 1);
  }
});

test('capture protection follows successful tray changes and is absent on Linux', async t => {
  const { api, tray } = await launchPet(t);
  const label = 'Hide Pet in Recordings & Screen Share';
  const changes = [];
  api.onMainAction(action => changes.push(action));
  for (const next of [true, false]) {
    tray.menu.items.find(item => item.label === label).click();
    assert.equal(tray.menu.items.find(item => item.label === label).checked, next);
    assert.equal((await api.getMainState()).captureProtected, next);
    assert.equal(changes.at(-1).captureProtected, next);
    assert.equal(changes.at(-1).captureProtectionSupported, true);
  }
  const linux = await launchPet(t, { platform: 'linux' });
  assert.equal((await linux.api.getMainState()).captureProtectionSupported, false);
  assert.equal(linux.tray.menu.items.some(item => item.label === label), false);
});

test('only renderer crashes and failed main loads retry, with bounded backoff and manual recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { win, tray, loads } = await launchPet(t);
  const wc = win.webContents;
  const url = loads[0];
  const fail = () => wc.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', url, true);
  const crash = () => wc.emit('render-process-gone', {}, { reason: 'crashed' });
  wc.emit('did-fail-load', {}, -3, 'ERR_ABORTED', url, true);
  wc.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', url, false);
  wc.emit('render-process-gone', {}, { reason: 'clean-exit' });
  t.mock.timers.tick(60000);
  assert.equal(loads.length, 1);
  for (const delay of [1000, 2000, 4000, 8000]) {
    const count = loads.length;
    crash();
    t.mock.timers.tick(delay - 1);
    assert.equal(loads.length, count);
    t.mock.timers.tick(1);
    assert.equal(loads.length, count + 1);
    assert.equal(loads.at(-1), url);
  }
  crash();
  t.mock.timers.tick(60000);
  assert.equal(loads.length, 5);
  tray.menu.items.find(item => item.label === 'Reload Pet').click();
  assert.equal(loads.length, 6);
  fail();
  wc.emit('did-finish-load');
  t.mock.timers.tick(1000);
  assert.equal(loads.length, 7);
  fail();
  wc.emit('did-start-loading');
  wc.getURL = () => 'chrome-error://chromewebdata/';
  wc.emit('did-finish-load');
  t.mock.timers.tick(2000);
  assert.equal(loads.length, 8);
  fail();
  wc.emit('did-start-loading');
  wc.getURL = () => url;
  wc.emit('did-finish-load');
  t.mock.timers.tick(60000);
  assert.equal(loads.length, 8);
  fail();
  t.mock.timers.tick(1000);
  assert.equal(loads.length, 9);
});

for (const event of ['before-quit', 'closed']) {
  test(`${event} cancels pending renderer recovery`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { app, win, loads } = await launchPet(t);
    win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    (event === 'closed' ? win : app).emit(event);
    t.mock.timers.tick(60000);
    assert.equal(loads.length, 1);
  });
}
