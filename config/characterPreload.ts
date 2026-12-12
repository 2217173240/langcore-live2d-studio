import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';

type Pack = { id: string; disabled?: boolean; order: number; assetBase: string; rig?: string };
type Hints = Record<string, [string, string, string[]]>;

function hint(catalog: Hints, initial: string) {
  const query = new URLSearchParams(location.search);
  const key = query.get('mode') === 'pet' ? 'character' : 'char';
  const urls = catalog[query.get(key) || initial];
  if (!Array.isArray(urls) || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  const [rig, base, files] = urls;
  for (const file of ['', ...files]) {
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = file ? 'image' : 'fetch';
    link.crossOrigin = 'anonymous';
    link.href = file ? base + file : rig;
    document.head.append(link);
  }
}

// Start the selected local rig and textures while the Studio JS loads. No extra image copies.
export function characterPreload(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'studio-character-preload',
    apply: 'build',
    configResolved(resolved) { config = resolved; },
    transformIndexHtml() {
      const root = join(config.root, 'src/characters');
      const catalog: Hints = Object.create(null);
      const fish = /^(1|true)$/.test(config.env.VITE_SHOW_DAFEIYU || '');
      const packs = readdirSync(root).map(id => join(root, id, 'pack.json')).filter(existsSync)
        .map(file => JSON.parse(readFileSync(file,'utf8')) as Pack)
        .filter(p => !p.disabled && (p.id !== 'dafeiyu' || fish))
        .sort((a,b) => a.order - b.order || a.id.localeCompare(b.id));
      for (const pack of packs) {
        const rig = pack.assetBase + '/' + (pack.rig || 'rig.json');
        if (!/^\.\/[\w./-]+\.json$/.test(rig) || rig.includes('..')) continue;
        const path = resolve(config.publicDir, rig);
        if (!existsSync(path)) continue;
        const base = pack.assetBase + '/parts/';
        const { parts }: { parts: {src:string}[] } = JSON.parse(readFileSync(path,'utf8'));
        const files = parts.filter(p => p.src.startsWith(base)).map(p => p.src.slice(base.length))
          .filter(file => /^[\w-]+\.png$/.test(file)).slice(0,64);
        catalog[pack.id] = [rig, base, [...new Set(files)]];
      }
      if (!packs.length) return;
      const args = JSON.stringify([catalog,packs[0].id]).replace(/</g,'\\u003c');
      return [{ tag:'script', children:'('+hint.toString()+')(...'+args+')', injectTo:'head' }];
    },
  };
}
