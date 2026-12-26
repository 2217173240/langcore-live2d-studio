import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const main = new URL('../../electron/pet-main.cjs', import.meta.url);
const require = createRequire(main);
const input = require('./petInput.cjs');

// Keep the native boundary in one place. Run the shipped startup chain and the
// preload it selects, including real bounds files, without opening a system tray.
export async function launchPet(t, {
  platform = 'darwin', trayThrows = false, capThrows = false, readyReject,
  workArea = { x: 0, y: 0, width: 1920, height: 1040 }, workAreas = [workArea], savedBounds,
  platformInput = input.createPlatformInput({ platform: 'linux', env: {} }),
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pet-window-'));
  const boundsFile = join(dir, 'pet-bounds.json');
  if (savedBounds) writeFileSync(boundsFile, JSON.stringify(savedBounds));
  let win, tray, throttled;
  const events = [], ignored = [], switches = [], loads = [], warnings = [];
  const cursor = { x: 200, y: 200 };
  const exposed = {};
  const parent = Object.assign(new EventEmitter(), {
    platform, argv: [], stderr: { write: message => warnings.push(message) },
  });
  const app = Object.assign(new EventEmitter(), {
    getPath: () => dir,
    commandLine: { appendSwitch: name => switches.push(name) },
    requestSingleInstanceLock: () => true,
    whenReady: () => readyReject ? Promise.reject(readyReject) : Promise.resolve(),
    quit: () => events.push('quit'),
  });
  const ipcMain = Object.assign(new EventEmitter(), {
    handle: (channel, fn) => ipcMain.on(channel, fn),
  });
  const ipcRenderer = Object.assign(new EventEmitter(), {
    send: (channel, ...args) => ipcMain.emit(channel, { sender: contents }, ...args),
    invoke: async channel => ipcMain.listeners(channel)[0]({ sender: contents }),
  });
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getURL: () => loads.at(-1),
    setWindowOpenHandler() {},
    getBackgroundThrottling: () => throttled,
    setBackgroundThrottling(value) {
      throttled = value;
      events.push(value ? 'throttle' : 'unthrottle');
    },
    send: (channel, data) => ipcRenderer.emit(channel, {}, data),
  });
  class BrowserWindow extends EventEmitter {
    constructor({ x, y, width, height, webPreferences }) {
      super();
      win = this;
      this.bounds = { x, y, width, height };
      this.preload = webPreferences.preload;
      throttled = webPreferences.backgroundThrottling;
    }
    webContents = contents;
    visible = false;
    isVisible() { return this.visible; }
    isDestroyed() { return false; }
    getNativeWindowHandle() {
      const handle = Buffer.alloc(8);
      handle.writeBigUInt64LE(0x9988n);
      return handle;
    }
    getBounds() { return { ...this.bounds }; }
    setBounds(next) { this.bounds = { ...next }; }
    setShape() { events.push('shape'); }
    setAlwaysOnTop() { if (capThrows) throw new Error('alwaysOnTop rejected'); }
    setContentProtection() { if (capThrows) throw new Error('contentProtection rejected'); }
    setIgnoreMouseEvents(value, options) {
      if (capThrows) throw new Error('ignoreMouseEvents rejected');
      ignored.push([value, Boolean(options?.forward)]);
    }
    loadURL(url) { loads.push(url); return Promise.resolve(); }
    hide() { this.visible = false; events.push('hide'); this.emit('hide'); }
    showInactive() { this.visible = true; events.push('show'); this.emit('show'); }
    destroy() { this.emit('closed'); }
  }
  class Tray extends EventEmitter {
    constructor() {
      super();
      if (trayThrows) throw new Error('AppIndicator unavailable');
      tray = this;
    }
    setToolTip() {}
    setContextMenu(menu) { this.menu = menu; }
    destroy() {}
  }
  const electron = {
    app, BrowserWindow, Tray, ipcMain, ipcRenderer,
    contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value; } },
    nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
    Menu: { setApplicationMenu() {}, buildFromTemplate: items => ({ items }) },
    session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} } },
    screen: Object.assign(new EventEmitter(), {
      getPrimaryDisplay: () => ({ workArea }),
      getAllDisplays: () => workAreas.map(area => ({ workArea: area })),
      getDisplayMatching: () => ({ workArea }),
      getDisplayNearestPoint: () => ({ bounds: workArea }),
      getCursorScreenPoint: () => ({ ...cursor }),
    }),
  };
  const context = {
    __dirname: dirname(fileURLToPath(main)), process: parent, Buffer,
    setTimeout, clearTimeout, setInterval, clearInterval,
    require(id) {
      if (id === 'electron') return electron;
      if (id === './petInput.cjs') return { ...input, createPlatformInput: () => platformInput };
      return require(id);
    },
  };
  t.after(() => {
    win?.emit('closed');
    rmSync(dir, { recursive: true, force: true });
  });
  runInNewContext(readFileSync(main, 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  if (win) runInNewContext(readFileSync(win.preload, 'utf8'), { require: context.require });
  return {
    app, win, tray, api: exposed.petAPI, cursor, parent, events, ignored, switches,
    loads, warnings, boundsFile, screen: electron.screen,
  };
}
