import { useRef } from 'react';

const empty = Symbol('uninitialized');

/** Stable handle for long-lived animation and bridge callbacks. */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

export function useLazyRef<T>(factory: () => T) {
  const ref = useRef<T | typeof empty>(empty);
  if (ref.current === empty) ref.current = factory();
  return ref as React.RefObject<T>;
}
