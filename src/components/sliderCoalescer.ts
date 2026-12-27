import type { KeyboardEvent } from 'react';

export type RafScheduleFn = (cb: () => void) => number;
export type RafCancelFn = (id: number) => void;

export interface SliderRafCoalescer<T> {
  /** Submit a new slider value; emits immediately on leading edge, then at most once per animation frame. */
  push(value: T): void;
  /** True while a newer coalesced value is queued for the next animation frame (not yet emitted). */
  hasPending(): boolean;
  /** Synchronously deliver any pending coalesced value (e.g. on pointerup/touchend/keyup/blur) and cancel the queued frame. */
  flush(): void;
  /** Cancel any queued frame without delivering pending values (e.g. on unmount). */
  cancel(): void;
}

const defaultScheduleRaf: RafScheduleFn = (cb) =>
  typeof globalThis.requestAnimationFrame === 'function'
    ? globalThis.requestAnimationFrame(() => cb())
    : (globalThis.setTimeout(cb, 16) as unknown as number);

const defaultCancelRaf: RafCancelFn = (id) => {
  if (typeof globalThis.cancelAnimationFrame === 'function') {
    globalThis.cancelAnimationFrame(id);
  } else {
    globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
  }
};

/**
 * Coalesces high-frequency range slider input events (125Hz–1000Hz pointer/touch streams)
 * to at most one update per display frame while keeping leading-edge input latency at 0ms,
 * flushing the final value synchronously on release, and dropping queued frames on unmount.
 */
export function createSliderRafCoalescer<T>(
  emit: (value: T) => void,
  scheduleRaf: RafScheduleFn = defaultScheduleRaf,
  cancelRaf: RafCancelFn = defaultCancelRaf
): SliderRafCoalescer<T> {
  let rafId: number | null = null;
  let inFrame = false;
  let hasPending = false;
  let pendingValue: T | undefined;

  const onFrame = () => {
    rafId = null;
    if (!hasPending) {
      inFrame = false;
      return;
    }
    const next = pendingValue as T;
    hasPending = false;
    pendingValue = undefined;
    inFrame = true;
    rafId = scheduleRaf(onFrame);
    emit(next);
  };

  return {
    push(value: T): void {
      if (!inFrame) {
        inFrame = true;
        hasPending = false;
        pendingValue = undefined;
        rafId = scheduleRaf(onFrame);
        emit(value);
        return;
      }
      pendingValue = value;
      hasPending = true;
    },

    hasPending(): boolean {
      return hasPending;
    },

    flush(): void {
      if (rafId !== null) {
        cancelRaf(rafId);
        rafId = null;
      }
      inFrame = false;
      if (!hasPending) return;
      const next = pendingValue as T;
      hasPending = false;
      pendingValue = undefined;
      emit(next);
    },

    cancel(): void {
      if (rafId !== null) {
        cancelRaf(rafId);
        rafId = null;
      }
      inFrame = false;
      hasPending = false;
      pendingValue = undefined;
    },
  };
}

export interface SliderFillBounds {
  leftPct: number;
  widthPct: number;
}

/** Computes active fill bar left/width percentages for monotonic and zero-centered sliders. */
export function computeSliderFillBounds(
  pct: number,
  hasZeroCenter: boolean,
  zeroPct: number
): SliderFillBounds {
  const clampedPct = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  const clampedZero = Math.max(0, Math.min(100, Number.isFinite(zeroPct) ? zeroPct : 0));
  return {
    leftPct: hasZeroCenter ? Math.min(clampedZero, clampedPct) : 0,
    widthPct: hasZeroCenter ? Math.abs(clampedPct - clampedZero) : clampedPct,
  };
}

/** Formats a slider numeric value consistently for initial render and direct-DOM frame sync. */
export function formatSliderValue(
  value: number,
  step: number,
  hasZeroCenter: boolean,
  unit = ''
): string {
  const safeValue = Number.isFinite(value) ? value : 0;
  const sign = safeValue >= 0 && hasZeroCenter ? '+' : '';
  return Math.abs(step) >= 0.5
    ? `${sign}${safeValue.toFixed(1)}${unit}`
    : `${sign}${safeValue.toFixed(2)}${unit}`;
}

/** True when the key is a discrete slider navigation key handled by `computeSliderKeyboardStep`. */
export function isSliderKeyboardKey(key: string): boolean {
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
    case 'ArrowLeft':
    case 'ArrowDown':
    case 'PageUp':
    case 'PageDown':
    case 'Home':
    case 'End':
      return true;
    default:
      return false;
  }
}

/** Computes the next discrete value for keyboard arrow/page/home/end navigation on a continuous `step="any"` range input. */
export function computeSliderKeyboardStep(
  key: string,
  current: number,
  min: number,
  max: number,
  step: number
): number | null {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 0.01;
  const safeCur = Number.isFinite(current) ? current : min;
  let target: number;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      target = safeCur + safeStep;
      break;
    case 'ArrowLeft':
    case 'ArrowDown':
      target = safeCur - safeStep;
      break;
    case 'PageUp':
      target = safeCur + safeStep * 10;
      break;
    case 'PageDown':
      target = safeCur - safeStep * 10;
      break;
    case 'Home':
      return min;
    case 'End':
      return max;
    default:
      return null;
  }
  const snapped = min + Math.round((target - min) / safeStep) * safeStep;
  const clamped = Math.max(min, Math.min(max, snapped));
  return Number(clamped.toFixed(6));
}

/** Consume navigation at the limits too. Only a changed value starts an edit. */
export function applySliderKeyboardStep(event: KeyboardEvent<HTMLInputElement>, step: number): boolean {
  const input = event.currentTarget;
  const current = input.valueAsNumber;
  const next = computeSliderKeyboardStep(event.key, current, Number(input.min), Number(input.max), step);
  if (next === null) return false;
  event.preventDefault();
  if (next === current) return false;
  input.valueAsNumber = next;
  return true;
}
