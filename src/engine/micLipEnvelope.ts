import {
  applyAudioLipSyncToParams,
  createAudioLipSyncFrame,
  type AudioLipSyncAnalyzer,
  type AudioLipSyncFrame,
  type AudioLipSyncSampleOptions,
} from 'banana-live2d-player/lipsync';
import type { ParamValues } from '../types/live2d.ts';

export interface MicLipEnvelopeState {
  readonly frameScratch: AudioLipSyncFrame;
  readonly optionsScratch: AudioLipSyncSampleOptions;
}

export function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo <= 0 && hi >= 0 ? 0 : lo;
  return v < lo ? lo : v > hi ? hi : v;
}

export function createMicLipEnvelopeState(): MicLipEnvelopeState {
  return { frameScratch: createAudioLipSyncFrame(), optionsScratch: {} };
}

/** The player owns the microphone envelope and clears it when the stream stops. */
export function stepMicLipSpeed(
  working: ParamValues,
  audio: AudioLipSyncAnalyzer,
  state: MicLipEnvelopeState,
  dtSec: number,
  smoothing: number,
  sensitivity: number,
  lipSpeed: number
): void {
  const opts = state.optionsScratch;
  opts.dtSec = clamp(dtSec, 0.001, 0.08);
  opts.smoothing = clamp(smoothing, 0.05, 0.85);
  opts.sensitivity = clamp(sensitivity, 0.35, 2);
  opts.lipSpeed = Number.isFinite(lipSpeed) ? clamp(lipSpeed, 0.3, 1.5) : 0.75;
  const lip = audio.getMouthStateInto(state.frameScratch, opts);
  lip.open = clamp(lip.open, 0, 1);
  lip.activity = clamp(lip.activity, 0, 1);
  lip.funnel = clamp(lip.funnel, 0, 1);
  lip.pucker = clamp(lip.pucker, 0, 1);
  lip.form = clamp(lip.form, -1, 1);
  applyAudioLipSyncToParams(working, lip);
}
