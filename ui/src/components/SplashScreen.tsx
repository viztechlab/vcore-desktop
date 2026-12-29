import { useEffect, useRef, useState } from 'react';

interface SplashScreenProps {
  ready: boolean;
}

const MIN_REVEAL_MS = 620;
const READY_HOLD_MS = 220;
const EXIT_DURATION_MS = 380;

export function SplashScreen({ ready }: SplashScreenProps) {
  const mountedAtRef = useRef<number>(Date.now());
  const [settled, setSettled] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    if (!ready) return;
    const elapsed = Date.now() - mountedAtRef.current;
    const settleDelay = Math.max(0, MIN_REVEAL_MS - elapsed);
    const exitDelay = settleDelay + READY_HOLD_MS;
    const goneDelay = exitDelay + EXIT_DURATION_MS;

    const tSettle = window.setTimeout(() => setSettled(true), settleDelay);
    const tExit = window.setTimeout(() => setExiting(true), exitDelay);
    const tGone = window.setTimeout(() => setGone(true), goneDelay);

    return () => {
      window.clearTimeout(tSettle);
      window.clearTimeout(tExit);
      window.clearTimeout(tGone);
    };
  }, [ready]);

  if (gone) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={settled ? 'VCORE Cowork ready' : 'Starting VCORE Cowork'}
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center select-none ${
        settled ? 'vc-splash-settled' : ''
      } ${exiting ? 'vc-splash-exiting' : ''}`}
      style={{
        background: 'var(--bg)',
        color: 'var(--text)',
        opacity: exiting ? 0 : 1,
        transform: exiting ? 'scale(1.022)' : 'scale(1)',
        transition: `opacity ${EXIT_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1), transform ${EXIT_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
        pointerEvents: exiting ? 'none' : 'auto',
      }}
    >
      <div className="w-14 h-14">
        <svg
          viewBox="0 0 100 100"
          fill="currentColor"
          className="w-full h-full overflow-visible"
          aria-hidden="true"
        >
          <polygon className="vc-splash-b1" points="0,12 21,12 33,48 23,76" />
          <polygon className="vc-splash-b2" points="52,12 73,12 48,88 27,88" />
          <polygon className="vc-splash-b3" points="78,12 99,12 92,32 71,32" />
          <polygon className="vc-splash-b4" points="59,68 87,68 80,88 52,88" />
        </svg>
      </div>

      <div className="vc-splash-word mt-5 flex items-center gap-2 text-xs tracking-wide">
        <span
          className="font-semibold uppercase tracking-[0.16em]"
          style={{ color: 'var(--text)' }}
        >
          VCORE
        </span>
        <span style={{ color: 'var(--text-dim)' }} aria-hidden="true">
          ·
        </span>
        <span
          className="transition-colors duration-200"
          style={{ color: settled ? 'var(--success)' : 'var(--text-muted)' }}
        >
          {settled ? 'Ready' : 'Cowork'}
        </span>
      </div>
    </div>
  );
}
