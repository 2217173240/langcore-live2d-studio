import { EXPRESSION_PRESETS, type ExpressionPreset } from '../types/live2d.ts';
import type { CharacterPack, PackLocale } from './types.ts';

/**
 * Single Source of Truth gateway for resolving built-in + pack-declared expression presets.
 *
 * All Studio UI panels, hotkeys, OBS sync, Agent Driver, Plugin Sandbox, and Cubism export
 * must route through this module instead of importing `EXPRESSION_PRESETS` directly.
 */
export function listExpressionPresets(
  pack?: Pick<CharacterPack, 'expressions'> | null
): readonly ExpressionPreset[] {
  const extra = pack?.expressions;
  if (!extra || extra.length === 0) {
    return EXPRESSION_PRESETS;
  }
  const merged: ExpressionPreset[] = [...EXPRESSION_PRESETS];
  const indexById = new Map<string, number>();
  for (let i = 0; i < merged.length; i++) {
    indexById.set(merged[i].id, i);
  }
  for (const expr of extra) {
    const existingIndex = indexById.get(expr.id);
    if (existingIndex !== undefined) {
      merged[existingIndex] = expr;
    } else {
      indexById.set(expr.id, merged.length);
      merged.push(expr);
    }
  }
  return merged;
}

export function resolveExpressionPreset(
  id: string,
  pack?: Pick<CharacterPack, 'expressions'> | null
): ExpressionPreset | undefined {
  const packHit = pack?.expressions?.find((e) => e.id === id);
  if (packHit) return packHit;
  return EXPRESSION_PRESETS.find((e) => e.id === id);
}

export function formatExpressionLabel(
  preset: Pick<ExpressionPreset, 'id' | 'name' | 'nameZh'>,
  locale: PackLocale,
  exprNames?: Readonly<Record<string, string>>
): string {
  const localized = exprNames?.[preset.id];
  if (localized) return localized;
  return locale === 'en' ? preset.name : preset.nameZh;
}
