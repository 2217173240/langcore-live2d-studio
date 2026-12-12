import { EXPRESSION_PRESETS, type ParamId, type ParamValues, type ExpressionPreset } from '../types/live2d.ts';
import type { PackLocale } from './types.ts';

// Each expression owns the same facial channels. Switching back to neutral releases every one.
const neutral = EXPRESSION_PRESETS[0].params;
type Extra = ExpressionPreset & { labels: Record<PackLocale, string> };
type Face = {
  eyes?: number; smile?: number; brow?: number; tilt?: number; arch?: number;
  jaw?: number; mouth?: number; blush?: number;
  accents?: Partial<ParamValues>;
};

function face(id: string, names: [string, string, string, string, string], spec: Face): Extra {
  const [nameZh, traditional, name, ja, ko] = names;
  const { eyes = 1, smile = 0, brow = 0, tilt = 0, arch = 0, jaw = 0, mouth = 0.25, blush = 0.22 } = spec;
  return {
    id, nameZh, name, description: name, accent: '#2976d2',
    labels: { 'zh-CN': nameZh, 'zh-TW': traditional, en: name, ja, ko },
    params: {
      ...neutral, ParamEyeLOpen: eyes, ParamEyeROpen: eyes, ParamEyeLSmile: smile, ParamEyeRSmile: smile,
      ParamBrowLY: brow, ParamBrowRY: brow, ParamBrowLAngle: tilt, ParamBrowRAngle: tilt,
      ParamBrowLForm: arch, ParamBrowRForm: arch, ParamMouthOpenY: jaw, ParamMouthForm: mouth, ParamCheek: blush,
      ...spec.accents,
    },
  };
}

export const EXTRA_EXPRESSIONS = [
  face('curious', ['疑惑','疑惑','Curious','疑問','궁금'], { eyes: 1.08, jaw: 0.3, mouth: 0.04,
    accents: { ParamBrowLY: 0.68, ParamBrowLAngle: 0.6, ParamEyeROpen: 0.76, ParamMouthFunnel: 0.4 } }),
  face('cross', ['生气','生氣','Angry','怒り','화남'], { eyes: 0.75, brow: -0.58, tilt: -0.9, arch: -0.62, mouth: -0.93, blush: 0.54 }),
  face('sad', ['难过','難過','Sad','悲しい','슬픔'], { eyes: 0.61, brow: 0.08, arch: -0.65, tilt: 0.86, mouth: -0.84, blush: 0.1 }),
  face('sulking', ['闹别扭','鬧彆扭','Sulking','すねる','삐침'], { eyes: 0.67, brow: -0.28, tilt: -0.59, jaw: 0.19, mouth: -0.54, blush: 0.7,
    accents: { ParamCheekPuff: 0.87, ParamMouthPucker: 0.91, ParamMouthX: -0.62 } }),
  face('thinking', ['思考','思考','Thinking','考え中','생각 중'], { eyes: 0.88, brow: 0.11, mouth: -0.12,
    accents: { ParamBrowRY: 0.56, ParamBrowRForm: 0.51, ParamMouthX: 0.68, ParamLipPress: 0.4 } }),
  face('relieved', ['安心','安心','Relieved','ほっとする','안도'], { eyes: 0.04, smile: 0.84, brow: 0.27, tilt: 0.25, mouth: 0.7, blush: 0.4 }),
  face('nervous', ['紧张','緊張','Nervous','緊張','긴장'], { eyes: 1.2, brow: 0.3, tilt: 0.7, jaw: 0.2, mouth: -0.14,
    accents: { ParamLowerBite: 0.95, ParamMouthX: 0.28 } }),
  face('skeptical', ['怀疑','懷疑','Skeptical','疑い','의심'], { eyes: 0.48, brow: -0.25, mouth: -0.26,
    accents: { ParamBrowRY: 0.77, ParamEyeROpen: 0.99, ParamMouthX: -0.76, ParamMouthSmileL: 0.7 } }),
  face('speechless', ['无语','無語','Speechless','あきれ','어이없음'], { eyes: 0.4, jaw: 0.22, mouth: -0.11, brow: 0.57, tilt: 0.05, blush: 0 }),
  face('welcome', ['欢迎','歡迎','Welcome','ようこそ','환영'], { eyes: 1.13, smile: 0.47, brow: 0.58, arch: 0.42, jaw: 0.44, mouth: 0.9, blush: 0.65 }),
  face('thankful', ['感谢','感謝','Thankful','ありがとう','감사'], { eyes: 0.15, smile: 0.99, brow: 0.21, jaw: 0.32, mouth: 0.96, blush: 0.92 }),
  face('sorry', ['抱歉','抱歉','Sorry','ごめんね','미안'], { eyes: 0, smile: 0.04, tilt: 0.89, brow: -0.18, mouth: -0.47, blush: 0.58 }),
  face('cheer', ['加油','加油','Cheering','応援','응원'], { eyes: 1.14, brow: -0.13, tilt: -0.76, jaw: 0.9, mouth: 0.49,
    accents: { ParamEyeStarry: 0.88, ParamCatEarGlow: 1.5 } }),
  face('laugh', ['大笑','大笑','Laughing','大笑い','웃음'], { eyes: 0, smile: 1, brow: 0.62, arch: 0.68, jaw: 1, mouth: 1, blush: 0.74 }),
  face('comfort', ['安慰','安慰','Comforting','なぐさめ','위로'], { eyes: 0.76, smile: 0.5, brow: 0.14, tilt: 0.69, mouth: 0.77, blush: 0.46 }),
  face('winkRight', ['右眼眨眼','右眼眨眼','Right wink','右ウインク','오른쪽 윙크'], { eyes: 1.07, smile: 0.45, mouth: 0.61, blush: 0.66,
    accents: { ParamEyeROpen: 0, ParamEyeRSmile: 1, ParamBrowLY: 0.49, ParamMouthSmileR: 1 } }),
  face('playful', ['调皮','調皮','Playful','いたずら','장난'], { eyes: 0.82, smile: 0.84, jaw: 0.43, mouth: 0.81, blush: 0.79,
    accents: { ParamTongueUp: 1, ParamMouthSmileL: 0.9, ParamBrowRForm: 0.54 } }),
  face('oops', ['哎呀','哎呀','Oops','おっと','앗'], { eyes: 1.24, brow: 0.9, arch: 0.45, jaw: 0.6, mouth: -0.38,
    accents: { ParamMouthFunnel: 0.93, ParamMouthX: -0.35, ParamCatEarGlow: 1.28 } }),
];

const full = [...EXPRESSION_PRESETS, ...EXTRA_EXPRESSIONS];
export const expressionsFor = (expressive?: boolean) => expressive ? full : EXPRESSION_PRESETS;
export const findExpression = (id: string, expressive = true) => expressionsFor(expressive).find(preset => preset.id === id);

export function expressionLabel(preset: ExpressionPreset, locale: PackLocale, names: Record<string,string>) {
  return names[preset.id] ?? (preset as Partial<Extra>).labels?.[locale] ?? preset.nameZh;
}

export const clampIntensity = (amount = 1) => Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 1;
export function expressionPose(preset: ExpressionPreset, amount = 1): Partial<ParamValues> {
  const strength = clampIntensity(amount);
  if (strength === 1) return { ...preset.params };
  const pose = { ...neutral };
  for (const key of Object.keys(pose) as ParamId[]) {
    const start = neutral[key]!;
    pose[key] = start + ((preset.params[key] ?? start) - start) * strength;
  }
  return pose;
}

/** Keep gaze, jaw opening and head motion live. A wink can close an eye but never force it open. */
export function applyTrackedPose(pose: ParamValues, input: Partial<ParamValues>, expressive: boolean) {
  if (!expressive) return Object.assign(pose, input);
  for (const key in input) {
    const id = key as ParamId;
    const value = input[id];
    if (value === undefined) continue;
    if (id === 'ParamEyeLOpen' || id === 'ParamEyeROpen') {
      pose[id] = Math.min(1.25, value * pose[id]);
    } else if (id.startsWith('ParamBrow') || id === 'ParamMouthForm' || id === 'ParamMouthX') {
      pose[id] = Math.max(-1, Math.min(1, value + pose[id] - (neutral[id] ?? 0)));
    } else if (id === 'ParamCheek' || id === 'ParamEyeLSmile' || id === 'ParamEyeRSmile' ||
               id === 'ParamMouthSmileL' || id === 'ParamMouthSmileR' || id === 'ParamCheekPuff') {
      pose[id] = Math.max(pose[id], value);
    } else pose[id] = value;
  }
  return pose;
}
