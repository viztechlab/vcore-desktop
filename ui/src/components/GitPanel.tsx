import { useCommittedRef } from '../lib/use-committed-ref';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  ExternalLink,
  FileCode2,
  FileSearch,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Globe,
  KeyRound,
  Loader2,
  Minimize,
  Plus,
  RefreshCw,
  Scan,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  GitBranchInfo,
  GitCommit,
  GitCommitFile,
  GitFileEntry,
  GitStatus,
  vcoreApi,
} from '../lib/api';
import { ConfirmDialog } from './ConfirmDialog';
import { GitRemoteModal } from './GitRemoteModal';
import { GitGraph } from './git/GitGraph';
import { baseName, fileTypeIcon } from './file-type-icon';
import { getRecentBranches, rememberRecentBranch } from '../lib/recent-branches';

interface GitPanelProps {
  threadId: string | null;
  workspaceKey?: string | null;
  remoteWorkspace?: boolean;
  serverOnline: boolean;
  refreshKey?: number;
  onOpenDiff: (path: string, staged: boolean) => void;
  onOpenFile?: (path: string) => void;
  onRevealFile?: (path: string) => void;
  localWorkspace?: boolean;
  onOpenLocalFile?: (path: string) => void;
  onRevealLocalFile?: (path: string) => void;
  onOpenCommitDiff: (hash: string, path: string) => void;
  onClose?: () => void;
  onToggleExpand?: () => void;
  panelExpanded?: boolean;
}

const STATUS_LABEL: Record<string, string> = {
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  U: 'Updated',
  '?': 'Untracked',
  '!': 'Ignored',
};

function statusLabel(status: string): string {
  const ch = status[0]?.toUpperCase() || '';
  return STATUS_LABEL[ch] ?? ch;
}

function entryKey(path: string, isStaged: boolean): string {
  return (isStaged ? 'S:' : 'U:') + path;
}

function changeCountOf(status: GitStatus | null): number {
  if (!status) return 0;
  return status.staged.length + status.unstaged.length + status.untracked.length;
}

export function GitPanel({
  threadId,
  workspaceKey = null,
  remoteWorkspace = false,
  serverOnline,
  refreshKey = 0,
  onOpenDiff,
  onOpenFile,
  onRevealFile,
  localWorkspace = false,
  onOpenLocalFile,
  onRevealLocalFile,
  onOpenCommitDiff,
  onClose,
  onToggleExpand,
  panelExpanded = false,
}: GitPanelProps) {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [logLimit, setLogLimit] = useState(50);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Commit box
  const [commitMsg, setCommitMsg] = useState('');
  const [commitMenuOpen, setCommitMenuOpen] = useState(false);
  const commitMenuRef = useRef<HTMLDivElement>(null);

  // Branch switcher
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branchSearch, setBranchSearch] = useState('');
  const [newBranchName, setNewBranchName] = useState('');
  const [showBranchInput, setShowBranchInput] = useState(false);
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [switchingBranch, setSwitchingBranch] = useState<string | null>(null);
  const [recentBranches, setRecentBranches] = useState<string[]>([]);
  const [branchMenuPos, setBranchMenuPos] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const branchTriggerRef = useRef<HTMLButtonElement>(null);

  // Sync menu (header cloud + chevron)
  const [syncMenuOpen, setSyncMenuOpen] = useState(false);
  const [syncMenuPos, setSyncMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [syncing, setSyncing] = useState<'pull' | 'push' | null>(null);
  const syncTriggerRef = useRef<HTMLButtonElement>(null);

  // Commit graph
  const [graphBranches, setGraphBranches] = useState<string[]>([]);
  const [graphSearch, setGraphSearch] = useState('');
  const [graphFilterOpen, setGraphFilterOpen] = useState(false);
  const [graphFilterPos, setGraphFilterPos] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const graphFilterTriggerRef = useRef<HTMLButtonElement>(null);
  const [expandedHash, setExpandedHash] = useState<string | null>(null);
  const [commitFiles, setCommitFiles] = useState<Record<string, GitCommitFile[]>>({});
  const [loadingHash, setLoadingHash] = useState<string | null>(null);
  const [graphCtx, setGraphCtx] = useState<{ x: number; y: number; commit: GitCommit } | null>(null);

  // Changes rows
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const selectionAnchorRef = useRef<string | null>(null);
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const [busyPaths, setBusyPaths] = useState<Set<string>>(new Set());
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    path: string;
    staged: boolean;
    deleted: boolean;
    paths: string[];
  } | null>(null);

  // Modals / confirmations
  const [gitModalTab, setGitModalTab] = useState<'connect' | 'clone' | 'credentials' | null>(null);
  const [discardTarget, setDiscardTarget] = useState<{ paths: string[]; label: string } | null>(null);
  const [removeRepoOpen, setRemoveRepoOpen] = useState(false);
  const [deleteBranchTarget, setDeleteBranchTarget] = useState<string | null>(null);
  const [mergeTarget, setMergeTarget] = useState<string | null>(null);
  const [deletingBranch, setDeletingBranch] = useState<string | null>(null);
  const [mergingBranch, setMergingBranch] = useState<string | null>(null);

  const bodyRef = useRef<HTMLDivElement>(null);
  const refreshSeq = useRef(0);
  const graphBranchesRef = useCommittedRef<string[]>(graphBranches);
  const logLimitRef = useCommittedRef(logLimit);
  const busyRef = useCommittedRef(busy);
  const refreshingRef = useCommittedRef(refreshing);

  function flashNotice(message: string): void {
    setNotice(message);
    window.setTimeout(() => setNotice((n) => (n === message ? null : n)), 2600);
  }

  async function refresh(
    fetchFirst = false,
    branchesFilter: string[] = graphBranchesRef.current,
    limit: number = logLimitRef.current,
  ): Promise<void> {
    if (!threadId || !serverOnline) return;
    const seq = ++refreshSeq.current;
    setRefreshing(true);
    try {
      if (fetchFirst) await vcoreApi.scFetch(threadId).catch(() => undefined);
      const [st, br, lg] = await Promise.all([
        vcoreApi.scStatus(threadId),
        vcoreApi.scBranches(threadId).catch(() => [] as GitBranchInfo[]),
        vcoreApi.scLog(threadId, limit, branchesFilter).catch(() => [] as GitCommit[]),
      ]);
      if (seq !== refreshSeq.current) return;
      setStatus(st);
      setBranches(br);
      setCommits(lg);
    } catch (e) {
      if (seq === refreshSeq.current) {
        setError(e instanceof Error ? e.message : 'Git status failed');
      }
    } finally {
      if (seq === refreshSeq.current) setRefreshing(false);
    }
  }

  async function refreshFromRemote(): Promise<void> {
    if (!threadId || !serverOnline) return;
    setError(null);
    await refresh(true);
  }

  const prevRefreshCtxRef = useRef<{ threadId: string | null; workspaceKey: string | null; refreshKey: number }>({
    threadId: null,
    workspaceKey: null,
    refreshKey: 0,
  });

  const gitResetKey = `${threadId ?? ''}|${workspaceKey ?? ''}|${serverOnline ? 1 : 0}`;
  const [prevGitResetKey, setPrevGitResetKey] = useState(gitResetKey);
  if (prevGitResetKey !== gitResetKey) {
    setPrevGitResetKey(gitResetKey);
    if (!threadId || !serverOnline) {
      setStatus(null);
      setBranches([]);
      setCommits([]);
      setRefreshing(false);
    } else {
      setStatus(null);
      setBranches([]);
      setCommits([]);
      setRefreshing(true);
      setExpandedHash(null);
      setCommitFiles({});
      setSelectedKeys([]);
      setExpandedRows({});
      setCtxMenu(null);
      setGraphCtx(null);
      setGraphSearch('');
      setBranchSearch('');
      setNewBranchName('');
      setShowBranchInput(false);
      setBranchMenuOpen(false);
      setCommitMenuOpen(false);
      setGraphFilterOpen(false);
      setSyncMenuOpen(false);
      setError(null);
      setNotice(null);
      setGraphBranches([]);
      setLogLimit(50);
      setRecentBranches(getRecentBranches(threadId));
    }
  }

  useEffect(() => {
    prevRefreshCtxRef.current = { threadId, workspaceKey, refreshKey };
    if (!threadId || !serverOnline) {
      refreshSeq.current += 1;
      return;
    }
    graphBranchesRef.current = [];
    logLimitRef.current = 50;
    const t = window.setTimeout(() => void refresh(false, [], 50), 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, workspaceKey, serverOnline]);

  // Agent turn completed / window focus / slow poll keeps the workspace status fresh.
  useEffect(() => {
    if (!threadId || !serverOnline) return;
    const prev = prevRefreshCtxRef.current;
    const sameTarget = prev.threadId === threadId && prev.workspaceKey === workspaceKey;
    prevRefreshCtxRef.current = { threadId, workspaceKey, refreshKey };
    if (sameTarget && refreshKey > 0 && refreshKey !== prev.refreshKey) {
      void refresh(false);
    }
    const timer = window.setInterval(() => {
      if (!busyRef.current && !refreshingRef.current) void refresh(false);
    }, 5000);
    const onFocus = () => {
      if (!busyRef.current && !refreshingRef.current) void refresh(false);
    };
    const onGitRefresh = () => {
      if (!busyRef.current && !refreshingRef.current) void refresh(false);
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('vcore:git-refresh', onGitRefresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('vcore:git-refresh', onGitRefresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId, workspaceKey, serverOnline, refreshKey]);

  // Anchored popovers: fixed-position portals clamped inside the viewport so a
  // narrow right panel never clips them (same trap the web panel documents).
  const [prevBranchMenuOpen, setPrevBranchMenuOpen] = useState(branchMenuOpen);
  if (prevBranchMenuOpen !== branchMenuOpen) {
    setPrevBranchMenuOpen(branchMenuOpen);
    if (!branchMenuOpen) setBranchMenuPos(null);
  }
  useLayoutEffect(() => {
    if (!branchMenuOpen) return;
    const update = () => {
      const el = branchTriggerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const width = Math.min(272, window.innerWidth - 16);
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      const top = Math.max(8, r.bottom + 4);
      setBranchMenuPos({ left, top, width, maxHeight: Math.max(160, window.innerHeight - top - 8) });
    };
    const raf = window.requestAnimationFrame(update);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [branchMenuOpen]);

  const [prevSyncMenuOpen, setPrevSyncMenuOpen] = useState(syncMenuOpen);
  if (prevSyncMenuOpen !== syncMenuOpen) {
    setPrevSyncMenuOpen(syncMenuOpen);
    if (!syncMenuOpen) setSyncMenuPos(null);
  }
  useLayoutEffect(() => {
    if (!syncMenuOpen) return;
    const update = () => {
      const el = syncTriggerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const menuW = 196;
      let left = r.right - menuW;
      left = Math.max(8, Math.min(left, window.innerWidth - menuW - 8));
      let top = r.bottom + 4;
      if (top + 116 > window.innerHeight - 8) top = Math.max(8, r.top - 120);
      setSyncMenuPos({ left, top });
    };
    const raf = window.requestAnimationFrame(update);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [syncMenuOpen]);

  const [prevGraphFilterOpen, setPrevGraphFilterOpen] = useState(graphFilterOpen);
  if (prevGraphFilterOpen !== graphFilterOpen) {
    setPrevGraphFilterOpen(graphFilterOpen);
    if (!graphFilterOpen) setGraphFilterPos(null);
  }
  useLayoutEffect(() => {
    if (!graphFilterOpen) return;
    const update = () => {
      const el = graphFilterTriggerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const width = Math.min(240, window.innerWidth - 16);
      const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      if (below >= 200 || below >= above) {
        const top = Math.max(8, r.bottom + 4);
        setGraphFilterPos({ left, top, width, maxHeight: Math.max(160, window.innerHeight - top - 8) });
      } else {
        const maxHeight = Math.max(160, Math.min(360, above));
        const top = Math.max(8, r.top - maxHeight - 4);
        setGraphFilterPos({ left, top, width, maxHeight });
      }
    };
    const raf = window.requestAnimationFrame(update);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [graphFilterOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setCommitMenuOpen(false);
      setBranchMenuOpen(false);
      setSyncMenuOpen(false);
      setGraphFilterOpen(false);
      setCtxMenu(null);
      setGraphCtx(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Filtered branch groups (recent/local/remote).
  const branchNeedle = branchSearch.trim().toLowerCase();
  const localBranchNames = useMemo(
    () => new Set(branches.filter((b) => !b.isRemote).map((b) => b.name)),
    [branches],
  );
  const recentBranchList = recentBranches
    .filter((name) => localBranchNames.has(name))
    .filter((name) => !branchNeedle || name.toLowerCase().includes(branchNeedle));
  const localBranchList = branches.filter(
    (b) => !b.isRemote && (!branchNeedle || b.name.toLowerCase().includes(branchNeedle)),
  );
  const remoteBranchList = branches.filter(
    (b) => b.isRemote && (!branchNeedle || b.name.toLowerCase().includes(branchNeedle)),
  );
  const localBranchesForGraph = branches.filter((b) => !b.isRemote);
  const remoteBranchesForGraph = branches.filter((b) => b.isRemote);
  const graphNeedle = graphSearch.trim().toLowerCase();
  const graphRecentList = recentBranches
    .filter((name) => localBranchNames.has(name))
    .filter((name) => !graphNeedle || name.toLowerCase().includes(graphNeedle));
  const graphLocalList = localBranchesForGraph.filter((b) => !graphNeedle || b.name.toLowerCase().includes(graphNeedle));
  const graphRemoteList = remoteBranchesForGraph.filter((b) => !graphNeedle || b.name.toLowerCase().includes(graphNeedle));

  const unstagedAll: GitFileEntry[] = status ? [...status.unstaged, ...status.untracked] : [];
  const stagedAll: GitFileEntry[] = status?.staged ?? [];
  const changeCount = changeCountOf(status);
  const canCommit = Boolean(commitMsg.trim()) && stagedAll.length > 0;

  async function runAction(fn: () => Promise<unknown>, okMsg?: string): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (okMsg) flashNotice(okMsg);
      await refresh(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Git command failed');
    } finally {
      setBusy(false);
    }
  }

  async function runPathsAction(action: 'stage' | 'unstage' | 'discard', paths: string[]): Promise<void> {
    if (!threadId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    if (paths.length > 0) setBusyPaths(new Set(paths));
    try {
      if (action === 'stage') await vcoreApi.scStage(threadId, paths);
      else if (action === 'unstage') await vcoreApi.scUnstage(threadId, paths);
      else await vcoreApi.scDiscard(threadId, paths);
      await refresh(false);
      setSelectedKeys([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Git command failed');
    } finally {
      setBusyPaths(new Set());
      setBusy(false);
    }
  }

  async function runSyncAction(action: 'pull' | 'push'): Promise<void> {
    if (!threadId) return;
    setSyncing(action);
    setError(null);
    setNotice(null);
    try {
      if (action === 'pull') await vcoreApi.scPull(threadId);
      else await vcoreApi.scPush(threadId);
      flashNotice(action === 'pull' ? 'Pulled from the remote.' : 'Pushed to the remote.');
      await refresh(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : `${action === 'pull' ? 'Pull' : 'Push'} failed.`);
    } finally {
      setSyncing(null);
      setSyncMenuOpen(false);
    }
  }

  async function handleCommit(mode: 'commit' | 'amend' | 'push' | 'sync'): Promise<void> {
    if (!threadId) return;
    setCommitMenuOpen(false);
    if (!commitMsg.trim() || stagedAll.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    let failure = '';
    try {
      if (mode === 'amend') await vcoreApi.scCommitAmend(threadId, commitMsg.trim());
      else await vcoreApi.scCommit(threadId, commitMsg.trim());
      setCommitMsg('');
      if (mode === 'push') await vcoreApi.scPush(threadId);
      else if (mode === 'sync') await vcoreApi.scSync(threadId);
      flashNotice(
        mode === 'amend'
          ? 'Amended last commit'
          : mode === 'push'
            ? 'Committed & pushed'
            : mode === 'sync'
              ? 'Committed & synced'
              : 'Committed',
      );
    } catch (e) {
      failure = e instanceof Error ? e.message : 'Commit failed';
    }
    await refresh(false);
    if (failure) setError(failure);
    setBusy(false);
  }

  async function createBranch(): Promise<void> {
    if (!threadId) return;
    const name = newBranchName.trim();
    if (!name) {
      setError('Enter a branch name.');
      return;
    }
    setCreatingBranch(true);
    setError(null);
    try {
      await vcoreApi.scCreateBranch(threadId, name, true);
      setRecentBranches(rememberRecentBranch(threadId, name));
      setNewBranchName('');
      setShowBranchInput(false);
      setBranchMenuOpen(false);
      flashNotice(`Created branch ${name}`);
      await refresh(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create branch.');
    } finally {
      setCreatingBranch(false);
    }
  }

  async function switchBranch(target: string): Promise<void> {
    if (!threadId || switchingBranch) return;
    setSwitchingBranch(target);
    setError(null);
    try {
      await vcoreApi.scSwitchBranch(threadId, target);
      setRecentBranches(rememberRecentBranch(threadId, target));
      setBranchMenuOpen(false);
      flashNotice(`Switched to ${target}`);
      await refresh(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to switch branch.');
    } finally {
      setSwitchingBranch(null);
    }
  }

  async function deleteBranch(name: string): Promise<void> {
    if (!threadId || deletingBranch) return;
    setDeletingBranch(name);
    setError(null);
    setNotice(null);
    try {
      await vcoreApi.scDeleteBranch(threadId, name, true);
      setRecentBranches(getRecentBranches(threadId).filter((b) => b !== name));
      setDeleteBranchTarget(null);
      flashNotice(`Deleted branch ${name}`);
      await refresh(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to delete branch.');
    } finally {
      setDeletingBranch(null);
    }
  }

  async function mergeBranch(target: string): Promise<void> {
    if (!threadId || mergingBranch) return;
    setMergingBranch(target);
    setError(null);
    setNotice(null);
    try {
      await vcoreApi.scMerge(threadId, target);
      setMergeTarget(null);
      flashNotice(`Merged ${target}`);
      await refresh(false);
    } catch (e) {
      setMergeTarget(null);
      setError(e instanceof Error ? e.message : 'Merge failed');
    } finally {
      setMergingBranch(null);
    }
  }

  async function handleToggleCommit(hash: string): Promise<void> {
    if (!threadId) return;
    if (expandedHash === hash) {
      setExpandedHash(null);
      return;
    }
    setExpandedHash(hash);
    if (!commitFiles[hash]) {
      setLoadingHash(hash);
      try {
        const files = await vcoreApi.scCommitFiles(threadId, hash);
        setCommitFiles((prev) => ({ ...prev, [hash]: files }));
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to load commit files');
      } finally {
        setLoadingHash((curr) => (curr === hash ? null : curr));
      }
    }
  }

  function toggleGraphBranch(name: string): void {
    const current = graphBranchesRef.current;
    const next = current.includes(name) ? current.filter((x) => x !== name) : [...current, name];
    graphBranchesRef.current = next;
    setGraphBranches(next);
    void refresh(false, next);
  }

  function handleEntryClick(
    e: React.MouseEvent,
    key: string,
    groupKeys: string[],
  ): void {
    if (e.shiftKey && selectionAnchorRef.current && groupKeys.includes(selectionAnchorRef.current)) {
      const a = groupKeys.indexOf(selectionAnchorRef.current);
      const b = groupKeys.indexOf(key);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        setSelectedKeys(groupKeys.slice(lo, hi + 1));
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
    } else {
      setSelectedKeys([key]);
    }
    selectionAnchorRef.current = key;
  }

  function openEntryMenu(
    e: React.MouseEvent,
    entry: GitFileEntry,
    isStaged: boolean,
    deleted: boolean,
    groupKeys: string[],
  ): void {
    e.preventDefault();
    e.stopPropagation();
    const key = entryKey(entry.path, isStaged);
    const inSelection = selectedKeys.includes(key);
    const keys = inSelection ? groupKeys.filter((k) => selectedKeys.includes(k)) : [key];
    if (!inSelection) setSelectedKeys([key]);
    selectionAnchorRef.current = key;
    setCtxMenu({
      x: Math.max(8, Math.min(e.clientX, window.innerWidth - 220)),
      y: Math.max(8, Math.min(e.clientY, window.innerHeight - 260)),
      path: entry.path,
      staged: isStaged,
      deleted,
      paths: (keys.length ? keys : [key]).map((k) => k.slice(2)),
    });
  }

  function renderEntry(entry: GitFileEntry, isStaged: boolean, groupKeys: string[]) {
    const key = entryKey(entry.path, isStaged);
    const expanded = Boolean(expandedRows[key]);
    const selected = selectedKeys.includes(key);
    const busyPath = busyPaths.has(entry.path);
    const ch = (entry.status[0] || 'M').toUpperCase();
    const deleted = ch === 'D';
    return (
      <div key={key}>
        <div
          className="flex items-center gap-1.5 px-2 py-[3px] rounded-[3px] cursor-pointer select-none"
          style={{ background: selected ? 'var(--accent-soft)' : undefined }}
          onMouseEnter={(e) => {
            if (!selected) e.currentTarget.style.background = 'var(--bg-hover)';
          }}
          onMouseLeave={(e) => {
            if (!selected) e.currentTarget.style.background = '';
          }}
          title={`${entry.path} - double-click to view the diff`}
          onClick={(e) => handleEntryClick(e, key, groupKeys)}
          onDoubleClick={() => onOpenDiff(entry.path, isStaged)}
          onContextMenu={(e) => openEntryMenu(e, entry, isStaged, deleted, groupKeys)}
        >
          <button
            type="button"
            className="bg-transparent border-0 p-0 shrink-0"
            style={{ color: 'var(--text-muted)' }}
            onClick={(e) => {
              e.stopPropagation();
              setExpandedRows((prev) => ({ ...prev, [key]: !prev[key] }));
            }}
            aria-label={expanded ? 'Collapse file actions' : 'Expand file actions'}
          >
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
          {fileTypeIcon(baseName(entry.path))}
          <span
            className={`min-w-0 flex-1 truncate text-[12px] ${deleted ? 'line-through' : ''}`}
            style={{ color: deleted ? 'var(--text-muted)' : 'var(--text)' }}
          >
            {entry.path}
          </span>
          {busyPath ? (
            <Loader2 size={12} className="animate-spin shrink-0" style={{ color: 'var(--text-muted)' }} />
          ) : (
            <span
              className="text-[10px] shrink-0"
              style={{ color: isStaged ? '#34d399' : '#38bdf8' }}
            >
              {statusLabel(entry.status)}
            </span>
          )}
        </div>
        {expanded && (
          <div className="ml-6 px-2 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-transparent border-0 text-[11px] hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
                onClick={(e) => {
                  e.stopPropagation();
                  void runPathsAction(isStaged ? 'unstage' : 'stage', [entry.path]);
                }}
              >
                {isStaged ? <ArrowDownToLine size={12} /> : <ArrowUpFromLine size={12} />}
                {isStaged ? 'Unstage' : 'Stage'}
              </button>
              {!isStaged && (
                <button
                  type="button"
                  className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-transparent border-0 text-[11px] hover:bg-[var(--bg-hover)]"
                  style={{ color: '#f87171' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setDiscardTarget({ paths: [entry.path], label: entry.path });
                  }}
                >
                  <Trash2 size={12} />
                  Discard
                </button>
              )}
              <button
                type="button"
                className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-transparent border-0 text-[11px] hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDiff(entry.path, isStaged);
                }}
              >
                <FileCode2 size={12} />
                View Diff
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  function renderGroup(
    title: string,
    entries: GitFileEntry[],
    isStaged: boolean,
    allLabel: string,
    onAll: () => void,
  ) {
    const groupKeys = entries.map((e) => entryKey(e.path, isStaged));
    const selectedInGroup = groupKeys.filter((k) => selectedKeys.includes(k));
    return (
      <div className="mb-1">
        <div className="flex items-center gap-1 px-2 py-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
            {title}
          </span>
          <span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>{entries.length}</span>
          {selectedInGroup.length > 1 && (
            <span className="text-[10px]" style={{ color: 'var(--accent)' }}>
              {selectedInGroup.length} selected
            </span>
          )}
          <span className="flex-1" />
          {entries.length > 0 && (
            <button
              type="button"
              onClick={onAll}
              disabled={busy}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-transparent border-0 text-[10px] hover:bg-[var(--bg-hover)] disabled:opacity-40"
              style={{ color: 'var(--text-muted)' }}
            >
              {allLabel}
            </button>
          )}
        </div>
        {entries.length === 0 ? (
          <div className="px-2 py-1 text-[11px] italic" style={{ color: 'var(--text-muted)' }}>
            No changes
          </div>
        ) : (
          entries.map((e) => renderEntry(e, isStaged, groupKeys))
        )}
      </div>
    );
  }

  function renderBranchRow(branch: GitBranchInfo) {
    const current = !branch.isRemote && branch.name === status?.branch;
    const target = branch.isRemote ? branch.name.replace(/^[^/]+\//, '') : branch.name;
    return (
      <div key={`${branch.isRemote ? 'r' : 'l'}:${branch.name}`} className="flex items-center gap-1 px-2">
        <button
          type="button"
          onClick={() => {
            if (!current) void switchBranch(target);
          }}
          disabled={switchingBranch === target || current}
          className="min-w-0 flex-1 flex items-center gap-1.5 rounded px-1.5 py-1 text-left text-[12px] bg-transparent border-0 hover:bg-[var(--bg-hover)] disabled:opacity-50 disabled:cursor-default"
          style={{ color: current ? 'var(--accent)' : 'var(--text)' }}
        >
          {switchingBranch === target ? (
            <Loader2 size={12} className="animate-spin shrink-0" />
          ) : (
            <GitBranch size={12} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
          )}
          <span className="truncate">{branch.name}</span>
          {current && (
            <span className="ml-auto shrink-0 text-[9px] uppercase tracking-wide">Current</span>
          )}
        </button>
        {!branch.isRemote && !current && (
          <>
            <button
              type="button"
              title={`Merge ${branch.name} into current branch`}
              aria-label={`Merge ${branch.name} into current branch`}
              disabled={mergingBranch !== null}
              className="p-1 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)] shrink-0 disabled:opacity-40"
              style={{ color: 'var(--text-muted)' }}
              onClick={() => {
                setBranchMenuOpen(false);
                setMergeTarget(branch.name);
              }}
            >
              {mergingBranch === branch.name ? <Loader2 size={11} className="animate-spin" /> : <GitMerge size={11} />}
            </button>
            <button
              type="button"
              title={`Delete branch ${branch.name}`}
              aria-label={`Delete branch ${branch.name}`}
              disabled={deletingBranch !== null}
              className="p-1 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)] shrink-0 disabled:opacity-40"
              style={{ color: 'var(--text-muted)' }}
              onClick={() => {
                setBranchMenuOpen(false);
                setDeleteBranchTarget(branch.name);
              }}
            >
              <Trash2 size={11} />
            </button>
          </>
        )}
      </div>
    );
  }

  function renderHeader() {
    return (
      <div
        className="flex items-center gap-1.5 px-2.5 py-1.5 border-b shrink-0 min-w-0 min-h-10"
        style={{ borderColor: 'var(--border)' }}
      >
        <GitBranch size={14} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
        <span
          className="text-[11px] font-semibold uppercase tracking-wider truncate min-w-0"
          style={{ color: 'var(--text-muted)' }}
          title={status?.branch ?? 'Source Control'}
        >
          {status?.branch ?? 'Source Control'}
        </span>
        {status?.initialized && (status.ahead > 0 || status.behind > 0) && (
          <span
            className="flex items-center gap-1 text-[10px] tabular-nums shrink-0"
            style={{ color: 'var(--text-muted)' }}
            title={
              status.upstream
                ? `${status.ahead} to push, ${status.behind} to pull (vs ${status.upstream})`
                : 'No upstream branch - push or publish to set one'
            }
          >
            {status.ahead > 0 && (
              <span className="inline-flex items-center gap-0.5">
                <ArrowUpFromLine size={10} />
                {status.ahead}
              </span>
            )}
            {status.behind > 0 && (
              <span className="inline-flex items-center gap-0.5">
                <ArrowDownToLine size={10} />
                {status.behind}
              </span>
            )}
          </span>
        )}
        <span className="flex-1" />
        {threadId && (
          <button
            ref={syncTriggerRef}
            type="button"
            onClick={() => setSyncMenuOpen((v) => !v)}
            title={
              status?.upstream
                ? `Sync ${status.branch} with ${status.upstream}`
                : 'Fetch, pull or push this branch'
            }
            aria-label="Sync with the remote"
            className="flex items-center gap-0.5 h-6 px-1 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)] shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <Cloud size={14} />
            <ChevronDown size={10} className={`transition-transform ${syncMenuOpen ? 'rotate-180' : ''}`} />
          </button>
        )}
        {threadId && (
          <button
            type="button"
            title="Connect remote repository"
            aria-label="Connect remote repository"
            className="flex items-center justify-center w-6 h-6 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)] shrink-0"
            style={{ color: 'var(--text-muted)' }}
            onClick={() => setGitModalTab('connect')}
          >
            <Globe size={14} />
          </button>
        )}
        {threadId && localWorkspace && status?.initialized && (
          <button
            type="button"
            title="Git credentials for shell commands (git push in a terminal)"
            aria-label="Git credentials for shell commands"
            className="flex items-center justify-center w-6 h-6 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)] shrink-0"
            style={{ color: 'var(--text-muted)' }}
            onClick={() => setGitModalTab('credentials')}
          >
            <KeyRound size={14} />
          </button>
        )}
        {threadId && !remoteWorkspace && status?.initialized && (
          <button
            type="button"
            title="Remove repository (the files stay)"
            aria-label="Remove repository"
            className="flex items-center justify-center w-6 h-6 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)] shrink-0 disabled:opacity-40"
            style={{ color: 'var(--text-muted)' }}
            disabled={busy}
            onClick={() => setRemoveRepoOpen(true)}
          >
            <Trash2 size={14} />
          </button>
        )}
        {threadId && (
          <button
            type="button"
            title="Refresh (fetches from the remote first)"
            aria-label="Refresh source control"
            className="flex items-center justify-center w-6 h-6 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)] shrink-0 disabled:opacity-40"
            style={{ color: 'var(--text-muted)' }}
            onClick={() => void refreshFromRemote()}
            disabled={refreshing || busy}
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
          </button>
        )}
        {onToggleExpand && (
          <button
            type="button"
            className="flex items-center justify-center w-6 h-6 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)] shrink-0"
            style={{ color: 'var(--text-muted)' }}
            title={panelExpanded ? 'Restore panel size' : 'Maximize panel'}
            aria-label={panelExpanded ? 'Restore panel size' : 'Maximize panel'}
            aria-pressed={panelExpanded}
            onClick={onToggleExpand}
          >
            {panelExpanded ? <Minimize size={14} /> : <Scan size={14} />}
          </button>
        )}
        {onClose && (
          <button
            type="button"
            className="flex items-center justify-center w-6 h-6 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)] shrink-0"
            style={{ color: 'var(--text-muted)' }}
            title="Close panel"
            aria-label="Close panel"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        )}
      </div>
    );
  }

  function renderCommitBox() {
    return (
      <div className="px-3 py-2 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
        <textarea
          rows={2}
          className="w-full px-2 py-1.5 rounded border outline-none text-[12px] resize-none leading-snug"
          style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
          placeholder="Message (Ctrl+Enter to commit)"
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && canCommit) {
              e.preventDefault();
              void handleCommit('commit');
            }
          }}
        />
        <div className="mt-1.5 flex items-center gap-1 relative" ref={commitMenuRef}>
          <button
            type="button"
            className="flex-1 h-7 rounded-l-md font-medium flex items-center justify-center gap-1.5 text-[12px] disabled:opacity-40 disabled:cursor-not-allowed"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            disabled={busy || !canCommit}
            onClick={() => void handleCommit('commit')}
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
            Commit
          </button>
          <button
            type="button"
            className="w-7 h-7 rounded-r-md border-l flex items-center justify-center disabled:opacity-40"
            style={{
              background: 'var(--btn-primary-bg)',
              color: 'var(--btn-primary-fg)',
              borderColor: 'rgba(255,255,255,0.18)',
            }}
            title="More commit actions"
            aria-label="More commit actions"
            disabled={busy}
            onClick={() => setCommitMenuOpen((v) => !v)}
          >
            <ChevronDown size={12} />
          </button>
          {commitMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-[9940]"
                onMouseDown={() => setCommitMenuOpen(false)}
              />
              <div
                className="absolute right-0 top-full mt-1 z-[9950] w-48 rounded-lg border py-1 text-[12px] shadow-2xl oc-surface-floating"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-popover)', color: 'var(--text)' }}
              >
                <button
                  type="button"
                  className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  disabled={!canCommit}
                  onClick={() => void handleCommit('commit')}
                >
                  Commit
                </button>
                <button
                  type="button"
                  className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  disabled={!canCommit}
                  onClick={() => void handleCommit('amend')}
                >
                  Commit (Amend)
                </button>
                <div className="my-1 h-px" style={{ background: 'var(--border-muted)' }} />
                <button
                  type="button"
                  className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  disabled={!canCommit}
                  onClick={() => void handleCommit('push')}
                >
                  Commit &amp; Push
                </button>
                <button
                  type="button"
                  className="w-full px-3 py-1.5 text-left hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  disabled={!canCommit}
                  onClick={() => void handleCommit('sync')}
                >
                  Commit &amp; Synch
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  function renderBranchBox() {
    return (
      <div
        className="relative px-1.5 py-1.5 border-b shrink-0"
        style={{ borderColor: 'var(--border)' }}
      >
        {showBranchInput ? (
          <div className="flex items-center gap-1 px-1">
            <input
              value={newBranchName}
              onChange={(e) => setNewBranchName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void createBranch();
                if (e.key === 'Escape') {
                  setShowBranchInput(false);
                  setBranchMenuOpen(false);
                }
                e.stopPropagation();
              }}
              placeholder="New branch name"
              autoFocus
              className="flex-1 min-w-0 px-2 py-1 rounded border text-[12px] outline-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
            />
            <button
              type="button"
              title="Create branch"
              aria-label="Create branch"
              disabled={creatingBranch || !newBranchName.trim()}
              className="flex items-center justify-center w-6 h-6 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)] disabled:opacity-40"
              style={{ color: 'var(--accent)' }}
              onClick={() => void createBranch()}
            >
              {creatingBranch ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
            </button>
            <button
              type="button"
              title="Cancel"
              aria-label="Cancel new branch"
              className="flex items-center justify-center w-6 h-6 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
              onClick={() => {
                setShowBranchInput(false);
                setNewBranchName('');
                setBranchMenuOpen(false);
              }}
            >
              <X size={13} />
            </button>
          </div>
        ) : (
          <button
            ref={branchTriggerRef}
            type="button"
            onClick={() => {
              setBranchSearch('');
              setBranchMenuOpen((v) => !v);
            }}
            title={status?.branch ? `On branch ${status.branch}` : 'Branches'}
            className="w-full flex items-center justify-between gap-1.5 px-1 py-1 rounded bg-transparent border-0 text-[12px] hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text)' }}
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <GitBranch size={12} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
              <span className="truncate font-medium">{status?.branch ?? 'Branches'}</span>
            </span>
            <ChevronDown
              size={12}
              className={`shrink-0 transition-transform ${branchMenuOpen ? 'rotate-180' : ''}`}
              style={{ color: 'var(--text-muted)' }}
            />
          </button>
        )}
      </div>
    );
  }

  function renderGraph() {
    if (commits.length === 0) {
      return (
        <div className="px-2 py-1 text-[11px] italic" style={{ color: 'var(--text-muted)' }}>
          No commits yet
        </div>
      );
    }
    return (
      <div className="px-1.5 py-1">
        <GitGraph
          commits={commits}
          expandedHash={expandedHash}
          commitFiles={commitFiles}
          loadingHash={loadingHash}
          onToggleCommit={handleToggleCommit}
          onOpenCommitFile={onOpenCommitDiff}
          onContextMenu={(e, commit) => {
            e.preventDefault();
            setGraphCtx({
              x: Math.max(8, Math.min(e.clientX, window.innerWidth - 220)),
              y: Math.max(8, Math.min(e.clientY, window.innerHeight - 200)),
              commit,
            });
          }}
        />
      </div>
    );
  }

  const menuItem =
    'w-full px-3 py-1.5 text-left flex items-center gap-2 text-[12px] bg-transparent border-0 hover:bg-[var(--bg-hover)]';

  return (
    <div
      className="flex-1 w-full h-full flex flex-col min-h-0 text-xs"
      style={{ background: 'var(--bg)', color: 'var(--text)' }}
    >
      {renderHeader()}

      {threadId && status?.initialized === true && (
        <>
          {renderCommitBox()}
          {renderBranchBox()}
        </>
      )}

      {(error || notice) && threadId && (
        <div
          className="px-3 py-1.5 border-b text-[11px] break-words shrink-0 flex items-start gap-1.5"
          style={{
            borderColor: 'var(--border)',
            color: error ? 'var(--error)' : '#34d399',
            background: error ? undefined : 'var(--bg-subtle)',
          }}
        >
          <span className="min-w-0 flex-1">{error || notice}</span>
          <button
            type="button"
            className="shrink-0 bg-transparent border-0 p-0.5 hover:bg-[var(--bg-hover)] rounded"
            style={{ color: 'var(--text-muted)' }}
            aria-label="Dismiss message"
            onClick={() => {
              setError(null);
              setNotice(null);
            }}
          >
            <X size={12} />
          </button>
        </div>
      )}

      <div ref={bodyRef} className="flex-1 min-h-0 overflow-y-auto py-1 pb-9">
        {!threadId ? (
          <div className="px-3 py-3 text-[12px]" style={{ color: 'var(--text-muted)' }}>
            Start or select a session for Source Control.
          </div>
        ) : !status ? (
          refreshing ? (
            <div className="flex items-center justify-center h-16" style={{ color: 'var(--text-muted)' }}>
              <Loader2 size={16} className="animate-spin" />
            </div>
          ) : (
            <div className="px-3 py-4 text-[12px]" style={{ color: 'var(--text-muted)' }}>
              No git repository available for this workspace.
            </div>
          )
        ) : status.initialized === false ? (
          <div className="px-3 py-6 flex flex-col items-center gap-2 text-center">
            <GitBranch size={22} style={{ color: 'var(--text-muted)' }} />
            <div className="text-[12px] font-medium">No repository initialized</div>
            <p className="text-[11px] max-w-[220px] m-0" style={{ color: 'var(--text-muted)' }}>
              Initialize a git repository to track changes in this workspace.
            </p>
            <button
              type="button"
              className="mt-1 flex items-center gap-1.5 px-3 py-1.5 rounded font-medium text-[12px] disabled:opacity-40"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              onClick={() => void runAction(() => vcoreApi.scInit(threadId), 'Repository initialized')}
              disabled={busy}
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <GitBranch size={13} />}
              Initialize Repository
            </button>
            {localWorkspace && (
              <button
                type="button"
                className="mt-1 flex items-center gap-1.5 px-3 py-1.5 rounded border text-[12px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                onClick={() => setGitModalTab('clone')}
              >
                <Globe size={13} />
                Clone Repository...
              </button>
            )}
          </div>
        ) : (
          <>
            {/* oxlint-disable react/refs -- renderGroup only touches selectionAnchorRef inside pointer event handlers */}
            {renderGroup(
              'Staged Changes',
              stagedAll,
              true,
              'Unstage all',
              () => void runPathsAction('unstage', []),
            )}
            {renderGroup(
              'Changes',
              unstagedAll,
              false,
              'Stage all',
              () => void runPathsAction('stage', []),
            )}
            {/* oxlint-enable react/refs */}

            <div className="mt-2 border-t pt-1" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center gap-1 px-2 py-1">
                <GitCommitHorizontal size={12} style={{ color: 'var(--text-muted)' }} />
                <span
                  className="text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Commits
                </span>
                <span className="flex-1" />
                <button
                  ref={graphFilterTriggerRef}
                  type="button"
                  title="Filter graph by branch"
                  onClick={() => {
                    setGraphSearch('');
                    setGraphFilterOpen((v) => !v);
                  }}
                  className="flex items-center gap-1 h-5 px-1.5 rounded text-[10px] font-medium bg-transparent border-0 hover:bg-[var(--bg-hover)]"
                  style={{ color: graphBranches.length > 0 ? 'var(--accent)' : 'var(--text-muted)' }}
                >
                  <GitBranch size={12} />
                  <span className="max-w-[90px] truncate">
                    {graphBranches.length === 0
                      ? 'All'
                      : graphBranches.length === 1
                        ? graphBranches[0]
                        : `${graphBranches.length} branches`}
                  </span>
                  <ChevronDown size={10} className={`transition-transform ${graphFilterOpen ? 'rotate-180' : ''}`} />
                </button>
                <button
                  type="button"
                  title="Refresh graph"
                  aria-label="Refresh graph"
                  onClick={() => void refresh(false)}
                  className="flex items-center justify-center w-5 h-5 rounded bg-transparent border-0 hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
                </button>
              </div>
              {renderGraph()}
              {commits.length > 0 && (
                <div className="flex items-center justify-center gap-2 px-2 py-2">
                  {refreshing ? (
                    <Loader2 size={12} className="animate-spin" style={{ color: 'var(--text-muted)' }} />
                  ) : logLimit < 200 && commits.length >= logLimit ? (
                    <button
                      type="button"
                      className="text-[11px] bg-transparent border-0 hover:text-[var(--text)]"
                      style={{ color: 'var(--text-muted)' }}
                      onClick={() => {
                        const next = Math.min(200, logLimit + 50);
                        logLimitRef.current = next;
                        setLogLimit(next);
                        void refresh(false, graphBranchesRef.current, next);
                      }}
                    >
                      Load more (showing {commits.length})
                    </button>
                  ) : (
                    <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {logLimit >= 200
                        ? `Last ${commits.length} commits`
                        : `${commits.length} commit${commits.length === 1 ? '' : 's'}`}
                    </span>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Sync menu (Fetch / Pull / Push) */}
      {syncMenuOpen && syncMenuPos && typeof document !== 'undefined' && createPortal(
        <>
          <div className="fixed inset-0 z-[9960]" onMouseDown={() => setSyncMenuOpen(false)} />
          <div
            className="fixed z-[9961] w-[196px] py-1 rounded-lg border shadow-2xl"
            style={{ left: syncMenuPos.left, top: syncMenuPos.top, background: 'var(--bg-popover)', borderColor: 'var(--border-strong)' }}
          >
            <button
              type="button"
              className={menuItem}
              onClick={() => {
                setSyncMenuOpen(false);
                void refreshFromRemote();
              }}
            >
              <RefreshCw size={12} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
              <span className="mr-auto">Fetch</span>
            </button>
            <button
              type="button"
              className={menuItem}
              disabled={syncing !== null}
              onClick={() => void runSyncAction('pull')}
            >
              {syncing === 'pull' ? (
                <Loader2 size={12} className="animate-spin shrink-0" />
              ) : (
                <ArrowDownToLine size={12} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
              )}
              <span className="mr-auto">Pull{status?.behind ? ` (${status.behind})` : ''}</span>
            </button>
            <button
              type="button"
              className={menuItem}
              disabled={syncing !== null}
              onClick={() => void runSyncAction('push')}
            >
              {syncing === 'push' ? (
                <Loader2 size={12} className="animate-spin shrink-0" />
              ) : (
                <ArrowUpFromLine size={12} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
              )}
              <span className="mr-auto">Push{status?.ahead ? ` (${status.ahead})` : ''}</span>
            </button>
          </div>
        </>,
        document.body,
      )}

      {/* Branch picker (portaled + clamped for narrow panels) */}
      {branchMenuOpen && branchMenuPos && threadId && typeof document !== 'undefined' && createPortal(
        <>
          <div className="fixed inset-0 z-[9960]" onMouseDown={() => setBranchMenuOpen(false)} />
          <div
            className="fixed z-[9961] flex flex-col overflow-hidden rounded-lg border shadow-2xl"
            style={{
              left: branchMenuPos.left,
              top: branchMenuPos.top,
              width: branchMenuPos.width,
              maxHeight: branchMenuPos.maxHeight,
              background: 'var(--bg-popover)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text)',
            }}
          >
            <div className="px-2 pt-1 pb-1 shrink-0">
              <input
                value={branchSearch}
                onChange={(e) => setBranchSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setBranchMenuOpen(false);
                  e.stopPropagation();
                }}
                placeholder="Search branches..."
                autoFocus
                className="w-full px-2 py-1 rounded border text-[12px] outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
              />
            </div>
            {changeCount > 0 && (
              <div
                className="mx-2 mb-1 flex items-start gap-1.5 rounded px-2 py-1 text-[11px] shrink-0"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
              >
                <AlertTriangle size={12} className="shrink-0 mt-[2px]" style={{ color: '#fbbf24' }} />
                <span>
                  {changeCount} uncommitted change{changeCount > 1 ? 's' : ''} - they follow you across a switch, and git refuses if they collide.
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                setShowBranchInput(true);
                setBranchMenuOpen(false);
              }}
              className="mx-2 mb-1 flex items-center gap-1.5 rounded px-2 py-1.5 text-[12px] bg-transparent border-0 hover:bg-[var(--bg-hover)] shrink-0"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text)' }}
            >
              <Plus size={12} />
              Create new branch...
            </button>
            <div className="min-h-0 flex-1 overflow-y-auto pb-1">
              {recentBranchList.length > 0 && (
                <>
                  <div className="px-3 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    Recent branches
                  </div>
                  {recentBranchList.map((name) => renderBranchRow({ name, current: false, isRemote: false }))}
                </>
              )}
              {localBranchList.length > 0 && (
                <>
                  <div className="px-3 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    Local branches
                  </div>
                  {localBranchList.map((b) => renderBranchRow(b))}
                </>
              )}
              {remoteBranchList.length > 0 && (
                <>
                  <div className="px-3 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    Remote branches
                  </div>
                  {remoteBranchList.map((b) => renderBranchRow(b))}
                </>
              )}
              {localBranchList.length === 0 && remoteBranchList.length === 0 && (
                <div className="px-3 py-2 text-[11px] italic" style={{ color: 'var(--text-muted)' }}>
                  No branch matches "{branchSearch.trim()}".
                </div>
              )}
            </div>
          </div>
        </>,
        document.body,
      )}

      {/* Graph branch filter */}
      {graphFilterOpen && graphFilterPos && typeof document !== 'undefined' && createPortal(
        <>
          <div className="fixed inset-0 z-[9960]" onMouseDown={() => setGraphFilterOpen(false)} />
          <div
            className="fixed z-[9961] flex flex-col overflow-hidden rounded-lg border py-1 shadow-2xl"
            style={{
              left: graphFilterPos.left,
              top: graphFilterPos.top,
              width: graphFilterPos.width,
              maxHeight: graphFilterPos.maxHeight,
              background: 'var(--bg-popover)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text)',
            }}
          >
            <button
              type="button"
              onClick={() => {
                graphBranchesRef.current = [];
                setGraphBranches([]);
                setGraphFilterOpen(false);
                void refresh(false, []);
              }}
              className={`w-full flex items-center justify-start gap-2 px-3 py-1.5 text-left text-[12px] bg-transparent border-0 hover:bg-[var(--bg-hover)] ${
                graphBranches.length === 0 ? 'text-[var(--accent)]' : 'text-[var(--text)]'
              }`}
            >
              <span
                className="flex items-center justify-center w-3.5 h-3.5 shrink-0 rounded border"
                style={
                  graphBranches.length === 0
                    ? { borderColor: 'var(--accent)', background: 'var(--accent)' }
                    : { borderColor: 'var(--border-strong)' }
                }
              >
                {graphBranches.length === 0 && <Check size={10} color="#fff" />}
              </span>
              <span className="flex items-center gap-1.5">
                <GitBranch size={12} className="shrink-0" />
                All branches
              </span>
            </button>
            <div className="my-1 h-px" style={{ background: 'var(--border-muted)' }} />
            <div className="px-2 pb-1 shrink-0">
              <input
                value={graphSearch}
                onChange={(e) => setGraphSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setGraphFilterOpen(false);
                  e.stopPropagation();
                }}
                placeholder="Search branches..."
                className="w-full px-2 py-1 rounded border text-[12px] outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {graphRecentList.length > 0 && (
                <>
                  <div className="px-3 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    Recent branches
                  </div>
                  {graphRecentList.map((name) => renderGraphBranchRow(name))}
                </>
              )}
              {graphLocalList.length > 0 && (
                <>
                  <div className="px-3 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    Local branches
                  </div>
                  {graphLocalList.map((b) => renderGraphBranchRow(b.name))}
                </>
              )}
              {graphRemoteList.length > 0 && (
                <>
                  <div className="px-3 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    Remote branches
                  </div>
                  {graphRemoteList.map((b) => renderGraphBranchRow(b.name))}
                </>
              )}
              {graphLocalList.length === 0 && graphRemoteList.length === 0 && (
                <div className="px-3 py-2 text-[11px] italic" style={{ color: 'var(--text-muted)' }}>
                  No branch matches "{graphSearch.trim()}".
                </div>
              )}
            </div>
          </div>
        </>,
        document.body,
      )}

      {/* File context menu */}
      {ctxMenu && (
        <>
          <div className="fixed inset-0 z-[9970]" onMouseDown={() => setCtxMenu(null)} />
          <div
            className="fixed z-[9971] min-w-[190px] rounded-lg border py-1 shadow-2xl text-xs"
            style={{
              left: ctxMenu.x,
              top: ctxMenu.y,
              background: 'var(--bg-popover)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text)',
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            {ctxMenu.paths.length > 1 && (
              <div className="px-3 py-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {ctxMenu.paths.length} files
              </div>
            )}
            {onRevealFile && !ctxMenu.deleted && ctxMenu.paths.length === 1 && (
              <>
                <button
                  type="button"
                  className={menuItem}
                  onClick={() => {
                    const c = ctxMenu;
                    setCtxMenu(null);
                    onRevealFile(c.path);
                  }}
                >
                  <FileSearch size={12} /> Go to File
                </button>
                <div className="my-1 h-px" style={{ background: 'var(--border-muted)' }} />
              </>
            )}
            {ctxMenu.paths.length === 1 && (
              <button
                type="button"
                className={menuItem}
                onClick={() => {
                  const c = ctxMenu;
                  setCtxMenu(null);
                  onOpenDiff(c.path, c.staged);
                }}
              >
                <FileCode2 size={12} /> View Diff
              </button>
            )}
            {onOpenFile && !ctxMenu.deleted && ctxMenu.paths.length === 1 && (
              <button
                type="button"
                className={menuItem}
                onClick={() => {
                  const c = ctxMenu;
                  setCtxMenu(null);
                  onOpenFile(c.path);
                }}
              >
                <FileCode2 size={12} /> Open in Preview
              </button>
            )}
            {localWorkspace && !ctxMenu.deleted && ctxMenu.paths.length === 1 && (onOpenLocalFile || onRevealLocalFile) && (
              <>
                {onOpenLocalFile && (
                  <button
                    type="button"
                    className={menuItem}
                    onClick={() => {
                      const c = ctxMenu;
                      setCtxMenu(null);
                      onOpenLocalFile(c.path);
                    }}
                  >
                    <ExternalLink size={12} /> Open File
                  </button>
                )}
                {onRevealLocalFile && (
                  <button
                    type="button"
                    className={menuItem}
                    onClick={() => {
                      const c = ctxMenu;
                      setCtxMenu(null);
                      onRevealLocalFile(c.path);
                    }}
                  >
                    <FolderOpen size={12} /> Reveal in File Explorer
                  </button>
                )}
              </>
            )}
            <div className="my-1 h-px" style={{ background: 'var(--border-muted)' }} />
            {ctxMenu.staged ? (
              <button
                type="button"
                className={menuItem}
                onClick={() => {
                  const c = ctxMenu;
                  setCtxMenu(null);
                  void runPathsAction('unstage', c.paths);
                }}
              >
                <ArrowDownToLine size={12} /> Unstage{ctxMenu.paths.length > 1 ? ` ${ctxMenu.paths.length} files` : ''}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className={menuItem}
                  onClick={() => {
                    const c = ctxMenu;
                    setCtxMenu(null);
                    void runPathsAction('stage', c.paths);
                  }}
                >
                  <ArrowUpFromLine size={12} /> Stage{ctxMenu.paths.length > 1 ? ` ${ctxMenu.paths.length} files` : ''}
                </button>
                <button
                  type="button"
                  className={menuItem}
                  style={{ color: '#f87171' }}
                  onClick={() => {
                    const c = ctxMenu;
                    setCtxMenu(null);
                    setDiscardTarget({
                      paths: c.paths,
                      label: c.paths.length > 1 ? `${c.paths.length} changed file(s)` : c.path,
                    });
                  }}
                >
                  <Trash2 size={12} /> Discard{ctxMenu.paths.length > 1 ? ` ${ctxMenu.paths.length} files` : ''}
                </button>
              </>
            )}
            {ctxMenu.paths.length === 1 && (
              <>
                <div className="my-1 h-px" style={{ background: 'var(--border-muted)' }} />
                <button
                  type="button"
                  className={menuItem}
                  onClick={() => {
                    const p = ctxMenu.path;
                    setCtxMenu(null);
                    void navigator.clipboard.writeText(p).catch(() => {});
                  }}
                >
                  Copy Relative Path
                </button>
                <button
                  type="button"
                  className={menuItem}
                  onClick={() => {
                    const fn = ctxMenu.path.split('/').pop() || ctxMenu.path;
                    setCtxMenu(null);
                    void navigator.clipboard.writeText(fn).catch(() => {});
                  }}
                >
                  Copy File Name
                </button>
              </>
            )}
          </div>
        </>
      )}

      {/* Commit graph context menu */}
      {graphCtx && (
        <>
          <div className="fixed inset-0 z-[9970]" onMouseDown={() => setGraphCtx(null)} />
          <div
            className="fixed z-[9971] min-w-[200px] rounded-lg border py-1 shadow-2xl text-xs"
            style={{
              left: graphCtx.x,
              top: graphCtx.y,
              background: 'var(--bg-popover)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text)',
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="px-3 py-1 text-[10px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
              {graphCtx.commit.hash}
            </div>
            <div className="px-3 pb-1 text-[11px] truncate">{graphCtx.commit.subject}</div>
            <div className="my-1 h-px" style={{ background: 'var(--border-muted)' }} />
            <button
              type="button"
              className={menuItem}
              onClick={() => {
                const c = graphCtx;
                setGraphCtx(null);
                void navigator.clipboard.writeText(c.commit.hash).catch(() => {});
                flashNotice('Commit hash copied.');
              }}
            >
              Copy commit hash
            </button>
            <button
              type="button"
              className={menuItem}
              onClick={() => {
                setGraphCtx(null);
                setBranchMenuOpen(false);
                setShowBranchInput(true);
              }}
            >
              Create branch here...
            </button>
          </div>
        </>
      )}

      <GitRemoteModal
        open={gitModalTab !== null}
        initialTab={gitModalTab ?? 'connect'}
        threadId={threadId}
        status={status}
        onClose={() => setGitModalTab(null)}
        onChanged={() => void refresh(false)}
      />

      {discardTarget && (
        <ConfirmDialog
          title="Discard changes?"
          message={`This will permanently discard local changes in ${discardTarget.label}. Untracked files will be deleted.`}
          confirmText="Discard"
          variant="danger"
          onNo={() => setDiscardTarget(null)}
          onYes={async () => {
            const target = discardTarget;
            setDiscardTarget(null);
            await runPathsAction('discard', target.paths);
          }}
        />
      )}

      {removeRepoOpen && (
        <ConfirmDialog
          title="Remove the repository?"
          message="This deletes the .git of this workspace: commit history, branches and the remote configuration. The files stay exactly as they are. Commits that were never pushed cannot be recovered."
          confirmText="Remove repository"
          variant="danger"
          onNo={() => setRemoveRepoOpen(false)}
          onYes={async () => {
            setRemoveRepoOpen(false);
            await runAction(() => vcoreApi.scRemoveRepo(threadId!), 'Repository removed');
          }}
        />
      )}

      {deleteBranchTarget && (
        <ConfirmDialog
          title={`Delete branch ${deleteBranchTarget}?`}
          message={
            <div className="space-y-1.5">
              <div>
                This deletes the local branch <span className="font-semibold text-[var(--text)]">{deleteBranchTarget}</span>.
              </div>
              <div className="opacity-80">
                Commits on this branch that were never merged or pushed will not be reachable from any branch.
              </div>
              <div className="opacity-80">
                If the branch is checked out in an isolated Git workspace, that worktree checkout is removed too.
              </div>
            </div>
          }
          confirmText="Delete branch"
          variant="danger"
          onNo={() => setDeleteBranchTarget(null)}
          onYes={() => deleteBranch(deleteBranchTarget)}
        />
      )}

      {mergeTarget && (
        <ConfirmDialog
          title={`Merge ${mergeTarget}?`}
          message={
            <div className="space-y-1.5">
              <div>
                Merge <span className="font-semibold text-[var(--text)]">{mergeTarget}</span> into the current branch
                <span className="font-semibold text-[var(--text)]"> {status?.branch ?? ''}</span>?
              </div>
              <div className="opacity-80">
                This creates a merge commit (or fast-forwards when possible). Conflicts will leave the repository needing resolution.
              </div>
            </div>
          }
          confirmText="Merge"
          onNo={() => setMergeTarget(null)}
          onYes={() => mergeBranch(mergeTarget)}
        />
      )}
    </div>
  );

  function renderGraphBranchRow(branchName: string) {
    const active = graphBranches.includes(branchName);
    return (
      <button
        key={`g:${branchName}`}
        type="button"
        onClick={() => toggleGraphBranch(branchName)}
        role="checkbox"
        aria-checked={active}
        className="w-full flex items-center justify-start gap-2 px-3 py-1.5 text-[12px] text-left bg-transparent border-0 hover:bg-[var(--bg-hover)]"
        style={{ color: active ? 'var(--accent)' : 'var(--text)' }}
      >
        <span
          className="flex items-center justify-center w-3.5 h-3.5 shrink-0 rounded border"
          style={
            active
              ? { borderColor: 'var(--accent)', background: 'var(--accent)' }
              : { borderColor: 'var(--border-strong)' }
          }
        >
          {active && <Check size={10} color="#fff" />}
        </span>
        <span className="mr-auto truncate text-left">{branchName}</span>
      </button>
    );
  }
}
