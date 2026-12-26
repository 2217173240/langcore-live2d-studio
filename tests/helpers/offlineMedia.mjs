import { WebcamFaceTracker } from 'banana-live2d-player/tracking';
export { AudioLipSyncAnalyzer } from 'banana-live2d-player/lipsync';

// Use a browser-owned MediaStream without asking for camera permission. The player has no
// public stream constructor, so only the capture source is supplied here.
export function canvasCamera() {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 480;
  const ctx = canvas.getContext('2d');
  const timer = setInterval(() => ctx.fillRect(0, 0, canvas.width, canvas.height), 30);
  const stream = canvas.captureStream(60);
  const tracker = new WebcamFaceTracker();
  tracker.stream = stream;
  return {
    stream, tracker,
    dispose() {
      clearInterval(timer);
      tracker.dispose();
    },
  };
}
