import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchesKeywordQuery,
  parseKeywordTokens,
} from '../src/characters/keywordMatch.ts';

test('matchesKeywordQuery prevents Latin/ASCII substring false triggers via Unicode word boundaries', () => {
  assert.equal(matchesKeywordQuery('I am a streamer today', ['ame']), false);
  assert.equal(matchesKeywordQuery('let us play a game', ['ame']), false);
  assert.equal(matchesKeywordQuery('check the camera feed', ['ame']), false);
  assert.equal(matchesKeywordQuery('staying alive on stream', ['live']), false);
  assert.equal(matchesKeywordQuery('pick a category', ['cat']), false);
  assert.equal(matchesKeywordQuery('super_ame_mode', ['ame']), false);
});

test('matchesKeywordQuery matches standalone Latin/ASCII tokens case-insensitively and after NFKC normalization', () => {
  assert.equal(matchesKeywordQuery('hello ame!', ['ame']), true);
  assert.equal(matchesKeywordQuery('Switch to AME now', ['ame']), true);
  assert.equal(matchesKeywordQuery('ＡＭＥ please', ['ame']), true);
  assert.equal(matchesKeywordQuery('go LIVE right now', ['live']), true);
  assert.equal(matchesKeywordQuery('a cute cat.', ['cat']), true);
  assert.equal(matchesKeywordQuery('give me a peace sign', ['wink', 'peace']), true);
});

test('matchesKeywordQuery matches CJK/Kana substrings only when token length >= 2', () => {
  assert.equal(matchesKeywordQuery('我要哭了', ['哭', '泪']), false);
  assert.equal(matchesKeywordQuery('ぴえん哭哭好委屈', ['ぴえん', '哭哭']), true);
  assert.equal(matchesKeywordQuery('现在配信開始吧', ['配信開始', '配信开始']), true);
  assert.equal(matchesKeywordQuery('配信終了おつかれさま', ['配信終了']), true);
  assert.equal(matchesKeywordQuery('', ['配信開始']), false);
  assert.equal(matchesKeywordQuery('hello', []), false);
});

test('parseKeywordTokens normalizes both whitespace-delimited strings and string arrays', () => {
  assert.deepEqual(parseKeywordTokens('  wink  剪刀手\tpeace  '), ['wink', '剪刀手', 'peace']);
  assert.deepEqual(parseKeywordTokens(['光环', '天使 halo', '']), ['光环', '天使', 'halo']);
  assert.deepEqual(parseKeywordTokens(undefined), []);
});
