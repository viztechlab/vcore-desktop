import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  FolderPlus,
  ArrowUp,
  Check,
  Folder,
  FolderOpen,
  HardDrive,
  X,
} from 'lucide-react';
import { req, WorkspaceBrowseResult, vcoreApi } from '../lib/api';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';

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
  const backdrop = useBackdropDismiss(onClose);
  const [data, setData] = useState<WorkspaceBrowseResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState(initialPath || '');

  const [selected, select] = useState('');
  const [newName, rename] = useState<string | null>(null);
  const [{ paths, index }, setHistory] = useState<{ paths: string[]; index: number }>({
    paths: [], index: -1,
  });
  const generation = useRef(0);
  const choice = selected || data?.path || '';
  const valid = !!choice && (!remoteId || (!/^([a-z]:)?[\\/]*$/i.test(choice) && pathInput === data?.path));
  async function load(path = '', to?: number, create?: string) {
    const n = ++generation.current;
    setLoading(true);
    select('');
    setError(null);
    try {
      const res = remoteId
        ? await req<WorkspaceBrowseResult>('/api/remote/' + encodeURIComponent(remoteId) + '/browse', {
            method: 'POST',
            body: JSON.stringify({ path, create }),
          })
        : await vcoreApi.workspaceBrowse(path);
      if (n !== generation.current) return;
      setHistory(previous => {
        if (to !== undefined) return { ...previous, index: to };
        if (previous.paths[previous.index] === res.path) return previous;
        const nextIndex = previous.index + 1;
        return { paths: [...previous.paths.slice(0, nextIndex), res.path], index: nextIndex };
      });
      setData(res);
      setPathInput(res.path);
      rename(null);
    } catch (e) {
      if (n !== generation.current) return;
      if (!remoteId && path) {
        try {
          const home = await vcoreApi.workspaceBrowse('');
          if (n !== generation.current) return;
          setData(home);
          setPathInput(home.path);
          setError('That folder is unavailable - showing your home folder instead.');
        } catch {
          setError('Could not browse folders');
        }
      } else setError(e instanceof Error ? e.message : 'Could not browse folders');
    } finally {
      if (n === generation.current) setLoading(false);
    }
  }
  useEffect(() => {
    const t = window.setTimeout(() => { void load(initialPath || undefined); }, 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const content = (
    <div
      className="fixed inset-0 z-[10001] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.55)' }}
      {...backdrop}
    >
      <div
        className="w-full max-w-[36rem] rounded-xl border p-4 space-y-3 text-xs shadow-2xl"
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
        {remoteId && (
          <div className="flex items-center gap-2">
            <button
              title="Back"
              disabled={loading || index <= 0}
              onClick={() => load(paths[index - 1], index - 1)}
              className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35"
            >
              <ArrowLeft size={15} />
            </button>
            <button
              title="Forward"
              disabled={loading || index >= paths.length - 1}
              onClick={() => load(paths[index + 1], index + 1)}
              className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-35"
            >
              <ArrowRight size={15} />
            </button>
            <button
              className="ml-auto flex items-center gap-1 rounded px-2 py-1 hover:bg-[var(--bg-hover)] disabled:opacity-35"
              disabled={loading || !data?.path}
              onClick={() => rename(newName === null ? '' : null)}
            >
              <FolderPlus size={14} /> New folder
            </button>
          </div>
        )}
        {newName !== null && (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (newName.trim() && !loading) void load(data?.path, undefined, newName.trim());
            }}
          >
            <input
              autoFocus
              className="flex-1 h-8 px-2 rounded-lg border"
              placeholder="Folder name"
              value={newName}
              onChange={(e) => rename(e.target.value)}
            />
            <button disabled={!newName.trim() || loading} className="px-3 rounded-lg bg-[var(--bg-hover)]">
              Create
            </button>
          </form>
        )}
        {/* Path input + Up */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="h-8 w-8 shrink-0 rounded-lg border flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{ borderColor: 'var(--border)' }}
            disabled={!data?.parent || loading}
            title={data?.parent ? `Up to ${data.parent}` : 'Top'}
            onClick={() => data?.parent && void load(data.parent)}
          >
            <ArrowUp size={13} />
          </button>
          <input
            className="flex-1 h-8 px-2.5 rounded-lg border outline-none font-mono text-[11px]"
            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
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
        </div>

        {remoteId && (
          <div
            className="flex justify-between items-center text-[11px]"
            style={{ color: 'var(--text-muted)' }}
          >
            <span>Single-click to select · Double-click to open</span>
            <button
              className="px-2 py-1 rounded bg-[var(--bg-hover)]"
              disabled={loading}
              onClick={() => load(pathInput.trim())}
            >
              Go
            </button>
          </div>
        )}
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
            className="px-3 py-1.5 border-b flex items-center justify-between text-[10.5px] uppercase tracking-wide"
            style={{ borderColor: 'var(--border-muted)', color: 'var(--text-dim)' }}
          >
            <span className="truncate">{loading ? 'Loading…' : data?.path || 'Folders'}</span>
          </div>
          <div className="max-h-[290px] overflow-y-auto p-1.5">
            {loading ? (
              <p className="px-2 py-6 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Reading folders…
              </p>
            ) : !data || data.entries.length === 0 ? (
              <p className="px-2 py-6 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                No subfolders here.
              </p>
            ) : (
              data.entries.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[6px] text-left border-0 bg-transparent hover:bg-[var(--bg-hover)] transition-colors"
                  style={{
                    color: 'var(--text)',
                    background: selected === entry.path ? 'var(--bg-active)' : undefined,
                  }}
                  title={entry.path}
                  onClick={() => (remoteId ? select(entry.path) : void load(entry.path))}
                  onDoubleClick={() => (remoteId ? void load(entry.path) : onSelect(entry.path))}
                  onKeyDown={(e) => {
                    if (remoteId && e.key === 'Enter') {
                      e.preventDefault();
                      void load(entry.path);
                    }
                  }}
                >
                  <Folder size={14} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <span className="flex-1 truncate text-[12px]">{entry.name}</span>
                </button>
              ))
            )}
          </div>
        </div>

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
              {remoteId ? choice || 'Choose a folder' : data ? folderName(data.path) || data.path : '-'}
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
              disabled={!valid || loading || newName !== null}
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

  return createPortal(content, document.body);
}
