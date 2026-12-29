import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Search } from 'lucide-react';
import type { MessageDto } from '../../lib/api';
import { MIN_RAIL_WIDTH } from './geometry';
import { buildMessageAnchors, type MessageAnchorItem } from './minimapUtils';
import './minimap.css';

const MAX_VISIBLE_DOTS = 22;

interface Props {
  messages: MessageDto[];
  containerWidth: number;
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
  onJump: (messageId: string) => void;
  onOpenSearch: () => void;
}

function fmtTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function fmtRangeHeader(items: MessageAnchorItem[], timeById: Map<string, string>): string {
  if (items.length === 0) return '';
  const tFirst = timeById.get(items[0].messageId);
  const tLast = timeById.get(items[items.length - 1].messageId);
  const first = tFirst ? new Date(tFirst) : null;
  const last = tLast ? new Date(tLast) : null;
  const day =
    first && !Number.isNaN(first.getTime())
      ? first.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
      : '';
  const t1 = first && !Number.isNaN(first.getTime()) ? fmtTime(tFirst) : '';
  const t2 = last && !Number.isNaN(last.getTime()) ? fmtTime(tLast) : '';
  if (day && t1 && t2) return `${day}, ${t1} - ${t2}`;
  if (day) return day;
  return `${items.length} turns`;
}

type HoverTarget =
  | { kind: 'item'; idx: number }
  | { kind: 'before' }
  | { kind: 'after' }
  | null;

export function MessageAnchorRail({
  messages,
  containerWidth,
  scrollContainerRef,
  onJump,
  onOpenSearch,
}: Props) {
  const anchors = useMemo(() => buildMessageAnchors(messages), [messages]);
  const timeById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of messages) {
      if (m.id && m.createdAt) map.set(m.id, m.createdAt);
    }
    return map;
  }, [messages]);
  const [windowStart, setWindowStart] = useState(0);
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const [hover, setHover] = useState<HoverTarget>(null);
  const clearTimerRef = useRef<number | null>(null);

  const total = anchors.length;

  // Track which turn is currently in view (Antigravity-style active rail dot).
  useEffect(() => {
    if (total === 0) {
      setActiveIdx(-1);
      return;
    }
    const container = scrollContainerRef?.current;
    if (!container) {
      setActiveIdx(total - 1);
      return;
    }
    let raf = 0;
    const computeActive = () => {
      raf = 0;
      const rect = container.getBoundingClientRect();
      // If pinned near bottom, highlight the latest turn.
      const distBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
      if (distBottom <= 24) {
        setActiveIdx(total - 1);
        return;
      }
      const threshold = rect.top + Math.min(180, rect.height * 0.35);
      const nodes = new Map<string, HTMLElement>();
      for (const el of container.querySelectorAll<HTMLElement>('[data-message-id]')) {
        const id = el.getAttribute('data-message-id');
        if (id) nodes.set(id, el);
      }
      let current = 0;
      for (let i = 0; i < anchors.length; i++) {
        const el = nodes.get(anchors[i].messageId);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= threshold) {
          current = i;
        } else {
          break;
        }
      }
      setActiveIdx(current);
    };
    const schedule = () => {
      if (!raf) raf = window.requestAnimationFrame(computeActive);
    };
    computeActive();
    container.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      container.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [anchors, total, scrollContainerRef]);

  // Keep the active turn inside the visible dot window.
  useEffect(() => {
    if (total <= MAX_VISIBLE_DOTS) {
      setWindowStart(0);
      return;
    }
    if (activeIdx >= 0) {
      setWindowStart((cur) => {
        const maxStart = total - MAX_VISIBLE_DOTS;
        const clamped = Math.max(0, Math.min(maxStart, cur));
        if (activeIdx < clamped) return activeIdx;
        if (activeIdx >= clamped + MAX_VISIBLE_DOTS) return Math.min(maxStart, activeIdx - MAX_VISIBLE_DOTS + 1);
        return clamped;
      });
    } else {
      setWindowStart(Math.max(0, total - MAX_VISIBLE_DOTS));
    }
  }, [total, activeIdx]);

  const cancelClear = useCallback(() => {
    if (clearTimerRef.current) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
  }, []);

  const scheduleClear = useCallback(() => {
    cancelClear();
    clearTimerRef.current = window.setTimeout(() => setHover(null), 140);
  }, [cancelClear]);

  useEffect(() => () => cancelClear(), [cancelClear]);

  if (containerWidth < MIN_RAIL_WIDTH || total === 0) return null;

  const clampedStart = total <= MAX_VISIBLE_DOTS ? 0 : Math.min(windowStart, total - MAX_VISIBLE_DOTS);
  const end = Math.min(total, clampedStart + MAX_VISIBLE_DOTS);
  const beforeItems = anchors.slice(0, clampedStart);
  const visibleItems = anchors.slice(clampedStart, end);
  const afterItems = anchors.slice(end);

  const renderGroupCard = (items: MessageAnchorItem[], position: 'top' | 'bottom') => (
    <div
      onMouseEnter={cancelClear}
      onMouseLeave={scheduleClear}
      className="fixed left-9 z-40 w-[320px] rounded-xl border p-3 shadow-2xl text-xs"
      style={{
        background: 'var(--bg-popover)',
        borderColor: 'var(--border-strong)',
        color: 'var(--text)',
        top: position === 'top' ? 64 : undefined,
        bottom: position === 'bottom' ? 88 : undefined,
      }}
    >
      <div className="font-semibold text-[12.5px]">{fmtRangeHeader(items, timeById)}</div>
      <div className="text-[11px] mb-2" style={{ color: 'var(--text-muted)' }}>
        {items.length} {items.length === 1 ? 'turn' : 'turns'}
      </div>
      <div className="max-h-60 overflow-y-auto space-y-0.5 pr-1">
        {items.map((item) => (
          <button
            key={item.messageId}
            type="button"
            onClick={() => {
              onJump(item.messageId);
              setHover(null);
            }}
            className="w-full flex items-center gap-2 px-1.5 py-1 rounded-md text-left hover:bg-[var(--bg-hover)] transition-colors"
          >
            <span className="text-[10.5px] font-mono shrink-0" style={{ color: 'var(--text-dim)' }}>
              {fmtTime(timeById.get(item.messageId)) || '··:··'}
            </span>
            <span className="truncate text-[11.5px]" style={{ color: 'var(--text)' }}>
              {item.question || 'Message'}
            </span>
          </button>
        ))}
      </div>
    </div>
  );

  const hoveredItem = hover?.kind === 'item' ? anchors[hover.idx] : null;

  return (
    <div
      className="absolute left-1.5 top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-1 select-none"
      onMouseEnter={cancelClear}
      onMouseLeave={scheduleClear}
    >
      {/* Search Q&A button */}
      <button
        type="button"
        onClick={onOpenSearch}
        title="Search messages"
        aria-label="Search messages"
        className="mb-1.5 p-1 rounded-md hover:bg-[var(--bg-hover)] transition-colors"
        style={{ color: 'var(--text-muted)' }}
      >
        <Search size={12} />
      </button>

      {/* Top overflow pill (older turns grouped) */}
      {beforeItems.length > 0 && (
        <button
          type="button"
          title={`${beforeItems.length} earlier turns`}
          onMouseEnter={() => {
            cancelClear();
            setHover({ kind: 'before' });
          }}
          onClick={() => setWindowStart((s) => Math.max(0, s - Math.floor(MAX_VISIBLE_DOTS / 2)))}
          className="w-1.5 rounded-full transition-all hover:w-2 cursor-pointer"
          style={{
            height: Math.min(28, Math.max(12, 8 + beforeItems.length)),
            background: hover?.kind === 'before' ? 'var(--text)' : 'var(--text-dim)',
            opacity: hover?.kind === 'before' ? 1 : 0.7,
          }}
        />
      )}

      {/* Visible dot window */}
      <div className="flex flex-col items-center gap-[5px] py-0.5">
        {visibleItems.map((item, localIdx) => {
          const globalIdx = clampedStart + localIdx;
          const isCurrent = activeIdx === globalIdx;
          const isHovered = hover?.kind === 'item' && hover.idx === globalIdx;
          const lit = isCurrent || isHovered;
          return (
            <button
              key={item.messageId}
              type="button"
              onMouseEnter={() => {
                cancelClear();
                setHover({ kind: 'item', idx: globalIdx });
              }}
              onClick={() => {
                setActiveIdx(globalIdx);
                onJump(item.messageId);
                setHover(null);
              }}
              className="rounded-full transition-all cursor-pointer"
              style={{
                width: lit ? 7 : 5,
                height: lit ? 7 : 5,
                background: lit ? 'var(--text)' : 'var(--text-dim)',
                opacity: isCurrent ? 1 : isHovered ? 0.9 : 0.45,
                boxShadow: isCurrent ? '0 0 0 2px color-mix(in srgb, var(--text) 18%, transparent)' : undefined,
              }}
              aria-current={isCurrent ? 'location' : undefined}
              aria-label={`Jump to turn ${globalIdx + 1}`}
            />
          );
        })}
      </div>

      {/* Bottom overflow pill (newer turns grouped) */}
      {afterItems.length > 0 && (
        <button
          type="button"
          title={`${afterItems.length} later turns`}
          onMouseEnter={() => {
            cancelClear();
            setHover({ kind: 'after' });
          }}
          onClick={() =>
            setWindowStart((s) => Math.min(total - MAX_VISIBLE_DOTS, s + Math.floor(MAX_VISIBLE_DOTS / 2)))
          }
          className="w-1.5 rounded-full transition-all hover:w-2 cursor-pointer"
          style={{
            height: Math.min(28, Math.max(12, 8 + afterItems.length)),
            background: hover?.kind === 'after' ? 'var(--text)' : 'var(--text-dim)',
            opacity: hover?.kind === 'after' ? 1 : 0.7,
          }}
        />
      )}

      {/* Group hover cards */}
      {hover?.kind === 'before' && beforeItems.length > 0 && renderGroupCard(beforeItems, 'top')}
      {hover?.kind === 'after' && afterItems.length > 0 && renderGroupCard(afterItems, 'bottom')}

      {/* Single turn hover card */}
      {hoveredItem && hover?.kind === 'item' && (
        <div
          onMouseEnter={cancelClear}
          onMouseLeave={scheduleClear}
          className="fixed left-9 bottom-24 z-40 w-[300px] rounded-xl border p-3 shadow-2xl space-y-1.5"
          style={{
            background: 'var(--bg-popover)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text)',
          }}
        >
          <div className="text-[12.5px] font-semibold line-clamp-2 leading-snug">
            {hoveredItem.question || 'Message'}
          </div>
          {hoveredItem.answer && (
            <div className="text-[11px] line-clamp-3 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              {hoveredItem.answer}
            </div>
          )}
          <div className="flex items-center justify-between text-[10.5px] pt-0.5" style={{ color: 'var(--text-dim)' }}>
            <span>
              {hover.idx + 1} of {total}
            </span>
            <span className="font-mono">{fmtTime(timeById.get(hoveredItem.messageId))}</span>
          </div>
        </div>
      )}
    </div>
  );
}
