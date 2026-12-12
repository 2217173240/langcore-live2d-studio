import { PARAM_DEFINITIONS, type ParamId, type ParamValues } from '../types/live2d.ts';
import { applyEase, compileAgentKeyframes } from '../engine/agentTimeline.ts';
import type { AgentKeyframe } from '../types/agentDriver.ts';
import type { PackLocale } from './types.ts';

// Sparse curves let eyes lead a head turn and let shoulders settle last.
// Endpoints affect only the authored channels, leaving speech and blinking live.
type Tracks = Partial<Record<ParamId, [seconds: number, value: number][]>>;
function gesture(id: string, names: [string, string, string, string, string], duration: number, tracks: Tracks) {
  const [nameZh, traditional, name, ja, ko] = names;
  const labels: Record<PackLocale, string> = { 'zh-CN': nameZh, 'zh-TW': traditional, en: name, ja, ko };
  const keys = new Map<number, AgentKeyframe['params']>();
  for (const channel of Object.keys(tracks) as ParamId[]) {
    for (const [t, value] of [[0, 0], ...tracks[channel]!, [duration, 0]]) {
      if (!keys.has(t)) keys.set(t, {});
      keys.get(t)![channel] = value;
    }
  }
  const frames = Array.from(keys, ([t, params]) => ({ t, params })).sort((a, b) => a.t - b.t);
  return { id, nameZh, name, labels, frames, duration };
}

export const GESTURES = [
  gesture('nod', ['点头','點頭','Nod','うなずく','끄덕이기'], 1.15, {
    ParamAngleY: [[0.16, 4], [0.42, -17], [0.7, 3]],
    ParamBodyAngleY: [[0.22, 1], [0.51, -3.6], [0.81, 0.9]],
    ParamEyeBallY: [[0.31, -0.16], [0.56, 0.12], [0.85, 0]],
  }),
  gesture('agree', ['连连点头','連連點頭','Double nod','相づち','연속 끄덕임'], 1.52, {
    ParamAngleY: [[0.12, 3], [0.35, -14], [0.58, 3], [0.84, -12], [1.12, 2]],
    ParamAngleZ: [[0.38, -2.8], [0.91, 3.2]],
    ParamBodyAngleY: [[0.43, -3.5], [0.65, 1], [0.93, -3], [1.18, 0.5]],
  }),
  gesture('shake', ['摇头','搖頭','Shake head','首を振る','고개 젓기'], 1.82, {
    ParamAngleX: [[0.28, -16], [0.67, 19], [1.04, -14], [1.38, 5]],
    ParamAngleZ: [[0.34, 3], [0.76, -4], [1.12, 2]],
    ParamBodyAngleX: [[0.38, -3], [0.81, 4], [1.19, -2]],
    ParamEyeBallX: [[0.22, 0.18], [0.61, -0.22], [0.98, 0.12]],
  }),
  gesture('greet', ['打招呼','打招呼','Greet','ごあいさつ','인사'], 2.05, {
    ParamAngleZ: [[0.46, 11], [1.12, 8], [1.64, -1.8]],
    ParamBodyAngleZ: [[0.57, 5], [1.36, 3], [1.75, -0.6]],
    ParamArmL: [[0.28, 0.74], [0.61, 0.22], [0.91, 0.84], [1.19, 0.35], [1.42, 0.6]],
    ParamArmR: [[0.53, -0.21], [1.54, -0.1]],
  }),
  gesture('bow', ['鞠躬致谢','鞠躬致謝','Bow','お辞儀','감사 인사'], 2.35, {
    ParamEyeBallY: [[0.28, -0.54], [1.03, -0.47], [1.56, 0.1]],
    ParamAngleY: [[0.13, 2], [0.68, -26], [1.16, -25], [1.91, 3]],
    ParamBodyAngleY: [[0.83, -9], [1.18, -8.8], [2, 0.6]],
    ParamArmL: [[0.7, -0.25], [1.32, -0.21]], ParamArmR: [[0.75, -0.25], [1.4, -0.21]],
  }),
  gesture('listen', ['侧耳听','側耳聽','Listen','耳を傾ける','귀 기울이기'], 2.5, {
    ParamEyeBallX: [[0.19, 0.48], [0.68, 0.2], [1.73, 0.26], [2.08, 0]],
    ParamAngleX: [[0.45, 12], [1.69, 11]], ParamAngleZ: [[0.57, -17], [1.61, -15]],
    ParamBodyAngleX: [[0.62, 4], [1.79, 3.5]], ParamBodyAngleZ: [[0.73, -5], [1.75, -4]],
  }),
  gesture('ponder', ['抬头思索','抬頭思索','Ponder','考え込む','생각하기'], 2.78, {
    ParamEyeBallX: [[0.18, -0.58], [1.13, -0.45], [1.47, -0.67], [2.13, 0.1]],
    ParamEyeBallY: [[0.15, 0.66], [1.78, 0.48], [2.18, -0.12]],
    ParamAngleX: [[0.6, -14], [1.7, -11]], ParamAngleY: [[0.69, 15], [1.73, 12], [2.43, -3]],
    ParamAngleZ: [[0.62, 8.5], [1.96, 6.5]], ParamBodyAngleX: [[0.75, -4], [1.85, -3]],
  }),
  gesture('lookAround', ['左右张望','左右張望','Look around','見回す','두리번보기'], 3.05, {
    ParamEyeBallX: [[0.2, -0.8], [0.9, -0.34], [1.28, 0.9], [1.92, 0.38], [2.54, -0.2]],
    ParamAngleX: [[0.65, -25], [1, -24], [1.83, 27], [2.21, 25], [2.83, -2]],
    ParamBodyAngleX: [[0.86, -8], [1.11, -7.5], [1.99, 9], [2.29, 8]],
    ParamAngleY: [[0.69, -4], [1.88, 5]],
  }),
  gesture('startle', ['吓一跳','嚇一跳','Startled','びっくり','깜짝 놀람'], 1.42, {
    ParamAngleY: [[0.22, 18], [0.5, -5], [0.86, 2]],
    ParamAngleZ: [[0.28, -9], [0.69, 2.5]], ParamBodyAngleY: [[0.32, 6], [0.64, -1.5]],
    ParamArmL: [[0.3, 0.73], [0.57, 0.29]], ParamArmR: [[0.33, 0.67], [0.65, 0.23]],
  }),
  gesture('sway', ['轻快摇摆','輕快搖擺','Sway','ゆらゆら','살랑살랑'], 3.15, {
    ParamAngleZ: [[0.46, -15], [1.24, 16], [2.02, -13], [2.74, 4]],
    ParamBodyAngleZ: [[0.56, -7], [1.34, 7], [2.12, -6], [2.82, 1.5]],
    ParamArmL: [[0.69, 0.46], [1.47, -0.24], [2.26, 0.38]],
    ParamArmR: [[0.64, -0.25], [1.42, 0.48], [2.22, -0.16]],
  }),
  gesture('rally', ['打气','打氣','Cheer on','応援する','응원하기'], 2.28, {
    ParamAngleY: [[0.25, -8], [0.59, 12], [0.99, -6], [1.38, 10], [1.94, -2]],
    ParamArmL: [[0.24, -0.21], [0.54, 0.85], [1.02, 0], [1.36, 0.92], [1.9, -0.04]],
    ParamArmR: [[0.2, -0.22], [0.61, 0.75], [1, 0], [1.45, 0.82], [1.95, -0.04]],
    ParamBodyAngleY: [[0.31, -2.8], [0.73, 4], [1.11, -2], [1.57, 3.4]],
  }),
  gesture('relax', ['舒展','舒展','Stretch','ひと伸び','기지개'], 3.72, {
    ParamAngleY: [[0.52, -6], [1.46, 16], [2.28, 15], [3.11, -5]],
    ParamBodyAngleY: [[0.63, -2], [1.55, 7.8], [2.38, 7.6], [3.24, -1.4]],
    ParamArmL: [[0.54, -0.14], [1.52, 0.81], [2.36, 0.74], [3.32, -0.08]],
    ParamArmR: [[0.61, -0.11], [1.63, 0.87], [2.29, 0.82], [3.42, -0.09]],
  }),
];
export type Gesture = typeof GESTURES[number];

type Pose = AgentKeyframe['params'];
const releaseTime = 0.18;
const channels = PARAM_DEFINITIONS.filter(({ id }) => GESTURES.some(g => id in g.frames[0].params));

/** Add a short gesture to the live pose. Interruptions crossfade only the previous offset. */
export class GesturePlayer {
  private clip?: { sample: ReturnType<typeof compileAgentKeyframes>; duration: number };
  private elapsed = 0;
  private offset: Pose = {};
  private sampled: Pose = {};
  private previous?: Pose;

  play(id: string) {
    const gesture = GESTURES.find(item => item.id === id);
    if (id && !gesture) return;
    this.previous = this.clip || this.previous ? this.offset : undefined;
    this.offset = {};
    this.sampled = {};
    this.elapsed = 0;
    this.clip = gesture ? { sample: compileAgentKeyframes(gesture.frames), duration: gesture.duration } : undefined;
  }

  step(pose: ParamValues, dt: number, enabled: boolean) {
    if (!this.clip && !this.previous) return;
    this.elapsed += dt;
    if (!enabled || this.elapsed >= (this.clip?.duration ?? releaseTime)) {
      this.clip = this.previous = undefined;
      return;
    }
    this.clip?.sample(this.elapsed, this.sampled);
    const mix = applyEase(this.elapsed / releaseTime);
    for (const { id, min, max } of channels) {
      const next = this.sampled[id] ?? 0, start = this.previous?.[id] ?? 0;
      const delta = this.offset[id] = this.previous ? start + (next - start) * mix : next;
      if (delta) pose[id] = Math.max(min, Math.min(max, pose[id] + delta));
    }
    if (mix === 1) this.previous = undefined;
  }
}
