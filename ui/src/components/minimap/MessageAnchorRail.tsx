import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Search } from 'lucide-react';
import type { MessageDto } from '../../lib/api';
import { MIN_RAIL_WIDTH } from './geometry';
import { buildMessageAnchors, type MessageAnchorItem } from './minimapUtils';
import './minimap.css';

const MAX_VISIBLE_DOTS = 20;
const GROUP_SIZE_SMALL = 20;
const GROUP_SIZE_LARGE = 35;
const GROUP_LARGE_THRESHOLD = 180;
const MAX_PILLS_PER_SIDE = 6;

interface RailGroup {
  id: string;
  startIdx: number;
  endIdx: number;
  items: MessageAnchorItem[];
}

function buildGroups(
  slice: MessageAnchorItem[],
  baseOffset: number,
  side: 'before' | 'after',
  totalTurns: number,
): RailGroup[] {
  if (slice.length === 0) return [];
  const baseSize = totalTurns > GROUP_LARGE_THRESHOLD ? GROUP_SIZE_LARGE : GROUP_SIZE_SMALL;
  const groupSize = Math.max(baseSize, Math.ceil(slice.length / MAX_PILLS_PER_SIDE));
  const groups: RailGroup[] = [];
  for (let i = 0; i < slice.length; i += groupSize) {
    const chunk = slice.slice(i, i + groupSize);
    groups.push({
      id: `${side}-${baseOffset + i}`,
      startIdx: baseOffset + i,
      endIdx: baseOffset + i + chunk.length,
      items: chunk,
    });
  }
  return groups;
}

const FILLER_PROMPT_RE = /^(ok|oke|okay|gas|ok gas|oke gas|lanjut|ya|iya|yes|no|sip|siap|mantap|done|thanks|thx)\b/i;

const cleanPromptLine = (s: string) => s.replace(/\s+/g, ' ').trim();

function deriveGroupTitle(items: MessageAnchorItem[], fallback: string): string {
  const substantive = items.find((it) => {
    const q = cleanPromptLine(it.question || '');
    return q.length >= 14 && !FILLER_PROMPT_RE.test(q);
  });
  const chosen = cleanPromptLine((substantive ?? items[0])?.question || '');
  if (!chosen) return fallback;
  return chosen.length > 72 ? `${chosen.slice(0, 72).trimEnd()}...` : chosen;
}

interface Props {
  messages: MessageDto[];
  index?: import('../../lib/api').HistoryAnchor[];
  browsing?: boolean;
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

function fmtRangeMeta(items: MessageAnchorItem[], timeById: Map<string, string>): string {
  const turnLabel = `${items.length} ${items.length === 1 ? 'turn' : 'turns'}`;
  if (items.length === 0) return turnLabel;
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
  if (day && t1 && t2) {
    const range = t1 === t2 ? `${day}, ${t1}` : `${day}, ${t1} - ${t2}`;
    return `${range} · ${turnLabel}`;
  }
  if (day) return `${day} · ${turnLabel}`;
  return turnLabel;
}

function clampPopoverTop(anchorY: number, cardHeight: number): number {
  if (typeof window === 'undefined') return 72;
  const minTop = 56;
  const maxTop = Math.max(minTop, window.innerHeight - cardHeight - 24);
  return Math.round(Math.max(minTop, Math.min(maxTop, anchorY - cardHeight * 0.45)));
}

// Popover X: sit just RIGHT of the hovered dot/pill. Never hardcode a viewport
// `left` (e.g. left-9): the rail is `-translate-y-1/2`-transformed and sits at
// the chat column's left edge, so a fixed offset relative to the rail - made
// worse because a transformed ancestor turns `fixed` into rail-relative -
// dumps the card far from the hovered dot. anchorX is the dot's right edge
// (viewport coords from getBoundingClientRect on hover). Clamp so the card
// never spills past the viewport's right edge.
function clampPopoverLeft(anchorX: number, cardWidth: number): number {
  if (typeof window === 'undefined') return 44;
  const gap = 10;
  const maxLeft = Math.max(8, window.innerWidth - cardWidth - 12);
  return Math.round(Math.max(8, Math.min(maxLeft, anchorX + gap)));
}

type HoverTarget =
  | { kind: 'item'; idx: number; anchorY: number; anchorX: number }
  | { kind: 'group'; groupId: string; anchorY: number; anchorX: number }
  | null;

export function MessageAnchorRail({
  messages,
  index,
  browsing,
  containerWidth,
  scrollContainerRef,
  onJump,
  onOpenSearch,
}: Props) {
  const anchors = useMemo(() => index ?? buildMessageAnchors(messages), [index, messages]);
  const timeById = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of index ?? []) map.set(a.messageId, a.createdAt);
    for (const m of messages) {
      if (m.id && m.createdAt) map.set(m.id, m.createdAt);
    }
    return map;
  }, [messages, index]);
  const [windowStart, setWindowStart] = useState(0);
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const [hover, setHover] = useState<HoverTarget>(null);
  const clearTimerRef = useRef<number | null>(null);
  const jumpLockUntilRef = useRef<number>(0);

  const total = anchors.length;

  const [prevTotal, setPrevTotal] = useState(total);
  if (prevTotal !== total) {
    setPrevTotal(total);
    if (total === 0) setActiveIdx(-1);
  }

  // Track which turn is currently in view (Antigravity-style active rail dot).
  useEffect(() => {
    if (total === 0) return;
    const container = scrollContainerRef?.current;
    if (!container) {
      const rafFallback = window.requestAnimationFrame(() => setActiveIdx(total - 1));
      return () => window.cancelAnimationFrame(rafFallback);
    }
    let raf = 0;
    const computeActive = () => {
      raf = 0;
      if (Date.now() < jumpLockUntilRef.current) return;
      const rect = container.getBoundingClientRect();
      const distBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
      if (!browsing && distBottom <= 24) {
        setActiveIdx(total - 1);
        return;
      }
      const threshold = rect.top + 64;
      const nodes = new Map<string, HTMLElement>();
      for (const el of container.querySelectorAll<HTMLElement>('[data-message-id]')) {
        const id = el.getAttribute('data-message-id');
        if (id) nodes.set(id, el);
      }
      if (!browsing && container.scrollTop <= 16) {
        const firstMounted = anchors.findIndex((a) => nodes.has(a.messageId));
        if (firstMounted >= 0) {
          setActiveIdx(firstMounted);
          return;
        }
      }
      let current = -1;
      for (let i = 0; i < anchors.length; i++) {
        const el = nodes.get(anchors[i].messageId);
        if (!el) continue;
        if (current < 0) current = i;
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
    const releaseJumpLock = () => {
      jumpLockUntilRef.current = 0;
    };
    schedule();
    container.addEventListener('scroll', schedule, { passive: true });
    container.addEventListener('wheel', releaseJumpLock, { passive: true });
    container.addEventListener('pointerdown', releaseJumpLock, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      container.removeEventListener('scroll', schedule);
      container.removeEventListener('wheel', releaseJumpLock);
      container.removeEventListener('pointerdown', releaseJumpLock);
      window.removeEventListener('resize', schedule);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [anchors, total, scrollContainerRef, browsing, messages]);

  // Keep the active turn inside the visible dot window.
  const windowKey = `${total}|${activeIdx}`;
  const [prevWindowKey, setPrevWindowKey] = useState(windowKey);
  if (prevWindowKey !== windowKey) {
    setPrevWindowKey(windowKey);
    if (total <= MAX_VISIBLE_DOTS) {
      if (windowStart !== 0) setWindowStart(0);
    } else if (activeIdx >= 0) {
      const maxStart = total - MAX_VISIBLE_DOTS;
      const clamped = Math.max(0, Math.min(maxStart, windowStart));
      const next =
        activeIdx < clamped
          ? activeIdx
          : activeIdx >= clamped + MAX_VISIBLE_DOTS
            ? Math.min(maxStart, activeIdx - MAX_VISIBLE_DOTS + 1)
            : clamped;
      if (next !== windowStart) setWindowStart(next);
    } else {
      const next = Math.max(0, total - MAX_VISIBLE_DOTS);
      if (next !== windowStart) setWindowStart(next);
    }
  }

  const cancelClear = useCallback(() => {
    if (clearTimerRef.current) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
  }, []);

  const scheduleClear = useCallback(() => {
    cancelClear();
    clearTimerRef.current = window.setTimeout(() => setHover(null), 160);
  }, [cancelClear]);

  useEffect(() => () => cancelClear(), [cancelClear]);

  if (containerWidth < MIN_RAIL_WIDTH || total === 0) return null;

  const clampedStart = total <= MAX_VISIBLE_DOTS ? 0 : Math.min(windowStart, total - MAX_VISIBLE_DOTS);
  const end = Math.min(total, clampedStart + MAX_VISIBLE_DOTS);
  const beforeItems = anchors.slice(0, clampedStart);
  const visibleItems = anchors.slice(clampedStart, end);
  const afterItems = anchors.slice(end);

  const beforeGroups = buildGroups(beforeItems, 0, 'before', total);
  const afterGroups = buildGroups(afterItems, end, 'after', total);
  const allGroups = [...beforeGroups, ...afterGroups];

  const hoveredGroup =
    hover?.kind === 'group' ? allGroups.find((g) => g.id === hover.groupId) ?? null : null;
  const hoveredItem = hover?.kind === 'item' ? anchors[hover.idx] ?? null : null;
  // Real group-card height (title + meta + list capped at 260px, + padding):
  // the fixed 320 estimate let tall groups overflow the viewport bottom.
  const groupCardHeight = hoveredGroup
    ? Math.min(360, 78 + Math.min(260, hoveredGroup.items.length * 26))
    : 320;

  const expandGroup = (group: RailGroup, targetIdx: number) => {
    const maxStart = Math.max(0, total - MAX_VISIBLE_DOTS);
    // Shift the dot window so the clicked group expands into individual dots
    // instead of shifting by just 1 item and staying collapsed.
    const rawStart = Math.max(0, Math.min(maxStart, group.startIdx));
    const nextStart =
      targetIdx >= rawStart + MAX_VISIBLE_DOTS
        ? Math.min(maxStart, targetIdx - MAX_VISIBLE_DOTS + 1)
        : rawStart;
    jumpLockUntilRef.current = Date.now() + 700;
    setWindowStart(nextStart);
    setActiveIdx(targetIdx);
    const target = anchors[targetIdx] ?? group.items[0];
    if (target) onJump(target.messageId);
  };

  const renderGroupPill = (group: RailGroup) => {
    const isHovered = hover?.kind === 'group' && hover.groupId === group.id;
    const height = Math.min(20, Math.max(10, 8 + Math.round(group.items.length / 3)));
    return (
      <button
        key={group.id}
        type="button"
        aria-label={`${group.items.length} turns (${group.startIdx + 1}-${group.endIdx})`}
        onMouseEnter={(e) => {
          cancelClear();
          const r = e.currentTarget.getBoundingClientRect();
          setHover({ kind: 'group', groupId: group.id, anchorY: r.top + r.height / 2, anchorX: r.right });
        }}
        onClick={() => {
          cancelClear();
          setHover(null);
          expandGroup(group, group.startIdx);
        }}
        className="rounded-full transition-all cursor-pointer"
        style={{
          width: isHovered ? 6 : 4,
          height,
          background: isHovered ? 'var(--text)' : 'var(--text-dim)',
          opacity: isHovered ? 0.95 : 0.45,
        }}
      />
    );
  };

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

      {/* Top grouped turn pills (older turns, ~20 per pill) */}
      {beforeGroups.length > 0 && (
        <div className="flex flex-col items-center gap-[5px] py-0.5">
          {beforeGroups.map(renderGroupPill)}
        </div>
      )}

      {/* Visible dot window: one slim dot per active-window turn */}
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
              onMouseEnter={(e) => {
                cancelClear();
                const r = e.currentTarget.getBoundingClientRect();
                setHover({ kind: 'item', idx: globalIdx, anchorY: r.top + r.height / 2, anchorX: r.right });
              }}
              onClick={() => {
                jumpLockUntilRef.current = Date.now() + 950;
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
                boxShadow: isCurrent
                  ? '0 0 0 2px color-mix(in srgb, var(--text) 18%, transparent)'
                  : undefined,
              }}
              aria-current={isCurrent ? 'location' : undefined}
              aria-label={`Jump to turn ${globalIdx + 1}`}
            />
          );
        })}
      </div>

      {/* Bottom grouped turn pills (newer turns, ~20 per pill) */}
      {afterGroups.length > 0 && (
        <div className="flex flex-col items-center gap-[5px] py-0.5">
          {afterGroups.map(renderGroupPill)}
        </div>
      )}

      {/* Antigravity-style grouped turn popover card. Portaled to <body>:
          inside this rail a `fixed` element is positioned relative to the
          rail (its `-translate-y-1/2` transform makes it the containing
          block), which threw the card away from the hovered pill. */}
      {hoveredGroup && hover?.kind === 'group' && createPortal(
        <div
          onMouseEnter={cancelClear}
          onMouseLeave={scheduleClear}
          className="fixed z-40 w-[336px] rounded-xl border p-3.5 shadow-2xl text-xs"
          style={{
            background: 'var(--bg-popover)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text)',
            left: clampPopoverLeft(hover.anchorX, 336),
            top: clampPopoverTop(hover.anchorY, groupCardHeight),
          }}
        >
          <div className="font-semibold text-[13.5px] leading-snug line-clamp-2">
            {deriveGroupTitle(
              hoveredGroup.items,
              `Turns ${hoveredGroup.startIdx + 1}-${hoveredGroup.endIdx}`,
            )}
          </div>
          <div className="text-[11px] mt-1 mb-2.5" style={{ color: 'var(--text-muted)' }}>
            {fmtRangeMeta(hoveredGroup.items, timeById)}
          </div>
          <div className="max-h-[260px] overflow-y-auto space-y-0.5 pr-1">
            {hoveredGroup.items.map((item, idxInGroup) => {
              const globalIdx = hoveredGroup.startIdx + idxInGroup;
              const isCurrent = activeIdx === globalIdx;
              return (
                <button
                  key={item.messageId}
                  type="button"
                  onClick={() => {
                    cancelClear();
                    setHover(null);
                    expandGroup(hoveredGroup, globalIdx);
                  }}
                  className="w-full flex items-center gap-2.5 px-1.5 py-1 rounded-md text-left hover:bg-[var(--bg-hover)] transition-colors"
                  style={
                    isCurrent
                      ? { background: 'var(--bg-hover)' }
                      : undefined
                  }
                >
                  <span
                    className="text-[11px] font-mono tabular-nums shrink-0"
                    style={{ color: 'var(--text-dim)' }}
                  >
                    {fmtTime(timeById.get(item.messageId)) || '--:--'}
                  </span>
                  <span
                    className="truncate text-[12px]"
                    style={{ color: isCurrent ? 'var(--text)' : 'var(--text-secondary, var(--text))' }}
                  >
                    {item.question || 'Message'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>,
        document.body,
      )}

      {/* Single turn hover card (also portaled: same containing-block trap) */}
      {hoveredItem && hover?.kind === 'item' && createPortal(
        <div
          onMouseEnter={cancelClear}
          onMouseLeave={scheduleClear}
          className="fixed z-40 w-[304px] rounded-xl border p-3 shadow-2xl space-y-1.5"
          style={{
            background: 'var(--bg-popover)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text)',
            left: clampPopoverLeft(hover.anchorX, 304),
            top: clampPopoverTop(hover.anchorY, 130),
          }}
        >
          <div className="text-[12.5px] font-semibold line-clamp-2 leading-snug">
            {hoveredItem.question || 'Message'}
          </div>
          {hoveredItem.answer && (
            <div
              className="text-[11px] line-clamp-3 leading-relaxed"
              style={{ color: 'var(--text-muted)' }}
            >
              {hoveredItem.answer}
            </div>
          )}
          <div
            className="flex items-center justify-between text-[10.5px] pt-0.5"
            style={{ color: 'var(--text-dim)' }}
          >
            <span>
              {hover.idx + 1} of {total}
            </span>
            <span className="font-mono tabular-nums">
              {fmtTime(timeById.get(hoveredItem.messageId))}
            </span>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
