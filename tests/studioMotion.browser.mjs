// Run after npm run build. Playwright setup follows scripts/benchmark-live2d/README.md.
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { OBS_PARAM_ORDER } from '../src/types/obsBridge.ts';
import { stageHome } from '../src/stage/stageLayout.ts';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';

const { chromium } = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_ENTRY)).href : 'playwright');

const app = await preview({
  configFile: 'config/vite.config.ts', logLevel: 'error',
  preview: { host: '127.0.0.1', port: 0, open: false },
});
const browser = await chromium.launch({
  headless: true,
  args: process.platform === 'darwin' ? ['--use-gl=angle', '--use-angle=metal', '--enable-webgl'] : [],
});
try {
  for (const mobile of [false, true]) {
    const page = await browser.newPage({
      locale: 'zh-CN', hasTouch: mobile, isMobile: mobile,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(8500);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      localStorage.setItem('live2d-studio-tour-done', '1');
      localStorage.setItem('live2d-studio-bgm-consent', 'off');
      localStorage.setItem('live2d-studio-brand-guide-dismissed', '1');
      localStorage.setItem('live2d-studio-qq-support-seen', '1');
    });
    await page.goto('http://127.0.0.1:' + app.httpServer.address().port + '/?mode=manual');
    await page.waitForFunction(() => document.querySelector('canvas.stage-canvas-transition')?.width > 350);
    const monitor = new WebSocket('ws://127.0.0.1:' + app.httpServer.address().port + '/ws/obs-mirror?role=obs');
    let state;
    const frames = [];
    monitor.on('message', bytes => {
      const message = JSON.parse(bytes);
      if (message.type === 'state:sync') state = message.state;
      if (message.type === 'view:sync') state = { ...state, view: message.view };
      if (message.type === 'frame:params') frames.push(message.frame.params);
    });
    async function until(test, label) {
      const deadline = Date.now() + 4500;
      while (!test()) {
        if (Date.now() >= deadline) throw Error(label + ': ' + JSON.stringify(state?.view) + ', frames=' + frames.length);
        await page.waitForTimeout(20);
      }
    }
    try {
      await until(() => state?.view && frames.length, 'initial OBS message');
      const home = stageHome(page.viewportSize().width, page.viewportSize().height);
      const same = () => ['panX','panY','zoom'].every(k => Math.abs(home[k] - state.view[k]) < 1e-5);
      const button = name => page.getByRole('button', { name, exact: true }).first();
      const command = async id => {
        await page.keyboard.press('Control+k');
        const item = page.locator('[data-command="' + id + '"]');
        const search = page.locator('input[role=combobox]');
        await search.waitFor();
        await search.fill(id === 'action-frame-gestures' ? '预留动作空间' : '鞠躬致谢');
        await item.click();
        await search.waitFor({ state: 'hidden' });
      };
      await command('action-frame-gestures');
      await until(() => state.view.zoom === 0.75 && !state.view.panX && !state.view.panY, 'gesture framing');
      await command('action-gesture-bow');
      const pitch = OBS_PARAM_ORDER.indexOf('ParamAngleY');
      await until(() => frames.at(-1)[pitch] < -24, 'bow apex');
      await until(() => Math.abs(frames.at(-1)[pitch]) < 0.1, 'release to neutral');
      await page.keyboard.press('0');
      await until(same, 'recenter');
      if (mobile) {
        const cdp = await page.context().newCDPSession(page);
        const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', {
          type, touchPoints: points.map(([x,y], id) => ({x, y, id})),
        });
        await touch('touchStart', [[160,355],[230,355]]);
        await touch('touchMove', [[130,355],[270,355]]);
        await touch('touchEnd', []);
        await until(() => Math.abs(state.view.zoom - home.zoom * 2) < 0.01, 'pinch');
        await page.touchscreen.tap(195, 385);
        await page.touchscreen.tap(195, 385);
        await until(same, 'double tap');
        await touch('touchStart', [[181,370]]);
        await touch('touchMove', [[225,400]]);
        await touch('touchEnd', []);
        await until(() => state.view.panX > 0.1, 'one-finger pan');
        await button('表情').click();
      } else {
        await page.mouse.move(710, 390);
        await page.mouse.down();
        await page.mouse.move(830, 450, { steps: 4 });
        await page.mouse.up();
        await until(() => state.view.panX > 0.1, 'mouse pan');
        await page.mouse.wheel(0, -80);
        await until(() => state.view.zoom > home.zoom, 'wheel focus');
        await page.keyboard.press('0');
        await until(same, 'keyboard reset');
      }
      const select = page.getByRole('combobox', {name:'更多表情'});
      await select.selectOption('playful');
      const strength = page.getByRole('slider', {name:'强度'});
      await strength.press('Home');
      await strength.press('PageUp');
      await strength.press('PageUp');
      await until(() => state.expressionStrength === 0.2, 'level');
      const outfit = page.getByTestId('outfit-accessories-toggle');
      const initial = await outfit.getAttribute('aria-pressed');
      await outfit.click();
      assert.notEqual(await outfit.getAttribute('aria-pressed'), initial);
      await page.keyboard.press('Control+z');
      await until(() => state.activeExpressionId === 'playful' && state.expressionStrength === 0.2, 'undo');
      assert.equal(await outfit.getAttribute('aria-pressed'), initial);
      await page.keyboard.press('Control+Shift+z');
      assert.notEqual(await outfit.getAttribute('aria-pressed'), initial);
      await page.keyboard.press('r');
      await until(() => state.activeExpressionId === 'default' && state.expressionStrength === 1, 'reset');
      assert.deepEqual(errors, []);
      console.log('OK', mobile?'touch':'desktop', 'stage controls, gestures, history, OBS', frames.length, 'frames');
    } finally {
      monitor.close();
      await page.close();
    }
  }
} finally {
  await browser.close();
  await app.close();
}
