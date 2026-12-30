import { useState } from 'react';

// Reset only this piece of state when its owner changes, without remounting
// the whole panel or committing a frame with the previous owner's value.
export function useKeyedState<T>(key: unknown, initial: T | (() => T)) {
  const [owner, setOwner] = useState(() => key);
  const [value, setValue] = useState(initial);
  if (!Object.is(owner, key)) {
    setOwner(() => key);
    setValue(initial);
  }
  return [value, setValue] as const;
}
