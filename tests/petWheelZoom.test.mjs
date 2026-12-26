import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const main = new URL('../electron/pet-main.cjs', import.meta.url);
const require = createRequire(main);
const { MIN_PET_WIDTH } = require('./petBounds.cjs');

const start = { x: 700, y: 300, width: 340, height: 460 };
const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

function launchPet() {
  let win;
  let nextTimer = 1;
  const timers = new Map();
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    setWindowOpenHandler() {},
    getBackgroundThrottling: () => false,
    setBackgroundThrottling() {},
    send() {},
  });
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      win = this;
    }
    webContents = contents;
    bounds = { ...start };
    isDestroyed() { return false; }
    getBounds() { return { ...this.bounds }; }
    setBounds(next) { this.bounds = { ...next }; }
    setShape() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    loadURL() {}
  }
  const electron = {
    BrowserWindow,
    ipcMain,
    app: {
      on() {},
      getPath: () => '.',
      requestSingleInstanceLock: () => true,
      whenReady: () => ({ then() {} }),
    },
    Menu: { setApplicationMenu() {} },
    screen: {
      getPrimaryDisplay: () => ({ workArea }),
      getDisplayMatching: () => ({ workArea }),
    },
  };
  const context = {
    __dirname: '.',
    process: { argv: [], platform: 'darwin' },
    setTimeout(fn, ms) {
      timers.set(nextTimer, { fn, ms });
      return nextTimer++;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval: () => 1,
    clearInterval() {},
    require(id) {
      if (id === 'electron') return electron;
      if (id === 'node:fs') return { readFileSync: () => 'null' };
      if (id === './petInput.cjs') {
        return { ...require(id), createPlatformInput: () => ({ hasControlPolling: false }) };
      }
      return require(id);
    },
  };
  runInNewContext(readFileSync(main, 'utf8'), context);
  context.setupIpc();
  context.createPetWindow();

  const flush = () => {
    for (const [id, { fn, ms }] of timers) {
      if (ms !== 16) continue;
      timers.delete(id);
      fn();
    }
  };
  return {
    win,
    /** Sends `count` wheel events, `perTick` of them before each 16 ms window update. */
    wheel(count, deltaY, perTick = 1) {
      for (let i = 1; i <= count; i += 1) {
        ipcMain.emit('pet:wheel-zoom', { sender: contents }, deltaY);
        if (i % perTick === 0 || i === count) flush();
      }
      return win.getBounds();
    },
  };
}

function assertClose(actual, expected) {
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.ok(
      Math.abs(actual[key] - expected[key]) <= 1,
      `${key}: ${JSON.stringify(actual)} vs ${JSON.stringify(expected)}`
    );
  }
}

test('one 100 px wheel notch keeps its 8 % step', () => {
  assert.equal(launchPet().wheel(1, -100).width, Math.round(340 * 1.08));
  assert.equal(launchPet().wheel(1, 100).width, Math.round(340 / 1.08));
});

test('a single event never zooms by more than one notch', () => {
  assert.deepEqual(launchPet().wheel(1, -1000), launchPet().wheel(1, -100));
  assert.deepEqual(launchPet().wheel(1, 1000), launchPet().wheel(1, 100));
});

test('small events add up to the same bounds as notches of the same distance', () => {
  for (const sign of [-1, 1]) {
    const notches = launchPet().wheel(3, sign * 100);
    for (const [count, delta, perTick] of [[100, 3, 1], [300, 1, 1], [1200, 0.25, 1], [300, 1, 4]]) {
      assertClose(launchPet().wheel(count, sign * delta, perTick), notches);
    }
  }
});

test('small events still zoom at the minimum size, where one of them is below a pixel', () => {
  const pet = launchPet();
  assert.equal(pet.wheel(40, 100).width, MIN_PET_WIDTH);
  assert.ok(Math.abs(pet.wheel(100, -1).width - MIN_PET_WIDTH * 1.08) <= 1);
});

test('scrolling past a size limit is not stored up', () => {
  const smallest = launchPet();
  assert.equal(smallest.wheel(2000, 3).width, MIN_PET_WIDTH);
  assert.ok(Math.abs(smallest.wheel(1, -100).width - MIN_PET_WIDTH * 1.08) <= 1);

  const largest = launchPet();
  const max = largest.wheel(2000, -3);
  assert.equal(max.height, workArea.height);
  assert.ok(Math.abs(largest.wheel(1, 100).width - max.width / 1.08) <= 1);
});

test('zoom continues from where the window was moved to', () => {
  const pet = launchPet();
  pet.wheel(10, -3);
  const moved = { x: 200, y: 100, width: 500, height: 676 };
  pet.win.setBounds(moved);
  const next = pet.wheel(1, -100);
  assert.equal(next.width, 540);
  assert.ok(Math.abs(next.x + next.width / 2 - 450) <= 1);
});
