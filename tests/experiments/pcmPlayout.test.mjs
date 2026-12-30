import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createWorkletPcmPlayout } from '../../scripts/experiments/pcm-playout.mjs';
import { createPcmRingEngine } from '../../scripts/experiments/pcm-sink.worklet.mjs';

async function playout(t, { hidden = true, pet = false } = {}) {
  const checks = [], receipts = [];
  const schedule = (callback, delay) => {
    const check = { callback, delay, cancelled: false };
    checks.push(check);
    return () => { check.cancelled = true; };
  };
  const ctx = { currentTime: 0, sampleRate: 48000, audioWorklet: { async addModule() {} } };
  // Hold the actual ring's cut report at the worklet port until the test releases it.
  class Output {
    constructor(device, name, { processorOptions }) {
      device.node = this;
      const ring = createPcmRingEngine({ outputRate: device.sampleRate, ...processorOptions });
      this.parameters = new Map([['gate', { setValueAtTime: value => { this.gate = value; } }]]);
      this.port = {
        postMessage: message => {
          if (message.type === 'cut') this.boundary = ring.cut(message.generation);
        },
        close() { },
      };
    }
    connect() {}
    disconnect() {}
  }
  for (const [key, value] of Object.entries({
    AudioWorkletNode: Output, document: { hidden }, window: pet ? { petAPI: { schedulePlaybackCheck: schedule } } : {},
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  const player = await createWorkletPcmPlayout(ctx, {
    scheduleCheck: pet ? undefined : schedule, onReceipt: event => receipts.push(event),
  });
  assert.ok(player.startTurn({ sessionId: 's', generation: 1, connectionEpoch: 1, leaseEpoch: 8, runId: 'r', turnId: 't' }));
  const cut = player.hardCut();
  assert.equal(ctx.node.gate, 0);
  assert.equal(player.hardCut(), cut);
  assert.equal(checks[0].delay, 250);
  return { checks, receipts, cut, node: ctx.node };
}

test('visible cut loses missing evidence at the first 250 ms check', async t => {
  const { checks, cut } = await playout(t, { hidden: false });
  checks[0].callback();
  assert.equal((await cut).playedAudioMs, null);
  assert.equal(checks.length, 1);
});

test('hidden Pet accepts a delayed ring boundary and cancels the remaining check', async t => {
  const { checks, cut, node, receipts } = await playout(t, { pet: true });
  await wait(250);
  checks[0].callback();
  assert.equal(receipts.length, 0);
  assert.ok(checks[1].delay > 0 && checks[1].delay <= 751);
  node.port.onmessage({ data: node.boundary });
  assert.equal((await cut).playedAudioMs, 0);
  assert.equal(checks[1].cancelled, true);
  checks[1].callback();
  assert.equal(receipts.length, 1);
});

test('hidden output allows only one extra check and fails immediately on a port error', async t => {
  const { checks, cut, receipts, node } = await playout(t);
  checks[0].callback();
  assert.equal(receipts.length, 0);
  node.port.onmessageerror();
  assert.equal((await cut).evidence, 'unknown');
  assert.equal(checks[1].cancelled, true);
  checks[1].callback();
  assert.equal(checks.length, 2);
  assert.equal(receipts.length, 1);
});

test('a hidden timer already clamped to one second gets no second grace period', async t => {
  const { checks, cut } = await playout(t);
  await wait(1005);
  checks[0].callback();
  assert.equal(checks.length, 1);
  assert.equal((await cut).evidence, 'unknown');
});
