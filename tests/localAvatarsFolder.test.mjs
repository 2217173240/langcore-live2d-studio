import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { loadCharacterRigWithFallback } from '../src/characters/remoteRigLoader.ts';
import { writeZip } from '../src/export/zipWriter.ts';
import { loadLocalAvatarPacks, parseLocalAvatarsIndex } from '../src/packages/localAvatarsFolder.ts';
import { browserCreateObjectUrl, loadLocalCharacterFolder, loadLocalCharacterZip } from '../src/packages/localCharacterPack.ts';

const ORIGIN = 'https://studio.example';
const INDEX_URL = `${ORIGIN}/app/avatars/index.json`;
const PNG = readFileSync(new URL('../public/model/parts/brow_L.png', import.meta.url));
const WEBP = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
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

async function serveAvatars(t, onRequest) {
  const server = createServer(onRequest);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return `http://127.0.0.1:${server.address().port}/avatars/index.json`;
}

test('ZIP, directory and startup imports preserve distinct texture bytes, custom portraits and URL ownership', async (t) => {
  const front = PNG;
  const back = readFileSync(new URL('../public/model/parts/brow_R.png', import.meta.url));
  const portrait = WEBP;
  const pack = {
    ...packJson('duo'),
    avatar: { candidates: ['../outside.png', './portraits/main.webp', 'front/parts/hair.png'] },
  };
  const rig = {
    ...rigJson('duo'),
    parts: [
      part('front', './front/parts/hair.png', 0),
      part('back', 'back/parts/hair.png', 1),
      part('legacy', 'model/parts/old/parts/eyes.png', 2),
      part('flat', './model/parts/ribbon.webp', 3),
    ],
  };
  const files = new Map([
    ['duo/pack.json', Buffer.from(JSON.stringify(pack))],
    ['duo/rig.json', Buffer.from(JSON.stringify(rig))],
    ['duo/front/parts/hair.png', front],
    ['duo/back/parts/hair.png', back],
    ['duo/parts/eyes.png', front],
    ['duo/ribbon.webp', WEBP],
    ['duo/portraits/main.webp', portrait],
  ]);
  const visited = [];
  const indexUrl = await serveAvatars(t, (req, res) => {
    visited.push(req.url);
    if (req.url === '/avatars/index.json') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"packs":["duo"]}');
      return;
    }
    const bytes = files.get(req.url.slice('/avatars/'.length));
    const mime = req.url.endsWith('.json') ? 'application/json' : req.url.endsWith('.webp') ? 'image/webp' : 'image/png';
    res.writeHead(200, { 'content-type': bytes ? mime : 'text/html' }).end(bytes ?? '<html></html>');
  });

  const zip = writeZip(Array.from(files, ([path, data]) => ({ path, data })));
  const directory = Array.from(files, ([path, data]) =>
    Object.defineProperty(new File([data], path.split('/').at(-1)), 'webkitRelativePath', { value: path })
  );
  const read = async (url) => Buffer.from(await (await fetch(url)).arrayBuffer());
  async function check([loaded]) {
    let urls;
    try {
      await loadCharacterRigWithFallback({
        pack: loaded,
        loadIntoRenderer: async ({ parts }) => {
          urls = parts.map(p => p.src);
          assert.deepEqual(await Promise.all(urls.map(read)), [front, back, front, WEBP]);
        },
      });
      assert.deepEqual(await Promise.all(loaded.avatar.candidates.map(read)), [portrait, front]);
    } finally {
      loaded.localSource.revoke();
    }
    for (const url of [...urls, ...loaded.avatar.candidates]) await assert.rejects(fetch(url), TypeError);
  }
  await check(await loadLocalCharacterZip(zip));
  await check(await loadLocalCharacterFolder(directory));
  const startup = await loadLocalAvatarPacks({ indexUrl, reservedIds: new Set() });
  assert.deepEqual(startup.failures, []);
  await check(startup.packs);
  assert.ok(!visited.some(path => path.includes('outside')));
  assert.equal(visited.filter(path => path === '/avatars/duo/front/parts/hair.png').length, 1);
});

test('a missing texture closes the rejected body and cancels other downloads for that folder only', async (t) => {
  const indexUrl = await serveAvatars(t, (req, res) => {
    const respond = value => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (req.url.endsWith('/index.json')) return respond({ packs: ['broken', 'next'] });
    if (req.url.endsWith('/pack.json')) return respond({ ...packJson('demo'), avatar: { candidates: [] } });
    if (req.url.endsWith('/rig.json')) return respond(rigJson('demo'));
    if (req.url.startsWith('/avatars/next/')) return res.writeHead(200).end(req.url.endsWith('.webp') ? WEBP : PNG);
    if (req.url.endsWith('/hair_front.webp')) return res.writeHead(200).write(WEBP);
    res.writeHead(404).write('missing');
  });
  let pending;
  const rejected = [];
  const result = await loadLocalAvatarPacks({
    indexUrl,
    reservedIds: new Set(),
    fetch: async (url, init) => {
      if (url.endsWith('/broken/parts/hair_front.webp')) pending = init.signal;
      const response = await fetch(url, init);
      if (!response.ok) rejected.push(response);
      return response;
    },
  });
  t.after(() => result.packs.forEach(pack => pack.localSource.revoke()));
  assert.deepEqual(result.failures.map(f => f.folder), ['broken']);
  assert.deepEqual(result.packs.map(p => p.id), ['demo']);
  assert.ok(pending.aborted, 'the failed folder left a download running');
  assert.ok(rejected.length && rejected.every(response => response.bodyUsed), 'unread error body');
});

test('a shared transfer budget stops a chunked download without discarding earlier characters', async t => {
  const index = JSON.stringify({ packs: ['first', 'next', 'last'] });
  const firstPack = JSON.stringify(packJson('first'));
  const firstRig = JSON.stringify(rigJson('first'));
  const nextPack = JSON.stringify(packJson('next'));
  const maxTotalBytes = [index, firstPack, firstRig, PNG, WEBP, nextPack].reduce((n, body) => n + Buffer.byteLength(body), 0);
  const paths = [];
  const indexUrl = await serveAvatars(t, (req, res) => {
    const path = req.url;
    paths.push(path);
    if (path.endsWith('.json')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (path.endsWith('/index.json')) return res.end(index);
      if (path === '/avatars/first/pack.json') return res.end(firstPack);
      if (path === '/avatars/first/rig.json') return res.end(firstRig);
      if (path === '/avatars/next/pack.json') {
        res.write(nextPack);
        return res.end(' ');
      }
      return res.end('{}');
    }
    if (path === '/avatars/first/parts/body.png') return res.end(PNG);
    if (path === '/avatars/first/parts/hair_front.webp') return res.end(WEBP);
    res.writeHead(404).end();
  });
  const result = await loadLocalAvatarPacks({ indexUrl, maxTotalBytes, reservedIds: new Set() });
  t.after(() => result.packs.forEach(pack => pack.localSource.revoke()));
  assert.deepEqual(result.packs.map(pack => pack.id), ['first'], JSON.stringify(result.failures));
  assert.deepEqual(result.failures.map(f => f.folder), ['next', 'last']);
  for (const skipped of result.failures) assert.match(skipped.reason, /totalBytes/);
  assert.ok(!paths.some(path => path.endsWith('/next/rig.json') || path.includes('/last/')));
  const [portrait] = result.packs[0].avatar.candidates;
  assert.deepEqual(Buffer.from(await (await fetch(portrait)).arrayBuffer()), PNG);
});

test('only new portrait downloads count against the cap, including when a texture used a fallback path', async t => {
  const base = `${ORIGIN}/app/avatars/many`;
  const icons = Array.from({ length: 10 }, (_, i) => `icons/${i}.png`);
  const host = await makeHost(t, {
    [INDEX_URL]: json({ packs: ['many'] }),
    ...packFiles('many', 'many'),
    [`${base}/pack.json`]: json({
      ...packJson('many'),
      avatar: { candidates: ['../outside.png', 'parts/body.png', './characters/many/parts/body.png', './icons/0.png', ...icons] },
    }),
    ...Object.fromEntries(icons.map(path => [`${base}/${path}`, { status: 200, type: 'image/png', body: PNG }])),
  });
  let active = 0, peak = 0;
  const result = await loadLocalAvatarPacks({
    indexUrl: host.indexUrl,
    reservedIds: new Set(),
    async fetch(url, init) {
      peak = Math.max(peak, ++active);
      try {
        return await globalThis.fetch(url, init);
      } finally {
        active--;
      }
    },
  });
  t.after(() => result.packs.forEach(pack => pack.localSource.revoke()));
  assert.deepEqual(result.failures, []);
  const [pack] = result.packs;
  assert.ok(peak <= 6, `${peak} simultaneous downloads`);
  assert.equal(new Set(host.requests).size, host.requests.length);
  assert.deepEqual(host.requests.filter(url => url.includes('/icons/')).sort(), icons.slice(0, 8).map(path => `${base}/${path}`));
  assert.deepEqual(pack.avatar.candidates, ['parts/body.png', ...icons.slice(0, 8)].map(path => pack.localSource.assetUrls.get(path)));
});

test('the optional portrait cannot displace a complete rig when the budget runs out', async t => {
  const files = { [INDEX_URL]: json({ packs: ['first'] }), ...packFiles('first', 'first') };
  const required = Object.values(files).reduce((sum, file) => sum + Buffer.byteLength(file.body), 0);
  const host = await makeHost(t, {
    ...files,
    [`${ORIGIN}/app/avatars/first/avatar.png`]: { status: 200, type: 'image/png', body: PNG },
  });
  const result = await loadLocalAvatarPacks({ indexUrl: host.indexUrl, maxTotalBytes: required + 1, reservedIds: new Set() });
  t.after(() => result.packs.forEach(pack => pack.localSource.revoke()));
  assert.deepEqual(result.failures, []);
  const [first] = result.packs;
  const { manifest } = await loadCharacterRigWithFallback({ pack: first, loadIntoRenderer: async () => {} });
  assert.deepEqual(first.avatar.candidates, [manifest.parts[0].src]);
});

function json(body) {
  return { status: 200, type: 'application/json', body: JSON.stringify(body) };
}

/** Serve missing files as SPA HTML with status 200, as the Studio static host does. */
async function makeHost(t, files, stall) {
  const requests = [];
  const base = await serveAvatars(t, (req, res) => {
    const url = new URL(req.url, ORIGIN).href;
    requests.push(url);
    if (stall?.(url)) return;
    const file = files[url] ?? { status: 200, type: 'text/html', body: SPA_HTML };
    res.writeHead(file.status, { 'content-type': file.type }).end(file.body);
  });
  return { indexUrl: new URL('/app/avatars/index.json', base).href, requests };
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

test('index parsing rejects traversal, absolute, scheme and cross-origin entries and dedupes folders', () => {
  const invalid = [
    '../secret', 'team/../wolf', './wolf', '.hidden', '/abs', '//evil.example/pack',
    'https://evil.example/pack', 'data:text/plain,x', 'a\\b', 'a?b', '%2e%2e', 42,
  ];
  const { folders, failures } = parseLocalAvatarsIndex({ packs: ['wolf', 'wolf/', 'team/cat', ...invalid] }, INDEX_URL);
  assert.deepEqual(
    folders.map((f) => f.url),
    [`${ORIGIN}/app/avatars/wolf/`, `${ORIGIN}/app/avatars/team/cat/`]
  );
  assert.deepEqual(failures.map(f => f.folder), invalid.map(String));

  assert.equal(parseLocalAvatarsIndex(['wolf'], INDEX_URL).failures.length, 1);
});

test('absent index (404 or 200 SPA HTML fallback) loads nothing and reports nothing', async (t) => {
  for (const files of [{ [INDEX_URL]: { status: 404, type: 'text/plain', body: 'nf' } }, {}]) {
    const host = await makeHost(t, files);
    const result = await loadLocalAvatarPacks({ indexUrl: host.indexUrl, reservedIds: new Set() });
    assert.deepEqual(result, { packs: [], failures: [] });
    assert.deepEqual(host.requests, [INDEX_URL]);
  }
});

test('index served as non-JSON text or with an invalid shape is reported once', async (t) => {
  for (const file of [
    { status: 200, type: 'text/plain', body: '{"packs":[]}' },
    json({ folders: ['wolf'] }),
    { status: 200, type: 'application/json', body: '{"packs":' },
  ]) {
    const host = await makeHost(t, { [INDEX_URL]: file });
    const result = await loadLocalAvatarPacks({ indexUrl: host.indexUrl, reservedIds: new Set() });
    assert.equal(result.packs.length, 0);
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0].folder, 'index.json');
  }
});

test('missing portrait candidates use the root avatar, but unavailable textures do not silently switch files', async (t) => {
  const base = `${ORIGIN}/app/avatars`;
  const host = await makeHost(t, {
    [INDEX_URL]: json({ packs: ['portrait', 'unavailable'] }),
    ...packFiles('portrait', 'portrait'),
    [`${base}/portrait/pack.json`]: json({ ...packJson('portrait'), avatar: { candidates: ['missing.png'] } }),
    [`${base}/portrait/avatar.webp`]: { status: 200, type: 'image/webp', body: WEBP },
    ...packFiles('unavailable', 'unavailable'),
    [`${base}/unavailable/characters/unavailable/parts/body.png`]: { status: 503, type: 'text/html', body: 'Busy' },
  });
  const result = await loadLocalAvatarPacks({ indexUrl: host.indexUrl, reservedIds: new Set() });
  t.after(() => result.packs.forEach(pack => pack.localSource.revoke()));
  assert.deepEqual(result.packs.map(pack => pack.id), ['portrait']);
  assert.deepEqual(result.failures.map(f => f.folder), ['unavailable']);
  const avatar = await fetch(result.packs[0].avatar.candidates[0]);
  assert.deepEqual(Buffer.from(await avatar.arrayBuffer()), WEBP);
});

test('a slow index times out without blocking startup', async (t) => {
  const indexUrl = await serveAvatars(t, () => {});
  const result = await loadLocalAvatarPacks({
    indexUrl,
    reservedIds: new Set(),
    indexTimeoutMs: 30,
  });
  assert.equal(result.packs.length, 0);
  assert.match(result.failures[0].reason, /timed out/);
});

test('loads a valid PNG + WebP pack next to broken, duplicate and slow packs, fetching only inside each folder', async (t) => {
  const slowTexture = `${ORIGIN}/app/avatars/slow/parts/body.png`;
  const brokenTexture = packFiles('broken', 'broken');
  delete brokenTexture[`${ORIGIN}/app/avatars/broken/parts/hair_front.webp`];
  const escaping = packFiles('escape', 'escape');
  escaping[`${ORIGIN}/app/avatars/escape/rig.json`] = json({
    ...rigJson('escape'),
    parts: [part('body', '../../other/parts/body.png', 0)],
  });
  const host = await makeHost(
    t,
    {
      [INDEX_URL]: json({ packs: ['wolf', 'broken', 'escape', 'twin', 'builtin', 'slow', 'https://evil.example/x'] }),
      ...packFiles('wolf', 'wolf'),
      ...brokenTexture,
      ...escaping,
      ...packFiles('twin', 'wolf'),
      ...packFiles('builtin', 'langcore'),
      ...packFiles('slow', 'slow'),
    },
    url => url === slowTexture
  );
  const result = await loadLocalAvatarPacks({
    indexUrl: host.indexUrl,
    reservedIds: new Set(['langcore']),
    fileTimeoutMs: 1000,
  });
  t.after(() => result.packs.forEach(pack => pack.localSource.revoke()));

  assert.deepEqual(
    result.packs.map((p) => p.id),
    ['wolf']
  );
  const wolf = result.packs[0];
  assert.equal(wolf.localSource.label, 'avatars/wolf');
  const { manifest } = await loadCharacterRigWithFallback({ pack: wolf, loadIntoRenderer: async () => {} });
  const mimes = await Promise.all(manifest.parts.map(async part => (await (await fetch(part.src)).blob()).type));
  assert.deepEqual(mimes, ['image/png', 'image/webp']);
  assert.deepEqual(wolf.avatar.candidates, [manifest.parts[0].src]);

  assert.deepEqual(
    result.failures.map((f) => f.folder).sort(),
    ['broken', 'builtin', 'escape', 'https://evil.example/x', 'slow', 'twin']
  );
  assert.ok(!host.requests.some(url => /\/(twin|builtin)\/rig\.json$/.test(url)));
  assert.match(result.failures.find((f) => f.folder === 'slow').reason, /timed out/);

  for (const url of host.requests) {
    assert.ok(url === INDEX_URL || url.startsWith(`${ORIGIN}/app/avatars/`), url);
  }
  assert.ok(!host.requests.some((u) => u.includes('evil.example') || u.includes('/other/')));
});

test('empty index loads cleanly, and pack.rig takes precedence over rigFile and default rig.json while rejecting traversal', async (t) => {
  const emptyHost = await makeHost(t, { [INDEX_URL]: json({ packs: [] }) });
  assert.deepEqual(
    await loadLocalAvatarPacks({ indexUrl: emptyHost.indexUrl, reservedIds: new Set() }),
    { packs: [], failures: [] }
  );

  const baseCustom = `${ORIGIN}/app/avatars/custom-rig`;
  const baseDefault = `${ORIGIN}/app/avatars/default-rig`;
  const baseBadRig = `${ORIGIN}/app/avatars/bad-rig`;
  const defaultPack = packJson('defchar');
  delete defaultPack.rigFile;

  const host = await makeHost(t, {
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

  const result = await loadLocalAvatarPacks({ indexUrl: host.indexUrl, reservedIds: new Set() });
  t.after(() => result.packs.forEach(pack => pack.localSource.revoke()));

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

test('caller cancellation releases the first folder’s blobs and stops the remaining imports', async (t) => {
  const controller = new AbortController();
  const host = await makeHost(t, {
    [INDEX_URL]: json({ packs: ['first', 'second', 'third'] }),
    ...packFiles('first', 'first'),
  }, url => {
    if (!url.endsWith('/second/pack.json')) return false;
    controller.abort();
    return true;
  });

  const allocated = [];
  const result = await loadLocalAvatarPacks({
    indexUrl: host.indexUrl,
    reservedIds: new Set(),
    signal: controller.signal,
    createObjectUrl(bytes, mime) {
      const url = browserCreateObjectUrl(bytes, mime);
      allocated.push(url);
      return url;
    },
  });
  assert.deepEqual(result, { packs: [], failures: [] });
  assert.ok(allocated.length > 0, 'abort after the first pack has loaded');
  for (const url of allocated) await assert.rejects(fetch(url), TypeError);
  assert.ok(!host.requests.some(url => url.includes('/third/')));
});

test('startup imports skip conflicting IDs and reject unsafe paths while preserving my_parts/', async (t) => {
  const makeRigWithSrc = (id, src) => ({
    ...rigJson(id),
    parts: [part('body', src, 0)],
  });
  const baseMyParts = `${ORIGIN}/app/avatars/custom-dir`;
  const host = await makeHost(t, {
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
    [`${baseMyParts}/pack.json`]: json({
      ...packJson('custom_dir'),
      avatar: { candidates: ['my_parts/body.png'] },
    }),
    [`${baseMyParts}/rig.json`]: json(makeRigWithSrc('custom_dir', 'my_parts/body.png')),
    [`${baseMyParts}/my_parts/body.png`]: { status: 200, type: 'image/png', body: PNG },
  });

  const result = await loadLocalAvatarPacks({ indexUrl: host.indexUrl, reservedIds: new Set(['langcore']) });
  t.after(() => result.packs.forEach(pack => pack.localSource.revoke()));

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
