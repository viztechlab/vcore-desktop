import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

/**
 * Click-and-drag horizontal scrolling for a rail, plus which edges still
 * have content hidden behind them.
 *
 * Mirrors the pan pattern in RoomCinema: native touch scrolling is left
 * alone, mouse dragging only starts scrolling once the pointer moves past
 * a 4px threshold, and the click that follows a real drag is swallowed so
 * releasing over a card never activates it by accident.
 */
export function useDragScrollX() {
  const ref = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startLeft: number;
    moved: boolean;
  } | null>(null);
  const swallowClick = useRef(false);
  const measureRef = useRef<() => void>(() => {});
  const [fadeLeft, setFadeLeft] = useState(false);
  const [fadeRight, setFadeRight] = useState(false);

  function measure() {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setFadeLeft(el.scrollLeft > 1);
    setFadeRight(max > 1 && el.scrollLeft < max - 1);
  }
  measureRef.current = measure;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const run = () => measureRef.current();
    run();
    const raf = window.requestAnimationFrame(run);
    const ro = new ResizeObserver(run);
    ro.observe(el);
    // Card counts change (library loads/rescans) without the rail resizing.
    const mo = new MutationObserver(run);
    mo.observe(el, { childList: true, subtree: true });
    el.addEventListener('scroll', run, { passive: true });
    return () => {
      window.cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      el.removeEventListener('scroll', run);
    };
  }, []);

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startLeft: e.currentTarget.scrollLeft,
      moved: false,
    };
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    if (!drag.moved) {
      if (Math.abs(dx) < 4) return;
      drag.moved = true;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* pointer already gone */
      }
    }
    e.currentTarget.scrollLeft = drag.startLeft - dx;
  }

  function endDrag(e: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* pointer already gone */
    }
    if (!drag.moved) return;
    swallowClick.current = true;
    window.setTimeout(() => {
      swallowClick.current = false;
    }, 0);
  }

  function onClickCapture(e: React.MouseEvent<HTMLDivElement>) {
    if (!swallowClick.current) return;
    swallowClick.current = false;
    e.preventDefault();
    e.stopPropagation();
  }

  return {
    // Re-measure on every render too (cheap, state-guarded by React):
    // the rail's cards arrive async after mount, so mount-only effects can
    // miss the first layout and leave both fades stuck off.
    ref: (el: HTMLDivElement | null) => {
      ref.current = el;
      if (el) measure();
    },
    fadeLeft,
    fadeRight,
    handlers: { onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag, onClickCapture },
  };
}

/** Edge fade hint for a horizontal rail: visible only while content hides behind that edge. */
export function RailFade({ side, show }: { side: 'left' | 'right'; show: boolean }) {
  if (!show) return null;
  return <div aria-hidden="true" className={`al-rail-fade al-rail-fade-${side}`} />;
}
