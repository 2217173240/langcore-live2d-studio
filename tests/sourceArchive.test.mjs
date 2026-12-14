import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { sourceArchive } from '../config/sourceArchive.ts';

test('demo ZIP ships only Banana art, preserves notices and publishes the same text-only README', () => {
  const plugin = sourceArchive();
  const files = new Map();
  plugin.config();
  plugin.generateBundle.call({ emitFile: ({ fileName, source }) => files.set(fileName, source) });
  const zip = unzipSync(files.get('downloads/banana-source.zip'));
  const prefix = 'banana-live2d-studio/';
  const paths = Object.keys(zip).map(key => {
    assert.ok(key.startsWith(prefix) && !key.includes('..'));
    return key.slice(prefix.length);
  });
  const read = path => Buffer.from(zip[prefix + path]);
  const rig = JSON.parse(read('public/characters/dafeiyu/rig.json'));
  const textures = rig.parts.map(part => 'public/' + part.src.slice(2));
  const images = paths.filter(path => /\.(png|jpe?g|webp|svg|gif|avif|mp4|webm|m4a|mp3|wav|mov)$/i.test(path));
  assert.deepEqual(new Set(images), new Set(['public/characters/dafeiyu/avatar.png', ...textures]));
  assert.deepEqual(paths.filter(path => path.endsWith('/pack.json')), ['src/characters/dafeiyu/pack.json']);
  assert.equal(paths.some(path => path.startsWith('public/characters/') && !path.startsWith('public/characters/dafeiyu/')), false);
  for (const path of ['LICENSE', 'docs/ASSETS_LICENSE.md', 'public/characters/dafeiyu/NOTICE.txt', 'public/characters/dafeiyu/rig.json', ...images]) {
    assert.ok(read(path).equals(readFileSync(path)), path);
  }
  const instructions = read('README.txt').toString();
  assert.equal(instructions, files.get('downloads/README.txt'));
  assert.doesNotMatch(instructions, /<[^>]+>|!\[|\]\(|\.(gif|png|jpe?g|webp|mp4|webm)\b/i);
  for (const text of [instructions, read('public/characters/dafeiyu/NOTICE.txt').toString()]) {
    assert.match(text, /2217173240/);
    assert.match(text, /禁止商用/);
    assert.match(text, /CC BY-NC-ND 4\.0/);
  }
});
