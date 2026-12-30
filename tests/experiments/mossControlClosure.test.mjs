import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createServer } from 'vite';
import { WebSocket } from 'ws';
import { agentDriverPlugin } from '../../server/agentDriverPlugin.ts';
import { voiceDevPlugin } from '../../server/voiceDevPlugin.ts';
import { createVoiceLease } from '../../server/voiceLease.ts';
import { createMossLiveSimServer } from '../../scripts/experiments/moss-live-sim-server.mjs';
import { until } from '../agentPlaybackBridge.mjs';

async function studioAndVoice(t) {
  const voiceLease = createVoiceLease();
  const sim = await createMossLiveSimServer({ chunkIntervalMs: 30 });
  const vite = await createServer({
    configFile: false, envFile: false, mode: 'development',
    plugins: [agentDriverPlugin(undefined, { voiceLease }),
      voiceDevPlugin({ mode: 'sim', voiceLease, upstreamUrl: sim.url, apiKey: '' })],
    server: { host: '127.0.0.1', port: 0, ws: false, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await vite.close();
    await sim.close();
  });
  await vite.listen();
  const host = '127.0.0.1:' + vite.httpServer.address().port;
  const origin = 'http://' + host;
  function open(path) {
    const ws = new WebSocket('ws://' + host + path, { origin });
    sockets.push(ws);
    const frames = [];
    ws.on('message', (raw, binary) => frames.push(binary ? raw : JSON.parse(raw)));
    return { ws, frames, send: m => ws.send(JSON.stringify(m)) };
  }
  async function api(path, body) {
    const res = await fetch(origin + '/api/' + path, body && { method: 'POST', body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  }
  const studio = open('/ws/agent-driver?role=studio');
  await once(studio.ws, 'message');
  studio.send({ type: 'hello', capabilities: {
    characterId: 'default', expressions: ['calm', 'calm'], supportsPlaybackId: true, supportsScopedInterrupt: true,
  } });
  const applied = once(studio.ws, 'pong');
  studio.ws.ping();
  await applied;
  const voice = open('/ws/voice');
  await until(() => voice.frames.some(m => m.type === 'voice:ready'));
  return { studio, voice, api, log: sim.sessions[0] };
}

test('Vite shares stream ownership, projects primary presets and runs independent gestures during speech', async t => {
  const { studio, voice, api, log } = await studioAndVoice(t);
  const health = await api('voice/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.occupied, true);
  assert.equal(health.data.lease.kind, 'stream');
  assert.deepEqual((await api('agent/status')).data.voiceLease, health.data.lease);
  const preset = log.received[1].session.tools.find(t => t.name === 'avatar_express');
  assert.deepEqual(preset.parameters.properties.expression.enum, ['calm']);
  voice.send({ action: 'sim.control', cue: 'count' });
  await until(() => log.received.filter(m => m.action === 'conversation.item.create').length === 3);
  for (const m of log.received.filter(m => m.item)) assert.deepEqual(JSON.parse(m.item.output), { dispatched: true });
  assert.ok(studio.frames.some(m => m.type === 'perform' && m.payload.track === 'gesture'));
  assert.ok(studio.frames.some(m => m.type === 'state' && m.payload.expression === 'calm'));
  assert.ok(!studio.frames.some(m => m.type === 'state' && m.payload.params?.ParamAngleY !== undefined));
  assert.deepEqual((await api('agent/status')).data.voiceLease, health.data.lease);
  voice.send({ type: 'voice:close' });
  await once(voice.ws, 'close');
  assert.equal((await api('agent/status')).data.voiceLease, null);
});

test('a queued clip cannot steal output, an interrupt cuts PCM and the old session cannot release its successor', async t => {
  const { voice, studio, api } = await studioAndVoice(t);
  voice.send({ action: 'sim.control', cue: 'count' });
  await until(() => voice.frames.some(Buffer.isBuffer));
  const epoch = voice.frames.find(m => m.type === 'voice:ready').leaseEpoch;
  const clip = { version: 1, speech: { audioUrl: '/clip.wav' } };
  const conflict = await api('agent/perform', clip);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.error, 'AUDIO_OUTPUT_BUSY');
  const closed = once(voice.ws, 'close');
  const accepted = await api('agent/perform', { ...clip, mode: 'interrupt' });
  assert.equal(accepted.status, 202);
  await closed;
  const cut = voice.frames.findIndex(m => m.type === 'voice:lease_lost');
  assert.deepEqual(voice.frames[cut], { type: 'voice:lease_lost', leaseEpoch: epoch, reason: 'interrupted' });
  assert.deepEqual(voice.frames[cut + 1], { action: 'response.audio.stop',
    data: { run_id: 'run_1', turn_id: 'turn_1', reason: 'lease_preempted' } });
  assert.deepEqual(voice.frames[cut + 2], { type: 'voice:closing', reason: 'lease_preempted' });
  assert.equal(voice.frames.slice(cut).some(Buffer.isBuffer), false);
  const { data } = await api('voice/health');
  assert.equal(data.occupied, false);
  assert.equal(data.lease.kind, 'finite');
  assert.ok(data.lease.epoch > epoch);
  assert.deepEqual(data.lease, (await api('agent/status')).data.voiceLease);
  await until(() => studio.frames.some(m => m.operationId === accepted.data.operationId));
  const playback = studio.frames.find(m => m.operationId === accepted.data.operationId);
  assert.deepEqual(playback.outputLease, data.lease);
});
