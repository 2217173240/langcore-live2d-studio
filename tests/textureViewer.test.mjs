import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import {
  MOUTH_LAYER_IDS,
  beginCharacterLoad,
  checkAspectAndScale,
  createCharacterLoader,
  createStagingStore,
  filterPartsByScope,
  hasPngSignature,
  isEyeLayerId,
  isMouthLayerId,
  planMouthDraw,
  planPartsDraw,
  refreshSavedPart,
  restoreCharacter,
  takeSaveNotice,
  textureDownload,
} from '../scripts/texture-viewer/model.mjs';
import {
  createTextureViewerServer,
  isInsideDir,
  validatePngBuffer,
} from '../scripts/texture-viewer/server.mjs';

function makePng(width, height, rgba = [220, 80, 100, 255]) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return PNG.sync.write(png);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function createFixtureWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mouth-tex-viewer-'));
  const publicDir = path.join(root, 'public');
  const charsSrcDir = path.join(root, 'src', 'characters');
  const partsDir = path.join(publicDir, 'model', 'parts');
  fs.mkdirSync(partsDir, { recursive: true });
  fs.mkdirSync(path.join(charsSrcDir, 'demo'), { recursive: true });

  fs.writeFileSync(
    path.join(charsSrcDir, 'demo', 'pack.json'),
    JSON.stringify({
      schema: 1,
      id: 'demo',
      order: 0,
      assetBase: './model',
      rig: 'rig.json',
      i18n: { en: { name: 'Demo Character' } },
    })
  );

  const partSpecs = [
    { id: 'face_base', zIndex: 10, bounds: { x: 300, y: 100, w: 200, h: 250 }, w: 32, h: 40 },
    { id: 'eye_R_sclera', zIndex: 19, bounds: { x: 356, y: 196, w: 32, h: 28 }, w: 32, h: 28 },
    { id: 'eye_R_iris', zIndex: 20, bounds: { x: 360, y: 200, w: 24, h: 24 }, w: 24, h: 24, clipBy: 'eye_R_sclera' },
    { id: 'eye_R_lashes_upper', zIndex: 21, bounds: { x: 354, y: 190, w: 38, h: 20 }, w: 38, h: 20 },
    { id: 'mouth_cavity', zIndex: 35, bounds: { x: 410, y: 270, w: 40, h: 24 }, w: 40, h: 24 },
    { id: 'mouth_tongue', zIndex: 36, bounds: { x: 414, y: 280, w: 32, h: 14 }, w: 32, h: 14, clipBy: 'mouth_cavity' },
    { id: 'mouth_teeth', zIndex: 37, bounds: { x: 412, y: 270, w: 36, h: 10 }, w: 36, h: 10, clipBy: 'mouth_cavity' },
    { id: 'mouth_lip_open', zIndex: 38, bounds: { x: 410, y: 270, w: 40, h: 24 }, w: 40, h: 24 },
    { id: 'mouth_pout', zIndex: 39, bounds: { x: 420, y: 272, w: 20, h: 20 }, w: 20, h: 20 },
    { id: 'mouth_closed', zIndex: 40, bounds: { x: 416, y: 275, w: 28, h: 8 }, w: 28, h: 8 },
  ];

  for (const s of partSpecs) {
    fs.writeFileSync(path.join(partsDir, `${s.id}.png`), makePng(s.w, s.h));
  }

  const rigPath = path.join(publicDir, 'model', 'rig.json');
  fs.writeFileSync(
    rigPath,
    JSON.stringify(
      {
        schema: 1,
        canvasWidth: 864,
        canvasHeight: 1152,
        parts: partSpecs.map((s) => ({
          id: s.id,
          name: s.id,
          zIndex: s.zIndex,
          pivot: [0.5, 0.25],
          src: `./model/parts/${s.id}.png`,
          bounds: s.bounds,
          visible: true,
          opacity: 1,
          ...(s.clipBy ? { clipBy: s.clipBy } : {}),
        })),
      },
      null,
      2
    )
  );

  return { root, publicDir, charsSrcDir, partsDir, rigPath };
}

test('model: a late pack response or texture cannot replace a newer character with the same layer ID', async () => {
  const slowParts = Promise.withResolvers();
  const slowImage = Promise.withResolvers();
  const started = Promise.withResolvers();
  const parts = (id) => ({ pack: { id }, parts: [{ id: 'eye', src: `./${id}/eye.png` }] });
  const load = createCharacterLoader(
    (id) => id === 'slow-parts' ? slowParts.promise : parts(id),
    (src) => {
      if (src.includes('/slow-image/')) {
        started.resolve();
        return slowImage.promise;
      }
      return src;
    }
  );

  const first = load('slow-parts', 1);
  const second = load('slow-image', 2);
  await started.promise;
  const current = await load('current', 3);
  slowParts.resolve(parts('slow-parts'));
  slowImage.resolve('stale');
  assert.equal(await first, null);
  assert.equal(await second, null);
  assert.equal(current.pack.id, 'current');
  assert.equal(current.diskImages.get('eye'), '/assets/current/eye.png?t=3');
});

test('model: a failed same-character reload keeps the last complete view across overlapping loads', async () => {
  const eye = { id: 'eye', src: './kimi/eye.png', stats: { width: 42 } };
  const pack = { id: 'kimi' };
  const state = {
    charId: 'kimi', pack, parts: [eye], selectedId: 'eye', cacheBust: 1,
    diskImages: new Map([['eye', 'original']]), channelCache: new Map(), saveErrors: [],
  };
  const held = Promise.withResolvers();
  const started = Promise.withResolvers();
  const load = createCharacterLoader(
    () => ({ pack, parts: [{ ...eye, stats: { width: 84 } }] }),
    async (url) => {
      if (!url.endsWith('?t=2')) throw new Error('missing PNG');
      started.resolve();
      return held.promise;
    }
  );
  beginCharacterLoad(state, 'kimi');
  const older = load('kimi', 2);
  await started.promise;
  beginCharacterLoad(state, 'kimi');
  assert.equal(state.pack, null);
  assert.deepEqual(state.parts, []);
  await assert.rejects(load('kimi', 3), /missing PNG/);
  assert.equal(restoreCharacter(state), true);
  held.resolve('stale');
  assert.equal(await older, null);
  assert.equal(state.pack, pack);
  assert.equal(state.selectedId, 'eye');
  assert.equal(state.parts[0].stats.width, 42);
  assert.notEqual(state.parts[0], eye);
  assert.equal(state.diskImages.get('eye'), 'original');
  assert.equal(state.cacheBust, 1);
});

test('model: a failed character switch cannot restore the previous character, even after a round trip', () => {
  const state = {
    charId: 'kimi', pack: { id: 'kimi' }, parts: [{ id: 'eye' }], selectedId: 'eye',
    diskImages: new Map([['eye', 'kimi']]), channelCache: new Map(), saveErrors: [],
  };
  beginCharacterLoad(state, 'kimi');
  beginCharacterLoad(state, 'gpt');
  assert.equal(restoreCharacter(state), false);
  assert.equal(state.pack, null);
  assert.equal(state.parts.length, 0);
  assert.equal(state.diskImages.size, 0);
  beginCharacterLoad(state, 'kimi');
  assert.equal(restoreCharacter(state), false);
});

test('model: a write during Reload Disk can recover its failed image without publishing the older load', async () => {
  const pending = Promise.withResolvers();
  const eye = { id: 'eye', src: './kimi/eye.png' };
  const mouth = { id: 'mouth', src: './kimi/mouth.png' };
  const data = { parts: [{ ...eye, stats: { width: 84, sha256: 'saved' } }, mouth] };
  let response = pending.promise;
  const load = createCharacterLoader(() => response, async (src) => {
    if (src.includes('/eye.png')) throw new Error('image unavailable');
    return src;
  });
  const older = load('kimi', 1);
  response = data;
  const saved = { part: eye, img: 'decoded PNG', sha256: 'saved' };
  const current = await load('kimi', 2, saved);
  pending.resolve({ parts: [eye] });
  assert.equal(await older, null);
  assert.equal(current.parts[0].stats.width, 84);
  assert.equal(current.diskImages.get('eye'), saved.img);
  assert.equal(current.diskImages.get('mouth'), '/assets/kimi/mouth.png?t=2');
  await assert.rejects(load('kimi', 3), /image unavailable/);
});

test('model: an interrupted readback retries the newer disk image instead of showing a previous write', async () => {
  const eye = { id: 'eye', src: './kimi/eye.png', stats: { width: 84, height: 62, sha256: 'first' } };
  const saved = { part: eye, img: 'old PNG', sha256: 'first' };
  for (const width of [126, 84]) {
    const latest = { ...eye, stats: { ...eye.stats, width, sha256: 'second' } };
    const requests = [];
    const load = createCharacterLoader(() => ({ parts: [latest] }), async (src) => {
      requests.push(src);
      if (requests.length !== 2) throw new Error('read failed');
      return 'new PNG';
    });
    const current = await load('kimi', 1, saved);
    assert.equal(current.diskImages.get('eye'), 'new PNG');
    assert.notEqual(requests[0], requests[1]);
    await assert.rejects(load('kimi', 2, saved), /read failed/);
  }
});

test('model: an automatic reload cannot retry a PNG after another load takes over or a sibling fails', async () => {
  const eye = { id: 'eye', src: 'eye.png', stats: { sha256: 'new' } };
  const saved = { part: eye, img: 'upload', sha256: 'old' };
  for (const siblingFails of [false, true]) {
    const parts = siblingFails ? [eye, { id: 'mouth', src: 'mouth.png' }] : [eye];
    const image = Promise.withResolvers();
    const started = Promise.withResolvers();
    const requests = [];
    const load = createCharacterLoader(() => ({ parts }), async (url) => {
      requests.push(url);
      if (url.includes('mouth.png')) throw new Error('missing sibling');
      if (url.endsWith('?t=2')) return 'current PNG';
      started.resolve();
      return image.promise;
    });
    const older = load('kimi', 1, saved);
    await started.promise;
    if (siblingFails) await assert.rejects(older, /missing sibling/);
    else assert.equal((await load('kimi', 2)).diskImages.get('eye'), 'current PNG');
    image.reject(new Error('obsolete PNG'));
    if (!siblingFails) assert.equal(await older, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests.length, 2);
  }
});

test('model: a repeated reload keeps the pending write only until the latest same-pack request settles', async () => {
  const eye = { id: 'eye', src: './kimi/eye.png', stats: { sha256: 'saved' } };
  const saved = { part: eye, img: 'saved PNG', sha256: 'saved' };
  const load = createCharacterLoader(() => ({ parts: [eye] }), async () => { throw new Error('missing PNG'); });
  const automatic = load('kimi', 1, saved);
  const repeated = await load('kimi', 2);
  assert.equal(await automatic, null);
  assert.equal(repeated.diskImages.get('eye'), saved.img);
  await assert.rejects(load('kimi', 3), /missing PNG/);

  const pending = load('kimi', 4, saved);
  const away = load('gpt', 5);
  await assert.rejects(load('kimi', 6), /missing PNG/);
  assert.equal(await pending, null);
  assert.equal(await away, null);
});

test('model: overlapping writes only cover their own images during the same reload', async () => {
  const right = { id: 'right', src: './kimi/right.png', stats: { sha256: 'R' } };
  const left = { id: 'left', src: './kimi/left.png', stats: { sha256: 'L' } };
  const savedRight = { part: right, img: 'right PNG', sha256: 'R' };
  const savedLeft = { part: left, img: 'left PNG', sha256: 'L' };
  let parts = [{ ...right }, { ...left }];
  const load = createCharacterLoader(() => ({ parts }), async () => { throw new Error('missing PNG'); });
  const first = load('kimi', 1, savedRight);
  const current = await load('kimi', 2, savedLeft);
  assert.equal(await first, null);
  assert.deepEqual(current.diskImages, new Map([['right', 'right PNG'], ['left', 'left PNG']]));
  await assert.rejects(load('kimi', 3, savedRight), /missing PNG/);
  parts = [{ ...right, src: './kimi/other.png' }];
  await assert.rejects(load('kimi', 4, savedRight), /missing PNG/);
  parts = [right, left];
  const previous = load('kimi', 5, savedRight);
  await assert.rejects(load('gpt', 6, savedLeft), /missing PNG/);
  assert.equal(await previous, null);
});

test('model: pending saves follow the character and layer across a reload or a round trip', async () => {
  const part = { id: 'eye', src: './kimi/eye.png' };
  const reloaded = { ...part, stats: { width: 42 } };
  const state = { charId: 'kimi', parts: [reloaded], diskImages: new Map(), channelCache: new Map() };
  const staging = createStagingStore();
  const saved = staging.stage('eye', { width: 84, height: 62 });
  assert.equal(staging.beginSave('kimi', part.id), saved);
  staging.discardAll();
  assert.equal(staging.isSaving('gpt', part.id), false);
  assert.equal(staging.isSaving('kimi', 'mouth'), false);
  const newer = staging.stage('eye', { width: 126, height: 93 });
  assert.equal(staging.isSaving('kimi', reloaded.id), true);
  assert.equal(staging.beginSave('kimi', reloaded.id), null);
  const refreshed = await refreshSavedPart(state, staging, 'kimi', part, saved, { width: 84 }, async () => 'saved');
  staging.endSave('kimi', part.id);
  assert.equal(refreshed.fitView, false);
  assert.equal(reloaded.stats.width, 84);
  assert.equal(state.diskImages.get('eye'), 'saved');
  assert.equal(staging.get('eye'), newer);
  assert.equal(staging.beginSave('kimi', reloaded.id), newer);
  staging.endSave('kimi', reloaded.id);

  state.charId = 'gpt';
  assert.equal(await refreshSavedPart(state, staging, 'kimi', part, saved, {}, assert.fail), null);
  state.charId = 'kimi';
  state.parts = [{ ...part, src: './kimi/other.png' }];
  assert.equal(await refreshSavedPart(state, staging, 'kimi', part, saved, {}, assert.fail), null);
});

test('model: a delayed save reply cannot replace a newer disk image already loaded from another tab', async () => {
  const original = { id: 'eye', src: './kimi/eye.png' };
  const current = { ...original, stats: { width: 126, sha256: 'newer', readOrder: 30 } };
  const state = {
    charId: 'kimi', selectedId: 'eye', parts: [current],
    diskImages: new Map([['eye', 'newer PNG']]), channelCache: new Map(),
  };
  const earlier = { width: 84, sha256: 'earlier', readOrder: 20 };
  const staging = createStagingStore();
  const saved = { img: 'earlier PNG' };
  const update = await refreshSavedPart(state, staging, 'kimi', original, saved, earlier, assert.fail);
  assert.equal(update, null);
  assert.equal(state.diskImages.get('eye'), 'newer PNG');
  assert.equal(current.stats.width, 126);

  // The opposite ordering must still refresh a list fetched before the write.
  current.stats.readOrder = 10;
  await refreshSavedPart(state, staging, 'kimi', original, saved, earlier, async () => 'written PNG');
  assert.equal(state.diskImages.get('eye'), 'written PNG');
  assert.equal(current.stats.width, 84);
});

test('model: a late reply cannot roll back a PNG replaced between the layer list and the image request', async () => {
  const original = { id: 'eye', src: './kimi/eye.png' };
  const stats = { width: 84, height: 62, sha256: 'first', readOrder: 20 };
  // The list still described the first write, but the image request already saw the second.
  const current = { ...original, stats: { ...stats, readOrder: 21 } };
  const state = {
    charId: 'kimi', parts: [current], diskImages: new Map([['eye', 'second PNG']]), channelCache: new Map(),
  };
  let reads = 0;
  const staging = createStagingStore();
  const saved = { img: 'first PNG' };
  const fail = async () => {
    reads++;
    throw new Error('read failed');
  };
  const update = await refreshSavedPart(state, staging, 'kimi', original, saved, stats, fail);
  assert.equal(reads, 0);
  // The matching write can still be acknowledged alongside another layer's save error.
  assert.equal(update?.alreadyLoaded, true);
  assert.equal(state.diskImages.get('eye'), 'second PNG');
  assert.equal(current.stats.readOrder, 21);

  // Even a list read before both writes can fetch its PNG after the second one.
  current.stats = { ...stats, readOrder: 19, sha256: 'initial' };
  const unavailable = await refreshSavedPart(state, staging, 'kimi', original, saved, stats, fail);
  assert.equal(reads, 2);
  assert.equal(unavailable.readFailed, true);
  assert.equal(state.diskImages.get('eye'), 'second PNG');
  assert.equal(current.stats.readOrder, 19);
  assert.equal(staging.readbacks.size, 0);

  const requests = [];
  await refreshSavedPart(state, staging, 'kimi', original, saved, stats, async (url) => {
    requests.push(url);
    if (requests.length === 1) throw new Error('read failed');
    return 'second PNG';
  });
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0], requests[1]);
  assert.equal(state.diskImages.get('eye'), 'second PNG');
  assert.equal(staging.readbacks.size, 0);
});

test('model: a reload interrupting a direct save readback can recover just that PNG', async () => {
  const staging = createStagingStore();
  const eye = { id: 'eye', src: './kimi/eye.png' };
  const stats = { width: 84, sha256: 'saved', readOrder: 2 };
  const direct = Promise.withResolvers();
  const initial = { ...eye, stats: { width: 42, readOrder: 1 } };
  let layer = initial;
  const list = Promise.withResolvers();
  const load = createCharacterLoader(
    async () => {
      if (layer !== initial) await list.promise;
      return { parts: [layer] };
    },
    async () => {
      if (layer === initial) return 'old PNG';
      throw new Error('missing PNG');
    },
    staging.readbacks
  );
  const state = { charId: 'kimi', channelCache: new Map(), ...(await load('kimi', 1)) };
  const saved = { img: 'decoded PNG' };
  const pending = refreshSavedPart(state, staging, 'kimi', eye, saved, stats, () => direct.promise);
  state.parts = [];
  layer = { ...eye, stats: { ...stats, readOrder: 3 } };
  const reloading = load('kimi', 2);
  direct.resolve('late image');
  assert.equal(await pending, null);
  list.resolve();
  Object.assign(state, await reloading);
  assert.equal(state.diskImages.get('eye'), saved.img);
  await assert.rejects(load('kimi', 3), /missing PNG/);
});

test('model: a superseded save readback cannot retry against the replacement layer', async () => {
  const eye = { id: 'eye', src: './kimi/eye.png' };
  const staging = createStagingStore();
  const state = { charId: 'kimi', parts: [{ ...eye }] };
  const image = Promise.withResolvers();
  let reads = 0;
  const pending = refreshSavedPart(state, staging, 'kimi', eye, { img: 'upload' }, {}, async () => {
    reads++;
    return image.promise;
  });
  state.parts = [{ ...eye }];
  image.reject(new Error('obsolete PNG'));
  assert.equal(await pending, null);
  assert.equal(reads, 1);
});

test('model: taking over a readback releases the save even if its retry is still pending', async () => {
  const staging = createStagingStore();
  const eye = { id: 'eye', src: './kimi/eye.png' };
  const load = createCharacterLoader(() => ({ parts: [{ ...eye }] }), async () => 'disk', staging.readbacks);
  const state = { charId: 'kimi', ...(await load('kimi', 1)) };
  const retry = Promise.withResolvers();
  const started = Promise.withResolvers();
  const saved = staging.stage('eye', { width: 84, height: 62, img: 'upload' });
  staging.beginSave('kimi', 'eye');
  const pending = refreshSavedPart(state, staging, 'kimi', eye, saved, {}, async (url) => {
    if (!url.includes('retry=1')) throw new Error('read failed');
    started.resolve();
    return retry.promise;
  }).finally(() => staging.endSave('kimi', 'eye'));
  await started.promise;
  state.parts = [];
  Object.assign(state, await load('kimi', 2));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(staging.isSaving('kimi', 'eye'), false);
  retry.resolve('obsolete PNG');
  assert.equal(await pending, null);
  assert.equal(state.diskImages.get('eye'), 'disk');
});

test('model: a failed preview fetch uses the PNG already written and clears only that save', async () => {
  const part = { id: 'eye', src: './kimi/eye.png', stats: { width: 42 } };
  const state = {
    charId: 'kimi', selectedId: 'eye', parts: [part],
    diskImages: new Map([['eye', 'old']]), channelCache: new Map([['eye:disk:alpha', 'old']]),
  };
  const staging = createStagingStore();
  const saved = staging.stage('eye', { width: 84, height: 62, img: 'decoded PNG' });
  const fail = async () => { throw new Error('image unavailable'); };
  const update = await refreshSavedPart(state, staging, 'kimi', part, saved, { width: 84 }, fail);
  assert.equal(state.diskImages.get('eye'), saved.img);
  assert.equal(part.stats.width, 84);
  assert.equal(state.channelCache.size, 0);
  assert.equal(staging.count(), 0);
  assert.equal(update.fitView, true);

  const next = staging.stage('eye', { width: 126, height: 93, img: 'next PNG' });
  const newer = staging.stage('eye', { width: 42, height: 31, img: 'new preview' });
  const result = await refreshSavedPart(state, staging, 'kimi', part, next, { width: 126 }, fail);
  assert.equal(state.diskImages.get('eye'), next.img);
  assert.equal(staging.get('eye'), newer);
  assert.equal(result.fitView, false);
});

test('model: completing a save for a reloaded layer does not refit a different selection', async () => {
  const part = { id: 'right', src: './kimi/right.png' };
  const state = {
    charId: 'kimi', selectedId: 'right', parts: [{ ...part }, { id: 'left' }],
    diskImages: new Map(), channelCache: new Map(),
  };
  const image = Promise.withResolvers();
  const save = refreshSavedPart(state, createStagingStore(), 'kimi', part, {}, { width: 84 }, () => image.promise);
  state.selectedId = 'left';
  image.resolve('right PNG');
  assert.equal((await save).fitView, false);
  assert.equal(state.diskImages.get('right'), 'right PNG');
});

test('model: a save error waits for a reload and is shown once for the same target', () => {
  const part = { id: 'eye', src: './kimi/eye.png' };
  const error = { charId: 'kimi', part, failed: true, message: 'Save rejected' };
  const state = { charId: 'kimi', pack: null, parts: [], saveErrors: [] };
  assert.equal(takeSaveNotice(state, error), null);
  state.pack = { id: 'kimi' };
  state.parts = [{ ...part }];
  assert.equal(takeSaveNotice(state).message, 'eye: Save rejected');
  assert.equal(takeSaveNotice(state), null);
  assert.equal(takeSaveNotice({ ...state, charId: 'gpt' }, error), null);
  state.parts[0].src = './kimi/other.png';
  assert.equal(takeSaveNotice(state, error), null);
});

test('model: all failed saves during one reload are reported together once in either completion order', () => {
  const right = { charId: 'kimi', part: { id: 'right', src: 'right.png' }, failed: true, message: 'backup failed' };
  const left = { charId: 'kimi', part: { id: 'left', src: 'left.png' }, failed: true, message: 'write failed' };
  for (const order of [[right, left], [left, right]]) {
    const state = { charId: 'kimi', pack: null, parts: [], saveErrors: [] };
    for (const error of order) assert.equal(takeSaveNotice(state, error), null);
    const stale = { ...left, part: { ...left.part, src: 'old.png' }, message: 'stale' };
    assert.equal(takeSaveNotice(state, stale), null);
    state.pack = { id: 'kimi' };
    state.parts = [{ ...left.part }, { ...right.part }];
    assert.equal(takeSaveNotice(state).message, order.map(({ part, message }) => `${part.id}: ${message}`).join('\n'));
    assert.equal(takeSaveNotice(state), null);
  }
});

test('model: a save finishing just after reload keeps the other layer failure visible', () => {
  const left = { id: 'left', src: 'left.png' };
  const right = { id: 'right', src: 'right.png' };
  for (const failed of [true, false]) {
    const state = { charId: 'kimi', pack: null, parts: [], saveErrors: [] };
    const first = { charId: 'kimi', part: left, failed: true, message: 'backup failed' };
    assert.equal(takeSaveNotice(state, first), null);
    state.pack = { id: 'kimi' };
    state.parts = [{ ...left }, { ...right }];
    state.visibleSaveErrors = takeSaveNotice(state).errors;
    const second = { charId: 'kimi', part: right, failed, message: failed ? 'write failed' : 'Saved right' };
    const notice = takeSaveNotice(state, second);
    assert.equal(notice.message, failed ? 'left: backup failed\nright: write failed' : 'left: backup failed\nSaved right');
    assert.equal(notice.errors.size, failed ? 2 : 1);
    state.visibleSaveErrors = notice.errors;
    const retry = takeSaveNotice(state, { charId: 'kimi', part: left, message: 'Saved left' });
    assert.equal(retry.message, failed ? 'right: write failed\nSaved left' : 'Saved left');
    state.visibleSaveErrors = null;
    assert.equal(takeSaveNotice(state), null);
  }
});

test('model: a successful save refreshes disk after discard without clearing a newer replacement', async () => {
  const part = { id: 'eye', src: './kimi/eye.png', stats: { width: 42 } };
  const state = { charId: 'kimi', parts: [part], diskImages: new Map(), channelCache: new Map() };
  const staging = createStagingStore();
  const saved = staging.stage(part.id, { width: 84, height: 62 });
  staging.discard(part.id);
  await refreshSavedPart(state, staging, 'kimi', part, saved, { width: 84 }, async () => 'saved');
  assert.equal(state.diskImages.get(part.id), 'saved');
  assert.equal(part.stats.width, 84);
  assert.equal(staging.count(), 0);

  const next = staging.stage(part.id, { width: 126, height: 93 });
  const newer = staging.stage(part.id, { width: 84, height: 62 });
  await refreshSavedPart(state, staging, 'kimi', part, next, { width: 126 }, async () => 'next');
  assert.equal(staging.get(part.id), newer);
  staging.discard(part.id);
  assert.equal(state.diskImages.get(part.id), 'next');
  assert.equal(part.stats.width, 126);
});

test('model: a pack switch during the saved image reload leaves the new pack untouched', async () => {
  const part = { id: 'eye', src: './kimi/eye.png' };
  const state = { charId: 'kimi', parts: [part], diskImages: new Map(), channelCache: new Map() };
  const staging = createStagingStore();
  const saved = staging.stage(part.id, { width: 84, height: 62 });
  const image = Promise.withResolvers();
  const pending = refreshSavedPart(state, staging, 'kimi', part, saved, { width: 84 }, () => image.promise);
  state.charId = 'gpt';
  state.parts = [{ id: 'eye', src: './gpt/eye.png' }];
  state.diskImages.set('eye', 'gpt');
  staging.discardAll();
  const current = staging.stage('eye', { width: 46, height: 23 });
  image.resolve('kimi');
  assert.equal(await pending, null);
  assert.equal(state.diskImages.get('eye'), 'gpt');
  assert.equal(staging.get('eye'), current);
  assert.equal(await refreshSavedPart(state, staging, 'kimi', part, saved, {}, assert.fail), null);
  assert.equal(staging.get('eye'), current);
});

test('model: staging store keeps replacements in memory, supports discard, and respects optional allowedIds', () => {
  const revoked = [];
  const store = createStagingStore({ onRevoke: (u) => revoked.push(u) });

  assert.equal(isMouthLayerId('mouth_pout'), true);
  assert.equal(isMouthLayerId('face_base'), false);
  assert.equal(isEyeLayerId('eye_R_iris'), true);
  assert.equal(isEyeLayerId('mouth_pout'), false);

  const restricted = createStagingStore({ allowedIds: MOUTH_LAYER_IDS });
  assert.throws(() => restricted.stage('face_base', { width: 10, height: 10, url: 'blob:1' }));

  store.stage('eye_R_iris', { width: 96, height: 96, url: 'blob:eye-1', bytes: new Uint8Array([3]) });
  assert.equal(store.has('eye_R_iris'), true);
  assert.equal(store.discard('eye_R_iris'), true);

  store.stage('mouth_pout', { width: 80, height: 80, url: 'blob:pout-1', bytes: new Uint8Array([1]) });
  assert.equal(store.count(), 1);
  assert.equal(store.has('mouth_pout'), true);

  // Replacing a staged entry revokes the previous blob URL
  store.stage('mouth_pout', { width: 80, height: 80, url: 'blob:pout-2', bytes: new Uint8Array([2]) });
  assert.deepEqual(revoked, ['blob:eye-1', 'blob:pout-1']);
  assert.equal(store.get('mouth_pout').url, 'blob:pout-2');

  // Invalid stage attempt throws and preserves existing staged entry
  assert.throws(() => store.stage('mouth_pout', { width: 5000, height: 80, url: 'blob:too-big' }));
  assert.equal(store.get('mouth_pout').url, 'blob:pout-2');

  // Discard restores Clean state and revokes blob URL
  assert.equal(store.discard('mouth_pout'), true);
  assert.equal(store.count(), 0);
  assert.deepEqual(revoked, ['blob:eye-1', 'blob:pout-1', 'blob:pout-2']);
});

test('model: aspect-ratio check computes effective scale and flags >2% mismatch', () => {
  const exact4x = checkAspectAndScale(80, 80, { w: 20, h: 20 });
  assert.equal(exact4x.scaleX, 4);
  assert.equal(exact4x.scaleY, 4);
  assert.equal(exact4x.aspectWarning, false);

  const stretched = checkAspectAndScale(100, 80, { w: 20, h: 20 });
  assert.equal(stretched.aspectWarning, true);
  assert.ok(stretched.aspectDelta > 0.02);
});

test('server: validatePngBuffer rejects non-PNG, truncated PNG, and bad-CRC PNG', () => {
  const valid = makePng(20, 20);
  assert.equal(hasPngSignature(valid), true);
  assert.equal(validatePngBuffer(valid).ok, true);

  // 1. Not a PNG
  const notPng = Buffer.from('not a png image at all');
  assert.equal(validatePngBuffer(notPng).ok, false);

  // 2. Valid 8-byte signature + IHDR start, but truncated stream
  const truncated = valid.subarray(0, 32);
  assert.equal(hasPngSignature(truncated), true);
  assert.equal(validatePngBuffer(truncated).ok, false);

  // 3. Valid length PNG with corrupted CRC byte in IHDR chunk (bytes 29..32)
  const badCrc = Buffer.from(valid);
  badCrc[30] ^= 0xff;
  assert.equal(hasPngSignature(badCrc), true);
  assert.equal(validatePngBuffer(badCrc).ok, false);
});

const DIR_SYMLINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function trySymlinkFile(target, linkPath) {
  try {
    fs.symlinkSync(target, linkPath);
    return true;
  } catch (err) {
    if (err?.code === 'EPERM' && process.platform === 'win32') {
      return false;
    }
    throw err;
  }
}

test('server: isInsideDir blocks traversal, sibling prefix collisions, and symlink escapes', () => {
  const base = path.resolve(os.tmpdir(), 'viewer-base');
  assert.equal(isInsideDir(base, path.join(base, 'model', 'parts', 'mouth_pout.png')), true);
  assert.equal(isInsideDir(base, path.join(base, '..', 'viewer-base2', 'a.png')), false);
  assert.equal(isInsideDir(base, base), false);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-symlink-'));
  try {
    const inside = path.join(root, 'public');
    const outside = path.join(root, 'outside');
    fs.mkdirSync(inside, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const secretFile = path.join(outside, 'secret.png');
    fs.writeFileSync(secretFile, 'secret');

    const dirLink = path.join(inside, 'escape-dir');
    fs.symlinkSync(outside, dirLink, DIR_SYMLINK_TYPE);
    assert.equal(isInsideDir(inside, path.join(dirLink, 'future-backup.png')), false);

    const fileLink = path.join(inside, 'escape.png');
    if (trySymlinkFile(secretFile, fileLink)) {
      assert.equal(isInsideDir(inside, fileLink), false);
    }

    const danglingLink = path.join(inside, 'dangling.png');
    if (trySymlinkFile(path.join(outside, 'missing.png'), danglingLink)) {
      assert.equal(isInsideDir(inside, danglingLink), false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('server: blocks symlink escapes on /assets and untrusted pack.id backup directory escapes', async () => {
  const fx = createFixtureWorkspace();
  let server = null;
  try {
    const outsideDir = path.join(fx.root, 'outside');
    fs.mkdirSync(outsideDir, { recursive: true });
    const secretPath = path.join(outsideDir, 'secret.png');
    fs.writeFileSync(secretPath, makePng(12, 12));
    fs.symlinkSync(outsideDir, path.join(fx.publicDir, 'model', 'parts', 'symlink_dir'), DIR_SYMLINK_TYPE);
    const hasFileSymlink = trySymlinkFile(
      secretPath,
      path.join(fx.publicDir, 'model', 'parts', 'symlink_escape.png')
    );

    // Add a pack whose pack.json declares a path-traversing id
    const evilPackDir = path.join(fx.charsSrcDir, 'evil');
    fs.mkdirSync(evilPackDir, { recursive: true });
    fs.writeFileSync(
      path.join(evilPackDir, 'pack.json'),
      JSON.stringify({
        schema: 1,
        id: '../../outside-escape',
        order: 1,
        assetBase: './model',
        rig: 'rig.json',
        i18n: { en: { name: 'Evil Pack' } },
      })
    );

    // Also add a symlinked/junctioned assets-src/demo directory escaping outside assets-src
    const assetsSrc = path.join(fx.root, 'assets-src');
    fs.mkdirSync(assetsSrc, { recursive: true });
    fs.symlinkSync(outsideDir, path.join(assetsSrc, 'demo'), DIR_SYMLINK_TYPE);

    server = createTextureViewerServer({
      repoRoot: fx.root,
      publicDir: fx.publicDir,
      charsSrcDir: fx.charsSrcDir,
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const symDirAsset = await fetch(`${base}/assets/model/parts/symlink_dir/secret.png`);
    assert.equal(symDirAsset.status, 404);
    if (hasFileSymlink) {
      const symAsset = await fetch(`${base}/assets/model/parts/symlink_escape.png`);
      assert.equal(symAsset.status, 404);
    }

    const png = makePng(20, 20);
    const traversalSave = await fetch(
      `${base}/api/save-part?char=${encodeURIComponent('../../outside-escape')}&part=mouth_pout`,
      { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png }
    );
    assert.equal(traversalSave.status, 400);
    assert.equal(fs.existsSync(path.join(fx.root, 'outside-escape')), false);

    const symlinkBackupSave = await fetch(`${base}/api/save-part?char=demo&part=mouth_pout`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: png,
    });
    assert.equal(symlinkBackupSave.status, 400);
    assert.equal(fs.existsSync(path.join(outsideDir, '.part-backups')), false);
  } finally {
    if (server?.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test('server: mouth-only scope, bad-PNG safety, hi-res save preserving rig.json bounds/order/clipBy, and CSRF guard', async () => {
  const fx = createFixtureWorkspace();
  const server = createTextureViewerServer({
    repoRoot: fx.root,
    publicDir: fx.publicDir,
    charsSrcDir: fx.charsSrcDir,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const packsRes = await fetch(`${base}/api/packs`);
    assert.equal(packsRes.status, 200);
    const packsData = await packsRes.json();
    if (!process.env.STUDIO_URL) {
      assert.equal(packsData.studioUrl, 'http://localhost:5179');
    }

    // AC1: /api/mouth returns strictly the 6 mouth layers in zIndex order
    const mouthRes = await fetch(`${base}/api/mouth?char=demo`);
    assert.equal(mouthRes.status, 200);
    const mouthData = await mouthRes.json();
    assert.deepEqual(
      mouthData.parts.map((p) => p.id),
      [...MOUTH_LAYER_IDS]
    );
    assert.equal(mouthData.parts.find((p) => p.id === 'mouth_teeth').clipBy, 'mouth_cavity');
    assert.equal(mouthData.parts.find((p) => p.id === 'mouth_tongue').clipBy, 'mouth_cavity');

    // Unknown part save is rejected (404)
    const unknownRes = await fetch(`${base}/api/save-part?char=demo&part=nonexistent_part`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: makePng(32, 40),
    });
    assert.equal(unknownRes.status, 404);

    // Eye & All-Parts scopes return deterministic zIndex order and eye sclera clipBy
    const eyesRes = await fetch(`${base}/api/parts?char=demo&scope=eyes`);
    assert.equal(eyesRes.status, 200);
    const eyesData = await eyesRes.json();
    assert.deepEqual(
      eyesData.parts.map((p) => p.id),
      ['eye_R_sclera', 'eye_R_iris', 'eye_R_lashes_upper']
    );
    assert.equal(eyesData.parts.find((p) => p.id === 'eye_R_iris').clipBy, 'eye_R_sclera');

    const allRes = await fetch(`${base}/api/parts?char=demo&scope=all`);
    assert.equal(allRes.status, 200);
    const allData = await allRes.json();
    assert.equal(allData.parts.length, 10);
    assert.equal(allData.parts[0].id, 'face_base');

    // AC4: bad PNGs (non-PNG, truncated, bad CRC) leave original file byte-identical and create no backup
    const poutPath = path.join(fx.partsDir, 'mouth_pout.png');
    const origPoutBytes = fs.readFileSync(poutPath);
    const origPoutHash = sha256(origPoutBytes);
    const origRigHash = sha256(fs.readFileSync(fx.rigPath));

    const valid20 = makePng(20, 20);
    const badCrc = Buffer.from(valid20);
    badCrc[30] ^= 0xff;
    const badPayloads = [
      Buffer.from('plain text masquerading as png'),
      valid20.subarray(0, 32),
      badCrc,
    ];

    for (const bad of badPayloads) {
      const res = await fetch(`${base}/api/save-part?char=demo&part=mouth_pout`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/png' },
        body: bad,
      });
      assert.equal(res.status, 400);
      assert.equal(sha256(fs.readFileSync(poutPath)), origPoutHash);
    }
    const backupDir = path.join(fx.root, 'assets-src', 'demo', '.part-backups');
    assert.equal(fs.existsSync(backupDir), false);

    // AC5: saving a 4x hi-res replacement updates PNG, creates backup, and preserves rig.json bounds/order/clipBy
    const hiResPng = makePng(80, 80, [255, 120, 140, 255]);
    const hiResHash = sha256(hiResPng);
    const saveRes = await fetch(`${base}/api/save-part?char=demo&part=mouth_pout`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: hiResPng,
    });
    assert.equal(saveRes.status, 200);
    const saveJson = await saveRes.json();
    assert.equal(saveJson.stats.width, 80);
    assert.equal(saveJson.stats.height, 80);
    assert.equal(saveJson.stats.sha256, hiResHash);
    const reloaded = await (await fetch(`${base}/api/parts?char=demo&scope=all`)).json();
    const reloadedStats = reloaded.parts.find((p) => p.id === 'mouth_pout').stats;
    assert.equal(reloadedStats.sha256, hiResHash);
    assert.ok(reloadedStats.readOrder > saveJson.stats.readOrder);
    assert.equal(sha256(fs.readFileSync(poutPath)), hiResHash);

    // Backup contains exact original bytes
    const backups = fs.readdirSync(backupDir);
    assert.equal(backups.length, 1);
    assert.equal(sha256(fs.readFileSync(path.join(backupDir, backups[0]))), origPoutHash);

    // rig.json is completely untouched; bounds, zIndex order, and clipBy are preserved
    assert.equal(sha256(fs.readFileSync(fx.rigPath)), origRigHash);
    const rigAfter = JSON.parse(fs.readFileSync(fx.rigPath, 'utf8'));
    const drawAfter = planMouthDraw(rigAfter);
    assert.deepEqual(
      filterPartsByScope(rigAfter, 'mouth').map((p) => p.id),
      [...MOUTH_LAYER_IDS]
    );
    assert.deepEqual(drawAfter.find((p) => p.id === 'mouth_pout').bounds, { x: 420, y: 272, w: 20, h: 20 });
    assert.equal(drawAfter.find((p) => p.id === 'mouth_teeth').clipBy, 'mouth_cavity');

    // Saving a hi-res eye layer replacement preserves rig.json bounds, zIndex, and clipBy: eye_R_sclera
    const eyeIrisPath = path.join(fx.partsDir, 'eye_R_iris.png');
    const origEyeHash = sha256(fs.readFileSync(eyeIrisPath));
    const hiResEye = makePng(96, 96, [80, 120, 240, 255]);
    const eyeSaveRes = await fetch(`${base}/api/save-part?char=demo&part=eye_R_iris`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: hiResEye,
    });
    assert.equal(eyeSaveRes.status, 200);
    assert.equal(sha256(fs.readFileSync(eyeIrisPath)), sha256(hiResEye));
    assert.notEqual(sha256(fs.readFileSync(eyeIrisPath)), origEyeHash);
    assert.equal(sha256(fs.readFileSync(fx.rigPath)), origRigHash);
    const eyePlan = planPartsDraw(rigAfter, 'eyes');
    assert.deepEqual(filterPartsByScope(rigAfter, 'eyes').map((p) => p.id), [
      'eye_R_sclera',
      'eye_R_iris',
      'eye_R_lashes_upper',
    ]);
    assert.deepEqual(eyePlan.find((p) => p.id === 'eye_R_iris').bounds, { x: 360, y: 200, w: 24, h: 24 });
    assert.equal(eyePlan.find((p) => p.id === 'eye_R_iris').clipBy, 'eye_R_sclera');

    // Security: cross-origin POST blocked with 403
    const csrfRes = await fetch(`${base}/api/save-part?char=demo&part=mouth_pout`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'image/png' },
      body: hiResPng,
    });
    assert.equal(csrfRes.status, 403);

    // A mixed-format rig must remain viewable without overwriting WebP with PNG bytes.
    const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
    const webpPath = path.join(fx.partsDir, 'mouth_pout.webp');
    fs.writeFileSync(webpPath, webp);
    rigAfter.parts.find(p => p.id === 'mouth_pout').src = './model/parts/mouth_pout.webp';
    fs.writeFileSync(fx.rigPath, JSON.stringify(rigAfter));
    const mixed = await (await fetch(`${base}/api/mouth?char=demo`)).json();
    assert.equal(mixed.parts.find(p => p.id === 'mouth_pout').canSavePng, false);
    assert.equal(mixed.parts.find(p => p.id === 'mouth_teeth').canSavePng, true);
    const mixedAll = await (await fetch(`${base}/api/parts?char=demo&scope=all`)).json();
    assert.equal(mixedAll.parts.find(p => p.id === 'mouth_pout').canSavePng, false);
    assert.equal(mixedAll.parts.find(p => p.id === 'eye_R_iris').canSavePng, true);
    const layer = mixed.parts.find(p => p.id === 'mouth_pout');
    const original = textureDownload(layer, null, Date.now());
    assert.equal(original.name, 'mouth_pout.webp');
    assert.equal(original.format, 'WebP');
    const preview = await fetch(base + original.href);
    assert.equal(preview.headers.get('content-type'), 'image/webp');
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), webp);
    const url = URL.createObjectURL(new Blob([hiResPng], { type: 'image/png' }));
    try {
      const staged = textureDownload(layer, { url }, Date.now());
      assert.equal(staged.name, 'mouth_pout.png');
      assert.equal(staged.format, 'PNG');
      assert.deepEqual(Buffer.from(await (await fetch(staged.href)).arrayBuffer()), hiResPng);
    } finally {
      URL.revokeObjectURL(url);
    }
    const overwrite = await fetch(`${base}/api/save-part?char=demo&part=mouth_pout`, {
      method: 'POST', body: hiResPng,
    });
    assert.equal(overwrite.status, 415);
    assert.deepEqual(fs.readFileSync(webpPath), webp);

    // Security: asset path traversal blocked with 404
    const travRes = await fetch(`${base}/assets/..%2F..%2Fpackage.json`);
    assert.equal(travRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test('server: /api/save-part returns HTTP 413 JSON instead of ECONNRESET on oversized uploads (both Content-Length and chunked)', async () => {
  const http = await import('node:http');
  const fx = createFixtureWorkspace();
  const limitBytes = 1024 * 1024; // 1 MiB
  const server = createTextureViewerServer({
    repoRoot: fx.root,
    publicDir: fx.publicDir,
    charsSrcDir: fx.charsSrcDir,
    maxPngBytes: limitBytes,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const sendRawPost = (useChunked, payload) =>
    new Promise((resolve, reject) => {
      let settled = false;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/save-part?char=demo&part=mouth_pout',
          method: 'POST',
          headers: {
            Host: `127.0.0.1:${port}`,
            Origin: `http://127.0.0.1:${port}`,
            'Content-Type': 'image/png',
            ...(useChunked
              ? { 'Transfer-Encoding': 'chunked' }
              : { 'Content-Length': String(payload.length) }),
          },
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => {
            data += chunk;
          });
          res.on('end', () => {
            if (settled) return;
            settled = true;
            resolve({ statusCode: res.statusCode, body: JSON.parse(data) });
          });
        }
      );
      req.on('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      if (useChunked) {
        const chunkSize = 128 * 1024;
        for (let off = 0; off < payload.length; off += chunkSize) {
          req.write(payload.subarray(off, Math.min(payload.length, off + chunkSize)));
        }
        req.end();
      } else {
        req.end(payload);
      }
    });

  try {
    const oversized = Buffer.alloc(limitBytes + 4096, 0x41);

    const declaredRes = await sendRawPost(false, oversized);
    assert.equal(declaredRes.statusCode, 413);
    assert.match(declaredRes.body.error, /1 MB limit/i);

    const chunkedRes = await sendRawPost(true, oversized);
    assert.equal(chunkedRes.statusCode, 413);
    assert.match(chunkedRes.body.error, /1 MB limit/i);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test('server: a client still uploading when the 413 arrives can finish and reuse the connection', async () => {
  const net = await import('node:net');
  const fx = createFixtureWorkspace();
  const limitBytes = 64 * 1024;
  const server = createTextureViewerServer({
    repoRoot: fx.root,
    publicDir: fx.publicDir,
    charsSrcDir: fx.charsSrcDir,
    maxPngBytes: limitBytes,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  // Closing a connection that still has unread upload data resets it, which can discard the 413.
  const uploadThenGet = async (chunked) => {
    const socket = net.connect(port, '127.0.0.1');
    let received = '';
    let closed = null;
    let wake = () => {};
    socket.on('data', (c) => { received += c; wake(); });
    socket.on('error', (err) => { closed = err.code; wake(); });
    socket.on('close', () => { closed ??= 'closed'; wake(); });
    const waitFor = async (pattern) => {
      while (!pattern.test(received)) {
        assert.equal(closed, null, `connection ended before ${pattern}`);
        await new Promise((resolve) => { wake = resolve; });
      }
    };
    const part = Buffer.alloc(limitBytes + 1, 0x41);
    const frame = (buf) => chunked
      ? Buffer.concat([Buffer.from(`${buf.length.toString(16)}\r\n`), buf, Buffer.from('\r\n')])
      : buf;
    const head = `Host: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\n`;
    try {
      socket.write(
        `POST /api/save-part?char=demo&part=mouth_pout HTTP/1.1\r\n${head}Content-Type: image/png\r\n` +
        (chunked ? 'Transfer-Encoding: chunked\r\n\r\n' : `Content-Length: ${part.length * 2}\r\n\r\n`)
      );
      socket.write(frame(part));
      await waitFor(/^HTTP\/1\.1 413 [\s\S]*MB limit"\}/);
      socket.write(frame(part));
      if (chunked) socket.write('0\r\n\r\n');
      socket.write(`GET /api/packs HTTP/1.1\r\n${head}\r\n`);
      await waitFor(/HTTP\/1\.1 200 /);
    } finally {
      socket.destroy();
    }
  };

  try {
    await uploadThenGet(false);
    await uploadThenGet(true);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test('server: an oversized upload that never ends is cut off after the drain timeout', { timeout: 10_000 }, async () => {
  const net = await import('node:net');
  const fx = createFixtureWorkspace();
  const server = createTextureViewerServer({
    repoRoot: fx.root,
    publicDir: fx.publicDir,
    charsSrcDir: fx.charsSrcDir,
    maxPngBytes: 1024,
    uploadDrainTimeoutMs: 50,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const socket = net.connect(port, '127.0.0.1');
  try {
    let received = '';
    socket.on('data', (c) => { received += c; });
    socket.on('error', () => {});
    const closed = new Promise((resolve) => socket.on('close', resolve));
    socket.write(
      `POST /api/save-part?char=demo&part=mouth_pout HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
      'Content-Type: image/png\r\nContent-Length: 1048576\r\n\r\nstart'
    );
    await closed;
    assert.match(received, /^HTTP\/1\.1 413 /);
  } finally {
    socket.destroy();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});
