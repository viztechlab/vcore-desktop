import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { projectPath, useWorkspaceMachines } from './ProjectFolderPicker';
import { type RemoteWorkspaceDto } from '../lib/api';
import {
  Monitor,
  Server,
  Check,
  ChevronDown,
  Folder,
  FolderOpen,
  HardDrive,
  Lock,
  Search,
} from 'lucide-react';
import { FolderPickerModal } from './FolderPickerModal';

export interface WorkspaceThreadOption {
  id: string;
  title: string;
  workspaceKey?: string | null;
}

interface Props {
  allowRemote?: boolean;
  /** Current workspace key (null = isolated per-chat folder / no project default). */
  value: string | null;
  /** Called with the new workspace key (null resets to the chat's own folder). */
  onChange: (key: string | null) => void | Promise<void>;
  disabled?: boolean;
  /** Other chats offered under "Reuse another chat folder". */
  threads?: WorkspaceThreadOption[];
  currentThreadId?: string | null;
  /** 'project' = default workspace picker (empty means first chat's folder is adopted). */
  variant?: 'chat' | 'project';
  /** Project chat locked to its project folder. */
  locked?: boolean;
  lockedProjectName?: string | null;
  /** Resolved folder on disk for the current key (tooltip / subtitle). */
  resolvedPath?: string | null;
  /** Project folders shown grouped at the very top of the picker. */
  projectFolders?: string[];
  projectDefaultFolder?: string | null;
  projectName?: string | null;
  /** `inline` = small header footnote; `pill` = landing-page pill matching model/assistant pills. */
  appearance?: 'inline' | 'pill';
}

export function isLocalWorkspaceKey(key: string | null | undefined): key is string {
  const k = (key ?? '').trim();
  if (!k) return false;
  if (
    k === 'user' ||
    k.startsWith('user:') ||
    k.startsWith('thread:') ||
    k.startsWith('team:') ||
    k.startsWith('remote:')
  ) {
    return false;
  }
  return true;
}

export function workspaceFolderName(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '');
  if (!trimmed) return path;
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

export function workspaceLabel(key: string | null, threads: WorkspaceThreadOption[] = []): string {
  const k = (key ?? '').trim();
  if (!k) return 'This Chat Folder';
  if (k === 'user') return 'My workspace';
  if (k.startsWith('user:')) return `My workspace / ${k.slice('user:'.length)}`;
  if (k.startsWith('thread:')) {
    const rest = k.slice('thread:'.length);
    const sep = rest.indexOf(':');
    const id = sep === -1 ? rest : rest.slice(0, sep);
    const sub = sep === -1 ? '' : rest.slice(sep + 1);
    const base = threads.find((t) => t.id === id)?.title || 'Another chat';
    return sub ? `${base} / ${sub}` : base;
  }
  if (k.startsWith('team:')) {
    const rest = k.slice('team:'.length);
    const sep = rest.indexOf(':');
    const sub = sep === -1 ? '' : rest.slice(sep + 1);
    return sub ? `Team folder / ${sub}` : 'Team folder';
  }
  if (k.startsWith('remote:')) {
    const rest = k.slice('remote:'.length);
    const sep = rest.indexOf(':');
    const sub = sep === -1 ? '' : rest.slice(sep + 1);
    return sub ? `Remote workspace / ${workspaceFolderName(sub)}` : 'Remote workspace';
  }
  return workspaceFolderName(k);
}

const EMPTY_THREADS: WorkspaceThreadOption[] = [];
const EMPTY_PROJECT_FOLDERS: string[] = [];
const footnoteRowClass = (active: boolean) =>
  `w-full flex items-center justify-start gap-2 px-2 py-1.5 rounded-[6px] text-[12.5px] text-left border-0 transition-colors ${
    active
      ? 'bg-[var(--bg-active)] text-[var(--text)]'
      : 'bg-transparent text-[var(--text)] hover:bg-[var(--bg-hover)]'
  }`;

export function WorkspaceFootnote({
  value,
  onChange,
  disabled,
  threads = EMPTY_THREADS,
  currentThreadId,
  variant = 'chat',
  locked,
  lockedProjectName,
  resolvedPath,
  projectFolders = EMPTY_PROJECT_FOLDERS,
  projectDefaultFolder = null,
  projectName = null,
  allowRemote = false,
  appearance = 'inline',
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({});
  const [pickerOpen, setPickerOpen] = useState(false);
  const [remote, setRemote] = useState<RemoteWorkspaceDto>();
  const { machines, loading, failure } = useWorkspaceMachines(open && allowRemote);
  const visible = machines.filter((m) =>
    [m.name, m.transport, m.sshHost, m.baseUrl].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const label = value
    ? workspaceLabel(value, threads)
    : variant === 'project'
      ? 'No default folder'
      : 'This Chat Folder';

  const reuseCandidates = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ thread: WorkspaceThreadOption; key: string }> = [];
    for (const t of threads) {
      if (t.id === currentThreadId) continue;
      const key = (t.workspaceKey ?? '').trim();
      if (!key || (!allowRemote && key.startsWith('remote:')) || seen.has(key)) continue;
      seen.add(key);
      out.push({ thread: t, key });
    }
    return out;
  }, [threads, currentThreadId, allowRemote]);

  const filteredCandidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return reuseCandidates;
    return reuseCandidates.filter(
      ({ thread, key }) =>
        thread.title.toLowerCase().includes(q) || workspaceLabel(key, threads).toLowerCase().includes(q),
    );
  }, [reuseCandidates, query, threads]);

  const filteredProjectFolders = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    if (projectDefaultFolder && projectDefaultFolder.trim()) {
      seen.add(projectDefaultFolder);
      list.push(projectDefaultFolder);
    }
    for (const f of projectFolders) {
      const t = (f ?? '').trim();
      if (t && !seen.has(t)) {
        seen.add(t);
        list.push(t);
      }
    }
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((f) => projectPath(f, machines).toLowerCase().includes(q));
  }, [projectFolders, projectDefaultFolder, query, machines]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || dropdownRef.current?.contains(t)) return;
      setOpen(false);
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

  const openDropdown = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = 300;
    const margin = 8;
    const roomAbove = rect.top;
    const roomBelow = window.innerHeight - rect.bottom;
    const openAbove = roomAbove >= 260 || roomAbove > roomBelow;
    setDropdownStyle({
      position: 'fixed',
      left: Math.min(Math.max(margin, rect.left), Math.max(margin, window.innerWidth - width - margin)),
      width,
      ...(openAbove ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
      zIndex: 9999,
    });
    setOpen(true);
    setTimeout(() => searchRef.current?.focus(), 40);
  };

  const pick = (key: string | null) => {
    setOpen(false);
    setQuery('');
    void onChange(key);
  };

  if (locked) {
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-[12px]"
        style={{ color: 'var(--text-muted)' }}
        title={
          lockedProjectName
            ? 'Project workspace · ' + lockedProjectName
            : 'This workspace is managed by the channel or connection.'
        }
      >
        <Folder size={12} className="shrink-0" />
        <span className="max-w-[220px] truncate">{label}</span>
        <Lock size={11} className="shrink-0" style={{ color: 'var(--text-dim)' }} />
      </span>
    );
  }

  const isUserScope = value === 'user' || (value ?? '').startsWith('user:');
  const localValue = isLocalWorkspaceKey(value) ? value : null;
  const rowClass = footnoteRowClass;
  const check = <Check size={12} className="shrink-0" style={{ color: 'var(--success)' }} />;

  const dropdownEl = open
    ? createPortal(
        <div
          ref={dropdownRef}
          className="rounded-lg border py-1.5 shadow-2xl overflow-hidden text-xs"
          style={{
            ...dropdownStyle,
            background: 'var(--bg-popover)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text)',
          }}
        >
          {/* Search folders & chats */}
          <div className="px-2 pb-1.5">
            <div
              className="flex items-center gap-1.5 rounded-[6px] border px-2 py-1"
              style={{
                borderColor: 'var(--input-border)',
                background: 'var(--input-bg)',
              }}
            >
              <Search size={12} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search folders or chats…"
                className="w-full bg-transparent border-0 outline-none text-[12px]"
                style={{ color: 'var(--text)' }}
              />
            </div>
          </div>

          <div className="max-h-[340px] overflow-y-auto px-1.5 space-y-0.5">
            {/* Project folders grouped at the very top */}
            {filteredProjectFolders.length > 0 && (
              <>
                <div
                  className="px-2 pt-0.5 pb-0.5 text-[10px] uppercase tracking-wide flex items-center justify-between"
                  style={{ color: 'var(--text-dim)' }}
                >
                  <span className="truncate">{projectName || lockedProjectName || 'Project'} folders</span>
                  <span>{filteredProjectFolders.length}</span>
                </div>
                {filteredProjectFolders.map((folderPath) => {
                  const active = value === folderPath;
                  const isMain = projectDefaultFolder === folderPath;
                  return (
                    <button
                      key={`pf-${folderPath}`}
                      type="button"
                      onClick={() => pick(folderPath)}
                      className={rowClass(active)}
                      title={projectPath(folderPath, machines)}
                    >
                      {folderPath.startsWith('remote:') ? (
                        <Server size={14} className="shrink-0" />
                      ) : (
                        <Folder
                          size={14}
                          className="shrink-0"
                          style={{ color: isMain ? 'var(--accent)' : undefined }}
                        />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{workspaceFolderName(folderPath)}</span>
                        <span
                          className="block truncate text-[10px] font-mono"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {projectPath(folderPath, machines)}
                        </span>
                      </span>
                      {isMain && (
                        <span
                          className="text-[9.5px] px-1.5 py-0 rounded-full border shrink-0"
                          style={{
                            borderColor: 'var(--accent)',
                            color: 'var(--accent)',
                            background: 'var(--accent-soft)',
                          }}
                        >
                          Default
                        </span>
                      )}
                      {active && check}
                    </button>
                  );
                })}
                <div className="my-1.5 h-px" style={{ background: 'var(--border-muted)' }} />
              </>
            )}

            {projectDefaultFolder ? (
              <div className="px-2 py-2 text-[11px] text-[var(--text-muted)]">
                {filteredProjectFolders.length
                  ? 'Manage folders in Project settings.'
                  : 'No matching project folders.'}
              </div>
            ) : (
              <>
                {/* Default: this chat's own folder / no project default */}
                <button type="button" onClick={() => pick(null)} className={rowClass(!value)}>
                  <FolderOpen size={14} className="shrink-0" />
                  <span className="flex-1 truncate">
                    {variant === 'project' ? 'No default folder' : 'This Chat Folder'}
                  </span>
                  <span className="text-[10px] shrink-0" style={{ color: 'var(--text-dim)' }}>
                    Default
                  </span>
                  {!value && check}
                </button>

                {/* Choose a local folder on this machine */}
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setPickerOpen(true);
                  }}
                  className={rowClass(Boolean(localValue))}
                  title={localValue || 'Choose a folder on this computer'}
                >
                  <Folder size={14} className="shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">Choose folder…</span>
                    <span className="block truncate text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {localValue ||
                        (variant === 'project' ? 'Pick a folder on this PC' : 'Pick a folder on this PC')}
                    </span>
                  </span>
                  {localValue && check}
                </button>

                {allowRemote && (loading || failure || visible.length > 0) && (
                  <div className="my-1 py-1 border-y" style={{ borderColor: 'var(--border-muted)' }}>
                    <div
                      className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide"
                      style={{ color: 'var(--text-dim)' }}
                    >
                      Remote workspaces
                    </div>
                    {loading ? (
                      <div className="px-2">Loading…</div>
                    ) : failure ? (
                      <div className="px-2" role="alert">
                        {failure}
                      </div>
                    ) : (
                      visible.map((m) => {
                        const active = !!value?.startsWith('remote:' + m.id + ':');
                        const Icon = m.transport === 'ssh' ? Server : Monitor;
                        return (
                          <button
                            type="button"
                            key={m.id}
                            className={rowClass(active)}
                            onClick={() => {
                              setOpen(false);
                              setRemote(m);
                            }}
                          >
                            <Icon size={14} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate">{m.name}</span>
                              <span
                                className="block truncate text-[10px]"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {m.transport === 'ssh' ? 'SSH · ' + m.sshHost : 'Agent · ' + m.baseUrl}
                              </span>
                            </span>
                            {active && check}
                            <FolderOpen size={13} />
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
                {/* Shared user workspace */}
                <button type="button" onClick={() => pick('user')} className={rowClass(value === 'user')}>
                  <HardDrive size={14} className="shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">My workspace</span>
                    <span className="block truncate text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      Shared folder across chats
                    </span>
                  </span>
                  {value === 'user' && check}
                </button>

                {/* Reuse another chat's folder */}
                {filteredCandidates.length > 0 && (
                  <>
                    <div className="my-1 h-px" style={{ background: 'var(--border-muted)' }} />
                    <div
                      className="px-2 pb-0.5 text-[10px] uppercase tracking-wide"
                      style={{ color: 'var(--text-dim)' }}
                    >
                      Reuse another chat folder
                    </div>
                    {filteredCandidates.map(({ thread, key }) => {
                      const active =
                        value === key && !localValue && value !== 'user' && !key.startsWith('remote:');
                      return (
                        <button
                          key={thread.id}
                          type="button"
                          onClick={() => pick(key)}
                          className={rowClass(active)}
                          title={key}
                        >
                          <Folder size={14} className="shrink-0" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{thread.title}</span>
                            <span
                              className="block truncate text-[10px]"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {workspaceLabel(key, threads)}
                            </span>
                          </span>
                          {active && check}
                        </button>
                      );
                    })}
                  </>
                )}
              </>
            )}
          </div>
        </div>,
        document.body,
      )
    : null;

  const pill = appearance === 'pill';
  return (
    <div className="relative inline-flex items-center min-w-0">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openDropdown())}
        title={
          resolvedPath
            ? `${label} - ${resolvedPath}`
            : isUserScope
              ? 'Choose Directory - shared user workspace folder'
              : 'Choose Directory - This Chat Folder'
        }
        className={
          pill
            ? 'h-7 px-3 rounded-full border text-xs inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-50 max-w-full'
            : 'border-0 bg-transparent inline-flex items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-[12px] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)] disabled:opacity-50 max-w-full'
        }
        style={
          pill
            ? {
                borderColor: 'var(--border)',
                background: 'var(--bg-subtle)',
                color: 'var(--text-muted)',
              }
            : { color: 'var(--text-muted)' }
        }
      >
        <Folder size={12} className="shrink-0" />
        <span className="max-w-[220px] truncate">{label}</span>
        <ChevronDown size={12} className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {dropdownEl}
      {remote && (
        <FolderPickerModal
          title={'Choose folder · ' + remote.name}
          remoteId={remote.id}
          initialPath={
            value?.startsWith('remote:' + remote.id + ':') ? value.slice(remote.id.length + 8) : null
          }
          onClose={() => setRemote(undefined)}
          onSelect={(path) => {
            setRemote(undefined);
            pick('remote:' + remote.id + ':' + path);
          }}
        />
      )}
      {pickerOpen && (
        <FolderPickerModal
          title="Choose chat workspace folder"
          initialPath={localValue}
          onSelect={(path) => {
            setPickerOpen(false);
            pick(path);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
}
