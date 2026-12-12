import test from 'node:test';
import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { createObsBridgeCore } from '../server/obsBridgeCore.ts';
import { OBS_PARAM_ORDER, OBS_WS_PATH, decodeParamValues, encodeParamValues } from '../src/types/obsBridge.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { clearObsReceivedAccessoryCache, restoreAccessoriesFromObsSync } from '../src/bridge/obsBridgeClient.ts';

test('OBS keeps the original 45 wire positions, resets missing controls and ignores future ones', () => {
  const v1 = `AngleX AngleY AngleZ EyeLOpen EyeROpen EyeLSmile EyeRSmile EyeBallX EyeBallY EyeStarry
    BrowLY BrowRY BrowLAngle BrowRAngle BrowLForm BrowRForm MouthOpenY MouthForm MouthFunnel
    MouthPucker MouthX CheekPuff Cheek BodyAngleX BodyAngleY BodyAngleZ ArmL ArmR Breath CatEarGlow
    HairFront HairSide1 HairSide2 HairBack1 HairBack2 Ahoge CatEarBounce EyeJellyX EyeJellyY
    LashWiggle SkirtSway RibbonSway TailSway BustX BustY`.split(/\s+/).map(id => 'Param' + id);
  assert.equal(v1.length, 45);
  assert.deepEqual(OBS_PARAM_ORDER.slice(0, v1.length), v1);
  const mouth = ['ParamLowerBite', 'ParamTongueUp', 'ParamLipPress', 'ParamMouthSmileL', 'ParamMouthSmileR'];
  assert.deepEqual(OBS_PARAM_ORDER.slice(45, 50), mouth);
  const pose = { ...createDefaultParams(), ParamEyeLOpen: 0, ParamAngleX: 15, ParamBustY: -0.35 };
  const legacy = v1.map(id => pose[id]);
  const target = { ...pose };
  mouth.forEach((id, i) => { target[id] = (i + 1) / 10; });
  const encoded = encodeParamValues(target);
  assert.deepEqual(encoded.slice(0, v1.length), legacy);
  assert.deepEqual(encoded.slice(45, 50), [0.1, 0.2, 0.3, 0.4, 0.5]);
  assert.deepEqual(decodeParamValues([...encoded, 12, 34]), target);
  assert.deepEqual(decodeParamValues(legacy, target), pose);
  assert.deepEqual(mouth.map(id => target[id]), [0, 0, 0, 0, 0]);
});

test('overlapping OBS snapshots share a single accessory URL and release it on removal', async (t) => {
  t.after(clearObsReceivedAccessoryCache);
  const png = await readFile(new URL('../public/model/parts/eye_L_highlight_main.png', import.meta.url));
  const src = 'data:image/png;base64,' + png.toString('base64');
  const snapshots = await Promise.all([0, 0.5, 1].map(x =>
    restoreAccessoriesFromObsSync([{ src, placement: { x, y: 0, size: 1 } }])
  ));
  const urls = snapshots.map(([s]) => s.src);
  assert.equal(new Set(urls).size, 1);
  assert.deepEqual(snapshots.map(([s]) => s.placement.x), [0, 0.5, 1]);
  assert.deepEqual(Buffer.from(await (await fetch(urls[0])).arrayBuffer()), png);
  await restoreAccessoriesFromObsSync([]);
  await assert.rejects(fetch(urls[0]));
});

test('new OBS viewers never receive the previous Studio’s cached pose after handoff', { timeout: 5000 }, async (t) => {
  const core = createObsBridgeCore();
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: OBS_WS_PATH });
  server.on('connection', (ws, req) => {
    const { searchParams } = new URL(req.url, 'http://localhost');
    core.handleWsConnection(ws, searchParams.get('role'));
  });
  await once(server, 'listening');
  t.after(() => {
    core.dispose();
    for (const ws of server.clients) ws.terminate();
    server.close();
  });

  function connect(role) {
    const url = `ws://127.0.0.1:${server.address().port}${OBS_WS_PATH}?role=${role}`;
    const ws = new WebSocket(url);
    const inbox = on(ws, 'message', { signal: t.signal });
    const next = async () => JSON.parse((await inbox.next()).value[0]);
    return { ws, next };
  }

  const a = connect('studio');
  assert.equal((await a.next()).status.isPrimary, true);
  const first = connect('obs');
  assert.equal((await first.next()).connected, true);
  assert.equal((await a.next()).status.obsCount, 1);
  const pose = createDefaultParams();
  const send = (source, angle) => {
    pose.ParamAngleX = angle;
    source.ws.send(JSON.stringify({ type: 'frame:params', frame: { params: encodeParamValues(pose), ts: Date.now() } }));
  };
  send(a, -15);
  assert.equal((await first.next()).frame.params[0], -15);

  const b = connect('studio');
  assert.equal((await b.next()).status.isPrimary, true);
  assert.equal((await a.next()).status.isPrimary, false);
  const second = connect('obs');
  assert.equal((await second.next()).connected, true);
  assert.equal((await a.next()).status.obsCount, 2);
  send(b, 15);
  assert.equal((await second.next()).frame.params[0], 15);

  b.ws.close();
  assert.equal((await a.next()).status.isPrimary, true);
  const third = connect('obs');
  assert.equal((await third.next()).connected, true);
  send(a, 0);
  assert.equal((await third.next()).frame.params[0], 0);
});
