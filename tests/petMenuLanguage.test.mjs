import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const main = new URL('../electron/pet-main.cjs', import.meta.url);
const requireFromMain = createRequire(main);

let vite;
let i18n;

before(async () => {
  vite = await createServer({
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  i18n = await vite.ssrLoadModule('/src/i18n/translations.tsx');
});

after(() => vite.close());

function translationsFor(locale) {
  let t;
  const Probe = () => {
    t = i18n.useI18n().t;
    return null;
  };
  globalThis.window = { localStorage: { getItem: () => locale } };
  try {
    renderToStaticMarkup(createElement(i18n.I18nProvider, null, createElement(Probe)));
  } finally {
    delete globalThis.window;
  }
  return t;
}

function startPetMain() {
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const sentActions = [];
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    setWindowOpenHandler() {},
    getBackgroundThrottling: () => false,
    setBackgroundThrottling() {},
    send(channel, payload) {
      if (channel === 'pet:main-action') sentActions.push({ ...payload });
    },
  });
  let menu;

  class BrowserWindow extends EventEmitter {
    webContents = contents;
    isDestroyed() { return false; }
    getBounds() { return { x: 0, y: 0, width: 340, height: 460 }; }
    setShape() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    loadURL() {}
    setContentProtection() {}
    showInactive() {}
    hide() {}
  }
  class Tray extends EventEmitter {
    setToolTip() {}
    setContextMenu(next) { menu = next; }
  }

  const electron = {
    ipcMain,
    BrowserWindow,
    Tray,
    app: {
      on() {},
      getPath: () => '.',
      requestSingleInstanceLock: () => true,
      whenReady: () => ({ then() {} }),
    },
    Menu: { setApplicationMenu() {}, buildFromTemplate: (items) => items },
    nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }) },
  };
  const context = {
    __dirname: '.',
    process: { argv: [], platform: 'darwin' },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval() {},
    require(id) {
      if (id === 'electron') return electron;
      if (id === 'node:fs') return { existsSync: () => true, readFileSync: () => 'null' };
      if (id === './petInput.cjs') return { ...requireFromMain(id), createPlatformInput: () => ({}) };
      return requireFromMain(id);
    },
  };
  runInNewContext(readFileSync(main, 'utf8'), context);
  context.setupIpc();
  context.setupTray();
  context.createPetWindow();
  return {
    items: () => Array.from(menu),
    labels: () => Array.from(menu).filter((item) => item.label).map((item) => item.label),
    sentActions,
    sync: (payload) => ipcMain.emit('pet:sync-tray', { sender: contents }, payload),
    setVisible: (visible) => ipcMain.emit('pet:set-visible', { sender: contents }, visible),
  };
}

const CHARACTERS = [
  { id: 'a', name: 'A' },
  { id: 'b', name: 'B' },
];

function expectedLabels(m, visible = true) {
  return [
    visible ? m.hide : m.show,
    m.webcam,
    m.calibrate,
    m.microphone,
    m.autoExpression,
    m.switchCharacter,
    m.clickThrough,
    m.captureProtection,
    m.resetBounds,
    m.reload,
    m.close,
  ];
}

test('the pet menu shows the labels of every Studio language and follows a language change', () => {
  const pet = startPetMain();
  for (const { id } of i18n.LOCALES) {
    const { petMenu } = translationsFor(id);
    pet.sync({ characters: CHARACTERS, menuLabels: petMenu });
    assert.deepEqual(pet.labels(), expectedLabels(petMenu), id);
    pet.setVisible(false);
    assert.deepEqual(pet.labels(), expectedLabels(petMenu, false), id);
    pet.setVisible(true);
  }
});

test('the pet menu is in English until the page sends its labels', () => {
  const pet = startPetMain();
  pet.sync({ characters: CHARACTERS });
  assert.deepEqual(pet.labels(), expectedLabels(translationsFor('en').petMenu));
});

test('the main process ignores malformed menu labels', () => {
  const pet = startPetMain();
  const { petMenu } = translationsFor('ja');
  pet.sync({ characters: CHARACTERS, menuLabels: petMenu });

  for (const menuLabels of [null, 'text', 7, [], ['x']]) {
    pet.sync({ menuLabels });
    assert.deepEqual(pet.labels(), expectedLabels(petMenu));
  }
  for (const bad of [undefined, null, 7, {}, '', '   ', 'x'.repeat(101)]) {
    pet.sync({ menuLabels: { ...petMenu, close: bad } });
    assert.deepEqual(pet.labels(), expectedLabels(petMenu));
  }
  pet.sync({ menuLabels: { ...petMenu, unknown: 'extra', close: 'Quit' } });
  assert.deepEqual(pet.labels(), expectedLabels({ ...petMenu, close: 'Quit' }));
});

test('auto-expression menu checkbox reflects synced state and emits toggle-auto-expression on click', () => {
  const pet = startPetMain();
  const { petMenu } = translationsFor('zh-CN');
  pet.sync({ characters: CHARACTERS, menuLabels: petMenu });

  let item = pet.items().find((i) => i.label === petMenu.autoExpression);
  assert.ok(item);
  assert.equal(item.type, 'checkbox');
  assert.equal(item.checked, true);

  pet.sync({ autoExpressionEnabled: false });
  item = pet.items().find((i) => i.label === petMenu.autoExpression);
  assert.equal(item?.checked, false);

  item.click();
  assert.deepEqual(pet.sentActions, [{ type: 'toggle-auto-expression' }]);
});
