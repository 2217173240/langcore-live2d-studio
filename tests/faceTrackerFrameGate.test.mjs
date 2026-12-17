import test from 'node:test';
import assert from 'node:assert/strict';
import { WebcamFaceTracker } from '../src/engine/faceTracker.ts';
import { createDefaultTrackingConfig, mergeTrackingConfig } from '../src/types/live2d.ts';

let clockMs = 0;
const realPerformance = globalThis.performance;

function useMockClock(t) {
  clockMs = 0;
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    value: { now: () => clockMs },
  });
  t.after(() => {
    Object.defineProperty(globalThis, 'performance', { configurable: true, value: realPerformance });
  });
}

function createMockVideo({ rvfc, quality }) {
  const video = {
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
    currentTime: 0,
    srcObject: null,
    decodedFrames: 0,
    frameCallback: null,
  };
  if (rvfc) {
    let nextHandle = 1;
    video.requestVideoFrameCallback = (cb) => {
      video.frameCallback = cb;
      return nextHandle++;
    };
    video.cancelVideoFrameCallback = () => {
      video.frameCallback = null;
    };
  }
  if (quality) {
    video.getVideoPlaybackQuality = () => ({ totalVideoFrames: video.decodedFrames });
  }
  return video;
}

function presentFrame(video) {
  video.decodedFrames++;
  const cb = video.frameCallback;
  video.frameCallback = null;
  cb?.(clockMs, { presentedFrames: video.decodedFrames });
}

function createTracker(video) {
  const tracker = new WebcamFaceTracker();
  void tracker.attachVideo(video);
  tracker.running = true;
  tracker.detectCalls = 0;
  tracker.detectTimes = [];
  tracker.landmarker = {
    detectForVideo() {
      tracker.detectCalls++;
      tracker.detectTimes.push(clockMs);
      return {
        faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
        faceBlendshapes: [{ categories: [{ categoryName: 'jawOpen', score: 0.4 }] }],
        facialTransformationMatrixes: [
          { data: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -40, 1]) },
        ],
      };
    },
  };
  return tracker;
}

/**
 * Returns inferences per wall-clock second. The first second may hold one extra call: the cap
 * schedule starts at t=0 and admits frames up to a quarter interval early, so its 31st call can
 * land at ~994 ms while the long-run average stays at the cap.
 *
 * Drives rAF ticks at `displayHz` while a camera presents frames at `cameraFps`. The playback clock
 * advances on every tick (the case that defeated the old currentTime dedupe) unless `clockPerFrame`.
 */
function simulate(t, { displayHz, cameraFps, cap, seconds = 10, rvfc = true, quality = false, clockPerFrame = false }) {
  useMockClock(t);
  const video = createMockVideo({ rvfc, quality });
  const tracker = createTracker(video);
  const config = createDefaultTrackingConfig({ mode: 'webcam', faceTrackingFpsCap: cap });
  let frame = -1;
  const ticks = Math.round(seconds * displayHz);
  for (let i = 0; i < ticks; i++) {
    clockMs = (i * 1000) / displayHz;
    const visible = Math.floor((clockMs * cameraFps) / 1000 + 1e-9);
    while (frame < visible) {
      frame++;
      presentFrame(video);
    }
    video.currentTime = clockPerFrame ? frame / cameraFps : clockMs / 1000;
    tracker.step(config);
  }
  const perSecond = new Array(seconds).fill(0);
  for (const ms of tracker.detectTimes) perSecond[Math.floor(ms / 1000)]++;
  return perSecond;
}

function assertRate(perSecond, expected) {
  assert.ok(perSecond[0] === expected || perSecond[0] === expected + 1, `first second: ${perSecond[0]}`);
  assert.deepEqual(perSecond.slice(1), new Array(perSecond.length - 1).fill(expected));
}

test('144 Hz display with a 30 fps camera infers once per camera frame', (t) => {
  assertRate(simulate(t, { displayHz: 144, cameraFps: 30, cap: 0 }), 30);
});

test('a 60 FPS cap never forces extra inference on a 30 fps camera', (t) => {
  assertRate(simulate(t, { displayHz: 144, cameraFps: 30, cap: 60 }), 30);
});

test('a 30 FPS cap halves inference on a 60 fps camera at 144 Hz and 240 Hz', (t) => {
  assertRate(simulate(t, { displayHz: 144, cameraFps: 60, cap: 30 }), 30);
  assertRate(simulate(t, { displayHz: 240, cameraFps: 60, cap: 30 }), 30);
});

test('no cap follows the camera rate', (t) => {
  assertRate(simulate(t, { displayHz: 144, cameraFps: 60, cap: 0 }), 60);
  assertRate(simulate(t, { displayHz: 144, cameraFps: 60, cap: 60 }), 60);
});

test('without requestVideoFrameCallback, decoded frame counts gate inference', (t) => {
  assertRate(simulate(t, { displayHz: 144, cameraFps: 30, cap: 0, rvfc: false, quality: true }), 30);
  assertRate(simulate(t, { displayHz: 144, cameraFps: 60, cap: 30, rvfc: false, quality: true }), 30);
});

test('without frame signals, the playback clock still dedupes and the cap still applies', (t) => {
  assertRate(simulate(t, { displayHz: 144, cameraFps: 30, cap: 0, rvfc: false, clockPerFrame: true }), 30);
  assertRate(simulate(t, { displayHz: 144, cameraFps: 60, cap: 30, rvfc: false, clockPerFrame: true }), 30);
});

test('capped ticks reuse the last inference result unchanged', (t) => {
  useMockClock(t);
  const video = createMockVideo({ rvfc: true });
  const tracker = createTracker(video);
  const config = createDefaultTrackingConfig({ mode: 'webcam', faceTrackingFpsCap: 30 });
  presentFrame(video);
  const first = tracker.step(config);
  assert.equal(tracker.detectCalls, 1);
  const snapshot = { ...first.params };
  clockMs = 16;
  video.currentTime = 0.016;
  presentFrame(video);
  const capped = tracker.step(config);
  assert.equal(tracker.detectCalls, 1);
  assert.deepEqual({ ...capped.params }, snapshot);
  assert.equal(capped.telemetry.faceDetected, true);
  clockMs = 34;
  video.currentTime = 0.034;
  tracker.step(config);
  assert.equal(tracker.detectCalls, 2, 'the pending frame is inferred once the cap window opens');
});

test('stalled frame callbacks (background tab) fall back to the playback clock', (t) => {
  useMockClock(t);
  const video = createMockVideo({ rvfc: true });
  const tracker = createTracker(video);
  const config = createDefaultTrackingConfig({ mode: 'webcam' });
  presentFrame(video);
  tracker.step(config);
  assert.equal(tracker.detectCalls, 1);
  for (let ms = 20; ms <= 2000; ms += 20) {
    clockMs = ms;
    video.currentTime = ms / 1000;
    tracker.step(config);
  }
  assert.ok(tracker.detectCalls > 60, `expected background ticks to keep tracking, got ${tracker.detectCalls}`);
  const resumedAt = tracker.detectCalls;
  clockMs = 2010;
  video.currentTime = 2.01;
  presentFrame(video);
  tracker.step(config);
  clockMs = 2020;
  video.currentTime = 2.02;
  tracker.step(config);
  assert.equal(tracker.detectCalls, resumedAt + 1, 'fresh callbacks take over again');
});

test('stop() releases the frame callback and restart infers immediately', (t) => {
  useMockClock(t);
  const video = createMockVideo({ rvfc: true });
  const tracker = createTracker(video);
  const config = createDefaultTrackingConfig({ mode: 'webcam', faceTrackingFpsCap: 30 });
  presentFrame(video);
  tracker.step(config);
  tracker.stop();
  assert.equal(video.frameCallback, null);
  const restarted = createMockVideo({ rvfc: true });
  void tracker.attachVideo(restarted);
  tracker.running = true;
  clockMs = 5;
  tracker.step(config);
  assert.equal(tracker.detectCalls, 2);
  assert.equal(typeof restarted.frameCallback, 'function');
});

test('mergeTrackingConfig accepts only 30, 60, or 0 as the cap', () => {
  const base = createDefaultTrackingConfig();
  assert.equal(base.faceTrackingFpsCap, 0);
  assert.equal(mergeTrackingConfig(base, { faceTrackingFpsCap: 30 }).faceTrackingFpsCap, 30);
  assert.equal(mergeTrackingConfig(base, { faceTrackingFpsCap: 60 }).faceTrackingFpsCap, 60);
  for (const bad of [45, '30', -1, Number.NaN, null]) {
    assert.equal(mergeTrackingConfig({ ...base, faceTrackingFpsCap: 60 }, { faceTrackingFpsCap: bad }).faceTrackingFpsCap, 60);
  }
});
