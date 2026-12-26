import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

// Use the packaged model and portrait so the browser never needs access to a camera.
export async function portraitLandmarks() {
  const assets = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
  const detector = await FaceLandmarker.createFromOptions(assets, {
    baseOptions: { modelAssetPath: '/mediapipe/face_landmarker.task', delegate: 'CPU' },
    runningMode: 'IMAGE',
    minFaceDetectionConfidence: 0.2,
    minFacePresenceConfidence: 0.2,
  });
  try {
    const portrait = new Image();
    portrait.src = '/model/avatar.png';
    await portrait.decode();
    const [landmarks] = detector.detect(portrait).faceLandmarks;
    if (!landmarks?.length) throw new Error('The bundled portrait yielded no face points');
    return landmarks;
  } finally {
    detector.close();
  }
}
