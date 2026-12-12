import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import { loadRigManifest } from '../src/characters/loadRigManifest.ts';
import { parseRigManifest } from '../src/characters/parseRig.ts';

const local = JSON.parse(readFileSync(new URL('../src/characters/langcore/pack.json', import.meta.url)));
const original = readFileSync(new URL('../public/model/rig.json', import.meta.url));

async function serve(t) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (req.url !== '/model/rig.json') return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(original);
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  return { requests, pack: { ...local, rigUrl: `http://127.0.0.1:${server.address().port}/model/rig.json` } };
}

test('coalesced local rig reads isolate aborts and cannot leak edits between actors', async t => {
  const { requests, pack } = await serve(t);
  const controller = new AbortController();
  const cancelled = loadRigManifest(pack, controller.signal);
  const kept = loadRigManifest(pack);
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  const { manifest } = await kept;
  assert.deepEqual(manifest, parseRigManifest(JSON.parse(original), pack.id));
  assert.throws(() => { manifest.parts[0].bounds.x++; }, TypeError);
  assert.throws(() => { manifest.parts[0].pivot[0]++; }, TypeError);
  assert.throws(() => { manifest.parts.pop(); }, TypeError);
  assert.equal((await loadRigManifest(pack)).manifest, manifest);
  await assert.rejects(loadRigManifest(pack, controller.signal), { name: 'AbortError' });
  assert.deepEqual(requests, ['/model/rig.json']);
});

test('failed and cancelled requests are retryable and overrides cannot poison a cached rig', async t => {
  const { requests, pack } = await serve(t);
  const failed = { ...pack, rigUrl: pack.rigUrl + '.missing' };
  for (let n = 0; n < 2; n++) await assert.rejects(loadRigManifest(failed), /HTTP 404/);
  assert.equal(requests.length, 2);
  const controller = new AbortController();
  const read = loadRigManifest(pack, controller.signal);
  controller.abort();
  await assert.rejects(read, { name: 'AbortError' });
  const { manifest } = await loadRigManifest(pack);
  await assert.rejects(loadRigManifest(pack, undefined, failed.rigUrl), /HTTP 404/);
  assert.equal((await loadRigManifest(pack)).manifest, manifest);
});

test('remote loads revalidate every request and reuse the original JSON for the alternate CDN', async t => {
  const { requests, pack } = await serve(t);
  const assetBaseUrl = 'https://cdn.jsdelivr.net/gh/Misakago/langcore-live2d-studio@main/public/model';
  const fallbackAssetBaseUrl = 'https://raw.githubusercontent.com/Misakago/langcore-live2d-studio/main/public/model';
  const remote = { ...pack, remoteSource: { assetBaseUrl, fallbackAssetBaseUrl } };
  for (let n = 0; n < 2; n++) {
    const { manifest, fallback } = await loadRigManifest(remote);
    const other = fallback();
    assert.notEqual(other.contentHash, manifest.contentHash);
    assert.equal(other.parts.length, manifest.parts.length);
    for (const [index, part] of manifest.parts.entries()) {
      assert(part.src.startsWith(assetBaseUrl + '/parts/'));
      assert.equal(other.parts[index].src, part.src.replace(assetBaseUrl, fallbackAssetBaseUrl));
    }
  }
  assert.equal(requests.length, 2);
});

test('legacy renderer cache keys and error paths remain stable across schema conventions', () => {
  const raw = JSON.parse(original);
  const rig = parseRigManifest(raw, local.id);
  assert.equal(rig.contentHash, '586670b3');
  assert.throws(() => parseRigManifest({ ...raw, parts: [
    { ...raw.parts[0], pivot: [1, NaN] },
  ] }, local.id), /parts\[0\]\.pivot\[1\]/);
});
