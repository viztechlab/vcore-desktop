import { useEffect, useState } from 'react';

// Only run timers while their time-dependent content is visible.
export function useClock(active: boolean, intervalMs: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, intervalMs);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [active, intervalMs]);
  return now;
}
