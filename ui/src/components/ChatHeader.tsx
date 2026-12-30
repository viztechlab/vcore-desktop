import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronRight,
  Copy,
  Download,
  Ellipsis,
  Folder,
  FolderOpen,
  GitBranch,
  Monitor,
  Pencil,
  Pin,
  Server,
  Settings,
  Trash2,
  ListPlus,
} from 'lucide-react';
import {
  req,
  vcoreApi,
  type GitStatus,
  type GitBranchInfo,
  type ProjectDto,
  type ThreadDto,
} from '../lib/api';
import { ConfirmDialog } from './ConfirmDialog';
import { Combobox } from './ui/Combobox';

type Page = 'project' | 'chat' | 'export' | 'branch' | 'folder' | 'repository';
interface Props {
  thread: ThreadDto;
  project?: ProjectDto;
  path?: string | null;
  remote: boolean;
  local: boolean;
  patch: (id: string, p: { title?: string; pinned?: boolean }) => Promise<void>;
  remove: (id: string) => Promise<void>;
  edit: () => void;
  panel: (tab: 'git' | 'explorer') => void;
  error: (s: string) => void;
}
export function ChatHeader({
  thread,
  project,
  path,
  remote,
  local,
  patch,
  remove,
  edit,
  panel,
  error,
}: Props) {
  const [page, show] = useState<Page | null>(null);
  const [position, place] = useState({ top: 0, left: 0 });
  const [rename, setRename] = useState(false),
    [confirm, setConfirm] = useState(false);
  const [git, setGit] = useState<GitStatus>(),
    [lines, setLines] = useState<number[]>(),
    [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const root = useRef<HTMLDivElement>(null),
    menu = useRef<HTMLDivElement>(null);
  const pinned = !!thread.settingsJson?.pinned;
  const icon = project?.iconUrlOverride || project?.iconUrl;
  const title = project?.name || 'VCORE DESKTOP';
  const projectOpen = page && page !== 'chat' && page !== 'export';
  const parent = projectOpen ? 'project' : 'chat';
  const nested = !!page && page !== parent;
  const flyout = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const cancelHover = () => window.clearTimeout(timer.current);
  useLayoutEffect(() => {
    const child = flyout.current;
    const box = menu.current;
    const trigger = box?.querySelector<HTMLElement>('[aria-expanded="true"]');
    if (!child || !box || !trigger) return;
    function align() {
      if (!box || !child || !trigger) return;
      const r = box.getBoundingClientRect();
      const w = child.offsetWidth;
      const left = r.right + w <= innerWidth - 6 ? r.right : Math.max(6, r.left - w);
      child.style.left = left + 'px';
      child.style.top =
        Math.max(6, Math.min(trigger.getBoundingClientRect().top - 5, innerHeight - child.offsetHeight - 6)) +
        'px';
    }
    align();
    const observer = new ResizeObserver(align);
    observer.observe(box);
    observer.observe(child);
    box.addEventListener('scroll', align);
    return () => {
      observer.disconnect();
      box.removeEventListener('scroll', align);
    };
  }, [page]);
  useLayoutEffect(() => cancelHover, [page]);
  useEffect(() => {
    if (!page) return;
    function down(e: MouseEvent) {
      const n = e.target as HTMLElement;
      if (!root.current?.contains(n) && !menu.current?.contains(n) && !n.closest('.oc-surface-floating'))
        show(null);
    }
    function key(e: KeyboardEvent) {
      if (
        e.key === 'ArrowLeft' &&
        nested &&
        flyout.current?.contains(e.target as Node) &&
        !(e.target instanceof HTMLInputElement)
      ) {
        e.preventDefault();
        menu.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus();
        show(parent);
      }
      if (e.key === 'Escape') show(null);
    }
    const close = () => show(null);
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
    };
  }, [page, parent, nested]);
  const gitStatusKey = `${projectOpen ? 1 : 0}|${thread.id}|${path}|${local ? 1 : 0}`;
  const [prevGitStatusKey, setPrevGitStatusKey] = useState(gitStatusKey);
  if (prevGitStatusKey !== gitStatusKey) {
    setPrevGitStatusKey(gitStatusKey);
    if (projectOpen && local) {
      setGit(undefined);
      setLines(undefined);
      setBranches([]);
    }
  }
  useEffect(() => {
    if (!projectOpen || !local) return;
    let live = true;
    vcoreApi
      .scStatus(thread.id)
      .then((s) => {
        if (!live) return;
        setGit(s);
        if (s.initialized)
          req<number[]>('/api/ai-cowork/threads/' + thread.id + '/sc/lines')
            .then((v) => {
              if (live) setLines(v);
            })
            .catch(() => {});
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [projectOpen, thread.id, path, local]);
  useEffect(() => {
    if (page !== 'branch') return;
    let live = true;
    vcoreApi
      .scBranches(thread.id)
      .then((rows) => {
        if (live) setBranches(rows.filter((b) => !b.isRemote));
      })
      .catch((e) => {
        if (live) error(String(e));
      });
    return () => {
      live = false;
    };
  }, [page, thread.id, error]);
  function open(el: HTMLElement, p: Page) {
    const r = el.getBoundingClientRect();
    place({ left: Math.max(6, Math.min(r.left, innerWidth - 330)), top: r.bottom + 5 });
    show(page && parent === p ? null : p);
  }
  function run(fn: () => unknown) {
    show(null);
    Promise.resolve()
      .then(fn)
      .catch((e) => error(String(e)));
  }
  async function download(format: 'md' | 'json') {
    const msgs = await vcoreApi.listMessages(thread.id);
    const output =
      format === 'md'
        ? '# ' +
          thread.title +
          '\n\n' +
          msgs.map((m) => '## ' + (m.senderName || m.senderType) + '\n\n' + m.content).join('\n\n')
        : JSON.stringify({ title: thread.title, messages: msgs }, null, 2);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(
      new Blob([output], { type: format === 'md' ? 'text/markdown' : 'application/json' }),
    );
    a.download = (thread.title.replace(/[\\/:*?"<>|]/g, '-').slice(0, 100) || 'Chat') + '.' + format;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  function row(Icon: typeof Folder, label: string, action: () => void, next?: Page, extra?: React.ReactNode) {
    return (
      <button
        type="button"
        className="flex items-center gap-2 w-full rounded-md px-2 py-1.5 hover:bg-[var(--bg-hover)] text-left"
        aria-expanded={next ? page === next : undefined}
        style={next && page === next ? { background: 'var(--bg-hover)' } : undefined}
        onMouseEnter={(e) => {
          cancelHover();
          if (flyout.current?.contains(e.currentTarget)) return;
          if (next !== page) timer.current = window.setTimeout(() => show(next || parent), nested ? 160 : 80);
        }}
        onMouseLeave={cancelHover}
        onKeyDown={(e) => {
          if (next && (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            cancelHover();
            show(next);
            requestAnimationFrame(() => flyout.current?.querySelector('button')?.focus());
          }
        }}
        onClick={() => {
          cancelHover();
          action();
        }}
        title={label}
      >
        <Icon size={14} className="shrink-0 text-[var(--text-muted)]" />
        <span className="truncate flex-1">{label}</span>
        {extra}
        {next && <ChevronRight size={12} />}
      </button>
    );
  }
  const count = git ? new Set([...git.staged, ...git.unstaged, ...git.untracked].map((f) => f.path)).size : 0;
  const save = (value: string) => {
    setRename(false);
    const t = value.trim();
    if (t && t !== thread.title) run(() => patch(thread.id, { title: t }));
  };
  return (
    <div
      ref={root}
      className="flex items-center min-w-0 gap-1"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        className="flex items-center gap-1.5 rounded-md hover:bg-[var(--bg-hover)] px-1.5 h-7 max-w-[42%] min-w-0 text-[var(--text-muted)]"
        title={title}
        onClick={(e) => open(e.currentTarget, 'project')}
      >
        {icon ? (
          <img src={icon} className="size-4 rounded shrink-0" />
        ) : (
          <Folder size={14} className="shrink-0" style={{ color: project?.color || undefined }} />
        )}
        <span className="truncate">{title}</span>
      </button>
      <span className="text-[var(--text-dim)]">/</span>
      {rename ? (
        <input
          autoFocus
          className="min-w-0 w-56 bg-[var(--bg)] rounded px-1 py-1 font-semibold"
          defaultValue={thread.title}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => save(e.currentTarget.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              e.currentTarget.value = thread.title;
              setRename(false);
            }
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
          }}
        />
      ) : (
        <button
          title={thread.title + ' · Click to rename'}
          className="truncate font-semibold px-1 py-1 rounded hover:bg-[var(--bg-hover)]"
          onClick={() => {
            show(null);
            setRename(true);
          }}
        >
          {thread.title}
        </button>
      )}
      <button
        aria-label="Chat actions"
        className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] shrink-0"
        onClick={(e) => open(e.currentTarget, 'chat')}
      >
        <Ellipsis size={15} />
      </button>
      {page &&
        createPortal(
          <div
            ref={menu}
            style={{ ...position, width: projectOpen ? 318 : 196 }}
            className="fixed z-[10000] text-xs p-1 rounded-lg shadow-xl border border-[var(--border)] bg-[var(--bg-popover)] text-[var(--text)] max-h-[75vh] overflow-auto"
          >
            {parent === 'chat' ? (
              <>
                {row(Pencil, 'Rename', () => {
                  show(null);
                  setRename(true);
                })}
                {row(Pin, pinned ? 'Unpin' : 'Pin', () => run(() => patch(thread.id, { pinned: !pinned })))}
                {row(Download, 'Export', () => show('export'), 'export')}
                {row(Trash2, 'Delete…', () => {
                  show(null);
                  setConfirm(true);
                })}
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 font-semibold rounded-md bg-[var(--bg-hover)] py-1.5 px-2">
                  {icon ? <img src={icon} className="size-4 rounded" /> : <Folder size={14} />}
                  <span className="truncate">{title}</span>
                </div>
                {row(
                  remote ? Server : Monitor,
                  remote ? 'Remote workspace' : 'Local repository',
                  () => show('repository'),
                  'repository',
                )}
                {git?.initialized && (
                  <>
                    {row(GitBranch, git.branch || 'Detached HEAD', () => show('branch'), 'branch')}
                    {row(
                      ListPlus,
                      count + ' changed ' + (count === 1 ? 'file' : 'files'),
                      () => run(() => panel('git')),
                      undefined,
                      lines && (
                        <span title="Tracked lines compared with HEAD" className="tabular-nums">
                          <span className="text-[var(--success)]">+{lines[0]}</span>{' '}
                          <span className="text-[var(--error)]">−{lines[1]}</span>
                        </span>
                      ),
                    )}
                  </>
                )}
                <hr className="my-1 border-[var(--border)]" />
                {row(Folder, path || 'Workspace files', () => show('folder'), 'folder')}
                {project && row(Settings, 'Edit project', () => run(edit))}
              </>
            )}
            {nested && (
              <div
                ref={flyout}
                onMouseEnter={cancelHover}
                style={{ width: page === 'export' ? 166 : 260 }}
                className="fixed z-[10001] p-1 rounded-lg shadow-xl border border-[var(--border)] bg-[var(--bg-popover)] max-h-[75vh] overflow-auto"
              >
                {page === 'export' ? (
                  <>
                    {row(Download, 'Markdown', () => run(() => download('md')))}
                    {row(Download, 'JSON', () => run(() => download('json')))}
                  </>
                ) : page === 'branch' ? (
                  <>
                    <Combobox
                      searchable
                      value={git?.branch || ''}
                      options={branches.map((b) => ({ value: b.name, label: b.name }))}
                      onChange={(name) => {
                        if (name !== git?.branch)
                          run(async () => {
                            await vcoreApi.scSwitchBranch(thread.id, name);
                            panel('git');
                          });
                      }}
                    />
                    {row(GitBranch, 'Manage branches', () => run(() => panel('git')))}
                  </>
                ) : (
                  <>
                    <div className="px-2 py-2 break-all whitespace-normal text-[var(--text-muted)]">
                      {page === 'repository'
                        ? String(thread.settingsJson?.remoteName || git?.upstream || title)
                        : path}
                    </div>
                    {path && row(Copy, 'Copy path', () => run(() => navigator.clipboard.writeText(path)))}
                    {row(FolderOpen, 'Open Explorer', () => run(() => panel('explorer')))}
                    {local && row(GitBranch, 'Open Git', () => run(() => panel('git')))}
                  </>
                )}
              </div>
            )}
          </div>,
          document.body,
        )}
      {confirm && (
        <ConfirmDialog
          title="Delete conversation?"
          message={'Delete “' + thread.title + '”? This cannot be undone.'}
          variant="danger"
          confirmText="Delete"
          onNo={() => setConfirm(false)}
          onYes={async () => {
            try {
              await remove(thread.id);
            } catch (e) {
              error(String(e));
            }
          }}
        />
      )}
    </div>
  );
}
