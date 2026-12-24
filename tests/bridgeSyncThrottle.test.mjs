import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  BRIDGE_SYNC_THROTTLE_MS,
  createBridgeSyncThrottle,
} from '../src/bridge/bridgeSyncThrottle.ts';

function createManualTimerHarness() {
  let nowMs = 0;
  let nextId = 1;
  const timers = new Map();
  let canceled = 0;

  return {
    get nowMs() {
      return nowMs;
    },
    get activeCount() {
      return timers.size;
    },
    get canceledCount() {
      return canceled;
    },
    now: () => nowMs,
    schedule(cb, delayMs) {
      const id = nextId++;
      timers.set(id, { cb, dueAt: nowMs + delayMs });
      return id;
    },
    cancel(id) {
      if (timers.delete(id)) canceled++;
    },
    advance(ms) {
      nowMs += ms;
      const ready = [];
      for (const [id, entry] of timers) {
        if (entry.dueAt <= nowMs) {
          ready.push([id, entry]);
        }
      }
      ready.sort((a, b) => a[1].dueAt - b[1].dueAt);
      for (const [id, entry] of ready) {
        if (timers.delete(id)) {
          entry.cb();
        }
      }
    },
  };
}

test('createBridgeSyncThrottle runs discrete updates immediately on leading edge and coalesces rapid bursts into one trailing run', () => {
  const harness = createManualTimerHarness();
  let latestValue = 0;
  const sent = [];
  const throttle = createBridgeSyncThrottle(
    () => sent.push(latestValue),
    BRIDGE_SYNC_THROTTLE_MS,
    harness.schedule,
    harness.cancel,
    harness.now
  );

  // Discrete change emits at 0ms latency
  latestValue = 1;
  throttle.trigger();
  assert.deepEqual(sent, [1]);
  assert.equal(harness.activeCount, 0);

  // Burst of intra-33ms slider updates schedules a single trailing delivery
  for (let i = 2; i <= 6; i++) {
    harness.advance(5);
    latestValue = i;
    throttle.trigger();
  }
  assert.deepEqual(sent, [1]);
  assert.equal(harness.activeCount, 1);

  // Advancing past 33ms fires once with the latest value (6)
  harness.advance(10);
  assert.deepEqual(sent, [1, 6]);
  assert.equal(harness.activeCount, 0);

  // After remaining idle past 33ms, next discrete click fires synchronously again
  harness.advance(50);
  latestValue = 7;
  throttle.trigger();
  assert.deepEqual(sent, [1, 6, 7]);
});

test('createBridgeSyncThrottle caps sustained 120Hz slider streams to ~30Hz while always delivering final resting state', () => {
  const harness = createManualTimerHarness();
  let latestValue = 0;
  const sent = [];
  const throttle = createBridgeSyncThrottle(
    () => sent.push(latestValue),
    BRIDGE_SYNC_THROTTLE_MS,
    harness.schedule,
    harness.cancel,
    harness.now
  );

  // 12 steps at 8ms (~125Hz) = 88ms total
  for (let i = 1; i <= 12; i++) {
    if (i > 1) harness.advance(8);
    latestValue = i;
    throttle.trigger();
  }
  // Finish trailing window
  harness.advance(BRIDGE_SYNC_THROTTLE_MS);

  assert.equal(sent[0], 1, 'leading value emitted immediately');
  assert.equal(sent[sent.length - 1], 12, 'final resting value always delivered');
  assert.ok(sent.length <= 4, `expected <= 4 throttled emissions across 88ms, got ${sent.length}`);
});

test('createBridgeSyncThrottle flush and cancel behave cleanly on release, disconnect, and unmount', () => {
  const harness = createManualTimerHarness();
  let latestValue = 10;
  const sent = [];
  const throttle = createBridgeSyncThrottle(
    () => sent.push(latestValue),
    BRIDGE_SYNC_THROTTLE_MS,
    harness.schedule,
    harness.cancel,
    harness.now
  );

  throttle.trigger();
  harness.advance(5);
  latestValue = 20;
  throttle.trigger();
  assert.equal(harness.activeCount, 1);

  // Flush delivers pending value immediately and cancels timer
  throttle.flush();
  assert.deepEqual(sent, [10, 20]);
  assert.equal(harness.activeCount, 0);
  assert.equal(harness.canceledCount, 1);

  // Further advance does not double-emit
  harness.advance(50);
  assert.deepEqual(sent, [10, 20]);

  // Cancel drops queued timer on disconnect/unmount without running
  latestValue = 30;
  throttle.trigger();
  harness.advance(5);
  latestValue = 40;
  throttle.trigger();
  assert.equal(harness.activeCount, 1);

  throttle.cancel();
  assert.equal(harness.activeCount, 0);
  harness.advance(100);
  throttle.flush();
  assert.deepEqual(sent, [10, 20, 30]);
});

test('App.tsx wires createBridgeSyncThrottle for Pet state:sync and OBS pushObsSnapshot with cleanup', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /import \{ createBridgeSyncThrottle \} from '\.\/bridge\/bridgeSyncThrottle'/);
  assert.match(app, /petStateSyncThrottleRef\.current\.trigger\(\)/);
  assert.match(app, /petStateSyncThrottleRef\.current\.cancel\(\)/);
  assert.match(app, /obsStateSyncThrottleRef\.current\.trigger\(\)/);
  assert.match(app, /obsStateSyncThrottleRef\.current\.cancel\(\)/);
});
