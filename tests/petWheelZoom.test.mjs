import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launchPet } from './helpers/petWindow.mjs';

const start = { x: 700, y: 300, width: 340, height: 460 };

async function wheelSession(t) {
  const { api, win, boundsFile, parent } = await launchPet(t, { savedBounds: start });
  return {
    api, win, parent,
    readSaved: () => JSON.parse(readFileSync(boundsFile, 'utf8')),
    wheel(count, deltaY, perTick = 1) {
      for (let i = 1; i <= count; i++) {
        api.wheelZoom(deltaY);
        if (i % perTick === 0 || i === count) t.mock.timers.tick(20);
      }
      return win.getBounds();
    },
  };
}

test('a 100px notch zooms 8% and larger events are capped at one notch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [delta, width] of [[-100, 367], [100, 315], [-1000, 367], [1000, 315]]) {
    const pet = await wheelSession(t);
    assert.equal(pet.wheel(1, delta).width, width);
  }
});

test('fractional and coalesced wheel events travel the same distance as three notches', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const sign of [-1, 1]) {
    const notches = (await wheelSession(t)).wheel(3, sign * 100);
    for (const [count, delta, batch] of [[100, 3, 1], [300, 1, 1], [1200, 0.25, 1], [300, 1, 4]]) {
      const actual = (await wheelSession(t)).wheel(count, sign * delta, batch);
      for (const key of ['x', 'y', 'width', 'height']) {
        assert.ok(Math.abs(actual[key] - notches[key]) <= 1,
          `${key}: ${JSON.stringify(actual)} vs ${JSON.stringify(notches)}`);
      }
    }
  }
});

test('excess scroll at either limit cannot swallow a reverse gesture, even below one pixel', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pet = await wheelSession(t);
  assert.equal(pet.wheel(2000, 3).width, 120);
  assert.ok(Math.abs(pet.wheel(100, -1).width - 130) <= 1);
  assert.equal(pet.wheel(2000, -3).height, 1040);
  assert.ok(Math.abs(pet.wheel(1, 100).width - 712) <= 1);
});

test('zoom uses a moved window as its new anchor and persists the latest size and reset', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pet = await wheelSession(t);
  pet.wheel(10, -3);
  pet.win.setBounds({ x: 200, y: 100, width: 500, height: 676 });
  const next = pet.wheel(1, -100);
  assert.equal(next.width, 540);
  assert.equal(next.x + next.width / 2, 450);
  assert.deepEqual(pet.readSaved(), start);
  t.mock.timers.tick(500);
  assert.deepEqual(pet.readSaved(), next);
  pet.parent.emit('message', { type: 'command', action: 'reset-bounds' });
  t.mock.timers.tick(500);
  assert.deepEqual(pet.readSaved(), { x: 1556, y: 556, width: 340, height: 460 });
});

test('changing pages cancels queued zoom and stops dragging the window', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { win, api, cursor, boundsFile } = await launchPet(t, { savedBounds: start });
  api.wheelZoom(-100);
  win.webContents.emit('did-navigate');
  t.mock.timers.tick(50);
  assert.deepEqual(win.getBounds(), start);
  api.startDrag();
  cursor.x += 20;
  t.mock.timers.tick(20);
  const dropped = { ...start, x: 720 };
  assert.deepEqual(win.getBounds(), dropped);
  win.webContents.emit('did-navigate');
  cursor.y += 20;
  t.mock.timers.tick(500);
  assert.deepEqual(win.getBounds(), dropped);
  assert.deepEqual(JSON.parse(readFileSync(boundsFile, 'utf8')), dropped);
});
