import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLocalAvatarPacks, parseLocalAvatarsIndex } from '../src/packages/localAvatarsFolder.ts';

const ORIGIN = 'https://studio.example';
const INDEX_URL = `${ORIGIN}/app/avatars/index.json`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const SPA_HTML = '<!doctype html><html><body><div id="root"></div></body></html>';

function copy(name) {
  return { name, studioTitle: `${name} Studio`, tagline: 't', featureHint: 'f', keywords: 'k' };
}

function packJson(id) {
  return {
    schema: 1,
    id,
    rigFile: 'rig.json',
    avatar: { candidates: ['avatar.png', 'parts/body.png'] },
    i18n: { 'zh-CN': copy(id), en: copy(id) },
  };
}

function part(id, src, zIndex) {
  return {
    id,
    name: id,
    group: 'body',
    zIndex,
    pivot: [100, 100],
    meshCols: 4,
    meshRows: 4,
    src,
    bounds: { x: 0, y: 0, w: 200, h: 200 },
  };
}

function rigJson(id) {
  return {
    schema: 2,
    modelName: id,
    canvasWidth: 400,
    canvasHeight: 600,
    headPivot: [200, 200],
    neckPivot: [200, 260],
    eyeLCenter: [220, 180],
    eyeRCenter: [180, 180],
    mouthCenter: [200, 230],
    parts: [part('body', `./characters/${id}/parts/body.png`, 0), part('hair_front', 'parts/hair_front.webp', 1)],
  };
}

function json(body) {
  return { status: 200, type: 'application/json', body: JSON.stringify(body) };
}

/** Static host double: unknown paths get the SPA fallback (200 + index.html), like config/wrangler.jsonc. */
function makeHost(files, { delayMs = {} } = {}) {
  const requests = [];
  const fetch = (url, init) => {
    requests.push(url);
    const file = files[url] ?? { status: 200, type: 'text/html', body: SPA_HTML };
    const respond = () => new Response(file.body, { status: file.status, headers: { 'content-type': file.type } });
    const delay = delayMs[url];
    if (delay === undefined) return Promise.resolve(respond());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(respond()), delay);
      init.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  };
  return { fetch, requests };
}

function packFiles(folder, id) {
  const base = `${ORIGIN}/app/avatars/${folder}`;
  return {
    [`${base}/pack.json`]: json(packJson(id)),
    [`${base}/rig.json`]: json(rigJson(id)),
    [`${base}/parts/body.png`]: { status: 200, type: 'image/png', body: PNG },
    [`${base}/parts/hair_front.webp`]: { status: 200, type: 'image/webp', body: WEBP },
  };
}

function blobs() {
  const live = new Map();
  let n = 0;
  return {
    live,
    createObjectUrl: (bytes, mime) => {
      const url = `blob:test/${n++}`;
      live.set(url, { bytes, mime });
      return url;
    },
    revokeObjectUrl: (url) => live.delete(url),
  };
}

test('index parsing rejects traversal, absolute, scheme and cross-origin entries and dedupes folders', () => {
  const { folders, failures } = parseLocalAvatarsIndex(
    {
      packs: [
        'wolf',
        'wolf/',
        'team/cat',
        '../secret',
        'team/../wolf',
        './wolf',
        '.hidden',
        '/abs',
        '//evil.example/pack',
        'https://evil.example/pack',
        'data:text/plain,x',
        'a\\b',
        'a?b',
        '%2e%2e',
        42,
      ],
    },
    INDEX_URL
  );
  assert.deepEqual(
    folders.map((f) => f.url),
    [`${ORIGIN}/app/avatars/wolf/`, `${ORIGIN}/app/avatars/team/cat/`]
  );
  assert.equal(failures.length, 12);
  for (const f of folders) assert.ok(f.url.startsWith(`${ORIGIN}/app/avatars/`));

  assert.equal(parseLocalAvatarsIndex(['wolf'], INDEX_URL).failures.length, 1);
});

test('absent index (404 or 200 SPA HTML fallback) loads nothing and reports nothing', async () => {
  for (const files of [{ [INDEX_URL]: { status: 404, type: 'text/plain', body: 'nf' } }, {}]) {
    const host = makeHost(files);
    const result = await loadLocalAvatarPacks({ indexUrl: INDEX_URL, reservedIds: new Set(), fetch: host.fetch });
    assert.deepEqual(result, { packs: [], failures: [] });
    assert.deepEqual(host.requests, [INDEX_URL]);
  }
});

test('index served as non-JSON text or with an invalid shape is reported once', async () => {
  for (const file of [
    { status: 200, type: 'text/plain', body: '{"packs":[]}' },
    json({ folders: ['wolf'] }),
    { status: 200, type: 'application/json', body: '{"packs":' },
  ]) {
    const host = makeHost({ [INDEX_URL]: file });
    const result = await loadLocalAvatarPacks({ indexUrl: INDEX_URL, reservedIds: new Set(), fetch: host.fetch });
    assert.equal(result.packs.length, 0);
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0].folder, 'index.json');
  }
});

test('a slow index times out without blocking startup', async () => {
  const host = makeHost({ [INDEX_URL]: json({ packs: [] }) }, { delayMs: { [INDEX_URL]: 60_000 } });
  const started = Date.now();
  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch: host.fetch,
    indexTimeoutMs: 30,
  });
  assert.ok(Date.now() - started < 5_000);
  assert.equal(result.packs.length, 0);
  assert.match(result.failures[0].reason, /timed out/);
});

test('loads a valid PNG + WebP pack next to broken, duplicate and slow packs, fetching only inside each folder', async () => {
  const b = blobs();
  const slowTexture = `${ORIGIN}/app/avatars/slow/parts/body.png`;
  const brokenTexture = packFiles('broken', 'broken');
  delete brokenTexture[`${ORIGIN}/app/avatars/broken/parts/hair_front.webp`];
  const escaping = packFiles('escape', 'escape');
  escaping[`${ORIGIN}/app/avatars/escape/rig.json`] = json({
    ...rigJson('escape'),
    parts: [part('body', '../../other/parts/body.png', 0)],
  });
  const host = makeHost(
    {
      [INDEX_URL]: json({ packs: ['wolf', 'broken', 'escape', 'twin', 'builtin', 'slow', 'https://evil.example/x'] }),
      ...packFiles('wolf', 'wolf'),
      ...brokenTexture,
      ...escaping,
      ...packFiles('twin', 'wolf'),
      ...packFiles('builtin', 'langcore'),
      ...packFiles('slow', 'slow'),
    },
    { delayMs: { [slowTexture]: 60_000 } }
  );
  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(['langcore']),
    fetch: host.fetch,
    fileTimeoutMs: 30,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(
    result.packs.map((p) => p.id),
    ['wolf']
  );
  const wolf = result.packs[0];
  assert.equal(wolf.localSource.label, 'avatars/wolf');
  const mimes = [...b.live.values()].map((v) => v.mime).sort();
  assert.deepEqual(mimes, ['image/png', 'image/webp']);
  assert.equal(b.live.get(wolf.localSource.assetUrls.get('parts/hair_front.webp')).mime, 'image/webp');
  assert.equal(b.live.get(wolf.localSource.assetUrls.get('parts/body.png')).mime, 'image/png');

  assert.deepEqual(
    result.failures.map((f) => f.folder).sort(),
    ['broken', 'builtin', 'escape', 'https://evil.example/x', 'slow', 'twin']
  );
  assert.match(result.failures.find((f) => f.folder === 'twin').reason, /duplicate character id "wolf"/);
  assert.match(result.failures.find((f) => f.folder === 'builtin').reason, /duplicate character id "langcore"/);
  assert.match(result.failures.find((f) => f.folder === 'slow').reason, /timed out/);

  for (const url of host.requests) {
    assert.ok(url === INDEX_URL || url.startsWith(`${ORIGIN}/app/avatars/`), url);
  }
  assert.ok(!host.requests.some((u) => u.includes('evil.example') || u.includes('/other/')));
  // The missing avatar.png got the HTML fallback and was skipped; only wolf's two textures stay allocated.
  assert.equal(b.live.size, 2);
});

test('empty index loads cleanly, and pack.rig takes precedence over rigFile and default rig.json while rejecting traversal', async () => {
  const emptyHost = makeHost({ [INDEX_URL]: json({ packs: [] }) });
  assert.deepEqual(
    await loadLocalAvatarPacks({ indexUrl: INDEX_URL, reservedIds: new Set(), fetch: emptyHost.fetch }),
    { packs: [], failures: [] }
  );

  const b = blobs();
  const baseCustom = `${ORIGIN}/app/avatars/custom-rig`;
  const baseDefault = `${ORIGIN}/app/avatars/default-rig`;
  const baseBadRig = `${ORIGIN}/app/avatars/bad-rig`;
  const defaultPack = packJson('defchar');
  delete defaultPack.rigFile;

  const host = makeHost({
    [INDEX_URL]: json({ packs: ['custom-rig', 'default-rig', 'bad-rig'] }),
    [`${baseCustom}/pack.json`]: json({
      ...packJson('fox'),
      rig: './alt/custom-rig.json',
      rigFile: 'ignored.json',
    }),
    [`${baseCustom}/alt/custom-rig.json`]: json(rigJson('fox')),
    [`${baseCustom}/parts/body.png`]: { status: 200, type: 'image/png', body: PNG },
    [`${baseCustom}/parts/hair_front.webp`]: { status: 200, type: 'image/webp', body: WEBP },
    [`${baseDefault}/pack.json`]: json(defaultPack),
    [`${baseDefault}/rig.json`]: json(rigJson('defchar')),
    [`${baseDefault}/parts/body.png`]: { status: 200, type: 'image/png', body: PNG },
    [`${baseDefault}/parts/hair_front.webp`]: { status: 200, type: 'image/webp', body: WEBP },
    [`${baseBadRig}/pack.json`]: json({ ...packJson('badrig'), rig: '../secret/rig.json' }),
  });

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch: host.fetch,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(
    result.packs.map((p) => p.id),
    ['fox', 'defchar']
  );
  assert.deepEqual(
    result.failures.map((f) => f.folder),
    ['bad-rig']
  );
  assert.match(result.failures[0].reason, /unsafe path/);
  assert.ok(!host.requests.some((u) => u.includes('ignored.json') || u.includes('/secret/')));
});

test('caller AbortSignal cancels in-flight fetch, skips remaining folders, and revokes partial blobs', async () => {
  const b = blobs();
  const controller = new AbortController();
  const secondPackUrl = `${ORIGIN}/app/avatars/second/pack.json`;
  const baseHost = makeHost(
    {
      [INDEX_URL]: json({ packs: ['first', 'second', 'third'] }),
      ...packFiles('first', 'first'),
      ...packFiles('second', 'second'),
      ...packFiles('third', 'third'),
    },
    { delayMs: { [secondPackUrl]: 60_000 } }
  );
  const fetch = (url, init) => {
    const p = baseHost.fetch(url, init);
    if (url === secondPackUrl) {
      queueMicrotask(() => controller.abort());
    }
    return p;
  };

  const started = Date.now();
  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch,
    signal: controller.signal,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.ok(Date.now() - started < 2_000);
  assert.deepEqual(result, { packs: [], failures: [] });
  assert.equal(b.live.size, 0, 'already-loaded folder blobs must be revoked on abort');
  assert.ok(!baseHost.requests.some((u) => u.includes('/third/')), 'remaining folders must not be fetched');
});

test('textures load from the path written in the rig first and from parts/ only when that file is missing', async () => {
  const b = blobs();
  const base = `${ORIGIN}/app/avatars/nested`;
  const png = (byte) => ({ status: 200, type: 'image/png', body: new Uint8Array([...PNG, byte]) });
  const host = makeHost({
    [INDEX_URL]: json({ packs: ['nested'] }),
    [`${base}/pack.json`]: json(packJson('nested')),
    [`${base}/rig.json`]: json({
      ...rigJson('nested'),
      parts: [
        part('body', './art/parts/body.png', 0),
        part('face', './characters/nested/parts/face.png', 1),
        part('hair', 'My Character/parts/hair.png', 2),
      ],
    }),
    [`${base}/art/parts/body.png`]: png(1),
    [`${base}/parts/body.png`]: png(2),
    [`${base}/parts/face.png`]: png(3),
    [`${base}/parts/hair.png`]: png(4),
  });

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch: host.fetch,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(result.failures, []);
  const { assetUrls } = result.packs[0].localSource;
  const lastByte = (rel) => b.live.get(assetUrls.get(rel)).bytes.at(-1);
  assert.equal(lastByte('art/parts/body.png'), 1);
  assert.equal(lastByte('parts/face.png'), 3);
  assert.equal(lastByte('parts/hair.png'), 4);
  assert.equal(new Set(host.requests).size, host.requests.length, 'each file is requested once');
});

test('custom avatar.candidates paths load, while unsafe, oversized, and missing ones are skipped', async () => {
  const b = blobs();
  const base = `${ORIGIN}/app/avatars/portrait`;
  const host = makeHost({
    [INDEX_URL]: json({ packs: ['portrait'] }),
    ...packFiles('portrait', 'portrait'),
    [`${base}/pack.json`]: json({
      ...packJson('portrait'),
      avatar: {
        candidates: [
          '../other/avatar.png',
          '/abs/avatar.png',
          'https://evil.example/avatar.png',
          'images/portrait.svg',
          'images/missing.png',
          'images/huge.png',
          './images/portrait.png',
          './art/parts/portrait.webp',
        ],
      },
    }),
    [`${base}/images/huge.png`]: { status: 200, type: 'image/png', body: new Uint8Array(20 * 1024 * 1024 + 1) },
    [`${base}/images/portrait.png`]: { status: 200, type: 'image/png', body: PNG },
    [`${base}/parts/portrait.webp`]: { status: 200, type: 'image/webp', body: WEBP },
  });

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch: host.fetch,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(result.failures, []);
  const [pack] = result.packs;
  assert.deepEqual(pack.avatar.candidates, [
    pack.localSource.assetUrls.get('images/portrait.png'),
    pack.localSource.assetUrls.get('parts/portrait.webp'),
  ]);
  assert.ok(!pack.localSource.assetUrls.has('images/huge.png'));
  for (const url of host.requests) {
    assert.ok(url === INDEX_URL || url.startsWith(`${base}/`), url);
    assert.ok(!url.endsWith('.svg'), url);
  }
});

test('an oversized avatar.candidates list downloads only the first 8 safe candidates', async () => {
  const b = blobs();
  const base = `${ORIGIN}/app/avatars/many`;
  const images = Array.from({ length: 500 }, (_, i) => `images/${i}.png`);
  const host = makeHost({
    [INDEX_URL]: json({ packs: ['many'] }),
    ...packFiles('many', 'many'),
    [`${base}/pack.json`]: json({ ...packJson('many'), avatar: { candidates: ['../unsafe.png', ...images] } }),
    ...Object.fromEntries(images.map((rel) => [`${base}/${rel}`, { status: 200, type: 'image/png', body: PNG }])),
  });

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch: host.fetch,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(result.failures, []);
  assert.deepEqual(
    host.requests.filter((u) => u.includes('/images/')),
    images.slice(0, 8).map((rel) => `${base}/${rel}`)
  );
  assert.equal(result.packs[0].avatar.candidates.length, 8);
});

test('at most 6 downloads run at once, including while moving on from a rejected pack', async () => {
  const b = blobs();
  const files = { [INDEX_URL]: json({ packs: ['broken', 'big'] }) };
  for (const id of ['broken', 'big']) {
    const base = `${ORIGIN}/app/avatars/${id}`;
    const rels = Array.from({ length: 40 }, (_, i) => `parts/p${i}.png`);
    files[`${base}/pack.json`] = json({ ...packJson(id), avatar: { candidates: ['avatar.png', 'images/a.png'] } });
    files[`${base}/rig.json`] = json({ ...rigJson(id), parts: rels.map((rel, i) => part(`p${i}`, rel, i)) });
    for (const rel of [...rels, 'avatar.png', 'images/a.png']) {
      files[`${base}/${rel}`] = { status: 200, type: 'image/png', body: PNG };
    }
  }
  delete files[`${ORIGIN}/app/avatars/broken/parts/p0.png`];
  const host = makeHost(files);
  let active = 0;
  let peak = 0;
  const fetch = async (url, init) => {
    active++;
    peak = Math.max(peak, active);
    // The loader aborts its own signal once it is done with a response, whether it was read or rejected.
    init.signal.addEventListener('abort', () => active--, { once: true });
    await new Promise((resolve) => setTimeout(resolve, url.endsWith('p0.png') ? 1 : 5));
    return host.fetch(url, init);
  };

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(
    result.packs.map((p) => p.id),
    ['big']
  );
  assert.match(result.failures[0].reason, /missing .*\/broken\/parts\/p0\.png/);
  assert.equal(peak, 6);
  assert.equal(active, 0);
  const brokenTextures = host.requests.filter((u) => u.includes('/broken/parts/'));
  assert.ok(brokenTextures.length < 40, 'a rejected pack must not download its remaining textures');
});

test('repeated candidates and candidates that are also textures are downloaded once and do not use up the cap', async () => {
  const b = blobs();
  const base = `${ORIGIN}/app/avatars/repeat`;
  const host = makeHost({
    [INDEX_URL]: json({ packs: ['repeat'] }),
    ...packFiles('repeat', 'repeat'),
    [`${base}/pack.json`]: json({
      ...packJson('repeat'),
      avatar: {
        candidates: [
          ...Array.from({ length: 20 }, () => './images/a.png'),
          'images/a.png',
          'parts/body.png',
          './characters/repeat/parts/body.png',
          'images/b.png',
        ],
      },
    }),
    [`${base}/images/a.png`]: { status: 200, type: 'image/png', body: PNG },
    [`${base}/images/b.png`]: { status: 200, type: 'image/png', body: PNG },
  });

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch: host.fetch,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(result.failures, []);
  assert.equal(new Set(host.requests).size, host.requests.length, 'each file is requested once');
  const { assetUrls } = result.packs[0].localSource;
  assert.deepEqual(
    result.packs[0].avatar.candidates,
    ['images/a.png', 'parts/body.png', 'images/b.png'].map((rel) => assetUrls.get(rel))
  );
});

test('the total size limit counts received bytes across packs and stops downloads once it is reached', async () => {
  const b = blobs();
  const chunk = new Uint8Array(64 * 1024);
  let sent = 0;
  const host = makeHost({
    [INDEX_URL]: json({ packs: ['small', 'large', 'later'] }),
    ...packFiles('small', 'small'),
    ...packFiles('large', 'large'),
    ...packFiles('later', 'later'),
  });
  const fetch = async (url, init) => {
    const res = await host.fetch(url, init);
    if (!url.endsWith('/large/parts/body.png')) return res;
    const body = new ReadableStream({
      pull(controller) {
        if (init.signal.aborted) return controller.error(init.signal.reason);
        if (sent >= 16 * 1024 * 1024) return controller.close();
        sent += chunk.length;
        controller.enqueue(chunk);
      },
    });
    return new Response(body, { headers: { 'content-type': 'image/png', 'content-length': '8' } });
  };

  const maxTotalBytes = 1024 * 1024;
  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch,
    maxTotalBytes,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(
    result.packs.map((p) => p.id),
    ['small']
  );
  assert.deepEqual(
    result.failures.map((f) => f.folder),
    ['large', 'later']
  );
  for (const f of result.failures) assert.match(f.reason, /totalBytes limit \(1048576\)/);
  // The stream reads a few chunks ahead of the loader, but stays far from the 16 MiB it could send.
  assert.ok(sent < 2 * maxTotalBytes, `sent ${sent} bytes`);
  assert.ok(!host.requests.some((u) => u.includes('/later/')), 'no request is made after the limit is reached');
  assert.equal(b.live.size, 2, 'only the textures of the loaded pack stay allocated');
});

test('crossing the total size limit stops the other running downloads and reports the limit, not a timeout', async () => {
  const base = `${ORIGIN}/app/avatars/wide`;
  const rels = Array.from({ length: 6 }, (_, i) => `parts/p${i}.png`);
  const host = makeHost({
    [INDEX_URL]: json({ packs: ['wide'] }),
    [`${base}/pack.json`]: json(packJson('wide')),
    [`${base}/rig.json`]: json({ ...rigJson('wide'), parts: rels.map((rel, i) => part(`p${i}`, rel, i)) }),
  });
  let running = 0;
  let deliveredLate = 0;
  let stopped = 0;
  const fetch = async (url, init) => {
    if (!url.includes('/parts/')) return host.fetch(url, init);
    running++;
    // The body ignores the abort signal, so a pending read only settles when the reader is cancelled.
    let timer;
    const body = new ReadableStream({
      start(controller) {
        if (url.endsWith('/p5.png')) {
          controller.enqueue(new Uint8Array(64 * 1024));
          return;
        }
        timer = setTimeout(() => {
          deliveredLate++;
          controller.enqueue(new Uint8Array(64 * 1024));
          controller.close();
        }, 200);
      },
      cancel() {
        stopped++;
        clearTimeout(timer);
      },
    });
    return new Response(body, { headers: { 'content-type': 'image/png' } });
  };

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch,
    maxTotalBytes: 32 * 1024,
  });

  assert.equal(running, 6);
  assert.equal(deliveredLate, 0, 'other downloads must not receive more data');
  assert.equal(stopped, 6);
  assert.equal(result.packs.length, 0);
  assert.match(result.failures[0].reason, /totalBytes limit \(32768\)/);
});

test('an optional avatar crossing both the file and the total size limit rejects the pack and cancels its textures', async () => {
  const b = blobs();
  const base = `${ORIGIN}/app/avatars/both`;
  const host = makeHost({
    [INDEX_URL]: json({ packs: ['both'] }),
    [`${base}/pack.json`]: json({ ...packJson('both'), avatar: { candidates: ['avatar.png'] } }),
    [`${base}/rig.json`]: json({
      ...rigJson('both'),
      parts: [part('p0', 'parts/p0.png', 0), part('p1', 'parts/p1.png', 1)],
    }),
  });
  const imageLimit = 20 * 1024 * 1024;
  const cancelled = [];
  const fetch = async (url, init) => {
    if (url.endsWith('.json')) return host.fetch(url, init);
    let timer;
    const body = new ReadableStream({
      start(controller) {
        if (url.endsWith('/avatar.png')) {
          timer = setTimeout(() => controller.enqueue(new Uint8Array(imageLimit + 1)), 20);
          return;
        }
        // All texture bytes arrive before the avatar, so no later texture chunk can trip the total limit.
        controller.enqueue(PNG);
        timer = setTimeout(() => controller.close(), 200);
      },
      cancel() {
        cancelled.push(url.slice(base.length + 1));
        clearTimeout(timer);
      },
    });
    return new Response(body, { headers: { 'content-type': 'image/png' } });
  };

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch,
    maxTotalBytes: imageLimit,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(result.packs, []);
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0].reason, /totalBytes limit \(20971520\)/);
  assert.deepEqual(cancelled.sort(), ['avatar.png', 'parts/p0.png', 'parts/p1.png']);
  assert.equal(b.live.size, 0);
});

test('a texture missing at its written path and in parts/ loads by file name from the pack folder', async () => {
  const b = blobs();
  const base = `${ORIGIN}/app/avatars/flat`;
  const host = makeHost({
    [INDEX_URL]: json({ packs: ['flat', 'wolf'] }),
    ...packFiles('wolf', 'wolf'),
    [`${base}/pack.json`]: json({ ...packJson('flat'), avatar: { candidates: ['images/face.png'] } }),
    [`${base}/rig.json`]: json({
      ...rigJson('flat'),
      parts: [part('body', 'characters/flat/parts/body.png', 0), part('hair', 'art/hair.png', 1)],
    }),
    [`${base}/body.png`]: { status: 200, type: 'image/png', body: PNG },
    [`${base}/hair.png`]: { status: 200, type: 'image/png', body: PNG },
  });

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(),
    fetch: host.fetch,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(result.failures, []);
  assert.deepEqual(
    result.packs.map((p) => p.id),
    ['flat', 'wolf']
  );
  const requested = (id) =>
    host.requests
      .filter((u) => u.startsWith(`${ORIGIN}/app/avatars/${id}/`) && !u.endsWith('.json'))
      .map((u) => u.slice(`${ORIGIN}/app/avatars/${id}/`.length))
      .sort();
  assert.deepEqual(requested('flat'), [
    'art/hair.png',
    'body.png',
    'characters/flat/parts/body.png',
    'hair.png',
    'images/face.png',
    'parts/body.png',
  ]);
  assert.deepEqual(
    requested('wolf'),
    ['avatar.png', 'characters/wolf/parts/body.png', 'parts/body.png', 'parts/hair_front.webp'],
    'a pack with files in parts/ makes no request by file name'
  );
});

test('pre-fetch ID collision skips rig.json and textures, and textureRel blocks prefix bypasses while preserving my_parts/', async () => {
  const b = blobs();
  const makeRigWithSrc = (id, src) => ({
    ...rigJson(id),
    parts: [part('body', src, 0)],
  });
  const baseMyParts = `${ORIGIN}/app/avatars/custom-dir`;
  const host = makeHost({
    [INDEX_URL]: json({
      packs: ['dup-builtin', 'abs-bypass', 'scheme-bypass', 'bslash-bypass', 'ctrl-bypass', 'custom-dir'],
    }),
    ...packFiles('dup-builtin', 'LANGCORE'),
    [`${ORIGIN}/app/avatars/abs-bypass/pack.json`]: json(packJson('abs_bypass')),
    [`${ORIGIN}/app/avatars/abs-bypass/rig.json`]: json(makeRigWithSrc('abs_bypass', '/abs/parts/body.png')),
    [`${ORIGIN}/app/avatars/scheme-bypass/pack.json`]: json(packJson('scheme_bypass')),
    [`${ORIGIN}/app/avatars/scheme-bypass/rig.json`]: json(makeRigWithSrc('scheme_bypass', 'https://evil/parts/body.png')),
    [`${ORIGIN}/app/avatars/bslash-bypass/pack.json`]: json(packJson('bslash_bypass')),
    [`${ORIGIN}/app/avatars/bslash-bypass/rig.json`]: json(makeRigWithSrc('bslash_bypass', 'a\\parts/body.png')),
    [`${ORIGIN}/app/avatars/ctrl-bypass/pack.json`]: json(packJson('ctrl_bypass')),
    [`${ORIGIN}/app/avatars/ctrl-bypass/rig.json`]: json(makeRigWithSrc('ctrl_bypass', 'a\u0000/parts/body.png')),
    [`${baseMyParts}/pack.json`]: json({ ...packJson('custom_dir'), avatar: { candidates: ['avatar.png'] } }),
    [`${baseMyParts}/rig.json`]: json(makeRigWithSrc('custom_dir', 'my_parts/body.png')),
    [`${baseMyParts}/my_parts/body.png`]: { status: 200, type: 'image/png', body: PNG },
  });

  const result = await loadLocalAvatarPacks({
    indexUrl: INDEX_URL,
    reservedIds: new Set(['langcore']),
    fetch: host.fetch,
    createObjectUrl: b.createObjectUrl,
    revokeObjectUrl: b.revokeObjectUrl,
  });

  assert.deepEqual(
    result.packs.map((p) => p.id),
    ['custom_dir']
  );
  assert.ok(result.packs[0].localSource.assetUrls.has('my_parts/body.png'));
  assert.ok(!host.requests.includes(`${ORIGIN}/app/avatars/dup-builtin/rig.json`), 'colliding id must fail before rig.json');
  assert.ok(!host.requests.includes(`${ORIGIN}/app/avatars/dup-builtin/parts/body.png`), 'colliding id must not fetch textures');
  assert.ok(!host.requests.includes(`${baseMyParts}/parts/body.png`), 'my_parts/ must not be mangled into parts/');
  assert.deepEqual(
    result.failures.map((f) => f.folder).sort(),
    ['abs-bypass', 'bslash-bypass', 'ctrl-bypass', 'dup-builtin', 'scheme-bypass']
  );
});
