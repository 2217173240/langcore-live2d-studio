import type { ExpressionPreset, ParamValues } from '../types/live2d.ts';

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
  /** Exponential blend rate (1/s) of the temporary render overlay. */
  overlayBlendRate: 7,
  overlaySettleEpsilon: 0.004,
} as const;

export interface PetAutoExpressionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Auto-expression chain state. It never owns or mutates any saved pose: the expression it
 * selects is exposed through `activePreset` and rendered as a temporary overlay
 * (see `applyPetAutoExpressionOverlay`). `activePreset === null` means "show the user's own
 * pose" (the neutral anchor), so releasing the overlay always lands on the latest manual pose.
 */
export interface PetAutoExpressionState {
  currentId: string;
  activePreset: ExpressionPreset | null;
  elapsedSec: number;
  nextSwitchSec: number;
  manualHoldRemaining: number;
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

export function createPetAutoExpressionState(): PetAutoExpressionState {
  return {
    currentId: PET_AUTO_EXPRESSION_CONFIG.neutralId,
    activePreset: null,
    elapsedSec: 0,
    nextSwitchSec: 0,
    manualHoldRemaining: 0,
    initialized: false,
    recent0: '',
    recent1: '',
  };
}

/** Drop the overlay and forget the chain (character switch, pack reload, window recall). */
export function resetPetAutoExpressionState(state: PetAutoExpressionState): void {
  state.currentId = PET_AUTO_EXPRESSION_CONFIG.neutralId;
  state.activePreset = null;
  state.elapsedSec = 0;
  state.nextSwitchSec = 0;
  state.manualHoldRemaining = 0;
  state.initialized = false;
  state.recent0 = '';
  state.recent1 = '';
}

/**
 * The user picked an expression or edited the pose by hand: release the overlay at once and
 * hold off for `manualHoldSec` before the chain resumes.
 */
export function noteManualPetExpression(state: PetAutoExpressionState): void {
  state.currentId = PET_AUTO_EXPRESSION_CONFIG.neutralId;
  state.activePreset = null;
  state.elapsedSec = 0;
  state.manualHoldRemaining = PET_AUTO_EXPRESSION_CONFIG.manualHoldSec;
  state.nextSwitchSec = 0;
  state.initialized = true;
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

function sampleDwell(isNeutral: boolean, rng: () => number): number {
  return isNeutral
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
}

/**
 * Advances the Neutral-Anchored Markov Chain + Recency Cooldown state machine.
 *
 * Pauses release the preset and rewind the chain. The manual hold counts elapsed
 * time independently, including time spent speaking.
 *
 * @returns true only on the frame `state.activePreset` changed.
 */
export function stepPetAutoExpression(
  state: PetAutoExpressionState,
  input: PetAutoExpressionStepInput
): boolean {
  const { dt, enabled, paused, presets } = input;
  const rng = input.rng ?? Math.random;
  if (state.manualHoldRemaining > 0) {
    if (!Number.isFinite(dt) || dt <= 0) return false;
    state.manualHoldRemaining = Math.max(0, state.manualHoldRemaining - dt);
    if (state.manualHoldRemaining > 0) return false;
  }

  if (!enabled || paused) {
    state.currentId = PET_AUTO_EXPRESSION_CONFIG.neutralId;
    state.elapsedSec = 0;
    state.initialized = false;
    if (state.activePreset) {
      state.activePreset = null;
      return true;
    }
    return false;
  }

  if (presets.length < 2 || !Number.isFinite(dt) || dt <= 0) {
    return false;
  }

  const neutralId = PET_AUTO_EXPRESSION_CONFIG.neutralId;
  if (!state.initialized) {
    state.nextSwitchSec = sampleDwell(state.currentId === neutralId, rng);
    state.elapsedSec = 0;
    state.initialized = true;
  }

  state.elapsedSec += dt;
  if (state.elapsedSec < state.nextSwitchSec) {
    return false;
  }
  state.elapsedSec = 0;

  let next: ExpressionPreset | null = null;
  if (state.currentId === neutralId) {
    next = pickWeightedNonNeutral(presets, '', state.recent0, state.recent1, rng);
  } else if (rng() >= PET_AUTO_EXPRESSION_CONFIG.returnToNeutralProb) {
    next = pickWeightedNonNeutral(presets, state.currentId, state.recent0, state.recent1, rng);
  }

  // `next === null` is the neutral anchor: show the user's own pose.
  const prev = state.activePreset;
  state.currentId = next ? next.id : neutralId;
  state.activePreset = next;
  state.nextSwitchSec = sampleDwell(next === null, rng);
  if (next) recordRecent(state, next.id);
  return prev !== next;
}

/**
 * Per-channel blend state for the temporary expression overlay. Holds only render-time values;
 * the saved manual pose is read, never written.
 */
export interface PetAutoExpressionOverlay {
  values: Partial<Record<string, number>>;
  /** Manual value seen when the channel was last applied, to notice user edits. */
  lastManual: Partial<Record<string, number>>;
  /** Channels the user edited by hand while the overlay held them; the overlay leaves them alone. */
  detached: Partial<Record<string, boolean>>;
  count: number;
}

export function createPetAutoExpressionOverlay(): PetAutoExpressionOverlay {
  return { values: {}, lastManual: {}, detached: {}, count: 0 };
}

export function clearPetAutoExpressionOverlay(overlay: PetAutoExpressionOverlay): void {
  for (const k in overlay.values) delete overlay.values[k];
  for (const k in overlay.lastManual) delete overlay.lastManual[k];
  for (const k in overlay.detached) delete overlay.detached[k];
  overlay.count = 0;
}

function dropChannel(overlay: PetAutoExpressionOverlay, key: string): void {
  if (overlay.values[key] !== undefined) {
    delete overlay.values[key];
    delete overlay.lastManual[key];
    overlay.count--;
  }
}

export function releasePetAutoExpressionMouth(overlay: PetAutoExpressionOverlay): void {
  for (const key in overlay.values) {
    if (key.startsWith('ParamMouth')) dropChannel(overlay, key);
  }
}

/**
 * Blend the active auto expression over `working` (which must already hold the manual pose).
 *
 * - Channels ease from the manual value toward the preset and, on release, back to the
 *   *current* manual value, so tweaks made during an auto expression are kept.
 * - A manual edit of a held channel detaches it from the overlay until the overlay is released.
 * - Idle frames (no preset, nothing easing) return immediately.
 *
 * @returns true while any channel is still overlaid.
 */
export function applyPetAutoExpressionOverlay(
  working: ParamValues,
  manual: ParamValues,
  overlay: PetAutoExpressionOverlay,
  target: Partial<ParamValues> | null,
  dt: number
): boolean {
  if (!target && overlay.count === 0) {
    for (const k in overlay.detached) delete overlay.detached[k];
    return false;
  }
  const alpha = 1 - Math.exp(-PET_AUTO_EXPRESSION_CONFIG.overlayBlendRate * Math.max(0, dt));
  const eps = PET_AUTO_EXPRESSION_CONFIG.overlaySettleEpsilon;
  const manualMap = manual as unknown as Record<string, number>;
  const workingMap = working as unknown as Record<string, number>;
  const targetMap = target as unknown as Record<string, number | undefined> | null;

  if (targetMap) {
    for (const k in targetMap) {
      const goal = targetMap[k];
      const m = manualMap[k];
      if (typeof goal !== 'number' || typeof m !== 'number' || overlay.detached[k]) continue;
      const held = overlay.values[k];
      if (held === undefined) {
        overlay.values[k] = m;
        overlay.lastManual[k] = m;
        overlay.count++;
      } else if (Math.abs(overlay.lastManual[k]! - m) > 1e-6) {
        dropChannel(overlay, k);
        overlay.detached[k] = true;
        continue;
      }
      overlay.values[k] = overlay.values[k]! + (goal - overlay.values[k]!) * alpha;
    }
  }

  for (const k in overlay.values) {
    const v = overlay.values[k]!;
    if (targetMap && typeof targetMap[k] === 'number') {
      workingMap[k] = v;
      continue;
    }
    // Released channel: glide back to wherever the manual pose is now.
    const m = manualMap[k];
    // Edited mid-release (or channel missing from the pose): hand the channel straight back.
    if (typeof m !== 'number' || Math.abs(overlay.lastManual[k]! - m) > 1e-6) {
      dropChannel(overlay, k);
      continue;
    }
    const next = v + (m - v) * alpha;
    if (Math.abs(next - m) < eps) {
      dropChannel(overlay, k);
      continue;
    }
    overlay.values[k] = next;
    workingMap[k] = next;
  }
  return overlay.count > 0;
}

const BLINK_CHANNELS = ['ParamEyeLOpen', 'ParamEyeROpen'] as const;

/**
 * Post-physics variant support: after the overlay has been written onto `shown` (a copy of
 * `final`), hand channels back to whatever else drives them this frame.
 *
 * - A channel whose pre-physics `working` value differs from the saved `manual` pose is being
 *   driven live (mic / TTS / singing lip-sync, gaze, tracking): keep the live `final` value.
 * - Eye-open channels keep the automatic blink that physics applied, by scaling the overlaid
 *   value with the same `final / working` ratio.
 */
export function reconcilePetAutoExpressionWithLive(
  shown: ParamValues,
  final: ParamValues,
  working: ParamValues,
  manual: ParamValues,
  overlay: PetAutoExpressionOverlay
): void {
  const shownMap = shown as unknown as Record<string, number>;
  const finalMap = final as unknown as Record<string, number>;
  const workingMap = working as unknown as Record<string, number>;
  const manualMap = manual as unknown as Record<string, number>;
  for (const k in overlay.values) {
    if (Math.abs(workingMap[k] - manualMap[k]) > 1e-3) {
      shownMap[k] = finalMap[k];
    }
  }
  for (let i = 0; i < BLINK_CHANNELS.length; i++) {
    const k = BLINK_CHANNELS[i];
    if (overlay.values[k] === undefined || Math.abs(workingMap[k] - manualMap[k]) > 1e-3) continue;
    const w = workingMap[k];
    const ratio = w > 1e-3 ? Math.max(0, Math.min(1, finalMap[k] / w)) : 1;
    shownMap[k] *= ratio;
  }
}
