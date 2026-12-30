import { useCommittedRef } from '../../lib/use-committed-ref';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { PANEL_SPRING_DURATION, Spring, prefersReducedMotion } from '../../lib/motion';

interface CollapsibleWidthProps {
  /** Logical open state; toggles animate the width between `width` and 0. */
  open: boolean;
  /** Full docked width in px. */
  width: number;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  innerClassName?: string;
  innerStyle?: CSSProperties;
  /**
   * Render both wrappers as `display: contents` so children participate
   * directly in the parent flex row (used when a right panel is maximized).
   */
  passThrough?: boolean;
  /** Dim inner content as the pane collapses (OpenCode docked sidebar scrim). */
  fade?: boolean;
  ariaHidden?: boolean;
  /** Optional external refs to the animated wrapper / fixed-width inner box. */
  wrapRef?: RefObject<HTMLDivElement | null>;
  innerRef?: RefObject<HTMLDivElement | null>;
  /** Keep children mounted while closed (hidden) so internal state survives. */
  retain?: boolean;
}

/**
 * Dockable panel wrapper with an interruptible spring width animation.
 * The wrapper clips and animates its width while the inner content keeps its
 * full `width` (so text never reflows during the slide). Closing keeps the
 * pane mounted until the spring settles at 0, then unmounts it. Dragging a
 * splitter updates `width` directly without animation.
 */
export function CollapsibleWidth({
  open,
  width,
  children,
  className,
  style,
  innerClassName,
  innerStyle,
  passThrough = false,
  fade = true,
  ariaHidden,
  wrapRef: externalWrapRef,
  innerRef: externalInnerRef,
  retain = false,
}: CollapsibleWidthProps) {
  const { mounted, wrapRef, innerRef } = useCollapsibleWidth(open, width, fade && !passThrough, passThrough);
  const attachWrap = useCallback(
    (el: HTMLDivElement | null) => {
      wrapRef.current = el;
      if (externalWrapRef) externalWrapRef.current = el;
    },
    [wrapRef, externalWrapRef]
  );
  const attachInner = useCallback(
    (el: HTMLDivElement | null) => {
      innerRef.current = el;
      if (externalInnerRef) externalInnerRef.current = el;
    },
    [innerRef, externalInnerRef]
  );
  if (!mounted && !retain) return null;

  const hidden = !mounted && retain;
  const wrapperStyle: CSSProperties = hidden
    ? { display: 'none' }
    : passThrough
      ? { display: 'contents' }
      : { ...style };
  const innerCombined: CSSProperties = passThrough
    ? { display: 'contents' }
    : { width: `${width}px`, ...innerStyle };

  return (
    <div
      ref={attachWrap}
      className={passThrough ? className : `${className ?? ''} overflow-hidden`.trim()}
      style={wrapperStyle}
      aria-hidden={(!open || ariaHidden) || undefined}
      inert={!open || undefined}
    >
      <div ref={attachInner} className={innerClassName} style={innerCombined}>
        {children}
      </div>
    </div>
  );
}

function useCollapsibleWidth(open: boolean, width: number, fade: boolean, resyncKey: unknown) {
  const reduced = prefersReducedMotion();
  const reducedRef = useCommittedRef(reduced);

  const [mounted, setMounted] = useState<boolean>(open);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const springRef = useRef<Spring | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastTsRef = useRef(0);
  const flyingRef = useRef(false);
  const widthRef = useCommittedRef(width);
  const fadeRef = useCommittedRef(fade);

  const apply = useCallback((value: number) => {
    const wrap = wrapRef.current;
    const inner = innerRef.current;
    const w = widthRef.current;
    const clamped = Math.min(Math.max(value, 0), w);
    if (wrap) wrap.style.width = `${clamped}px`;
    if (inner) {
      if (fadeRef.current) {
        const progress = w > 0 ? clamped / w : 0;
        inner.style.opacity = `${0.35 + 0.65 * progress}`;
      } else {
        inner.style.opacity = '';
      }
    }
  }, [widthRef, fadeRef]);

  const stop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    flyingRef.current = false;
  }, []);

  const kick = useCallback(() => {
    if (rafRef.current !== null || reducedRef.current) return;
    lastTsRef.current = performance.now();
    const frame = (ts: number) => {
      rafRef.current = null;
      const spring = springRef.current;
      if (!spring) {
        flyingRef.current = false;
        return;
      }
      const dt = Math.min(0.1, Math.max(0, (ts - lastTsRef.current) / 1000));
      lastTsRef.current = ts;
      apply(spring.step(dt));
      if (spring.resting) {
        flyingRef.current = false;
        apply(spring.target);
        if (spring.target <= 0.01) setMounted(false);
        return;
      }
      rafRef.current = requestAnimationFrame(frame);
    };
    rafRef.current = requestAnimationFrame(frame);
  }, [reducedRef, apply]);

  const [prevOpenProp, setPrevOpenProp] = useState(open);
  const [prevReducedProp, setPrevReducedProp] = useState(reduced);
  if (prevOpenProp !== open || prevReducedProp !== reduced) {
    setPrevOpenProp(open);
    setPrevReducedProp(reduced);
    if (reduced) {
      if (mounted !== open) setMounted(open);
    } else if (open && !mounted) {
      setMounted(true);
    }
  }

  useLayoutEffect(() => {
    if (reduced) {
      stop();
      springRef.current?.snap(open ? width : 0);
      apply(open ? width : 0);
      return;
    }

    if (open) {
      if (!springRef.current) {
        const spring = Spring.fromDuration(0, PANEL_SPRING_DURATION, 0);
        springRef.current = spring;
        spring.snap(0);
        apply(0);
        spring.set(width);
        flyingRef.current = true;
        kick();
        return;
      }
      const spring = springRef.current;
      if (flyingRef.current) {
        spring.set(width);
        // Make sure the DOM carries the current animated width before the next
        // frame (especially the first commit after mounting from closed).
        apply(spring.value);
        kick();
      } else {
        // Splitter drags and initial docks resize 1:1 without animation.
        spring.snap(width);
        apply(width);
      }
      return;
    }

    if (!mounted) {
      apply(0);
      return;
    }
    let spring = springRef.current;
    if (!spring) {
      spring = Spring.fromDuration(width, PANEL_SPRING_DURATION, 0);
      springRef.current = spring;
      spring.snap(width);
    }
    if (!flyingRef.current) {
      if (Math.abs(spring.value - width) > 0.5) spring.snap(width);
      apply(width);
    } else {
      apply(spring.value);
    }
    spring.set(0);
    flyingRef.current = true;
    kick();
  }, [open, width, mounted, reduced, resyncKey, apply, kick, stop]);

  useEffect(
    () => () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    },
    []
  );

  return { mounted, wrapRef, innerRef };
}
