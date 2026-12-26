import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('the built-in SDK sends its session and settles outstanding requests on timeout and pagehide', async (_t, { page, origin }) => {
  await page.goto(origin + '/__blank');
  await page.evaluate(async () => {
    const { buildSandboxedPluginSrcdoc } = await import('/src/plugins/pluginSandboxBridge.ts');
    const frame = document.createElement('iframe');
    frame.sandbox = 'allow-scripts';
    frame.srcdoc = buildSandboxedPluginSrcdoc('', 'empty.html', 'dark', 'studio-session');
    document.body.append(frame);
  });
  const frame = page.frameLocator('iframe').locator('body');
  const directives = await frame.evaluate(() => {
    const policy = document.querySelector('meta[http-equiv="Content-Security-Policy"]').content;
    return policy.split(';').map((directive) => directive.trim());
  });
  for (const required of ["default-src 'none'", "base-uri 'none'", "form-action 'none'"]) {
    assert.ok(directives.includes(required), required);
  }
  const message = page.evaluate(() => new Promise((resolve) => {
    const listener = (event) => {
      if (event.source !== document.querySelector('iframe').contentWindow) return;
      window.removeEventListener('message', listener);
      resolve(event.data);
    };
    window.addEventListener('message', listener);
  }));
  const timeout = await frame.evaluate(() => window.LangCore.getParams().catch((e) => e.message));
  const request = await message;
  assert.equal(request.sessionId, 'studio-session');
  assert.equal(request.method, 'params.get');
  assert.match(timeout, /timed out/i);
  const closed = await frame.evaluate(() => {
    const pending = window.LangCore.getParams().catch((e) => e.message);
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    return pending;
  });
  assert.match(closed, /session ended/i);
});

browserTest('the dispatcher reads current browser storage, including external changes and browser quota failures', async (_t, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    const { createPluginRpcDispatcher, clearRepoPluginStorage } = await import('/src/plugins/pluginSandboxBridge.ts');
    const dispatcher = createPluginRpcDispatcher({
      repoSpec: 'local/demo', id: 'clock', key: 'local/demo:plugin:clock', permissions: ['storage:scoped'],
    }, { storage: () => localStorage });
    const write = (key, value) => dispatcher.handleMessage({
      protocol: 'langcore-plugin-rpc/v1', id: 'save', method: 'storage.set', payload: { key, value },
    });
    const first = write('a', 'x'.repeat(20000)).ok;
    const removed = clearRepoPluginStorage(localStorage, 'local/demo');
    const second = write('b', 'y'.repeat(20000)).ok;
    const invalid = clearRepoPluginStorage(localStorage, 'local/demo:clock');
    const remaining = clearRepoPluginStorage(localStorage, 'local/demo');
    // Fill this isolated browser context down to a fraction of a single scoped write.
    let size = 1024 * 1024;
    for (let i = 0; i < 32 && size >= 1024; i++) {
      try { localStorage.setItem('data-' + i, 'x'.repeat(size)); }
      catch (err) { if (err.name !== 'QuotaExceededError') throw err; size /= 2; }
    }
    const full = write('c', 'z'.repeat(20000));
    localStorage.clear();
    return { first, removed, second, invalid, remaining, full, retry: write('c', 'restored').ok };
  });
  assert.equal(result.first, true);
  assert.equal(result.removed, 1);
  assert.equal(result.second, true);
  assert.equal(result.invalid, 0);
  assert.equal(result.remaining, 1);
  assert.equal(result.full.ok, false);
  assert.match(result.full.error, /quota exceeded/i);
  assert.equal(result.retry, true);
});
