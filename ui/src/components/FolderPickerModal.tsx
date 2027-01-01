import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { req, WorkspaceBrowseResult, vcoreApi } from '../lib/api';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { ConfirmDialog } from './ConfirmDialog';

interface Props {
  sourcePicker?: React.ReactNode;
  remoteId?: string;
  title?: string;
  initialPath?: string | null;
  onSelect: (path: string) => void;
  onClose: () => void;
}

function folderName(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '');
  if (!trimmed) return path;
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

export function FolderPickerModal({
  sourcePicker,
  remoteId,
  title = 'Choose workspace folder',
  initialPath,
  onSelect,
  onClose,
}: Props) {
  const [data, setData] = useState<WorkspaceBrowseResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyOp, setBusyOp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState(initialPath || '');

  const [selected, select] = useState('');
  const [newName, setNewName] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ path: string; name: string } | null>(null);

  const [{ paths, index }, setHistory] = useState<{ paths: string[]; index: number }>({
    paths: [],
    index: -1,
  });
  const generation = useRef(0);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const backdrop = useBackdropDismiss(() => {
    if (!deleteTarget) onClose();
  });

  const choice = selected || data?.path || '';
  const valid =
    !!choice && (!remoteId || (!/^([a-z]:)?[\\/]*$/i.test(choice) && pathInput === data?.path));
  const selectedEntry = data?.entries.find((e) => e.path === selected) ?? null;

  const load = useCallback(
    async (path = '', to?: number, create?: string, selectPathAfter?: string) => {
      const n = ++generation.current;
      setLoading(true);
      setError(null);
      try {
        const res = remoteId
          ? await req<WorkspaceBrowseResult>('/api/remote/' + encodeURIComponent(remoteId) + '/browse', {
              method: 'POST',
              body: JSON.stringify({ path, create }),
            })
          : await vcoreApi.workspaceBrowse(path);
        if (n !== generation.current) return;
        setHistory((previous) => {
          if (to !== undefined) return { ...previous, index: to };
          if (previous.paths[previous.index] === res.path) return previous;
          const nextIndex = previous.index + 1;
          return { paths: [...previous.paths.slice(0, nextIndex), res.path], index: nextIndex };
        });
        setData(res);
        setPathInput(res.path);
        setNewName(null);
        setRenamingPath(null);
        if (selectPathAfter && res.entries.some((e) => e.path === selectPathAfter)) {
          select(selectPathAfter);
        } else {
          select('');
        }
      } catch (e) {
        if (n !== generation.current) return;
        if (!remoteId && path) {
          try {
            const home = await vcoreApi.workspaceBrowse('');
            if (n !== generation.current) return;
            setData(home);
            setPathInput(home.path);
            select('');
            setError('That folder is unavailable - showing your home folder instead.');
          } catch {
            setError('Could not browse folders');
          }
        } else setError(e instanceof Error ? e.message : 'Could not browse folders');
      } finally {
        if (n === generation.current) setLoading(false);
      }
    },
    [remoteId],
  );

  useEffect(() => {
    const t = window.setTimeout(() => {
      void load(initialPath || undefined);
    }, 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selected) return;
    const el = rowRefs.current.get(selected);
    el?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const handleCreateFolder = useCallback(async () => {
    const trimmed = (newName ?? '').trim();
    if (!trimmed || !data?.path || loading || busyOp) return;
    if (remoteId) {
      await load(data.path, undefined, trimmed);
      return;
    }
    setBusyOp(true);
    setError(null);
    try {
      const res = await req<{ ok: boolean; path: string }>('/api/ai-cowork/workspace/mkdir', {
        method: 'POST',
        body: JSON.stringify({ parent: data.path, name: trimmed }),
      });
      await load(data.path, index, undefined, res.path);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create folder');
    } finally {
      setBusyOp(false);
    }
  }, [newName, data, loading, busyOp, remoteId, load, index]);

  const startRename = useCallback((entry: { path: string; name: string }) => {
    if (remoteId) return;
    setNewName(null);
    setRenamingPath(entry.path);
    setRenameDraft(entry.name);
    select(entry.path);
  }, [remoteId]);

  const commitRename = useCallback(async () => {
    if (!renamingPath || !data?.path || busyOp) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenamingPath(null);
      return;
    }
    const existing = data.entries.find((e) => e.path === renamingPath);
    if (existing && existing.name === trimmed) {
      setRenamingPath(null);
      return;
    }
    setBusyOp(true);
    setError(null);
    try {
      const res = await req<{ ok: boolean; path: string }>('/api/ai-cowork/workspace/rename', {
        method: 'POST',
        body: JSON.stringify({ path: renamingPath, newName: trimmed }),
      });
      await load(data.path, index, undefined, res.path);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not rename folder');
    } finally {
      setBusyOp(false);
    }
  }, [renamingPath, renameDraft, data, busyOp, load, index]);

  const confirmDeleteFolder = useCallback(async () => {
    if (!deleteTarget || !data?.path) return;
    setBusyOp(true);
    setError(null);
    try {
      await req<{ ok: boolean }>('/api/ai-cowork/workspace/delete', {
        method: 'POST',
        body: JSON.stringify({ path: deleteTarget.path }),
      });
      setDeleteTarget(null);
      await load(data.path, index);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete folder');
      setDeleteTarget(null);
    } finally {
      setBusyOp(false);
    }
  }, [deleteTarget, data, load, index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (deleteTarget) return;

      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        Boolean(target?.isContentEditable);

      if (e.key === 'Escape') {
        e.preventDefault();
        if (renamingPath) {
          setRenamingPath(null);
          return;
        }
        if (newName !== null) {
          setNewName(null);
          return;
        }
        onClose();
        return;
      }

      if (inInput) return;

      // Ctrl+Shift+N: New folder (Windows Explorer shortcut)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        if (!loading && data?.path) {
          setRenamingPath(null);
          setNewName('');
        }
        return;
      }

      // Alt+Left / Alt+Right: Back / Forward
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        if (!loading && index > 0) void load(paths[index - 1], index - 1);
        return;
      }
      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        if (!loading && index < paths.length - 1) void load(paths[index + 1], index + 1);
        return;
      }

      // Backspace: Up one level
      if (e.key === 'Backspace') {
        e.preventDefault();
        if (!loading && data?.parent) void load(data.parent);
        return;
      }

      // ArrowDown / ArrowUp: Move folder selection
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const entries = data?.entries ?? [];
        if (!entries.length) return;
        e.preventDefault();
        const curIdx = entries.findIndex((ent) => ent.path === selected);
        const nextIdx =
          e.key === 'ArrowDown'
            ? curIdx < 0
              ? 0
              : Math.min(curIdx + 1, entries.length - 1)
            : curIdx <= 0
              ? 0
              : curIdx - 1;
        select(entries[nextIdx].path);
        return;
      }

      // Enter: Open selected folder
      if (e.key === 'Enter' && selected && !loading) {
        e.preventDefault();
        void load(selected);
        return;
      }

      // F2: Rename selected local folder
      if (e.key === 'F2' && !remoteId && selectedEntry && !loading && !busyOp) {
        e.preventDefault();
        startRename(selectedEntry);
        return;
      }

      // Delete: Delete selected local folder (with confirmation)
      if (e.key === 'Delete' && !remoteId && selectedEntry && !loading && !busyOp) {
        e.preventDefault();
        setDeleteTarget(selectedEntry);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [
    deleteTarget,
    renamingPath,
    newName,
    onClose,
    loading,
    busyOp,
    data,
    index,
    paths,
    selected,
    selectedEntry,
    remoteId,
    load,
    startRename,
  ]);

  const content = (
    <div
      className="fixed inset-0 z-[10001] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.55)' }}
      {...backdrop}
    >
      <div
        className="w-full max-w-[38rem] rounded-xl border p-4 space-y-3 text-xs shadow-2xl"
        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <FolderOpen size={15} />
            <span>{title}</span>
          </div>
          <button
            type="button"
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
            onClick={onClose}
            aria-label="Close"
            title="Close"
          >
            <X size={14} />
          </button>
        </div>

        {sourcePicker}

        {/* Explorer toolbar */}
        <div className="flex items-center gap-1 flex-wrap">
          <button
            type="button"
            title="Back (Alt+Left)"
            disabled={loading || index <= 0}
            onClick={() => void load(paths[index - 1], index - 1)}
            className="h-7 w-7 rounded-md inline-flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-35"
          >
            <ArrowLeft size={14} />
          </button>
          <button
            type="button"
            title="Forward (Alt+Right)"
            disabled={loading || index >= paths.length - 1}
            onClick={() => void load(paths[index + 1], index + 1)}
            className="h-7 w-7 rounded-md inline-flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-35"
          >
            <ArrowRight size={14} />
          </button>
          <button
            type="button"
            title={data?.parent ? `Up to ${data.parent} (Backspace)` : 'Top'}
            disabled={!data?.parent || loading}
            onClick={() => data?.parent && void load(data.parent)}
            className="h-7 w-7 rounded-md inline-flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-35"
          >
            <ArrowUp size={14} />
          </button>

          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              title="New folder (Ctrl+Shift+N)"
              className="h-7 px-2 rounded-md border inline-flex items-center gap-1 text-[11px] hover:bg-[var(--bg-hover)] disabled:opacity-35"
              style={{ borderColor: 'var(--border)' }}
              disabled={loading || busyOp || !data?.path}
              onClick={() => {
                setRenamingPath(null);
                setNewName(newName === null ? '' : null);
              }}
            >
              <FolderPlus size={13} /> New folder
            </button>
            {!remoteId && (
              <>
                <button
                  type="button"
                  title="Rename selected folder (F2)"
                  className="h-7 px-2 rounded-md border inline-flex items-center gap-1 text-[11px] hover:bg-[var(--bg-hover)] disabled:opacity-35"
                  style={{ borderColor: 'var(--border)' }}
                  disabled={loading || busyOp || !selectedEntry}
                  onClick={() => selectedEntry && startRename(selectedEntry)}
                >
                  <Pencil size={12} /> Rename
                </button>
                <button
                  type="button"
                  title="Delete selected folder (Del)"
                  className="h-7 px-2 rounded-md border inline-flex items-center gap-1 text-[11px] hover:bg-[var(--bg-hover)] disabled:opacity-35"
                  style={{ borderColor: 'var(--border)', color: selectedEntry ? 'var(--error)' : undefined }}
                  disabled={loading || busyOp || !selectedEntry}
                  onClick={() => selectedEntry && setDeleteTarget(selectedEntry)}
                >
                  <Trash2 size={12} /> Delete
                </button>
              </>
            )}
          </div>
        </div>

        {newName !== null && (
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void handleCreateFolder();
            }}
          >
            <input
              autoFocus
              className="flex-1 h-8 px-2.5 rounded-lg border outline-none text-xs"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
              placeholder="New folder name..."
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <button
              type="submit"
              disabled={!newName.trim() || loading || busyOp}
              className="h-8 px-3 rounded-lg text-xs font-medium disabled:opacity-40"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => setNewName(null)}
              className="h-8 px-2.5 rounded-lg border text-xs hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)' }}
            >
              Cancel
            </button>
          </form>
        )}

        {/* Path input */}
        <div className="flex items-center gap-1.5">
          <input
            className="flex-1 h-8 px-2.5 rounded-lg border outline-none font-mono text-[11px]"
            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void load(pathInput.trim() || undefined);
              }
            }}
            placeholder="Type a folder path and press Enter"
            spellCheck={false}
          />
          <button
            type="button"
            className="h-8 px-2.5 rounded-lg border text-[11px] hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{ borderColor: 'var(--border)' }}
            disabled={loading}
            onClick={() => void load(pathInput.trim() || undefined)}
          >
            Go
          </button>
        </div>

        {/* Roots */}
        {data && data.roots.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {data.roots.map((root) => {
              const active = data.path === root.path;
              return (
                <button
                  key={`${root.label}-${root.path}`}
                  type="button"
                  className="h-6 px-2 rounded-full border text-[11px] flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                  style={{
                    borderColor: active ? 'var(--border-hover)' : 'var(--border)',
                    background: active ? 'var(--bg-active)' : 'var(--bg-subtle)',
                    color: active ? 'var(--text)' : 'var(--text-muted)',
                  }}
                  title={root.path}
                  onClick={() => void load(root.path)}
                >
                  <HardDrive size={11} />
                  {root.label}
                </button>
              );
            })}
          </div>
        )}

        {error && (
          <div
            className="px-2.5 py-1.5 rounded-lg border text-[11px]"
            style={{ borderColor: 'var(--error)', color: 'var(--error)', background: 'var(--bg-subtle)' }}
          >
            {error}
          </div>
        )}

        {/* Subfolders */}
        <div
          className="rounded-lg border overflow-hidden"
          style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
        >
          <div
            className="px-3 py-1.5 border-b flex items-center justify-between gap-2 text-[10.5px]"
            style={{ borderColor: 'var(--border-muted)', color: 'var(--text-dim)' }}
          >
            <span className="truncate font-mono">{loading ? 'Loading...' : data?.path || 'Folders'}</span>
            <span className="shrink-0">Double-click or Enter to open</span>
          </div>
          <div className="max-h-[290px] overflow-y-auto p-1.5">
            {loading ? (
              <p className="px-2 py-6 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Reading folders...
              </p>
            ) : !data || data.entries.length === 0 ? (
              <p className="px-2 py-6 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                No subfolders here.
              </p>
            ) : (
              data.entries.map((entry) => {
                const isSelected = selected === entry.path;
                const isRenaming = renamingPath === entry.path;
                return (
                  <div
                    key={entry.path}
                    ref={(el) => {
                      if (el) rowRefs.current.set(entry.path, el);
                      else rowRefs.current.delete(entry.path);
                    }}
                    className="group flex items-center gap-2 px-2 py-1.5 rounded-[6px] transition-colors cursor-pointer select-none hover:bg-[var(--bg-hover)]"
                    style={{
                      color: 'var(--text)',
                      background: isSelected ? 'var(--bg-active)' : undefined,
                    }}
                    title={entry.path}
                    onClick={() => {
                      if (!isRenaming) select(entry.path);
                    }}
                    onDoubleClick={() => {
                      if (!isRenaming) void load(entry.path);
                    }}
                  >
                    <Folder size={14} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
                    {isRenaming ? (
                      <input
                        autoFocus
                        className="flex-1 h-6 px-1.5 rounded border outline-none text-[12px]"
                        style={{
                          background: 'var(--input-bg)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text)',
                        }}
                        value={renameDraft}
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={() => void commitRename()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void commitRename();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setRenamingPath(null);
                          }
                        }}
                      />
                    ) : (
                      <span className="flex-1 truncate text-[12px]">{entry.name}</span>
                    )}
                    {!remoteId && !isRenaming && (
                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                        <button
                          type="button"
                          title="Rename (F2)"
                          aria-label={`Rename ${entry.name}`}
                          className="h-6 w-6 rounded inline-flex items-center justify-center hover:bg-[var(--bg-elevated)]"
                          style={{ color: 'var(--text-muted)' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            startRename(entry);
                          }}
                        >
                          <Pencil size={11} />
                        </button>
                        <button
                          type="button"
                          title="Delete (Del)"
                          aria-label={`Delete ${entry.name}`}
                          className="h-6 w-6 rounded inline-flex items-center justify-center hover:bg-[var(--bg-elevated)]"
                          style={{ color: 'var(--error)' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeleteTarget(entry);
                          }}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Keyboard shortcuts hint */}
        {!remoteId && (
          <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
            Arrow keys to navigate · Enter / Double-click to open · Backspace up · F2 rename · Del delete · Ctrl+Shift+N new folder
          </div>
        )}

        {/* Footer */}
        <div
          className="flex items-center justify-between gap-2 pt-1 border-t"
          style={{ borderColor: 'var(--border-muted)' }}
        >
          <div
            className="min-w-0 flex items-center gap-1.5 text-[11px]"
            style={{ color: 'var(--text-muted)' }}
          >
            <Folder size={12} className="shrink-0" />
            <span className="truncate font-mono" title={choice}>
              {choice ? folderName(choice) || choice : 'Choose a folder'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              className="h-8 px-3 rounded-lg border text-xs hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)' }}
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="h-8 px-3.5 rounded-lg text-xs font-medium flex items-center gap-1.5 disabled:opacity-40"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              disabled={!valid || loading || busyOp || newName !== null || renamingPath !== null}
              onClick={() => onSelect(choice)}
            >
              <Check size={13} />
              {selected ? 'Select folder' : 'Select this folder'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {createPortal(content, document.body)}
      {deleteTarget && (
        <ConfirmDialog
          variant="danger"
          title="Delete folder?"
          message={
            <div className="space-y-1.5">
              <div>
                Are you sure you want to permanently delete{' '}
                <span className="font-semibold text-[var(--text)]">{deleteTarget.name}</span> and all files inside it?
              </div>
              <div className="font-mono text-[11px] break-all opacity-80">{deleteTarget.path}</div>
            </div>
          }
          confirmText="Delete folder"
          onNo={() => setDeleteTarget(null)}
          onYes={confirmDeleteFolder}
        />
      )}
    </>
  );
}
