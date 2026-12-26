import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cameraErrorKey,
  hasLiveVideoTrack,
  inspectForegroundWebcamState,
  resolveStartupWebcamCommit,
  resolveWebcamVideoTarget,
  shouldEscalateAttachError,
} from '../src/hooks/webcamRecovery.ts';
import { resolvePetCameraEndedState } from '../src/bridge/petPlayback.ts';

test('camera failures offer the recovery action for the failed device operation', () => {
  for (const [name, key] of [
    ['NotAllowedError', 'cameraPermission'],
    ['SecurityError', 'cameraPermission'],
    ['NotFoundError', 'cameraMissing'],
    ['OverconstrainedError', 'cameraMissing'],
    ['NotReadableError', 'cameraInterrupted'],
    ['AbortError', 'cameraInterrupted'],
  ]) {
    assert.equal(cameraErrorKey(new DOMException('', name)), key, name);
  }
});

function makeStream(tracks) {
  return {
    getVideoTracks: () => tracks,
  };
}

function makeVideo(overrides = {}) {
  return {
    srcObject: makeStream([{ readyState: 'live', muted: false }]),
    paused: false,
    ended: false,
    play: async () => undefined,
    ...overrides,
  };
}

test('hasLiveVideoTrack handles live, muted-but-live, ended, mixed, and invalid streams', () => {
  assert.equal(hasLiveVideoTrack(null), false);
  assert.equal(hasLiveVideoTrack(undefined), false);
  assert.equal(hasLiveVideoTrack('not-a-stream'), false);
  assert.equal(hasLiveVideoTrack({}), false);
  assert.equal(hasLiveVideoTrack({ getVideoTracks: () => null }), false);
  assert.equal(hasLiveVideoTrack(makeStream([])), false);

  assert.equal(hasLiveVideoTrack(makeStream([{ readyState: 'live', muted: false }])), true);
  // Muted tracks (hardware shutter / OS interruption) stay live and can unmute without restart.
  assert.equal(hasLiveVideoTrack(makeStream([{ readyState: 'live', muted: true }])), true);
  assert.equal(
    hasLiveVideoTrack(
      makeStream([
        { readyState: 'ended', muted: false },
        { readyState: 'live', muted: false },
      ])
    ),
    true
  );
  assert.equal(
    hasLiveVideoTrack(
      makeStream([
        { readyState: 'ended', muted: false },
        { readyState: 'ended', muted: true },
      ])
    ),
    false
  );
});

test('inspectForegroundWebcamState detects dead, detached, paused, and healthy streams', () => {
  const liveVideo = makeVideo();
  const mutedLiveVideo = makeVideo({
    srcObject: makeStream([{ readyState: 'live', muted: true }]),
    paused: false,
  });
  const mutedPausedVideo = makeVideo({
    srcObject: makeStream([{ readyState: 'live', muted: true }]),
    paused: true,
  });
  const pausedLiveVideo = makeVideo({ paused: true });
  const endedTrackVideo = makeVideo({
    srcObject: makeStream([{ readyState: 'ended', muted: false }]),
    paused: true,
  });
  const nullStreamVideo = makeVideo({ srcObject: null, paused: false });
  const endedElementVideo = makeVideo({ ended: true });

  // Healthy foreground live track -> ok
  assert.equal(
    inspectForegroundWebcamState({ running: true, starting: false, hidden: false, video: liveVideo }),
    'ok'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: mutedLiveVideo,
    }),
    'ok'
  );

  // Paused live track (including muted-but-live) -> resume-video
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: pausedLiveVideo,
    }),
    'resume-video'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: mutedPausedVideo,
    }),
    'resume-video'
  );

  // All tracks ended, null stream, or video.ended -> track-ended
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: endedTrackVideo,
    }),
    'track-ended'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: nullStreamVideo,
    }),
    'track-ended'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: endedElementVideo,
    }),
    'track-ended'
  );

  // Idle, starting, hidden, unmounted video, or unattached swap target guards -> ok
  assert.equal(
    inspectForegroundWebcamState({
      running: false,
      starting: false,
      hidden: false,
      video: endedTrackVideo,
    }),
    'ok'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: true,
      hidden: false,
      video: nullStreamVideo,
    }),
    'ok'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: true,
      video: endedTrackVideo,
    }),
    'ok'
  );
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: null,
    }),
    'ok'
  );
  // Video element swap (PiP open/close or mobile/HoloCard remount) has srcObject === null before attachVideo runs.
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: nullStreamVideo,
      attached: false,
    }),
    'ok'
  );
  // Already-attached element whose srcObject was silently detached IS caught as track-ended.
  assert.equal(
    inspectForegroundWebcamState({
      running: true,
      starting: false,
      hidden: false,
      video: nullStreamVideo,
      attached: true,
    }),
    'track-ended'
  );
});

test('PetApp foreground dead-track recovery transitions cleanly to restartable cursor state', () => {
  const deadVideo = makeVideo({
    srcObject: makeStream([{ readyState: 'ended' }]),
  });
  const fgState = inspectForegroundWebcamState({
    running: true,
    starting: false,
    hidden: false,
    video: deadVideo,
  });
  assert.equal(fgState, 'track-ended');

  const recovered = resolvePetCameraEndedState('webcam', 'Camera interrupted');
  assert.deepEqual(recovered, {
    webcamActive: false,
    trackingMode: 'cursor',
    error: 'Camera interrupted',
  });

  // Non-webcam modes (e.g. demo) are preserved when a backgrounded webcam dies
  const demoRecovered = resolvePetCameraEndedState('demo', 'Camera interrupted');
  assert.deepEqual(demoRecovered, {
    webcamActive: false,
    trackingMode: 'demo',
    error: 'Camera interrupted',
  });
});

test('shouldEscalateAttachError ignores stale targets, intentional stops, and live swap play rejections', () => {
  const liveVideo = makeVideo();
  const endedVideo = makeVideo({
    srcObject: makeStream([{ readyState: 'ended' }]),
  });
  const nullStreamVideo = makeVideo({ srcObject: null });

  // Stale target from an earlier layout swap -> never tear down active camera
  assert.equal(
    shouldEscalateAttachError({
      matchesCurrentTarget: false,
      running: true,
      starting: false,
      video: endedVideo,
    }),
    false
  );

  // Intentional stopWebcam() cleared both running and starting -> no spurious error
  assert.equal(
    shouldEscalateAttachError({
      matchesCurrentTarget: true,
      running: false,
      starting: false,
      video: nullStreamVideo,
    }),
    false
  );

  // Transient video.play() rejection during swap on a live stream -> keep stream alive
  assert.equal(
    shouldEscalateAttachError({
      matchesCurrentTarget: true,
      running: true,
      starting: false,
      video: liveVideo,
    }),
    false
  );

  // Track actually died or detached while active/starting -> escalate error
  assert.equal(
    shouldEscalateAttachError({
      matchesCurrentTarget: true,
      running: true,
      starting: false,
      video: endedVideo,
    }),
    true
  );
  assert.equal(
    shouldEscalateAttachError({
      matchesCurrentTarget: true,
      running: false,
      starting: true,
      video: nullStreamVideo,
    }),
    true
  );
});

test('resolveStartupWebcamCommit preserves live stream across mid-startup PiP/layout swaps', () => {
  const liveMain = makeVideo();
  const livePip = makeVideo();
  const unattachedPip = makeVideo({ srcObject: null });
  const deadMain = makeVideo({ srcObject: makeStream([{ readyState: 'ended' }]) });
  const deadPip = makeVideo({ srcObject: makeStream([{ readyState: 'ended' }]) });

  // Normal startup with live track -> ok and attaches immediately
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: liveMain, currentTarget: liveMain }),
    { ok: true, attachedTarget: liveMain }
  );

  // Normal startup whose track died while awaiting -> fail
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: deadMain, currentTarget: deadMain }),
    { ok: false, attachedTarget: null }
  );

  // PiP toggled mid-startup before passive attachVideo ran -> keep stream alive, defer attachedTarget
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: liveMain, currentTarget: unattachedPip }),
    { ok: true, attachedTarget: null }
  );

  // Target transiently null during swap while original video is live -> keep stream alive
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: liveMain, currentTarget: null }),
    { ok: true, attachedTarget: null }
  );

  // PiP toggled mid-startup and already attached with a live track -> ok and attaches PiP target
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: unattachedPip, currentTarget: livePip }),
    { ok: true, attachedTarget: livePip }
  );

  // Both original and swap target are dead -> fail
  assert.deepEqual(
    resolveStartupWebcamCommit({ startedVideo: deadMain, currentTarget: deadPip }),
    { ok: false, attachedTarget: null }
  );

  // Rapid PiP open -> attach moved live stream to pip (clearing startedVideo.srcObject) -> PiP close
  // (so currentTarget === startedVideo): keeps session alive with attachedTarget: null so attachVideo re-attaches.
  const detachedMain = makeVideo({ srcObject: null });
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: detachedMain,
      currentTarget: detachedMain,
      previouslyAttached: livePip,
    }),
    { ok: true, attachedTarget: null }
  );

  // If previouslyAttached also lacks a live track, fail cleanly.
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: detachedMain,
      currentTarget: detachedMain,
      previouslyAttached: deadPip,
    }),
    { ok: false, attachedTarget: null }
  );
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: deadMain,
      currentTarget: deadMain,
      previouslyAttached: deadPip,
    }),
    { ok: false, attachedTarget: null }
  );

  // Mid-attach race: attachVideo synchronously moved srcObject onto pendingAttachTarget (e.g. main2/pip)
  // while play()/landmarker is still pending, so attachedVideoRef (previouslyAttached) is still null.
  // Swapping currentTarget before attachVideo resolves keeps the live stream alive for re-attach.
  const liveSecondary = makeVideo();
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: detachedMain,
      currentTarget: unattachedPip,
      previouslyAttached: null,
      pendingAttachTarget: liveSecondary,
    }),
    { ok: true, attachedTarget: null }
  );
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: detachedMain,
      currentTarget: detachedMain,
      previouslyAttached: null,
      pendingAttachTarget: livePip,
    }),
    { ok: true, attachedTarget: null }
  );
  // If pendingAttachTarget also lacks a live track, fail cleanly.
  assert.deepEqual(
    resolveStartupWebcamCommit({
      startedVideo: detachedMain,
      currentTarget: unattachedPip,
      previouslyAttached: null,
      pendingAttachTarget: deadPip,
    }),
    { ok: false, attachedTarget: null }
  );
});

test('the main video remains the target until the lazy Mini Stage video mounts', () => {
  const mainVideo = makeVideo();
  const pipVideo = makeVideo({ srcObject: null });

  // Closed Mini Stage always targets mainVideo.
  assert.equal(
    resolveWebcamVideoTarget({ miniStageOpen: false, pipVideo, mainVideo }),
    mainVideo
  );
  // First Mini Stage open while React.lazy Suspense fallback is mounted (pipVideo === null) falls back to mainVideo.
  assert.equal(
    resolveWebcamVideoTarget({ miniStageOpen: true, pipVideo: null, mainVideo }),
    mainVideo
  );
  // Once LazyMiniStagePipView resolves and mounts <video>, target switches to pipVideo.
  assert.equal(
    resolveWebcamVideoTarget({ miniStageOpen: true, pipVideo, mainVideo }),
    pipVideo
  );
  // Both missing -> null.
  assert.equal(
    resolveWebcamVideoTarget({ miniStageOpen: true, pipVideo: null, mainVideo: null }),
    null
  );
});
