import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookMarked,
  Check,
  FileText,
  ListChecks,
  Minimize,
  Plus,
  Save,
  Scan,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { req } from '../lib/api';

type TabId = 'notes' | 'todos' | 'plans';

interface NoteRow {
  id: string;
  body: string;
  createdAt: string;
}

interface TodoRow {
  id: string;
  text: string;
  completed: boolean;
  note?: string | null;
  noteBy?: string | null;
}

interface PlanRow {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
}

interface KnowledgePanelProps {
  threadId: string | null;
  refreshKey?: number;
  onTodosChanged?: () => void;
  onClose?: () => void;
  onToggleExpand?: () => void;
  panelExpanded?: boolean;
}

export function KnowledgePanel({
  threadId,
  refreshKey = 0,
  onTodosChanged,
  onClose,
  onToggleExpand,
  panelExpanded = false,
}: KnowledgePanelProps) {
  const [tab, setTab] = useState<TabId>('notes');
  const [search, setSearch] = useState('');
  const [notes, setNotes] = useState<NoteRow[]>([]);
  const [todos, setTodos] = useState<TodoRow[]>([]);
  const [plans, setPlans] = useState<PlanRow[]>([]);

  const [newNote, setNewNote] = useState('');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteBody, setEditingNoteBody] = useState('');

  const [newTodo, setNewTodo] = useState('');
  const [pendingTodoEdit, setPendingTodoEdit] = useState<{ todo: TodoRow; action: 'complete' | 'reopen' | 'delete' } | null>(null);
  const [todoNote, setTodoNote] = useState('');
  const [todoBusy, setTodoBusy] = useState(false);

  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const [planDraft, setPlanDraft] = useState('');
  const [planDirty, setPlanDirty] = useState(false);
  const [savingPlan, setSavingPlan] = useState(false);

  const loadAll = useCallback(async () => {
    if (!threadId) {
      setNotes([]);
      setTodos([]);
      setPlans([]);
      return;
    }
    try {
      const [n, t, p] = await Promise.all([
        req<NoteRow[]>(`/api/ai-cowork/threads/${threadId}/knowledge/notes`),
        req<TodoRow[]>(`/api/ai-cowork/threads/${threadId}/knowledge/todos`),
        req<PlanRow[]>(`/api/ai-cowork/threads/${threadId}/knowledge/plans`),
      ]);
      setNotes(Array.isArray(n) ? n : []);
      setTodos(Array.isArray(t) ? t : []);
      setPlans(Array.isArray(p) ? p : []);
    } catch {
      // ignore transient errors
    }
  }, [threadId]);

  useEffect(() => {
    const t = window.setTimeout(() => { void loadAll(); }, 0);
    return () => window.clearTimeout(t);
  }, [loadAll, refreshKey]);

  const q = search.trim().toLowerCase();
  const filteredNotes = useMemo(
    () => (q ? notes.filter((n) => n.body.toLowerCase().includes(q)) : notes),
    [notes, q],
  );
  const filteredTodos = useMemo(
    () => (q ? todos.filter((t) => t.text.toLowerCase().includes(q)) : todos),
    [todos, q],
  );
  const filteredPlans = useMemo(
    () => (q ? plans.filter((p) => (p.title + ' ' + p.body).toLowerCase().includes(q)) : plans),
    [plans, q],
  );

  // Panel-wide search auto-jump (Cowork Web parity)
  const autoJumpKey = `${q}|${tab}|${filteredNotes.length}|${filteredTodos.length}|${filteredPlans.length}`;
  const [prevAutoJumpKey, setPrevAutoJumpKey] = useState(autoJumpKey);
  if (prevAutoJumpKey !== autoJumpKey) {
    setPrevAutoJumpKey(autoJumpKey);
    if (q) {
      const countMap: Record<TabId, number> = {
        notes: filteredNotes.length,
        todos: filteredTodos.length,
        plans: filteredPlans.length,
      };
      if (countMap[tab] === 0) {
        const firstHit = (['notes', 'todos', 'plans'] as TabId[]).find((t) => countMap[t] > 0);
        if (firstHit) setTab(firstHit);
      }
    }
  }

  const addNote = async () => {
    if (!threadId || !newNote.trim()) return;
    const created = await req<NoteRow>(`/api/ai-cowork/threads/${threadId}/knowledge/notes`, {
      method: 'POST',
      body: JSON.stringify({ body: newNote.trim() }),
    });
    setNotes((prev) => [created, ...prev]);
    setNewNote('');
  };

  const saveNoteEdit = async (id: string) => {
    if (!threadId || !editingNoteBody.trim()) {
      setEditingNoteId(null);
      return;
    }
    await req(`/api/ai-cowork/threads/${threadId}/knowledge/notes/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ body: editingNoteBody.trim() }),
    });
    setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, body: editingNoteBody.trim() } : n)));
    setEditingNoteId(null);
  };

  const removeNote = async (id: string) => {
    if (!threadId) return;
    await req(`/api/ai-cowork/threads/${threadId}/knowledge/notes/${id}`, { method: 'DELETE' });
    setNotes((prev) => prev.filter((n) => n.id !== id));
  };

  const addTodo = async () => {
    if (!threadId || !newTodo.trim()) return;
    const created = await req<TodoRow>(`/api/ai-cowork/threads/${threadId}/knowledge/todos`, {
      method: 'POST',
      body: JSON.stringify({ text: newTodo.trim() }),
    });
    setTodos((prev) => [...prev, created]);
    setNewTodo('');
    onTodosChanged?.();
  };

  // Same optional-note flow as the chat todo card (Cowork Web parity):
  // clicking finish/reopen/delete opens an inline prompt; the note is saved
  // on the todo row AND recorded as a thread note so the agent sees it.
  const commitTodoEdit = async () => {
    if (!threadId || !pendingTodoEdit || todoBusy) return;
    const { todo, action } = pendingTodoEdit;
    const note = todoNote.trim();
    setTodoBusy(true);
    try {
      if (action === 'delete') {
        setTodos((prev) => prev.filter((t) => t.id !== todo.id));
        await req(`/api/ai-cowork/threads/${threadId}/knowledge/todos/${todo.id}`, { method: 'DELETE' });
      } else {
        const next = action === 'complete';
        setTodos((prev) =>
          prev.map((t) => (t.id === todo.id ? { ...t, completed: next, note: note || t.note, noteBy: note ? 'user' : t.noteBy } : t)),
        );
        await req(`/api/ai-cowork/threads/${threadId}/knowledge/todos/${todo.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ completed: next, note: note || undefined }),
        });
      }
      if (note) {
        await req(`/api/ai-cowork/threads/${threadId}/knowledge/notes`, {
          method: 'POST',
          body: JSON.stringify({ body: `[Todo ${action}] ${todo.text.replace(/^\[in_progress\]\s*/, '')}: ${note}` }),
        }).catch(() => {});
      }
      setPendingTodoEdit(null);
      setTodoNote('');
      onTodosChanged?.();
    } finally {
      setTodoBusy(false);
    }
  };

  const createPlan = async () => {
    if (!threadId) return;
    const title = `Plan ${plans.length + 1}`;
    const body = `# ${title}\n\n- Step 1\n`;
    const created = await req<PlanRow>(`/api/ai-cowork/threads/${threadId}/knowledge/plans`, {
      method: 'POST',
      body: JSON.stringify({ title, body }),
    });
    setPlans((prev) => [created, ...prev]);
    setActivePlanId(created.id);
    setPlanDraft(created.body);
    setPlanDirty(false);
  };

  const savePlan = async () => {
    if (!threadId || !activePlanId) return;
    setSavingPlan(true);
    try {
      const updated = await req<PlanRow>(`/api/ai-cowork/threads/${threadId}/knowledge/plans/${activePlanId}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: 'Plan', body: planDraft }),
      });
      setPlans((prev) =>
        prev.map((p) => (p.id === activePlanId ? { ...p, title: updated.title || p.title, body: planDraft, updatedAt: updated.updatedAt || p.updatedAt } : p)),
      );
      setPlanDirty(false);
    } finally {
      setSavingPlan(false);
    }
  };

  const removePlan = async (id: string) => {
    if (!threadId) return;
    await req(`/api/ai-cowork/threads/${threadId}/knowledge/plans/${id}`, { method: 'DELETE' });
    setPlans((prev) => prev.filter((p) => p.id !== id));
    if (activePlanId === id) {
      setActivePlanId(null);
      setPlanDirty(false);
    }
  };

  const activePlan = plans.find((p) => p.id === activePlanId) ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col text-xs" style={{ background: 'var(--bg-sidebar)' }}>
      {/* Cowork Web header: icon + title + expand + close */}
      <div
        className="flex h-9 shrink-0 items-center gap-2 border-b px-3"
        style={{ borderColor: 'var(--border)' }}
      >
        <BookMarked className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
        <span className="truncate text-[12px] font-semibold" style={{ color: 'var(--text)' }}>
          Project Knowledge
        </span>
        <div className="ml-auto flex items-center gap-0.5">
          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              title={panelExpanded ? 'Minimize' : 'Maximize'}
              className="flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
            >
              {panelExpanded ? <Minimize className="h-3.5 w-3.5" /> : <Scan className="h-3.5 w-3.5" />}
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Close"
              className="flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Panel-wide search + 3-tab strip (Notes | Todos | Plans) */}
      <div className="shrink-0 space-y-2 border-b px-3 py-2" style={{ borderColor: 'var(--border-muted)' }}>
        <div
          className="flex items-center gap-1.5 rounded-md border px-2 h-7"
          style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
        >
          <Search className="h-3 w-3 shrink-0" style={{ color: 'var(--text-dim)' }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search notes, todos, plans…"
            className="w-full bg-transparent text-[11.5px] outline-none"
            style={{ color: 'var(--text)' }}
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} style={{ color: 'var(--text-muted)' }}>
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1 rounded-lg p-0.5 border" style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}>
          {(
            [
              { id: 'notes', label: 'Notes', icon: BookMarked, count: filteredNotes.length },
              { id: 'todos', label: 'Todos', icon: ListChecks, count: filteredTodos.length },
              { id: 'plans', label: 'Plans', icon: FileText, count: filteredPlans.length },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setTab(t.id);
                  if (t.id !== 'plans') setActivePlanId(null);
                }}
                className="flex items-center justify-center gap-1 rounded-md py-1 text-[11px] font-medium transition-colors"
                style={
                  active
                    ? { background: 'var(--brand-soft)', color: 'var(--brand-text)' }
                    : { color: 'var(--text-muted)' }
                }
              >
                <Icon className="h-3 w-3 shrink-0" />
                <span>{t.label}</span>
                <span className="text-[10px] opacity-75">({t.count})</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab content */}
      {!threadId ? (
        <div className="flex-1 flex items-center justify-center p-4 text-center" style={{ color: 'var(--text-muted)' }}>
          Open a conversation to view its notes, todos, and plans.
        </div>
      ) : tab === 'notes' ? (
        <div className="flex-1 min-h-0 flex flex-col p-3 gap-2.5 overflow-y-auto">
          <div className="flex gap-1.5 shrink-0">
            <textarea
              rows={2}
              value={newNote}
              onChange={(e) => setNewNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void addNote();
                }
              }}
              placeholder="Write a note… (Ctrl+Enter to add)"
              className="flex-1 rounded-lg border px-2.5 py-1.5 text-[12px] outline-none resize-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
            />
            <button
              type="button"
              onClick={() => void addNote()}
              disabled={!newNote.trim()}
              className="px-2.5 rounded-lg border self-stretch flex items-center justify-center disabled:opacity-40"
              style={{ background: 'var(--brand-soft)', borderColor: 'var(--brand-border)', color: 'var(--brand-text)' }}
              title="Add note"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
          {filteredNotes.length === 0 ? (
            <div className="py-8 text-center" style={{ color: 'var(--text-dim)' }}>
              No notes yet.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredNotes.map((n) => (
                <div
                  key={n.id}
                  className="group rounded-lg border p-2.5 space-y-1.5"
                  style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}
                >
                  {editingNoteId === n.id ? (
                    <div className="space-y-1.5">
                      <textarea
                        autoFocus
                        rows={3}
                        value={editingNoteBody}
                        onChange={(e) => setEditingNoteBody(e.target.value)}
                        className="w-full rounded border px-2 py-1 text-[12px] outline-none resize-y"
                        style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
                      />
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setEditingNoteId(null)}
                          className="px-2 py-0.5 rounded border text-[11px]"
                          style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => void saveNoteEdit(n.id)}
                          className="px-2 py-0.5 rounded text-[11px] font-medium"
                          style={{ background: 'var(--brand)', color: '#fff' }}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start gap-2">
                      <div
                        className="flex-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed cursor-pointer"
                        onClick={() => {
                          setEditingNoteId(n.id);
                          setEditingNoteBody(n.body);
                        }}
                        title="Click to edit note"
                      >
                        {n.body}
                      </div>
                      <button
                        type="button"
                        onClick={() => void removeNote(n.id)}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--bg-hover)] transition-opacity"
                        style={{ color: 'var(--text-muted)' }}
                        title="Delete note"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'todos' ? (
        <div className="flex-1 min-h-0 flex flex-col p-3 gap-2.5 overflow-y-auto">
          <div className="flex gap-1.5 shrink-0">
            <input
              value={newTodo}
              onChange={(e) => setNewTodo(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void addTodo();
                }
              }}
              placeholder="Add a todo item…"
              className="flex-1 h-7 rounded-lg border px-2.5 text-[12px] outline-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
            />
            <button
              type="button"
              onClick={() => void addTodo()}
              disabled={!newTodo.trim()}
              className="h-7 px-2.5 rounded-lg border flex items-center justify-center disabled:opacity-40"
              style={{ background: 'var(--brand-soft)', borderColor: 'var(--brand-border)', color: 'var(--brand-text)' }}
              title="Add todo"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
          {pendingTodoEdit && (
            <div
              className="shrink-0 rounded-lg border px-2.5 py-2 space-y-1.5"
              style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border)' }}
            >
              <div className="truncate text-[11px] font-medium" style={{ color: 'var(--text)' }}>
                {pendingTodoEdit.action === 'delete'
                  ? 'Delete task:'
                  : pendingTodoEdit.action === 'complete'
                    ? 'Mark done:'
                    : 'Reopen task:'}{' '}
                <span className="opacity-80">{pendingTodoEdit.todo.text.replace(/^\[in_progress\]\s*/, '')}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  autoFocus
                  value={todoNote}
                  onChange={(e) => setTodoNote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void commitTodoEdit();
                    } else if (e.key === 'Escape') {
                      setPendingTodoEdit(null);
                      setTodoNote('');
                    }
                  }}
                  placeholder="Optional note for the AI (e.g. skipped, done manually)…"
                  className="flex-1 h-7 rounded-md border px-2 text-[11px] outline-none min-w-0"
                  style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
                />
                <button
                  type="button"
                  disabled={todoBusy}
                  onClick={() => void commitTodoEdit()}
                  className="h-7 px-2.5 rounded-md text-[11px] font-semibold disabled:opacity-45 shrink-0"
                  style={{
                    background: pendingTodoEdit.action === 'delete' ? '#ef4444' : 'var(--brand)',
                    color: '#fff',
                  }}
                >
                  {pendingTodoEdit.action === 'delete' ? 'Delete' : 'Apply'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingTodoEdit(null);
                    setTodoNote('');
                  }}
                  className="h-7 px-2 rounded-md border text-[11px] shrink-0"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {filteredTodos.length === 0 ? (
            <div className="py-8 text-center" style={{ color: 'var(--text-dim)' }}>
              No todos yet.
            </div>
          ) : (
            <div className="space-y-1">
              {filteredTodos.map((t) => (
                <div
                  key={t.id}
                  className="group flex items-start gap-2 rounded-lg border px-2.5 py-1.5"
                  style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setPendingTodoEdit({ todo: t, action: t.completed ? 'reopen' : 'complete' });
                      setTodoNote('');
                    }}
                    title={t.completed ? 'Reopen task (with optional note)' : 'Finish task (with optional note)'}
                    className="mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0"
                    style={
                      t.completed
                        ? { background: '#22c55e', borderColor: '#22c55e', color: '#fff' }
                        : { borderColor: 'var(--border-strong)' }
                    }
                  >
                    {t.completed && <Check className="h-2.5 w-2.5" />}
                  </button>
                  <div className="flex-1 min-w-0">
                    <span
                      onClick={() => {
                        setPendingTodoEdit({ todo: t, action: t.completed ? 'reopen' : 'complete' });
                        setTodoNote('');
                      }}
                      className={`block break-words text-[12px] cursor-pointer ${t.completed ? 'line-through opacity-55' : ''}`}
                      style={{ color: 'var(--text)' }}
                    >
                      {t.text.replace(/^\[in_progress\]\s*/, '')}
                    </span>
                    {t.note && (
                      <div className="mt-0.5 break-words text-[10.5px] italic" style={{ color: 'var(--text-muted)' }}>
                        {t.note}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingTodoEdit({ todo: t, action: 'delete' });
                      setTodoNote('');
                    }}
                    className="mt-0.5 opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--bg-hover)] transition-opacity shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                    title="Delete task (with optional note)"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : activePlan ? (
        <div className="flex-1 min-h-0 flex flex-col p-3 gap-2">
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setActivePlanId(null)}
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              title="Back to plans"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
            <span className="font-semibold truncate flex-1">{activePlan.title || 'Plan'}</span>
            <button
              type="button"
              disabled={!planDirty || savingPlan}
              onClick={() => void savePlan()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium disabled:opacity-40"
              style={{ background: 'var(--brand)', color: '#fff' }}
            >
              <Save className="h-3 w-3" />
              {savingPlan ? 'Saving…' : 'Save'}
            </button>
          </div>
          <textarea
            value={planDraft}
            onChange={(e) => {
              setPlanDraft(e.target.value);
              setPlanDirty(true);
            }}
            className="flex-1 min-h-0 w-full rounded-lg border p-2.5 font-mono text-[11.5px] leading-relaxed outline-none resize-none"
            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col p-3 gap-2 overflow-y-auto">
          <button
            type="button"
            onClick={() => void createPlan()}
            className="w-full h-7 rounded-lg border flex items-center justify-center gap-1.5 text-[11.5px] font-medium hover:bg-[var(--bg-hover)] shrink-0"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            <Plus className="h-3.5 w-3.5" /> New Plan
          </button>
          {filteredPlans.length === 0 ? (
            <div className="py-8 text-center" style={{ color: 'var(--text-dim)' }}>
              No plans yet.
            </div>
          ) : (
            <div className="space-y-1.5">
              {filteredPlans.map((p, idx) => (
                <div
                  key={p.id}
                  className="group flex items-center gap-2 rounded-lg border px-2.5 py-2 cursor-pointer hover:bg-[var(--bg-hover)]"
                  style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}
                  onClick={() => {
                    setActivePlanId(p.id);
                    setPlanDraft(p.body);
                    setPlanDirty(false);
                  }}
                >
                  <FileText className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--brand-text)' }} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[12px] flex items-center gap-1.5">
                      <span>{p.title || 'Untitled plan'}</span>
                      {idx === 0 && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[9px] font-semibold"
                          style={{ background: 'var(--brand-soft)', color: 'var(--brand-text)' }}
                        >
                          Active
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void removePlan(p.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-muted)' }}
                    title="Delete plan"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
