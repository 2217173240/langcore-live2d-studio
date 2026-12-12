import { useCallback, useRef, useState } from 'react';

const empty = Symbol('uninitialized');

/** Stable handle for long-lived animation and bridge callbacks. */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/** Bridge and animation callbacks must see a device change before React renders its status. */
export function useLiveState<T>(initial: T | (() => T)) {
  const [value, render] = useState(initial);
  const ref = useRef(value);
  const set = useCallback((next: T) => {
    ref.current = next;
    render(next);
  }, []);
  return [value, set, ref] as const;
}

export function useLazyRef<T>(factory: () => T) {
  const ref = useRef<T | typeof empty>(empty);
  if (ref.current === empty) ref.current = factory();
  return ref as React.RefObject<T>;
}
