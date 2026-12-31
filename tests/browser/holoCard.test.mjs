import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { buildStandaloneHoloCardHtml } from '../../src/engine/holoCardExport.ts';
import { browserTest } from '../helpers/browser.mjs';
import { download, restoreContext } from '../helpers/cardWebgl.mjs';

function layer(name, rgba) {
  const png = new PNG({ width: 50, height: 70 });
  png.data.fill(Buffer.from(rgba));
  return { name, mimeType: 'image/png', buffer: PNG.sync.write(png) };
}

async function expectRedSubject(canvas) {
  await canvas.page().waitForFunction(el => {
    // The offline canvas does not preserve its drawing buffer. Read in the same animation frame.
    document.querySelector('#depth')?.dispatchEvent(new Event('input'));
    return new Promise(resolve => requestAnimationFrame(() => {
      const gl = el.getContext('webgl2');
      const pixel = new Uint8Array(4);
      gl.readPixels(el.width / 2, el.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      const [r, g, b, a] = pixel;
      resolve(gl.getError() === gl.NO_ERROR && a === 255 && r > 150 && g < 100 && b < 100);
    }));
  }, await canvas.elementHandle());
}

browserTest('Studio keeps the last good import and exports its actual layers into a working offline card', async (_, { page, origin }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + '/?card=1&mode=manual&display=slab&frame=ssr&depth=-3&thickness=8&foil=0&glow=0');
  const toggle = page.locator('.holo-nav[aria-pressed]');
  await toggle.click();
  await page.locator('.holo-return').waitFor({ state: 'detached' });
  const bounds = await toggle.boundingBox();
  assert.ok(bounds.x > 390 / 2 && bounds.x + bounds.width <= 390 && bounds.width <= 2 * bounds.height);
  await toggle.click();
  await page.locator('.holo-return').waitFor();

  const input = page.locator('.holo-studio input[type=file][accept]');
  const files = [
    { name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ name: 'Prism Set' })) },
    layer('character.png', [255, 0, 0, 255]),
    layer('background.png', [0, 255, 0, 255]),
    layer('ui.png', [255, 255, 0, 40]),
    layer('back.png', [0, 0, 255, 255]),
  ];
  await input.setInputFiles(files);
  const studio = page.locator('.holo-viewport canvas.block');
  await expectRedSubject(studio);
  await restoreContext(studio, 'webgl2');
  await expectRedSubject(studio);
  await input.setInputFiles([...files.slice(0, -1), { ...files.at(-1), buffer: Buffer.from('bad image') }]);
  await page.locator('[role=status][aria-live=polite]').filter({ hasNotText: 'Prism Set' }).waitFor();
  const html = await download(page, page.locator('.holo-export'));
  await page.goto('about:blank');
  await page.setContent(html.data.toString());
  assert.ok((await page.title()).includes('Prism Set'));
  const viewer = page.locator('canvas');
  await expectRedSubject(viewer);
  const backdrop = page.locator('.slab-backdrop img');
  const ui = page.locator('.front-glass img');
  const back = page.locator('.back img');
  const pixel = image => image.evaluate(async img => {
    await img.decode();
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(img, 0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  });
  assert.deepEqual(await pixel(backdrop), [0, 255, 0, 255]);
  assert.deepEqual(await pixel(ui), [255, 255, 0, 40]);
  assert.deepEqual(await pixel(back), [0, 0, 255, 255]);
  assert.equal(await backdrop.isVisible(), true);
  assert.equal(await ui.isVisible(), true);
  assert.equal(await back.isVisible(), false);
  const z = selector => page.locator(selector).evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m43);
  assert.ok(await z('.slab-backdrop') < await z('.char-plane'));
  await restoreContext(viewer, 'webgl2');
  await expectRedSubject(viewer);
  await page.locator('#flip').click();
  await back.waitFor();
  for (const front of [backdrop, ui, viewer]) assert.equal(await front.isVisible(), false);
  await page.locator('#reset').click();
  await page.locator('[data-mode=flat]').click();
  await backdrop.waitFor({ state: 'hidden' });
  await page.locator('[data-mode=slab]').click();
  await backdrop.waitFor();
  await expectRedSubject(viewer);
});

browserTest('flat offline cards keep translucent art over clear glass and fill opaque backings', async (_, { page }) => {
  const characterDataUrl = 'data:image/png;base64,' + layer('character.png', [255, 0, 0, 128]).buffer.toString('base64');
  for (const transparentAcrylic of [true, false]) {
    await page.goto('about:blank');
    await page.setContent(buildStandaloneHoloCardHtml({
      name: 'Crystal', displayMode: 'flat', transparentAcrylic, characterDataUrl,
      aspect: 1.4, depth: 0, foilPower: 0, contourGlow: 0,
    }));
    const alpha = await page.waitForFunction(() => {
      document.querySelector('#depth').dispatchEvent(new Event('input'));
      return new Promise(resolve => requestAnimationFrame(() => {
        const canvas = document.querySelector('canvas');
        const gl = canvas.getContext('webgl2');
        const pixel = new Uint8Array(4);
        gl.readPixels(canvas.width / 2, canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        resolve(pixel[3]);
      }));
    });
    const opacity = await alpha.jsonValue();
    if (transparentAcrylic) assert.ok(opacity > 128 && opacity < 255);
    else assert.equal(opacity, 255);
  }
});

browserTest('a clear slab stays transparent from either side and the viewer reports bad art', async (_, { page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const payload = {
    name: 'Crystal', displayMode: 'slab', aspect: 1.4, depth: 0, foilPower: 0, contourGlow: 0,
    characterDataUrl: 'data:image/png;base64,' + layer('character.png', [255, 0, 0, 255]).buffer.toString('base64'),
  };
  await page.setContent(buildStandaloneHoloCardHtml(payload));
  const viewer = page.locator('canvas');
  await expectRedSubject(viewer);
  await page.locator('#flip').click();
  await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.card')).transform).m11 < 0);
  assert.equal(await viewer.isVisible(), true);
  assert.equal(await page.locator('.back-fallback').isVisible(), false);
  await page.goto('about:blank');
  await page.setContent(buildStandaloneHoloCardHtml({ ...payload, characterDataUrl: 'data:image/png;base64,AAAA' }));
  await page.locator('#flip:disabled').waitFor();
  assert.ok(await page.locator('[role=status]').innerText());
});

browserTest('a disposed Holo renderer releases its program and leaves its canvas reusable', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    const { HoloCardWebGLRenderer } = await import('/src/engine/holoCardRenderer.ts');
    const canvas = document.createElement('canvas');
    const art = document.createElement('canvas');
    const ctx = art.getContext('2d');
    ctx.fillStyle = '#f00';
    ctx.fillRect(0, 0, art.width, art.height);
    const draw = {
      rotXDeg: 0, rotYDeg: 0, depth: 0, contourGlow: 0, foilPower: 0,
      live2dCanvas: null, useLive2dSubject: false, importedCharacter: art,
    };
    const first = new HoloCardWebGLRenderer(canvas);
    first.draw(draw);
    const gl = canvas.getContext('webgl2');
    const program = gl.getParameter(gl.CURRENT_PROGRAM);
    const height = canvas.height;
    first.dispose();
    first.dispose();
    first.setCardAspect(1.2);
    const unchanged = height === canvas.height;
    const second = new HoloCardWebGLRenderer(canvas);
    second.draw(draw);
    first.draw(draw);
    const pixel = new Uint8Array(4);
    gl.readPixels(canvas.width / 2, canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    second.dispose();
    return { released: !gl.isProgram(program), unchanged, pixel: [...pixel], error: gl.getError() };
  });
  assert.ok(result.released && result.unchanged);
  assert.equal(result.error, 0);
  assert.ok(result.pixel[0] > 150 && result.pixel[1] < 100 && result.pixel[2] < 100 && result.pixel[3] === 255);
});
