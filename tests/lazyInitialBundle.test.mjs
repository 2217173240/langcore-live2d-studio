import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  createRetryableLazy,
  extractFailedModuleUrl,
  LAZY_CHUNK_COPY,
  withChunkRetryQuery,
} from '../src/components/lazyChunkLoader.ts';
import { createLazyChunkFixtureServer } from '../scripts/qa/lazy-chunk-fixture.mjs';

const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const boundarySource = readFileSync(
  new URL('../src/components/LazyChunkBoundary.tsx', import.meta.url),
  'utf8'
);

const LOCALES = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko'];

test('createRetryableLazy busts same-origin failed module URL on retry and rejects cross-origin URLs', async () => {
  const baseHref = 'http://127.0.0.1:4189/';
  const failedUrl = 'http://127.0.0.1:4189/assets/PrivacyConfirmDialog-abc.js';
  assert.equal(
    extractFailedModuleUrl(new TypeError(`Failed to fetch dynamically imported module: ${failedUrl}`), baseHref),
    failedUrl
  );
  assert.equal(
    extractFailedModuleUrl(new TypeError('Failed to fetch dynamically imported module: https://evil.example/a.js'), baseHref),
    null
  );
  assert.equal(
    withChunkRetryQuery(failedUrl, 1),
    'http://127.0.0.1:4189/assets/PrivacyConfirmDialog-abc.js?chunk_retry=1'
  );

  let loaderCalls = 0;
  const importedUrls = [];
  const PrivacyComp = () => null;

  const fakeLazy = (factory) => {
    let cachedPromise = null;
    return {
      load() {
        cachedPromise ??= factory();
        return cachedPromise;
      },
    };
  };

  const retryable = createRetryableLazy(
    async () => {
      loaderCalls += 1;
      throw new TypeError(`Failed to fetch dynamically imported module: ${failedUrl}`);
    },
    {
      exportName: 'PrivacyConfirmDialog',
      lazyImpl: fakeLazy,
      baseHref,
      importUrl: async (url) => {
        importedUrls.push(url);
        return { PrivacyConfirmDialog: PrivacyComp };
      },
    }
  );

  assert.equal(retryable.getAttempt(), 0);
  const firstComp = retryable.getComponent();
  await assert.rejects(() => firstComp.load(), /Failed to fetch dynamically imported module/);
  assert.equal(loaderCalls, 1);

  // reset() creates a fresh wrapper and retries via cache-busted same-origin URL
  const secondComp = retryable.reset();
  assert.equal(retryable.getAttempt(), 1);
  assert.notEqual(secondComp, firstComp);
  const mod = await secondComp.load();
  assert.equal(mod.default, PrivacyComp);
  assert.deepEqual(importedUrls, [`${failedUrl}?chunk_retry=1`]);
});

test('LAZY_CHUNK_COPY covers all 5 Studio locales with separated retry/reload messaging and explicit reload confirmation copy', () => {
  const requiredKeys = [
    'loading',
    'errorTitle',
    'errorBody',
    'staleChunkHint',
    'privacySafeNote',
    'reloadConfirmTitle',
    'reloadConfirmBody',
    'reloadConfirmAction',
    'reloadCancelAction',
    'retry',
    'reload',
    'dismiss',
  ];
  for (const locale of LOCALES) {
    const entry = LAZY_CHUNK_COPY[locale];
    assert.ok(entry, `Missing LAZY_CHUNK_COPY for locale ${locale}`);
    for (const key of requiredKeys) {
      assert.equal(typeof entry[key], 'string', `Expected string ${locale}.${key}`);
      assert.ok(entry[key].trim().length > 0, `Expected non-empty ${locale}.${key}`);
    }
  }
  // Ensure English copy explicitly distinguishes retry preserving edits from reload discarding unsaved changes
  assert.match(LAZY_CHUNK_COPY.en.errorBody, /Retry keeps/i);
  assert.match(LAZY_CHUNK_COPY.en.errorBody, /discards unsaved/i);
  assert.match(LAZY_CHUNK_COPY.en.reloadConfirmBody, /discards unsaved/i);
});

test('App.tsx wraps all lazy-split chrome and dialogs in LazyChunkBoundary with visible loading, retry, and privacy-safe recovery', () => {
  // No eager runtime imports for mobile shell or closed-by-default dialogs
  assert.doesNotMatch(appSource, /import\s*\{[^}]*\bMobileStudioChrome\b[^}]*\}\s*from\s*'\.\/components\/MobileStudioChrome'/);
  assert.doesNotMatch(appSource, /import\s*\{[^}]*\bCubismExportDialog\b[^}]*\}\s*from\s*'\.\/components\/CubismExportDialog'/);
  assert.doesNotMatch(appSource, /import\s*\{[^}]*\bPrivacyConfirmDialog\b[^}]*\}\s*from\s*'\.\/components\/PrivacyConfirmDialog'/);
  assert.doesNotMatch(appSource, /import\s*\{[^}]*\bShortcutHelpModal\b[^}]*\}\s*from\s*'\.\/components\/ShortcutHelpModal'/);

  // Retryable lazy loaders and local LazyChunkBoundary are wired (never bare Suspense fallback={null})
  assert.match(appSource, /const mobileStudioChromeLoader = createRetryableLazy\(/);
  assert.match(appSource, /const cubismExportDialogLoader = createRetryableLazy\(/);
  assert.match(appSource, /const privacyConfirmDialogLoader = createRetryableLazy\(/);
  assert.match(appSource, /const shortcutHelpModalLoader = createRetryableLazy\(/);

  // Privacy dialog keeps safetyNote and only disables privacyMode inside handleConfirmPrivacyOff
  assert.match(appSource, /safetyNote=\{LAZY_CHUNK_COPY\[locale\]\.privacySafeNote\}/);
  assert.match(appSource, /onDismiss=\{handleCancelPrivacyOff\}/);
  assert.match(appSource, /onDismiss=\{handleCloseCubismExport\}/);
  assert.match(appSource, /onDismiss=\{handleCloseShortcuts\}/);

  // LazyChunkBoundary exposes visible loading status, stale-chunk hint, and explicit two-step reload confirmation
  assert.match(boundarySource, /data-lazy-chunk-state="loading"/);
  assert.match(boundarySource, /data-lazy-chunk-state="error"/);
  assert.match(boundarySource, /data-lazy-chunk-reload-confirm=/);
  assert.match(boundarySource, /data-lazy-chunk-stale-hint="true"/);
  assert.match(boundarySource, /onClick=\{this\.handleRequestReload\}/);
  assert.match(boundarySource, /onClick=\{this\.handleConfirmReload\}/);
  assert.match(boundarySource, /role="status"/);
  assert.match(boundarySource, /role="alert"/);
  assert.doesNotMatch(boundarySource, /fallback=\{null\}/);
});

test('stale deleted deploy chunk remains 404 across ?chunk_retry attempts without faking recovery', async () => {
  const baseHref = 'http://127.0.0.1:4189/';
  const staleUrl = 'http://127.0.0.1:4189/assets/PrivacyConfirmDialog-deletedhash.js';
  const attemptedUrls = [];

  const fakeLazy = (factory) => {
    let cached = null;
    return {
      load() {
        cached ??= factory();
        return cached;
      },
    };
  };

  const retryable = createRetryableLazy(
    async () => {
      throw new TypeError(`Failed to fetch dynamically imported module: ${staleUrl}`);
    },
    {
      exportName: 'PrivacyConfirmDialog',
      lazyImpl: fakeLazy,
      baseHref,
      importUrl: async (url) => {
        attemptedUrls.push(url);
        throw new TypeError(`Failed to fetch dynamically imported module: ${url}`);
      },
    }
  );

  await assert.rejects(() => retryable.getComponent().load(), /deletedhash\.js/);
  retryable.reset();
  await assert.rejects(() => retryable.getComponent().load(), /chunk_retry=1/);
  retryable.reset();
  await assert.rejects(() => retryable.getComponent().load(), /chunk_retry=2/);
  assert.deepEqual(attemptedUrls, [
    `${staleUrl}?chunk_retry=1`,
    `${staleUrl}?chunk_retry=2`,
  ]);

  // Fixture server with remaining: null keeps returning 404 for both base URL and query retries
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live2d-lazy-stale-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<!doctype html><html><body>ok</body></html>');
    const fixture = createLazyChunkFixtureServer({
      distDir: tmpDir,
      initialRules: [{ match: 'PrivacyConfirmDialog', status: 404 }],
    });
    const { url } = await fixture.listen(0);
    try {
      const r0 = await fetch(`${url}/assets/PrivacyConfirmDialog-deletedhash.js`);
      const r1 = await fetch(`${url}/assets/PrivacyConfirmDialog-deletedhash.js?chunk_retry=1`);
      const r2 = await fetch(`${url}/assets/PrivacyConfirmDialog-deletedhash.js?chunk_retry=2`);
      assert.equal(r0.status, 404);
      assert.equal(r1.status, 404);
      assert.equal(r2.status, 404);
    } finally {
      await fixture.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('lazy-chunk fixture server injects one-shot 404 failures, delays, and recovers cleanly on retry', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live2d-lazy-fixture-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<!doctype html><html><body>ok</body></html>');
    fs.writeFileSync(
      path.join(tmpDir, 'assets', 'PrivacyConfirmDialog-test.js'),
      'export const PrivacyConfirmDialog = () => null;'
    );
    fs.writeFileSync(
      path.join(tmpDir, 'assets', 'ShortcutHelpModal-test.js'),
      'export const ShortcutHelpModal = () => null;'
    );

    const fixture = createLazyChunkFixtureServer({ distDir: tmpDir });
    const { url } = await fixture.listen(0);
    try {
      // Configure 404 once for PrivacyConfirmDialog and 60ms delay for ShortcutHelpModal
      const cfgRes = await fetch(`${url}/__fixture/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rules: [
            { match: 'PrivacyConfirmDialog', status: 404, remaining: 1 },
            { match: 'ShortcutHelpModal', status: 200, delayMs: 60, remaining: 1 },
          ],
        }),
      });
      assert.equal(cfgRes.status, 200);

      // First request to PrivacyConfirmDialog fails with 404, second (retry) succeeds with 200
      const failRes = await fetch(`${url}/assets/PrivacyConfirmDialog-test.js`);
      assert.equal(failRes.status, 404);
      const retryRes = await fetch(`${url}/assets/PrivacyConfirmDialog-test.js`);
      assert.equal(retryRes.status, 200);
      assert.match(await retryRes.text(), /PrivacyConfirmDialog/);

      // Slow chunk delays before returning 200
      const t0 = Date.now();
      const slowRes = await fetch(`${url}/assets/ShortcutHelpModal-test.js`);
      const elapsed = Date.now() - t0;
      assert.equal(slowRes.status, 200);
      assert.ok(elapsed >= 45, `Expected delayed chunk >= 45ms, got ${elapsed}ms`);

      const logRes = await fetch(`${url}/__fixture/log`);
      const log = await logRes.json();
      assert.equal(log.requests.length, 3);
      assert.equal(log.requests[0].status, 404);
      assert.equal(log.requests[1].status, 200);
      assert.equal(log.requests[2].delayMs, 60);
    } finally {
      await fixture.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
