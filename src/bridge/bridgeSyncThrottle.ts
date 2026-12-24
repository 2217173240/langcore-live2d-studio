export const BRIDGE_SYNC_THROTTLE_MS = 33;

export type BridgeTimerSchedule = (cb: () => void, delayMs: number) => number;
export type BridgeTimerCancel = (id: number) => void;
export type BridgeClock = () => number;

export interface BridgeSyncThrottle {
  /** Emit immediately on leading edge when idle, or coalesce bursts into one trailing call after `delayMs`. */
  trigger(): void;
  /** Synchronously run any pending trailing call and cancel its timer. */
  flush(): void;
  /** Cancel any pending trailing call without running (e.g. on disconnect or unmount). */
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

/**
 * Leading + trailing throttler for continuous Studio -> Pet / OBS state syncs.
 * Keeps discrete toggles (expressions, visibility, switches) at 0ms latency while capping
 * rapid slider bursts (`partStates`, `physicsConfig`, `trackingConfig`) to ~30 Hz with
 * guaranteed delivery of the final resting state.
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
