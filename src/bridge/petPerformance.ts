export const HIT_TEST_MOVE_EPSILON_PX = 2;
export const HIT_TEST_MOVE_THROTTLE_MS = 45;
/** Must stay below the idle cursor-tick interval in `electron/pet-main.cjs` (~264 ms). */
export const HIT_TEST_STATIONARY_TTL_MS = 200;
export const HIT_TEST_WHEEL_MOVE_EPSILON_PX = 10;
export const HIT_TEST_WHEEL_THROTTLE_MS = 160;
export const HIT_TEST_WHEEL_TTL_MS = 300;
export const RESIZE_REBUILD_SETTLE_MS = 180;
export const RESIZE_ASPECT_TOLERANCE = 0.015;
export const GESTURE_MOVE_IPC_THROTTLE_MS = 16;

export interface PetHitTestCacheState {
  valid: boolean;
  x: number;
  y: number;
  opaque: boolean;
  checkedAtMs: number;
}

export interface PetHitTestOptions {
  /** Bypass cache and throttle (e.g. pointerdown / contextmenu). */
  force?: boolean;
  /** Maximum per-axis delta treated as stationary. Defaults to HIT_TEST_MOVE_EPSILON_PX. */
  moveEpsilonPx?: number;
  /** Minimum interval between probes while the cursor is moving. */
  moveThrottleMs?: number;
  /** Maximum age of a cached result while the cursor is stationary. */
  stationaryTtlMs?: number;
}

export function createPetHitTestCache(): PetHitTestCacheState {
  return {
    valid: false,
    x: 0,
    y: 0,
    opaque: false,
    checkedAtMs: 0,
  };
}

export function invalidatePetHitTestCache(state: PetHitTestCacheState): void {
  state.valid = false;
}

export interface PetHitTestEvaluation {
  readonly opaque: boolean;
  readonly throttled: boolean;
  readonly retryAfterMs: number;
}

/**
 * Throttled & cached wrapper around `renderer.isOpaqueAtClientPoint` that also reports
 * when a moving probe was throttled so callers can schedule a trailing check if the
 * cursor comes to rest before the throttle window expires.
 */
export function evaluatePetHitTestDetailed(
  state: PetHitTestCacheState,
  x: number,
  y: number,
  nowMs: number,
  probe: (px: number, py: number) => boolean,
  options?: PetHitTestOptions
): PetHitTestEvaluation {
  const force = options?.force === true;
  const moveEpsilonPx = options?.moveEpsilonPx ?? HIT_TEST_MOVE_EPSILON_PX;
  const moveThrottleMs = options?.moveThrottleMs ?? HIT_TEST_MOVE_THROTTLE_MS;
  const stationaryTtlMs = options?.stationaryTtlMs ?? HIT_TEST_STATIONARY_TTL_MS;

  if (!force && state.valid) {
    const elapsed = nowMs - state.checkedAtMs;
    if (elapsed >= 0) {
      const stationary =
        Math.abs(x - state.x) < moveEpsilonPx && Math.abs(y - state.y) < moveEpsilonPx;
      if (stationary) {
        if (elapsed < stationaryTtlMs) {
          return { opaque: state.opaque, throttled: false, retryAfterMs: 0 };
        }
      } else if (elapsed < moveThrottleMs) {
        return {
          opaque: state.opaque,
          throttled: true,
          retryAfterMs: Math.max(16, Math.ceil(moveThrottleMs - elapsed)),
        };
      }
    }
  }

  const opaque = Boolean(probe(x, y));
  state.valid = true;
  state.x = x;
  state.y = y;
  state.opaque = opaque;
  state.checkedAtMs = nowMs;
  return { opaque, throttled: false, retryAfterMs: 0 };
}

/**
 * Throttled & cached wrapper around `renderer.isOpaqueAtClientPoint` to avoid
 * synchronous `gl.readPixels` GPU->CPU pipeline stalls on every cursor/move tick.
 */
export function evaluatePetHitTest(
  state: PetHitTestCacheState,
  x: number,
  y: number,
  nowMs: number,
  probe: (px: number, py: number) => boolean,
  options?: PetHitTestOptions
): boolean {
  return evaluatePetHitTestDetailed(state, x, y, nowMs, probe, options).opaque;
}

export interface PetBackingSize {
  readonly width: number;
  readonly height: number;
}

export interface PetResizeDeferState {
  lockedSize: PetBackingSize | null;
  settleAtMs: number;
  pinned: boolean;
}

export function createPetResizeDeferState(): PetResizeDeferState {
  return {
    lockedSize: null,
    settleAtMs: 0,
    pinned: false,
  };
}

export function resetPetResizeDeferState(state: PetResizeDeferState): void {
  state.lockedSize = null;
  state.settleAtMs = 0;
  state.pinned = false;
}

function lockBackingSizeIfUnset(
  state: PetResizeDeferState,
  currentBackingWidth: number,
  currentBackingHeight: number
): void {
  if (
    !state.lockedSize &&
    Number.isFinite(currentBackingWidth) &&
    Number.isFinite(currentBackingHeight) &&
    currentBackingWidth > 0 &&
    currentBackingHeight > 0
  ) {
    state.lockedSize = {
      width: Math.round(currentBackingWidth),
      height: Math.round(currentBackingHeight),
    };
  }
}

/**
 * Pins the current backing-store size for the entire duration of an interactive
 * corner-drag resize so no mid-drag framebuffer rebuild occurs even if the user pauses.
 */
export function beginPetInteractiveResize(
  state: PetResizeDeferState,
  currentBackingWidth: number,
  currentBackingHeight: number
): void {
  lockBackingSizeIfUnset(state, currentBackingWidth, currentBackingHeight);
  if (state.lockedSize) {
    state.pinned = true;
    state.settleAtMs = Number.POSITIVE_INFINITY;
  }
}

/**
 * Releases an interactive resize pin so the next rendered frame immediately
 * rebuilds the framebuffer at full DPR resolution.
 */
export function endPetInteractiveResize(state: PetResizeDeferState): void {
  state.pinned = false;
  state.lockedSize = null;
  state.settleAtMs = 0;
}

export interface PetViewportResizeOptions {
  settleMs?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  aspectTolerance?: number;
}

/**
 * Freezes the canvas backing-store dimensions during proportional window resizing so
 * WebGL2 default and clip framebuffers are rebuilt once after resizing settles,
 * rather than synchronously on every frame. When `viewportWidth`/`viewportHeight`
 * indicate a non-proportional aspect-ratio change (e.g. sidebar toggle or single-edge
 * browser/PiP drag), the lock is released immediately so CSS scaling never stretches the rig.
 */
export function notePetViewportResize(
  state: PetResizeDeferState,
  currentBackingWidth: number,
  currentBackingHeight: number,
  nowMs: number,
  settleOrOptions: number | PetViewportResizeOptions = RESIZE_REBUILD_SETTLE_MS
): void {
  const opts =
    typeof settleOrOptions === 'number' ? { settleMs: settleOrOptions } : settleOrOptions;
  const settleMs = opts.settleMs ?? RESIZE_REBUILD_SETTLE_MS;
  const aspectTolerance = opts.aspectTolerance ?? RESIZE_ASPECT_TOLERANCE;

  lockBackingSizeIfUnset(state, currentBackingWidth, currentBackingHeight);
  if (!state.lockedSize) return;

  if (
    !state.pinned &&
    typeof opts.viewportWidth === 'number' &&
    typeof opts.viewportHeight === 'number' &&
    Number.isFinite(opts.viewportWidth) &&
    Number.isFinite(opts.viewportHeight) &&
    opts.viewportWidth > 0 &&
    opts.viewportHeight > 0
  ) {
    const lockedAspect = state.lockedSize.width / state.lockedSize.height;
    const nextAspect = opts.viewportWidth / opts.viewportHeight;
    if (Math.abs(nextAspect - lockedAspect) / lockedAspect > aspectTolerance) {
      resetPetResizeDeferState(state);
      return;
    }
  }

  if (!state.pinned) {
    state.settleAtMs = nowMs + settleMs;
  }
}

/**
 * Returns the frozen backing-store size while a resize is active, or `undefined`
 * once the settle window elapses so the renderer rebuilds at full DPR resolution.
 */
export function resolvePetRenderSizeOverride(
  state: PetResizeDeferState,
  nowMs: number
): PetBackingSize | undefined {
  if (!state.lockedSize) return undefined;
  if (state.pinned) return state.lockedSize;
  if (nowMs >= state.settleAtMs) {
    state.lockedSize = null;
    state.settleAtMs = 0;
    return undefined;
  }
  return state.lockedSize;
}
