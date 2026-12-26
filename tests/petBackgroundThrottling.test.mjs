import test from 'node:test';
import assert from 'node:assert/strict';
import { launchPet } from './helpers/petWindow.mjs';

test('normal startup shows the window and late events leave destroyed contents alone', async t => {
  const { win, events } = await launchPet(t);
  win.emit('ready-to-show');
  win.webContents.isDestroyed = () => true;
  win.emit('hide');
  assert.deepEqual(events.filter(e => e !== 'shape'), ['show']);
});

test('hide before ready stays hidden, and native events do not repeat throttling', async t => {
  const { win, api, events, parent } = await launchPet(t);
  const visible = [];
  const unsubscribe = api.onMainAction(action => visible.push(action.visible));
  parent.emit('message', { type: 'command', action: 'toggle-visible' });
  win.emit('ready-to-show');
  assert.deepEqual(events.filter(e => e !== 'shape'), ['throttle', 'hide']);
  parent.emit('message', { type: 'show' });
  win.emit('hide');
  win.emit('hide');
  win.emit('show');
  assert.deepEqual(events.filter(e => e !== 'shape'),
    ['throttle', 'hide', 'unthrottle', 'show', 'throttle', 'unthrottle']);
  unsubscribe();
  win.emit('hide');
  assert.deepEqual(visible, [false, true, false, true]);
});

for (const event of ['did-navigate', 'render-process-gone']) {
  test(`${event} restores click-through and retires the old page's playback deadline`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { win, api, ignored } = await launchPet(t, { platform: 'linux' });
    let fired = false;
    api.schedulePlaybackCheck(() => { fired = true; }, 250);
    api.setMousePassthrough(false);
    assert.deepEqual(ignored.at(-1), [false, false]);
    win.webContents.emit(event, {}, { reason: 'clean-exit' });
    assert.deepEqual(ignored.at(-1), [true, true]);
    t.mock.timers.tick(300);
    assert.equal(fired, false);

    api.setMousePassthrough(false);
    assert.deepEqual(ignored.at(-1), [false, false]);
    api.setClickThroughLocked(true);
    win.webContents.emit(event, {}, { reason: 'clean-exit' });
    assert.deepEqual(ignored.at(-1), [true, false]);
  });
}

test('replacing a playback deadline and cancelling the former one cannot retire its successor', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { api } = await launchPet(t);
  const fired = [];
  const cancel = api.schedulePlaybackCheck(() => fired.push('old'), 100);
  api.schedulePlaybackCheck(() => fired.push('next'), 250);
  cancel();
  t.mock.timers.tick(249);
  assert.deepEqual(fired, []);
  t.mock.timers.tick(1);
  assert.deepEqual(fired, ['next']);
  api.schedulePlaybackCheck(() => fired.push('cancelled'), 250)();
  t.mock.timers.tick(500);
  assert.deepEqual(fired, ['next']);
});
