import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { zipSync, type Zippable } from 'fflate';
import type { Plugin } from 'vite';

const archive = 'downloads/langcore-source.zip';
const rootFiles = new Set([
  'LICENSE', 'package.json', 'package-lock.json', 'index.html', 'tsconfig.json', '.gitignore',
  'config/vite.config.ts', 'config/sourceArchive.ts', 'config/wrangler.jsonc', 'config/env.example',
  'docs/ASSETS_LICENSE.md', 'docs/nano-banana.svg', 'docs/qq-group.png', 'docs/wechat-contact.jpg',
  'public/_headers', 'public/apple-touch-icon.png', 'public/icon-192.png', 'public/icon-512.png',
  'public/manifest.webmanifest', 'public/og-cover.jpg', 'public/robots.txt', 'public/sitemap.xml',
  'public/mediapipe/face_landmarker.task', 'public/bgm/default.m4a', 'electron/tray-icon.png',
  'src/workshop/pieces.json', 'src/sarCard/HOLO_CARD_3D_LICENSE.txt', 'src/export/vtsKit/get-vts-kit.py',
  'src/characters/langcore/pack.json',
]);

function include(path: string): boolean {
  if (rootFiles.has(path)) return true;
  if (path.startsWith('src/characters/')) return /^src\/characters\/[^/]+\.ts$/.test(path);
  if (path.startsWith('scripts/recipes/')) return false;
  // These suites require the omitted artwork, demo documentation or additional rigs.
  if (/^tests\/(aiGirlsRecipe|characterCollection|workshopIndex|outfitAccessories)\.test\.mjs$/.test(path)) return false;
  return /^(src|electron|server|scripts|tests)\/[\w./-]+\.(tsx?|mts|[cm]js|glsl|css|py|md)$/.test(path)
    || /^scripts\/nb3-batch-split\/(prompts\/\w+|requirements)\.txt$/.test(path)
    || /^public\/(model\/(parts\/\w+\.png|avatar\.png|rig\.json)|sar-card\/(city|pose)\.png)$/.test(path);
}

function files() {
  if (existsSync('.git')) {
    return execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(include);
  }
  // Some hosted builders provide a clean source snapshot without Git metadata.
  return [...rootFiles, ...['src', 'electron', 'server', 'scripts', 'tests', 'public/model', 'public/sar-card']
    .flatMap(dir => readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .map(file => dir + '/' + file.replaceAll('\\', '/')))
    .filter(file => !rootFiles.has(file) && include(file))];
}

export function sourceArchive(): Plugin {
  let source: Uint8Array | undefined;
  return {
    name: 'langcore-source-archive',
    apply: 'build',
    config() {
      // A downloaded single-character project must not publish its user's source.
      if (!existsSync('docs/SOURCE_ZIP.md')) return;
      const entries: Zippable = {};
      const prefix = 'langcore-live2d-studio/';
      for (const path of files().sort()) {
        if (!lstatSync(path).isFile()) throw new Error('Invalid archive file: ' + path);
        entries[prefix + path] = readFileSync(path);
      }
      const rig = JSON.parse(readFileSync('public/model/rig.json', 'utf8'));
      for (const path of [...rootFiles, ...rig.parts.map((p: { src: string }) => 'public/' + p.src.replace(/^\.\//, ''))]) {
        if (!entries[prefix + path]) throw new Error('Missing source file: ' + path);
      }
      entries[prefix + 'README.md'] = readFileSync('docs/SOURCE_ZIP.md');
      source = zipSync(entries, { level: 6, mtime: new Date(2020, 0, 1) });
      if (source.length > 25 * 1024 * 1024) throw new Error('Source ZIP exceeds 25 MiB');
      const version = createHash('sha256').update(source).digest('hex').slice(0, 12);
      return { define: { 'import.meta.env.VITE_SOURCE_ZIP': JSON.stringify('./' + archive + '?v=' + version) } };
    },
    generateBundle() {
      if (source) this.emitFile({ type: 'asset', fileName: archive, source });
    },
  };
}
