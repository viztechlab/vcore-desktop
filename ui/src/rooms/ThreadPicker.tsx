import { sortedCopy } from '../lib/array-order';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Pencil, Search, Trash2, X } from 'lucide-react';
import type { ThreadDto } from '../lib/api';

/** "3h ago" style label for the thread picker (web `relativeTime`). */
export function relativeTime(iso?: string | null): string {
  if (!iso) return 'new';
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const mins = Math.floor((Date.now() - then) / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

type Entry =
  | { kind: 'header'; key: string; label: string }
  | { kind: 'row'; row: ThreadDto };

/**
 * The conversation picker of the room's assistant panel - a CUSTOM list, not
 * the shared Combobox (Cowork web `panel-chat.tsx` parity): every row carries
 * its own rename and delete buttons, and a picker that fires on row-click
 * cannot host them (a button inside a button is invalid).
 *
 * Sections follow the Cowork sidebar's order: the projects the chats are filed
 * into (by name), then `AI CHAT`, then `TEAMS`; the footer states the list's
 * scope ("Only conversations your account can open").
 */
export function ThreadPicker({
  threads,
  activeId,
  projects,
  onPick,
  onRename,
  onDelete,
  disabled,
  placeholder,
}: {
  threads: ThreadDto[];
  activeId: string | null;
  projects: { id: string; name: string }[];
  onPick: (id: string) => void;
  onRename: (id: string, title: string) => void | Promise<void>;
  onDelete: (thread: ThreadDto) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);

  const current = threads.find((t) => t.id === activeId) ?? null;

  // Outside click / Escape closes the list: its rows carry action buttons now,
  // so a stray click beside one must dismiss it instead of leaving it floating
  // over the conversation.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Switching the conversation drops an in-flight rename.
  const [prevActiveId, setPrevActiveId] = useState(activeId);
  if (prevActiveId !== activeId) {
    setPrevActiveId(activeId);
    setEditingId(null);
    setDraftTitle('');
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? threads.filter((t) => (t.title || '').toLowerCase().includes(q)) : threads;
  }, [threads, query]);

  const projectName = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.id, p.name);
    return map;
  }, [projects]);

  const entries = useMemo(() => {
    const out: Entry[] = [];
    const groups = new Map<string, { name: string; rows: ThreadDto[] }>();
    const ai: ThreadDto[] = [];
    const teams: ThreadDto[] = [];
    for (const row of filtered) {
      const pid = (row.settingsJson as Record<string, unknown> | undefined)?.projectId;
      const pname = typeof pid === 'string' ? projectName.get(pid) : undefined;
      if (typeof pid === 'string' && pname) {
        const g = groups.get(pid) ?? { name: pname, rows: [] };
        g.rows.push(row);
        groups.set(pid, g);
      } else if (row.threadType === 'team') {
        teams.push(row);
      } else {
        ai.push(row);
      }
    }
    for (const [id, g] of sortedCopy(groups.entries(), (a, b) => a[1].name.localeCompare(b[1].name))) {
      out.push({ kind: 'header', key: `p:${id}`, label: g.name });
      for (const row of g.rows) out.push({ kind: 'row', row });
    }
    if (ai.length) {
      out.push({ kind: 'header', key: 'p:ai', label: 'AI Chat' });
      for (const row of ai) out.push({ kind: 'row', row });
    }
    if (teams.length) {
      out.push({ kind: 'header', key: 'p:teams', label: 'Teams' });
      for (const row of teams) out.push({ kind: 'row', row });
    }
    return out;
  }, [filtered, projectName]);

  function saveRename(id: string) {
    const title = draftTitle.trim();
    setEditingId(null);
    setDraftTitle('');
    if (!title) return; // the server keeps the old title for an empty name
    void onRename(id, title);
  }

  function startRename(row: ThreadDto) {
    setEditingId(row.id);
    setDraftTitle(row.title || '');
  }

  return (
    <div className="rs-picker" ref={rootRef}>
      <button
        type="button"
        className="rs-picker-trigger"
        onClick={() => {
          setQuery('');
          setEditingId(null);
          setOpen((v) => !v);
        }}
        disabled={disabled || threads.length === 0}
        aria-expanded={open}
        title="Switch conversation"
      >
        <span className="rs-picker-current">
          {current?.title || placeholder || 'No conversation yet'}
        </span>
        <ChevronDown size={13} className={'rs-picker-chevron' + (open ? ' open' : '')} />
      </button>
      {open && (
        <div className="rs-picker-menu" role="listbox" aria-label="Conversations">
          <div className="rs-picker-searchwrap">
            <div className="rs-picker-search">
              <Search size={13} />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search conversations..."
                aria-label="Search conversations"
              />
            </div>
          </div>
          <div className="rs-picker-list">
            {filtered.length === 0 && (
              <div className="rs-picker-empty">
                {threads.length === 0 ? 'No conversations yet.' : 'No conversation matches.'}
              </div>
            )}
            {entries.map((entry) => {
              if (entry.kind === 'header') {
                return (
                  <div key={entry.key} className="rs-picker-head">
                    {entry.label}
                  </div>
                );
              }
              const row = entry.row;
              const isActive = row.id === activeId;
              return (
                <div key={row.id} className={'rs-picker-row' + (isActive ? ' chosen' : '')}>
                  {editingId === row.id ? (
                    <div className="rs-picker-renaming">
                      <input
                        autoFocus
                        value={draftTitle}
                        onChange={(e) => setDraftTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            saveRename(row.id);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setEditingId(null);
                          }
                        }}
                        aria-label="Chat name"
                      />
                      <button
                        type="button"
                        className="rs-picker-act"
                        title="Save name"
                        aria-label="Save name"
                        onClick={() => saveRename(row.id)}
                      >
                        <Check size={12} />
                      </button>
                      <button
                        type="button"
                        className="rs-picker-act"
                        title="Cancel rename"
                        aria-label="Cancel rename"
                        onClick={() => setEditingId(null)}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        className="rs-picker-rowbtn"
                        onClick={() => {
                          setOpen(false);
                          setEditingId(null);
                          onPick(row.id);
                        }}
                      >
                        <span className="rs-picker-title">{row.title || 'Untitled chat'}</span>
                        <span className="rs-picker-time">{relativeTime(row.lastMessageAt ?? row.createdAt)}</span>
                      </button>
                      <button
                        type="button"
                        className="rs-picker-act"
                        title="Rename chat"
                        aria-label="Rename chat"
                        onClick={() => startRename(row)}
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        className="rs-picker-act danger"
                        title="Delete chat"
                        aria-label="Delete chat"
                        onClick={() => onDelete(row)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <div className="rs-picker-foot">Only conversations your account can open</div>
        </div>
      )}
    </div>
  );
}
