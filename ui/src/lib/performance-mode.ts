import { useEffect, useSyncExternalStore } from 'react';
import { perfNative } from './tauri';

export type Mode = 'Balanced' | 'Performance' | 'Memory Saver';
const key = 'vcore.performance';
const defaults = {
  mode: 'Balanced' as Mode,
  virtual: true,
  animations: true,
  polling: true,
  previews: true,
  low: true,
};
let prefs = defaults;
try {
  prefs = { ...defaults, ...JSON.parse(localStorage.getItem(key) || '{}') };
} catch {}
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const usePerformance = () => useSyncExternalStore(subscribe, () => prefs);
export function changePerformance(change: Partial<typeof defaults>) {
  prefs = { ...prefs, ...change };
  localStorage.setItem(key, JSON.stringify(prefs));
  listeners.forEach((fn) => fn());
}
export const releaseCaches = () => window.dispatchEvent(new Event('vcore:release-caches'));
let hidden = false;
let realtimeUsers = 0;
// Never put pressure on the main renderer during a live call, screen share,
// audio recording, shared playback or streamed answer.
export function useRealtimeWork(active: boolean) {
  useEffect(() => {
    if (!active) return;
    realtimeUsers++;
    window.dispatchEvent(new Event('vcore:workload'));
    return () => {
      realtimeUsers--;
      window.dispatchEvent(new Event('vcore:workload'));
    };
  }, [active]);
}
export function startPerformance() {
  let timer = 0,
    generation = 0,
    lastTarget = '',
    blurredAt = Date.now();
  async function refresh() {
    const version = ++generation;
    clearTimeout(timer);
    const inactive = document.hidden || !!(await perfNative.hidden().catch(() => false));
    if (version !== generation) return;
    const blurred = !document.hasFocus();
    if (!blurred) blurredAt = Date.now();
    const delay = prefs.mode === 'Memory Saver' ? 5000 : 60000;
    const elapsed = Date.now() - blurredAt;
    const low =
      !realtimeUsers &&
      prefs.low &&
      prefs.mode !== 'Performance' &&
      (inactive || (blurred && elapsed >= delay));
    const enabled = prefs.low && prefs.mode !== 'Performance';
    const target = String(low) + String(enabled);
    if (target !== lastTarget) {
      lastTarget = target;
      void perfNative.target(low, enabled).catch(() => {
        lastTarget = '';
      });
    }
    const wasHidden = hidden;
    hidden = inactive;
    const root = document.documentElement;
    root.toggleAttribute('data-visual-idle', prefs.animations && hidden);
    root.toggleAttribute('data-visual-saver', prefs.animations && prefs.mode === 'Memory Saver');
    if (hidden !== wasHidden) window.dispatchEvent(new Event('vcore:visibility'));
    if (blurred || hidden)
      timer = window.setTimeout(refresh, Math.min(10000, elapsed < delay ? delay - elapsed : 10000));
  }
  window.addEventListener('blur', () => {
    blurredAt = Date.now();
    void refresh();
  });
  window.addEventListener('focus', refresh);
  window.addEventListener('vcore:workload', refresh);
  window.addEventListener('vcore:native-visibility', () => {
    clearTimeout(resize);
    resize = window.setTimeout(refresh, 100);
  });
  document.addEventListener('visibilitychange', refresh);
  let resize = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resize);
    resize = window.setTimeout(refresh, 160);
  });
  subscribe(refresh);
  void refresh();
}

// Only cosmetic badges and sidebar lists. Terminal readers, calls, signaling,
// agent streams, approval and delivery timers stay on their existing paths.
export function badgeTimer(task: () => void, ms: number) {
  let id = 0;
  const schedule = () => {
    clearTimeout(id);
    const slow = prefs.polling && prefs.mode !== 'Performance';
    const interval =
      slow && hidden ? Math.max(30000, ms * 4) : slow && prefs.mode === 'Memory Saver' ? ms * 2 : ms;
    id = window.setTimeout(() => {
      schedule();
      task();
    }, interval);
  };
  const sync = () => {
    schedule();
    if (!hidden) task();
  };
  const off = subscribe(schedule);
  window.addEventListener('vcore:visibility', sync);
  schedule();
  return () => {
    clearTimeout(id);
    off();
    window.removeEventListener('vcore:visibility', sync);
  };
}

// Regenerable values only. Bounds apply to RAM, never to workspace files.
export class DisplayCache<V> extends Map<string, V> {
  private used = 0;
  constructor(
    private limit: number,
    private budget = Infinity,
    private cost: (v: V) => number = () => 1,
  ) {
    super();
    window.addEventListener('vcore:release-caches', () => this.clear());
  }
  override clear() {
    super.clear();
    this.used = 0;
  }
  override delete(k: string) {
    const v = super.get(k);
    if (v !== undefined) this.used -= this.cost(v);
    return super.delete(k);
  }
  override get(k: string) {
    const v = super.get(k);
    if (v !== undefined) {
      super.delete(k);
      super.set(k, v);
    }
    return v;
  }
  override set(k: string, v: V) {
    this.delete(k);
    const size = this.cost(v);
    if (size > this.budget) return this;
    this.used += size;
    super.set(k, v);
    while (this.size > this.limit || this.used > this.budget) this.delete(this.keys().next().value!);
    return this;
  }
}
