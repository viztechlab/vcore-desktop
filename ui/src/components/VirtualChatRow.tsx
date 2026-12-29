import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { DisplayCache } from '../lib/performance-mode';

const heights = new DisplayCache<number>(4000);
const callbacks = new WeakMap<Element, (show: boolean) => void>();
const observers = new WeakMap<Element, IntersectionObserver>();
const measure = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const el = entry.target as HTMLElement;
    const h = entry.borderBoxSize[0]?.blockSize || entry.contentRect.height;
    if (h > 0 && el.dataset.measure) heights.set(el.dataset.measure, h);
  }
});

// Lightweight anchors stay in document flow for the minimap, search and replies.
// Keep interactive rows mounted after a click (drafts, menus, media and selection).
export function VirtualChatRow({
  id,
  cacheKey,
  estimate,
  render,
  keep,
}: {
  id: string;
  cacheKey: string;
  estimate: number;
  render: () => ReactNode;
  keep: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const pinned = useRef(false);
  const height = useRef(heights.get(cacheKey) ?? estimate);
  const mounted = visible || keep || pinned.current;
  useLayoutEffect(() => {
    const el = ref.current!;
    const root = el.closest('[data-chat-scroll]') || document.documentElement;
    const observer =
      observers.get(root) ??
      new IntersectionObserver(
        (entries) => {
          for (const entry of entries) callbacks.get(entry.target)?.(entry.isIntersecting);
        },
        { root, rootMargin: '950px 0px' },
      );
    observers.set(root, observer);
    callbacks.set(el, (show) => {
      if (
        !show &&
        (el.contains(document.activeElement) ||
          window.getSelection()?.containsNode(el, true) ||
          Array.from(el.querySelectorAll('audio,video')).some((node) => !(node as HTMLMediaElement).paused))
      )
        return;
      if (!show && el.firstElementChild) height.current = el.getBoundingClientRect().height;
      setVisible(show);
    });
    const reveal = () => flushSync(() => setVisible(true));
    el.addEventListener('vcore:reveal', reveal);
    observer.observe(el);
    return () => {
      observer?.unobserve(el);
      callbacks.delete(el);
      el.removeEventListener('vcore:reveal', reveal);
    };
  }, []);
  useLayoutEffect(() => {
    if (!mounted) return;
    const el = ref.current!;
    measure.observe(el);
    return () => measure.unobserve(el);
  }, [mounted]);
  return (
    <div
      ref={ref}
      data-measure={mounted ? cacheKey : undefined}
      data-virtual-id={id}
      data-message-id={mounted ? undefined : id}
      className="flow-root"
      onPointerDown={() => {
        pinned.current = true;
      }}
      style={mounted ? undefined : { height: height.current }}
    >
      {mounted && render()}
    </div>
  );
}
