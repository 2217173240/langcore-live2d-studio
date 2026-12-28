import type { ExpressionPreset } from '../types/live2d.ts';

export const PET_AUTO_EXPRESSION_STORAGE_KEY = 'langcore_pet_auto_expression';

export const PET_AUTO_EXPRESSION_CONFIG = {
  neutralId: 'default',
  neutralDwellMinSec: 5,
  neutralDwellMaxSec: 10,
  exprDwellMinSec: 6,
  exprDwellMaxSec: 12,
  returnToNeutralProb: 0.65,
  recencyWindow: 2,
  recentWeight: 0.15,
  baseWeight: 1.0,
  manualHoldSec: 25,
} as const;

export interface PetAutoExpressionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PetAutoExpressionState {
  baselineId: string;
  currentId: string;
  autoApplied: boolean;
  elapsedSec: number;
  nextSwitchSec: number;
  initialized: boolean;
  recent0: string;
  recent1: string;
}

export interface PetAutoExpressionStepInput {
  dt: number;
  enabled: boolean;
  paused: boolean;
  presets: readonly ExpressionPreset[];
  rng?: () => number;
}

export interface PetAutoExpressionStepResult {
  preset: ExpressionPreset;
  isRestore: boolean;
}

function resolveDefaultStorage(): PetAutoExpressionStorage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Restricted storage contexts (private browsing / sandboxed frames)
  }
  return null;
}

export function readPetAutoExpressionEnabled(
  storage?: PetAutoExpressionStorage | null
): boolean {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) return true;
  try {
    const raw = target.getItem(PET_AUTO_EXPRESSION_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    if (raw === '1' || raw === 'true') return true;
    return true;
  } catch {
    return true;
  }
}

export function writePetAutoExpressionEnabled(
  enabled: boolean,
  storage?: PetAutoExpressionStorage | null
): void {
  const target = storage === undefined ? resolveDefaultStorage() : storage;
  if (!target) return;
  try {
    target.setItem(PET_AUTO_EXPRESSION_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage quota or security errors
  }
}

function sampleRange(minSec: number, maxSec: number, rng: () => number): number {
  const r = Math.max(0, Math.min(1, rng()));
  return minSec + (maxSec - minSec) * r;
}

export function createPetAutoExpressionState(
  baselineId: string = PET_AUTO_EXPRESSION_CONFIG.neutralId
): PetAutoExpressionState {
  return {
    baselineId,
    currentId: baselineId,
    autoApplied: false,
    elapsedSec: 0,
    nextSwitchSec: 0,
    initialized: false,
    recent0: '',
    recent1: '',
  };
}

export function resetPetAutoExpressionState(
  state: PetAutoExpressionState,
  baselineId: string = PET_AUTO_EXPRESSION_CONFIG.neutralId
): void {
  state.baselineId = baselineId;
  state.currentId = baselineId;
  state.autoApplied = false;
  state.elapsedSec = 0;
  state.nextSwitchSec = 0;
  state.initialized = false;
  state.recent0 = '';
  state.recent1 = '';
}

export function noteManualPetExpression(
  state: PetAutoExpressionState,
  expressionId: string
): void {
  const id = expressionId || PET_AUTO_EXPRESSION_CONFIG.neutralId;
  state.baselineId = id;
  state.currentId = id;
  state.autoApplied = false;
  state.elapsedSec = 0;
  state.nextSwitchSec = PET_AUTO_EXPRESSION_CONFIG.manualHoldSec;
  state.initialized = true;
}

function findPresetById(
  presets: readonly ExpressionPreset[],
  id: string
): ExpressionPreset | null {
  for (let i = 0; i < presets.length; i++) {
    if (presets[i].id === id) return presets[i];
  }
  return null;
}

function recordRecent(state: PetAutoExpressionState, id: string): void {
  if (id === PET_AUTO_EXPRESSION_CONFIG.neutralId) return;
  state.recent1 = state.recent0;
  state.recent0 = id;
}

function pickWeightedNonNeutral(
  presets: readonly ExpressionPreset[],
  excludeId: string,
  recent0: string,
  recent1: string,
  rng: () => number
): ExpressionPreset | null {
  const neutralId = PET_AUTO_EXPRESSION_CONFIG.neutralId;
  let totalWeight = 0;
  let fallback: ExpressionPreset | null = null;

  for (let i = 0; i < presets.length; i++) {
    const p = presets[i];
    if (p.id === neutralId || p.id === excludeId) continue;
    if (!fallback) fallback = p;
    const isRecent = p.id === recent0 || p.id === recent1;
    totalWeight += isRecent
      ? PET_AUTO_EXPRESSION_CONFIG.recentWeight
      : PET_AUTO_EXPRESSION_CONFIG.baseWeight;
  }

  if (totalWeight <= 0 || !fallback) return null;

  let threshold = Math.max(0, Math.min(0.9999999, rng())) * totalWeight;
  for (let i = 0; i < presets.length; i++) {
    const p = presets[i];
    if (p.id === neutralId || p.id === excludeId) continue;
    const isRecent = p.id === recent0 || p.id === recent1;
    const w = isRecent
      ? PET_AUTO_EXPRESSION_CONFIG.recentWeight
      : PET_AUTO_EXPRESSION_CONFIG.baseWeight;
    if (threshold < w) return p;
    threshold -= w;
  }

  return fallback;
}

/**
 * Advances the Neutral-Anchored Markov Chain + Recency Cooldown auto-expression state machine.
 *
 * Non-switching frames execute a single floating-point addition and comparison with zero allocations.
 * Returns a target `ExpressionPreset` only on the exact frame a transition or baseline restore fires.
 */
export function stepPetAutoExpression(
  state: PetAutoExpressionState,
  input: PetAutoExpressionStepInput
): PetAutoExpressionStepResult | null {
  const { dt, enabled, paused, presets } = input;
  const rng = input.rng ?? Math.random;

  if (paused) {
    return null;
  }

  if (!enabled) {
    if (state.autoApplied) {
      state.autoApplied = false;
      state.elapsedSec = 0;
      state.initialized = false;
      const restorePreset =
        findPresetById(presets, state.baselineId) ??
        findPresetById(presets, PET_AUTO_EXPRESSION_CONFIG.neutralId) ??
        presets[0] ??
        null;
      state.currentId = restorePreset?.id ?? state.baselineId;
      if (restorePreset) {
        return { preset: restorePreset, isRestore: true };
      }
    }
    return null;
  }

  if (presets.length < 2 || !Number.isFinite(dt) || dt <= 0) {
    return null;
  }

  if (!state.initialized) {
    const isNeutral = state.currentId === PET_AUTO_EXPRESSION_CONFIG.neutralId;
    state.nextSwitchSec = isNeutral
      ? sampleRange(
          PET_AUTO_EXPRESSION_CONFIG.neutralDwellMinSec,
          PET_AUTO_EXPRESSION_CONFIG.neutralDwellMaxSec,
          rng
        )
      : sampleRange(
          PET_AUTO_EXPRESSION_CONFIG.exprDwellMinSec,
          PET_AUTO_EXPRESSION_CONFIG.exprDwellMaxSec,
          rng
        );
    state.elapsedSec = 0;
    state.initialized = true;
  }

  state.elapsedSec += dt;
  if (state.elapsedSec < state.nextSwitchSec) {
    return null;
  }

  state.elapsedSec = 0;
  const neutralId = PET_AUTO_EXPRESSION_CONFIG.neutralId;
  const neutralPreset = findPresetById(presets, neutralId) ?? presets[0];

  let nextPreset: ExpressionPreset | null = null;
  if (state.currentId === neutralId) {
    nextPreset = pickWeightedNonNeutral(presets, '', state.recent0, state.recent1, rng);
  } else {
    const returnRoll = rng();
    if (returnRoll < PET_AUTO_EXPRESSION_CONFIG.returnToNeutralProb) {
      nextPreset = neutralPreset;
    } else {
      nextPreset =
        pickWeightedNonNeutral(presets, state.currentId, state.recent0, state.recent1, rng) ??
        neutralPreset;
    }
  }

  if (!nextPreset) {
    return null;
  }

  state.currentId = nextPreset.id;
  state.autoApplied = true;
  recordRecent(state, nextPreset.id);

  const nextIsNeutral = nextPreset.id === neutralId;
  state.nextSwitchSec = nextIsNeutral
    ? sampleRange(
        PET_AUTO_EXPRESSION_CONFIG.neutralDwellMinSec,
        PET_AUTO_EXPRESSION_CONFIG.neutralDwellMaxSec,
        rng
      )
    : sampleRange(
        PET_AUTO_EXPRESSION_CONFIG.exprDwellMinSec,
        PET_AUTO_EXPRESSION_CONFIG.exprDwellMaxSec,
        rng
      );

  return { preset: nextPreset, isRestore: false };
}
