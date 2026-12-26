import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import test from 'node:test';

const file = path => new URL('../' + path, import.meta.url);
const pieces = JSON.parse(readFileSync(file('src/workshop/pieces.json'), 'utf8'));

test('workshop entries have unique sources, creator credits, local covers and five titles', () => {
  for (const key of ['id', 'href']) assert.equal(new Set(pieces.map(p => p[key])).size, pieces.length);
  for (const p of pieces) {
    assert.equal(new URL(p.href).protocol, 'https:');
    assert.ok(p.author.trim() && !/^BV[0-9a-z]{10}$/i.test(p.author), p.id);
    assert.match(p.cover, /^[\w.-]+\.(jpg|jpeg|webp|png)$/);
    assert.ok(statSync(file('docs/workshop/' + p.cover)).size > 0);
    if (new URL(p.href).hostname === 'www.bilibili.com' && new URL(p.href).pathname.startsWith('/video/')) {
      assert.ok(Number.isFinite(p.frameSeconds) && p.frameSeconds >= 0, 'Missing video timestamp: ' + p.id);
    }
    for (const lang of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']) assert.ok(p.title[lang]?.trim(), p.id);
  }
});
