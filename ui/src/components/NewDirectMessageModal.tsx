import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, MessageSquare, Search, Users, X } from 'lucide-react';
import { type ThreadDto, type UserDto, vcoreApi } from '../lib/api';

interface Props {
  open: boolean;
  currentUser?: UserDto | null;
  users?: UserDto[];
  serverOnline: boolean;
  onClose: () => void;
  onCreated: (thread: ThreadDto) => void;
  onOpenUsersSettings?: () => void;
}

function presenceColor(status?: string | null): string {
  switch ((status || '').toLowerCase()) {
    case 'online':
      return '#22c55e';
    case 'away':
    case 'idle':
      return '#f59e0b';
    case 'busy':
    case 'dnd':
      return '#ef4444';
    default:
      return 'var(--text-dim)';
  }
}

function presenceLabel(status?: string | null, message?: string | null): string {
  if (message?.trim()) return message.trim();
  switch ((status || '').toLowerCase()) {
    case 'online':
      return 'Online';
    case 'away':
    case 'idle':
      return 'Away';
    case 'busy':
    case 'dnd':
      return 'Busy';
    default:
      return 'Offline';
  }
}

const EMPTY_INITIAL_USERS: UserDto[] = [];

export function NewDirectMessageModal({
  open,
  currentUser,
  users: initialUsers = EMPTY_INITIAL_USERS,
  serverOnline,
  onClose,
  onCreated,
  onOpenUsersSettings,
}: Props) {
  const [query, setQuery] = useState('');
  const [allUsers, setAllUsers] = useState<UserDto[]>(initialUsers);
  const [loading, setLoading] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const dmOpenKey = `${open ? 1 : 0}|${serverOnline ? 1 : 0}`;
  const [prevDmOpenKey, setPrevDmOpenKey] = useState('');
  if (prevDmOpenKey !== dmOpenKey) {
    setPrevDmOpenKey(dmOpenKey);
    if (open) {
      setQuery('');
      setSelectedUserId(null);
      setCreating(false);
      setError(null);
      setAllUsers(initialUsers);
      if (serverOnline) setLoading(true);
    }
  }

  useEffect(() => {
    if (!open) return;
    if (serverOnline) {
      void vcoreApi
        .listUsers()
        .then((list) => setAllUsers(list))
        .catch(() => {})
        .finally(() => setLoading(false));
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 50);
    return () => window.clearTimeout(timer);
  }, [open, serverOnline]);

  const myId = currentUser?.id ?? '';

  const pickable = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allUsers.filter((u) => {
      if (u.id === myId) return false;
      if (!u.isActive) return false;
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        (u.displayName || '').toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q)
      );
    });
  }, [allUsers, myId, query]);

  const selected = pickable.find((u) => u.id === selectedUserId) ?? null;

  const startDirect = async (targetUserId?: string) => {
    const uid = targetUserId ?? selectedUserId;
    if (!uid) {
      setError('Pick a user first.');
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const target = allUsers.find((u) => u.id === uid);
      const label = target?.displayName?.trim() || target?.username || 'User';
      const created = await vcoreApi.createThread({
        title: `DM · ${label}`,
        threadType: 'direct',
        userIds: [uid],
      });
      onCreated(created);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to start direct message.');
    } finally {
      setCreating(false);
    }
  };

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[1000] bg-black/55 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl border shadow-2xl overflow-hidden"
        style={{
          background: 'var(--bg-popover)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-4 py-3 border-b"
          style={{ borderColor: 'var(--border)' }}
        >
          <h3 className="text-[14px] font-semibold flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-sky-400" />
            New Direct Message
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-md hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-3.5">
          <div>
            <p className="text-[11px] mb-1.5" style={{ color: 'var(--text-muted)' }}>
              Find a user
            </p>
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: 'var(--text-muted)' }}
              />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') onClose();
                  if (e.key === 'Enter' && selectedUserId) {
                    e.preventDefault();
                    void startDirect();
                  }
                }}
                placeholder="Search by name or username..."
                className="w-full h-8 rounded-lg border pl-8 pr-3 text-[12px] outline-none"
                style={{
                  background: 'var(--input-bg)',
                  borderColor: 'var(--input-border)',
                  color: 'var(--text)',
                }}
              />
            </div>
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-8 gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading users…
            </div>
          ) : pickable.length > 0 ? (
            <div
              className="max-h-60 overflow-y-auto space-y-1 rounded-xl border p-1.5"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
            >
              {pickable.map((u) => {
                const name = u.displayName?.trim() || u.username;
                const initial = (name[0] || 'U').toUpperCase();
                const isSelected = selectedUserId === u.id;
                return (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => setSelectedUserId(u.id)}
                    onDoubleClick={() => void startDirect(u.id)}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-[12px] transition-colors cursor-pointer"
                    style={{
                      background: isSelected ? 'var(--accent-soft)' : 'transparent',
                      color: isSelected ? 'var(--accent)' : 'var(--text)',
                    }}
                  >
                    <span className="relative shrink-0">
                      {u.avatarUrl ? (
                        <img
                          src={u.avatarUrl}
                          alt={name}
                          className="w-8 h-8 rounded-full object-cover border"
                          style={{ borderColor: 'var(--border)' }}
                        />
                      ) : (
                        <span
                          className="w-8 h-8 rounded-full flex items-center justify-center text-[11.5px] font-semibold border"
                          style={{
                            background: 'var(--bg-elevated)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        >
                          {initial}
                        </span>
                      )}
                      <span
                        className="absolute -right-0.5 -bottom-0.5 w-2.5 h-2.5 rounded-full border-2"
                        style={{
                          background: presenceColor(u.presenceStatus),
                          borderColor: 'var(--bg-popover)',
                        }}
                      />
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block font-medium truncate">
                        {name}
                        {u.username && u.displayName && u.displayName !== u.username ? (
                          <span className="ml-1.5 font-normal text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                            @{u.username}
                          </span>
                        ) : null}
                      </span>
                      <span className="block text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                        {presenceLabel(u.presenceStatus, u.presenceMessage)}
                      </span>
                    </span>
                    {isSelected && (
                      <span className="text-[10.5px] font-medium shrink-0" style={{ color: 'var(--accent)' }}>
                        Selected
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div
              className="flex flex-col items-center justify-center py-8 px-4 text-center rounded-xl border border-dashed"
              style={{ borderColor: 'var(--border)' }}
            >
              <Users className="w-6 h-6 mb-2 opacity-50" style={{ color: 'var(--text-muted)' }} />
              <p className="text-[12px] font-medium" style={{ color: 'var(--text-muted)' }}>
                {query.trim() ? 'No matching users found.' : 'No other users available yet.'}
              </p>
              {!query.trim() && (
                <p className="text-[11px] mt-1 leading-relaxed" style={{ color: 'var(--text-dim)' }}>
                  Direct messages are for chatting with fellow users. Add users in Settings → Users (or switch to Host mode).
                </p>
              )}
              {!query.trim() && onOpenUsersSettings && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenUsersSettings();
                  }}
                  className="mt-3 px-3 py-1.5 rounded-lg border text-[11px] font-medium hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                  style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                >
                  Open Users Settings
                </button>
              )}
            </div>
          )}

          {error && (
            <div className="text-[11px]" style={{ color: 'var(--error)' }}>
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={() => void startDirect()}
            disabled={!selectedUserId || creating || !serverOnline}
            className="w-full h-9 rounded-xl text-[12.5px] font-medium flex items-center justify-center gap-2 transition-opacity hover:opacity-90 disabled:opacity-40 cursor-pointer"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
          >
            {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {selected
              ? `Start chat with ${selected.displayName?.trim() || selected.username}`
              : 'Start chat'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
