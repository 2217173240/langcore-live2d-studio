import type { PetSyncState } from '../types/petBridge.ts';

export const BRIDGE_SYNC_THROTTLE_MS = 33;

export type BridgeTimerSchedule = (cb: () => void, delayMs: number) => number;
export type BridgeTimerCancel = (id: number) => void;
export type BridgeClock = () => number;

export type BridgeSyncKind = 'none' | 'continuous' | 'discrete';

export interface BridgeSyncPartState {
  visible: boolean;
  opacity: number;
}

export interface BridgeSyncSnapshot {
  discreteTokens: readonly unknown[];
  partStates: Readonly<Record<string, BridgeSyncPartState>>;
  physicsConfig: Readonly<Record<string, unknown>>;
  trackingConfig: Readonly<Record<string, unknown>>;
}

type PetChanges = Pick<PetSyncState,
  'characterId' | 'activeExpressionId' | 'cursorEyesOnly' | 'exprPartOverrides' |
  'head9AxisEnabled' | 'trackingMode' | 'partStates' | 'physicsConfig' | 'trackingConfig'
> & { locale: string; holdLastPose: boolean };

interface PetSyncSnapshot extends BridgeSyncSnapshot {
  preferences: readonly unknown[];
}

export function petSyncSnapshot(state: PetChanges): PetSyncSnapshot {
  const preferences = [
    state.locale, state.cursorEyesOnly, state.holdLastPose, state.head9AxisEnabled, state.trackingMode,
  ];
  return {
    preferences,
    discreteTokens: [state.characterId, state.activeExpressionId, state.exprPartOverrides, ...preferences],
    partStates: state.partStates,
    physicsConfig: state.physicsConfig as unknown as Readonly<Record<string, unknown>>,
    trackingConfig: state.trackingConfig as unknown as Readonly<Record<string, unknown>>,
  };
}

export interface BridgeSyncThrottle {
  /** Coalesced continuous delivery: leading edge when idle, otherwise one trailing call after `delayMs`. */
  trigger(): void;
  /** Immediate discrete delivery (0 ms): cancels any pending trailing timer and always runs synchronously. */
  immediate(): void;
  /** Synchronously run any pending trailing call and cancel its timer. */
  flush(): void;
  /** Cancel any pending trailing call without running (e.g. on disconnect, suppression, or unmount). */
  cancel(): void;
}

const defaultSchedule: BridgeTimerSchedule = (cb, delayMs) =>
  globalThis.setTimeout(cb, delayMs) as unknown as number;

const defaultCancel: BridgeTimerCancel = (id) => {
  globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
};

const defaultNow: BridgeClock = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

function classifyRecordNumericVsDiscrete(
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>
): BridgeSyncKind {
  if (prev === next) return 'none';
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return 'discrete';

  let sawNumericDiff = false;
  for (let i = 0; i < nextKeys.length; i++) {
    const key = nextKeys[i];
    if (!Object.prototype.hasOwnProperty.call(prev, key)) return 'discrete';
    const a = prev[key];
    const b = next[key];
    if (Object.is(a, b)) continue;
    if (typeof a === 'number' && typeof b === 'number') {
      sawNumericDiff = true;
      continue;
    }
    return 'discrete';
  }
  return sawNumericDiff ? 'continuous' : 'none';
}

function classifyPartStatesChange(
  prev: Readonly<Record<string, BridgeSyncPartState>>,
  next: Readonly<Record<string, BridgeSyncPartState>>
): BridgeSyncKind {
  if (prev === next) return 'none';
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return 'discrete';

  let sawOpacityDiff = false;
  for (let i = 0; i < nextKeys.length; i++) {
    const key = nextKeys[i];
    if (!Object.prototype.hasOwnProperty.call(prev, key)) return 'discrete';
    const a = prev[key];
    const b = next[key];
    if (a === b) continue;
    if (!a || !b || a.visible !== b.visible) return 'discrete';
    if (!Object.is(a.opacity, b.opacity)) {
      sawOpacityDiff = true;
    }
  }
  return sawOpacityDiff ? 'continuous' : 'none';
}

/**
 * Classifies a bridge state transition so discrete toggles (expressions, visibility,
 * tracking/physics switches, character/accessory/cast changes) deliver immediately at 0 ms,
 * while continuous numeric slider edits (opacity, physics sliders, tracking sensitivities)
 * coalesce at ~30 Hz.
 */
export function classifyBridgeSyncChange(
  prev: BridgeSyncSnapshot | null,
  next: BridgeSyncSnapshot
): BridgeSyncKind {
  if (!prev) return 'discrete';
  if (prev.discreteTokens.length !== next.discreteTokens.length) return 'discrete';
  for (let i = 0; i < next.discreteTokens.length; i++) {
    if (!Object.is(prev.discreteTokens[i], next.discreteTokens[i])) {
      return 'discrete';
    }
  }

  let kind: BridgeSyncKind = 'none';
  const partKind = classifyPartStatesChange(prev.partStates, next.partStates);
  if (partKind === 'discrete') return 'discrete';
  if (partKind === 'continuous') kind = 'continuous';

  const physicsKind = classifyRecordNumericVsDiscrete(prev.physicsConfig, next.physicsConfig);
  if (physicsKind === 'discrete') return 'discrete';
  if (physicsKind === 'continuous') kind = 'continuous';

  const trackingKind = classifyRecordNumericVsDiscrete(prev.trackingConfig, next.trackingConfig);
  if (trackingKind === 'discrete') return 'discrete';
  if (trackingKind === 'continuous') kind = 'continuous';

  return kind;
}

/**
 * Leading + trailing throttler with an explicit `immediate()` lane for discrete transitions.
 * Discrete toggles always run at 0 ms (never queued behind a recent slider send and never
 * coalesced away by a quick toggle-back), while continuous slider bursts coalesce at ~30 Hz.
 */
export function createBridgeSyncThrottle(
  run: () => void,
  delayMs = BRIDGE_SYNC_THROTTLE_MS,
  schedule: BridgeTimerSchedule = defaultSchedule,
  cancelTimer: BridgeTimerCancel = defaultCancel,
  now: BridgeClock = defaultNow
): BridgeSyncThrottle {
  const interval = Math.max(0, Number.isFinite(delayMs) ? delayMs : BRIDGE_SYNC_THROTTLE_MS);
  let lastRunAt = -Infinity;
  let timerId: number | null = null;
  let pending = false;

  const clearPendingTimer = () => {
    if (timerId !== null) {
      cancelTimer(timerId);
      timerId = null;
    }
  };

  return {
    trigger(): void {
      const current = now();
      const elapsed = current - lastRunAt;
      if (elapsed >= interval) {
        clearPendingTimer();
        pending = false;
        lastRunAt = current;
        run();
        return;
      }
      pending = true;
      if (timerId === null) {
        const remaining = Math.max(0, interval - elapsed);
        timerId = schedule(() => {
          timerId = null;
          if (!pending) return;
          pending = false;
          lastRunAt = now();
          run();
        }, remaining);
      }
    },

    immediate(): void {
      clearPendingTimer();
      pending = false;
      lastRunAt = now();
      run();
    },

    flush(): void {
      clearPendingTimer();
      if (!pending) return;
      pending = false;
      lastRunAt = now();
      run();
    },

    cancel(): void {
      clearPendingTimer();
      pending = false;
    },
  };
}

/** Dispatches a bridge state snapshot onto the immediate (discrete) or throttled (continuous) lane. */
export function dispatchBridgeSync(
  throttle: BridgeSyncThrottle,
  prev: BridgeSyncSnapshot | null,
  next: BridgeSyncSnapshot
): BridgeSyncKind {
  const kind = classifyBridgeSyncChange(prev, next);
  if (kind === 'discrete') {
    throttle.immediate();
  } else if (kind === 'continuous') {
    throttle.trigger();
  }
  return kind;
}

/** The Pet can select a character before Studio has loaded its rig. Keep the
 * old rig out of every send path until the selection is applied or superseded. */
export function createPetStateSync(send: () => void) {
  const throttle = createBridgeSyncThrottle(send);
  let previous: PetSyncSnapshot | null = null;
  let selectedByPet: string | null = null;
  let refreshOnLoad = false;

  function cancel() {
    throttle.cancel();
    previous = null;
  }

  return {
    cancel,
    select(characterId: string, active: string) {
      if (characterId === active && selectedByPet === null) return;
      // Keep the pre-switch preferences as the baseline while the rig loads.
      throttle.cancel();
      selectedByPet = characterId === active ? null : characterId;
      if (selectedByPet === null) refreshOnLoad = false;
    },
    close() {
      cancel();
      selectedByPet = null;
      refreshOnLoad = false;
    },
    refresh() {
      if (selectedByPet !== null) refreshOnLoad = true;
      else throttle.immediate();
    },
    update(target: string, active: string, next: PetSyncSnapshot) {
      if (selectedByPet !== null) {
        if (target !== active) {
          previous ??= next;
          return;
        }
        // The Pet owns its new expression and layers. Only shared controls survive the swap.
        const changed = previous && (
          previous.preferences.some((value, i) => !Object.is(value, next.preferences[i])) ||
          classifyRecordNumericVsDiscrete(previous.trackingConfig, next.trackingConfig) !== 'none' ||
          classifyRecordNumericVsDiscrete(previous.physicsConfig, next.physicsConfig) !== 'none'
        );
        const refresh = active !== selectedByPet || refreshOnLoad || changed;
        selectedByPet = null;
        refreshOnLoad = false;
        previous = next;
        if (refresh) throttle.immediate();
        return;
      }
      dispatchBridgeSync(throttle, previous, next);
      previous = next;
    },
  };
}
