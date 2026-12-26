import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import {
  createRetryableLazy,
  extractFailedModuleUrl,
  LAZY_CHUNK_COPY,
  withChunkRetryQuery,
} from '../src/components/lazyChunkLoader.ts';

test('retry preserves the original query and accepts only same-origin JS module URLs', () => {
  const base = 'http://127.0.0.1:4189/';
  const url = new URL('assets/panel.js?v=1', base).href;
  const failure = (target) => new TypeError('Failed to fetch dynamically imported module: ' + target);
  assert.equal(extractFailedModuleUrl(failure(url), base), url);
  assert.equal(extractFailedModuleUrl(failure('https://example.org/panel.js'), base), null);
  assert.equal(extractFailedModuleUrl(failure(base + 'index.html'), base), null);
  assert.equal(withChunkRetryQuery(withChunkRetryQuery(url, 1), 2), url + '&chunk_retry=2');
});

test('a rejected React.lazy import recovers on the next attempt without reloading', async () => {
  let specifier = './missing-lazy-chunk.js';
  const loader = createRetryableLazy(async () => ({ default: (await import(specifier)).ShieldAlert }));
  const render = () => renderToReadableStream(createElement(loader.getComponent()), {
    onError: error => error.code,
  });
  await assert.rejects(render, { code: 'ERR_MODULE_NOT_FOUND' });
  specifier = 'lucide-react';
  loader.reset();
  const html = await new Response(await render()).text();
  assert.match(html, /<svg\b/);
});

test('all Studio locales include retry, privacy and reload confirmation messages', () => {
  const keys = ['loading', 'errorTitle', 'errorBody', 'staleChunkHint', 'privacySafeNote',
    'reloadConfirmTitle', 'reloadConfirmBody', 'reloadConfirmAction', 'reloadCancelAction', 'retry', 'reload', 'dismiss'];
  for (const locale of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']) {
    const copy = LAZY_CHUNK_COPY[locale];
    for (const key of keys) assert.ok(copy[key].trim(), locale + '.' + key);
    assert.notEqual(copy.retry, copy.reload);
    assert.notEqual(copy.reloadCancelAction, copy.reloadConfirmAction);
  }
});
