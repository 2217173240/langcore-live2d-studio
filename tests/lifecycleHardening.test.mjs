import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';
import { resolveObjectURL } from 'node:buffer';
import { browserCreateObjectUrl, parseLocalCharacterFiles } from '../src/packages/localCharacterPack.ts';
import { localCharacter } from './helpers/localCharacter.mjs';

let vite, registry;

before(async () => {
  vite = await createServer({
    root: path.resolve(import.meta.dirname, '..'),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  registry = await vite.ssrLoadModule('/src/characters/registry.ts');
});
after(() => vite?.close());

function importLocal(specs, reserved = []) {
  const files = specs.flatMap(([id, target], i) =>
    Object.entries(localCharacter(id, target)).map(([name, bytes]) => ({ path: `p${i}/${name}`, bytes })));
  return parseLocalCharacterFiles(files, {
    sourceId: 'zip:stages',
    label: 'stages.zip',
    reservedIds: new Set(reserved),
    createObjectUrl: browserCreateObjectUrl,
    revokeObjectUrl: URL.revokeObjectURL,
  });
}

test('registering, replacing and removing local packs releases only displaced textures', t => {
  const builtin = registry.CHARACTER_PACKS[0];
  const id = 'test-local-lifecycle-overwrite';
  const [collision, first] = importLocal([[builtin.id], [id]]);
  const [second] = importLocal([[id]]);
  t.after(() => {
    registry.unregisterLocalCharacterPack(id);
    for (const p of [collision, first, second]) p.localSource.revoke();
  });
  const texture = pack => resolveObjectURL(pack.localSource.assetUrls.values().next().value);
  assert.ok(texture(collision));
  registry.registerRemoteCharacterPacks([collision, first]);
  assert.equal(texture(collision), undefined);
  assert.equal(registry.findCharacterPack(builtin.id), builtin);

  // Re-registering a pack or a new wrapper around the same source keeps it usable.
  registry.registerRemoteCharacterPacks([first, { ...first }]);
  assert.ok(texture(registry.findCharacterPack(id)));
  registry.registerRemoteCharacterPacks([second]);
  assert.equal(texture(first), undefined);
  assert.ok(texture(registry.findCharacterPack(id)));
  assert.equal(registry.unregisterLocalCharacterPack(id), true);
  assert.equal(texture(second), undefined);
  assert.equal(registry.findCharacterPack(id), undefined);
});

test('late registry collisions keep independent imports addressable without overwriting textures', t => {
  const id = registry.CHARACTER_PACKS[0].id;
  const [seeded] = importLocal([[id]], [id]);
  const freshId = 'test-fresh-dedup-id';
  const imported = [...importLocal([[id], [freshId]]), ...importLocal([[freshId]])];
  registry.registerRemoteCharacterPacks([seeded]);
  const deduped = registry.deduplicateLocalCharacterPacks(imported);
  t.after(() => {
    for (const pack of [seeded, ...deduped]) registry.unregisterLocalCharacterPack(pack.id);
  });
  registry.registerRemoteCharacterPacks(deduped);
  assert.deepEqual(deduped.map(p => p.id), [`local:${id}-2`, freshId, `local:${freshId}`]);
  assert.equal(registry.findCharacterPack(seeded.id), seeded);
  for (const [index, pack] of deduped.entries()) {
    assert.equal(registry.findCharacterPack(pack.id).localSource, imported[index].localSource);
  }
});

test('local imports retarget only unambiguous sibling transforms across parse and registration', t => {
  const importPacks = (specs, atParse, atRegister = atParse) => {
    const parsed = importLocal(specs, atParse);
    t.after(() => parsed.forEach(pack => pack.localSource.revoke()));
    return registry.deduplicateLocalCharacterPacks(parsed, id => atRegister.includes(id))
      .map(p => [p.id, p.transform?.target]);
  };
  const hero = [['hero', 'hero']];
  assert.deepEqual(importPacks(hero, ['hero']), [['local:hero', 'hero']]);
  assert.deepEqual(importPacks(hero, [], ['hero']), [['local:hero', 'hero']]);

  // Parsing renames the second "dark", which must not make the first one look unique later.
  const twoDarks = [['dark'], ['dark'], ['light', 'dark']];
  for (const atParse of [[], ['dark']]) {
    assert.deepEqual(importPacks(twoDarks, atParse, ['dark']).at(-1), ['light', 'dark']);
  }

  // A sibling renamed at either stage, or at both, is followed by every pack that names it.
  const trio = [['Dark', 'light'], ['light', 'Dark'], ['gray', 'dark']];
  assert.deepEqual(importPacks(trio, [], ['dark']), [
    ['local:dark', 'light'],
    ['light', 'local:dark'],
    ['gray', 'local:dark'],
  ]);
  assert.deepEqual(importPacks(trio, ['dark'], ['dark', 'local:dark']), [
    ['local:dark-2', 'light'],
    ['light', 'local:dark-2'],
    ['gray', 'local:dark-2'],
  ]);

  // Here "local:dark" is written in pack.json, so it means the existing pack with that id.
  const explicit = [['dark'], ['light', 'local:dark']];
  assert.deepEqual(importPacks(explicit, ['dark'], ['dark', 'local:dark']), [
    ['local:dark-2', undefined],
    ['light', 'local:dark'],
  ]);
  assert.deepEqual(importPacks([['light', 'langcore']], ['light', 'langcore']), [
    ['local:light', 'langcore'],
  ]);
});
