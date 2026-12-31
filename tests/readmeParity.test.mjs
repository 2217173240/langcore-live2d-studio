import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const singlePack = !existsSync(new URL('public/characters/', root));
const guides = {
  简体中文: 'README.md',
  繁體中文: 'docs/README.zh-TW.md',
  English: 'README.en.md',
  日本語: 'docs/README.ja.md',
  한국어: 'docs/README.ko.md',
};
const deploymentGuide = new URL('docs/DEPLOYMENT.md', root);

// Identify required topics independently of each translation's reading order.
const topics = [
  ['title', 1, /LangCore Live2D Studio/],
  ['preview', 2, /实机预览|實機預覽|Studio preview|実機プレビュー|실행 화면/i],
  ['turns', 3, /头部转动|頭部轉動|Head turns|顔の向き|고개 돌리기/i],
  ['demo', 2, /IRIS · Silk/],
  ['gallery', 2, /角色胶囊|角色膠囊|Character gallery|キャラクター一覧|캐릭터 갤러리/i],
  ['collection', 2, /AI 娘合集|AI Girls|AI娘|AI 소녀/i],
  ['start', 2, /快速开始|快速開始|Quick start|クイックスタート|빠른 시작/i],
  ['local', 3, /本地运行|本機執行|Run locally|ローカル|로컬 실행/i],
  ['character', 2, /制作角色|製作角色|Build a character|キャラクター制作|캐릭터 제작/i],
  ['layers', 3, /四轮拆件|四輪拆件|Four-pass|4 パス|4단계/i],
  ['extensions', 2, /GitHub.*\?pkg=owner\/repo/],
  ['workshop', 2, /创意工坊|創意工坊|Community Workshop/i],
  ['links', 2, /相关链接|相關連結|Links|関連リンク|관련 링크/i],
  ['contributors', 2, /核心贡献者|核心貢獻者|Contributors|貢献者|기여자/i],
  ['thanks', 3, /致谢|致謝|Acknowledgements|謝辞|감사의 글/i],
  ['contribute', 2, /如何贡献|如何貢獻|Contributing|貢献方法|기여 방법/i],
  ['license', 2, /开源协议|開源授權|License|ライセンス|라이선스/i],
];

function anchors(markdown) {
  const names = new Set();
  for (const [, id] of markdown.matchAll(/<a\s+(?:name|id)=["']([^"']+)["']/gi)) names.add(id);
  for (const [, title] of markdown.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const text = title.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    names.add(text.toLowerCase().trim().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replaceAll(' ', '-'));
  }
  return names;
}

function checkLinks(markdown, file) {
  const targets = new Set();
  const hosts = new Set();
  const links = /\]\(([^)\s]+)\)|\b(href|src)=["']([^"']+)["']/gi;
  for (const [, md, attr, html] of markdown.matchAll(links)) {
    const link = md ?? html;
    const url = new URL(link, file);
    if (url.protocol === 'https:' && attr?.toLowerCase() !== 'src') hosts.add(url.hostname);
    if (url.protocol !== 'file:') continue;
    const fragment = decodeURIComponent(url.hash.slice(1));
    url.hash = '';
    url.search = '';
    assert.ok(existsSync(url), `Missing local target: ${link}`);
    if (attr?.toLowerCase() !== 'src') targets.add(url.href);
    if (fragment) {
      assert.ok(anchors(readFileSync(url, 'utf8')).has(fragment), `Missing anchor: ${link}`);
    }
  }
  return { targets, hosts };
}

test('the deployment guide documents the deploy command defined in package.json', { skip: singlePack }, () => {
  const { scripts } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  assert.ok(scripts.deploy?.trim(), 'Missing deploy script in package.json');
  assert.match(readFileSync(deploymentGuide, 'utf8'), /(?:^|[\s`])pnpm run deploy(?=$|[\s`])/m);
});

for (const [language, guide] of Object.entries(guides)) {
  test(`${guide} preserves the localized Studio guide and local links`, { skip: singlePack }, () => {
    const file = new URL(guide, root);
    const markdown = readFileSync(file, 'utf8');
    const headings = [...markdown.matchAll(/^(#{1,6}) +(.+)$/gm)];
    const sections = {};
    for (const [name, depth, topic] of topics) {
      const i = headings.findIndex(([, hashes, title]) => hashes.length === depth && topic.test(title));
      assert.ok(i >= 0, 'Missing topic in ' + guide + ' — ' + name);
      const [line, , title] = headings[i];
      const body = markdown.slice(headings[i].index + line.length, headings[i + 1]?.index);
      assert.ok(body.replace(/<!--[\s\S]*?-->|<[^>]*>/g, '').trim(), `Empty section: ${title}`);
      sections[name] = body;
    }
    const { targets, hosts } = checkLinks(markdown, file);
    assert.ok(targets.has(deploymentGuide.href), `${guide} must link to the deployment guide`);
    const nav = [...markdown.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
      .find(([, body]) => body.includes(`<strong>${language}</strong>`))?.[1];
    assert.ok(nav, `${guide} must mark the active language`);
    const languages = new Map([...nav.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([^<]+)<\/a>/gi)]
      .map(([, href, label]) => [label.trim(), new URL(href, file).href]));
    for (const [label, target] of Object.entries(guides)) {
      if (label === language) continue;
      assert.equal(languages.get(label), new URL(target, root).href, `${guide} → ${label}`);
    }
    assert.doesNotMatch(markdown, /mp\.weixin\.qq\.com|wechat-feature\.jpg/i);
    for (const host of [
      'langcore-live2d-studio.togetherconsider.workers.dev', 'live2d.misakamikoto.tech',
      'qm.qq.com', 'x.com', 'discord.gg', 'www.bilibili.com',
    ]) {
      assert.ok(hosts.has(host), `${guide} must link to ${host}`);
    }
    const { demo, collection, start, local, contributors, thanks, contribute, license } = sections;
    for (const credit of ['Young-skyyy', 'Sharou', '1.0368']) assert.ok(demo.includes(credit), credit);
    const originals = JSON.parse(readFileSync(new URL('artwork/ai-girls/sources.json', root), 'utf8'));
    assert.match(collection, new RegExp('\\b' + originals.length + '\\b'));
    for (const reference of ['characters/CREDITS.md#ai-', 'artwork/ai-girls/README.']) {
      assert.ok(collection.includes(reference), reference);
    }
    for (const command of ['pnpm install', 'pnpm run dev', 'pnpm run build']) {
      assert.ok(local.includes(command), command);
    }
    assert.match(start, /隐私模式|隱私模式|privacy mode|プライバシーモード|프라이버시 모드/i);
    assert.match(start, /预览|預覽|preview|プレビュー|미리보기/i);
    assert.match(start, /麦克风|麥克風|microphone|マイク|마이크/i);
    assert.match(start, /停止采集|停止採集|stop capture|取得を停止|수집을 중지/i);
    assert.match(start, /云端|雲端|cloud|クラウド|클라우드/i);
    assert.match(start, /密钥|金鑰|API key|API キー|API 키/i);
    assert.match(start, /发送给|傳送給|sends your text|送信され|전송됩니다/i);
    assert.match(sections.extensions, /postMessage/);
    assert.match(sections.links, /livliv-dev\/player/);
    for (const name of ['78percent', 'r-earth-or', 'monologue1555', 'BEIzzI-awa', '5tarry67', '2217173240', 'Molinzzj', 'HankGrimm']) {
      assert.ok(contributors.includes(`github.com/${name}`), name);
    }
    assert.match(thanks, /Codex for Open Source/);
    assert.match(contribute, /CONTRIBUTING\.md/);
    for (const term of ['AGPL-3.0', 'CC BY-NC-ND 4.0', 'Apache-2.0', 'characters/CREDITS.md']) {
      assert.ok(license.includes(term), term);
    }
  });
}
