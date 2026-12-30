import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  Filter,
  GitCompare,
  Loader2,
  Minimize,
  PanelsTopLeft,
  Regex,
  Replace,
  ReplaceAll,
  Scan,
  Search,
  Settings2,
  WholeWord,
  X,
} from 'lucide-react';
import { vcoreApi } from '../lib/api';
import { ConfirmDialog } from './ConfirmDialog';

interface SearchMatch {
  lineNumber: number;
  line: string;
}

interface SearchFileGroup {
  path: string;
  name: string;
  matches: SearchMatch[];
}

interface FindResponse {
  query: string;
  total: number;
  truncated: boolean;
  groups: SearchFileGroup[];
}

export interface WorkspaceSearchPanelProps {
  threadId: string | null;
  serverOnline: boolean;
  openPaths?: string[];
  onOpenMatch: (path: string, lineNumber: number, query: string, caseSensitive: boolean) => void;
  onFilesModified?: () => void;
  onClose?: () => void;
  onToggleExpand?: () => void;
  panelExpanded?: boolean;
}

const norm = (p: string) => p.replace(/\\/g, '/');

function HighlightedLine({
  text,
  query,
  caseSensitive,
  useRegex,
  wholeWord,
}: {
  text: string;
  query: string;
  caseSensitive: boolean;
  useRegex: boolean;
  wholeWord: boolean;
}) {
  const parts = useMemo<React.ReactNode[]>(() => {
    const needle = query.trim();
    if (!needle) return [text];
    let source = useRegex ? needle : needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (wholeWord) source = `\\b(?:${source})\\b`;
    let re: RegExp;
    try {
      re = new RegExp(source, caseSensitive ? 'g' : 'gi');
    } catch {
      return [text];
    }
    const nodes: React.ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      if (m.index > last) nodes.push(text.slice(last, m.index));
      nodes.push(
        <mark
          key={`${m.index}-${m[0]}`}
          className="rounded-[2px] px-[1px]"
          style={{ background: 'rgba(234, 179, 8, 0.35)', color: 'var(--text)' }}
        >
          {m[0]}
        </mark>,
      );
      last = m.index + m[0].length;
    }
    if (last < text.length) nodes.push(text.slice(last));
    return nodes.length ? nodes : [text];
  }, [text, query, caseSensitive, useRegex, wholeWord]);
  return <>{parts}</>;
}

const toggleFlag = (set: React.Dispatch<React.SetStateAction<boolean>>) => set((v) => !v);

export function WorkspaceSearchPanel({
  threadId,
  serverOnline,
  openPaths,
  onOpenMatch,
  onFilesModified,
  onClose,
  onToggleExpand,
  panelExpanded = false,
}: WorkspaceSearchPanelProps) {
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const [onlyOpenEditors, setOnlyOpenEditors] = useState(false);
  const [onlyChangedFiles, setOnlyChangedFiles] = useState(false);
  const [useExcludeSettings, setUseExcludeSettings] = useState(true);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceValue, setReplaceValue] = useState('');
  const [preserveCase, setPreserveCase] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [result, setResult] = useState<FindResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [changedPaths, setChangedPaths] = useState<string[]>([]);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const seqRef = useRef(0);
  const noticeTimerRef = useRef<number | null>(null);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 3600);
  }, []);

  useEffect(
    () => () => {
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    },
    [],
  );

  const gitPollKey = threadId && serverOnline ? threadId : null;
  const [prevGitPollKey, setPrevGitPollKey] = useState(gitPollKey);
  if (prevGitPollKey !== gitPollKey) {
    setPrevGitPollKey(gitPollKey);
    if (!gitPollKey) setChangedPaths([]);
  }
  // Track git changed files for "Search only in Changed Files".
  useEffect(() => {
    if (!threadId || !serverOnline) return;
    let alive = true;
    const poll = () => {
      vcoreApi
        .scStatus(threadId)
        .then((st) => {
          if (!alive) return;
          if (!st?.initialized) {
            setChangedPaths([]);
          } else {
            const set = new Set<string>();
            for (const f of st.staged ?? []) set.add(norm(f.path));
            for (const f of st.unstaged ?? []) set.add(norm(f.path));
            for (const f of st.untracked ?? []) set.add(norm(f.path));
            setChangedPaths(Array.from(set));
          }
        })
        .catch(() => {
          if (alive) setChangedPaths([]);
        });
    };
    poll();
    const id = window.setInterval(poll, 8000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [threadId, serverOnline]);

  const hasChanges = changedPaths.length > 0;

  const allowedPaths = useMemo<Set<string> | null>(() => {
    const changed = onlyChangedFiles ? new Set(changedPaths) : null;
    const open = onlyOpenEditors ? new Set((openPaths ?? []).map(norm)) : null;
    if (!changed && !open) return null;
    if (changed && open) return new Set([...changed].filter((p) => open.has(p)));
    return changed ?? open;
  }, [onlyChangedFiles, onlyOpenEditors, changedPaths, openPaths]);

  const runSearch = useCallback(async () => {
    const q = query.trim();
    const seq = ++seqRef.current;
    if (!q || !threadId || !serverOnline) {
      setResult(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await vcoreApi.fmFind(threadId, {
        q,
        limit: 500,
        caseSensitive,
        wholeWord,
        regex: useRegex,
        include: include.trim() || undefined,
        exclude: exclude.trim() || undefined,
        respectIgnore: useExcludeSettings,
      });
      if (seqRef.current !== seq) return;
      setResult(res);
      setCollapsed(new Set());
    } catch (err: unknown) {
      if (seqRef.current !== seq) return;
      setResult(null);
      setError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      if (seqRef.current === seq) setLoading(false);
    }
  }, [threadId, serverOnline, query, caseSensitive, wholeWord, useRegex, include, exclude, useExcludeSettings]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      void runSearch();
    }, 300);
    return () => window.clearTimeout(t);
  }, [runSearch]);

  const toggle = toggleFlag;

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose?.();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void runSearch();
    }
  };

  const rawGroups = result?.groups;
  const files = useMemo(() => {
    const groups = rawGroups ?? [];
    return allowedPaths ? groups.filter((g) => allowedPaths.has(norm(g.path))) : groups;
  }, [rawGroups, allowedPaths]);
  const shownTotal = useMemo(() => files.reduce((n, g) => n + g.matches.length, 0), [files]);
  const canReplace = Boolean(threadId && serverOnline && query.trim() && files.length > 0 && !replacing);

  const replaceBody = useCallback(
    () => ({
      query: query.trim(),
      replace: replaceValue,
      regex: useRegex,
      caseSensitive,
      wholeWord,
      preserveCase,
      include: include.trim() || undefined,
      exclude: exclude.trim() || undefined,
      respectIgnore: useExcludeSettings,
      paths: allowedPaths ? [...allowedPaths] : undefined,
    }),
    [query, replaceValue, useRegex, caseSensitive, wholeWord, preserveCase, include, exclude, useExcludeSettings, allowedPaths],
  );

  const replaceAll = useCallback(() => {
    if (!canReplace || !threadId) return;
    const filesCount = files.length;
    const withValue = replaceValue ? ` with "${replaceValue.slice(0, 120)}"` : '';
    setConfirmState({
      title: 'Replace All',
      message: `Replace ${shownTotal} occurrence${shownTotal === 1 ? '' : 's'} across ${filesCount} file${filesCount === 1 ? '' : 's'}${withValue}? This writes to the files on disk.`,
      onConfirm: async () => {
        setReplacing(true);
        try {
          const res = await vcoreApi.fmReplace(threadId, replaceBody());
          flashNotice(
            `Replaced ${res.replacements} occurrence${res.replacements === 1 ? '' : 's'} across ${res.filesChanged} file${res.filesChanged === 1 ? '' : 's'}.`,
          );
          onFilesModified?.();
          void runSearch();
        } catch (err: unknown) {
          setError(err instanceof Error ? err.message : 'Replace failed.');
        } finally {
          setReplacing(false);
        }
      },
    });
  }, [canReplace, threadId, files.length, shownTotal, replaceValue, replaceBody, flashNotice, onFilesModified, runSearch]);

  const replaceFile = useCallback(
    (path: string, name: string) => {
      if (!canReplace || !threadId) return;
      setConfirmState({
        title: 'Replace All in File',
        message: `Replace every occurrence in ${name}? This writes to the file on disk.`,
        onConfirm: async () => {
          setReplacing(true);
          try {
            const res = await vcoreApi.fmReplace(threadId, { ...replaceBody(), path });
            flashNotice(
              res.replacements
                ? `Replaced ${res.replacements} occurrence${res.replacements === 1 ? '' : 's'} in ${name}.`
                : 'No match to replace any more.',
            );
            onFilesModified?.();
            void runSearch();
          } catch (err: unknown) {
            setError(err instanceof Error ? err.message : 'Replace failed.');
          } finally {
            setReplacing(false);
          }
        },
      });
    },
    [canReplace, threadId, replaceBody, flashNotice, onFilesModified, runSearch],
  );

  const replaceOne = useCallback(
    async (path: string, lineNumber: number) => {
      if (!canReplace || !threadId) return;
      setReplacing(true);
      try {
        const res = await vcoreApi.fmReplace(threadId, { ...replaceBody(), path, line: lineNumber });
        flashNotice(res.replacements ? 'Replaced 1 occurrence.' : 'That match is already gone - refreshing.');
        onFilesModified?.();
        void runSearch();
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Replace failed.');
      } finally {
        setReplacing(false);
      }
    },
    [canReplace, threadId, replaceBody, flashNotice, onFilesModified, runSearch],
  );

  return (
    <div className="flex-1 w-full h-full flex flex-col min-h-0" style={{ background: 'var(--bg-panel)' }}>
      {/* Header */}
      <div
        className="flex items-center gap-2 px-3 py-2 border-b shrink-0"
        style={{ borderColor: 'var(--border)' }}
      >
        <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
        <span
          className="text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: 'var(--text-muted)' }}
        >
          Search
        </span>
        <span className="flex-1" />
        {onToggleExpand && (
          <button
            type="button"
            onClick={onToggleExpand}
            title={panelExpanded ? 'Restore panel size' : 'Maximize panel'}
            aria-label={panelExpanded ? 'Restore panel size' : 'Maximize panel'}
            aria-pressed={panelExpanded}
            className="flex items-center justify-center w-6 h-6 rounded-[4px] bg-transparent border-0 hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            {panelExpanded ? <Minimize className="w-3.5 h-3.5" /> : <Scan className="w-3.5 h-3.5" />}
          </button>
        )}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            title="Close panel"
            aria-label="Close panel"
            className="flex items-center justify-center w-6 h-6 rounded-[4px] bg-transparent border-0 hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Controls */}
      <div className="px-2.5 py-2 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setReplaceOpen((v) => !v)}
            title="Toggle Replace"
            aria-label="Toggle Replace"
            aria-expanded={replaceOpen}
            className="flex h-6 w-5 shrink-0 items-center justify-center rounded-[4px] border-0 bg-transparent hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            {replaceOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </button>
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[5px] border px-2 py-1"
            style={{ borderColor: 'var(--input-border)', background: 'var(--input-bg)' }}
          >
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Search"
              aria-label="Search text in workspace files"
              className="min-w-0 flex-1 border-0 bg-transparent text-[12px] outline-none"
              style={{ color: 'var(--text)' }}
            />
            {loading && <Loader2 className="w-3 h-3 shrink-0 animate-spin" style={{ color: 'var(--text-muted)' }} />}
            {query && !loading && (
              <button
                type="button"
                onClick={() => setQuery('')}
                title="Clear"
                aria-label="Clear search"
                className="shrink-0 border-0 bg-transparent hover:opacity-100 opacity-70"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <ToggleButton active={caseSensitive} onClick={() => toggle(setCaseSensitive)} title="Match case" label="Match case">
            <CaseSensitive className="w-3.5 h-3.5" />
          </ToggleButton>
          <ToggleButton active={wholeWord} onClick={() => toggle(setWholeWord)} title="Match whole word" label="Match whole word">
            <WholeWord className="w-3.5 h-3.5" />
          </ToggleButton>
          <ToggleButton active={useRegex} onClick={() => toggle(setUseRegex)} title="Use regular expression" label="Use regular expression">
            <Regex className="w-3.5 h-3.5" />
          </ToggleButton>
          <ToggleButton active={showFilters} onClick={() => toggle(setShowFilters)} title="Toggle Search Details" label="Toggle search details">
            <Filter className="w-3.5 h-3.5" />
          </ToggleButton>
        </div>

        {replaceOpen && (
          <div className="mt-1.5 flex items-center gap-1.5">
            <div
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[5px] border px-2 py-1"
              style={{ borderColor: 'var(--input-border)', background: 'var(--input-bg)' }}
            >
              <input
                value={replaceValue}
                onChange={(e) => setReplaceValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setReplaceOpen(false);
                  } else if (e.key === 'Enter' && (e.ctrlKey || e.altKey)) {
                    e.preventDefault();
                    replaceAll();
                  }
                }}
                placeholder="Replace"
                aria-label="Replace"
                className="min-w-0 flex-1 border-0 bg-transparent text-[12px] outline-none"
                style={{ color: 'var(--text)' }}
              />
              <ToggleButton
                active={preserveCase}
                onClick={() => toggle(setPreserveCase)}
                title="Preserve Case"
                label="Preserve Case"
              >
                <span className="text-[10px] font-semibold leading-none">AB</span>
              </ToggleButton>
            </div>
            <button
              type="button"
              onClick={replaceAll}
              disabled={!canReplace}
              title="Replace All"
              aria-label="Replace All"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] border-0 bg-transparent hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-35"
              style={{ color: 'var(--text-muted)' }}
            >
              {replacing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ReplaceAll className="w-3.5 h-3.5" />}
            </button>
          </div>
        )}

        {showFilters && (
          <div className="mt-2 flex flex-col gap-2">
            <div>
              <span className="block text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                files to include
              </span>
              <div
                className="mt-0.5 flex items-center gap-1 rounded-[5px] border px-2 py-1"
                style={{ borderColor: 'var(--input-border)', background: 'var(--input-bg)' }}
              >
                <input
                  value={include}
                  onChange={(e) => setInclude(e.target.value)}
                  placeholder="e.g. *.ts, src/**"
                  aria-label="Files to include"
                  className="min-w-0 flex-1 border-0 bg-transparent text-[11.5px] outline-none"
                  style={{ color: 'var(--text)' }}
                />
                <ToggleButton
                  active={onlyOpenEditors}
                  onClick={() => toggle(setOnlyOpenEditors)}
                  title="Search only in Open Editors"
                  label="Search only in Open Editors"
                >
                  <PanelsTopLeft className="w-3.5 h-3.5" />
                </ToggleButton>
                <ToggleButton
                  active={onlyChangedFiles}
                  onClick={() => toggle(setOnlyChangedFiles)}
                  title="Search only in Changed Files (Source Control)"
                  label="Search only in Changed Files"
                  disabled={!hasChanges}
                >
                  <GitCompare className="w-3.5 h-3.5" />
                </ToggleButton>
              </div>
            </div>
            <div>
              <span className="block text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                files to exclude
              </span>
              <div
                className="mt-0.5 flex items-center gap-1 rounded-[5px] border px-2 py-1"
                style={{ borderColor: 'var(--input-border)', background: 'var(--input-bg)' }}
              >
                <input
                  value={exclude}
                  onChange={(e) => setExclude(e.target.value)}
                  placeholder="e.g. *.lock, dist/**"
                  aria-label="Files to exclude"
                  className="min-w-0 flex-1 border-0 bg-transparent text-[11.5px] outline-none"
                  style={{ color: 'var(--text)' }}
                />
                <ToggleButton
                  active={useExcludeSettings}
                  onClick={() => toggle(setUseExcludeSettings)}
                  title="Use Exclude Settings and Ignore Files"
                  label="Use Exclude Settings and Ignore Files"
                >
                  <Settings2 className="w-3.5 h-3.5" />
                </ToggleButton>
              </div>
            </div>
          </div>
        )}

        {notice && (
          <p className="mt-1.5 text-[10.5px] font-medium" style={{ color: 'var(--success)' }}>
            {notice}
          </p>
        )}

        {result && query.trim() && (
          <p className="mt-1.5 text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
            {shownTotal === 0
              ? 'No results'
              : `${shownTotal}${result.truncated && !allowedPaths ? '+' : ''} result${shownTotal === 1 ? '' : 's'} in ${files.length} file${files.length === 1 ? '' : 's'}`}
            {allowedPaths ? ' (scoped)' : ''}
          </p>
        )}
      </div>

      {/* Results */}
      <div className="min-h-0 flex-1 overflow-y-auto py-1 px-1">
        {!threadId && (
          <p className="px-2.5 py-2 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
            Open or start a chat to search its workspace files.
          </p>
        )}
        {error && <p className="px-2.5 py-2 text-[11.5px] text-red-400">{error}</p>}
        {threadId && !error && !query.trim() && (
          <p className="px-2.5 py-2 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
            Type to search the contents of the workspace files.
          </p>
        )}
        {threadId && !error && query.trim() && !loading && result && files.length === 0 && (
          <p className="px-2.5 py-2 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
            No matches.
          </p>
        )}

        {files.map((group) => {
          const isCollapsed = collapsed.has(group.path);
          return (
            <div key={group.path} className="group/file mb-0.5">
              <div className="flex items-center rounded-[4px] hover:bg-[var(--bg-hover)]">
                <button
                  type="button"
                  onClick={() =>
                    setCollapsed((prev) => {
                      const next = new Set(prev);
                      if (next.has(group.path)) next.delete(group.path);
                      else next.add(group.path);
                      return next;
                    })
                  }
                  title={group.path}
                  className="flex min-w-0 flex-1 items-center gap-1 border-0 bg-transparent px-1.5 py-1 text-left"
                >
                  {isCollapsed ? (
                    <ChevronRight className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  ) : (
                    <ChevronDown className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  )}
                  <span className="truncate text-[11.5px] font-medium" style={{ color: 'var(--text)' }}>
                    {group.name}
                  </span>
                  <span className="truncate text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                    {group.path.includes('/') ? group.path.slice(0, group.path.lastIndexOf('/')) : ''}
                  </span>
                  <span
                    className="ml-auto shrink-0 rounded-full px-1.5 text-[9.5px] leading-4"
                    style={{ background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
                  >
                    {group.matches.length}
                  </span>
                </button>
                {replaceOpen && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      replaceFile(group.path, group.name);
                    }}
                    disabled={!canReplace}
                    title="Replace All in this file"
                    aria-label="Replace All in this file"
                    className="mr-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[3px] border-0 bg-transparent opacity-0 group-hover/file:opacity-100 hover:bg-[var(--bg-active)] disabled:opacity-0"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <ReplaceAll className="w-3 h-3" />
                  </button>
                )}
              </div>

              {!isCollapsed &&
                group.matches.map((m) => (
                  <div
                    key={`${group.path}:${m.lineNumber}:${m.line}`}
                    className="group/match flex items-center rounded-[4px] hover:bg-[var(--bg-hover)]"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenMatch(group.path, m.lineNumber, query.trim(), caseSensitive)}
                      title={`${group.path}:${m.lineNumber}`}
                      className="flex min-w-0 flex-1 items-start gap-2 border-0 bg-transparent py-0.5 pl-5 pr-1.5 text-left"
                    >
                      <span
                        className="w-8 shrink-0 text-right text-[10px] tabular-nums"
                        style={{ color: 'var(--text-dim)' }}
                      >
                        {m.lineNumber}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate whitespace-pre font-mono text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <HighlightedLine
                          text={m.line}
                          query={query}
                          caseSensitive={caseSensitive}
                          useRegex={useRegex}
                          wholeWord={wholeWord}
                        />
                      </span>
                    </button>
                    {replaceOpen && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void replaceOne(group.path, m.lineNumber);
                        }}
                        disabled={!canReplace}
                        title="Replace this match"
                        aria-label="Replace this match"
                        className="mr-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[3px] border-0 bg-transparent opacity-0 group-hover/match:opacity-100 hover:bg-[var(--bg-active)] disabled:opacity-0"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Replace className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                ))}
            </div>
          );
        })}
      </div>

      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          message={confirmState.message}
          confirmText="Replace"
          variant="danger"
          onYes={async () => {
            const fn = confirmState.onConfirm;
            setConfirmState(null);
            await fn();
          }}
          onNo={() => setConfirmState(null)}
        />
      )}
    </div>
  );
}

function ToggleButton({
  active,
  onClick,
  title,
  label,
  disabled = false,
  children,
}: {
  active: boolean;
  onClick: () => void;
  title: string;
  label: string;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={label}
      aria-pressed={active}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] border-0 transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-35"
      style={
        active
          ? { background: 'var(--brand-soft)', color: 'var(--brand-text)', boxShadow: 'inset 0 0 0 1px var(--brand-border)' }
          : { background: 'transparent', color: 'var(--text-muted)' }
      }
    >
      {children}
    </button>
  );
}
