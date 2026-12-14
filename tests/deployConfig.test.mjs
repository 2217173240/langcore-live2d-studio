import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HEADERS_PATH = fileURLToPath(new URL('../public/_headers', import.meta.url));
const WRANGLER_PATH = fileURLToPath(new URL('../config/wrangler.jsonc', import.meta.url));

function parseCloudflareHeaders(text) {
  const blocks = new Map();
  let currentPath = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (!/^\s/.test(rawLine)) {
      currentPath = trimmed;
      if (!blocks.has(currentPath)) {
        blocks.set(currentPath, []);
      }
    } else {
      assert.ok(currentPath !== null, `Header line appeared before any route rule: ${rawLine}`);
      const colonIdx = trimmed.indexOf(':');
      assert.ok(colonIdx > 0, `Malformed header line under ${currentPath}: ${rawLine}`);
      const name = trimmed.slice(0, colonIdx).trim();
      const value = trimmed.slice(colonIdx + 1).trim();
      blocks.get(currentPath).push({ name, value });
    }
  }

  return blocks;
}

test('public/_headers enforces cache invariants for /*, /assets/*, and /downloads/*', () => {
  const content = readFileSync(HEADERS_PATH, 'utf8');
  const blocks = parseCloudflareHeaders(content);

  assert.ok(blocks.has('/*'), 'public/_headers must define a /* rule');
  const rootHeaders = blocks.get('/*');
  const rootCacheControl = rootHeaders.filter((h) => h.name.toLowerCase() === 'cache-control');
  assert.deepEqual(
    rootCacheControl,
    [],
    'public/_headers must not attach Cache-Control to /* (HTML & assets must keep distinct cache policies)'
  );

  assert.ok(blocks.has('/assets/*'), 'public/_headers must define a /assets/* rule');
  const assetsCache = blocks
    .get('/assets/*')
    .find((h) => h.name.toLowerCase() === 'cache-control');
  assert.ok(assetsCache, '/assets/* must declare Cache-Control');
  assert.match(assetsCache.value, /\bimmutable\b/i, '/assets/* Cache-Control must include immutable');

  const downloadRoutes = [...blocks.entries()].filter(
    ([route]) => route === '/downloads/*' || route.startsWith('/downloads/')
  );
  assert.ok(downloadRoutes.length > 0, 'public/_headers must define /downloads/* cache rules');
  for (const [route, headers] of downloadRoutes) {
    const cacheHeader = headers.find((h) => h.name.toLowerCase() === 'cache-control');
    assert.ok(cacheHeader, `${route} must declare Cache-Control`);
    assert.match(
      cacheHeader.value,
      /\bmust-revalidate\b/i,
      `${route} Cache-Control must include must-revalidate`
    );
  }
});

test('config/wrangler.jsonc keeps SPA fallback and worker-first /api/* routing', (t) => {
  if (!existsSync(WRANGLER_PATH)) {
    t.skip('config/wrangler.jsonc is not present in this snapshot');
    return;
  }

  const raw = readFileSync(WRANGLER_PATH, 'utf8');
  const { config, error } = ts.parseConfigFileTextToJson(WRANGLER_PATH, raw);
  assert.equal(error, undefined, `Failed to parse config/wrangler.jsonc: ${error?.messageText}`);

  assert.equal(
    config?.assets?.not_found_handling,
    'single-page-application',
    'wrangler.jsonc assets.not_found_handling must be "single-page-application"'
  );
  assert.ok(
    Array.isArray(config?.assets?.run_worker_first) &&
      config.assets.run_worker_first.includes('/api/*'),
    'wrangler.jsonc assets.run_worker_first must include "/api/*"'
  );
});
