import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCharacterSelection } from '../src/characters/selection.ts';

test('an initial load can retry without offering a nonexistent previous character', () => {
  const initial = resolveCharacterSelection('a', null, false);
  assert.equal(initial.activeId, 'a');
  assert.equal(initial.isInitialLoading, true);
  const failure = resolveCharacterSelection('a', null, true);
  assert.equal(failure.isInitialLoading, false);
  assert.equal(failure.canReturn, false);
});

test('a replacement becomes active only after it loads, including after retry', () => {
  const loading = resolveCharacterSelection('b', 'a', false);
  assert.equal(loading.activeId, 'a');
  assert.equal(loading.isSwitchingCharacter, true);
  const failed = resolveCharacterSelection('b', 'a', true);
  assert.equal(failed.activeId, 'a');
  assert.equal(failed.isSwitchingCharacter, false);
  assert.equal(failed.canReturn, true);
  for (const id of ['a', 'b']) {
    const done = resolveCharacterSelection(id, id, false);
    assert.equal(done.activeId, id);
    assert.equal(done.isSwitchingCharacter, false);
    assert.equal(done.canReturn, false);
  }
});
