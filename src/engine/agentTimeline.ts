import type { ParamId } from '../types/live2d.ts';
import type { AgentEase, AgentKeyframe, AgentSemanticState } from '../types/agentDriver.ts';

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export function applyEase(t: number, ease: AgentEase = 'easeInOut'): number {
  const x = clamp01(t);
  switch (ease) {
    case 'linear':
      return x;
    case 'easeIn':
      return x * x * (3 - 2 * x) * x;
    case 'easeOut':
      return 1 - (1 - x) * (1 - x) * (1 - x);
    case 'easeInOut':
    default:
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }
}

interface ChannelPoint {
  t: number;
  value: number;
  ease: AgentEase;
}

export interface CompiledChannel {
  readonly paramId: ParamId;
  readonly points: readonly ChannelPoint[];
}

export interface CompiledAgentTimeline {
  readonly channels: readonly CompiledChannel[];
}

const EMPTY_COMPILED_TIMELINE: CompiledAgentTimeline = { channels: [] };

/**
 * Compiles raw keyframe entries once into sorted, per-channel timelines so hot
 * render loops can evaluate arbitrary timestamps without per-frame sorting or Map allocations.
 */
export function compileAgentKeyframes(
  keyframes: readonly AgentKeyframe[] | null | undefined
): CompiledAgentTimeline {
  if (!Array.isArray(keyframes) || !keyframes.length) return EMPTY_COMPILED_TIMELINE;

  const sorted = [...keyframes]
    .filter(
      (kf) =>
        Boolean(kf && typeof kf === 'object') &&
        Number.isFinite(kf.t) &&
        Boolean(kf.params && typeof kf.params === 'object')
    )
    .sort((a, b) => a.t - b.t);

  if (!sorted.length) return EMPTY_COMPILED_TIMELINE;

  const channelMap = new Map<ParamId, ChannelPoint[]>();
  for (const kf of sorted) {
    const ease: AgentEase = kf.ease ?? 'easeInOut';
    for (const [rawKey, rawVal] of Object.entries(kf.params)) {
      if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) continue;
      const key = rawKey as ParamId;
      let list = channelMap.get(key);
      if (!list) {
        list = [];
        channelMap.set(key, list);
      }
      const prev = list[list.length - 1];
      if (prev && Math.abs(prev.t - kf.t) < 1e-6) {
        prev.value = rawVal;
        prev.ease = ease;
      } else {
        list.push({ t: kf.t, value: rawVal, ease });
      }
    }
  }

  if (channelMap.size === 0) return EMPTY_COMPILED_TIMELINE;
  const channels: CompiledChannel[] = [];
  for (const [paramId, points] of channelMap.entries()) {
    channels.push({ paramId, points });
  }
  return { channels };
}

/**
 * Evaluates a precompiled keyframe timeline at time `tSec`.
 */
export function evaluateCompiledAgentKeyframes(
  compiled: CompiledAgentTimeline,
  tSec: number,
  out: Partial<Record<ParamId, number>> = {}
): Partial<Record<ParamId, number>> {
  const { channels } = compiled;
  if (!channels.length) return out;
  const t = Number.isFinite(tSec) ? Math.max(0, tSec) : 0;

  for (let c = 0; c < channels.length; c++) {
    const { paramId, points: pts } = channels[c];
    if (pts.length === 1 || t <= pts[0].t) {
      out[paramId] = pts[0].value;
      continue;
    }
    const last = pts[pts.length - 1];
    if (t >= last.t) {
      out[paramId] = last.value;
      continue;
    }

    let lo = 0;
    let hi = pts.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pts[mid].t <= t) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    const a = pts[lo];
    const b = pts[lo + 1];
    const span = Math.max(1e-6, b.t - a.t);
    const alpha = applyEase((t - a.t) / span, b.ease);
    out[paramId] = a.value + (b.value - a.value) * alpha;
  }

  return out;
}

/**
 * Computes the maximum keyframe timestamp in seconds (0 when empty).
 */
export function getKeyframesDurationSec(keyframes?: readonly AgentKeyframe[]): number {
  if (!Array.isArray(keyframes) || keyframes.length === 0) return 0;
  let maxT = 0;
  for (const kf of keyframes) {
    if (kf && typeof kf === 'object' && Number.isFinite(kf.t) && kf.t > maxT) {
      maxT = kf.t;
    }
  }
  return maxT;
}

/**
 * Generates subtle, organic procedural micro-motion for high-level semantic
 * agent states so the character feels alive between explicit speech clips.
 */
export function sampleSemanticStateMotion(
  state: AgentSemanticState,
  tSec: number,
  out: Partial<Record<ParamId, number>> = {}
): Partial<Record<ParamId, number>> {
  const t = Number.isFinite(tSec) ? tSec : 0;
  switch (state) {
    case 'idle':
      return out;
    case 'listening':
      out.ParamAngleX = Math.sin(t * 0.85) * 3.5;
      out.ParamAngleY = 2.5 + Math.sin(t * 1.1) * 2.2;
      out.ParamAngleZ = 3.2 + Math.sin(t * 0.65) * 1.8;
      out.ParamBodyAngleX = Math.sin(t * 0.85 - 0.25) * 1.8;
      out.ParamEyeBallX = Math.sin(t * 0.7) * 0.12;
      out.ParamEyeBallY = 0.08 + Math.sin(t * 0.9) * 0.06;
      return out;
    case 'thinking':
      out.ParamAngleX = -6.5 + Math.sin(t * 0.55) * 4.5;
      out.ParamAngleY = 5.0 + Math.sin(t * 0.75) * 2.5;
      out.ParamAngleZ = -7.5 + Math.cos(t * 0.6) * 2.8;
      out.ParamBodyAngleX = -2.5 + Math.sin(t * 0.55) * 1.8;
      out.ParamBodyAngleZ = -2.2 + Math.cos(t * 0.6) * 1.2;
      out.ParamEyeBallX = -0.35 + Math.sin(t * 0.45) * 0.22;
      out.ParamEyeBallY = 0.32 + Math.cos(t * 0.65) * 0.12;
      out.ParamBrowLY = 0.12;
      out.ParamBrowRY = -0.08;
      return out;
    case 'speaking':
      out.ParamAngleX = Math.sin(t * 1.55) * 5.2;
      out.ParamAngleY = Math.sin(t * 2.3) * 3.2;
      out.ParamAngleZ = Math.cos(t * 1.15) * 3.4;
      out.ParamBodyAngleX = Math.sin(t * 1.55 - 0.3) * 2.6;
      out.ParamBodyAngleZ = Math.cos(t * 1.15 - 0.25) * 1.8;
      out.ParamArmL = Math.sin(t * 1.8) * 0.12;
      out.ParamArmR = Math.sin(t * 1.8 + 0.7) * 0.12;
      return out;
    case 'working':
      out.ParamAngleX = 5.5 + Math.sin(t * 0.95) * 3.0;
      out.ParamAngleY = -6.5 + Math.sin(t * 2.4) * 1.8;
      out.ParamAngleZ = 2.5 + Math.cos(t * 0.8) * 1.6;
      out.ParamBodyAngleX = 2.2 + Math.sin(t * 0.95) * 1.2;
      out.ParamEyeBallX = 0.22 + Math.sin(t * 1.6) * 0.18;
      out.ParamEyeBallY = -0.28 + Math.sin(t * 1.1) * 0.08;
      return out;
    case 'error':
      out.ParamAngleX = Math.sin(t * 4.2) * 3.2;
      out.ParamAngleY = -3.5;
      out.ParamAngleZ = -6.5 + Math.sin(t * 2.1) * 1.5;
      out.ParamBrowLY = -0.25;
      out.ParamBrowRY = -0.25;
      out.ParamBrowLAngle = -0.35;
      out.ParamBrowRAngle = -0.35;
      out.ParamEyeBallY = -0.1;
      return out;
  }
}
