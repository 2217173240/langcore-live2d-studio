import { PARAM_DEFINITIONS, type ParamId } from 'banana-live2d-player';
import type { ArbitrationPolicy, MotionProducer, PosePatch } from '../types/agentDriver.ts';

const mouth = new Set<ParamId>([
  'ParamMouthOpenY', 'ParamMouthForm', 'ParamMouthFunnel', 'ParamMouthPucker',
  'ParamMouthTongueOut', 'ParamMouthPress', 'ParamMouthShrug', 'ParamMouthUpperUp',
  'ParamMouthLowerDown',
]);
const priority = { pose: 1, viseme: 1, finite: 2, pcm: 2, studioTts: 3, petSpeech: 3 };

export type PoseCandidate = {
  source: keyof typeof priority;
  /** Caller-owned sparse buffer. A producer replaces its contents each sample. */
  values: PosePatch;
  producer?: MotionProducer;
  timeSec?: number;
  active?: boolean;
  /** Required for audio and valid speech-only Pet frames. */
  authorized?: boolean;
  /** All timestamps use the caller's monotonic clock. */
  expiresAt?: number;
  receivedAt?: number;
  ttlMs?: number;
};

export type ArbitrationInput = {
  base: PosePatch;
  /** Later candidates win ties. Only pose layers may write outside the mouth. */
  candidates: readonly PoseCandidate[];
  now: number;
  policy?: ArbitrationPolicy;
};

export type ArbitrationOutput = {
  params: PosePatch;
  allowAutoBlink: boolean;
};

export function sampleMotionProducer(producer: MotionProducer, timeSec: number, out: PosePatch): void {
  for (const key in out) delete out[key as ParamId];
  producer(timeSec, out);
}

/** The output, base and each producer's scratch buffer must be distinct. */
export function arbitrateParams(input: ArbitrationInput, out: ArbitrationOutput): ArbitrationOutput {
  const { now, base, candidates, policy } = input;
  const params = out.params;
  for (const key in params) delete params[key as ParamId];
  for (let i = 0; i < PARAM_DEFINITIONS.length; i++) {
    const id = PARAM_DEFINITIONS[i].id;
    if (base[id] !== undefined) params[id] = base[id];
  }
  out.allowAutoBlink = true;
  let winner: PoseCandidate | undefined;
  for (let i = 0; i < candidates.length; i++) {
    const layer = candidates[i];
    const { source, values, producer, ttlMs, receivedAt, expiresAt } = layer;
    if (layer.active === false || (expiresAt !== undefined && !(now < expiresAt))) continue;
    if (ttlMs !== undefined && (receivedAt === undefined || !Number.isFinite(ttlMs) ||
      !(now >= receivedAt && now - receivedAt < ttlMs))) continue;
    if ((source === 'pcm' || source === 'finite' || source === 'petSpeech') && !layer.authorized) continue;
    if (producer) sampleMotionProducer(producer, layer.timeSec ?? now / 1000, values);
    for (let j = 0; j < PARAM_DEFINITIONS.length; j++) {
      const { id, min, max, readOnlyPhysics } = PARAM_DEFINITIONS[j];
      const value = values[id];
      if (readOnlyPhysics || value === undefined || !Number.isFinite(value)) continue;
      if (mouth.has(id)) {
        if (!winner || priority[source] >= priority[winner.source]) winner = layer;
      } else if (source === 'pose' && !policy?.protectedParams?.has(id)) {
        params[id] = Math.max(min, Math.min(max, value));
        if (id === 'ParamEyeLOpen' || id === 'ParamEyeROpen') out.allowAutoBlink = false;
      }
    }
  }
  if (winner) {
    for (let i = 0; i < PARAM_DEFINITIONS.length; i++) {
      const { id, min, max } = PARAM_DEFINITIONS[i];
      if (!mouth.has(id)) continue;
      // Never combine fine articulation from a lower-priority speaker.
      const value = winner.values[id];
      params[id] = value !== undefined && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : 0;
    }
  }
  return out;
}
