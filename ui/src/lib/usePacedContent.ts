import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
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

// Each message owns one animation clock. Only publish immutable display
// snapshots to React, so a discarded render cannot advance the clock.
class MessagePacer {
  private drip: DripState | null = null;
  private frame: number | null = null;
  private content = '';
  private streaming = false;
  private lastEmit = 0;
  private pending = false;
  private snapshot: PacedContent | null = null;
  private notify?: () => void;

  read = () => this.snapshot;

  subscribe = (notify: () => void) => {
    this.notify = notify;
    return () => { this.notify = undefined; };
  };

  private publish() {
    const text = this.drip?.shownText;
    const ink = this.streaming || this.drip?.phase === 'draining';
    if (text === undefined) {
      if (!this.snapshot) return;
      this.snapshot = null;
    } else {
      if (this.snapshot?.text === text && this.snapshot.ink === ink) return;
      this.snapshot = { text, ink };
    }
    this.notify?.();
  }

  cancel = () => {
    if (this.frame !== null) window.cancelAnimationFrame(this.frame);
    this.frame = null;
  };

  update(content: string, streaming: boolean) {
    this.content = content;
    this.streaming = streaming;
    if ((!this.drip && (!streaming || !content)) || prefersReducedMotion()) {
      this.finish();
      return;
    }
    const now = nowSeconds();
    if (!this.drip) this.drip = createDripState(content, now);
    else syncDripArrival(this.drip, content, now);
    this.publish();
    if (this.frame === null) this.frame = window.requestAnimationFrame(this.tick);
  }

  private finish() {
    this.cancel();
    this.drip = null;
    this.pending = false;
    this.publish();
  }

  private tick = (ts: number) => {
    this.frame = null;
    const d = this.drip;
    if (!d || prefersReducedMotion()) {
      this.finish();
      return;
    }
    const now = ts / 1000;
    const changed = stepDrip(d, this.content, this.streaming, now);
    if (d.phase === 'done') {
      this.finish();
      return;
    }
    const len = this.content.length;
    const interval = len > 6000 ? 1 / 24 : len > 2500 ? 1 / 40 : 0;
    if (changed || this.pending) {
      this.pending = changed && now - this.lastEmit < interval;
      if (!this.pending) {
        this.lastEmit = now;
        this.publish();
      }
    }
    if (this.pending || d.phase === 'draining' || d.cursor < len || d.shown < len) {
      this.frame = window.requestAnimationFrame(this.tick);
    }
  };
}

/**
 * Paces streaming assistant text on screen using the Causal Adaptive Drip
 * state machine (`stream-drip.ts`), ported from OpenCode desktop's
 * `line_reveal`. The raw `content` prop stays the unscaled source of truth;
 * only what is rendered is revealed progressively. Completed messages pass
 * straight through without scheduling animation frames.
 */
export function usePacedContent(content: string, streaming: boolean): PacedContent {
  const [pacer] = useState(() => new MessagePacer());
  const reportedRef = useRef<string | null>(null);
  const snapshot = useSyncExternalStore(pacer.subscribe, pacer.read, pacer.read);
  useLayoutEffect(() => {
    pacer.update(content, streaming);
  }, [pacer, content, streaming]);
  useLayoutEffect(() => pacer.cancel, [pacer]);
  const display = snapshot?.text ?? content;
  const ink = snapshot?.ink ?? false;

  // Tell the scroll container when paced text actually grew.
  useEffect(() => {
    if (reportedRef.current === null) {
      reportedRef.current = display;
      return;
    }
    if (display !== reportedRef.current) {
      reportedRef.current = display;
      if (ink) emitStreamGrowth();
    }
  }, [display, ink]);

  return { text: display, ink };
}
