/**
 * Tiny app-wide toast bus.
 *
 * Used where a result has nowhere to live in the layout itself - e.g. a file
 * download that finished in a folder the user picked in a native dialog. The
 * host component (`ToastHost`) subscribes and paints the stack bottom-right.
 */

export type ToastKind = 'success' | 'error' | 'info';

export interface ToastItem {
  id: number;
  kind: ToastKind;
  title: string;
  description?: string;
}

type Listener = (item: ToastItem) => void;

const listeners = new Set<Listener>();
let seq = 0;

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function pushToast(kind: ToastKind, title: string, description?: string): number {
  const item: ToastItem = { id: ++seq, kind, title, description };
  listeners.forEach((listener) => {
    try {
      listener(item);
    } catch {
      // A broken subscriber must never swallow the notification.
    }
  });
  return item.id;
}

export const toast = {
  success: (title: string, description?: string) => pushToast('success', title, description),
  error: (title: string, description?: string) => pushToast('error', title, description),
  info: (title: string, description?: string) => pushToast('info', title, description),
};
