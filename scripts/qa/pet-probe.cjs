'use strict';
// Started by check-pet.mjs with an isolated profile. Never load pet-main.cjs here.
const { app, BrowserWindow, ipcMain, session, WebContentsView } = require('electron');
if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { writeSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const origin = process.env.PET_QA_ORIGIN;

function fail(error) {
  writeSync(1, error.stack || String(error));
  app.exit(1);
}
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
for (const name of ['appData', 'userData', 'sessionData', 'logs', 'crashDumps']) {
  app.setPath(name, process.env.HOME);
}
app.on('browser-window-created', () => fail(Error('Unexpected native window')));

async function until(description, ready) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const result = await ready();
    if (result) return result;
    if (Date.now() >= deadline) throw Error('Timed out waiting for ' + description);
    await wait(50);
  }
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('pet-qa', { cache: false });
  ses.setPermissionCheckHandler(() => false);
  ses.setPermissionRequestHandler((_, __, reply) => reply(false));
  ses.webRequest.onBeforeRequest(({ url }, reply) => {
    reply({ cancel: new URL(url).origin !== origin });
  });
  const view = new WebContentsView({
    webPreferences: {
      session: ses, offscreen: true, backgroundThrottling: false, sandbox: true,
      contextIsolation: true, nodeIntegration: false, preload: join(__dirname, '../../electron/pet-preload.cjs'),
    },
  });
  const wc = view.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('preload-error', (_, __, error) => fail(error));
  wc.on('render-process-gone', (_, { reason }) => fail(Error('Pet renderer exited: ' + reason)));
  // An unattached view has no native viewport.
  wc.on('did-finish-load', () => wc.enableDeviceEmulation({
    screenPosition: 'desktop', viewSize: { width: 340, height: 460 }, scale: 1,
  }));
  let passthrough, tray;
  ipcMain.on('pet:set-passthrough', (_, value) => { passthrough = value; });
  ipcMain.on('pet:sync-tray', (_, state) => { tray = state; });
  // No main-state provider: the real page also needs to render when initial IPC fails.
  await wc.loadURL(origin + '/?mode=pet');
  const point = await until('entry recovery and preload IPC', () => passthrough && wc.executeJavaScript(`(() => {
    const rect = document.querySelector('[role=alert] button')?.getBoundingClientRect();
    return rect && { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, insideBounds: true };
  })()`));
  // Drive the real recovery panel's IPC listener without reading or moving the system cursor.
  wc.send('pet:cursor-tick', { local: point, ctrlPressed: false });
  await until('the reload button to accept clicks', () => passthrough === false);
  const reload = once(wc, 'did-finish-load');
  await wc.executeJavaScript("document.querySelector('[role=alert] button').click()");
  await reload;
  await until('model recovery', () => wc.executeJavaScript(
    "!!(document.querySelector('canvas') && document.querySelector('[role=alert]') && document.querySelector('button'))"
  ));
  await wc.executeJavaScript("document.querySelector('button').click()");
  const pixels = await until('a rendered pet with a transparent background', () => wc.executeJavaScript(`(() => {
    const canvas = document.querySelector('canvas');
    if (!canvas || document.querySelector('[role=alert]')) return false;
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(canvas, 0, 0, 64, 64);
    const rgba = ctx.getImageData(0, 0, 64, 64).data;
    let opaque = 0, transparent = 0;
    for (let i = 3; i < rgba.length; i += 4) {
      if (rgba[i] > 200) opaque++;
      if (rgba[i] < 10) transparent++;
    }
    return opaque > 64 && transparent > 64 && { opaque, transparent };
  })()`));
  assert.ok(tray, 'No tray state arrived through the preload');
  const character = tray.characters.find(item => item.id === tray.characterId);
  assert.ok(character?.id && character.rigUrl, 'Expected the selected character in the tray');
  assert.equal(tray.webcamActive, false);
  assert.equal(tray.audioActive, false);
  assert.equal(BrowserWindow.getAllWindows().length, 0);
  const destroyed = once(wc, 'destroyed');
  wc.close();
  await destroyed;
  writeSync(1, JSON.stringify({ version: process.versions.electron, character, ...pixels }));
  app.exit(0);
}).catch(fail);
