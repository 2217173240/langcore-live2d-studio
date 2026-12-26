import {
  DEFAULT_FACE_TRACKING_CONFIG,
  createDefaultTrackingConfig,
  type FaceTrackingConfig,
} from '../types/live2d.ts';

export const TRACKING_CONFIG_STORAGE_KEY = 'live2d-studio-tracking-config';

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

// privacyMode must never be listed here: turning it off lasts for one tracking session only (#99).
function pickSavedSettings(config: Partial<FaceTrackingConfig>) {
  const { smoothing, headSensitivity, eyeSensitivity, mouthSensitivity, micLipSpeed, mirror, webcamFpsLimit } = config;
  return { smoothing, headSensitivity, eyeSensitivity, mouthSensitivity, micLipSpeed, mirror, webcamFpsLimit };
}

/** Default values behind the sliders of the Sensitivity section. */
export const TRACKING_SLIDER_DEFAULTS: Partial<FaceTrackingConfig> = {
  smoothing: DEFAULT_FACE_TRACKING_CONFIG.smoothing,
  headSensitivity: DEFAULT_FACE_TRACKING_CONFIG.headSensitivity,
  eyeSensitivity: DEFAULT_FACE_TRACKING_CONFIG.eyeSensitivity,
  mouthSensitivity: DEFAULT_FACE_TRACKING_CONFIG.mouthSensitivity,
  micLipSpeed: DEFAULT_FACE_TRACKING_CONFIG.micLipSpeed,
};

export function loadTrackingConfig(): FaceTrackingConfig {
  let saved: Partial<FaceTrackingConfig> | null = null;
  try {
    saved = JSON.parse(window.localStorage.getItem(TRACKING_CONFIG_STORAGE_KEY) ?? 'null');
  } catch {
    // Blocked storage or damaged JSON: start from the defaults
  }
  // The merge drops values of the wrong type. It does not limit gains and smoothing to the slider ranges.
  const config = createDefaultTrackingConfig(pickSavedSettings(saved ?? {}));
  return {
    ...config,
    smoothing: clamp(config.smoothing, 0.05, 0.85),
    headSensitivity: clamp(config.headSensitivity, 0.5, 2),
    eyeSensitivity: clamp(config.eyeSensitivity, 0.5, 2),
    mouthSensitivity: clamp(config.mouthSensitivity, 0.5, 2),
  };
}

export function saveTrackingConfig(config: FaceTrackingConfig): void {
  try {
    window.localStorage.setItem(TRACKING_CONFIG_STORAGE_KEY, JSON.stringify(pickSavedSettings(config)));
  } catch {
    // ignore storage errors
  }
}
