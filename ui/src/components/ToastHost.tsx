import { useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, Copy, Info, X, XCircle } from 'lucide-react';
import { subscribeToasts, type ToastItem } from '../lib/toast';
import { DownloadCenter } from './DownloadCenter';

/**
 * Renders app-wide toasts (see `lib/toast.ts`) fixed at the bottom-right.
 * Mounted once at the root (`main.tsx`) so every view - chat, explorer,
 * preview panel - shares the same notification stack.
 */
export function ToastHost() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const timers = useRef<Map<number, number>>(new Map());

  const scheduleDismiss = (id: number, ttl: number) => {
    const existing = timers.current.get(id);
    if (existing) window.clearTimeout(existing);
    const timer = window.setTimeout(() => {
      timers.current.delete(id);
      setItems((prev) => prev.filter((t) => t.id !== id));
    }, ttl);
    timers.current.set(id, timer);
  };

  useEffect(() => {
    const unsubscribe = subscribeToasts((item) => {
      setItems((prev) => [...prev.slice(-3), item]);
      const ttl = item.kind === 'error' ? 10000 : 5200;
      scheduleDismiss(item.id, ttl);
    });
    const map = timers.current;
    return () => {
      unsubscribe();
      map.forEach((timer) => window.clearTimeout(timer));
      map.clear();
    };
  }, []);

  const dismiss = (id: number) => {
    const timer = timers.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
    setItems((prev) => prev.filter((t) => t.id !== id));
  };

  const pauseTimer = (id: number) => {
    const timer = timers.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
  };

  const copyToast = async (item: ToastItem) => {
    const text = item.description ? `${item.title}\n${item.description}` : item.title;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedId(item.id);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === item.id ? null : cur));
    }, 1500);
  };

  return (
    <div
      className="fixed bottom-4 right-4 z-[1200] flex flex-col gap-2 pointer-events-none"
      role="status"
      aria-live="polite"
    >
      <DownloadCenter />
      {items.map((item) => {
        const Icon =
          item.kind === 'success' ? CheckCircle2 : item.kind === 'error' ? XCircle : Info;
        const color =
          item.kind === 'success'
            ? 'var(--success)'
            : item.kind === 'error'
              ? 'var(--error)'
              : 'var(--brand-text)';
        const isCopied = copiedId === item.id;
        return (
          <div
            key={item.id}
            className="vcore-toast pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3 py-2.5 shadow-xl max-w-[440px]"
            style={{
              background: 'var(--bg-popover)',
              borderColor: 'var(--border-strong)',
              boxShadow: 'var(--oc-elevation-floating)',
            }}
            onMouseEnter={() => pauseTimer(item.id)}
            onMouseLeave={() => scheduleDismiss(item.id, item.kind === 'error' ? 6000 : 3500)}
          >
            <Icon size={15} className="shrink-0 mt-0.5" style={{ color }} />
            <div className="min-w-0 flex-1 select-text">
              <div className="text-[12px] font-semibold leading-4 break-words" style={{ color: 'var(--text)' }}>
                {item.title}
              </div>
              {item.description && (
                <div
                  className="text-[11px] leading-[1.45] mt-0.5 break-words"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {item.description}
                </div>
              )}
            </div>
            <div className="flex items-center gap-0.5 shrink-0 -mr-1 -mt-0.5">
              <button
                type="button"
                className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
                style={{ color: isCopied ? 'var(--success)' : 'var(--text-muted)' }}
                title={isCopied ? 'Copied!' : 'Copy message'}
                aria-label="Copy notification message"
                onClick={(e) => {
                  e.stopPropagation();
                  void copyToast(item);
                }}
              >
                {isCopied ? <Check size={12} /> : <Copy size={12} />}
              </button>
              <button
                type="button"
                className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
                style={{ color: 'var(--text-muted)' }}
                title="Dismiss"
                aria-label="Dismiss notification"
                onClick={(e) => {
                  e.stopPropagation();
                  dismiss(item.id);
                }}
              >
                <X size={12} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
