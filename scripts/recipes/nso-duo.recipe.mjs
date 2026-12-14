#!/usr/bin/env node
/**
 * Pack assembled 1152x1536 native RGBA Live2D layers into decoupled character packs via rigkit.
 *
 * Usage:
 *   NSO_SRC_DIR=/path/to/assembled node scripts/recipes/nso-duo.recipe.mjs [packId ...]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';
import {
  assertSourcesExist,
  createAtomicPackWriter,
  extractLayerAlpha,
  loadRequiredPng,
} from '../rigkit/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SRC_ROOT = process.env.NSO_SRC_DIR;
if (!SRC_ROOT) {
  throw new Error('Set NSO_SRC_DIR pointing to assembled native RGBA pack directories');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Anatomy/fabric parts that must remain in `body` so "Remove Outfit Accessories" never hides them.
const ANATOMY_BODY_GROUP_PARTS = new Set(['hand_L_nails', 'hand_R_nails', 'skirt_print_gold']);

// Declarative physicsScale overrides replacing legacy raw-pixel engine heuristics.
const PACK_PHYSICS_SCALE = {
  kangel: {
    back_hair: 0,
    hair_back_nape_shadow: 0,
    ribbon_zip_pull: 0.15,
    ribbon_bow_tail_R: 0.48,
    ribbon_bow_tail_L: 0.48,
  },
  ame: {
    back_hair: 0,
    hair_back_nape_shadow: 0,
    twintail_R_tip_lower: 0.36,
    twintail_R_lower: 0.36,
    twintail_R_upper: 0.36,
    twintail_L_tip_lower: 0.36,
    twintail_L_lower: 0.36,
    twintail_L_upper: 0.36,
    ribbon_charm_R: 0.36,
    ribbon_charm_L: 0.36,
    ribbon_neck_tail_R: 0.28,
    ribbon_neck_tail_L: 0.28,
  },
};

function resolvePartGroup(partSpec) {
  return ANATOMY_BODY_GROUP_PARTS.has(partSpec.id) ? 'body' : partSpec.group;
}

function resolvePartPhysicsScale(packId, partSpec) {
  if (typeof partSpec.physicsScale === 'number') return partSpec.physicsScale;
  const overrides = PACK_PHYSICS_SCALE[packId];
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, partSpec.id)) {
    return overrides[partSpec.id];
  }
  return undefined;
}

function buildPack(packId) {
  const srcDir = path.join(SRC_ROOT, packId);
  const meta = readJson(path.join(srcDir, 'pack-meta.json'));
  const spec = readJson(path.join(srcDir, 'parts.json'));
  const [width, height] = spec.canvas;
  if (meta.id !== packId) {
    throw new Error(`${srcDir}: pack-meta id "${meta.id}" does not match folder "${packId}"`);
  }

  const propAttachById = new Map((meta.props ?? []).map((pr) => [pr.id, pr.attach]));

  assertSourcesExist(srcDir, ['avatar.png', ...spec.parts.map((p) => `${p.id}.png`)]);

  const sheets = spec.parts.map((p) => {
    const src = loadRequiredPng(srcDir, `${p.id}.png`, width, height);
    return { spec: p, png: extractLayerAlpha(src, { mode: 'native', label: `${packId}/${p.id}.png` }) };
  });
  const avatarBuf = fs.readFileSync(path.join(srcDir, 'avatar.png'));
  const avatar = extractLayerAlpha(PNG.sync.read(avatarBuf), { mode: 'native', label: `${packId}/avatar.png` });

  const layers = new Map(sheets.map(({ spec: p, png }) => [p.id, png]));
  const face = layers.get('face_base');
  const rear = layers.get('back_hair');
  if (!face || !rear) throw new Error(`${packId}: missing face_base or back_hair`);
  let missingRear = 0;
  for (let i = 3; i < face.data.length; i += 4) {
    if (face.data[i] > 128 && rear.data[i] < 128) missingRear++;
  }
  if (missingRear > 0) {
    throw new Error(`${packId}: ${missingRear} face pixels uncovered by back_hair`);
  }

  for (const { spec: p } of sheets) {
    if (!p.grip) continue;
    const [x, y] = p.grip.at.map(Math.round);
    for (const id of [p.id, p.grip.part]) {
      const layer = layers.get(id);
      if (!layer || x < 0 || y < 0 || x >= width || y >= height || !layer.data[(y * width + x) * 4 + 3]) {
        throw new Error(`${packId}: grip on ${p.id} misses opaque pixel on ${id} at (${x}, ${y})`);
      }
    }
  }

  const declarativeByPartId = new Map();
  const targetDir = path.join(REPO_ROOT, 'public', 'characters', packId);
  const writer = createAtomicPackWriter(targetDir, packId, width, height);
  try {
    for (const { spec: p, png } of sheets) {
      const group = resolvePartGroup(p);
      const physicsScale = resolvePartPhysicsScale(packId, p);
      const attach = p.attach ?? propAttachById.get(p.id);
      const overBangs = p.overBangs === false ? false : undefined;
      if (physicsScale !== undefined || attach !== undefined || overBangs === false) {
        declarativeByPartId.set(p.id, { physicsScale, attach, overBangs });
      }
      writer.registerPart({
        id: p.id,
        name: p.name,
        nameZh: p.nameZh,
        group,
        png,
        pivotPx: p.pivot,
        meshCols: p.meshCols,
        meshRows: p.meshRows,
        clipBy: p.clipBy,
        grip: p.grip,
        overBangs,
        physicsScale,
        attach,
        visible: p.visible ?? true,
        opacity: p.opacity ?? 1,
        includeInSanity: false,
      });
    }
    writer.writeAvatar(avatar);
    const rig = writer.commit({ modelName: meta.modelName, version: meta.version, ...spec.header });
    // Ensure declarative rig extensions are persisted even if rigkit.registerPart strips unknown fields.
    if (declarativeByPartId.size > 0) {
      for (const part of rig.parts) {
        const extra = declarativeByPartId.get(part.id);
        if (!extra) continue;
        if (extra.overBangs === false) part.overBangs = false;
        if (extra.physicsScale !== undefined) part.physicsScale = extra.physicsScale;
        if (extra.attach !== undefined) part.attach = extra.attach;
      }
      fs.writeFileSync(path.join(targetDir, 'rig.json'), `${JSON.stringify(rig, null, 2)}\n`);
    }
  } catch (err) {
    writer.abort();
    throw err;
  }

  // Write LICENSE.md after atomic directory swap
  fs.writeFileSync(path.join(targetDir, 'LICENSE.md'), meta.licenseMarkdown);

  const packJson = {
    schema: 1,
    id: meta.id,
    creator: meta.creator,
    order: meta.order,
    accent: meta.accent,
    assetBase: `./characters/${meta.id}`,
    rig: 'rig.json',
    avatar: { candidates: ['avatar.png', 'parts/face_base.png'], badgeStyle: 'portrait' },
    render: meta.render ?? { bangsShadow: { alpha: 0.12, offsetY: 6 } },
    props: meta.props ?? [],
    ...(meta.transform ? { transform: meta.transform } : {}),
    ...(meta.expressions ? { expressions: meta.expressions } : {}),
    license: meta.license,
    i18n: meta.i18n,
  };
  const packDir = path.join(REPO_ROOT, 'src', 'characters', meta.id);
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, 'pack.json'), `${JSON.stringify(packJson, null, 2)}\n`);
  console.log(`OK ${packId}: ${sheets.length} native RGBA parts -> public/characters/${packId}`);
}

const ids = process.argv.slice(2);
const targets = ids.length
  ? ids
  : fs.readdirSync(SRC_ROOT).filter((d) => fs.existsSync(path.join(SRC_ROOT, d, 'pack-meta.json'))).sort();

for (const id of targets) {
  buildPack(id);
}
