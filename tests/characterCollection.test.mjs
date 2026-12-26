import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { PNG } from 'pngjs';
import { parseRigManifest, resolveRole, Role } from 'banana-live2d-player';

const packs = new URL('../src/characters/', import.meta.url);
const assets = new URL('../public/characters/', import.meta.url);
const read = (url) => JSON.parse(readFileSync(url, 'utf8'));
const credits = readFileSync(new URL('CREDITS.md', assets), 'utf8');
const art = new URL('../artwork/ai-girls/', import.meta.url);
const sources = read(new URL('sources.json', art));

test('all AI Girls originals match their pack, source hash and license', () => {
  const ids = readdirSync(packs).filter(id => id.startsWith('ai-')).sort();
  assert.deepEqual(sources.map(s => s.id).sort(), ids);
  for (const { id, file, sha256, license, source } of sources) {
    assert.ok(file === `${id}.jpg` || file === `${id}.png`);
    assert.equal(createHash('sha256').update(readFileSync(new URL(file, art))).digest('hex'), sha256, id);
    assert.equal(new URL(license, art).href, new URL(`${id}/LICENSE.md`, assets).href);
    assert.ok(readFileSync(new URL(license, art), 'utf8').includes(source));
    const pack = read(new URL(`${id}/pack.json`, packs));
    assert.equal(pack.collection, 'ai-girls');
    assert.equal(pack.creator.url, source);
    assert.ok(pack.creator.name.trim());
  }
});

for (const entry of readdirSync(packs, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const id = entry.name;
  const pack = read(new URL(`${id}/pack.json`, packs));
  if (pack.collection !== 'ai-girls') continue;
  test(`${id} has independently licensed RGBA layers and working facial and torso anchors`, () => {
    assert.equal(pack.id, id);
    assert.equal(pack.assetBase, `./characters/${id}`);
    assert.ok(credits.includes(`(./${id}/LICENSE.md)`));
    const root = new URL(`${id}/`, assets);
    const license = readFileSync(new URL('LICENSE.md', root), 'utf8');
    assert.ok(license.includes(`public/characters/${id}/`));
    assert.ok(pack.license.trim());
    assert.ok(credits.includes(`[${pack.i18n['zh-CN'].name}](`), id);
    for (const locale of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']) assert.ok(pack.i18n[locale].name.trim());

    const rig = read(new URL(pack.rig, root));
    const { bust, capabilities } = parseRigManifest(rig, id);
    const layers = new Map();
    for (const part of rig.parts) {
      assert.ok(!layers.has(part.id), part.id);
      assert.equal(part.src, `${pack.assetBase}/parts/${part.id}.png`);
      const png = PNG.sync.read(readFileSync(new URL(`parts/${part.id}.png`, root)));
      assert.equal(png.colorType, 6, part.id);
      assert.ok(png.width >= part.bounds.w && png.height >= part.bounds.h, part.id);
      assert.ok(png.width <= 2048 && png.height <= 2048, `${part.id} exceeds 2048px`);
      // Allow integer-rounded uniform supersampling while catching distorted aspect ratios.
      const sx = png.width / part.bounds.w;
      const sy = png.height / part.bounds.h;
      const aspectTol = Math.max(1 / part.bounds.w, 1 / part.bounds.h) + 0.02;
      assert.ok(Math.abs(sx - sy) / Math.max(sx, sy) <= aspectTol, `${part.id} aspect mismatch (${png.width}x${png.height} vs ${part.bounds.w}x${part.bounds.h})`);
      let clear = false;
      let visible = false;
      for (let i = 3; i < png.data.length && !(clear && visible); i += 4) {
        clear ||= png.data[i] === 0;
        visible ||= png.data[i] > 0;
      }
      assert.ok(clear && visible, part.id);
      layers.set(part.id, { ...part, png });
    }
    const alpha = (name, [x, y]) => {
      const { bounds, png } = layers.get(name);
      const lx = x - bounds.x;
      const ly = y - bounds.y;
      assert.ok(lx >= 0 && lx < bounds.w && ly >= 0 && ly < bounds.h, name);
      const u = Math.min(png.width - 1, Math.max(0, Math.floor((lx / bounds.w) * png.width)));
      const v = Math.min(png.height - 1, Math.max(0, Math.floor((ly / bounds.h) * png.height)));
      return png.data[(v * png.width + u) * 4 + 3];
    };
    assert.ok(capabilities.bust && bust?.explicit, 'Expected authored torso physics');
    assert.ok(bust.right[0] < bust.left[0], 'Left and right are in character space');
    const [rx, ry] = bust.radius;
    for (const center of [bust.left, bust.right]) {
      assert.ok(alpha('jacket_torso', center) > 0, `Torso anchor misses clothing at ${center}`);
      assert.ok(center[1] - ry > rig.neckPivot[1], 'Torso motion must stay below the neck');
      for (const { group, grip } of rig.parts) {
        // Accessory grips can deliberately track a moving point on the shirt.
        if (!grip || group === 'accessory') continue;
        const [x, y] = grip.at;
        assert.ok(Math.hypot((x - center[0]) / rx, (y - center[1]) / ry) >= 1, 'Keep hand grips fixed');
      }
    }
    for (const p of rig.parts) {
      if (p.clipBy) assert.ok(layers.has(p.clipBy), p.id);
      if (p.grip) {
        for (const name of [p.id, p.grip.part]) assert.ok(alpha(name, p.grip.at) > 0, name);
        if (p.grip.at2) {
          for (const name of [p.id, p.grip.part2 ?? p.grip.part]) assert.ok(alpha(name, p.grip.at2) > 0, name);
        }
      }
    }
    // Rear hair and face parallax differently when the head turns, so hair colour must be continuous behind the face with no face-shaped transparent hole.
    const face = layers.get('face_base');
    const back = layers.get('back_hair');
    assert.ok(back.zIndex < face.zIndex);
    for (let y = 0; y < face.png.height; y++) {
      for (let x = 0; x < face.png.width; x++) {
        if (face.png.data[(y * face.png.width + x) * 4 + 3] <= 128) continue;
        const point = [
          face.bounds.x + ((x + 0.5) / face.png.width) * face.bounds.w,
          face.bounds.y + ((y + 0.5) / face.png.height) * face.bounds.h,
        ];
        assert.ok(alpha('back_hair', point) >= 128, `Transparent gap behind face at ${point}`);
      }
    }
    for (const side of ['L', 'R']) {
      for (const suffix of ['sclera', 'iris', 'lashes_upper', 'closed', 'starry']) {
        const name = `eye_${side}_${suffix}`;
        assert.ok(layers.has(name), name);
      }
      assert.equal(layers.get(`eye_${side}_iris`).clipBy, `eye_${side}_sclera`);
    }
    for (const suffix of ['closed', 'lip_open', 'teeth', 'tongue', 'pout', 'cavity']) {
      assert.ok(layers.has(`mouth_${suffix}`), suffix);
    }
    for (const point of [rig.eyeLCenter, rig.eyeRCenter, rig.mouthCenter]) {
      assert.ok(alpha('face_base', point) > 0, JSON.stringify(point));
    }
    assert.ok(rig.eyeRCenter[0] < rig.mouthCenter[0] && rig.mouthCenter[0] < rig.eyeLCenter[0]);
    assert.ok(Math.max(rig.eyeLCenter[1], rig.eyeRCenter[1]) < rig.mouthCenter[1]);
  });
}

test('AI Girls torso motion keeps the hoodie print single and clears the foreground sleeve', () => {
  const cozy = read(new URL('ai-llama-cozy/rig.json', assets));
  // The print, drawstrings and pocket embroidery are already on jacket_torso.
  assert.equal(cozy.parts.find(p => p.id === 'collar_front').visible, false);
  assert.equal(cozy.parts.find(p => p.id === 'jacket_torso').visible, true);

  const { bust, parts } = read(new URL('ai-deepseek/rig.json', assets));
  const sleeve = parts.find(p => p.id === 'arm_L');
  const { x, y, w, h } = sleeve.bounds;
  const png = PNG.sync.read(readFileSync(new URL('ai-deepseek/parts/arm_L.png', assets)));
  const [cx, cy] = bust.left;
  const [rx, ry] = bust.radius;
  for (let v = 0; v < png.height; v++) {
    for (let u = 0; u < png.width; u++) {
      if (!png.data[4 * (v * png.width + u) + 3]) continue;
      const lx = x + ((u + 0.5) / png.width) * w;
      const ly = y + ((v + 0.5) / png.height) * h;
      assert.ok(((lx - cx) / rx) ** 2 + ((ly - cy) / ry) ** 2 >= 1, 'Sleeve crosses the moving panel');
    }
  }
});

function gridVerticesWithin({ bounds, meshRows, meshCols }, { x, y, w, h }) {
  const vertices = [];
  for (let row = 0; row <= meshRows; row++) {
    const v = bounds.y + row * bounds.h / meshRows;
    for (let col = 0; col <= meshCols; col++) {
      const u = bounds.x + col * bounds.w / meshCols;
      if (u >= x && u <= x + w && v >= y && v <= y + h) vertices.push([u, v]);
    }
  }
  return vertices;
}

test('badge bindings overlap the shirt grid and keep the pivot outside the moving panel', () => {
  const seed = parseRigManifest(read(new URL('ai-seed/rig.json', assets)), 'ai-seed');
  const glue = seed.glue.find(g => g.a === 'jacket_torso' && g.b === 'collar_front');
  assert.ok(glue?.strength > 0 && glue.weight === 1);
  // The SEED badge shares its texture with the belt. Keep the entire glue region on the badge.
  const { x, y, w, h } = glue.within;
  assert.ok(x >= 568 && x + w <= 612 && y >= 412 && y + h <= 484);
  const shirt = gridVerticesWithin(seed.parts.find(p => p.id === glue.a), glue.within);
  const badge = gridVerticesWithin(seed.parts.find(p => p.id === glue.b), glue.within);
  assert.ok(
    badge.some(([bx, by]) => shirt.some(([sx, sy]) => Math.hypot(sx - bx, sy - by) <= glue.near)),
    'SEED badge and shirt must have a vertex pair within the glue distance',
  );

  const mini = parseRigManifest(read(new URL('ai-minimax/rig.json', assets)), 'ai-minimax');
  const { pivot, grip } = mini.parts.find(p => p.id === 'collar_front');
  assert.equal(grip.part, 'jacket_torso');
  const { left, radius } = mini.bust;
  const distance = ([u, v]) => Math.hypot((u - left[0]) / radius[0], (v - left[1]) / radius[1]);
  assert.ok(distance(pivot) > 1 && distance(grip.at) < 1 && pivot[1] < grip.at[1]);
});

test('the player resolves MiMo’s plush bunny as a chest accessory', () => {
  const mimo = parseRigManifest(read(new URL('ai-mimo/rig.json', assets)), 'ai-mimo');
  const bunny = mimo.parts.find(p => p.id === 'plush_bunny');
  assert.ok(bunny);
  assert.equal(resolveRole(bunny).role, Role.CHEST_ACCESSORY);
});
