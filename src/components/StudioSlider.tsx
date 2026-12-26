import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useI18n } from '../i18n/translations';
import type { LiveParamStore } from '../engine/liveParamStore';
import type { ParamId } from '../types/live2d';
import {
  computeSliderFillBounds,
  computeSliderKeyboardStep,
  createSliderRafCoalescer,
  formatSliderValue,
  isSliderKeyboardKey,
  type SliderRafCoalescer,
} from './sliderCoalescer';

export interface StudioSliderLiveSource {
  store: LiveParamStore;
  id: ParamId;
  active: boolean;
}

interface StudioSliderProps {
  ref?: React.Ref<HTMLDivElement>;
  label: string;
  parameterId?: string;
  sublabel?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  readOnly?: boolean;
  liveSource?: StudioSliderLiveSource;
  onChange?: (val: number) => void;
}

export const StudioSlider: React.FC<StudioSliderProps> = React.memo(({
  ref,
  label,
  parameterId,
  sublabel,
  value,
  min,
  max,
  step = 0.01,
  unit = '',
  readOnly = false,
  liveSource,
  onChange,
}) => {
  const { t } = useI18n();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const inputRef = useRef<HTMLInputElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const valueTextRef = useRef<HTMLSpanElement | null>(null);
  const draggingRef = useRef(false);
  const keyboardActiveRef = useRef(false);
  const emittingSelfRef = useRef(false);
  const lastEmittedRef = useRef<number | null>(null);
  const prevPropValueRef = useRef(value);

  const coalescerRef = useRef<SliderRafCoalescer<number> | null>(null);
  if (!coalescerRef.current) {
    coalescerRef.current = createSliderRafCoalescer<number>((next) => {
      lastEmittedRef.current = next;
      emittingSelfRef.current = true;
      try {
        onChangeRef.current?.(next);
      } finally {
        emittingSelfRef.current = false;
      }
    });
  }

  const isInputGuardActive = useCallback(
    () =>
      draggingRef.current ||
      keyboardActiveRef.current ||
      Boolean(coalescerRef.current?.hasPending()),
    []
  );

  useEffect(() => {
    const coalescer = coalescerRef.current;
    return () => {
      draggingRef.current = false;
      keyboardActiveRef.current = false;
      emittingSelfRef.current = false;
      lastEmittedRef.current = null;
      coalescer?.cancel();
    };
  }, []);

  const rangeSpan = max - min || 1;
  const hasZeroCenter = min < 0 && max > 0;
  const zeroPct = hasZeroCenter ? ((0 - min) / rangeSpan) * 100 : 0;

  const initialValue = liveSource ? liveSource.store.getFrame(liveSource.id) : value;
  const initialDefaultValueRef = useRef(initialValue);
  const pct = Math.max(0, Math.min(100, ((initialValue - min) / rangeSpan) * 100));
  const { leftPct, widthPct } = computeSliderFillBounds(pct, hasZeroCenter, zeroPct);
  const formatted = formatSliderValue(initialValue, step, hasZeroCenter, unit);
  const lastFormattedRef = useRef(formatted);

  const applyVisualValue = useCallback(
    (nextVal: number, syncInputElement: boolean) => {
      const safe = Number.isFinite(nextVal) ? nextVal : min;
      const nextPct = Math.max(0, Math.min(100, ((safe - min) / rangeSpan) * 100));
      const bounds = computeSliderFillBounds(nextPct, hasZeroCenter, zeroPct);
      if (fillRef.current) {
        fillRef.current.style.left = `${bounds.leftPct}%`;
        fillRef.current.style.width = `${bounds.widthPct}%`;
      }
      const nextFormatted = formatSliderValue(safe, step, hasZeroCenter, unit);
      if (nextFormatted !== lastFormattedRef.current) {
        lastFormattedRef.current = nextFormatted;
        if (valueTextRef.current) {
          valueTextRef.current.textContent = nextFormatted;
        }
        if (inputRef.current) {
          inputRef.current.setAttribute('aria-valuetext', nextFormatted);
        }
      }
      if (syncInputElement && inputRef.current && !isInputGuardActive()) {
        inputRef.current.value = String(safe);
      }
    },
    [hasZeroCenter, isInputGuardActive, min, rangeSpan, step, unit, zeroPct]
  );

  // Sync controlled prop updates (reset / undo / redo / external state).
  // Authoritative external value changes override an active interaction and cancel any queued emission.
  useLayoutEffect(() => {
    const prevProp = prevPropValueRef.current;
    prevPropValueRef.current = value;
    if (liveSource) return;
    const propChanged = !Object.is(value, prevProp);
    const isExternalOverride =
      propChanged &&
      (lastEmittedRef.current === null || !Object.is(value, lastEmittedRef.current));
    if (isExternalOverride) {
      coalescerRef.current?.cancel();
      draggingRef.current = false;
      keyboardActiveRef.current = false;
      lastEmittedRef.current = null;
      applyVisualValue(value, true);
      return;
    }
    if (isInputGuardActive()) return;
    applyVisualValue(value, true);
  }, [applyVisualValue, isInputGuardActive, liveSource, value]);

  // Direct-DOM per-rAF live subscription (60/120/144Hz, zero React re-renders).
  // Authoritative external updates (Undo / Redo / Reset) cancel in-flight drags/repeats and snap immediately.
  useEffect(() => {
    if (!liveSource) return;
    if (!isInputGuardActive()) {
      applyVisualValue(liveSource.store.getFrame(liveSource.id), true);
    }
    if (!liveSource.active) return;
    return liveSource.store.subscribeFrame(liveSource.id, (nextVal, source) => {
      if (source === 'replace' || (source === 'patch' && !emittingSelfRef.current)) {
        coalescerRef.current?.cancel();
        draggingRef.current = false;
        keyboardActiveRef.current = false;
        lastEmittedRef.current = null;
        applyVisualValue(nextVal, true);
        return;
      }
      if (!isInputGuardActive()) {
        applyVisualValue(nextVal, true);
      }
    });
  }, [applyVisualValue, isInputGuardActive, liveSource]);

  const handleDragStart = useCallback(() => {
    if (readOnly) return;
    draggingRef.current = true;
  }, [readOnly]);

  const handleInput = useCallback(
    (e: React.FormEvent<HTMLInputElement>) => {
      const next = parseFloat(e.currentTarget.value);
      if (!Number.isFinite(next)) return;
      applyVisualValue(next, false);
      coalescerRef.current?.push(next);
    },
    [applyVisualValue]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (readOnly) return;
      // If the user invokes global Undo/Redo while holding a drag or arrow repeat,
      // cancel queued pre-undo emissions before the shortcut bubbles to App.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        coalescerRef.current?.cancel();
        draggingRef.current = false;
        keyboardActiveRef.current = false;
        lastEmittedRef.current = null;
        if (!liveSource) {
          applyVisualValue(prevPropValueRef.current, true);
        }
        return;
      }
      const cur = parseFloat(e.currentTarget.value);
      const next = computeSliderKeyboardStep(e.key, cur, min, max, step);
      if (next === null) return;
      e.preventDefault();
      keyboardActiveRef.current = true;
      e.currentTarget.value = String(next);
      applyVisualValue(next, false);
      coalescerRef.current?.push(next);
    },
    [applyVisualValue, liveSource, max, min, readOnly, step]
  );

  const finishInput = useCallback(() => {
    coalescerRef.current?.flush();
    keyboardActiveRef.current = false;
    // A frame skipped while editing may be the last one published for a steady pose.
    if (liveSource?.active && !draggingRef.current) {
      applyVisualValue(liveSource.store.getFrame(liveSource.id), true);
    }
  }, [applyVisualValue, liveSource]);

  const handleRelease = useCallback(() => {
    draggingRef.current = false;
    finishInput();
  }, [finishInput]);

  const handleKeyUp = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key && !isSliderKeyboardKey(e.key)) return;
    finishInput();
  }, [finishInput]);

  return (
    <div ref={ref} data-parameter={parameterId} tabIndex={parameterId && readOnly ? -1 : undefined} className="group py-1.5" data-tooltip={readOnly ? t.sliderPhysicsTip : undefined}>
      <div className="flex items-baseline justify-between gap-2 mb-1">
        <div className="flex items-baseline gap-1.5 min-w-0">
          <span className="text-[12px] font-medium truncate text-[var(--md-sys-color-on-surface)]">
            {label}
          </span>
          {sublabel && (
            <span className="text-[10px] truncate text-[var(--md-sys-color-on-surface-variant)] opacity-75">
              {sublabel}
            </span>
          )}
        </div>
        <span
          ref={valueTextRef}
          className="font-mono-num text-[11px] font-medium px-1.5 py-0.5 rounded-md shrink-0"
          style={{
            background: 'var(--md-sys-color-surface-container-high)',
            color: readOnly
              ? 'var(--md-sys-color-secondary)'
              : 'var(--md-sys-color-on-surface)',
          }}
        >
          {formatted}
        </span>
      </div>

      <div className="relative flex items-center h-5">
        {/* Visual MD3 active track behind transparent range track */}
        <div
          className="pointer-events-none absolute left-0 right-0 h-[6px] rounded-full overflow-hidden"
          style={{ background: 'var(--md-sys-color-surface-container-highest)' }}
        >
          <div
            ref={fillRef}
            className="absolute top-0 bottom-0 rounded-full"
            style={{
              left: `${leftPct}%`,
              width: `${widthPct}%`,
              background: readOnly
                ? 'var(--md-sys-color-secondary)'
                : 'var(--md-sys-color-primary)',
              opacity: readOnly ? 0.8 : 1,
            }}
          />
        </div>

        {/* Apple HIG center zero-detent tick */}
        {hasZeroCenter && (
          <div
            className="pointer-events-none absolute w-[2px] h-2.5 rounded-full"
            style={{
              left: `calc(${zeroPct}% - 1px)`,
              background: 'var(--md-sys-color-outline)',
              opacity: 0.45,
            }}
          />
        )}

        <input
          ref={inputRef}
          type="range"
          aria-label={label}
          aria-valuetext={formatted}
          className="studio-slider studio-slider--overlay relative z-10"
          min={min}
          max={max}
          step="any"
          defaultValue={initialDefaultValueRef.current}
          disabled={readOnly}
          onPointerDown={handleDragStart}
          onTouchStart={handleDragStart}
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          onPointerUp={handleRelease}
          onPointerCancel={handleRelease}
          onTouchEnd={handleRelease}
          onTouchCancel={handleRelease}
          onKeyUp={handleKeyUp}
          onBlur={handleRelease}
          style={{
            opacity: readOnly ? 0.55 : 1,
            cursor: readOnly ? 'default' : 'pointer',
          }}
        />
      </div>
    </div>
  );
});
