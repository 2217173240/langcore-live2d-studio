import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zipSync } from 'fflate';
import { writeZip } from '../src/export/zipWriter.ts';
import {
  loadLocalCharacterZip,
  parseLocalCharacterFiles,
  resolveLocalRigAssets,
  prepareRigExport,
} from '../src/packages/localCharacterPack.ts';
import { loadCharacterRigWithFallback } from '../src/characters/remoteRigLoader.ts';
import { augmentRigManifest } from '../src/accessories/userAccessories.ts';

function utf8(obj) {
  return new TextEncoder().encode(typeof obj === 'string' ? obj : JSON.stringify(obj));
}

function makeMinimalPackJson(id, name = 'Test Wolf') {
  return {
    schema: 1,
    id,
    order: 90,
    accent: '#0284C7',
    assetBase: `./characters/${id}`,
    rigFile: 'rig.json',
    avatar: { candidates: ['avatar.png'], badgeStyle: 'portrait' },
    render: { bangsShadow: { alpha: 0.2, offsetY: 11 }, lashBend: true, mouthLine: true },
    props: [],
    license: 'Private Client License',
    i18n: {
      'zh-CN': {
        name,
        studioTitle: `${name} Studio`,
        tagline: '测试角色',
        description: '本地私有角色包测试',
        featureHint: '零上传本地渲染',
        keywords: `${id} test`,
      },
      en: {
        name,
        studioTitle: `${name} Studio`,
        tagline: 'Test Character',
        description: 'Local private pack test',
        featureHint: 'Zero-upload local render',
        keywords: `${id} test`,
      },
    },
  };
}

function makeMinimalRigJson(id) {
  return {
    schema: 2,
    modelName: id,
    canvasWidth: 1200,
    canvasHeight: 1600,
    headPivot: [600, 620],
    neckPivot: [600, 740],
    eyeLCenter: [660, 450],
    eyeRCenter: [520, 450],
    mouthCenter: [590, 580],
    parts: [
      {
        id: 'tail_base',
        name: 'Tail',
        nameZh: '尾巴',
        group: 'body',
        zIndex: 0,
        pivot: [585, 965],
        meshCols: 16,
        meshRows: 12,
        src: `./characters/${id}/parts/tail_base.png`,
        bounds: { x: 160, y: 780, w: 880, h: 420 },
        visible: true,
        opacity: 1,
      },
      {
        id: 'hair_bangs_crown',
        name: 'Crown Fur',
        nameZh: '顶发',
        group: 'hair',
        zIndex: 1,
        pivot: [600, 320],
        meshCols: 8,
        meshRows: 8,
        src: `./characters/${id}/parts/hair_bangs_crown.png`,
        bounds: { x: 460, y: 180, w: 280, h: 200 },
        visible: true,
        opacity: 1,
      },
    ],
  };
}

const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('an incomplete root pack cannot borrow a matching texture from a nested variant', async (t) => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url));
  const rig = read('public/model/rig.json');
  const root = [
    { path: 'pack.json', data: read('src/characters/langcore/pack.json') },
    { path: 'rig.json', data: rig },
    ...JSON.parse(rig).parts.map(({ src }) => ({
      path: 'parts/' + src.split('/').at(-1), data: read('public/' + src),
    })),
  ];
  const variant = root.map(({ path, data }) => ({ path: 'variant/' + path, data }));
  const complete = await loadLocalCharacterZip(writeZip([...root, ...variant]));
  t.after(() => complete.forEach(pack => pack.localSource.revoke()));
  assert.equal(complete.length, 2);

  const missingFace = root.filter(entry => entry.path !== 'parts/face_base.png');
  await assert.rejects(loadLocalCharacterZip(writeZip([...missingFace, ...variant])), /Missing local part texture.*face_base/);
});

test('parseLocalCharacterFiles parses nested delivery archive, skips PSD, and loads with zero HTTP fetch', async () => {
  const allocated = [];
  const revoked = [];
  let seq = 1;

  const packs = parseLocalCharacterFiles(
    [
      { path: 'delivery-v2/full_100_layers.psd', bytes: new Uint8Array(64) },
      { path: '__MACOSX/delivery-v2/._pack.json', bytes: new Uint8Array(16) },
      { path: 'delivery-v2/characters/custom_wolf/pack.json', bytes: utf8(makeMinimalPackJson('custom_wolf')) },
      { path: 'delivery-v2/characters/custom_wolf/rig.json', bytes: utf8(makeMinimalRigJson('custom_wolf')) },
      { path: 'delivery-v2/characters/custom_wolf/avatar.png', bytes: FAKE_PNG },
      { path: 'delivery-v2/characters/custom_wolf/parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'delivery-v2/characters/custom_wolf/parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:test',
      label: 'delivery-v2.zip',
      createObjectUrl: (_bytes, mime) => {
        const u = `blob:test/${seq++}?type=${mime}`;
        allocated.push(u);
        return u;
      },
      revokeObjectUrl: (u) => revoked.push(u),
    }
  );

  assert.equal(packs.length, 1);
  const pack = packs[0];
  assert.equal(pack.id, 'custom_wolf');
  assert.equal(pack.avatar.candidates.length, 1);
  assert.ok(pack.localSource);

  let uploadedManifest = null;
  const loaded = await loadCharacterRigWithFallback({
    pack,
    fetchImpl: async () => {
      throw new Error('fetchImpl must NEVER be called for local packs');
    },
    loadIntoRenderer: async (manifest) => {
      uploadedManifest = manifest;
    },
  });

  assert.ok(loaded);
  assert.ok(uploadedManifest);
  assert.equal(uploadedManifest.parts.length, 2);
  assert.equal(uploadedManifest.parts[0].src.startsWith('blob:test/'), true);
  assert.equal(uploadedManifest.parts[1].src.startsWith('blob:test/'), true);

  pack.localSource.revoke();
  assert.equal(revoked.length, allocated.length);
});

test('local rig export keeps PNG and WebP paths and excludes worn accessories on reimport', async () => {
  const raw = makeMinimalRigJson('fox');
  raw.parts[1].src = 'parts/crown.webp';
  const open = (rig, session) => {
    let seq = 0;
    return parseLocalCharacterFiles([
      { path: 'pack.json', bytes: utf8(makeMinimalPackJson('fox')) },
      { path: 'rig.json', bytes: utf8(rig) },
      { path: 'parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'parts/crown.webp', bytes: FAKE_PNG },
    ], {
      sourceId: session, label: 'fox.zip', createObjectUrl: () => `blob:${session}/${++seq}`,
    })[0];
  };
  const pack = open(raw, 'first');
  const { baseData } = await loadCharacterRigWithFallback({ pack, loadIntoRenderer: async () => {} });
  const reordered = { ...baseData, parts: [...baseData.parts].reverse() };
  const manifest = augmentRigManifest(reordered, [{
    key: 'abc123', name: 'Hat', anchor: 'head', src: 'blob:first/hat', width: 32, height: 16,
    placement: { x: 0, y: 0, size: 1 },
  }]);
  const exported = prepareRigExport(pack, manifest, reordered);
  assert.deepEqual(exported.parts.map(p => p.src), ['parts/crown.webp', './characters/fox/parts/tail_base.png']);
  assert.doesNotMatch(JSON.stringify(exported), /blob:/);
  assert.equal(manifest.parts.length, 3);
  assert.ok(manifest.parts.every(p => p.src.startsWith('blob:first/')));
  assert.deepEqual(prepareRigExport(pack, reordered, reordered), exported);
  assert.equal(prepareRigExport(pack, manifest, { ...reordered, packId: 'other' }), null);
  assert.equal(prepareRigExport(pack, manifest, null), null);
  const reopened = open(exported, 'second');
  const result = await loadCharacterRigWithFallback({ pack: reopened, loadIntoRenderer: async () => {} });
  assert.equal(result.manifest.parts.length, 2);
  assert.ok(result.manifest.parts.every(p => p.src.startsWith('blob:second/')));
});

test('hosted rig export still uses the live manifest and restores optimized PNG paths', () => {
  const manifest = { parts: [
    { id: 'eye', src: './assets/opt/model/parts/eye.1234abcd.webp' },
    { id: 'hat', src: 'https://example.com/hat.webp' },
  ] };
  const exported = prepareRigExport({ id: 'hosted' }, manifest, null);
  assert.deepEqual(exported.parts.map(p => p.src), ['./model/parts/eye.png', 'https://example.com/hat.webp']);
});

test('parseLocalCharacterFiles revokes all blob URLs on invalid rig and disambiguates colliding IDs', () => {
  const allocated = [];
  const revoked = [];
  let seq = 1;

  assert.throws(
    () =>
      parseLocalCharacterFiles(
        [
          { path: 'pack.json', bytes: utf8(makeMinimalPackJson('broken_char')) },
          { path: 'rig.json', bytes: utf8(makeMinimalRigJson('broken_char')) },
          { path: 'parts/tail_base.png', bytes: FAKE_PNG },
          // Missing hair_bangs_crown.png must fail eagerly and revoke tail_base blob!
        ],
        {
          sourceId: 'zip:broken',
          label: 'broken.zip',
          createObjectUrl: () => {
            const u = `blob:broken/${seq++}`;
            allocated.push(u);
            return u;
          },
          revokeObjectUrl: (u) => revoked.push(u),
        }
      ),
    /Missing local part texture/
  );
  assert.equal(allocated.length, 1);
  assert.deepEqual(revoked, allocated);

  // Reserved ID collision automatically prefixes `local:`
  const packs = parseLocalCharacterFiles(
    [
      { path: 'pack.json', bytes: utf8(makeMinimalPackJson('langcore')) },
      { path: 'rig.json', bytes: utf8(makeMinimalRigJson('langcore')) },
      { path: 'parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:collide',
      label: 'collide.zip',
      reservedIds: new Set(['langcore']),
      createObjectUrl: () => `blob:collide/${seq++}`,
      revokeObjectUrl: () => {},
    }
  );
  assert.equal(packs[0].id, 'local:langcore');
});

test('case-insensitive and basename aliases never shadow exact ZIP texture or portrait paths', async (t) => {
  const lower = readFileSync(new URL('../public/model/parts/brow_L.png', import.meta.url));
  const upper = readFileSync(new URL('../public/model/parts/brow_R.png', import.meta.url));
  const portrait = readFileSync(new URL('../public/model/parts/ahoge.png', import.meta.url));
  const rig = makeMinimalRigJson('duo');
  rig.parts[0].src = 'parts/hair.png';
  rig.parts[1].src = 'parts/HAIR.PNG';
  const pack = makeMinimalPackJson('duo');
  pack.avatar.candidates = ['hair.png'];
  for (const entries of [
    [['hair.png', portrait], ['parts/hair.png', lower], ['parts/HAIR.PNG', upper]],
    [['parts/HAIR.PNG', upper], ['parts/hair.png', lower], ['hair.png', portrait]],
  ]) {
    const zip = zipSync({
      'pack.json': utf8(pack),
      'rig.json': utf8(rig),
      ...Object.fromEntries(entries),
    });
    const [loaded] = await loadLocalCharacterZip(new Blob([zip]));
    t.after(() => loaded.localSource.revoke());
    const read = async url => Buffer.from(await (await fetch(url)).arrayBuffer());
    await loadCharacterRigWithFallback({
      pack: loaded,
      loadIntoRenderer: async ({ parts }) => {
        assert.ok((await read(parts[0].src)).equals(lower), 'lowercase texture');
        assert.ok((await read(parts[1].src)).equals(upper), 'uppercase texture');
      },
    });
    assert.ok((await read(loaded.avatar.candidates[0])).equals(portrait), 'root portrait');
  }
});

test('loadLocalCharacterZip reads a compressed delivery and uses its filename as the pack label', async () => {
  const zipBytes = zipSync({
    'client-delivery/huge_layered.psd': new Uint8Array(1024),
    'client-delivery/characters/demo_fox/pack.json': utf8(makeMinimalPackJson('demo_fox', 'Demo Fox')),
    'client-delivery/characters/demo_fox/rig.json': utf8(makeMinimalRigJson('demo_fox')),
    'client-delivery/characters/demo_fox/avatar.png': FAKE_PNG,
    'client-delivery/characters/demo_fox/parts/tail_base.png': FAKE_PNG,
    'client-delivery/characters/demo_fox/parts/hair_bangs_crown.png': FAKE_PNG,
  });

  const blob = new Blob([zipBytes], { type: 'application/zip' });
  Object.defineProperty(blob, 'name', { value: 'client-delivery.zip' });
  const packs = await loadLocalCharacterZip(blob);
  try {
    assert.equal(packs.length, 1);
    assert.equal(packs[0].id, 'demo_fox');
    assert.equal(packs[0].localSource.label, 'client-delivery.zip');
  } finally {
    packs.forEach((p) => p.localSource?.revoke());
  }
});

test('parseLocalCharacterFiles supports standard pack.json "rig" field with precedence over "rigFile"', () => {
  let seq = 1;
  const studioPack = makeMinimalPackJson('studio_cat', 'Studio Cat');
  delete studioPack.rigFile;
  studioPack.rig = 'custom-rig.json';

  const studioPacks = parseLocalCharacterFiles(
    [
      { path: 'studio_cat/pack.json', bytes: utf8(studioPack) },
      { path: 'studio_cat/custom-rig.json', bytes: utf8(makeMinimalRigJson('studio_cat')) },
      { path: 'studio_cat/parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'studio_cat/parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:studio',
      label: 'studio.zip',
      createObjectUrl: () => `blob:studio/${seq++}`,
      revokeObjectUrl: () => {},
    }
  );
  assert.equal(studioPacks.length, 1);
  assert.equal(studioPacks[0].id, 'studio_cat');

  const bothPack = makeMinimalPackJson('both_cat', 'Both Cat');
  bothPack.rig = 'preferred-rig.json';
  bothPack.rigFile = 'missing-rig.json';

  const bothPacks = parseLocalCharacterFiles(
    [
      { path: 'both_cat/pack.json', bytes: utf8(bothPack) },
      { path: 'both_cat/preferred-rig.json', bytes: utf8(makeMinimalRigJson('both_cat')) },
      { path: 'both_cat/parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'both_cat/parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:both',
      label: 'both.zip',
      createObjectUrl: () => `blob:both/${seq++}`,
      revokeObjectUrl: () => {},
    }
  );
  assert.equal(bothPacks.length, 1);
  assert.equal(bothPacks[0].id, 'both_cat');
});

test('loadLocalCharacterZip rejects and terminates worker on worker.onmessageerror', async () => {
  const OriginalWorker = globalThis.Worker;
  let terminated = false;

  class MockMessageErrorWorker {
    onmessage = null;
    onerror = null;
    onmessageerror = null;
    postMessage() {
      queueMicrotask(() => {
        this.onmessageerror?.(new MessageEvent('messageerror'));
      });
    }
    terminate() {
      terminated = true;
    }
  }

  globalThis.Worker = MockMessageErrorWorker;
  try {
    const blob = new Blob([new Uint8Array([0x50, 0x4b, 0x05, 0x06])], { type: 'application/zip' });
    Object.defineProperty(blob, 'name', { value: 'corrupt-reply.zip' });
    const result = Promise.race([
      loadLocalCharacterZip(blob),
      new Promise((_, reject) => setTimeout(() => reject(new Error('worker.onmessageerror hung')), 200)),
    ]);
    await assert.rejects(result, /Failed to decode local character ZIP worker response/);
    assert.equal(terminated, true);
  } finally {
    if (OriginalWorker === undefined) {
      delete globalThis.Worker;
    } else {
      globalThis.Worker = OriginalWorker;
    }
  }
});

test('parseLocalCharacterFiles rejects scheme/control/absolute prefix bypasses and preserves my_parts/ segments', () => {
  for (const badSrc of [
    'https://evil.example/parts/tail_base.png',
    '/abs/parts/tail_base.png',
    './/parts/tail_base.png',
    'a\\parts/tail_base.png',
    'a\u0000/parts/tail_base.png',
    'prefix?query=1/parts/tail_base.png',
    'prefix#frag/parts/tail_base.png',
    'prefix%2f../parts/tail_base.png',
  ]) {
    const rig = makeMinimalRigJson('bad_src');
    rig.parts = [{ ...rig.parts[0], src: badSrc }];
    assert.throws(
      () =>
        parseLocalCharacterFiles(
          [
            { path: 'pack.json', bytes: utf8(makeMinimalPackJson('bad_src')) },
            { path: 'rig.json', bytes: utf8(rig) },
            { path: 'parts/tail_base.png', bytes: FAKE_PNG },
          ],
          {
            sourceId: 'zip:bad-src',
            label: 'bad-src.zip',
            createObjectUrl: () => 'blob:bad/0',
            revokeObjectUrl: () => {},
          }
        ),
      `expected "${badSrc}" to be rejected`
    );
  }

  const myPartsRig = makeMinimalRigJson('my_parts_char');
  myPartsRig.parts = [{ ...myPartsRig.parts[0], src: 'my_parts/tail_base.png' }];
  let seq = 1;
  const [pack] = parseLocalCharacterFiles(
    [
      { path: 'pack.json', bytes: utf8(makeMinimalPackJson('my_parts_char')) },
      { path: 'rig.json', bytes: utf8(myPartsRig) },
      { path: 'parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'my_parts/tail_base.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:my-parts',
      label: 'my-parts.zip',
      createObjectUrl: () => `blob:my-parts/${seq++}`,
      revokeObjectUrl: () => {},
    }
  );
  const resolved = resolveLocalRigAssets(pack.localSource.rigJson, pack.localSource.assetUrls);
  assert.equal(resolved.parts[0].src, pack.localSource.assetUrls.get('my_parts/tail_base.png'));
});

test('resolveLocalRigAssets keeps same-named textures in different folders apart with a ./ prefix', () => {
  const assetUrls = new Map([
    ['front/parts/hair.png', 'blob:front'],
    ['back/parts/hair.png', 'blob:back'],
    ['hair.png', 'blob:front'],
  ]);
  const resolve = (...srcs) =>
    resolveLocalRigAssets({ parts: srcs.map((src) => ({ src })) }, assetUrls).parts.map((p) => p.src);

  assert.deepEqual(resolve('front/parts/hair.png', 'back/parts/hair.png'), ['blob:front', 'blob:back']);
  assert.deepEqual(resolve('./front/parts/hair.png', './back/parts/hair.png'), ['blob:front', 'blob:back']);
  assert.deepEqual(resolve('./Front/parts/HAIR.PNG', './Back/parts/HAIR.PNG'), ['blob:front', 'blob:back']);
});

test('local images reject invalid paths, accept nested parts prefixes and match uppercase avatar filenames', () => {
  const unsafeDirectMap = new Map([
    ['bad name.png', 'blob:unsafe/1'],
    ['parts/tail_base.png', 'blob:safe/tail'],
  ]);
  assert.throws(
    () => resolveLocalRigAssets({ parts: [{ src: 'bad name.png' }] }, unsafeDirectMap)
  );

  const nestedParts = resolveLocalRigAssets(
    { parts: [{ src: 'archive/parts/sub/parts/tail_base.png' }] },
    unsafeDirectMap
  );
  assert.equal(nestedParts.parts[0].src, 'blob:safe/tail');

  let seq = 1;
  const [pack] = parseLocalCharacterFiles(
    [
      { path: 'pack.json', bytes: utf8(makeMinimalPackJson('upper_avatar')) },
      { path: 'rig.json', bytes: utf8(makeMinimalRigJson('upper_avatar')) },
      { path: 'AVATAR.PNG', bytes: FAKE_PNG },
      { path: 'parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:upper-avatar',
      label: 'upper-avatar.zip',
      createObjectUrl: () => `blob:upper/${seq++}`,
      revokeObjectUrl: () => {},
    }
  );
  assert.equal(pack.avatar.candidates.length, 1);
});

test('parseLocalCharacterFiles honors declared pack.json avatar.candidates and falls back to root avatar', () => {
  let seq = 1;
  const packJson = {
    ...makeMinimalPackJson('custom_avatar_pack'),
    avatar: {
      candidates: ['./portrait.webp', 'parts/tail_base.png', '../escape.png', 'missing.png'],
      badgeStyle: 'portrait',
    },
  };
  const [pack] = parseLocalCharacterFiles(
    [
      { path: 'pack.json', bytes: utf8(packJson) },
      { path: 'rig.json', bytes: utf8(makeMinimalRigJson('custom_avatar_pack')) },
      { path: 'portrait.webp', bytes: FAKE_PNG },
      { path: 'parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:custom-avatar',
      label: 'custom-avatar.zip',
      createObjectUrl: (_bytes, mime) => `blob:avatar/${seq++}?type=${mime}`,
      revokeObjectUrl: () => {},
    }
  );
  assert.deepEqual(pack.avatar.candidates, [
    pack.localSource.assetUrls.get('portrait.webp'),
    pack.localSource.assetUrls.get('parts/tail_base.png'),
  ]);

  // Falls back to root avatar.png when declared candidates do not exist
  const fallbackPackJson = {
    ...makeMinimalPackJson('fallback_avatar_pack'),
    avatar: { candidates: ['nonexistent.png'], badgeStyle: 'portrait' },
  };
  const [fallbackPack] = parseLocalCharacterFiles(
    [
      { path: 'pack.json', bytes: utf8(fallbackPackJson) },
      { path: 'rig.json', bytes: utf8(makeMinimalRigJson('fallback_avatar_pack')) },
      { path: 'avatar.png', bytes: FAKE_PNG },
      { path: 'parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    {
      sourceId: 'zip:fallback-avatar',
      label: 'fallback-avatar.zip',
      createObjectUrl: () => `blob:fallback/${seq++}`,
      revokeObjectUrl: () => {},
    }
  );
  assert.deepEqual(fallbackPack.avatar.candidates, [
    fallbackPack.localSource.assetUrls.get('avatar.png'),
  ]);
});

test('parseLocalCharacterFiles parses extraOutfitAccessoryIds and rejects malformed values', () => {
  let seq = 1;
  const makeFiles = (extra) => [
    {
      path: 'pack.json',
      bytes: utf8({ ...makeMinimalPackJson('local_extra'), extraOutfitAccessoryIds: extra }),
    },
    { path: 'rig.json', bytes: utf8(makeMinimalRigJson('local_extra')) },
    { path: 'avatar.png', bytes: FAKE_PNG },
    { path: 'parts/tail_base.png', bytes: FAKE_PNG },
    { path: 'parts/hair_bangs_crown.png', bytes: FAKE_PNG },
  ];
  const opts = () => ({
    sourceId: `zip:local-extra-${seq}`,
    label: 'local-extra.zip',
    createObjectUrl: () => `blob:local-extra/${seq++}`,
    revokeObjectUrl: () => {},
  });

  const [pack] = parseLocalCharacterFiles(makeFiles(['bow_head_L', 'headdress']), opts());
  assert.deepEqual(pack.extraOutfitAccessoryIds, ['bow_head_L', 'headdress']);

  const [plain] = parseLocalCharacterFiles(
    [
      { path: 'pack.json', bytes: utf8(makeMinimalPackJson('local_plain')) },
      { path: 'rig.json', bytes: utf8(makeMinimalRigJson('local_plain')) },
      { path: 'avatar.png', bytes: FAKE_PNG },
      { path: 'parts/tail_base.png', bytes: FAKE_PNG },
      { path: 'parts/hair_bangs_crown.png', bytes: FAKE_PNG },
    ],
    opts()
  );
  assert.equal(plain.extraOutfitAccessoryIds, undefined);

  assert.throws(
    () => parseLocalCharacterFiles(makeFiles('bow_head_L'), opts()),
    /expected string array/
  );
});

test('parseLocalCharacterFiles keeps sibling transforms inside the import when ids are renamed', () => {
  const label = { 'zh-CN': '变身', en: 'Transform' };
  const files = (id, target) => [
    { path: `duo/${id}/pack.json`, bytes: utf8({ ...makeMinimalPackJson(id), transform: { target, label } }) },
    { path: `duo/${id}/rig.json`, bytes: utf8(makeMinimalRigJson(id)) },
    { path: `duo/${id}/parts/tail_base.png`, bytes: FAKE_PNG },
    { path: `duo/${id}/parts/hair_bangs_crown.png`, bytes: FAKE_PNG },
  ];
  const targetsOf = (entries, reservedIds) =>
    Object.fromEntries(
      parseLocalCharacterFiles(entries, {
        sourceId: 'zip:duo',
        label: 'duo.zip',
        reservedIds: new Set(reservedIds),
        createObjectUrl: () => 'blob:duo/0',
      }).map((p) => [p.id, p.transform.target])
    );
  const duo = [...files('light', 'dark'), ...files('dark', 'light')];

  assert.deepEqual(targetsOf(duo, []), { light: 'dark', dark: 'light' });
  assert.deepEqual(targetsOf(duo, ['light', 'dark']), {
    'local:light': 'local:dark',
    'local:dark': 'local:light',
  });
  assert.deepEqual(targetsOf(duo, ['dark']), { light: 'local:dark', 'local:dark': 'light' });
  // Pack ids are lowercased on import, so a target spelled like the original id must still match.
  assert.deepEqual(targetsOf([...files('Light', 'Dark'), ...files('Dark', 'Light')], []), {
    light: 'dark',
    dark: 'light',
  });
  // Only the spelling in pack.json or its lowercased id names a sibling.
  assert.deepEqual(targetsOf([...files('Light', 'dark'), ...files('Dark', 'LIGHT')], ['light', 'dark']), {
    'local:light': 'local:dark',
    'local:dark': 'LIGHT',
  });
  // Several packs may share one sibling.
  assert.deepEqual(targetsOf([...duo, ...files('gray', 'dark')], ['dark']), {
    light: 'local:dark',
    'local:dark': 'light',
    gray: 'local:dark',
  });
  // A target outside the import, or naming the pack itself, is not ours to rewrite.
  assert.deepEqual(targetsOf(files('hero', 'hero'), ['hero']), { 'local:hero': 'hero' });
  assert.deepEqual(targetsOf(files('Hero', 'Hero'), ['hero']), { 'local:hero': 'Hero' });
  assert.deepEqual(targetsOf(files('light', 'langcore'), ['light', 'langcore']), {
    'local:light': 'langcore',
  });
});

test('parseLocalCharacterFiles leaves a transform alone when several imported packs share its target id', () => {
  const label = { 'zh-CN': '变身', en: 'Transform' };
  const files = (dir, id, target) => [
    {
      path: `${dir}/pack.json`,
      bytes: utf8({ ...makeMinimalPackJson(id), ...(target ? { transform: { target, label } } : {}) }),
    },
    { path: `${dir}/rig.json`, bytes: utf8(makeMinimalRigJson(id)) },
    { path: `${dir}/parts/tail_base.png`, bytes: FAKE_PNG },
    { path: `${dir}/parts/hair_bangs_crown.png`, bytes: FAKE_PNG },
  ];
  for (const secondDark of ['dark', 'Dark']) {
    for (const reserved of [[], ['dark']]) {
      const packs = parseLocalCharacterFiles(
        [...files('a', 'dark'), ...files('b', secondDark), ...files('c', 'light', 'dark')],
        {
          sourceId: 'zip:ambiguous',
          label: 'ambiguous.zip',
          reservedIds: new Set(reserved),
          createObjectUrl: () => 'blob:ambiguous/0',
        }
      );
      assert.equal(packs.length, 3);
      assert.equal(packs[2].id, 'light');
      assert.equal(packs[2].transform.target, 'dark');
    }
  }
});

test('parseLocalCharacterFiles rejects unsafe path-traversal expression ids', () => {
  const makePackEntries = (exprId) => [
    {
      path: 'pack.json',
      bytes: utf8({
        ...makeMinimalPackJson('expr_guard'),
        expressions: [{ id: exprId, name: 'Test', params: { ParamCheek: 1 } }],
      }),
    },
    { path: 'rig.json', bytes: utf8(makeMinimalRigJson('expr_guard')) },
    { path: 'parts/tail_base.png', bytes: FAKE_PNG },
    { path: 'parts/hair_bangs_crown.png', bytes: FAKE_PNG },
  ];
  const opts = {
    sourceId: 'zip:expr-guard',
    label: 'expr-guard.zip',
    createObjectUrl: () => 'blob:expr-guard/0',
  };

  for (const badId of ['../evil', 'a/b', 'a\\b', '.', '..', 'a\u0000b']) {
    assert.throws(
      () => parseLocalCharacterFiles(makePackEntries(badId), opts),
      /Invalid expression id/i,
      `expected expression id "${badId}" to be rejected`
    );
  }

  // Ids that loaded before the guard must keep loading.
  for (const goodId of ['wink_v1.2-alt', '害羞', 'にこにこ', 'big smile', '_private', '-leading', 'a..b', 'x'.repeat(60)]) {
    const [valid] = parseLocalCharacterFiles(makePackEntries(goodId), opts);
    assert.equal(valid.expressions?.[0]?.id, goodId);
  }
});
