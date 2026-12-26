import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { bridge, until } from './agentPlaybackBridge.mjs';
import { createDefaultParams } from '../src/types/live2d.ts';
import {
  applyPetManualPatch,
  buildPetExpressionTarget,
  switchPetCharacterPose,
} from '../src/bridge/petPlayback.ts';

test('edits between frames build on the pending pose without changing the visible pose', () => {
  const current = Object.freeze({ ...createDefaultParams(), ParamAngleX: 20 });
  const target = buildPetExpressionTarget(current, createDefaultParams(), { ParamMouthForm: 1 });
  const next = buildPetExpressionTarget(current, target, { ParamEyeLSmile: 0.7 });
  const pose = applyPetManualPatch(current, next, { ParamAngleY: -12 });
  assert.equal(pose.ParamAngleX, 0);
  assert.equal(pose.ParamAngleY, -12);
  assert.equal(pose.ParamMouthForm, 1);
  assert.equal(pose.ParamEyeLSmile, 0.7);
});

test('a switch keeps pending edits but resets expression channels from both packs', () => {
  const current = { ...createDefaultParams(), ParamAngleX: 20 };
  const pending = { ...createDefaultParams(), ParamAngleZ: 8, ParamArmR: 0.5, ParamBodyAngleX: 6 };
  const pack = params => ({ expressions: [{ id: 'pose', params }] });
  const pose = switchPetCharacterPose(current, pending, pack({ ParamAngleZ: 8 }), pack({ ParamArmR: 1 }));
  assert.equal(pose.ParamAngleX, 0);
  assert.equal(pose.ParamBodyAngleX, 6);
  assert.equal(pose.ParamAngleZ, 0);
  assert.equal(pose.ParamArmR, 0);
});

async function playback(t) {
  const { connect, sockets, post, status } = await bridge(t);
  const deadlines = new Set();
  const engine = await connect('pet', (check, ms) => {
    const timer = setTimeout(() => {
      deadlines.delete(timer);
      check();
    }, ms);
    deadlines.add(timer);
    return () => {
      clearTimeout(timer);
      deadlines.delete(timer);
    };
  });
  const events = [];
  const [socket] = sockets.clients;
  socket.on('message', bytes => {
    const msg = JSON.parse(bytes);
    if (msg.type === 'event') events.push([msg.requestId, msg.event]);
  });
  const play = async (requestId, durationSec = 0.3) => {
    await post('perform', { target: 'pet', requestId, durationSec });
    await until(() => status().lastEvent?.requestId === requestId);
  };
  return { engine, play, events, deadlines, post, status };
}

test('hidden playback drains the bridge queue in order without rendering', async t => {
  const { engine, play, events, deadlines, status } = await playback(t);
  await play('first');
  await play('second');
  assert.equal(status().queueLength, 1);
  engine.setFrameLoopSuspended(true);
  assert.equal(deadlines.size, 1);
  await until(() => status().activeRequestId === null && status().queueLength === 0);
  assert.equal(deadlines.size, 0);
  assert.deepEqual(events, [
    ['first', 'started'], ['second', 'queued'], ['first', 'done'],
    ['second', 'started'], ['second', 'done'],
  ]);
});

test('interrupt, show and dispose retire pending deadlines', async t => {
  const { engine, play, events, deadlines, post, status } = await playback(t);
  engine.setFrameLoopSuspended(true);
  await play('old', 30);
  assert.equal(deadlines.size, 1);
  await post('interrupt', { target: 'pet' });
  await until(() => events.some(([id, event]) => id === 'old' && event === 'interrupted'));
  assert.equal(deadlines.size, 0);
  await play('current');
  assert.equal(deadlines.size, 1);
  engine.setFrameLoopSuspended(false);
  assert.equal(deadlines.size, 0);
  await wait(350);
  assert.deepEqual(events.at(-1), ['current', 'started']);
  engine.sample(createDefaultParams(), 0.016);
  await until(() => status().activeRequestId === null);
  assert.deepEqual(events.at(-1), ['current', 'done']);
  engine.setFrameLoopSuspended(true);
  await play('last', 30);
  assert.equal(deadlines.size, 1);
  engine.dispose();
  assert.equal(deadlines.size, 0);
  await until(() => status().connectedClients === 0);
  assert.deepEqual(events.at(-1), ['last', 'started']);
});

test('the first resumed frame applies persistent pose immediately, then edits ease normally', async t => {
  const { engine, post, status } = await playback(t);
  const setAngle = async angle => {
    const ack = await post('state', { target: 'pet', state: 'working', params: { ParamAngleX: angle } });
    await until(() => status().lastEvent?.requestId === ack.requestId);
  };
  await setAngle(25);
  engine.sample(createDefaultParams(), 0.1);
  engine.setFrameLoopSuspended(true);
  engine.setFrameLoopSuspended(false);
  const pose = { ...createDefaultParams(), ParamAngleX: -22 };
  engine.sample(pose, 0.001);
  assert.equal(pose.ParamAngleX, 25);
  await setAngle(10);
  engine.sample(pose, 0.016);
  assert.ok(pose.ParamAngleX > 10 && pose.ParamAngleX < 25);
});

test('resuming after the transcript ends immediately drops the old mouth shape', async t => {
  const { engine, post, status } = await playback(t);
  await post('perform', {
    requestId: 'voice', target: 'pet', durationSec: 8, speech: { text: 'あーー', rate: 0.5 },
  });
  await until(() => status().activeRequestId === 'voice');
  const pose = createDefaultParams();
  await until(() => {
    engine.sample(pose, 0.1);
    return pose.ParamMouthOpenY > 0.8;
  });
  engine.setFrameLoopSuspended(true);
  await wait(1000);
  engine.setFrameLoopSuspended(false);
  engine.sample(pose, 0.001);
  assert.equal(pose.ParamMouthOpenY, 0);
  assert.equal(status().activeRequestId, 'voice');
});
