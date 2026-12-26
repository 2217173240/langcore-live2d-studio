#!/usr/bin/env node
/**
 * AI-girls collection recipe: Nano Banana 3 native RGBA part sheets -> standalone character packs.
 *
 * Input (per pack, default `assets-src/ai-girls/<packId>/`, override root with AI_GIRLS_SRC_DIR):
 *   pack-meta.json   pack id, order, accent, license, i18n, LICENSE.md body and optional render/transform/expressions/props
 *   parts.json       canvas size, rig header and ordered part list (optional bounds for supersampled native crops, plus Schema 2 fields)
 *   <partId>.png     full-canvas native RGBA sheet (when bounds is omitted) or native-crop RGBA sheet (when bounds is set)
 *   avatar.png       native RGBA portrait
 *
 * Every sheet must carry real alpha (`extractLayerAlpha(..., { mode: 'native' })`); painted
 * checkerboards and opaque sheets are rejected before anything under public/ is touched.
 *
 * Restore the editable sheets into a clean checkout first, then rebuild the standalone packs from them.
 *   node scripts/recipes/ai-girls.recipe.mjs --unpack <empty-dir> [packId ...]
 *   AI_GIRLS_SRC_DIR=<empty-dir> node scripts/recipes/ai-girls.recipe.mjs [--out <empty-root>] [packId ...]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { setImmediate } from 'node:timers/promises';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { PNG } from 'pngjs';
import { assertSourcesExist, createAtomicPackWriter, createEmpty, extractLayerAlpha, loadRequiredPng, sheetCropBounds } from '../rigkit/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const PACK_ROOT = process.env.AI_GIRLS_PACK_ROOT || REPO_ROOT;
const SRC_ROOT = process.env.AI_GIRLS_SRC_DIR || path.join(REPO_ROOT, 'assets-src', 'ai-girls');
const DEFAULT_RENDER = { bangsShadow: { alpha: 0.1, offsetY: 6 } };
const OPTIONAL_META_FIELDS = ['render', 'transform', 'expressions', 'props'];
const OPTIONAL_PART_FIELDS = [
  'role',
  'side',
  'roleAs',
  'hairMode',
  'drape',
  'followBody',
  'rideHead',
  'swing',
  'strand',
  'strandGroup',
  'globeLayer',
  'headAnchor',
  'zAnchor',
  'ledGlow',
  'clipInvert',
  'maskOnly',
  'blend',
  'angleOpacity',
  'mesh',
];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function isValidBounds(bounds) {
  return (
    bounds !== null &&
    typeof bounds === 'object' &&
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.w) &&
    Number.isFinite(bounds.h) &&
    bounds.w > 0 &&
    bounds.h > 0
  );
}

function sampleAlphaAt(layer, lx, ly) {
  const { png, bounds } = layer;
  if (!bounds) {
    if (!Number.isFinite(lx) || !Number.isFinite(ly) || lx < 0 || ly < 0 || lx >= png.width || ly >= png.height) return 0;
    const px = Math.min(png.width - 1, Math.floor(lx));
    const py = Math.min(png.height - 1, Math.floor(ly));
    return png.data[(py * png.width + px) * 4 + 3];
  }
  const u = (lx - bounds.x) / bounds.w;
  const v = (ly - bounds.y) / bounds.h;
  if (!Number.isFinite(u) || !Number.isFinite(v) || u < 0 || u >= 1 || v < 0 || v >= 1) return 0;
  const px = Math.min(png.width - 1, Math.floor(u * png.width));
  const py = Math.min(png.height - 1, Math.floor(v * png.height));
  return png.data[(py * png.width + px) * 4 + 3];
}

function unpackPack(packId, dest) {
  const assetDir = path.join(PACK_ROOT, 'public', 'characters', packId);
  const pack = readJson(path.join(PACK_ROOT, 'src', 'characters', packId, 'pack.json'));
  const { schema, modelName, version, canvasWidth, canvasHeight, parts, ...header } = readJson(path.join(assetDir, 'rig.json'));
  if (schema !== 2 || pack.id !== packId || pack.collection !== 'ai-girls') {
    throw new Error(`${packId}: expected an AI Girls schema 2 rig`);
  }

  const dir = path.join(dest, packId);
  fs.mkdirSync(dir);
  const { id, creator, order, collection, accent, license, i18n } = pack;
  const licenseMarkdown = fs.readFileSync(path.join(assetDir, 'LICENSE.md'), 'utf8');
  const meta = { id, creator, order, collection, accent, modelName, version, license, licenseMarkdown, i18n };
  for (const key of OPTIONAL_META_FIELDS) {
    if (pack[key] !== undefined) meta[key] = pack[key];
  }
  const spec = { canvas: [canvasWidth, canvasHeight], header, parts: [] };
  let nativeCount = 0;
  for (const { bounds, src, zIndex, visible, opacity, ...part } of parts) {
    if (!/^[\w-]+$/.test(part.id) || src !== `./characters/${packId}/parts/${part.id}.png` || zIndex !== spec.parts.length) {
      throw new Error(`${packId}: invalid part path or layer order for ${part.id}`);
    }
    const { x, y, w, h } = bounds;
    const crop = loadRequiredPng(assetDir, `parts/${part.id}.png`);
    const fitsCanvas1to1 =
      crop.width === w &&
      crop.height === h &&
      Number.isInteger(x) &&
      Number.isInteger(y) &&
      Number.isInteger(w) &&
      Number.isInteger(h) &&
      x >= 0 &&
      y >= 0 &&
      x + w <= canvasWidth &&
      y + h <= canvasHeight;
    let sheet;
    if (fitsCanvas1to1) {
      sheet = createEmpty(canvasWidth, canvasHeight);
      PNG.bitblt(crop, sheet, 0, 0, w, h, x, y);
      // A different transparent margin shifts the mesh even when the painted pixels still line up.
      if (!isDeepStrictEqual(sheetCropBounds(sheet), bounds)) sheet = undefined;
    }
    if (sheet) {
      fs.writeFileSync(path.join(dir, `${part.id}.png`), PNG.sync.write(sheet, { filterType: 0, deflateLevel: 1 }), { flag: 'wx' });
    } else {
      fs.copyFileSync(path.join(assetDir, 'parts', `${part.id}.png`), path.join(dir, `${part.id}.png`), fs.constants.COPYFILE_EXCL);
      part.bounds = bounds;
      nativeCount++;
    }
    if (visible !== true) part.visible = visible;
    if (opacity !== 1) part.opacity = opacity;
    spec.parts.push(part);
  }
  fs.copyFileSync(path.join(assetDir, 'avatar.png'), path.join(dir, 'avatar.png'), fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(path.join(dir, 'parts.json'), JSON.stringify(spec, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'pack-meta.json'), JSON.stringify(meta, null, 2) + '\n');
  const label = nativeCount ? `${parts.length - nativeCount} full-canvas + ${nativeCount} native-crop` : `${parts.length} full-canvas`;
  console.log(`OK ${packId}: ${label} RGBA sheets -> ${dir}`);
}

function buildPack(packId, root) {
  const srcDir = path.join(SRC_ROOT, packId);
  const meta = readJson(path.join(srcDir, 'pack-meta.json'));
  const spec = readJson(path.join(srcDir, 'parts.json'));
  const [width, height] = spec.canvas;
  if (meta.id !== packId) throw new Error(`${srcDir}: pack-meta id "${meta.id}" does not match folder "${packId}"`);
  if (meta.collection !== 'ai-girls' || !meta.license?.trim() || !meta.licenseMarkdown?.trim()) {
    throw new Error(`${packId}: missing collection or artwork license`);
  }

  assertSourcesExist(srcDir, ['avatar.png', ...spec.parts.map((p) => `${p.id}.png`)]);

  // Validate every sheet before staging anything.
  const sheets = spec.parts.map((p) => {
    const hasBounds = p.bounds !== undefined;
    if (hasBounds && !isValidBounds(p.bounds)) {
      throw new Error(`${packId}: invalid logical bounds on ${p.id}`);
    }
    const src = hasBounds
      ? loadRequiredPng(srcDir, `${p.id}.png`)
      : loadRequiredPng(srcDir, `${p.id}.png`, width, height);
    return {
      spec: p,
      bounds: hasBounds ? p.bounds : null,
      png: extractLayerAlpha(src, { mode: 'native', label: `${packId}/${p.id}.png` }),
    };
  });
  const avatarBuf = fs.readFileSync(path.join(srcDir, 'avatar.png'));
  const avatar = extractLayerAlpha(PNG.sync.read(avatarBuf), { mode: 'native', label: `${packId}/avatar.png` });
  const layers = new Map(sheets.map((entry) => [entry.spec.id, entry]));
  const face = layers.get('face_base');
  const rear = layers.get('back_hair');
  if (!face || !rear) throw new Error(`${packId}: missing face base or back hair`);
  const faceBounds = face.bounds ?? { x: 0, y: 0, w: width, h: height };
  for (let y = 0; y < face.png.height; y++) {
    for (let x = 0; x < face.png.width; x++) {
      if (face.png.data[(y * face.png.width + x) * 4 + 3] <= 128) continue;
      const lx = faceBounds.x + ((x + 0.5) / face.png.width) * faceBounds.w;
      const ly = faceBounds.y + ((y + 0.5) / face.png.height) * faceBounds.h;
      if (sampleAlphaAt(rear, lx, ly) < 128) {
        throw new Error(`${packId}: missing rear hair under face at (${lx.toFixed(1)}, ${ly.toFixed(1)})`);
      }
    }
  }
  for (const { spec: p } of sheets) {
    if (!p.grip) continue;
    const checks = [[p.grip.at, p.grip.part]];
    if (p.grip.at2) checks.push([p.grip.at2, p.grip.part2 ?? p.grip.part]);
    for (const [pt, targetId] of checks) {
      const [x, y] = pt;
      for (const id of [p.id, targetId]) {
        const layer = layers.get(id);
        if (!layer || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= width || y >= height || !sampleAlphaAt(layer, x, y)) {
          throw new Error(`${packId}: grip on ${p.id} misses ${id} at (${x}, ${y})`);
        }
      }
    }
  }

  const targetDir = path.join(root, 'public', 'characters', packId);
  const writer = createAtomicPackWriter(targetDir, packId, width, height);
  try {
    for (const { spec: p, bounds, png } of sheets) {
      const partInput = {
        id: p.id,
        name: p.name,
        nameZh: p.nameZh,
        group: p.group,
        ...(bounds ? { nativePng: png, bounds } : { png }),
        pivotPx: p.pivot,
        meshCols: p.meshCols,
        meshRows: p.meshRows,
        clipBy: p.clipBy,
        grip: p.grip,
        visible: p.visible,
        opacity: p.opacity,
        includeInSanity: false,
      };
      for (const key of OPTIONAL_PART_FIELDS) {
        if (p[key] !== undefined) partInput[key] = p[key];
      }
      writer.registerPart(partInput);
    }
    writer.writeAvatar(avatar);
    writer.commit({ modelName: meta.modelName, version: meta.version, ...spec.header });
  } catch (err) {
    writer.abort();
    throw err;
  }

  // commit() swaps the whole directory, so LICENSE.md goes in afterwards.
  fs.writeFileSync(path.join(targetDir, 'LICENSE.md'), meta.licenseMarkdown);

  const packJson = {
    schema: 1,
    id: meta.id,
    creator: meta.creator,
    order: meta.order,
    collection: meta.collection,
    accent: meta.accent,
    assetBase: `./characters/${meta.id}`,
    rig: 'rig.json',
    avatar: { candidates: ['avatar.png', 'parts/face_base.png'], badgeStyle: 'portrait' },
    render: meta.render ?? DEFAULT_RENDER,
    ...(meta.transform !== undefined ? { transform: meta.transform } : {}),
    ...(meta.expressions !== undefined ? { expressions: meta.expressions } : {}),
    ...(meta.props !== undefined ? { props: meta.props } : {}),
    license: meta.license,
    i18n: meta.i18n,
  };
  const packDir = path.join(root, 'src', 'characters', meta.id);
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, 'pack.json'), `${JSON.stringify(packJson, null, 2)}\n`);
  console.log(`OK ${packId}: ${sheets.length} native RGBA parts -> public/characters/${packId}`);
}

const { values: { unpack, out }, positionals: requested } = parseArgs({
  options: { unpack: { type: 'string' }, out: { type: 'string' } },
  allowPositionals: true,
});
if (unpack !== undefined && out !== undefined) throw new Error('Choose either --unpack or --out');
const dest = unpack ?? out;
if (dest !== undefined) {
  if (!dest.trim()) throw new Error('An output directory is required');
  fs.mkdirSync(dest, { recursive: true });
  if (fs.readdirSync(dest).length) throw new Error(`Output directory must be empty: ${dest}`);
}
const input = unpack ? path.join(PACK_ROOT, 'src', 'characters') : SRC_ROOT;
const manifest = unpack ? 'pack.json' : 'pack-meta.json';
const ids = requested.length
  ? requested
  : fs.readdirSync(input).filter((d) => d.startsWith('ai-') && fs.existsSync(path.join(input, d, manifest))).sort();
if (!ids.length) throw new Error(`No AI Girls packs under ${input}`);
for (const id of new Set(ids)) {
  if (!/^ai-[a-z0-9-]+$/.test(id)) throw new Error(`Invalid AI Girls pack id: ${id}`);
  if (unpack) unpackPack(id, unpack);
  else buildPack(id, out ?? REPO_ROOT);
  // Give Node a chance to release the finished pack's PNG buffers before loading the next pack.
  await setImmediate();
}
