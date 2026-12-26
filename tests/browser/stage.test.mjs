import assert from 'node:assert/strict';
import { on } from 'node:events';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { OBS_PARAM_ORDER } from '../../src/types/obsBridge.ts';
import { browserTest } from '../helpers/browser.mjs';

const solo = '_~0.00~0.00~1.00~l';
const pair = '_~-0.34~0.00~1.00~l,langcore~0.34~0.00~1.00~l';
const storageKey = 'live2d-studio-stage-cast';

// Mount the shipped standalone pack at two distinct repository paths. All other
// origins remain blocked, so discovery, parsing, texture loading and retries run offline.
async function mountPackages(page, beforePack) {
  await page.route(/^https:\/\/raw\.githubusercontent\.com\/Studio\/(a|b)\/main\//, async route => {
    const [, , repo, , ...rest] = new URL(route.request().url()).pathname.split('/');
    const path = rest.join('/');
    if (path === 'pack.json') {
      await beforePack?.(repo);
    } else if (!/^model\/(?:parts\/)?[\w.-]+\.(?:json|webp|png)$/.test(path)) {
      return route.abort();
    }
    const local = path === 'pack.json' ? 'src/characters/langcore/pack.json' : 'public/' + path;
    return route.fulfill({
      path: fileURLToPath(new URL('../../' + local, import.meta.url)),
      headers: { 'Access-Control-Allow-Origin': '*' },
    });
  });
}

async function share(page) {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const url = new URL(await page.locator('dialog textarea[readonly]').inputValue());
  await page.keyboard.press('Escape');
  return url;
}

browserTest('a shared lead belongs to its exact package even with a same-name built-in and guest', async (_, { page, origin }) => {
  await mountPackages(page);
  const lead = 'gh:Studio/b:langcore';
  const cast = pair.replace('langcore', 'gh:Studio/a:langcore');
  await page.goto(origin + '/?' + new URLSearchParams({ pkg: 'Studio/a,Studio/b', char: lead, cast }));
  await page.locator('.character-trigger img[src*="/Studio/b/"]').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-stage-guest]')?.style.opacity === '1');
  const shared = await share(page);
  assert.equal(shared.searchParams.get('char'), lead);
  assert.equal(shared.searchParams.get('pkg'), 'Studio/a,Studio/b');
  assert.equal(shared.searchParams.get('cast'), cast);
});

browserTest('adding a guest before a package finishes keeps both the edit and the explicitly chosen built-in lead', async (_, { page, origin }) => {
  const { promise, resolve } = Promise.withResolvers();
  await mountPackages(page, () => promise);
  const cast = pair.replace('langcore', 'gh:Studio/a:langcore');
  await page.goto(origin + '/?' + new URLSearchParams({ pkg: 'Studio/a', char: 'langcore', cast }));
  await page.locator('[data-stage-cast-toggle]').first().click();
  await page.locator('[data-stage-cast-panel]').getByRole('button', { name: /LangCore/i }).click();
  await page.waitForFunction(key => localStorage.getItem(key)?.includes(',langcore~'), storageKey);
  resolve();
  await page.locator('[data-stage-add="gh:Studio/a:langcore"]').waitFor();
  const url = await share(page);
  assert.equal(url.searchParams.get('char'), 'langcore');
  assert.equal(url.searchParams.get('pkg'), 'Studio/a');
  assert.equal(url.searchParams.get('cast'), pair);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), pair);
  await page.locator('[data-accessory-library-toggle]').first().click();
  const hub = page.locator('[data-extension-hub]');
  await hub.getByRole('button', { name: /Installed/ }).click();
  await hub.getByRole('button', { name: 'Unload Repo' }).click();
  const afterUnload = await share(page);
  assert.equal(afterUnload.searchParams.has('pkg'), false);
  assert.equal(afterUnload.searchParams.has('accessories'), false);
  assert.equal(afterUnload.searchParams.get('cast'), pair);
});

browserTest('unloading clears only the saved matching repository and tolerates restricted storage', async (_, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    const { clearStoredAccessoryRepoOnUnload } = await import('/src/bridge/shareUrl.ts');
    const { ACCESSORY_REPO_STORAGE_KEY: key, parseGitHubRepoSpec } = await import('/src/accessories/githubAccessoryRepo.ts');
    localStorage.setItem(key, 'https://github.com/Studio/a');
    const clear = (storage, spec) => clearStoredAccessoryRepoOnUnload(storage, key, spec, s => parseGitHubRepoSpec(s)?.spec);
    const unrelated = clear(localStorage, 'Studio/b');
    const kept = localStorage.getItem(key);
    const removed = clear(localStorage, 'Studio/a');
    const iframe = document.createElement('iframe');
    iframe.sandbox = '';
    iframe.srcdoc = '<!doctype html>';
    const loaded = new Promise(resolve => { iframe.onload = resolve; });
    document.body.appendChild(iframe);
    await loaded;
    const restricted = clear(() => iframe.contentWindow.localStorage, 'Studio/a');
    return { unrelated, kept, removed, remaining: localStorage.getItem(key), restricted };
  });
  assert.deepEqual(result, {
    unrelated: false, kept: 'https://github.com/Studio/a', removed: true, remaining: null, restricted: false,
  });
});

browserTest('a package notice appears in Studio and stays out of the OBS capture', async (_, { page, origin }) => {
  await mountPackages(page);
  await page.addInitScript(() => {
    window.packageNotices = [];
    new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE && node.matches('[role="status"]')) {
            window.packageNotices.push(node.textContent);
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });
  for (const obs of ['0', '1']) {
    const cast = pair.replace('langcore', 'gh:Studio/a:langcore');
    await page.goto(origin + '/?' + new URLSearchParams({ pkg: 'Studio/a', char: 'langcore', cast, mode: 'manual', obs }));
    await page.waitForFunction(() => document.querySelector('[data-stage-guest]')?.style.opacity === '1');
    const notices = await page.evaluate(() => window.packageNotices);
    assert.equal(notices.some(text => text.includes('Studio/a')), obs === '0', JSON.stringify(notices));
  }
});

browserTest('a shared solo or unavailable guest never clears the recipient’s saved group', async (_, { page, origin }) => {
  await mountPackages(page);
  await page.goto(origin + '/?' + new URLSearchParams({ cast: pair }));
  await page.waitForFunction(key => localStorage.getItem(key) !== null, storageKey);
  for (const params of [{ cast: solo }, { cast: pair.replace('langcore', 'gh:Studio/a:missing'), pkg: 'Studio/a' }]) {
    await page.goto(origin + '/?' + new URLSearchParams(params));
    if (params.pkg) await page.locator('.character-trigger img[src*="/Studio/a/"]').waitFor();
    assert.equal((await share(page)).searchParams.get('cast'), solo);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), pair);
  }
  await page.goto(origin + '/');
  await page.locator('[data-stage-guest]').waitFor();
  assert.equal((await share(page)).searchParams.get('cast'), pair);
});

browserTest('a retry after a temporary package outage can recover every stored guest', async (_, { page, origin }) => {
  await mountPackages(page);
  const first = 'gh:Studio/a:langcore';
  const last = 'gh:Studio/b:langcore';
  const cast = pair.replace('langcore', first) + ',' + last + '~0.60~0.00~0.92~lm';
  await page.goto(origin + '/__blank');
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [storageKey, cast]);
  const offline = '**/Studio/b/main/pack.json';
  await page.route(offline, route => route.abort());
  await page.goto(origin + '/?pkg=Studio/b,Studio/a&char=langcore');
  await page.locator('[data-stage-guest]').waitFor();
  const partial = await share(page);
  assert.equal(partial.searchParams.get('cast'), pair.replace('langcore', first));
  assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), cast);
  await page.unroute(offline);
  await page.reload();
  await page.locator('[data-stage-guest]').nth(1).waitFor();
  assert.equal((await share(page)).searchParams.get('cast'), cast);
});

function observeStage(t, origin) {
  const obs = new WebSocket(origin.replace('http:', 'ws:') + '/ws/obs-mirror?role=obs');
  t.after(() => obs.terminate());
  const frames = on(obs, 'message', { signal: t.signal });
  return async accept => {
    for (;;) {
      const { value } = await frames.next();
      const message = JSON.parse(value[0].toString());
      if (accept(message)) return message;
    }
  };
}

browserTest('manual arrow edits accumulate while the lead mirrors the shared controls', async (t, { page, origin }) => {
  const cast = pair.replace('~l,', '~lm,');
  await page.goto(origin + '/?mode=manual&char=langcore&cast=' + cast);
  await page.waitForFunction(() => document.querySelector('[data-stage-guest]')?.style.opacity === '1');
  const receive = observeStage(t, origin);
  const index = OBS_PARAM_ORDER.indexOf('ParamAngleZ');
  async function controlForTilt(angle) {
    const message = await receive(m => m.type === 'frame:params' && m.frame.params[index] === angle);
    return message.frame.control[index];
  }
  const roll = page.locator('[data-parameter=ParamAngleZ] input');
  for (const value of [0.5, 1, 1.5, 2]) {
    await roll.press('ArrowRight');
    assert.equal(await controlForTilt(-value), value);
    assert.equal(Number(await roll.inputValue()), value);
  }
  await page.locator('[data-stage-cast-toggle]').first().press('Enter');
  await page.locator('[data-stage-actor="main"]').getByRole('button', { name: 'Mirror motion' }).press('Enter');
  assert.equal(await controlForTilt(2), 2);
  assert.equal(Number(await roll.inputValue()), 2);
});

browserTest('two actors look inward at a real pointer between them, even in Eyes Only', async (t, { page, origin }) => {
  const cast = '_~-0.45~0.25~1~l,langcore~0.34~-0.2~1~l';
  await page.setViewportSize({ width: 1080, height: 720 });
  await page.goto(origin + '/?mode=cursor&char=langcore&zoom=0.8&panX=0&panY=0&cast=' + cast);
  await page.waitForFunction(() => document.querySelector('[data-stage-guest]')?.style.opacity === '1');
  const receive = observeStage(t, origin);
  const x = OBS_PARAM_ORDER.indexOf('ParamEyeBallX');
  const y = OBS_PARAM_ORDER.indexOf('ParamEyeBallY');
  const yaw = OBS_PARAM_ORDER.indexOf('ParamAngleX');
  await page.mouse.move(920, 500);
  await receive(m => m.type === 'frame:params' && m.frame.control?.[yaw] > 4);
  await page.mouse.move(540, 211);
  await page.keyboard.press('e');
  const { frame } = await receive(m => m.type === 'frame:params' && m.frame.cursorEyesOnly && m.frame.params[yaw] === 0);
  assert.ok(frame.params[x] > 0 && frame.params[y] < 0);
  // Bind the actual guest pose into the next snapshot without moving the pointer.
  await page.locator('[data-stage-cast-toggle]').first().press('Enter');
  await page.locator('[data-stage-actor]:not([data-stage-actor="main"])').getByRole('button', { name: 'Linked to controls' }).press('Enter');
  const { state } = await receive(m => m.type === 'state:sync' && m.state.stageCast.guests[0]?.heldPose);
  const guest = state.stageCast.guests[0].heldPose;
  assert.ok(guest[x] < 0 && guest[y] > 0);
  assert.equal(guest[yaw], 0);
});

browserTest('Eyes Only stops head and body movement on a shared stage and can be turned off', async (_, { page, origin }) => {
  await page.goto(origin + '/');
  // Keep the cursor stationary so the add-guest gesture cannot drive the head pose.
  await page.locator('[data-stage-cast-toggle]').first().press('Enter');
  await page.locator('[data-stage-cast-panel]').getByRole('button', { name: /LangCore/i }).press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-stage-guest]')?.style.opacity === '1');
  await page.keyboard.press('Escape');
  await page.locator('[data-stage-cast-panel]').waitFor({ state: 'hidden' });
  await page.evaluate(() => window.__studioDemo.setCursorTarget(0, 0));
  const moving = () => page.waitForFunction(() => window.__studioDemo.getMusicStats().bodyAngleX > 1);
  await moving();
  await page.keyboard.press('e');
  await page.getByRole('button', { name: 'Eyes Only', pressed: true }).waitFor();
  await page.waitForFunction(() => {
    const { angleZ, bodyAngleX } = window.__studioDemo.getMusicStats();
    return Math.abs(angleZ) < 0.01 && Math.abs(bodyAngleX) < 0.01;
  });
  await page.keyboard.press('e');
  await page.getByRole('button', { name: 'Eyes Only', pressed: false }).waitFor();
  await moving();
});
