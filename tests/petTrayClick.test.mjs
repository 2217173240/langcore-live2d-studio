import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const main = new URL('../electron/pet-main.cjs', import.meta.url);
const require = createRequire(main);

function launchPet(platform) {
  let win;
  let tray;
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
    visible = true;
    isDestroyed() { return false; }
    isVisible() { return this.visible; }
    getBounds() { return { x: 100, y: 100, width: 340, height: 460 }; }
    setShape() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    setContentProtection() {}
    loadURL() {}
    hide() { this.visible = false; }
    showInactive() { this.visible = true; }
  }
  class Tray extends EventEmitter {
    constructor() {
      super();
      tray = this;
    }
    setToolTip() {}
    setContextMenu(menu) { this.menu = menu; }
  }
  const electron = {
    BrowserWindow,
    Tray,
    nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
    ipcMain: new EventEmitter(),
    app: {
      on() {},
      getPath: () => '.',
      requestSingleInstanceLock: () => true,
      whenReady: () => ({ then() {} }),
    },
    Menu: { setApplicationMenu() {}, buildFromTemplate: (items) => ({ items }) },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  };
  const context = {
    __dirname: '.',
    process: { argv: [], platform },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    require(id) {
      if (id === 'electron') return electron;
      if (id === 'node:fs') return { existsSync: () => true, readFileSync: () => 'null' };
      if (id === './petInput.cjs') {
        return { ...require(id), createPlatformInput: () => ({ hasControlPolling: false }) };
      }
      return require(id);
    },
  };
  runInNewContext(readFileSync(main, 'utf8'), context);
  context.setupTray();
  context.createPetWindow();
  return { win, tray };
}

test('clicking the macOS menu bar icon leaves the pet visibility to the menu', () => {
  const { win, tray } = launchPet('darwin');

  // macOS opens the context menu on this click and Electron emits the event as well.
  tray.emit('click');
  assert.equal(win.visible, true);

  tray.menu.items[0].click();
  assert.equal(win.visible, false);
  tray.emit('click');
  assert.equal(win.visible, false);
  tray.menu.items[0].click();
  assert.equal(win.visible, true);
});

for (const platform of ['win32', 'linux']) {
  test(`clicking the tray icon still toggles the pet on ${platform}`, () => {
    const { win, tray } = launchPet(platform);
    tray.emit('click');
    assert.equal(win.visible, false);
    tray.emit('click');
    assert.equal(win.visible, true);
  });
}
