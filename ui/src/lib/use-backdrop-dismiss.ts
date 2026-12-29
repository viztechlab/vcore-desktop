import { useCallback, useRef } from 'react';
import type { MouseEvent } from 'react';

/**
 * Backdrop dismissal that survives a text selection.
 *
 * Closing a dialog from a plain `onClick` on its overlay is wrong: press
 * INSIDE the panel, drag to select text, release over the backdrop. The
 * browser dispatches that click on the nearest common ancestor of press and
 * release - the backdrop - so `e.target === e.currentTarget` is true and the
 * dialog closes mid-drag, taking the selection with it.
 *
 * Only a press that STARTS on the backdrop may close it.
 *
 *   const backdrop = useBackdropDismiss(onClose);
 *   return <div className="fixed inset-0 ..." {...backdrop}>...</div>;
 */
export function useBackdropDismiss(onClose: () => void) {
  const armed = useRef(false);
  const onMouseDown = useCallback((e: MouseEvent) => {
    armed.current = e.target === e.currentTarget;
  }, []);
  const onClick = useCallback(
    (e: MouseEvent) => {
      const close = armed.current && e.target === e.currentTarget;
      armed.current = false;
      if (close) onClose();
    },
    [onClose],
  );
  return { onMouseDown, onClick };
}
