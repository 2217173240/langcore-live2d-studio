import { FaceLandmarker, FilesetResolver, type FaceLandmarkerResult } from '@mediapipe/tasks-vision';

export interface FaceInference {
  busy?: boolean;
  completed?: FaceLandmarkerResult;
  detectForVideo(video: HTMLVideoElement, now: number): FaceLandmarkerResult | void;
  close(): void;
}

async function loadModel(base: string, moduleWorker: boolean) {
  const files = await FilesetResolver.forVisionTasks(base + 'wasm', moduleWorker);
  const create = (delegate: 'GPU' | 'CPU') => FaceLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: base + 'face_landmarker.task', delegate },
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
    runningMode: 'VIDEO',
    numFaces: 1,
  });
  try {
    return await create('GPU');
  } catch (error) {
    console.warn('MediaPipe GPU initialization failed, switching to CPU.', error);
    return create('CPU');
  }
}

// This lazy module is also the worker entry. Both paths use the same local model and JS bundle.
if (typeof document === 'undefined' && typeof self !== 'undefined') {
  let model: FaceLandmarker;
  self.onmessage = ({ data }: MessageEvent<string | { frame: VideoFrame; time: number }>) => {
    if (typeof data === 'string') {
      void loadModel(data, true).then(task => {
        model = task;
        self.postMessage(null);
      }, error => self.postMessage(String(error)));
      return;
    }
    try {
      self.postMessage(model.detectForVideo(data.frame, data.time));
    } finally {
      data.frame.close();
    }
  };
}

export async function createFaceInference(onFailure: () => void): Promise<FaceInference> {
  const base = new URL('./mediapipe/', document.baseURI).href;
  if (typeof VideoFrame === 'undefined' || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return loadModel(base, false);
  }
  let worker: Worker | undefined;
  try {
    worker = new Worker(import.meta.url, { type: 'module', name: 'Face tracking' });
    const thread = worker;
    await new Promise<void>((resolve, reject) => {
      thread.onerror = event => {
        event.preventDefault();
        reject(event.error ?? new Error(event.message));
      };
      thread.onmessage = ({ data }) => data === null ? resolve() : reject(new Error(data));
      thread.postMessage(base);
    });
    let closed = false;
    const recover = (error: unknown) => {
      if (!worker || closed) return;
      console.warn('MediaPipe worker interrupted, resuming local inference.', error);
      worker.terminate();
      worker = undefined;
      detector.busy = true;
      void loadModel(base, false).then(local => {
        if (closed) return local.close();
        detector.detectForVideo = local.detectForVideo.bind(local);
        detector.close = () => local.close();
        detector.busy = false;
      }, cause => {
        if (closed) return;
        console.error('MediaPipe recovery failed.', cause);
        onFailure();
      });
    };
    const detector: FaceInference = {
      detectForVideo(video, time) {
        let frame: VideoFrame | undefined;
        try {
          frame = new VideoFrame(video);
          thread.postMessage({ frame, time }, [frame]);
          detector.busy = true;
        } catch (error) {
          if (!(error instanceof DOMException || error instanceof TypeError)) throw error;
          recover(error);
        } finally {
          frame?.close();
        }
      },
      close() {
        closed = true;
        thread.terminate();
      },
    };
    thread.onmessage = ({ data }) => {
      detector.completed = data;
      detector.busy = false;
    };
    thread.onmessageerror = recover;
    thread.onerror = event => {
      event.preventDefault();
      recover(event.error ?? new Error(event.message));
    };
    return detector;
  } catch (error) {
    worker?.terminate();
    console.warn('MediaPipe worker unavailable, using local inference.', error);
    return loadModel(base, false);
  }
}
