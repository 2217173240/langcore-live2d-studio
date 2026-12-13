import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PUBLIC_HEADERS_PATH = fileURLToPath(new URL('../public/_headers', import.meta.url));

export const REPRESENTATIVE_PATHS = [
  '/',
  '/index.html',
  '/assets/app.abc123.js',
  '/assets/opt/model/parts/face.12345678.webp',
  '/assets/opt/characters/seria/parts/face_base.deadbeef.webp',
  '/downloads/langcore-source.zip',
  '/downloads/README.txt',
  '/model/rig.json',
  '/model/parts/face.png',
  '/characters/seria/rig.json',
  '/characters/seria/parts/face_base.png',
];

const IMMUTABLE_DIRECTIVE_RE = /(?:^|[,\s])immutable(?:$|[,\s;])/i;

/**
 * Parse a Cloudflare Pages / Workers Static Assets `_headers` file into rule blocks.
 * Supports path rules, `Name: Value` header additions, and `! Name` detach directives.
 */
export function parseCloudflareHeaders(content) {
  const lines = String(content).split(/\r?\n/);
  const rules = [];
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const isIndented = /^[ \t]+/.test(raw);
    if (!isIndented) {
      current = { line: i + 1, pattern: trimmed, headers: [] };
      rules.push(current);
      continue;
    }

    if (!current) {
      throw new Error(`Orphaned header directive on line ${i + 1}: "${trimmed}"`);
    }

    if (trimmed.startsWith('!')) {
      const name = trimmed.slice(1).trim();
      if (!name) {
        throw new Error(`Empty detach header directive on line ${i + 1}`);
      }
      current.headers.push({ line: i + 1, name, value: null, detach: true });
      continue;
    }

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) {
      throw new Error(`Malformed header line ${i + 1}: "${trimmed}"`);
    }
    const name = trimmed.slice(0, colonIdx).trim();
    const value = trimmed.slice(colonIdx + 1).trim();
    current.headers.push({ line: i + 1, name, value, detach: false });
  }

  return rules;
}

/**
 * Match a Cloudflare `_headers` URL pattern (supporting `*` splats and `:param` path segments)
 * against a request pathname.
 */
export function matchCloudflarePath(pattern, pathname) {
  const cleanPath = pathname.split(/[?#]/, 1)[0];
  let cleanPattern = pattern.trim();

  // Optional scheme+host prefix in CF _headers; strip if present for path-only matching.
  if (/^https?:\/\//i.test(cleanPattern)) {
    try {
      cleanPattern = new URL(cleanPattern).pathname;
    } catch {
      return false;
    }
  }

  let regexSrc = '^';
  for (let i = 0; i < cleanPattern.length; ) {
    const ch = cleanPattern[i];
    if (ch === '*') {
      regexSrc += '.*';
      i++;
      continue;
    }
    if (ch === ':' && (i === 0 || cleanPattern[i - 1] === '/')) {
      let j = i + 1;
      while (j < cleanPattern.length && /[A-Za-z0-9_-]/.test(cleanPattern[j])) {
        j++;
      }
      if (j > i + 1) {
        regexSrc += '[^/]+';
        i = j;
        continue;
      }
    }
    regexSrc += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    i++;
  }
  regexSrc += '$';

  return new RegExp(regexSrc).test(cleanPath);
}

/**
 * Resolve effective headers for a pathname using Cloudflare's additive merge semantics:
 * matching blocks are applied in order; `Name: Value` appends a header entry, and
 * `! Name` removes prior entries for that header name.
 */
export function resolveCloudflareHeaders(rules, pathname) {
  const resolved = new Map();

  for (const rule of rules) {
    if (!matchCloudflarePath(rule.pattern, pathname)) continue;
    for (const op of rule.headers) {
      const key = op.name.toLowerCase();
      if (op.detach) {
        resolved.delete(key);
      } else {
        const list = resolved.get(key) ?? [];
        list.push(op.value);
        resolved.set(key, list);
      }
    }
  }

  return resolved;
}

function isVersionedAssetsPath(pathname) {
  return pathname.startsWith('/assets/');
}

function isVersionedAssetsPattern(pattern) {
  return pattern === '/assets/*' || pattern.startsWith('/assets/');
}

function synthesizeSamplePathFromPattern(pattern) {
  const clean = pattern.trim();
  if (!clean.startsWith('/')) return null;
  return clean
    .replace(/:([A-Za-z0-9_-]+)/g, 'sample')
    .replace(/\*/g, 'sample');
}

/**
 * Validate Cloudflare `_headers` merge semantics:
 * 1. Catch-all `/*` MUST NOT set `Cache-Control`.
 * 2. Every matched path receives AT MOST ONE `Cache-Control` header across all matching blocks.
 * 3. `immutable` ONLY appears on versioned/hashed `/assets/*` paths, NEVER on unversioned paths.
 * 4. Content-hashed `/assets/opt/...webp` paths inherit `immutable` via `/assets/*`.
 */
export function validateCloudflareHeaders(content, options = {}) {
  const errors = [];
  let rules;
  try {
    rules = parseCloudflareHeaders(content);
  } catch (err) {
    return { valid: false, rules: [], errors: [err instanceof Error ? err.message : String(err)] };
  }

  // Rule-level checks
  for (const rule of rules) {
    const cacheControls = rule.headers.filter((h) => !h.detach && h.name.toLowerCase() === 'cache-control');
    if (rule.pattern === '/*' && cacheControls.length > 0) {
      errors.push(
        `Catch-all rule "/*" (line ${rule.line}) must not set Cache-Control; Cloudflare merges headers across matching blocks.`,
      );
    }
    for (const cc of cacheControls) {
      if (IMMUTABLE_DIRECTIVE_RE.test(cc.value) && !isVersionedAssetsPattern(rule.pattern)) {
        errors.push(
          `Rule "${rule.pattern}" (line ${cc.line}) sets "immutable" on an unversioned path pattern (only /assets/* may be immutable).`,
        );
      }
    }
  }

  const pathsToCheck = new Set(options.paths ?? REPRESENTATIVE_PATHS);
  for (const rule of rules) {
    const sample = synthesizeSamplePathFromPattern(rule.pattern);
    if (sample) pathsToCheck.add(sample);
  }

  for (const pathname of pathsToCheck) {
    const headers = resolveCloudflareHeaders(rules, pathname);
    const cacheControls = headers.get('cache-control') ?? [];
    if (cacheControls.length > 1) {
      errors.push(
        `Path "${pathname}" receives ${cacheControls.length} merged Cache-Control headers (${JSON.stringify(cacheControls)}); at most 1 is allowed.`,
      );
    }
    const hasImmutable = cacheControls.some((v) => IMMUTABLE_DIRECTIVE_RE.test(v));
    if (hasImmutable && !isVersionedAssetsPath(pathname)) {
      errors.push(`Unversioned path "${pathname}" must not receive immutable Cache-Control (${JSON.stringify(cacheControls)}).`);
    }
  }

  // Verify optimized WebP assets under /assets/opt/ inherit immutable from /assets/*
  const optWebpSamples = [
    '/assets/opt/model/parts/face.12345678.webp',
    '/assets/opt/characters/seria/parts/face_base.deadbeef.webp',
  ];
  for (const samplePath of optWebpSamples) {
    const headers = resolveCloudflareHeaders(rules, samplePath);
    const cacheControls = headers.get('cache-control') ?? [];
    if (cacheControls.length !== 1 || !IMMUTABLE_DIRECTIVE_RE.test(cacheControls[0])) {
      errors.push(
        `Optimized hashed asset "${samplePath}" must inherit a single immutable Cache-Control header, got ${JSON.stringify(cacheControls)}.`,
      );
    }
  }

  return { valid: errors.length === 0, rules, errors };
}

export function assertValidCloudflareHeaders(content, options = {}) {
  const result = validateCloudflareHeaders(content, options);
  assert.equal(
    result.valid,
    true,
    `Cloudflare _headers validation failed:\n${result.errors.map((e) => `  - ${e}`).join('\n')}`,
  );
  return result;
}

const isDirectTestFile =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectTestFile) {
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
}
