import { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Circle,
  ListChecks,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import type { TodoDto } from '../lib/api';

export type TodoItemAction = 'complete' | 'reopen' | 'delete';

interface ChatTodoCardProps {
  todos: TodoDto[];
  onItemAction: (todo: TodoDto, action: TodoItemAction, note: string) => Promise<void> | void;
  onClear?: () => Promise<void> | void;
  onDismiss?: () => void;
}

export function ChatTodoCard({ todos, onItemAction, onClear, onDismiss }: ChatTodoCardProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [pendingEdit, setPendingEdit] = useState<{ todo: TodoDto; action: TodoItemAction } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  if (!todos.length) return null;

  const doneCount = todos.filter((t) => t.completed).length;
  const total = todos.length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;

  const commitItemAction = async () => {
    if (!pendingEdit || busy) return;
    setBusy(true);
    try {
      await onItemAction(pendingEdit.todo, pendingEdit.action, note.trim());
      setPendingEdit(null);
      setNote('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="rounded-xl border text-xs overflow-hidden shadow-sm"
      style={{
        background: 'var(--bg-elevated, var(--bg-subtle))',
        borderColor: 'var(--border-strong)',
      }}
    >
      {/* Header: Tasks count + progress + Clear + Minimize + Dismiss */}
      <div
        className={`px-3 py-1.5 flex items-center justify-between gap-2 ${collapsed ? '' : 'border-b'}`}
        style={{ borderColor: 'var(--border)' }}
      >
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="flex items-center gap-2 min-w-0 flex-1 text-left bg-transparent border-0 p-0 cursor-pointer"
          title={collapsed ? 'Expand todo list' : 'Minimize todo list'}
        >
          <ListChecks className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--brand-text)' }} />
          <span className="font-semibold text-[11.5px] truncate" style={{ color: 'var(--text)' }}>
            Tasks
          </span>
          <span
            className="px-1.5 py-0.5 rounded-full text-[10px] font-medium shrink-0"
            style={{ background: 'var(--brand-soft)', color: 'var(--brand-text)' }}
          >
            {doneCount}/{total}
          </span>
          <div className="w-16 h-1.5 rounded-full overflow-hidden shrink-0 hidden sm:block" style={{ background: 'var(--border)' }}>
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{ width: `${pct}%`, background: pct === 100 ? '#22c55e' : 'var(--brand)' }}
            />
          </div>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          {onClear && !confirmClear && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              title="Clear all tasks"
              className="px-1.5 py-0.5 rounded text-[10.5px] hover:bg-[var(--bg-hover)] transition-colors"
              style={{ color: 'var(--text-muted)' }}
            >
              Clear
            </button>
          )}
          {onClear && confirmClear && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onClear();
                    setConfirmClear(false);
                  } finally {
                    setBusy(false);
                  }
                }}
                className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                style={{ background: 'rgba(239, 68, 68, 0.16)', color: '#f87171' }}
              >
                Confirm clear
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-1 py-0.5 rounded text-[10px]"
                style={{ color: 'var(--text-muted)' }}
              >
                Cancel
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            title={collapsed ? 'Expand todo list' : 'Minimize todo list'}
            className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            {collapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              title="Dismiss todo card"
              className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Inline note prompt when completing / reopening / deleting an item (Cowork Web parity) */}
      {!collapsed && pendingEdit && (
        <div
          className="px-3 py-2 border-b space-y-1.5"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-medium truncate" style={{ color: 'var(--text)' }}>
              {pendingEdit.action === 'delete'
                ? 'Delete task:'
                : pendingEdit.action === 'complete'
                  ? 'Mark done:'
                  : 'Reopen task:'}{' '}
              <span className="opacity-80">{pendingEdit.todo.text.replace(/^\[in_progress\]\s*/, '')}</span>
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              autoFocus
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitItemAction();
                } else if (e.key === 'Escape') {
                  setPendingEdit(null);
                  setNote('');
                }
              }}
              placeholder="Optional note for the AI (e.g. skipped, done manually)…"
              className="flex-1 h-7 rounded-md border px-2 text-[11px] outline-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void commitItemAction()}
              className="h-7 px-2.5 rounded-md text-[11px] font-semibold disabled:opacity-45"
              style={{
                background: pendingEdit.action === 'delete' ? '#ef4444' : 'var(--brand)',
                color: '#fff',
              }}
            >
              {pendingEdit.action === 'delete' ? 'Delete' : 'Apply'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingEdit(null);
                setNote('');
              }}
              className="h-7 px-2 rounded-md border text-[11px]"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {!collapsed && (
        <div className="max-h-44 overflow-y-auto px-2.5 py-1.5 space-y-1">
          {todos.map((t) => {
            const isInProgress = !t.completed && t.text.startsWith('[in_progress] ');
            const cleanText = isInProgress ? t.text.slice('[in_progress] '.length) : t.text;
            return (
              <div
                key={t.id}
                className="group flex items-start gap-2 px-1.5 py-1 rounded-md hover:bg-[var(--bg-hover)] transition-colors"
              >
                <button
                  type="button"
                  onClick={() =>
                    setPendingEdit({ todo: t, action: t.completed ? 'reopen' : 'complete' })
                  }
                  title={t.completed ? 'Reopen task (with optional note)' : 'Complete task (with optional note)'}
                  className="mt-0.5 shrink-0 bg-transparent border-0 p-0 cursor-pointer"
                >
                  {t.completed ? (
                    <Check className="w-3.5 h-3.5" style={{ color: '#22c55e' }} />
                  ) : isInProgress ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--brand-text)' }} />
                  ) : (
                    <Circle className="w-3.5 h-3.5 opacity-45" style={{ color: 'var(--text-muted)' }} />
                  )}
                </button>
                <div className="flex-1 min-w-0">
                  <span
                    onClick={() =>
                      setPendingEdit({ todo: t, action: t.completed ? 'reopen' : 'complete' })
                    }
                    className={`block text-[11.5px] leading-snug break-words cursor-pointer ${
                      t.completed ? 'line-through opacity-55' : ''
                    }`}
                    style={{ color: isInProgress ? 'var(--brand-text)' : 'var(--text)' }}
                  >
                    {cleanText}
                  </span>
                  {t.note && (
                    <div className="mt-0.5 break-words text-[10.5px] italic leading-snug" style={{ color: 'var(--text-muted)' }}>
                      {t.note}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPendingEdit({ todo: t, action: 'delete' })}
                  title="Delete task (with optional note)"
                  className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--bg-active)] transition-opacity shrink-0"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
