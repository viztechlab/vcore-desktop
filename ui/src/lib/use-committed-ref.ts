import { useLayoutEffect, useRef } from 'react';

/** Keep long-lived event handlers in sync with the last committed render. */
export function useCommittedRef<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
