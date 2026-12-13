import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertValidCloudflareHeaders,
  matchCloudflarePath,
  resolveCloudflareHeaders,
  validateCloudflareHeaders,
} from '../scripts/deploy/cfHeaders.mjs';

const PUBLIC_HEADERS_PATH = fileURLToPath(new URL('../public/_headers', import.meta.url));

test('public/_headers satisfies Cloudflare merge-semantics invariants', () => {
  const content = fs.readFileSync(PUBLIC_HEADERS_PATH, 'utf8');
  const { rules } = assertValidCloudflareHeaders(content);

  const optWebpHeaders = resolveCloudflareHeaders(rules, '/assets/opt/model/parts/face.12345678.webp');
  assert.equal(optWebpHeaders.get('cache-control')?.length, 1);
  assert.match(optWebpHeaders.get('cache-control')[0], /\bimmutable\b/i);
  assert.equal(optWebpHeaders.get('x-content-type-options')?.[0], 'nosniff');

  const rootHeaders = resolveCloudflareHeaders(rules, '/');
  assert.equal(rootHeaders.get('cache-control'), undefined);

  const rigHeaders = resolveCloudflareHeaders(rules, '/model/rig.json');
  assert.equal(rigHeaders.get('cache-control'), undefined);

  const zipHeaders = resolveCloudflareHeaders(rules, '/downloads/langcore-source.zip');
  assert.equal(zipHeaders.get('cache-control')?.length, 1);
  assert.doesNotMatch(zipHeaders.get('cache-control')[0], /\bimmutable\b/i);
});

test('Cloudflare path matcher handles * splats and :param segments accurately', () => {
  assert.equal(matchCloudflarePath('/assets/*', '/assets/app.abc123.js'), true);
  assert.equal(matchCloudflarePath('/assets/*', '/assets/opt/model/parts/face.12345678.webp'), true);
  assert.equal(matchCloudflarePath('/assets/*', '/assets2/app.js'), false);

  assert.equal(matchCloudflarePath('/characters/:id/rig.json', '/characters/seria/rig.json'), true);
  assert.equal(matchCloudflarePath('/characters/:id/rig.json', '/characters/seria/parts/face.png'), false);
  assert.equal(matchCloudflarePath('/characters/:id/*', '/characters/seria/parts/face.png'), true);
});

test('validator rejects Cache-Control on /* and duplicate Cache-Control merge conflicts', () => {
  const duplicateViaCatchAll = `
/*
  X-Content-Type-Options: nosniff
  Cache-Control: public, max-age=60

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`;
  const res1 = validateCloudflareHeaders(duplicateViaCatchAll);
  assert.equal(res1.valid, false);
  assert.ok(res1.errors.some((e) => e.includes('Catch-all rule "/*"')));
  assert.ok(res1.errors.some((e) => e.includes('merged Cache-Control headers')));

  const overlappingAssetBlocks = `
/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/assets/opt/*
  Cache-Control: public, max-age=31536000, immutable
`;
  const res2 = validateCloudflareHeaders(overlappingAssetBlocks);
  assert.equal(res2.valid, false);
  assert.ok(res2.errors.some((e) => e.includes('/assets/opt/model/parts/face.12345678.webp') && e.includes('2 merged Cache-Control')));
});

test('validator rejects immutable on unversioned paths', () => {
  const immutableRig = `
/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/model/rig.json
  Cache-Control: public, max-age=31536000, immutable
`;
  const res1 = validateCloudflareHeaders(immutableRig);
  assert.equal(res1.valid, false);
  assert.ok(res1.errors.some((e) => e.includes('immutable') && e.includes('/model/rig.json')));

  const immutableDownloads = `
/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/downloads/*
  Cache-Control: public, max-age=86400, immutable
`;
  const res2 = validateCloudflareHeaders(immutableDownloads);
  assert.equal(res2.valid, false);
  assert.ok(res2.errors.some((e) => e.includes('immutable') && e.includes('/downloads')));
});

test('resolver honors Cloudflare ! Header detach syntax', () => {
  const withDetach = `
/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/assets/special.js
  ! Cache-Control
  Cache-Control: public, max-age=60
`;
  const res = validateCloudflareHeaders(withDetach);
  assert.equal(res.valid, true, res.errors.join('\n'));
  const special = resolveCloudflareHeaders(res.rules, '/assets/special.js');
  assert.deepEqual(special.get('cache-control'), ['public, max-age=60']);
});
