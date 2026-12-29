import { useCallback, useEffect, useReducer, useRef } from 'react';
import {
  createDripState,
  stepDrip,
  syncDripArrival,
  type DripState,
} from './stream-drip';
import { emitStreamGrowth } from './stream-growth';

export interface PacedContent {
  /** Markdown-safe prefix to render (equals `content` once pacing settles). */
  text: string;
  /** True while the live ink fade should be shown. */
  ink: boolean;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function nowSeconds(): number {
  return (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
}

/**
 * Paces streaming assistant text on screen using the Causal Adaptive Drip
 * state machine (`stream-drip.ts`), ported from OpenCode desktop's
 * `line_reveal`. The raw `content` prop stays the unscaled source of truth;
 * only what is rendered is revealed progressively. Completed messages pass
 * straight through with zero overhead.
 */
export function usePacedContent(content: string, streaming: boolean): PacedContent {
  const dripRef = useRef<DripState | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastEmitRef = useRef(0);
  const pendingEmitRef = useRef(false);
  const reportedRef = useRef<string | null>(null);
  const pacedRef = useRef(false);
  const [, force] = useReducer((n: number) => n + 1, 0);

  const latestRef = useRef({ content, streaming });
  latestRef.current = { content, streaming };

  const reduced = Boolean((streaming || dripRef.current) && prefersReducedMotion());

  if (reduced) {
    dripRef.current = null;
  } else {
    const d = dripRef.current;
    const now = nowSeconds();
    if (streaming) {
      if (!d) {
        if (content.length > 0) dripRef.current = createDripState(content, now);
      } else if (d.phase === 'done') {
        // A previously settled drip started streaming again: restart cleanly.
        dripRef.current = createDripState(content, now);
      } else {
        syncDripArrival(d, content, now);
      }
    } else if (d && d.phase !== 'done') {
      // Flush any last arrival before the status flipped so the drain reaches it.
      syncDripArrival(d, content, now);
    }
  }

  const drip = dripRef.current;
  let display = content;
  let ink = false;
  if (!reduced && drip && drip.phase !== 'done') {
    display = drip.shownText;
    ink = streaming || drip.phase === 'draining';
  }
  pacedRef.current = ink;

  const schedule = useCallback(() => {
    if (rafRef.current !== null) return;
    const loop = (ts: number) => {
      rafRef.current = null;
      const d = dripRef.current;
      if (!d) return;
      const latest = latestRef.current;
      if (prefersReducedMotion()) {
        dripRef.current = null;
        pendingEmitRef.current = false;
        force();
        return;
      }
      const now = ts / 1000;
      const changed = stepDrip(d, latest.content, latest.streaming, now);
      if (d.phase === 'done') {
        if (!latest.streaming) dripRef.current = null;
        pendingEmitRef.current = false;
        force();
        return;
      }
      let needsFrame = false;
      if (changed) {
        const len = latest.content.length;
        const minInterval = len > 6000 ? 1 / 24 : len > 2500 ? 1 / 40 : 0;
        if (minInterval === 0 || now - lastEmitRef.current >= minInterval) {
          lastEmitRef.current = now;
          pendingEmitRef.current = false;
          force();
        } else {
          pendingEmitRef.current = true;
          needsFrame = true;
        }
      } else if (pendingEmitRef.current) {
        lastEmitRef.current = now;
        pendingEmitRef.current = false;
        force();
      }
      const pending =
        needsFrame ||
        d.phase === 'draining' ||
        (latest.streaming && (d.cursor < latest.content.length || d.shown < latest.content.length));
      if (pending) rafRef.current = window.requestAnimationFrame(loop);
    };
    rafRef.current = window.requestAnimationFrame(loop);
  }, []);

  // Restart the frame loop after any render that produced new text or status.
  useEffect(() => {
    if (reduced) return;
    const d = dripRef.current;
    if (!d || d.phase === 'done') return;
    schedule();
  });

  // Always cancel on unmount.
  useEffect(
    () => () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    },
    []
  );

  // Tell the scroll container when paced text actually grew.
  useEffect(() => {
    if (reportedRef.current === null) {
      reportedRef.current = display;
      return;
    }
    if (display !== reportedRef.current) {
      reportedRef.current = display;
      if (ink || pacedRef.current) emitStreamGrowth();
    }
  }, [display, ink]);

  return { text: display, ink };
}
