import { sortedCopy } from '../lib/array-order';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, Loader2, MessageSquare, Search, Send, X } from 'lucide-react';
import { MessageDto, ThreadDto, vcoreApi } from '../lib/api';
import { Markdown } from './ChatMarkdown';

interface Props {
  /** Thread the messages live in - excluded from the destination list. */
  sourceThreadId: string;
  /** The selection being forwarded, in reading order. */
  messages: MessageDto[];
  /** Performs the forward; resolves true on success. */
  onConfirm: (threadIds: string[], messageIds: string[], comment: string) => Promise<boolean>;
  /** Opens a destination after a successful forward (one destination jumps
   *  straight in; several flip to the "where did it go" list). */
  onOpenThread: (threadId: string) => void;
  onClose: () => void;
}

function kindLabel(threadType: string): string {
  switch ((threadType || 'ai').toLowerCase()) {
    case 'team':
    case 'channel':
      return 'Team channel';
    case 'direct':
    case 'dm':
      return 'Direct message';
    case 'space':
      return 'Space';
    default:
      return 'AI chat';
  }
}

/**
 * Forward a message (or a multi-select batch) into other conversations -
 * DPCORE `ForwardMessageDialog` parity. The copy carries a snapshot of the
 * origin (`forwardedFrom`), so a forwarded bubble renders its "Forwarded"
 * label from its own row alone.
 */
const threadForwardLabel = (t: ThreadDto) => t.title?.trim() || 'Untitled conversation';

export function ForwardMessageDialog({
  sourceThreadId,
  messages,
  onConfirm,
  onOpenThread,
  onClose,
}: Props) {
  const [threads, setThreads] = useState<ThreadDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<ThreadDto[] | null>(null);
  const single = messages.length === 1;

  const [prevSourceThreadId, setPrevSourceThreadId] = useState(sourceThreadId);
  if (prevSourceThreadId !== sourceThreadId) {
    setPrevSourceThreadId(sourceThreadId);
    setLoading(true);
  }
  useEffect(() => {
    let alive = true;
    vcoreApi
      .listThreads()
      .then((rows) => {
        if (!alive) return;
        const list = (Array.isArray(rows) ? rows : []).filter((t) => t.id !== sourceThreadId);
        setThreads(list);
      })
      .catch(() => {
        /* an empty list is better than a dialog that never opens */
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [sourceThreadId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const label = threadForwardLabel;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? threads.filter((t) => (t.title || '').toLowerCase().includes(q))
      : threads;
    // Most recently active first: that is where a forward usually goes.
    return sortedCopy(list, (a, b) =>
      (b.lastMessageAt ?? b.createdAt ?? '').localeCompare(a.lastMessageAt ?? a.createdAt ?? ''));
  }, [threads, query]);

  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submit = async () => {
    if (!selected.length || busy) return;
    const ids = [...selected];
    setBusy(true);
    try {
      const ok = await onConfirm(ids, messages.map((m) => m.id), comment.trim());
      if (!ok) return;
      const destinations = threads.filter((t) => ids.includes(t.id));
      if (ids.length === 1) {
        onOpenThread(destinations[0]?.id ?? ids[0]);
        onClose();
        return;
      }
      setSent(destinations);
    } finally {
      setBusy(false);
    }
  };

  const openSent = (id: string) => {
    onOpenThread(id);
    onClose();
  };

  const overlay = (
    <div
      className="fixed inset-0 z-[85] flex items-start justify-center overflow-y-auto p-4"
      style={{ background: 'rgba(0,0,0,0.55)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={single ? 'Forward message' : `Forward ${messages.length} messages`}
        className="w-full max-w-[460px] my-auto rounded-xl border shadow-2xl flex flex-col max-h-[80vh] text-xs"
        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
      >
        {sent ? (
          <>
            <div
              className="flex items-center gap-2 px-3.5 py-2.5 border-b shrink-0"
              style={{ borderColor: 'var(--border-muted)' }}
            >
              <span className="text-[13px] font-medium">
                {sent.length === 1
                  ? single
                    ? 'Message forwarded'
                    : `${messages.length} messages forwarded`
                  : `Forwarded to ${sent.length} conversations`}
              </span>
              <button
                type="button"
                onClick={onClose}
                title="Close"
                aria-label="Close"
                className="ml-auto bg-transparent border-0 p-0.5 hover:bg-[var(--bg-hover)] rounded"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div
              className="px-3.5 py-2 border-b text-[11px] shrink-0"
              style={{ borderColor: 'var(--border-muted)', color: 'var(--text-muted)' }}
            >
              Pick a conversation to open it.
            </div>
            <div className="flex-1 overflow-y-auto min-h-0">
              {sent.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => openSent(t.id)}
                  className="w-full flex items-center gap-2 px-3.5 py-2 text-left hover:bg-[var(--bg-hover)] bg-transparent border-0 transition-colors"
                >
                  <MessageSquare className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px]">{label(t)}</span>
                    <span className="block truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {kindLabel(t.threadType)}
                    </span>
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                </button>
              ))}
            </div>
            <div
              className="flex items-center gap-2 px-3.5 py-2.5 border-t shrink-0"
              style={{ borderColor: 'var(--border-muted)' }}
            >
              <button
                type="button"
                onClick={() => {
                  setSent(null);
                  setSelected([]);
                  setComment('');
                  setQuery('');
                }}
                className="inline-flex items-center gap-1.5 px-3 h-[28px] rounded-[4px] border bg-transparent text-[12px] hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
              >
                Forward another
              </button>
              <button
                type="button"
                onClick={onClose}
                className="ml-auto inline-flex items-center gap-1.5 px-3 h-[28px] rounded-[4px] border-0 text-[12px] font-medium"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              >
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            <div
              className="flex items-center gap-2 px-3.5 py-2.5 border-b shrink-0"
              style={{ borderColor: 'var(--border-muted)' }}
            >
              <span className="text-[13px] font-medium">
                {single ? 'Forward message' : `Forward ${messages.length} messages`}
              </span>
              <button
                type="button"
                onClick={onClose}
                title="Close"
                aria-label="Close"
                className="ml-auto bg-transparent border-0 p-0.5 hover:bg-[var(--bg-hover)] rounded"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-3.5 py-2.5 border-b shrink-0" style={{ borderColor: 'var(--border-muted)' }}>
              <div className="space-y-1.5 max-h-[min(240px,30vh)] overflow-y-auto">
                {messages.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-[4px] border-l-2 px-2 py-1.5"
                    style={{ borderColor: 'var(--text-muted)', background: 'var(--bg-hover)' }}
                  >
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {m.forwardedFrom?.senderName
                        ? `Forwarded from ${m.forwardedFrom.senderName}`
                        : m.senderName || 'Message'}
                    </div>
                    <div className="mt-0.5 min-w-0 break-words">
                      {m.content?.trim() ? (
                        <div className="pointer-events-none max-h-[160px] overflow-hidden">
                          <Markdown content={m.content} />
                        </div>
                      ) : (
                        <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                          Message
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {single && (
                <textarea
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Add a comment (optional)"
                  rows={2}
                  className="mt-2 w-full resize-none rounded-[4px] border px-2 py-1.5 text-[12px] outline-none"
                />
              )}
            </div>

            <div className="px-3.5 py-2 border-b shrink-0" style={{ borderColor: 'var(--border-muted)' }}>
              <div
                className="flex items-center gap-1.5 rounded-[4px] border px-2"
                style={{ borderColor: 'var(--border)' }}
              >
                <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search conversations"
                  className="w-full bg-transparent border-0 py-1.5 text-[12px] outline-none"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto min-h-0">
              {loading ? (
                <div
                  className="flex items-center justify-center gap-2 py-6 text-[12px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Loading conversations...
                </div>
              ) : filtered.length === 0 ? (
                <div
                  className="px-3.5 py-6 text-center text-[12px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {query ? 'No conversations match your search.' : 'No conversations available.'}
                </div>
              ) : (
                filtered.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => toggle(t.id)}
                    className="w-full flex items-center gap-2 px-3.5 py-2 text-left hover:bg-[var(--bg-hover)] bg-transparent border-0 transition-colors"
                  >
                    <span
                      className="w-3.5 h-3.5 shrink-0 rounded-[3px] border flex items-center justify-center"
                      style={
                        selected.includes(t.id)
                          ? {
                              background: 'var(--accent)',
                              borderColor: 'var(--accent)',
                              color: 'var(--accent-fg)',
                            }
                          : { borderColor: 'var(--border-strong)', color: 'transparent' }
                      }
                    >
                      <Check className="w-2.5 h-2.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px]">{label(t)}</span>
                      <span className="block truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {kindLabel(t.threadType)}
                      </span>
                    </span>
                  </button>
                ))
              )}
            </div>

            <div
              className="flex items-center gap-2 px-3.5 py-2.5 border-t shrink-0"
              style={{ borderColor: 'var(--border-muted)' }}
            >
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {selected.length ? `${selected.length} selected` : 'Select at least one conversation'}
              </span>
              <button
                type="button"
                onClick={() => void submit()}
                disabled={!selected.length || busy}
                className="ml-auto inline-flex items-center gap-1.5 px-3 h-[28px] rounded-[4px] border-0 text-[12px] font-medium disabled:opacity-40"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Forward
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );

  return createPortal(overlay, document.body);
}
