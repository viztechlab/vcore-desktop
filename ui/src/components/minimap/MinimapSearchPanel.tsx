import { reversedCopy } from '../../lib/array-order';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, X } from 'lucide-react';
import { vcoreApi, type HistoryAnchor, type MessageDto } from '../../lib/api';
import { matchesShortcut, readShortcuts } from '../../lib/shortcuts';
import {
  buildTurnPreview,
  getPanelWidth,
  isIndexMatch,
  normalizeText,
  renderHighlightedText,
  HEADER_HEIGHT,
  ITEM_ROW_ESTIMATED_HEIGHT,
  PANEL_HEIGHT,
  PANEL_MARGIN,
  PANEL_MIN_HEIGHT,
  PANEL_OFFSET,
  PANEL_VISIBLE_ITEM_CAP,
  type TurnPreviewItem,
} from './minimapUtils';

function asTurn(item: HistoryAnchor): TurnPreviewItem {
  return { ...item, questionRaw: item.question, answerRaw: item.answer };
}

interface Props {
  threadId?: string | null;
  index?: HistoryAnchor[];
  messages: MessageDto[];
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  /** Chat column rect: the panel is centred over the chat, under its top edge. */
  getAnchorRect: () => DOMRect | null;
  /** Jump the chat to the message (aligns to top + flashes it). */
  onJump: (messageId: string) => void;
}

/**
 * Q&A search panel (DPCORE `MinimapSearchPanel` parity): a floating panel over
 * the chat that lists every user turn (newest first, globally numbered) and
 * searches question/answer pairs. Opened from the left anchor rail's search
 * button, the Ctrl/Cmd+F shortcut while the chat is focused, or the "Search
 * messages" button in the sidebar.
 */
export function MinimapSearchPanel({
  threadId,
  messages,
  index,
  open,
  onOpen,
  onClose,
  getAnchorRect,
  onJump,
}: Props) {
  const [keyword, setKeyword] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [panelWidth, setPanelWidth] = useState(() => getPanelWidth());
  const [panelPos, setPanelPos] = useState({ left: PANEL_MARGIN, top: PANEL_MARGIN });

  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchKeywordRef = useRef('');
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const turns = useMemo(() => index?.map(asTurn) ?? buildTurnPreview(messages), [index, messages]);
  const [hits, setHits] = useState<{thread:string; query:string; rows:HistoryAnchor[]} | null>(null);
  const normalizedKeyword = useMemo(
    () => normalizeText(keyword).toLowerCase(),
    [keyword]
  );

  useEffect(() => {
    if (!open || !threadId || !index || !normalizedKeyword) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      void vcoreApi.anchors(threadId, normalizedKeyword).then(rows => {
        if (!stale) setHits({thread:threadId, query:normalizedKeyword, rows});
      }).catch(() => { if (!stale) setHits(null); });
    }, 180);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [open, threadId, index, normalizedKeyword]);

  // Display is newest-first with global turn numbers.
  const filteredItems = useMemo<TurnPreviewItem[]>(() => {
    const ordered = reversedCopy(turns);
    if (!normalizedKeyword) return ordered;
    if (index && hits && hits.thread === threadId && hits.query === normalizedKeyword) {
      const matches = new Map(hits.rows.map(item => [item.messageId, asTurn(item)]));
      return ordered.flatMap(item => {
        const hit = matches.get(item.messageId);
        return hit ? [hit] : isIndexMatch(item.index, normalizedKeyword) ? [item] : [];
      });
    }
    return ordered.filter(
      (item) =>
        item.questionRaw.toLowerCase().includes(normalizedKeyword) ||
        item.answerRaw.toLowerCase().includes(normalizedKeyword) ||
        isIndexMatch(item.index, normalizedKeyword)
    );
  }, [turns, normalizedKeyword, hits, index, threadId]);

  useEffect(() => {
    searchKeywordRef.current = keyword;
  }, [keyword]);

  // Reset on thread switch.
  const [prevThreadId, setPrevThreadId] = useState(threadId);
  if (prevThreadId !== threadId) {
    setPrevThreadId(threadId);
    setKeyword('');
    setActiveIndex(-1);
  }
  useEffect(() => {
    searchKeywordRef.current = '';
  }, [threadId]);

  const panelHeight = useMemo(() => {
    if (!filteredItems.length) return PANEL_MIN_HEIGHT;
    const visibleRows = Math.min(filteredItems.length, PANEL_VISIBLE_ITEM_CAP);
    const computed = HEADER_HEIGHT + 12 + visibleRows * ITEM_ROW_ESTIMATED_HEIGHT;
    return Math.max(PANEL_MIN_HEIGHT, Math.min(PANEL_HEIGHT, computed));
  }, [filteredItems.length]);

  // Position the panel: centered over the chat column, just under its top edge.
  const updatePanelLayout = useCallback(() => {
    if (typeof window === 'undefined') return;
    const rect = getAnchorRect();
    const width = getPanelWidth(rect?.width);
    let left: number;
    let top: number;
    if (rect && rect.width > 0) {
      left = rect.left + Math.round((rect.width - width) / 2);
      top = rect.top + PANEL_OFFSET;
    } else {
      left = Math.round((window.innerWidth - width) / 2);
      top = 60;
    }
    left = Math.max(PANEL_MARGIN, Math.min(left, window.innerWidth - width - PANEL_MARGIN));
    top = Math.max(PANEL_MARGIN, Math.min(top, window.innerHeight - panelHeight - PANEL_MARGIN));
    const nextLeft = Math.round(left);
    const nextTop = Math.round(top);
    setPanelWidth((prev) => (prev === width ? prev : width));
    setPanelPos((prev) =>
      prev.left === nextLeft && prev.top === nextTop ? prev : { left: nextLeft, top: nextTop }
    );
  }, [getAnchorRect, panelHeight]);

  useLayoutEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => updatePanelLayout());
    const handleViewportChange = () => updatePanelLayout();
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [panelHeight, open, updatePanelLayout]);

  // Click-outside + Escape to close.
  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handleMouseDown, true);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  // Chat-scoped Ctrl/Cmd+F: only hijacks the browser find when the chat is the
  // active context (focus inside the chat area, or the last pointer press
  // landed inside it). The composer is the one text field that opens search;
  // every other input keeps the native find.
  const lastChatPointerRef = useRef(false);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      lastChatPointerRef.current = !!(event.target as HTMLElement | null)?.closest?.(
        '[data-chat-focus-scope]'
      );
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, []);
  useEffect(() => {
    const handleSearchShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!matchesShortcut(event, readShortcuts().findInConversation)) return;
      const target = event.target as HTMLElement | null;
      const inComposer = !!target?.closest?.('[data-composer-input]');
      if (!inComposer && target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) return;
      }
      const focusedInChat = !!target?.closest?.('[data-chat-focus-scope]');
      const focusIsBare = !document.activeElement || document.activeElement === document.body;
      if (!focusedInChat && !(focusIsBare && lastChatPointerRef.current)) return;
      event.preventDefault();
      onOpen();
    };
    document.addEventListener('keydown', handleSearchShortcut, true);
    return () => document.removeEventListener('keydown', handleSearchShortcut, true);
  }, [onOpen]);

  // Focus the search input when the panel opens.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Keep the active result valid as the keyword / list changes.
  const activeClampKey = `${open ? 1 : 0}|${filteredItems.length}`;
  const [prevActiveClampKey, setPrevActiveClampKey] = useState(activeClampKey);
  if (prevActiveClampKey !== activeClampKey) {
    setPrevActiveClampKey(activeClampKey);
    if (!open || !filteredItems.length) {
      if (activeIndex !== -1) setActiveIndex(-1);
    } else if (activeIndex < 0 || activeIndex >= filteredItems.length) {
      setActiveIndex(0);
    }
  }

  // Keep the active result scrolled into view.
  useEffect(() => {
    if (!open || activeIndex < 0 || !filteredItems.length) return;
    const current = panelRef.current?.querySelector<HTMLButtonElement>(
      `[data-minimap-item-index="${activeIndex}"]`
    );
    current?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, filteredItems.length, open]);

  const jumpToItem = useCallback(
    (item?: TurnPreviewItem) => {
      if (!item) return;
      onJump(item.messageId);
      onClose();
    },
    [onJump, onClose]
  );

  // Keyboard navigation over the results.
  useEffect(() => {
    if (!open) return;
    const handleResultNavigate = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event as unknown as { isComposing?: boolean }).isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key;
      if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Enter') return;
      if (!filteredItems.length) return;
      event.preventDefault();
      if (key === 'ArrowDown') {
        setActiveIndex((prev) => {
          const from = prev < 0 ? 0 : prev;
          return (from + 1) % filteredItems.length;
        });
        return;
      }
      if (key === 'ArrowUp') {
        setActiveIndex((prev) => {
          const from = prev < 0 ? 0 : prev;
          return (from - 1 + filteredItems.length) % filteredItems.length;
        });
        return;
      }
      const targetIndex =
        activeIndex >= 0 && activeIndex < filteredItems.length ? activeIndex : 0;
      jumpToItem(filteredItems[targetIndex]);
    };
    document.addEventListener('keydown', handleResultNavigate, true);
    return () => document.removeEventListener('keydown', handleResultNavigate, true);
  }, [activeIndex, filteredItems, jumpToItem, open]);

  if (!open || typeof document === 'undefined') return null;

  const countLabel = normalizedKeyword
    ? `${filteredItems.length}/${turns.length}`
    : `${turns.length} turn${turns.length === 1 ? '' : 's'}`;

  return createPortal(
    <div
      ref={panelRef}
      className="minimap-panel-layer"
      style={{
        position: 'fixed',
        left: `${panelPos.left}px`,
        top: `${panelPos.top}px`,
        width: `${panelWidth}px`,
        zIndex: 60,
      }}
    >
      <div
        role="dialog"
        aria-label="Search conversation"
        className="minimap-panel"
        style={{
          width: '100%',
          height: `${panelHeight}px`,
          boxSizing: 'border-box',
          overflow: 'hidden',
          background: 'var(--bg-popover)',
          border: '1px solid var(--border)',
          borderRadius: '12px',
          boxShadow: 'var(--oc-elevation-floating)',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div
          className="minimap-header-shell"
          style={{ height: `${HEADER_HEIGHT}px`, flexShrink: 0 }}
        >
          <div className="minimap-header flex items-center gap-2 w-full min-w-0 text-[12px] text-[var(--text-muted)]">
            <div
              className="minimap-search-input flex-1 min-w-0 flex items-center gap-1.5 px-2.5 rounded-[12px] border bg-[var(--bg)] transition-colors"
              style={{ borderColor: 'var(--border)' }}
            >
              <Search className="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)]" />
              <input
                ref={searchInputRef}
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="Search messages…"
                aria-label="Search conversation"
                className="minimap-input w-full bg-transparent border-0 outline-none text-[13px] py-[7px] text-[var(--text)] placeholder:text-[var(--text-muted)]"
              />
              {keyword && (
                <button
                  type="button"
                  onClick={() => {
                    setKeyword('');
                    searchInputRef.current?.focus();
                  }}
                  aria-label="Clear search"
                  title="Clear search"
                  className="bg-transparent border-0 p-0 text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <span
              className="minimap-count shrink-0 text-[12px] font-semibold leading-none"
              style={{
                color: normalizedKeyword
                  ? filteredItems.length > 0
                    ? 'var(--accent)'
                    : 'var(--error)'
                  : 'var(--text-muted)',
              }}
            >
              {countLabel}
            </span>
          </div>
          <div
            className="minimap-section-divider h-px shrink-0 opacity-90"
            style={{ background: 'var(--border)' }}
          />
        </div>

        {turns.length === 0 ? (
          <div
            className="flex-1 flex items-center justify-center p-3 text-[var(--text-muted)] text-[12px]"
          >
            No Q&amp;A turns yet
          </div>
        ) : !filteredItems.length ? (
          <div
            className="flex-1 flex items-center justify-center p-3 text-[var(--text-muted)] text-[12px]"
          >
            No matching content found
          </div>
        ) : (
          <div
            ref={bodyRef}
            className="minimap-body flex-1 min-h-0 overflow-y-auto overflow-x-hidden box-border"
            style={{ padding: '10px 12px 12px' }}
          >
            <div className="flex flex-col gap-1.5">
              {filteredItems.map((item, idx) => (
                <button
                  key={`${item.index}-${item.messageId || 'unknown'}`}
                  type="button"
                  data-minimap-item-index={idx}
                  aria-selected={activeIndex === idx}
                  className="minimap-item w-full text-left px-3 py-2.5 border-none rounded-[10px] cursor-pointer block transition-colors"
                  style={{
                    background: activeIndex === idx ? 'var(--accent-soft)' : 'transparent',
                  }}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => jumpToItem(item)}
                >
                  <div
                    className="text-[11px] mb-0.5"
                    style={
                      isIndexMatch(item.index, normalizedKeyword)
                        ? { color: 'var(--text)', fontWeight: 600 }
                        : { color: 'var(--text-muted)' }
                    }
                  >
                    #{item.index}
                  </div>
                  <div
                    className="text-[13px] text-[var(--text)] font-medium leading-[18px]"
                    style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}
                  >
                    Q: {renderHighlightedText(item.questionRaw || item.question, normalizedKeyword)}
                  </div>
                  {item.answer && (
                    <div
                      className="text-[12px] text-[var(--text-muted)] leading-[18px] mt-0.5"
                      style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}
                    >
                      A: {renderHighlightedText(item.answerRaw || item.answer, normalizedKeyword)}
                    </div>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
