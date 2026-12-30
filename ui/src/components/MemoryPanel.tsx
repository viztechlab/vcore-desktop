import { sortedCopy } from '../lib/array-order';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpen, Check, Loader2, Minimize, Plus, Save, Scan, Trash2, X } from 'lucide-react';
import { req } from '../lib/api';
import { Combobox } from './ui/Combobox';

const CORE_FILES: Array<{ key: string; label: string; hint: string; sessionOnly?: boolean }> = [
  {
    key: 'user-instructions',
    label: 'User Instructions',
    hint: 'Lasting rules the AI must follow (e.g. "always answer in Indonesian"). Auto-injected into every run.',
  },
  {
    key: 'preferences',
    label: 'Preferences',
    hint: 'General style preferences (e.g. "concise answers", "include file paths"). Auto-injected into every run.',
  },
  {
    key: 'lessons',
    label: 'Lessons',
    hint: 'Things the AI learned (conventions, fixes, pitfalls). Read on demand.',
  },
  {
    key: 'session',
    label: 'Session',
    hint: 'Working notes and progress for THIS conversation only. Auto-injected into this chat.',
    sessionOnly: true,
  },
];

interface MemoryFileRow {
  name: string;
  size?: number;
  modifiedAt?: string;
}

interface MemoryPanelProps {
  threadId: string | null;
  onClose?: () => void;
  onToggleExpand?: () => void;
  panelExpanded?: boolean;
}

export function MemoryPanel({
  threadId,
  onClose,
  onToggleExpand,
  panelExpanded = false,
}: MemoryPanelProps) {
  const [list, setList] = useState<{ user: MemoryFileRow[]; workspace: MemoryFileRow[] }>({
    user: [],
    workspace: [],
  });
  const [selectedKey, setSelectedKey] = useState('user-instructions');
  const [content, setContent] = useState('');
  const [allSessions, setAllSessions] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [newTopicOpen, setNewTopicOpen] = useState(false);
  const [newTopicName, setNewTopicName] = useState('');

  const loadList = useCallback(async () => {
    if (!threadId) return;
    try {
      const res = await req<{ user: MemoryFileRow[]; workspace: MemoryFileRow[] }>(
        `/api/ai-cowork/threads/${threadId}/memory`,
      );
      setList({ user: res?.user ?? [], workspace: res?.workspace ?? [] });
    } catch {
      // ignore
    }
  }, [threadId]);

  const loadFile = useCallback(
    async (key: string) => {
      if (!threadId) return;
      setLoading(true);
      try {
        const res = await req<{ name: string; content: string; allSessions: boolean }>(
          `/api/ai-cowork/threads/${threadId}/memory/${encodeURIComponent(key)}`,
        );
        setContent(res?.content ?? '');
        setAllSessions(key !== 'session' && Boolean(res?.allSessions));
        setDirty(false);
      } catch {
        setContent('');
        setAllSessions(false);
        setDirty(false);
      } finally {
        setLoading(false);
      }
    },
    [threadId],
  );

  useEffect(() => {
    const t = window.setTimeout(() => { void loadList(); }, 0);
    return () => window.clearTimeout(t);
  }, [loadList]);

  useEffect(() => {
    const t = window.setTimeout(() => { void loadFile(selectedKey); }, 0);
    return () => window.clearTimeout(t);
  }, [loadFile, selectedKey]);

  const customTopics = useMemo(() => {
    const coreSet = new Set(CORE_FILES.map((c) => c.key));
    const names = new Set<string>();
    for (const f of [...list.user, ...list.workspace]) {
      if (f.name && !coreSet.has(f.name)) names.add(f.name);
    }
    return sortedCopy(names);
  }, [list]);

  const activeMeta = CORE_FILES.find((c) => c.key === selectedKey);
  const isSessionOnly = selectedKey === 'session';

  const handleSave = async () => {
    if (!threadId) return;
    setSaving(true);
    try {
      await req(`/api/ai-cowork/threads/${threadId}/memory/${encodeURIComponent(selectedKey)}`, {
        method: 'PUT',
        body: JSON.stringify({ content, allSessions: !isSessionOnly && allSessions }),
      });
      setDirty(false);
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 1600);
      void loadList();
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!threadId) return;
    if (!window.confirm(`Clear / delete "${selectedKey}" memory?`)) return;
    await req(`/api/ai-cowork/threads/${threadId}/memory/${encodeURIComponent(selectedKey)}`, {
      method: 'DELETE',
    });
    setContent('');
    setDirty(false);
    if (!activeMeta) setSelectedKey('user-instructions');
    void loadList();
  };

  const handleCreateTopic = () => {
    const cleaned = newTopicName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!cleaned) return;
    setSelectedKey(cleaned);
    setNewTopicName('');
    setNewTopicOpen(false);
  };

  return (
    <div className="flex h-full min-h-0 flex-col text-xs" style={{ background: 'var(--bg-sidebar)' }}>
      {/* Header matching Cowork Web Memory & Instruction rail panel */}
      <div
        className="flex h-9 shrink-0 items-center gap-2 border-b px-3"
        style={{ borderColor: 'var(--border)' }}
      >
        <BookOpen className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
        <span className="truncate text-[12px] font-semibold" style={{ color: 'var(--text)' }}>
          Memory &amp; Instruction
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

      {!threadId ? (
        <div className="flex-1 flex items-center justify-center p-4 text-center" style={{ color: 'var(--text-muted)' }}>
          Open a conversation to manage its Memory &amp; Instructions.
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col p-3 gap-2.5">
          {/* File selector + New Topic */}
          <div className="flex items-center gap-1.5 shrink-0">
            <Combobox
              value={selectedKey}
              options={[
                ...CORE_FILES.map((c) => ({ value: c.key, label: c.label, group: 'Core Memory' })),
                ...customTopics.map((name) => ({ value: name, label: `${name}.md`, group: 'Topic Files' })),
              ]}
              onChange={setSelectedKey}
              size="sm"
              ariaLabel="Memory file"
              className="flex-1 min-w-0"
            />
            <button
              type="button"
              onClick={() => setNewTopicOpen((v) => !v)}
              title="New memory topic file"
              className="h-7 px-2 rounded-lg border flex items-center gap-1 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {newTopicOpen && (
            <div className="flex items-center gap-1.5 shrink-0">
              <input
                autoFocus
                value={newTopicName}
                onChange={(e) => setNewTopicName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreateTopic();
                  if (e.key === 'Escape') setNewTopicOpen(false);
                }}
                placeholder="topic-name (e.g. api-rules)"
                className="flex-1 h-7 rounded-lg border px-2 text-[11.5px] outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
              />
              <button
                type="button"
                onClick={handleCreateTopic}
                className="h-7 px-2.5 rounded-lg text-[11px] font-medium"
                style={{ background: 'var(--brand)', color: '#fff' }}
              >
                Create
              </button>
            </div>
          )}

          {/* Hint + All Sessions toggle */}
          <p className="text-[11px] leading-relaxed shrink-0" style={{ color: 'var(--text-muted)' }}>
            {activeMeta?.hint || 'Custom topic memory file. Read on demand or referenced by the assistant.'}
          </p>

          {!isSessionOnly && (
            <label className="flex items-center gap-2 text-[11.5px] cursor-pointer shrink-0 select-none">
              <input
                type="checkbox"
                checked={allSessions}
                onChange={(e) => {
                  setAllSessions(e.target.checked);
                  setDirty(true);
                }}
                className="accent-[var(--brand)]"
              />
              <span className="font-medium">All Sessions</span>
              <span className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                (applies to every chat)
              </span>
            </label>
          )}

          {/* Markdown editor */}
          {loading ? (
            <div className="flex-1 flex items-center justify-center" style={{ color: 'var(--text-muted)' }}>
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : (
            <textarea
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                setDirty(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 's' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void handleSave();
                }
              }}
              placeholder={`Write ${activeMeta?.label || selectedKey} in Markdown…`}
              className="flex-1 min-h-0 w-full rounded-lg border p-2.5 font-mono text-[11.5px] leading-relaxed outline-none resize-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
            />
          )}

          {/* Footer actions */}
          <div className="flex items-center justify-between gap-2 shrink-0 pt-1">
            <button
              type="button"
              onClick={() => void handleDelete()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)', color: '#f87171' }}
            >
              <Trash2 className="h-3 w-3" /> Clear
            </button>
            <button
              type="button"
              disabled={saving || (!dirty && !savedFlash)}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-[11px] font-semibold disabled:opacity-45"
              style={{ background: savedFlash ? '#22c55e' : 'var(--brand)', color: '#fff' }}
            >
              {savedFlash ? <Check className="h-3 w-3" /> : <Save className="h-3 w-3" />}
              {saving ? 'Saving…' : savedFlash ? 'Saved' : 'Save'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
