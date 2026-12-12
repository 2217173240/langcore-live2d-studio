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

type Pose = Partial<Record<ParamId, number>>;

/** Compile at clip start. Playback can seek or loop without rebuilding the sparse tracks. */
export function compileAgentKeyframes(keyframes: readonly AgentKeyframe[]) {
  const tracks = new Map<ParamId, ChannelPoint[]>();
  const sorted = keyframes.filter(k => Number.isFinite(k?.t) && k.params && typeof k.params === 'object')
    .sort((a, b) => a.t - b.t);
  for (const { t, params, ease = 'easeInOut' } of sorted) {
    for (const [id, value] of Object.entries(params) as [ParamId, number][]) {
      if (!Number.isFinite(value)) continue;
      const points = tracks.get(id);
      if (!points) {
        tracks.set(id, [{ t, value, ease }]);
        continue;
      }
      const last = points[points.length - 1];
      if (t - last.t < 1e-6) {
        last.value = value;
        last.ease = ease;
      } else points.push({ t, value, ease });
    }
  }

  const channels = Array.from(tracks, ([id, points]) => ({ id, points, index: 0 }));
  return (seconds: number, out: Pose = {}): Pose => {
    const t = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
    for (const track of channels) {
      const { id, points, index } = track;
      const last = points.length - 1;
      if (t <= points[0].t) out[id] = points[0].value;
      else if (t >= points[last].t) out[id] = points[last].value;
      else {
        // 多个连续渲染帧通常落在同一个关键帧区间。跳转或循环时重新定位。
        if (t <= points[index].t || t > points[index + 1].t) {
          let lo = 0, hi = last;
          while (hi - lo > 1) {
            const mid = (lo + hi) >>> 1;
            if (points[mid].t < t) lo = mid;
            else hi = mid;
          }
          track.index = lo;
        }
        const a = points[track.index], b = points[track.index + 1];
        const alpha = applyEase((t - a.t) / (b.t - a.t), b.ease);
        out[id] = a.value + (b.value - a.value) * alpha;
      }
    }
    return out;
  };
}

/** One-shot callers can edit their input between calls. */
export function evaluateAgentKeyframes(keyframes: readonly AgentKeyframe[], seconds: number): Pose {
  return compileAgentKeyframes(keyframes)(seconds);
}

export function getKeyframesDurationSec(keyframes?: readonly AgentKeyframe[]): number {
  let end = 0;
  for (const k of keyframes ?? []) if (Number.isFinite(k?.t) && k.t > end) end = k.t;
  return end;
}

/**
 * Generates subtle, organic procedural micro-motion for high-level semantic
 * agent states so the character feels alive between explicit speech clips.
 */
export function sampleSemanticStateMotion(
  state: AgentSemanticState,
  tSec: number
): Partial<Record<ParamId, number>> {
  const t = Number.isFinite(tSec) ? tSec : 0;
  switch (state) {
    case 'idle':
      return {};
    case 'listening':
      return {
        ParamAngleX: Math.sin(t * 0.85) * 3.5,
        ParamAngleY: 2.5 + Math.sin(t * 1.1) * 2.2,
        ParamAngleZ: 3.2 + Math.sin(t * 0.65) * 1.8,
        ParamBodyAngleX: Math.sin(t * 0.85 - 0.25) * 1.8,
        ParamEyeBallX: Math.sin(t * 0.7) * 0.12,
        ParamEyeBallY: 0.08 + Math.sin(t * 0.9) * 0.06,
      };
    case 'thinking':
      return {
        ParamAngleX: -6.5 + Math.sin(t * 0.55) * 4.5,
        ParamAngleY: 5.0 + Math.sin(t * 0.75) * 2.5,
        ParamAngleZ: -7.5 + Math.cos(t * 0.6) * 2.8,
        ParamBodyAngleX: -2.5 + Math.sin(t * 0.55) * 1.8,
        ParamBodyAngleZ: -2.2 + Math.cos(t * 0.6) * 1.2,
        ParamEyeBallX: -0.35 + Math.sin(t * 0.45) * 0.22,
        ParamEyeBallY: 0.32 + Math.cos(t * 0.65) * 0.12,
        ParamBrowLY: 0.12,
        ParamBrowRY: -0.08,
      };
    case 'speaking':
      return {
        ParamAngleX: Math.sin(t * 1.55) * 5.2,
        ParamAngleY: Math.sin(t * 2.3) * 3.2,
        ParamAngleZ: Math.cos(t * 1.15) * 3.4,
        ParamBodyAngleX: Math.sin(t * 1.55 - 0.3) * 2.6,
        ParamBodyAngleZ: Math.cos(t * 1.15 - 0.25) * 1.8,
        ParamArmL: Math.sin(t * 1.8) * 0.12,
        ParamArmR: Math.sin(t * 1.8 + 0.7) * 0.12,
      };
    case 'working':
      return {
        ParamAngleX: 5.5 + Math.sin(t * 0.95) * 3.0,
        ParamAngleY: -6.5 + Math.sin(t * 2.4) * 1.8,
        ParamAngleZ: 2.5 + Math.cos(t * 0.8) * 1.6,
        ParamBodyAngleX: 2.2 + Math.sin(t * 0.95) * 1.2,
        ParamEyeBallX: 0.22 + Math.sin(t * 1.6) * 0.18,
        ParamEyeBallY: -0.28 + Math.sin(t * 1.1) * 0.08,
      };
    case 'error':
      return {
        ParamAngleX: Math.sin(t * 4.2) * 3.2,
        ParamAngleY: -3.5,
        ParamAngleZ: -6.5 + Math.sin(t * 2.1) * 1.5,
        ParamBrowLY: -0.25,
        ParamBrowRY: -0.25,
        ParamBrowLAngle: -0.35,
        ParamBrowRAngle: -0.35,
        ParamEyeBallY: -0.1,
      };
  }
}
