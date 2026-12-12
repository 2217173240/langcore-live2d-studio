import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { cleanFace, DEFAULT_FACE, itemFromFile, itemToFile } from '../src/sarCard/sarPresets.ts';

test('SAR preserves an embedded character through file export, JSON decoding and import', () => {
  const bytes = readFileSync(new URL('../public/model/avatar.png', import.meta.url));
  const character = 'data:image/png;base64,' + bytes.toString('base64');
  const face = { ...DEFAULT_FACE, character };
  const item = itemFromFile(JSON.parse(itemToFile({ kind: 'face', name: face.title, face })));
  assert.equal(item.face.character, character);
  assert.deepEqual(Buffer.from(item.face.character.split(',')[1], 'base64'), bytes);
});

test('SAR rejects empty, non-base64, and incorrectly positioned padding in embedded artwork', () => {
  const prefix = 'data:image/png;base64,';
  for (const data of ['', '=', '==', 'YQ===x', 'YQ==\n', 'YQ__', 'Y Q', 'YQ=+', 'YQ==/']) {
    assert.throws(() => cleanFace({ character: prefix + data }), /bad image/);
  }
  assert.throws(() => cleanFace({ character: 'data:image/svg+xml;base64,YQ==' }), /bad image/);
});
