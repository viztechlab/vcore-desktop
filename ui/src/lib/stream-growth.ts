/**
 * Tiny growth notifier so the chat scroll container can keep following a
 * streaming message whose text is paced locally (outside the parent React
 * state updates). Listeners only do work when the user is pinned to bottom.
 */

type Listener = () => void;

const listeners = new Set<Listener>();

export function subscribeStreamGrowth(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitStreamGrowth(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* listener errors must never break streaming */
    }
  }
}
