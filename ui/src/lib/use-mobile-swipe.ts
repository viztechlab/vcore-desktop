import { useEffect } from 'react';
import { useCommittedRef } from './use-committed-ref';

export interface MobileSwipeOptions {
  enabled: boolean;
  sidebarOpen: boolean;
  rightOpen: boolean;
  rightAllowed: boolean;
  previewOpen: boolean;
  onOpenSidebar: () => void;
  onCloseSidebar: () => void;
  onOpenRight: () => void;
  onCloseRight: () => void;
}

const INTERACTIVE_SKIP_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [role="slider"], canvas, .cm-editor, .xterm, [data-no-swipe]';

function isInsideBlockingDialog(target: HTMLElement | null): boolean {
  let el: HTMLElement | null = target;
  while (el && el !== document.body) {
    if (el.getAttribute('role') === 'dialog' || el.getAttribute('aria-modal') === 'true') {
      // Allow swiping left to close the mobile navigation drawer itself.
      if (el.hasAttribute('data-mobile-sidebar')) return false;
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

function findHorizontalScroller(target: HTMLElement | null): HTMLElement | null {
  let el: HTMLElement | null = target;
  while (el && el !== document.body) {
    if (el.scrollWidth > el.clientWidth + 4) {
      const style = window.getComputedStyle(el);
      const ox = style.overflowX;
      if (ox === 'auto' || ox === 'scroll' || ox === 'overlay') {
        return el;
      }
    }
    el = el.parentElement;
  }
  return null;
}

/**
 * Mobile horizontal swipe navigation:
 * - Swipe left-to-right: closes the right panel if open, otherwise opens the left sidebar.
 * - Swipe right-to-left: closes the left sidebar if open, otherwise opens the right panel.
 *
 * Skips swipes over inputs, editors, canvases, modals, active text selections,
 * and horizontally scrollable containers (code blocks, tables, tab bars).
 */
export function useMobileSwipe(options: MobileSwipeOptions) {
  const optsRef = useCommittedRef(options);

  useEffect(() => {
    if (!options.enabled) return;

    let tracking = false;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let scroller: HTMLElement | null = null;
    let startScrollLeft = 0;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || e.defaultPrevented) {
        tracking = false;
        return;
      }
      const opts = optsRef.current;
      if (!opts.enabled || opts.previewOpen) {
        tracking = false;
        return;
      }
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (!target) {
        tracking = false;
        return;
      }
      if (target.closest(INTERACTIVE_SKIP_SELECTOR) || isInsideBlockingDialog(target)) {
        tracking = false;
        return;
      }
      const touch = e.touches[0];
      tracking = true;
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Date.now();
      scroller = findHorizontalScroller(target);
      startScrollLeft = scroller ? scroller.scrollLeft : 0;
    };

    const onTouchCancel = () => {
      tracking = false;
      scroller = null;
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!tracking || e.changedTouches.length !== 1) {
        tracking = false;
        return;
      }
      tracking = false;
      const touch = e.changedTouches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);
      const elapsed = Date.now() - startTime;

      if (absDx < 56 || absDx < absDy * 1.4 || elapsed > 650) {
        return;
      }

      const sel = window.getSelection();
      if (sel && sel.toString().length > 0) {
        return;
      }

      if (scroller) {
        const moved = Math.abs(scroller.scrollLeft - startScrollLeft) > 2;
        const canScrollDir =
          dx > 0
            ? startScrollLeft > 2
            : startScrollLeft + scroller.clientWidth < scroller.scrollWidth - 2;
        if (moved || canScrollDir) {
          return;
        }
      }

      const opts = optsRef.current;
      if (dx > 0) {
        // Left -> Right
        if (opts.rightOpen) {
          opts.onCloseRight();
        } else if (!opts.sidebarOpen) {
          opts.onOpenSidebar();
        }
      } else {
        // Right -> Left
        if (opts.sidebarOpen) {
          opts.onCloseSidebar();
        } else if (!opts.rightOpen && opts.rightAllowed) {
          opts.onOpenRight();
        }
      }
    };

    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchCancel, { passive: true });
    return () => {
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchCancel);
    };
  }, [options.enabled, optsRef]);
}
