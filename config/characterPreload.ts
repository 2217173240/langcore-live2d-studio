import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadEnv, type Plugin } from 'vite';
import { packPngs } from './layerChunks';

type Pack = { id: string; disabled?: boolean; order: number; assetBase: string; rig?: string };
type Hints = Record<string, [string, string, string[]]>;
type LayerGroups = Record<string, { count: number; urls: string[] }>;

declare global {
  interface Window {
    __langcorePreload?: (id: string) => void;
    __langcoreChunk?: (file: string, signal: AbortSignal) => Promise<Blob> | undefined;
  }
}

function hint(catalog: Hints, initial: string) {
  const query = new URLSearchParams(location.search);
  const key = query.get('mode') === 'pet' ? 'character' : 'char';
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  const first = query.get(key) || initial;
  window.__langcorePreload = id => {
    const urls = catalog[id];
    if (!Array.isArray(urls)) return;
    delete catalog[id];
    const [rig, base, files] = urls;
    // The loader already requested the manifest when opening a subsequent character.
    for (const file of id === first ? ['', ...files] : files) {
      const link = document.createElement('link');
      link.rel = 'preload';
      link.as = file ? 'image' : 'fetch';
      link.crossOrigin = 'anonymous';
      link.href = file ? base + file : rig;
      if (id !== first) link.onload = link.onerror = () => link.remove();
      document.head.append(link);
    }
  };
  window.__langcorePreload(first);
  return first;
}

// Only injected into sites that ship large built-in models. Start at most five 12 MiB chunks
// for the initial rig. Each consumer owns cancellation once it claims its response.
function startChunks(id: string | undefined, groups: LayerGroups) {
  const urls = id && groups[id]?.urls;
  if (!urls || typeof createImageBitmap !== 'function') return;
  const loading = new Map(urls.slice(0, 5).map(file => {
    const controller = new AbortController();
    const result = fetch(file, { priority: 'low', signal: controller.signal }).then(response => {
      if (!response.ok) throw new Error(file + ': ' + response.status);
      return response.blob();
    });
    // An unsuccessful speculative read is retried through the regular asset path.
    result.catch(() => loading.delete(file));
    return [file, { controller, result }];
  }));
  window.__langcoreChunk = (file, signal) => {
    const read = loading.get(file);
    if (!read) return;
    loading.delete(file);
    const stop = () => read.controller.abort();
    signal.addEventListener('abort', stop, { once: true });
    return read.result.finally(() => signal.removeEventListener('abort', stop));
  };
  setTimeout(() => {
    loading.forEach(read => read.controller.abort());
    loading.clear();
    delete window.__langcoreChunk;
  }, 15_000);
}

// Start the selected local rig and textures while Studio JS loads.
export function characterPreload(): Plugin {
  const catalog: Hints = Object.create(null);
  const assets = new Map<string, Buffer>();
  const groups: LayerGroups = Object.create(null);
  let initial = '';
  return {
    name: 'studio-character-preload',
    apply: 'build',
    config(config, { mode }) {
      const cwd = resolve(config.root || '.');
      const root = join(cwd, 'src/characters');
      if (config.publicDir === false) return;
      const publicDir = resolve(cwd, config.publicDir || 'public');
      const env = loadEnv(mode, config.envDir || cwd);
      const fish = /^(1|true)$/.test(env.VITE_SHOW_DAFEIYU || '');
      const packs = readdirSync(root).map(id => join(root, id, 'pack.json')).filter(existsSync)
        .map(file => JSON.parse(readFileSync(file,'utf8')) as Pack)
        .filter(p => !p.disabled && (p.id !== 'dafeiyu' || fish))
        .sort((a,b) => a.order - b.order || a.id.localeCompare(b.id));
      initial = packs[0]?.id ?? '';
      for (const pack of packs) {
        const rig = pack.assetBase + '/' + (pack.rig || 'rig.json');
        if (!/^\.\/[\w./-]+\.json$/.test(rig) || rig.includes('..')) continue;
        const path = resolve(publicDir, rig);
        if (!existsSync(path)) continue;
        const base = pack.assetBase + '/parts/';
        const { parts }: { parts: {src:string}[] } = JSON.parse(readFileSync(path,'utf8'));
        const files = parts.filter(p => p.src.startsWith(base)).map(p => p.src.slice(base.length))
          .filter(file => /^[\w-]+\.png$/.test(file));
        const all = [...new Set(files)];
        if (all.length >= 128 && all.length === parts.length) {
          const urls = packPngs(assets, publicDir, all.map(name => base + name));
          if (urls.length) groups[pack.id] = { count: all.length, urls };
        }
        catalog[pack.id] = [rig, base, groups[pack.id] ? [] : all.slice(0, 64)];
      }
      return { define: { __STUDIO_LAYER_CHUNKS__: JSON.stringify(assets.size ? groups : false) } };
    },
    buildStart() {
      for (const [fileName, source] of assets) this.emitFile({ type: 'asset', fileName, source });
    },
    transformIndexHtml() {
      if (!initial) return;
      const json = (value: unknown) => JSON.stringify(value).replace(/</g,'\\u003c');
      const select = '(' + hint.toString() + ')(...' + json([catalog, initial]) + ')';
      const children = assets.size ? '(' + startChunks.toString() + ')(' + select + ',' + json(groups) + ')' : select;
      return [{ tag: 'script', children, injectTo: 'head' }];
    },
  };
}
