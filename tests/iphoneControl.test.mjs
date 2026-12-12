import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { vtsIphoneBridgePlugin } from '../scripts/vtsIphoneBridgePlugin.mjs';

test('a legacy expression replaces the previous gain while unrelated bridge updates preserve it', async t => {
  const server = createServer();
  vtsIphoneBridgePlugin().configureServer({
    httpServer: server,
    middlewares: { use: handler => server.on('request', handler) },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  async function send(patch) {
    const url = 'http://127.0.0.1:' + server.address().port + '/api/iphone/control';
    const res = await fetch(url, { method: 'POST', body: JSON.stringify(patch) });
    assert.ok(res.ok);
    return (await res.json()).controlState;
  }
  assert.equal((await send({ expressionId: 'playful', expressionStrength: 0.2 })).expressionStrength, 0.2);
  assert.equal((await send({ partVisibility: { led: false } })).expressionStrength, 0.2);
  const happy = await send({ expressionId: 'happy' });
  assert.equal(happy.expressionStrength, 1);
  assert.equal(happy.partVisibility.led, false);
  for (const value of [0, 0.7, -1, 2]) {
    assert.equal((await send({ expressionStrength: value })).expressionStrength, Math.max(0, Math.min(1, value)));
  }
});
