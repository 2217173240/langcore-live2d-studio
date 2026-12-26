import { readFileSync } from 'node:fs';
import pack from '../../src/characters/langcore/pack.json' with { type: 'json' };
import rig from '../../public/model/rig.json' with { type: 'json' };

// A real layer with its original geometry, texture and localized pack metadata.
export function localCharacter(id = pack.id, target) {
  const part = rig.parts[0];
  const asset = part.src.replace(/^\.\/model\//, '');
  const encode = value => new TextEncoder().encode(JSON.stringify(value));
  return {
    'pack.json': encode({
      ...pack, id,
      transform: target ? { target, label: { 'zh-CN': target, en: target } } : undefined,
    }),
    'rig.json': encode({ ...rig, parts: [part] }),
    [asset]: readFileSync(new URL('../../public/' + part.src, import.meta.url)),
  };
}
