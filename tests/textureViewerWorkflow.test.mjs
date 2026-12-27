import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { atomicWriteWithBackup, createTextureViewerServer } from '../scripts/texture-viewer/server.mjs';

// Use the default pack, which is also present in the single-character source archive.
async function openViewer(t) {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'texture-viewer-'));
  const publicDir = path.join(repoRoot, 'public');
  const charsSrcDir = path.join(repoRoot, 'src/characters');
  const server = createTextureViewerServer({ repoRoot, publicDir, charsSrcDir });
  t.after(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(repoRoot, { recursive: true, force: true });
  });
  for (const dir of ['src/characters/langcore', 'public/model']) {
    fs.cpSync(new URL('../' + dir, import.meta.url), path.join(repoRoot, dir), { recursive: true });
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const rigPath = path.join(publicDir, 'model/rig.json');
  const rig = JSON.parse(fs.readFileSync(rigPath));
  const part = rig.parts.find(p => p.id === 'mouth_pout');
  const replacement = fs.readFileSync(path.join(publicDir, 'model/parts/mouth_teeth.png'));
  const saveUrl = base + '/api/save-part?char=langcore&part=mouth_pout';
  const moveLayer = () => {
    part.src = './model/parts/mouth_pout_v2.png';
    fs.copyFileSync(path.join(publicDir, 'model/parts/mouth_closed.png'), path.join(publicDir, part.src));
    fs.writeFileSync(rigPath, JSON.stringify(rig));
  };
  return { repoRoot, publicDir, charsSrcDir, server, base, part, replacement, saveUrl, moveLayer };
}

test('a changed layer path rejects the old selection and only a fresh selection can overwrite it', async t => {
  const { repoRoot, publicDir, base, part, replacement, saveUrl, moveLayer } = await openViewer(t);
  const select = async () => {
    const data = await (await fetch(base + '/api/parts?char=langcore')).json();
    return data.parts.find(p => p.id === part.id);
  };
  const save = src => fetch(saveUrl + '&src=' + encodeURIComponent(src), { method: 'POST', body: replacement });
  const old = await select();
  const original = fs.readFileSync(path.join(publicDir, old.src));
  moveLayer();
  const nextPath = path.join(publicDir, part.src);
  const nextOriginal = fs.readFileSync(nextPath);
  const rejected = await save(old.src);
  assert.equal(rejected.status, 409);
  assert.deepEqual(fs.readFileSync(nextPath), nextOriginal);
  assert.deepEqual(fs.readFileSync(path.join(publicDir, old.src)), original);
  assert.equal(fs.existsSync(path.join(repoRoot, 'assets-src')), false);

  const current = await select();
  const response = await save(current.src);
  assert.equal(response.status, 200);
  const receipt = await response.json();
  assert.equal(receipt.src, current.src);
  assert.equal(receipt.stats.relPath, 'model/parts/mouth_pout_v2.png');
  const downloaded = await fetch(base + '/assets/' + receipt.stats.relPath);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), replacement);
  assert.deepEqual(fs.readFileSync(path.join(publicDir, old.src)), original);
});

test('a legacy save cannot switch files while its PNG is still uploading', async t => {
  const { server, saveUrl, part, publicDir, moveLayer, replacement } = await openViewer(t);
  const first = path.join(publicDir, part.src);
  const bytes = fs.readFileSync(first);
  const started = once(server, 'request');
  const request = http.request(saveUrl, { method: 'POST' });
  const reply = once(request, 'response');
  request.write(replacement.subarray(0, 8));
  await started;
  moveLayer();
  const second = path.join(publicDir, part.src);
  const other = fs.readFileSync(second);
  request.end(replacement.subarray(8));
  const [response] = await reply;
  response.resume();
  assert.equal(response.statusCode, 409);
  assert.deepEqual(fs.readFileSync(first), bytes);
  assert.deepEqual(fs.readFileSync(second), other);
});

test('rapid successive writes preserve every previous texture in a separate backup', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'texture-backups-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'mouth_pout.png');
  const images = ['mouth_pout', 'mouth_teeth', 'mouth_closed'].map(name =>
    fs.readFileSync(new URL('../public/model/parts/' + name + '.png', import.meta.url)));
  fs.writeFileSync(target, images[0]);
  const backups = [];
  for (let i = 1; i <= 12; i++) {
    backups.push(atomicWriteWithBackup(target, path.join(root, 'backups'), 'mouth_pout', images[i % 3]));
  }
  assert.equal(new Set(backups).size, backups.length);
  backups.forEach((file, i) => assert.deepEqual(fs.readFileSync(file), images[i % 3]));
});

test('an unfinished character cannot block a healthy one or silently receive its saves', async t => {
  const { charsSrcDir, publicDir, base, saveUrl, part, replacement } = await openViewer(t);
  const file = path.join(charsSrcDir, 'editing/pack.json');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, '');
  const list = async () => {
    const response = await fetch(base + '/api/packs');
    assert.equal(response.status, 200);
    return response.json();
  };
  const catalog = await list();
  assert.deepEqual(catalog.packs.map(p => p.id), ['langcore']);
  assert.equal(catalog.errors[0].id, 'editing');
  assert.equal((await fetch(base + '/api/parts?char=langcore')).status, 200);
  assert.equal((await fetch(base + '/api/parts?char=editing')).status, 422);
  const target = path.join(publicDir, part.src);
  const before = fs.readFileSync(target);
  const rejected = await fetch(base + '/api/save-part?char=editing&part=mouth_pout', { method: 'POST', body: replacement });
  assert.equal(rejected.status, 422);
  assert.deepEqual(fs.readFileSync(target), before);
  const saved = await fetch(saveUrl, { method: 'POST', body: replacement });
  assert.equal(saved.status, 200);
  assert.deepEqual(fs.readFileSync(target), replacement);

  const pack = JSON.parse(fs.readFileSync(path.join(charsSrcDir, 'langcore/pack.json')));
  fs.writeFileSync(file, JSON.stringify({ ...pack, id: 'editing', rig: 'editing.json' }));
  const rig = path.join(publicDir, 'model/editing.json');
  fs.writeFileSync(rig, '');
  assert.equal((await list()).errors[0].id, 'editing');
  assert.equal((await fetch(base + '/api/parts?char=editing')).status, 422);
  fs.copyFileSync(path.join(publicDir, 'model/rig.json'), rig);
  const repaired = await list();
  assert.deepEqual(repaired.errors, []);
  assert.equal(repaired.packs.length, 2);
  assert.equal((await fetch(base + '/api/parts?char=editing')).status, 200);
});
