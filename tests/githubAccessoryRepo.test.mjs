import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TEMPLATE_REPO_SPEC,
  buildRepoBaseUrls,
  filterLoadableAccessories,
  getAlternateGitHubAccessoryUrl,
  isAllowedRemoteAccessoryUrl,
  isSafeAccessoryAssetPath,
  parseAccessoriesManifest,
  parseGitHubRepoSpec,
  resolveRepoAccessoryName,
} from '../src/accessories/githubAccessoryRepo.ts';
import { parseWorn, serializeWorn } from '../src/accessories/userAccessories.ts';

test('parseGitHubRepoSpec accepts owner/repo, owner/repo@ref, and GitHub URLs', () => {
  const short = parseGitHubRepoSpec(TEMPLATE_REPO_SPEC);
  assert.deepEqual(short, {
    owner: 'Misakago',
    repo: 'langcore-live2d-accessories-template',
    ref: 'main',
    spec: 'Misakago/langcore-live2d-accessories-template',
    repoUrl: 'https://github.com/Misakago/langcore-live2d-accessories-template',
  });

  const withRef = parseGitHubRepoSpec('Misakago/my-pack@v1.2.0');
  assert.equal(withRef?.ref, 'v1.2.0');
  assert.equal(withRef?.spec, 'Misakago/my-pack@v1.2.0');

  const fromUrl = parseGitHubRepoSpec('https://github.com/Misakago/my-pack.git');
  assert.equal(fromUrl?.spec, 'Misakago/my-pack');

  const fromTreeUrl = parseGitHubRepoSpec('https://github.com/Misakago/my-pack/tree/feature/hats');
  assert.equal(fromTreeUrl?.ref, 'feature/hats');
  assert.equal(fromTreeUrl?.spec, 'Misakago/my-pack@feature/hats');
});

test('parseGitHubRepoSpec rejects non-GitHub URLs, traversal, and invalid specs', () => {
  assert.equal(parseGitHubRepoSpec(''), null);
  assert.equal(parseGitHubRepoSpec('http://github.com/a/b'), null);
  assert.equal(parseGitHubRepoSpec('https://evil.example/a/b'), null);
  assert.equal(parseGitHubRepoSpec('../etc/passwd'), null);
  assert.equal(parseGitHubRepoSpec('owner/..'), null);
  assert.equal(parseGitHubRepoSpec('owner/repo@../main'), null);
  assert.equal(parseGitHubRepoSpec('onlyone'), null);
});

test('isSafeAccessoryAssetPath and isAllowedRemoteAccessoryUrl enforce PNG-only GitHub paths', () => {
  assert.equal(isSafeAccessoryAssetPath('assets/octocat-headband.png'), true);
  assert.equal(isSafeAccessoryAssetPath('assets/sub/hat.PNG'), true);
  assert.equal(isSafeAccessoryAssetPath('assets/../secret.png'), false);
  assert.equal(isSafeAccessoryAssetPath('assets/evil.svg'), false);
  assert.equal(isSafeAccessoryAssetPath('https://evil.com/hat.png'), false);
  assert.equal(isSafeAccessoryAssetPath('other/hat.png'), false);

  assert.equal(
    isAllowedRemoteAccessoryUrl('https://raw.githubusercontent.com/Misakago/repo/main/assets/octocat.png'),
    true
  );
  assert.equal(
    isAllowedRemoteAccessoryUrl('https://cdn.jsdelivr.net/gh/Misakago/repo@main/assets/octocat.png'),
    true
  );
  assert.equal(isAllowedRemoteAccessoryUrl('https://evil.com/assets/octocat.png'), false);
  assert.equal(isAllowedRemoteAccessoryUrl('https://raw.githubusercontent.com/a/b/main/assets/x.svg'), false);
  assert.equal(isAllowedRemoteAccessoryUrl('https://raw.githubusercontent.com/a/b/main/../x.png'), false);
});

test('parseAccessoriesManifest validates schema v1, filters unsafe items, and resolves localized names', () => {
  const repo = parseGitHubRepoSpec(TEMPLATE_REPO_SPEC);
  assert.ok(repo);
  const [rawBase] = buildRepoBaseUrls(repo);

  const loaded = parseAccessoriesManifest(
    {
      schema: 1,
      name: 'LangCore Template Pack',
      author: 'Misakago',
      license: 'CC-BY-NC-ND-4.0',
      items: [
        {
          id: 'octocat-headband',
          name: { 'zh-CN': '章鱼猫头饰', en: 'GitHub Octocat Headband' },
          file: 'assets/octocat-headband.png',
          anchor: 'head',
          x: 0,
          y: 0.1,
          scale: 1.1,
        },
        {
          id: 'bad-traversal',
          name: 'Evil',
          file: 'assets/../oops.png',
          anchor: 'head',
        },
        {
          id: 'bad-svg',
          name: 'SVG',
          file: 'assets/xss.svg',
          anchor: 'head',
        },
      ],
    },
    repo,
    rawBase
  );

  assert.equal(loaded.items.length, 1);
  assert.equal(loaded.items[0].id, 'octocat-headband');
  assert.equal(
    loaded.items[0].src,
    'https://raw.githubusercontent.com/Misakago/langcore-live2d-accessories-template/main/assets/octocat-headband.png'
  );
  assert.equal(resolveRepoAccessoryName(loaded.items[0], 'zh-CN'), '章鱼猫头饰');
  assert.equal(resolveRepoAccessoryName(loaded.items[0], 'en'), 'GitHub Octocat Headband');
  assert.match(loaded.items[0].key, /^[0-9a-f]{16}$/);
});

test('serializeWorn and parseWorn round-trip remote GitHub PNG accessories and drop blob drafts', () => {
  const remoteSrc =
    'https://raw.githubusercontent.com/Misakago/langcore-live2d-accessories-template/main/assets/octocat-headband.png';
  const serialized = serializeWorn([
    {
      key: '0123456789abcdef',
      libraryId: null,
      name: 'Octocat Headband',
      anchor: 'head',
      placement: { x: 0, y: 0.1, size: 1.1 },
      src: remoteSrc,
      width: 256,
      height: 256,
    },
    {
      key: 'abcdef012345',
      libraryId: null,
      name: 'Local Draft',
      anchor: 'float',
      placement: { x: 0, y: 0, size: 1.2 },
      src: 'blob:http://localhost:5173/1234',
      width: 128,
      height: 128,
    },
  ]);

  const parsed = parseWorn(serialized);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].key, '0123456789abcdef');
  assert.equal(parsed[0].src, remoteSrc);
  assert.equal(parsed[0].name, 'Octocat Headband');
});

test('getAlternateGitHubAccessoryUrl mirrors raw <-> jsDelivr and filterLoadableAccessories recovers from 429 without expiring worn items', async () => {
  const rawUrl = 'https://raw.githubusercontent.com/Misakago/demo/feat/hats/assets/bow.png';
  const jsdUrl = 'https://cdn.jsdelivr.net/gh/Misakago/demo@feat/hats/assets/bow.png';
  assert.equal(getAlternateGitHubAccessoryUrl(rawUrl), jsdUrl);
  assert.equal(getAlternateGitHubAccessoryUrl(jsdUrl), rawUrl);
  // Owner or repo literally named "assets" must not confuse the /assets/ path split
  assert.equal(
    getAlternateGitHubAccessoryUrl('https://raw.githubusercontent.com/assets/assets/main/assets/hat.png'),
    'https://cdn.jsdelivr.net/gh/assets/assets@main/assets/hat.png'
  );
  assert.equal(
    getAlternateGitHubAccessoryUrl('https://cdn.jsdelivr.net/gh/assets/assets@feat/hats/assets/hat.png'),
    'https://raw.githubusercontent.com/assets/assets/feat/hats/assets/hat.png'
  );
  assert.equal(getAlternateGitHubAccessoryUrl('https://evil.example/assets/bow.png'), null);

  const worn = [
    {
      key: '1111111111111111',
      libraryId: null,
      name: 'Rate-limited Bow',
      anchor: 'head',
      placement: { x: 0, y: 0, size: 1 },
      src: rawUrl,
      width: 128,
      height: 128,
    },
    {
      key: '2222222222222222',
      libraryId: null,
      name: 'Deleted Hat',
      anchor: 'head',
      placement: { x: 0, y: 0, size: 1 },
      src: 'https://raw.githubusercontent.com/Misakago/demo/main/assets/deleted.png',
      width: 128,
      height: 128,
    },
  ];

  const probeCalls = [];
  const kept = await filterLoadableAccessories(worn, {
    fetchImpl: async (url) => {
      const u = String(url);
      if (u === rawUrl) return { ok: false, status: 429 };
      if (u === jsdUrl) return { ok: true, status: 200 };
      return { ok: false, status: 404 };
    },
    probeImpl: async (url) => {
      probeCalls.push(url);
      throw new Error('image failed');
    },
  });

  // Rate-limited item switches to jsDelivr mirror cleanly without calling probeImpl on the 429 host
  assert.equal(kept.length, 1);
  assert.equal(kept[0].key, '1111111111111111');
  assert.equal(kept[0].src, jsdUrl);
  assert.equal(probeCalls.includes(rawUrl), false);
});
