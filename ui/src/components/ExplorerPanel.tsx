import { useKeyedState } from '../lib/use-keyed-state';
import { useCommittedRef } from '../lib/use-committed-ref';
import { forEachSerial } from '../lib/serial';
import { lastPathSegment } from '../lib/path-segment';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from './ConfirmDialog';
import { useDialogKeyboardNav } from './use-dialog-keyboard-nav';
import { fileTypeIcon } from './file-type-icon';
import { vcoreApi } from '../lib/api';
import { readPreferences } from '../lib/preferences';
import { saveApiDownload } from '../lib/downloads';
import { api, uploadFile, copyToClipboard, buildExplorerClipboardText, writeOsClipboard, AppDialog } from './explorer-support';
import {
    AlertTriangle, Ban, ChevronDown, ChevronRight, Clipboard, Copy, Download, ExternalLink, Eye, EyeOff, FilePlus, Folder,
    FolderDown, FolderOpen, Loader2, Minimize, Pencil, Plus, RefreshCw, Scan, Scissors, Search, Trash2, Upload, WifiOff, X,
} from 'lucide-react';

type ExplorerEntry = {
    name: string;
    type: 'file' | 'dir';

    ignored?: boolean;
    size: number | null;
    modifiedAt: string;
};

type CtxTarget = {
    x: number;
    y: number;

    path: string | null;
    entry: ExplorerEntry | null;
};

interface ExplorerPanelProps {
    threadId: string;
    workspaceKey: string;
    workspacePath?: string | null;
    onOpenFile: (path: string) => void;
    onAddToChat: (path: string) => void;
    agentActive: boolean;
    refreshKey?: number;
    onFocusChange?: (path: string | null) => void;
    revealPath?: string | null;
    revealNonce?: number;
    onRevealHandled?: () => void;
    onClose: () => void;
    /** Maximize toggle of the side-by-side workspace panel. Optional: a
     *  floating overlay (room panel) has nothing to maximize. */
    onToggleExpand?: () => void;
    panelExpanded?: boolean;
    notConnected: boolean;
    /** Files live on this computer (not a live/remote workspace). */
    localWorkspace?: boolean;
    /** Force read-only view (e.g. team Can View / Can Use access level). */
    readOnly?: boolean;
}

function joinPath(...parts: string[]): string {
    return parts.filter((p) => p !== '' && p !== '.' && p != null).join('/');
}

function parentPath(p: string): string {
    const parts = p.split('/');
    parts.pop();
    return parts.join('/');
}

const NODE_MODULES_NAME = 'node_modules';

const viewFlagKey = (key: string, flag: 'hidden' | 'ignored') => `${key}:${flag}`;

function readViewFlag(key: string, flag: 'hidden' | 'ignored'): boolean {
    if (typeof window === 'undefined') return false;
    try {
        const stored = window.localStorage.getItem(viewFlagKey(key, flag));
        if (stored === 'true') return true;
        if (stored === 'false') return false;
        if (flag === 'hidden') return readPreferences().showHiddenFiles;
        return false;
    } catch { return false; }
}

function writeViewFlag(key: string, flag: 'hidden' | 'ignored', value: boolean): void {
    try { window.localStorage.setItem(viewFlagKey(key, flag), value ? 'true' : 'false'); } catch { /* storage blocked */ }
}

function readStoredExplorerState(key: string): { expanded: string[]; selected: string[] } {
    if (typeof window === 'undefined') return { expanded: [], selected: [] };
    try {
        const raw = window.localStorage.getItem(key);
        if (!raw) return { expanded: [], selected: [] };
        const parsed = JSON.parse(raw);
        return {
            expanded: Array.isArray(parsed?.expanded)
                ? parsed.expanded.filter((p: unknown): p is string => typeof p === 'string')
                : [],

            selected: Array.isArray(parsed?.selected)
                ? parsed.selected.filter((p: unknown): p is string => typeof p === 'string')
                : typeof parsed?.selected === 'string' && parsed.selected
                    ? [parsed.selected]
                    : [],
        };
    } catch {
        return { expanded: [], selected: [] };
    }
}

function fileIcon(entry: ExplorerEntry, expanded: boolean): React.ReactNode {

    return fileTypeIcon(entry.name, { isDir: entry.type === 'dir', expanded });
}

function CtxItem({
    label, danger, disabled, onClick, icon, title,
}: {
    label: string;
    danger?: boolean;
    disabled?: boolean;
    icon?: React.ReactNode;
    title?: string;
    onClick: () => void;
}) {
    return (
        <button
            disabled={disabled}
            onClick={onClick}
            title={title}
            className={`flex items-center justify-start gap-2 w-full px-[12px] py-[6px] bg-transparent border-0 text-left text-[12px] ${
                disabled ? 'cursor-not-allowed opacity-40 text-[var(--text-muted)]' : danger ? 'cursor-pointer text-red-400 hover:bg-[var(--bg-hover)]' : 'cursor-pointer text-[var(--text)] hover:bg-[var(--bg-hover)]'
            }`}
        >
            {icon}
            <span className="truncate">{label}</span>
        </button>
    );
}

function CtxDivider() {
    return <div className="h-px bg-[var(--border)] my-[3px]" />;
}

function PasteConflictDialog({
    conflict,
    canKeepBoth,
    showApplyToAll = true,
    onCancel,
    onResolve,
    onToggleApplyToAll,
}: {
    conflict: { dir: string; conflicts: Array<{ from: string; name: string }>; applyToAll: boolean };
    canKeepBoth: boolean;

    showApplyToAll?: boolean;
    onCancel: () => void;
    onResolve: (action: 'replace' | 'keep' | 'skip') => void;
    onToggleApplyToAll: (checked: boolean) => void;
}) {
    const cancelRef = useRef<HTMLButtonElement>(null);
    const skipRef = useRef<HTMLButtonElement>(null);
    const keepRef = useRef<HTMLButtonElement>(null);
    const replaceRef = useRef<HTMLButtonElement>(null);

    useDialogKeyboardNav(
        canKeepBoth ? [cancelRef, skipRef, keepRef, replaceRef] : [cancelRef, skipRef, replaceRef],
        { defaultIndex: -1 }
    );
    return (
        <div className="p-5 space-y-4">
            <div className="max-h-[30vh] overflow-auto rounded-lg border border-[var(--border)] divide-y divide-[var(--border)]">
                {conflict.conflicts.map((c) => (
                    <div key={c.from} className="flex items-center gap-2 px-3 py-2 text-[12px]">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        <span className="truncate text-[var(--text)]">{c.name}</span>
                    </div>
                ))}
            </div>
            {showApplyToAll && (
                <label className="flex items-center gap-2 text-[12px] text-[var(--text-muted)] cursor-pointer select-none">
                    <input
                        type="checkbox"
                        checked={conflict.applyToAll}
                        onChange={(e) => onToggleApplyToAll(e.target.checked)}
                        className="accent-[var(--accent)]"
                    />
                    Do this for all conflicts
                </label>
            )}
            <div className="flex justify-end gap-2 pt-1">
                <button
                    ref={cancelRef}
                    type="button"
                    onClick={onCancel}
                    className="px-3 py-1.5 text-[12px] font-medium rounded-lg border border-[var(--border)] bg-transparent hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text)] min-w-[72px] transition-all"
                >
                    Cancel
                </button>
                <button
                    ref={skipRef}
                    type="button"
                    onClick={() => onResolve('skip')}
                    className="px-3 py-1.5 text-[12px] font-medium rounded-lg border border-[var(--border)] bg-transparent hover:bg-[var(--bg-hover)] text-[var(--text)] min-w-[72px] transition-all"
                >
                    Skip
                </button>
                {canKeepBoth && (
                    <button
                        ref={keepRef}
                        type="button"
                        onClick={() => onResolve('keep')}
                        className="px-3 py-1.5 text-[12px] font-medium rounded-lg border border-[var(--border)] bg-transparent hover:bg-[var(--bg-hover)] text-[var(--text)] min-w-[72px] transition-all"
                    >
                        Keep both
                    </button>
                )}
                <button
                    ref={replaceRef}
                    type="button"
                    onClick={() => onResolve('replace')}
                    className="px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[var(--accent)] hover:opacity-90 text-[var(--accent-fg)] min-w-[72px] transition-all shadow-sm"
                >
                    Replace
                </button>
            </div>
        </div>
    );
}

const hasOsFiles = (e: React.DragEvent): boolean => {
    try {
        if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) return true;
    } catch { /* ignore */ }
    return (e.dataTransfer?.files?.length ?? 0) > 0;
};

export function ExplorerPanel({ threadId, workspacePath, onOpenFile, onClose, onToggleExpand, panelExpanded, workspaceKey, onAddToChat, agentActive, refreshKey, onFocusChange, notConnected, revealPath, revealNonce, onRevealHandled, localWorkspace = false, readOnly = false }: ExplorerPanelProps) {
    const apiBasePath = '/api/ai-cowork/threads/' + encodeURIComponent(threadId) + '/fm';
    const [notice, setNotice] = useState<{message:string; error?:boolean} | null>(null);
    const toast = useMemo(() => ({
        success: (message:string) => setNotice({message}),
        info: (message:string) => setNotice({message}),
        error: (message:string) => setNotice({message,error:true}),
    }), []);
    useEffect(() => {
        if (!notice) return;
        const t = setTimeout(() => setNotice(null), notice.error ? 6000 : 2500);
        return () => clearTimeout(t);
    }, [notice]);

    const rootRef = useRef<HTMLDivElement | null>(null);
    const [focused, setFocused] = useState(false);

    const storageKey = `cowork-explorer-state:${workspaceKey ?? apiBasePath}`;

    const [showHidden, setShowHidden] = useKeyedState(storageKey, () => readViewFlag(storageKey, 'hidden'));
    const [showIgnored, setShowIgnored] = useKeyedState(storageKey, () => readViewFlag(storageKey, 'ignored'));
    const showHiddenRef = useRef(showHidden);
    const showIgnoredRef = useRef(showIgnored);
    useEffect(() => {
        showHiddenRef.current = showHidden;
        writeViewFlag(storageKey, 'hidden', showHidden);
    }, [showHidden, storageKey]);
    useEffect(() => {
        showIgnoredRef.current = showIgnored;
        writeViewFlag(storageKey, 'ignored', showIgnored);
    }, [showIgnored, storageKey]);

    useEffect(() => {
        const onPrefs = () => {
            const prefHidden = readPreferences().showHiddenFiles;
            setShowHidden(prefHidden);
        };
        window.addEventListener('vcore:app-preferences-changed', onPrefs);
        return () => window.removeEventListener('vcore:app-preferences-changed', onPrefs);
    }, [setShowHidden]);
    const [storedInitial] = useState(() => readStoredExplorerState(storageKey));

    const onFocusChangeRef = useCommittedRef(onFocusChange);
    const onRevealHandledRef = useCommittedRef(onRevealHandled);

    const [expanded, setExpanded] = useState<Set<string>>(() => new Set(storedInitial.expanded));
    const [childrenMap, setChildrenMap] = useState<Map<string, ExplorerEntry[]>>(new Map());
    const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());

    const [refreshing, setRefreshing] = useState(false);

    const [selectedPaths, setSelectedPaths] = useState<string[]>(storedInitial.selected);
    const selectedSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);

    const lastClickedRef = useRef<string | null>(null);

    const [clipboard, setClipboard] = useState<{ paths: string[]; cut: boolean } | null>(null);
    const [clipboardBusy, setClipboardBusy] = useState(false);

    const [conflictDialog, setConflictDialog] = useState<{
        mode: 'paste' | 'move' | 'upload';
        dir: string;
        paths: string[];
        conflicts: Array<{ from: string; name: string }>;
        applyToAll: boolean;
        pendingFiles?: File[];
        decisions?: Map<string, 'replace' | 'keep' | 'skip'>;
    } | null>(null);

    const [searchQuery, setSearchQuery] = useState('');
    const [searching, setSearching] = useState(false);
    const [contentMode, setContentMode] = useState(false);
    const [searchResults, setSearchResults] = useState<Array<{ path:string; name:string; type:'file'|'dir'; line?:number; preview?:string }>>([]);

    const [ctxMenu, setCtxMenu] = useState<CtxTarget | null>(null);
    const [renaming, setRenaming] = useState<{ path: string; name: string } | null>(null);
    const [renameValue, setRenameValue] = useState('');
    const [newFolderIn, setNewFolderIn] = useState<string | null>(null);
    const [newFolderName, setNewFolderName] = useState('');

    const [newFileIn, setNewFileIn] = useState<string | null>(null);
    const [newFileName, setNewFileName] = useState('');
    const [confirmDelete, setConfirmDelete] = useState<{ paths: string[]; name: string } | null>(null);

    const [deleteState, setDeleteState] = useState<{ paths: string[]; pending: string[] } | null>(null);

    const deletingRef = useRef(false);

    const deletingSet = useMemo(() => new Set(deleteState?.paths ?? []), [deleteState]);
    const [uploading, setUploading] = useState(false);
    const [uploadProgress, setUploadProgress] = useState<{ loaded: number; total: number; files: number } | null>(null);
    const [dragOver, setDragOver] = useState(false);

    const [dragPaths, setDragPaths] = useState<string[] | null>(null);
    const [dragOverPath, setDragOverPath] = useState<string | null>(null);
    const [moving, setMoving] = useState(false);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const uploadDirRef = useRef<string | null>(null);

    const newFolderInputRef = useRef<HTMLInputElement>(null);
    const newFileInputRef = useRef<HTMLInputElement>(null);

    const requests = useRef(new Map<string, number>());

    const loadDir = useCallback(async (dir: string) => {

        if (notConnected) return;
        const version = (requests.current.get(dir) ?? 0) + 1;
        requests.current.set(dir, version);
        setLoadingDirs((prev) => new Set(prev).add(dir));
        try {
            const qs = dir ? `?path=${encodeURIComponent(dir)}` : '';

            const ignoreQs = showIgnoredRef.current
                ? `${qs ? '&' : '?'}markIgnored=true`
                : `${qs ? '&' : '?'}respectGitignore=true`;

            const hiddenQs = showHiddenRef.current ? '&hidden=true' : '';
            const res = (await api.get(`${apiBasePath}/list${qs}${ignoreQs}${hiddenQs}`)) as ExplorerEntry[];
            if (requests.current.get(dir) !== version) return;
            const visible = (res ?? []).filter((e) => {
                if (!showHiddenRef.current && e.name.startsWith('.')) return false;
                if (!showIgnoredRef.current && e.name === NODE_MODULES_NAME) return false;
                return true;
            });
            visible.sort((a, b) => {
                if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
                return a.name.localeCompare(b.name);
            });
            setChildrenMap((prev) => {
                const next = new Map(prev);
                next.set(dir, visible);
                return next;
            });
        } catch (e: any) {

            if (requests.current.get(dir) !== version) return;
            const msg = String(e?.message ?? '').toLowerCase();
            const isMissingDir = (e as any)?.status === 404 || msg.includes('directory not found') || msg.includes('not found');
            if (dir && isMissingDir) {
                setChildrenMap((prev) => {
                    const next = new Map(prev);
                    next.delete(dir);
                    for (const k of next.keys()) {
                        if (k === dir || k.startsWith(dir + '/')) next.delete(k);
                    }
                    return next;
                });
                setExpanded((prev) => {
                    const next = new Set(prev);
                    next.delete(dir);
                    for (const k of next) {
                        if (k.startsWith(dir + '/')) next.delete(k);
                    }
                    return next;
                });
                setSelectedPaths((prev) => prev.filter((p) => p !== dir && !p.startsWith(dir + '/')));
                return;
            }
            setChildrenMap(prev => prev.has(dir) ? prev : new Map(prev).set(dir, []));
            toast.error(e?.message ?? 'Failed to load folder.');
        } finally {
            if (requests.current.get(dir) === version) setLoadingDirs((prev) => {
                const next = new Set(prev);
                next.delete(dir);
                return next;
            });
        }

    }, [apiBasePath, toast, notConnected]);

    const resetKey = `${apiBasePath}|${workspaceKey}|${storageKey}`;
    const [prevResetKey, setPrevResetKey] = useState(resetKey);
    if (prevResetKey !== resetKey) {
        setPrevResetKey(resetKey);
        const stored = readStoredExplorerState(storageKey);
        setExpanded(new Set(stored.expanded));
        setChildrenMap(new Map());
        setSelectedPaths(stored.selected);
        setSearchQuery('');
        setSearchResults([]);
    }
    useEffect(() => {
        const stored = readStoredExplorerState(storageKey);
        const timer = !notConnected ? window.setTimeout(() => { void loadDir(''); }, 0) : undefined;
        onFocusChangeRef.current?.(stored.selected[0] ?? null);
        return () => { if (timer !== undefined) window.clearTimeout(timer); };
    }, [apiBasePath, workspaceKey, storageKey, loadDir, notConnected, onFocusChangeRef]);

    useEffect(() => {
        try {
            window.localStorage.setItem(
                storageKey,
                JSON.stringify({ expanded: [...expanded], selected: selectedPaths }),
            );
        } catch { /* quota exceeded - non-fatal */ }
    }, [storageKey, expanded, selectedPaths]);

    const revealPendingRef = useRef<string | null>(null);
    const revealKey = revealPath ? `${revealPath}|${revealNonce ?? 0}` : '';
    const [prevRevealKey, setPrevRevealKey] = useState('');
    if (revealKey && prevRevealKey !== revealKey) {
        setPrevRevealKey(revealKey);
        setSearchQuery('');
        setSearchResults([]);
        const segments = revealPath!.split('/');
        if (segments.some((seg) => seg.startsWith('.'))) setShowHidden(true);
        if (segments.includes(NODE_MODULES_NAME)) setShowIgnored(true);
        const dirs: string[] = [];
        let d = parentPath(revealPath!);
        while (d !== '') {
            dirs.push(d);
            const parent = parentPath(d);
            if (parent === d) break;
            d = parent;
        }
        setExpanded((prev) => {
            const next = new Set(prev);
            for (const dir of dirs) next.add(dir);
            return next;
        });
        setSelectedPaths([revealPath!]);
    }
    useEffect(() => {
        if (!revealPath) return;
        revealPendingRef.current = revealPath;
        onFocusChangeRef.current?.(revealPath);
        onRevealHandledRef.current?.();
    }, [revealPath, revealNonce, onFocusChangeRef, onRevealHandledRef]);

    useEffect(() => {
        const target = revealPendingRef.current;
        if (!target) return;
        const dir = parentPath(target);
        const entries = childrenMap.get(dir);
        if (!entries?.some((e) => joinPath(dir, e.name) === target)) return;

        revealPendingRef.current = null;
        requestAnimationFrame(() => {
            const el = document.querySelector<HTMLElement>(`[data-tree-row="${CSS.escape(target)}"]`);
            if (el) el.scrollIntoView({ block: 'nearest' });
        });
    }, [childrenMap]);

    const toggleDir = (dir: string) => {
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(dir)) next.delete(dir);
            else {
                next.add(dir);
            }
            return next;
        });
    };

    useEffect(() => {
        expanded.forEach((dir) => {
            if (!childrenMap.has(dir) && !loadingDirs.has(dir)) void loadDir(dir);
        });
    }, [expanded, childrenMap, loadingDirs, loadDir]);

    const refreshDir = (dir: string) => {
        void loadDir(dir);
    };

    const expandedRef = useRef(expanded);
    useEffect(() => { expandedRef.current = expanded; }, [expanded]);

    const refreshAll = useCallback(async () => {
        await Promise.all([
            loadDir(''),
            ...Array.from(expandedRef.current).map((dir) => loadDir(dir)),
        ]);
    }, [loadDir]);

    const handleRefreshClick = useCallback(async () => {
        if (refreshing) return;
        setRefreshing(true);
        try { await refreshAll(); } finally { setRefreshing(false); }
    }, [refreshAll, refreshing]);

    const busyRef = useRef(false);
    useEffect(() => { busyRef.current = !!(renaming || newFolderIn !== null || newFileIn !== null); }, [renaming, newFolderIn, newFileIn]);
    useEffect(() => {
        if (!agentActive) return;
        const refreshVisible = () => {
            if (busyRef.current) return;
            if (typeof document !== 'undefined' && document.hidden) return;
            void refreshAll();
        };
        refreshVisible();
        const timer = setInterval(refreshVisible, 3000);
        return () => {
            clearInterval(timer);
            refreshVisible();
        };
    }, [agentActive, refreshAll]);

    const refreshKeyRef = useRef(refreshKey);
    useEffect(() => {
        if (refreshKey === undefined || refreshKey === refreshKeyRef.current) return;
        refreshKeyRef.current = refreshKey;
        void refreshAll();
    }, [refreshKey, refreshAll]);

    const viewFlagsPrimedRef = useRef(false);
    useEffect(() => {
        if (!viewFlagsPrimedRef.current) { viewFlagsPrimedRef.current = true; return; }
        void refreshAll();
    }, [showHidden, showIgnored, refreshAll]);

    const searchResetKey = `${searchQuery.trim()}|${contentMode ? 1 : 0}|${showHidden ? 1 : 0}|${showIgnored ? 1 : 0}|${threadId}|${notConnected ? 1 : 0}`;
    const [prevSearchResetKey, setPrevSearchResetKey] = useState(searchResetKey);
    if (prevSearchResetKey !== searchResetKey) {
        setPrevSearchResetKey(searchResetKey);
        const q = searchQuery.trim();
        setSearchResults([]);
        setSearching(Boolean(q && !notConnected));
    }
    useEffect(() => {
        const q = searchQuery.trim();
        if (!q || notConnected) return;
        let cancelled = false;
        const timer = setTimeout(async () => {
            try {
                const hits = contentMode
                    ? (await vcoreApi.fsSearch(threadId, q)).map((h) => Object.assign({}, h, { name: h.path.split('/').pop()!, type: 'file' as const }))
                    : await api.get<typeof searchResults>(apiBasePath + '/search?' + new URLSearchParams({
                        q, hidden:String(showHidden), respectGitignore:String(!showIgnored)
                    }));
                if (!cancelled) setSearchResults(hits);
            } catch (err) {
                if (!cancelled) toast.error(String(err));
            } finally {
                if (!cancelled) setSearching(false);
            }
        }, contentMode ? 450 : 200);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [searchQuery, contentMode, showHidden, showIgnored, threadId, notConnected, apiBasePath, toast]);

    useEffect(() => {
        if (!ctxMenu) return;
        const onDown = (e: MouseEvent) => {
            const t = e.target as HTMLElement;
            if (t.closest('[data-explorer-ctx]')) return;
            setCtxMenu(null);
        };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCtxMenu(null); };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [ctxMenu]);

    const openCtx = (e: React.MouseEvent, path: string | null, entry: ExplorerEntry | null) => {
        e.preventDefault();
        e.stopPropagation();
        setCtxMenu({ x: e.clientX, y: e.clientY, path, entry });
    };

    const startRename = (path: string, name: string) => {
        if (readOnly) return;
        setSearchQuery('');
        setExpanded(prev => {
            const next = new Set(prev);
            for (let dir = parentPath(path); dir; dir = parentPath(dir)) next.add(dir);
            return next;
        });
        setRenaming({ path, name });
        setRenameValue(name);
        setCtxMenu(null);

    };

    const submitRename = async () => {
        if (!renaming) return;
        const trimmed = renameValue.trim();
        if (!trimmed || trimmed === renaming.name) { setRenaming(null); return; }
        const to = joinPath(parentPath(renaming.path), trimmed);
        try {
            await api.post(`${apiBasePath}/rename`, { from: renaming.path, to });
            toast.success('Renamed.');
            setRenaming(null);
            refreshDir(parentPath(renaming.path));
            if (selectedSet.has(renaming.path)) {
                setSelectedPaths((prev) => prev.map((p) => (p === renaming.path ? to : p)));
                onFocusChange?.(to);
            }
        } catch (err: any) {
            toast.error(err?.message ?? 'Rename failed.');
        }
    };

    const startNewFolder = (inDir: string) => {
        if (readOnly) return;
        setSearchQuery('');
        setNewFolderIn(inDir);
        setNewFolderName('');
        setCtxMenu(null);

        if (inDir) {
            setExpanded((prev) => new Set(prev).add(inDir));
            if (!childrenMap.has(inDir)) void loadDir(inDir);
        }
    };

    const submitNewFolder = async () => {
        if (newFolderIn === null) return;
        const trimmed = newFolderName.trim();
        if (!trimmed) { setNewFolderIn(null); return; }
        const created = joinPath(newFolderIn, trimmed);
        try {
            await api.post(`${apiBasePath}/mkdir`, { path: created });
            toast.success('Folder created.');
            setNewFolderIn(null);

            setExpanded((prev) => {
                const next = new Set(prev);
                if (newFolderIn) next.add(newFolderIn);
                next.add(created);
                return next;
            });
            refreshDir(newFolderIn);
            if (!childrenMap.has(created)) void loadDir(created);
        } catch (err: any) {
            toast.error(err?.message ?? 'Failed to create folder.');
        }
    };

    const startNewFile = (inDir: string) => {
        if (readOnly) return;
        setSearchQuery('');
        setNewFileIn(inDir);
        setNewFileName('');
        setCtxMenu(null);

        if (inDir) {
            setExpanded((prev) => new Set(prev).add(inDir));
            if (!childrenMap.has(inDir)) void loadDir(inDir);
        }
    };

    const submitNewFile = async () => {
        if (newFileIn === null) return;
        const trimmed = newFileName.trim();
        if (!trimmed) { setNewFileIn(null); return; }
        const created = joinPath(newFileIn, trimmed);
        try {

            await api.post(`${apiBasePath}/write`, { path: created, content: '' });
            toast.success('File created.');
            setNewFileIn(null);
            setExpanded((prev) => (newFileIn ? new Set(prev).add(newFileIn) : prev));
            refreshDir(newFileIn);
            setSelectedPaths([created]);
            onFocusChange?.(created);
        } catch (err: any) {
            toast.error(err?.message ?? 'Failed to create file.');
        }
    };

    useEffect(() => {
        if (newFolderIn === null) return;
        const id = requestAnimationFrame(() => newFolderInputRef.current?.focus());
        return () => cancelAnimationFrame(id);
    }, [newFolderIn, childrenMap]);

    useEffect(() => {
        if (newFileIn === null) return;
        const id = requestAnimationFrame(() => newFileInputRef.current?.focus());
        return () => cancelAnimationFrame(id);
    }, [newFileIn, childrenMap]);

    const runDelete = async (paths: string[]) => {
        if (!paths.length || deletingRef.current) return;
        deletingRef.current = true;
        setDeleteState({ paths: [...paths], pending: [...paths] });

        const failed: { path: string; error: string }[] = [];
        try {
            await forEachSerial(paths, async p => {
                try {
                    await api.post(`${apiBasePath}/delete`, { path: p });
                } catch (err: any) {
                    failed.push({ path: p, error: err?.message ?? 'Delete failed.' });
                }
                setDeleteState((prev) => (prev ? { ...prev, pending: prev.pending.filter((x) => x !== p) } : prev));
            });
        } finally {
            setDeleteState(null);
            deletingRef.current = false;
        }

        const deleted = paths.length - failed.length;
        if (failed.length) {
            toast.error(
                deleted
                    ? `${deleted} deleted, ${failed.length} failed: ${failed[0].error}`
                    : failed[0].error,
            );
        } else {
            toast.success(`${deleted} item${deleted === 1 ? '' : 's'} deleted.`);
        }

        const dirs = new Set<string>();
        for (const p of paths) dirs.add(parentPath(p));
        for (const d of dirs) refreshDir(d);
        const gone = new Set(paths.filter((p) => !failed.some((f) => f.path === p)));
        setSelectedPaths((prev) => prev.filter((p) => !gone.has(p)));
        onFocusChange?.(null);
    };

    const copyRelativePath = async (path: string) => {

        const ok = await copyToClipboard(path);
        if (ok) toast.success('Relative path copied.');
        else toast.error('Copy failed.');
        setCtxMenu(null);
    };

    const addToChat = (path: string) => {

        try {
            onAddToChat(path);
            toast.success('Added to chat.');
        } catch (err: any) {
            toast.error(err?.message ?? 'Failed to add file.');
        }
        setCtxMenu(null);
    };

    const copyFullPath = async (rel: string) => {
        if (!workspacePath) return;
        const base = workspacePath.replace(/[\\/]+$/, '');
        const sep = base.includes('\\') ? '\\' : '/';
        const full = rel ? `${base}${sep}${rel.replace(/[\\/]+/g, sep)}` : base;
        writeOsClipboard(full);
        const ok = await copyToClipboard(full);
        toast[ok ? 'success' : 'error'](ok ? 'Full path copied.' : 'Copy failed.');
        setCtxMenu(null);
    };

    const revealInOsExplorer = async (rel: string) => {
        setCtxMenu(null);
        try {
            await api.post(`${apiBasePath}/reveal`, { path: rel });
        } catch (err: any) {
            toast.error(err?.message ?? 'Could not open File Explorer.');
        }
    };

    const openWithDefaultApp = async (rel: string) => {
        setCtxMenu(null);
        try {
            await api.post(`${apiBasePath}/open-external`, { path: rel });
        } catch (err: any) {
            toast.error(err?.message ?? 'Could not open file.');
        }
    };

    const downloadFile = async (path: string, name: string, archive = false) => {
        try {
            // Pick destination first, then stream the API file with progress.
            await saveApiDownload(
                apiBasePath + '/download?archive=' + archive + '&path=' + encodeURIComponent(path),
                name,
            );
        } catch (err: any) {
            toast.error(err?.message ?? 'Download failed.');
        }
        setCtxMenu(null);
    };

    const [archiveConfirm, setArchiveConfirm] = useState<{ path: string; name: string } | null>(null);
    const [packing, setPacking] = useState(false);

    const askArchive = (path: string, name: string) => {
        setCtxMenu(null);
        setArchiveConfirm({ path, name });
    };

    const startArchive = async () => {
        if (!archiveConfirm) return;
        const target = archiveConfirm;
        setArchiveConfirm(null);
        setPacking(true);
        try {
            await downloadFile(target.path, target.name + '.zip', true);
        } finally { setPacking(false); }
    };

    const triggerUpload = (dir: string) => {
        if (readOnly) return;
        uploadDirRef.current = dir;
        setCtxMenu(null);
        fileInputRef.current?.click();
    };

    const postUpload = async (files: File[], dir: string, mode: 'overwrite' | 'rename' | 'skip') => {
        const total = files.reduce((n,f) => n + f.size, 0);
        let completed = 0;
        try {
            await forEachSerial(files, async file => {
                const params = new URLSearchParams({path: joinPath(dir,file.name), mode});
                await uploadFile(apiBasePath + '/upload?' + params, file, loaded =>
                    setUploadProgress({loaded:completed + loaded, total, files:files.length}));
                completed += file.size;
            });
        } finally {
            setUploadProgress(null);
        }
    };

    const uploadFiles = async (files: File[], dir: string) => {
        if (!files.length) return;
        let existing: Set<string>;
        try {
            existing = await getDirNames(dir);
        } catch (err) {
            toast.error(String(err));
            return;
        }
        const collisions = files.filter((f) => existing.has(f.name.toLowerCase()));
        if (collisions.length) {
            setConflictDialog({
                mode: 'upload',
                dir,
                paths: files.map((f) => f.name),
                conflicts: collisions.map((f) => ({ from: f.name, name: f.name })),
                applyToAll: true,
                pendingFiles: files,
            });
            return;
        }
        setUploading(true);
        try {
            await postUpload(files, dir, 'rename');
            toast.success(`${files.length} file(s) uploaded.`);
            refreshDir(dir);
            setExpanded((prev) => (dir ? new Set(prev).add(dir) : prev));
        } catch (err: any) {
            toast.error(err?.message ?? 'Upload failed.');
        } finally {
            setUploading(false);
        }
    };

    const resolveUploadConflict = async (files: File[], dir: string, conflicts: Array<{ name: string }>, action: 'replace' | 'keep' | 'skip') => {
        if (!files.length) return;
        setUploading(true);
        try {
            if (action === 'skip') {

                const collided = new Set(conflicts.map((c) => c.name));
                const remaining = files.filter((f) => !collided.has(f.name));
                if (!remaining.length) return;
                await postUpload(remaining, dir, 'skip');
                toast.success(`${remaining.length} file(s) uploaded.`);
            } else {
                await postUpload(files, dir, action === 'keep' ? 'rename' : 'overwrite');
                toast.success(`${files.length} file(s) uploaded.`);
            }
            refreshDir(dir);
            setExpanded((prev) => (dir ? new Set(prev).add(dir) : prev));
        } catch (err: any) {
            toast.error(err?.message ?? 'Upload failed.');
        } finally {
            setUploading(false);
        }
    };

    const handleUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const picked = Array.from(e.target.files ?? []);
        e.target.value = '';
        const dir = uploadDirRef.current ?? '';
        if (!picked.length) return;
        await uploadFiles(picked, dir);
    };

    const handleDrop = async (e: React.DragEvent) => {
        if (readOnly) { e.preventDefault(); setDragOver(false); return; }
        e.preventDefault();
        setDragOver(false);

        const onRow = (e.target as HTMLElement | null)?.closest?.('[data-tree-row]');
        if (onRow) return;
        const dropped = Array.from(e.dataTransfer.files ?? []);

        if (dragPaths?.length && !dropped.length && canDropOn('')) {
            void moveItems(dragPaths, '');
            return;
        }
        if (!dropped.length) return;
        await uploadFiles(dropped, '');
    };

    const canDropOn = (to: string) => {
        if (!dragPaths?.length || moving) return false;
        for (const p of dragPaths) {
            if (to === p) return false;                   // into itself
            if (to.startsWith(p + '/')) return false;     // into own descendant
            if (to === parentPath(p)) return false;       // already there - no-op
        }
        return true;
    };

    const moveItems = async (paths: string[], to: string) => {
        if (moving || !paths.length) return;
        setMoving(true);
        try {

            const existing = await getDirNames(to);
            const conflicts = paths.filter((from) => {
                const name = lastPathSegment(from);
                return existing.has(name.toLowerCase());
            });
            if (conflicts.length) {
                setConflictDialog({
                    mode: 'move',
                    dir: to,
                    paths,
                    conflicts: conflicts.map((from) => ({ from, name: lastPathSegment(from) })),
                    applyToAll: true,
                });
                return; // dialog resumes via resolvePasteConflict
            }
            await doPaste(paths, to, true, new Map());
        } catch (e: any) {
            toast.error(e?.message ?? 'Failed to move.');
        } finally {
            setMoving(false);
            setDragPaths(null);
            setDragOverPath(null);
        }
    };

    const openFilePreview = (path: string) => {
        setSelectedPaths([path]);

        onFocusChange?.(null);
        onOpenFile(path);
    };

    const selectOnly = (paths: string[]) => {
        const next = [...new Set(paths)];
        setSelectedPaths(next);
        onFocusChange?.(next[0] ?? null);
    };

    const toggleSelect = (path: string) => {

        const next = selectedPaths.includes(path)
            ? selectedPaths.filter((p) => p !== path)
            : [...selectedPaths, path];
        setSelectedPaths(next);
        onFocusChange?.(next[0] ?? null);
    };

    const selectRange = (path: string) => {
        const anchor = lastClickedRef.current;
        const dir = parentPath(path);
        const entries = childrenMap.get(dir) ?? [];
        const order = entries.map((e) => joinPath(dir, e.name));
        const a = anchor && parentPath(anchor) === dir ? order.indexOf(anchor) : -1;
        const b = order.indexOf(path);
        if (a === -1 || b === -1) { selectOnly([path]); return; }
        const [lo, hi] = a < b ? [a, b] : [b, a];
        selectOnly(order.slice(lo, hi + 1));
    };

    const handleRowClick = (path: string, e: React.MouseEvent) => {
        if (e.shiftKey) {
            selectRange(path);
        } else if (e.ctrlKey || e.metaKey) {
            toggleSelect(path);
        } else {
            selectOnly([path]);
        }
        lastClickedRef.current = path;
    };

    const copyPaths = (paths: string[], cut: boolean) => {
        if (readOnly) return;
        if (!paths.length) return;
        setClipboard({ paths, cut });
        setCtxMenu(null);
        toast.success(`${paths.length} item(s) ${cut ? 'cut' : 'copied'}.`);
    };

    const pasteInto = async (dir: string) => {
        if (readOnly) return;
        if (!clipboard || clipboardBusy) return;
        const { paths, cut } = clipboard;
        setClipboardBusy(true);
        try {

            const existing = await getDirNames(dir);
            const conflicts = paths.filter((from) => {
                const name = lastPathSegment(from);
                return existing.has(name.toLowerCase());
            });
            if (conflicts.length) {
                setConflictDialog({
                    mode: 'paste',
                    dir,
                    paths,
                    conflicts: conflicts.map((from) => ({ from, name: lastPathSegment(from) })),
                    applyToAll: true,
                });
                return; // dialog resumes via resolvePasteConflict
            }
            await doPaste(paths, dir, cut, new Map());
        } catch (err: any) {
            toast.error(err?.message ?? (cut ? 'Move failed.' : 'Copy failed.'));
        } finally {
            setClipboardBusy(false);
        }
    };

    const getDirNames = async (dir: string): Promise<Set<string>> => {

        const qs = dir ? `?path=${encodeURIComponent(dir)}&hidden=true` : '?hidden=true';

        const res = (await api.get(`${apiBasePath}/list${qs}`)) as ExplorerEntry[];
        return new Set((res ?? []).map((en) => en.name.toLowerCase()));
    };

    const doPaste = async (
        paths: string[],
        dir: string,
        cut: boolean,
        actions: Map<string, 'replace' | 'keep' | 'skip'>
    ) => {
        let done = 0;
        let skipped = 0;
        let selfSkipped = 0;
        await forEachSerial(paths, async from => {

            if (cut && parentPath(from) === dir) { skipped++; return; }

            if (dir === from || dir.startsWith(from + '/')) { skipped++; selfSkipped++; return; }
            const action = actions.get(from) ?? 'keep';
            if (action === 'skip') { skipped++; return; }
            if (cut) {

                await api.post(`${apiBasePath}/move`, { from, to: dir, overwrite: action === 'replace' });
            } else {
                await api.post(`${apiBasePath}/copy`, { from, to: dir, overwrite: action === 'replace' });
            }
            done++;
        });
        if (done > 0) {
            toast.success(`${done} item(s) ${cut ? 'moved' : 'copied'}.`);
            if (cut) {
                setClipboard(null);
                setSelectedPaths([]);
                onFocusChange?.(null);
            }
            refreshDir(dir);

            for (const from of paths) refreshDir(parentPath(from));
            setExpanded((prev) => (dir ? new Set(prev).add(dir) : prev));
        } else if (skipped > 0) {
            toast.info(selfSkipped === skipped ? 'Cannot paste a folder into itself.' : 'Nothing pasted - all items skipped.');
        }
    };

    const resolvePasteConflict = async (action: 'replace' | 'keep' | 'skip') => {
        if (!conflictDialog) return;
        const { mode, dir, paths, conflicts, applyToAll, pendingFiles } = conflictDialog;
        setConflictDialog(null);

        if (mode === 'upload') {
            await resolveUploadConflict(pendingFiles ?? [], dir, conflicts, action);
            return;
        }

        const cut = mode === 'move' || (clipboard?.cut ?? false);
        setClipboardBusy(true);
        try {
            // Gather all choices before applying the batch so each source runs once.
            const actions = new Map(conflictDialog.decisions);
            const choice = cut && action === 'keep' ? 'skip' : action;
            if (!applyToAll && conflicts.length > 1) {
                actions.set(conflicts[0].from, choice);
                setConflictDialog({ ...conflictDialog, decisions: actions, conflicts: conflicts.slice(1) });
                return;
            }
            for (const c of conflicts) actions.set(c.from, choice);
            await doPaste(paths, dir, cut, actions);
        } catch (err: any) {
            toast.error(err?.message ?? (cut ? 'Move failed.' : 'Copy failed.'));
        } finally {
            setClipboardBusy(false);
        }
    };

    const deleteSelected = async () => {

        if (deletingRef.current) {
            toast.error('A delete is already running. Wait for it to finish.');
            return;
        }
        const targets = selectedPaths;
        if (!targets.length) return;
        setConfirmDelete({
            paths: targets,
            name: targets.length > 1 ? `${targets.length} items` : targets[0].split('/').pop() ?? targets[0],
        });
    };

    const isDirPath = (p: string): boolean => {
        const parent = parentPath(p);
        const name = lastPathSegment(p);
        return childrenMap.get(parent)?.some((en) => en.name === name && en.type === 'dir') ?? false;
    };

    const pasteTarget = (): string | null => {
        if (!clipboard) return null;
        if (selectedPaths.length === 1) {
            const sel = selectedPaths[0];

            if (clipboard.cut && clipboard.paths.includes(sel)) return null;
            if (isDirPath(sel)) return sel;   // selected folder -> paste INTO it
            return parentPath(sel);           // selected file -> paste into its folder
        }
        return '';
    };

    const uploadTarget = (): string => {
        if (selectedPaths.length !== 1) return '';
        const sel = selectedPaths[0];
        return isDirPath(sel) ? sel : parentPath(sel);
    };

    const handleFilePaste = (e: React.ClipboardEvent) => {
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        const files = Array.from(e.clipboardData?.files ?? []);
        if (!files.length) return; // in-app path paste is handled by the keydown hook
        e.preventDefault();
        void uploadFiles(files, uploadTarget());
    };

    useEffect(() => {

        const onDown = (e: MouseEvent) => {
            const t = e.target as HTMLElement;
            if (rootRef.current && !rootRef.current.contains(t)) setFocused(false);
        };
        document.addEventListener('mousedown', onDown);
        return () => document.removeEventListener('mousedown', onDown);
    }, []);

    const keyHandlersRef = useCommittedRef({
        selectOnly,
        copyPaths,
        pasteTarget,
        pasteInto,
        deleteSelected,
        startRename,
        readOnly,
        onFocusChange,
    });
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {

            if (!focused || notConnected || document.querySelector('dialog[open]')) return;

            const t = e.target as HTMLElement;
            if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
            if (confirmDelete || renaming || newFolderIn !== null || newFileIn !== null) return;
            const mod = e.ctrlKey || e.metaKey;
            const h = keyHandlersRef.current;
            if (mod && e.key.toLowerCase() === 'a') {

                e.preventDefault();
                const entries = childrenMap.get('') ?? [];
                h.selectOnly(entries.map((en) => joinPath('', en.name)));
            } else if (mod && e.key.toLowerCase() === 'c') {
                if (!selectedPaths.length) return;
                e.preventDefault();
                h.copyPaths(selectedPaths, false);

                const copyPathsForChat = selectedPaths;
                setTimeout(() => {
                    writeOsClipboard(buildExplorerClipboardText(copyPathsForChat));
                }, 0);
            } else if (mod && e.key.toLowerCase() === 'x') {
                if (h.readOnly || !selectedPaths.length) return;
                e.preventDefault();
                h.copyPaths(selectedPaths, true);
            } else if (mod && e.key.toLowerCase() === 'v') {
                if (h.readOnly || !clipboard) return;
                e.preventDefault();
                const pasteDir = h.pasteTarget();
                if (pasteDir !== null) void h.pasteInto(pasteDir);
            } else if (e.key === 'Delete') {
                if (h.readOnly || !selectedPaths.length) return;
                e.preventDefault();
                void h.deleteSelected();
            } else if (e.key === 'F2') {

                if (h.readOnly || selectedPaths.length !== 1) return;
                e.preventDefault();
                const only = selectedPaths[0]!;
                h.startRename(only, only.split('/').pop() ?? only);
            } else if (e.key === 'Escape') {
                if (clipboard) setClipboard(null);
                else if (selectedPaths.length) { setSelectedPaths([]); h.onFocusChange?.(null); }
            }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);

    }, [focused, selectedPaths, clipboard, confirmDelete, renaming, newFolderIn, newFileIn, childrenMap, apiBasePath, notConnected, keyHandlersRef]);

    const renderDir = (dir: string, depth: number): React.ReactNode => {
        const entries = childrenMap.get(dir);
        const isLoading = loadingDirs.has(dir);
        if (!entries && !isLoading) {

            return null;
        }
        return (
            <div className="relative">
                {depth > 0 && <span aria-hidden className="absolute inset-y-0 w-px bg-[var(--border)]" style={{ left: depth * 14 - 1 }} />}
                {entries?.map((entry) => {
                    const rel = joinPath(dir, entry.name);
                    const isDir = entry.type === 'dir';
                    const isExpanded = isDir && expanded.has(rel);
                    const isSelected = selectedSet.has(rel);

                    const isCut = clipboard?.cut === true && clipboard.paths.includes(rel);

                    const isIgnored = entry.ignored === true || entry.name === NODE_MODULES_NAME;
                    const row = (
                        <div
                            key={rel}
                            data-tree-row={rel}
                            title={rel}
                            {...(isDir
                                ? {
                                    onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
                                        if (hasOsFiles(e)) {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setDragOverPath(rel);
                                            return;
                                        }
                                        if (!canDropOn(rel)) { e.stopPropagation(); return; }
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setDragOverPath(rel);
                                    },
                                    onDrop: (e: React.DragEvent<HTMLDivElement>) => {
                                        const dropped = Array.from(e.dataTransfer?.files ?? []);
                                        if (dropped.length) {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setDragOverPath(null);
                                            void uploadFiles(dropped, rel);
                                            return;
                                        }
                                        if (!dragPaths?.length || !canDropOn(rel)) { e.stopPropagation(); return; }
                                        e.preventDefault();
                                        e.stopPropagation();
                                        void moveItems(dragPaths, rel);
                                    },
                                    onDragLeave: () => {
                                        setDragOverPath((prev) => (prev === rel ? null : prev));
                                    },
                                }
                                : {

                                    onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
                                        e.stopPropagation();

                                        if (!hasOsFiles(e)) e.dataTransfer.dropEffect = 'none';
                                    },
                                    onDrop: (e: React.DragEvent<HTMLDivElement>) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setDragOverPath(null);
                                        const dropped = Array.from(e.dataTransfer?.files ?? []);

                                        if (dropped.length) { void uploadFiles(dropped, parentPath(rel)); return; }

                                    },
                                })}

                            draggable={!moving && renaming?.path !== rel}
                            onDragStart={(e) => {
                                if (moving || renaming?.path === rel || newFolderIn === rel) return;

                                const paths = selectedSet.has(rel) ? selectedPaths : [rel];
                                e.dataTransfer.effectAllowed = 'move';
                                e.dataTransfer.setData('text/plain', paths.join('\n'));
                                setDragPaths(paths);
                            }}
                            onDragEnd={() => { setDragPaths(null); setDragOverPath(null); }}
                            onClick={(e) => {
                                e.stopPropagation();
                                if (renaming?.path === rel || newFolderIn === rel) return;
                                if (isDir) {

                                    handleRowClick(rel, e);

                                    if (!e.shiftKey && !e.ctrlKey && !e.metaKey) toggleDir(rel);
                                } else {
                                    handleRowClick(rel, e);
                                }
                            }}
                            onDoubleClick={(e) => {
                                e.stopPropagation();
                                if (isDir || renaming?.path === rel || newFolderIn === rel) return;
                                openFilePreview(rel);
                            }}
                            onContextMenu={(e) => openCtx(e, rel, entry)}
                            className={`group flex rounded-md items-center gap-1.5 py-1 pr-2 cursor-pointer select-none ${isSelected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'} ${isCut ? 'opacity-40' : ''} ${deletingSet.has(rel) ? 'opacity-40 line-through' : ''} ${isIgnored && !isSelected ? 'opacity-55' : ''} ${dragOverPath === rel && isDir ? 'ring-1 ring-[var(--accent)]' : ''}`}
                            style={{ paddingLeft: `${depth * 14 + 6}px` }}
                        >
                            <span className="w-3.5 shrink-0 flex justify-center">
                                {isDir ? (
                                    isLoading && !entries ? (
                                        <Loader2 className="w-3 h-3 animate-spin text-[var(--text-muted)]" />
                                    ) : isExpanded ? (
                                        <ChevronDown className="w-3 h-3 text-[var(--text-muted)]" />
                                    ) : (
                                        <ChevronRight className="w-3 h-3 text-[var(--text-muted)]" />
                                    )
                                ) : (
                                    <span />
                                )}
                            </span>
                            {fileIcon(entry, isExpanded)}
                            {renaming?.path === rel ? (
                                <input
                                    autoFocus
                                    value={renameValue}
                                    onChange={(e) => setRenameValue(e.target.value)}
                                    onBlur={() => void submitRename()}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') void submitRename();
                                        if (e.key === 'Escape') setRenaming(null);
                                        e.stopPropagation();
                                    }}
                                    onClick={(e) => e.stopPropagation()}
                                    className="min-w-0 flex-1 bg-transparent border border-[var(--accent)] rounded-[3px] px-1 py-0 text-[12px] outline-none"
                                />
                            ) : (
                                <span className={`min-w-0 flex-1 truncate text-[12px] ${isIgnored ? 'text-[var(--text-muted)]' : 'text-[var(--text)]'}`}>{entry.name}</span>
                            )}
                        </div>
                    );
                    return (
                        <React.Fragment key={rel}>
                            {row}
                            {isDir && isExpanded && renderDir(rel, depth + 1)}
                        </React.Fragment>
                    );
                })}
                {newFolderIn === dir && (
                    <div
                        className="flex items-center gap-1.5 py-1 pr-2"
                        style={{ paddingLeft: `${depth * 14 + 6}px` }}
                    >
                        <span className="w-3.5 shrink-0 flex justify-center"><ChevronRight className="w-3 h-3 text-[var(--text-muted)]" /></span>
                        <Folder className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
                        <input
                            ref={newFolderInputRef}
                            value={newFolderName}
                            onChange={(e) => setNewFolderName(e.target.value)}
                            onBlur={() => void submitNewFolder()}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') void submitNewFolder();
                                if (e.key === 'Escape') setNewFolderIn(null);
                                e.stopPropagation();
                            }}
                            onClick={(e) => e.stopPropagation()}
                            placeholder="Folder name"
                            className="min-w-0 flex-1 bg-transparent border border-[var(--accent)] rounded-[3px] px-1 py-0 text-[12px] outline-none"
                        />
                    </div>
                )}
                {newFileIn === dir && (
                    <div
                        className="flex items-center gap-1.5 py-1 pr-2"
                        style={{ paddingLeft: `${depth * 14 + 6}px` }}
                    >
                        <span className="w-3.5 shrink-0 flex justify-center"><ChevronRight className="w-3 h-3 text-[var(--text-muted)]" /></span>
                        {/* Live icon: it changes as the name is typed, so the
                            new-file row already shows what it is going to be. */}
                        {fileTypeIcon(newFileName)}
                        <input
                            ref={newFileInputRef}
                            value={newFileName}
                            onChange={(e) => setNewFileName(e.target.value)}
                            onBlur={() => void submitNewFile()}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') void submitNewFile();
                                if (e.key === 'Escape') setNewFileIn(null);
                                e.stopPropagation();
                            }}
                            onClick={(e) => e.stopPropagation()}
                            placeholder="File name"
                            className="min-w-0 flex-1 bg-transparent border border-[var(--accent)] rounded-[3px] px-1 py-0 text-[12px] outline-none"
                        />
                    </div>
                )}
            </div>
        );
    };

    const rootEntries = childrenMap.get('');
    const rootLoading = loadingDirs.has('');

    return (
        <div
            ref={rootRef}
            data-files-dropzone
            tabIndex={-1}
            className="h-full w-full flex flex-col min-h-0 bg-[var(--bg-subtle)] relative outline-none focus:outline-none"
            onMouseDownCapture={(e) => {
                setFocused(true);

                const target = e.target as HTMLElement | null;
                if (target?.closest?.('input, textarea, select, [contenteditable]')) return;
                rootRef.current?.focus({ preventScroll: true });
            }}
            onFocusCapture={() => setFocused(true)}
            onBlurCapture={() => setFocused(false)}
            onPaste={notConnected ? undefined : handleFilePaste}
            onDragOver={(e) => {
                if (notConnected) return;
                if (dragPaths?.length) {

                    if (!canDropOn('')) { e.stopPropagation(); return; }
                    e.preventDefault();
                    setDragOverPath('');
                }
                e.preventDefault();
                setDragOver(true);
            }}
            onDragLeave={() => { setDragOver(false); if (dragOverPath === '') setDragOverPath(null); }}
            onDrop={(e) => { e.preventDefault(); if (!notConnected) void handleDrop(e); }}
        >
            {/* Header (WorkspacePanelHeader parity) */}
            <div className="flex items-center gap-1 px-2.5 py-2 border-b border-[var(--border)] shrink-0">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Explorer
                </span>
                {readOnly && (
                    <span className="rounded px-1.5 py-0.5 text-[9.5px] font-medium border border-[var(--border)] text-[var(--text-muted)]">
                        Read-only
                    </span>
                )}
                <span className="flex-1" />
                    <button
                        onClick={() => void handleRefreshClick()}
                        title={notConnected ? 'Connect to refresh' : 'Refresh'}
                        disabled={notConnected || refreshing}
                        className="flex items-center justify-center w-6 h-6 rounded-md bg-transparent border-0 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-[var(--text-muted)] disabled:hover:bg-transparent"
                    >
                        {refreshing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    </button>
                    {!readOnly && (
                    <>
                    <button
                        onClick={() => triggerUpload('')}
                        title={notConnected ? 'Connect to upload' : 'Upload files'}
                        disabled={notConnected}
                        className="flex items-center justify-center w-6 h-6 rounded-md bg-transparent border-0 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-[var(--text-muted)] disabled:hover:bg-transparent"
                    >
                        {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                    </button>
                    <button
                        onClick={() => startNewFolder('')}
                        title={notConnected ? 'Connect to create a folder' : 'New folder'}
                        disabled={notConnected}
                        className="flex items-center justify-center w-6 h-6 rounded-md bg-transparent border-0 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-[var(--text-muted)] disabled:hover:bg-transparent"
                    >
                        <Plus className="w-3.5 h-3.5" />
                    </button>
                    <button
                        onClick={() => startNewFile('')}
                        title={notConnected ? 'Connect to create a file' : 'New file'}
                        disabled={notConnected}
                        className="flex items-center justify-center w-6 h-6 rounded-md bg-transparent border-0 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-[var(--text-muted)] disabled:hover:bg-transparent"
                    >
                        <FilePlus className="w-3.5 h-3.5" />
                    </button>
                    </>
                    )}
                    {onToggleExpand && (
                        <button
                            onClick={onToggleExpand}
                            title={panelExpanded ? 'Restore panel size' : 'Maximize panel'}
                            aria-label={panelExpanded ? 'Restore panel size' : 'Maximize panel'}
                            aria-pressed={panelExpanded}
                            className="flex items-center justify-center w-6 h-6 rounded-md bg-transparent border-0 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)] transition-colors"
                        >
                            {panelExpanded ? <Minimize className="w-3.5 h-3.5" /> : <Scan className="w-3.5 h-3.5" />}
                        </button>
                    )}
                    {onClose && (
                        <button
                            onClick={onClose}
                            title="Close panel"
                            aria-label="Close panel"
                            className="flex items-center justify-center w-6 h-6 rounded-md bg-transparent border-0 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)] transition-colors"
                        >
                            <X className="w-3.5 h-3.5" />
                        </button>
                    )}
            </div>

            {/*
              * Delete progress: a small strip in the PANEL, never in the modal.
              *
              * The confirm dialog closes the instant the user confirms, so a
              * modal-only indicator is either invisible (closed) or in the way
              * (covering the very tree the delete is changing). This strip is
              * one line plus a hairline bar: it says what is happening without
              * costing the tree any space, and it stays until the last item is
              * gone - including after the dialog is dismissed.
              */}
            {deleteState && (() => {
                const total = deleteState.paths.length;
                const done = total - deleteState.pending.length;
                return (
                    <div className="px-3 py-1.5 border-b border-[var(--border)] bg-[var(--bg-hover)]/50 shrink-0">
                        <div className="flex items-center gap-1.5 text-[10px] leading-[14px] text-[var(--text-muted)]">
                            <Loader2 className="w-3 h-3 shrink-0 animate-spin text-[var(--error)]" aria-hidden="true" />
                            <span className="truncate">
                                Deleting {Math.min(done + 1, total)} of {total}...
                            </span>
                            <span className="ml-auto shrink-0 tabular-nums">{done} / {total}</span>
                        </div>
                        <progress
                            className="mt-1 h-[2px] w-full accent-[var(--error)]"
                            value={done}
                            max={total}
                            aria-label="Delete progress"
                        />
                    </div>
                );
            })()}

            {uploadProgress && (
                <div className="px-3 py-1.5 border-b border-[var(--border)] shrink-0">
                    <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                        <span>Uploading {uploadProgress.files} file{uploadProgress.files === 1 ? '' : 's'}...</span>
                        <span className="tabular-nums">
                            {uploadProgress.total > 0
                                ? `${Math.round((uploadProgress.loaded / uploadProgress.total) * 100)}%`
                                : ''}
                        </span>
                    </div>
                    <progress
                        className="mt-1 h-1 w-full accent-[var(--accent)]"
                        value={uploadProgress.total > 0 ? uploadProgress.loaded : undefined}
                        max={uploadProgress.total > 0 ? uploadProgress.total : 1}
                        aria-label="Upload progress"
                    />
                </div>
            )}

            {/* Search (SearchPanel parity) */}
            <div className="px-3 pt-2 pb-1 shrink-0">
                <div className="flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-2 focus-within:border-[var(--accent)] transition-colors">
                    <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                    <button title="Toggle file name or content search" aria-pressed={contentMode} onClick={() => setContentMode(v => !v)}
                        className="text-[10px] font-medium px-1.5 rounded bg-[var(--accent-soft)]">{contentMode ? 'Text' : 'Name'}</button>
                    <input
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder={contentMode ? 'Search contents…' : 'Search files…'}
                        disabled={notConnected}
                        onKeyDown={e => {
                            if (e.key === 'Escape') setSearchQuery('');
                            if (e.key !== 'Enter' || !searchQuery.trim()) return;
                            const path = searchQuery.trim().replaceAll('\\', '/');
                            const hit = searchResults.find(h => h.type === 'file' && h.path === path)
                                ?? searchResults.find(h => h.type === 'file');
                            if (hit) onOpenFile(hit.path);
                            else if (!contentMode) onOpenFile(path);
                        }}
                        className="w-full bg-transparent border-0 py-1 text-[12px] outline-none placeholder:text-[var(--text-muted)]"
                    />
                    {searching && <Loader2 className="w-3 h-3 animate-spin text-[var(--text-muted)] shrink-0" />}
                    {searchQuery && !searching && (
                        <button onClick={() => setSearchQuery('')} className="bg-transparent border-0 p-0 text-[var(--text-muted)] hover:text-[var(--text)]">
                            <X className="w-3 h-3" />
                        </button>
                    )}
                </div>
                {/* View toggles - OpenChamber parity. Hidden dots and git-ignored
                    entries stay out of the tree until asked for; `node_modules` is
                    ignored by name as well. */}
                <div className="flex items-center gap-1 mt-1.5">
                    <button
                        type="button"
                        onClick={() => setShowHidden((v) => !v)}
                        aria-pressed={showHidden}
                        title={showHidden ? 'Hide hidden files' : 'Show hidden files'}
                        aria-label={showHidden ? 'Hide hidden files' : 'Show hidden files'}
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-[var(--border)] bg-transparent text-[10px] aria-pressed:bg-[var(--accent-soft)] transition-colors ${showHidden ? 'text-[var(--accent)]' : 'text-[var(--text-muted)] hover:text-[var(--text)]'}`}
                    >
                        {showHidden ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                        hidden
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowIgnored((v) => !v)}
                        aria-pressed={showIgnored}
                        title={showIgnored ? 'Hide git-ignored files' : 'Show git-ignored files'}
                        aria-label={showIgnored ? 'Hide git-ignored files' : 'Show git-ignored files'}
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-[var(--border)] bg-transparent text-[10px] aria-pressed:bg-[var(--accent-soft)] transition-colors ${showIgnored ? 'text-[var(--accent)]' : 'text-[var(--text-muted)] hover:text-[var(--text)]'}`}
                    >
                        <Ban className="w-3 h-3" />
                        ignored
                    </button>
                </div>
            </div>

            {/* Body: search results OR tree */}
            <div
                className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-1.5 relative"
                onContextMenu={(e) => { if (!notConnected) openCtx(e, null, null); }}
            >
                {dragOver && (
                    <div className="absolute inset-0 z-10 flex items-center justify-center bg-[var(--accent-soft)]/60 border-2 border-dashed border-[var(--accent)] rounded-[6px] m-1 pointer-events-none">
                        <span className="text-[12px] font-medium text-[var(--accent)]">
                            {dragPaths?.length ? 'Drop to move here' : 'Drop to upload'}
                        </span>
                    </div>
                )}

                {/* Root marker: clicking it selects the workspace root (clears
                    the file/folder selection) so Ctrl+V pastes into root. It is
                    a pure selection indicator - no rename/delete/context menu. */}
                {notConnected ? (
                    <div className="px-3 py-6 text-center">
                        <div className="flex flex-col items-center gap-2 text-[var(--text-muted)]">
                            <div className="flex items-center gap-1.5 text-red-500">
                                <WifiOff className="w-4 h-4 shrink-0" />
                                <span className="text-[12px] font-semibold">Not connected</span>
                            </div>
                            <p>{threadId ? 'Reconnect to browse this workspace.' : 'Start or select a session to browse files.'}</p>
                        </div>
                    </div>
                ) : (<>
                <button
                    type="button"
                    onClick={() => {
                        if (selectedPaths.length > 0) {
                            setSelectedPaths([]);
                            onFocusChange?.(null);
                        }
                    }}
                    className={`w-full rounded-md font-semibold mb-1 flex items-center gap-1.5 px-2 py-1 text-left cursor-pointer select-none border-0 ${
                        selectedPaths.length === 0 ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]'
                    }`}
                    title={workspacePath || 'Workspace root - paste here'}
                >
                    <Folder className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
                    <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--text)]">{lastPathSegment(workspacePath?.replace(/\\/g, '/') ?? '') || 'Workspace root'}</span>
                    {clipboard && selectedPaths.length === 0 && (
                        <span className="text-[10px] text-[var(--text-muted)] shrink-0">Paste here</span>
                    )}
                </button>

                {searchQuery.trim() ? (
                    <div className="px-1.5">
                        {searching && searchResults.length === 0 ? (
                            <div className="px-2.5 py-2 text-[12px] text-[var(--text-muted)]">Searching...</div>
                        ) : searchResults.length === 0 ? (
                            <div className="px-2.5 py-2 text-[12px] text-[var(--text-muted)]">No files found.</div>
                        ) : (
                            searchResults.map((hit) => (
                                <div
                                    key={hit.path + ':' + hit.line}
                                    onClick={() => {
                                        if (hit.type === 'dir') {
                                            setSearchQuery('');
                                            setExpanded(prev => {
                                                const next = new Set(prev);
                                                for (let dir = hit.path; dir; dir = parentPath(dir)) next.add(dir);
                                                return next;
                                            });
                                            selectOnly([hit.path]);
                                        } else {
                                            selectOnly([hit.path]);
                                        }
                                    }}
                                    onDoubleClick={() => {
                                        if (hit.type === 'file') {
                                            openFilePreview(hit.path);
                                        }
                                    }}
                                    onContextMenu={(e) => openCtx(e, hit.path, { name: hit.name, type: hit.type, size: null, modifiedAt: '' })}
                                    className="flex items-center gap-1.5 py-1 px-2 rounded-[3px] cursor-pointer hover:bg-[var(--bg-hover)]"
                                >
                                    {hit.type === 'dir'
                                        ? <Folder className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
                                        : fileIcon({ name: hit.name, type: 'file', size: null, modifiedAt: '' }, false)}
                                    <span className="min-w-0 flex-1 truncate text-xs" title={hit.path}>{hit.name}{hit.line && ' · ' + hit.line}
                                        <span className="block truncate text-[10px] text-[var(--text-muted)]">{hit.preview ?? parentPath(hit.path)}</span>
                                    </span>
                                </div>
                            ))
                        )}
                    </div>
                ) : rootLoading && !rootEntries ? (
                    <div className="flex items-center justify-center h-16 text-[var(--text-muted)]">
                        <Loader2 className="w-4 h-4 animate-spin" />
                    </div>
                ) : (
                    <div onClick={() => {

                        if (selectedPaths.length > 0) {
                            setSelectedPaths([]);
                            onFocusChange?.(null);
                        }
                    }}>
                        {!rootEntries || rootEntries.length === 0 ? (
                            <>
                                <div className="px-3 py-4 text-[12px] text-[var(--text-muted)]">
                                    <p>This workspace is empty.</p>
                                    <p className="mt-1">Upload files or create a folder to get started.</p>
                                </div>
                                {/* renderDir also hosts the inline "New folder"
                                    input (newFolderIn === dir) - it must render
                                    even when the tree is empty, or the header
                                    "+" button would appear to do nothing. */}
                                {renderDir('', 0)}
                            </>
                        ) : (
                            renderDir('', 0)
                        )}
                    </div>
                )}
                </>
                )}
            </div>

            {/* Hidden upload input */}
            <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => void handleUploadFiles(e)}
            />

            {/* Context menu */}
            {ctxMenu && (
                <div
                    data-explorer-ctx
                    className="fixed max-h-[95vh] overflow-auto z-[100] min-w-[180px] py-1 rounded-[8px] border border-[var(--border)] bg-[var(--bg-subtle)] shadow-lg"
                    style={{ left: Math.min(ctxMenu.x, window.innerWidth - 200), top: Math.min(ctxMenu.y, Math.max(4, window.innerHeight - 380)) }}
                    onContextMenu={(e) => e.preventDefault()}
                >
                    {/* Multi-select aware: when several items are selected and
                        the right-click hit one of them, act on the WHOLE
                        selection (File Manager parity). */}
                    {/* oxlint-disable-next-line react/refs -- context menu items only access refs inside click handlers */}
                    {(() => {
                        const hitSelected = ctxMenu.path !== null && selectedSet.has(ctxMenu.path);
                        const multi = hitSelected && selectedPaths.length > 1;
                        const targets = multi ? selectedPaths : (ctxMenu.path !== null ? [ctxMenu.path] : []);
                        const targetEntry = ctxMenu.entry;
                        const isFileTarget = targetEntry?.type === 'file' && !multi;
                        const isDirTarget = targetEntry?.type === 'dir' && !multi;
                        const hasCreateTarget = ctxMenu.path === null || isDirTarget;
                        return (
                            <>
                                {isFileTarget && (
                                    <>
                                        <CtxItem label="Add to chat" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => addToChat(ctxMenu.path as string)} />
                                        <CtxDivider />
                                    </>
                                )}
                                {!multi && !notConnected && localWorkspace && (
                                    <>
                                        {isFileTarget && (
                                            <CtxItem
                                                label="Open File"
                                                icon={<ExternalLink className="w-3.5 h-3.5" />}
                                                onClick={() => void openWithDefaultApp(ctxMenu.path as string)}
                                            />
                                        )}
                                        <CtxItem
                                            label={isFileTarget ? 'Reveal in File Explorer' : 'Open in File Explorer'}
                                            icon={<FolderOpen className="w-3.5 h-3.5" />}
                                            onClick={() => void revealInOsExplorer(ctxMenu.path ?? '')}
                                        />
                                        {ctxMenu.path !== null && <CtxDivider />}
                                    </>
                                )}
                                {ctxMenu.path !== null && (
                                    <>
                                        <CtxItem label="Copy relative path" icon={<Copy className="w-3.5 h-3.5" />} onClick={() => {
                                            const path = multi ? targets.join(', ') : (ctxMenu.path ?? '');
                                            writeOsClipboard(path);
                                            void copyRelativePath(path);
                                        }} />
                                        {!multi && workspacePath && (
                                            <CtxItem
                                                label="Copy full path"
                                                icon={<Copy className="w-3.5 h-3.5" />}
                                                onClick={() => void copyFullPath(ctxMenu.path ?? '')}
                                            />
                                        )}
                                    </>
                                )}
                                {isFileTarget && (
                                    <CtxItem label="Download" icon={<Download className="w-3.5 h-3.5" />} onClick={() => void downloadFile(ctxMenu.path as string, ctxMenu.entry!.name)} />
                                )}
                                {isDirTarget && (
                                    <CtxItem label="Download as ZIP" icon={<FolderDown className="w-3.5 h-3.5" />} onClick={() => askArchive(ctxMenu.path as string, ctxMenu.entry!.name)} />
                                )}
                                {!readOnly && (targets.length > 0 || (ctxMenu.path === null && clipboard)) && (
                                    <>
                                        <CtxDivider />
                                        {!readOnly && targets.length > 0 && (
                                            <>
                                                <CtxItem label={multi ? `Cut ${targets.length} items` : 'Cut'} icon={<Scissors className="w-3.5 h-3.5" />} onClick={() => copyPaths(targets, true)} />
                                                <CtxItem label={multi ? `Copy ${targets.length} items` : 'Copy'} icon={<Copy className="w-3.5 h-3.5" />} onClick={() => {
                                                    copyPaths(targets, false);

                                                    writeOsClipboard(buildExplorerClipboardText(targets));
                                                }} />
                                            </>
                                        )}
                                        <CtxItem
                                            label={clipboard ? `Paste ${clipboard.paths.length} item(s) here` : 'Paste'}
                                            disabled={!clipboard || clipboardBusy}
                                            title={!clipboard ? 'Paste items cut/copied inside the explorer. For files copied from your computer, press Ctrl+V here or drag & drop them.' : undefined}
                                            icon={<Clipboard className="w-3.5 h-3.5" />}
                                            onClick={() => void pasteInto(ctxMenu.path !== null && targetEntry?.type === 'dir' ? ctxMenu.path : parentPath(ctxMenu.path ?? ''))}
                                        />
                                    </>
                                )}
                                {!readOnly && hasCreateTarget && (
                                    <>
                                        <CtxDivider />
                                        {ctxMenu.path === null && (
                                            <CtxItem label="New folder" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => startNewFolder('')} />
                                        )}
                                        {ctxMenu.path === null && (
                                            <CtxItem label="New file" icon={<FilePlus className="w-3.5 h-3.5" />} onClick={() => startNewFile('')} />
                                        )}
                                        {isDirTarget && (
                                            <CtxItem label="New folder here" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => startNewFolder(ctxMenu.path as string)} />
                                        )}
                                        {isDirTarget && (
                                            <CtxItem label="New file here" icon={<FilePlus className="w-3.5 h-3.5" />} onClick={() => startNewFile(ctxMenu.path as string)} />
                                        )}
                                        {ctxMenu.path === null && (
                                            <CtxItem label="Upload files" icon={<Upload className="w-3.5 h-3.5" />} onClick={() => triggerUpload('')} />
                                        )}
                                        {isDirTarget && (
                                            <CtxItem label="Upload here" icon={<Upload className="w-3.5 h-3.5" />} onClick={() => triggerUpload(ctxMenu.path as string)} />
                                        )}
                                    </>
                                )}
                                {!readOnly && targets.length > 0 && (
                                    <>
                                        <CtxDivider />
                                        {!multi && (
                                            <CtxItem label="Rename" icon={<Pencil className="w-3.5 h-3.5" />} onClick={() => startRename(ctxMenu.path as string, ctxMenu.entry!.name)} />
                                        )}
                                        <CtxItem
                                            label={multi ? `Delete ${targets.length} items` : 'Delete'}
                                            danger
                                            icon={<Trash2 className="w-3.5 h-3.5" />}
                                            disabled={deletingRef.current}
                                            title={deletingRef.current ? 'A delete is already running' : undefined}
                                            onClick={() => { setConfirmDelete({ paths: targets, name: multi ? `${targets.length} items` : (ctxMenu.entry?.name ?? targets[0]) }); setCtxMenu(null); }}
                                        />
                                    </>
                                )}
                            </>
                        );
                    })()}
                </div>
            )}

            {/*
              * Delete confirm.
              *
              * Confirming CLOSES this dialog immediately and the delete continues
              * in the panel - its progress is the strip under the header, not a
              * modal. Nothing here waits on the promise: the AppDialog `onYes`
              * contract is "close when it resolves", and resolving at once is the
              * point (an earlier `void` accidentally did that by dropping the
              * promise, which is why the progress used to be invisible).
              */}
            {confirmDelete && (
                <ConfirmDialog
                    title={`Delete "${confirmDelete.name}"?`}
                    message={
                        confirmDelete.paths.length > 1
                            ? `This deletes ${confirmDelete.paths.length} items, folders included. It runs in the background - the panel shows the progress. This cannot be undone.`
                            : 'This action cannot be undone.'
                    }
                    variant="danger"
                    onYes={() => {
                        const paths = confirmDelete.paths;
                        setConfirmDelete(null);
                        void runDelete(paths);
                    }}
                    onNo={() => setConfirmDelete(null)}
                />
            )}

            {/* Folder download: say that it is packed first */}
            {archiveConfirm && (
                <AppDialog
                    variant="custom"
                    title="Download folder as ZIP"
                    subtitle={archiveConfirm.name}
                    onClose={() => setArchiveConfirm(null)}
                >
                    <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                        The folder is packed into one .zip before the download starts, so a big folder takes a
                        moment. Progress is shown here, nothing is written into your workspace, and dot folders
                        (.vcore, .git, .skills) are left out.
                    </p>
                    <div className="mt-4 flex justify-end gap-2">
                        <button
                            type="button"
                            onClick={() => setArchiveConfirm(null)}
                            className="px-3 py-1.5 text-[12px] font-medium rounded-lg border border-[var(--border)] text-[var(--text)] hover:bg-[var(--bg-hover)] transition-all"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={() => void startArchive()}
                            className="px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[var(--accent)] hover:opacity-90 text-[var(--accent-fg)] transition-all shadow-sm"
                        >
                            ZIP and download
                        </button>
                    </div>
                </AppDialog>
            )}

            {(notice || packing) && <button role="status" onClick={() => setNotice(null)}
                className="absolute bottom-3 inset-x-3 rounded-lg border bg-[var(--bg-popover)] shadow-lg text-xs text-left p-3 break-words"
                style={{color:notice?.error ? 'var(--error)' : undefined}}>
                {packing ? 'Packing ZIP…' : notice?.message}
            </button>}

            {/* Paste/move conflict (Windows-style Replace / Keep both / Skip) */}
            {conflictDialog && (
                <AppDialog
                    variant="custom"
                    title="Confirm file replace"
                    subtitle={`${conflictDialog.conflicts.length} file(s) with the same name already exist in the target folder.`}
                    maxWidth="max-w-[440px]"
                    onClose={() => setConflictDialog(null)}
                >
                    <PasteConflictDialog
                        conflict={conflictDialog}

                        canKeepBoth={conflictDialog.mode === 'upload' || (conflictDialog.mode === 'paste' && !clipboard?.cut)}
                        showApplyToAll={conflictDialog.mode !== 'upload'}
                        onCancel={() => setConflictDialog(null)}
                        onResolve={(a) => void resolvePasteConflict(a)}
                        onToggleApplyToAll={(checked) => setConflictDialog((p) => (p ? { ...p, applyToAll: checked } : p))}
                    />
                </AppDialog>
            )}
        </div>
    );
}
