import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { createServer } from 'vite';

test('desktop and mobile toolbars omit the standalone brand, retaining character and community controls', async (t) => {
  const vite = await createServer({
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { QQ_GROUP_URL, X_POST_URL, BILIBILI_URL, DISCORD_URL, GITHUB_REPO_URL } =
    await vite.ssrLoadModule('/src/components/BrandLinkWithGuide.tsx');
  for (const file of ['TopToolbar.tsx', 'MobileStudioChrome.tsx']) {
    const source = readFileSync(new URL(`../src/components/${file}`, import.meta.url), 'utf8');
    assert.match(source, /<CharacterSwitcher\b/);
    assert.doesNotMatch(source, /<StudioBrand\b|<BrandLink\b|brand-short|studio-brand/);
  }
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /studio-brand|brand-short|brand-full/);
  for (const [url, hostname] of [
    [QQ_GROUP_URL, 'qm.qq.com'], [X_POST_URL, 'x.com'], [BILIBILI_URL, 'www.bilibili.com'],
    [DISCORD_URL, 'discord.gg'], [GITHUB_REPO_URL, 'github.com'],
  ]) assert.equal(new URL(url).hostname, hostname);
});

const singlePack = !existsSync(new URL("../public/characters/", import.meta.url));
for (const file of ['README.md', 'README.en.md', 'docs/README.zh-TW.md', 'docs/README.ja.md', 'docs/README.ko.md']) {
  test(`${file} retains the project community links without company promotion`, { skip: singlePack }, () => {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /mp\.weixin\.qq\.com|wechat-feature\.jpg/i);
    for (const hostname of ['qm.qq.com', 'x.com', 'discord.gg', 'www.bilibili.com']) {
      assert.ok(text.includes(`https://${hostname}/`), hostname);
    }
  });
}
