import { PARAM_DEFINITIONS, type ParamId, type ParamValues } from '../types/live2d.ts';

/** Minimum delta before periodic rAF live parameter telemetry notifies subscribed controls. */
export const LIVE_PARAM_EPS = 1e-5;

const headStops = new Map<ParamId, readonly number[]>();
for (const { id, min, defaultValue, max } of PARAM_DEFINITIONS) {
  if (id === 'ParamAngleX' || id === 'ParamAngleY') {
    headStops.set(id, [min, defaultValue, max]);
  }
}

function shouldPublishLiveValue(id: ParamId, previous: number, next: number): boolean {
  if (previous === next) return false;
  if (next === 0 || Math.abs(next - previous) > LIVE_PARAM_EPS) return true;

  // HeadDirectionPad compares exact angles, so tiny moves onto or off a stop change selection.
  const stops = headStops.get(id);
  return stops !== undefined && (stops.includes(previous) || stops.includes(next));
}

export type LiveParamFrameSource = 'frame' | 'patch' | 'replace';

export interface LiveParamStore {
  /** Read the current value for a single parameter (`useSyncExternalStore` snapshot getter). */
  get(id: ParamId): number;
  /** Read the latest per-frame value for direct-DOM controls (60/120Hz). */
  getFrame(id: ParamId): number;
  /** Subscribe to React state updates for a single parameter (~15Hz live + discrete edits). */
  subscribe(id: ParamId, listener: () => void): () => void;
  /** Subscribe to direct-DOM per-frame updates without triggering React re-renders. */
  subscribeFrame(
    id: ParamId,
    listener: (value: number, source: LiveParamFrameSource) => void
  ): () => void;
  /** True when at least one visible React control is subscribed. */
  hasSubscribers(): boolean;
  /** Total active per-control React subscriptions. */
  getSubscriberCount(): number;
  /** True when at least one visible direct-DOM control is subscribed. */
  hasFrameSubscribers(): boolean;
  /**
   * Per-rAF direct-DOM sync (60/120/144Hz).
   * Inspects only keys with active frame subscribers and invokes DOM callbacks directly.
   */
  syncFrame(source: Readonly<ParamValues>): void;
  /**
   * Periodic rAF live sync (e.g. ~15Hz).
   * Copies finite values in place without retaining mutable engine buffers. Only subscribed keys
   * notify on changes beyond `LIVE_PARAM_EPS`, settling to zero, or entering/leaving a head stop.
   */
  syncLive(source: Readonly<ParamValues>): void;
  /**
   * Discrete user/state update (slider edit, head pad, expression, group reset, character switch).
   * Writes finite values synchronously and notifies only changed subscribed keys.
   */
  patch(partial: Partial<ParamValues>): void;
  /** Full replacement (undo/redo snapshot or reset-all). */
  replace(next: Readonly<ParamValues>): void;
}

export function createLiveParamStore(initial: Readonly<ParamValues>): LiveParamStore {
  const values: ParamValues = { ...initial };
  const frameValues: ParamValues = { ...initial };
  const paramKeys = Object.keys(values) as ParamId[];
  type ListenerEntry = { fn: () => void; active: boolean };
  const listenersByKey = new Map<ParamId, Set<ListenerEntry>>();
  const frameListenersByKey = new Map<
    ParamId,
    Set<(value: number, source: LiveParamFrameSource) => void>
  >();
  let subscriberCount = 0;
  let frameSubscriberCount = 0;
  const pendingNotify = new Set<ListenerEntry>();

  function notifyFrameKey(id: ParamId, next: number, source: LiveParamFrameSource): void {
    const set = frameListenersByKey.get(id);
    if (!set) return;
    for (const fn of set) {
      fn(next, source);
    }
  }

  function flushNotifications(): void {
    if (pendingNotify.size === 0) return;
    // Snapshot entries so subscribing during delivery defers, unsubscribing skips delivery,
    // and duplicate subscriptions to the same callback share one notification per flush.
    const entries = Array.from(pendingNotify);
    pendingNotify.clear();
    const delivered = new Set<() => void>();
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry.active || delivered.has(entry.fn)) continue;
      delivered.add(entry.fn);
      entry.fn();
    }
  }

  function queueKeyListeners(set: Set<ListenerEntry>): void {
    for (const entry of set) {
      if (entry.active) {
        pendingNotify.add(entry);
      }
    }
  }

  return {
    get(id: ParamId): number {
      return values[id];
    },

    getFrame(id: ParamId): number {
      return frameValues[id];
    },

    subscribe(id: ParamId, listener: () => void): () => void {
      let set = listenersByKey.get(id);
      if (!set) {
        set = new Set();
        listenersByKey.set(id, set);
      }
      const entry: ListenerEntry = { fn: listener, active: true };
      set.add(entry);
      subscriberCount++;
      return () => {
        if (!entry.active) return;
        entry.active = false;
        if (set.delete(entry)) {
          subscriberCount--;
          if (set.size === 0 && listenersByKey.get(id) === set) {
            listenersByKey.delete(id);
          }
        }
      };
    },

    subscribeFrame(
      id: ParamId,
      listener: (value: number, source: LiveParamFrameSource) => void
    ): () => void {
      let set = frameListenersByKey.get(id);
      if (!set) {
        set = new Set();
        frameListenersByKey.set(id, set);
      }
      if (!set.has(listener)) {
        set.add(listener);
        frameSubscriberCount++;
      }
      return () => {
        if (set.delete(listener)) {
          frameSubscriberCount--;
          if (set.size === 0 && frameListenersByKey.get(id) === set) {
            frameListenersByKey.delete(id);
          }
        }
      };
    },

    hasSubscribers(): boolean {
      return subscriberCount > 0;
    },

    getSubscriberCount(): number {
      return subscriberCount;
    },

    hasFrameSubscribers(): boolean {
      return frameSubscriberCount > 0;
    },

    syncFrame(source: Readonly<ParamValues>): void {
      if (frameSubscriberCount === 0) return;
      for (const [id, set] of frameListenersByKey) {
        const next = source[id];
        if (!Number.isFinite(next)) continue;
        if (shouldPublishLiveValue(id, frameValues[id], next)) {
          frameValues[id] = next;
          for (const fn of set) {
            fn(next, 'frame');
          }
        }
      }
    },

    syncLive(source: Readonly<ParamValues>): void {
      if (subscriberCount === 0) {
        for (let i = 0; i < paramKeys.length; i++) {
          const id = paramKeys[i];
          const next = source[id];
          if (Number.isFinite(next)) {
            values[id] = next;
            if (frameSubscriberCount === 0 || !frameListenersByKey.has(id)) {
              frameValues[id] = next;
            }
          }
        }
        return;
      }
      for (let i = 0; i < paramKeys.length; i++) {
        const id = paramKeys[i];
        const next = source[id];
        if (!Number.isFinite(next)) continue;
        if (frameSubscriberCount === 0 || !frameListenersByKey.has(id)) {
          frameValues[id] = next;
        }
        const set = listenersByKey.get(id);
        if (!set) {
          // Keep collapsed/unmounted keys fresh without waking any React subscribers.
          values[id] = next;
        } else if (shouldPublishLiveValue(id, values[id], next)) {
          values[id] = next;
          queueKeyListeners(set);
        }
      }
      flushNotifications();
    },

    patch(partial: Partial<ParamValues>): void {
      for (const [rawKey, next] of Object.entries(partial)) {
        if (typeof next !== 'number' || !Number.isFinite(next)) continue;
        if (!Object.prototype.hasOwnProperty.call(values, rawKey)) continue;
        const id = rawKey as ParamId;
        if (!Object.is(values[id], next)) {
          values[id] = next;
          const set = listenersByKey.get(id);
          if (set) queueKeyListeners(set);
        }
        const frameChanged = !Object.is(frameValues[id], next);
        if (frameChanged) {
          frameValues[id] = next;
        }
        // Always notify frame subscribers on discrete patch so authoritative resets (e.g. group reset)
        // cancel any in-flight coalesced drag even when the target equals the last committed frame value.
        notifyFrameKey(id, next, 'patch');
      }
      flushNotifications();
    },

    replace(next: Readonly<ParamValues>): void {
      for (let i = 0; i < paramKeys.length; i++) {
        const id = paramKeys[i];
        const val = next[id];
        if (!Number.isFinite(val)) continue;
        if (!Object.is(values[id], val)) {
          values[id] = val;
          const set = listenersByKey.get(id);
          if (set) queueKeyListeners(set);
        }
        if (!Object.is(frameValues[id], val)) {
          frameValues[id] = val;
        }
        // Always notify frame subscribers on full replacement (Undo / Redo / Reset All / Character switch)
        // so active drags or queued keyboard repeats are cancelled and snapped to the authoritative state.
        notifyFrameKey(id, val, 'replace');
      }
      flushNotifications();
    },
  };
}
