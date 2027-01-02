import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Download,
  FileArchive,
  Folder,
  FolderOpen,
  HardDrive,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
  XCircle,
} from 'lucide-react';
import { Combobox } from '../components/ui/Combobox';
import {
  addDownloadJob,
  failDownloadJob,
  finishDownloadJob,
  setDownloadStatus,
  setDownloadTarget,
} from '../lib/download-center';
import { getAskDownloadLocation, getDownloadDir } from '../lib/downloads';
import { isTauriDesktop } from '../lib/tauri';
import { toast } from '../lib/toast';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { Action } from './Controls';
import { DbEngineIcon } from './DbIcons';
import { errorText, request, type Source } from './model';

type TabKey = 'backup' | 'restore' | 'history';

type BrowseEntry = {
  name: string;
  path: string;
  modifiedAt?: string | null;
  sizeBytes?: number | null;
};

type BrowseResult = {
  path: string;
  parent: string | null;
  directories: { name: string; path: string }[];
  files: BrowseEntry[];
};

type PlannedRestoreFile = {
  logicalName: string;
  kind: 'DATA' | 'LOG' | 'OTHER';
  targetPath: string;
  source: 'existing' | 'user' | 'folder';
};

type RestorePreviewResult = {
  kind: string;
  database: string;
  filePath: string;
  sizeBytes?: number | null;
  format?: string;
  files: PlannedRestoreFile[];
  dataFile?: string;
  logFile?: string;
  defaultDataFile?: string;
  defaultLogFile?: string;
};

type BackupRunResult = {
  id: string;
  status: string;
  filePath: string;
  sizeBytes?: number | null;
  durationMs: number;
  message: string;
};

type HistoryRecord = {
  id: string;
  connId: string;
  connName: string;
  engine: string;
  kind: string;
  databaseName: string;
  operation: 'BACKUP' | 'RESTORE';
  filePath: string;
  sizeBytes?: number | null;
  durationMs?: number | null;
  status: 'SUCCESS' | 'FAILED';
  message?: string | null;
  startedAt: number;
};

const EMPTY_STRINGS: string[] = [];

function formatBytes(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDuration(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const secs = Math.floor(ms / 1000);
  if (secs < 60) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
}

function formatTimestamp(ms: number): string {
  if (!ms) return '-';
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function timestampSlug(): string {
  const now = new Date();
  return `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}`;
}

function sanitizeFileBase(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || 'database';
}

function fileBaseName(filePath: string): string {
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1] || filePath;
}

function defaultExtension(source: Source, pgFormat: 'sql' | 'custom'): string {
  switch (source.kind) {
    case 'sqlserver':
      return '.bak';
    case 'sqlite':
      return '.db';
    case 'access':
      return source.path && /\.mdb$/i.test(source.path) ? '.mdb' : '.accdb';
    case 'postgres':
      return pgFormat === 'custom' ? '.dump' : '.sql';
    case 'mysql':
    case 'odbc':
      return '.sql';
    default:
      return '.db';
  }
}

function isServerEngine(kind: Source['kind']): boolean {
  return kind === 'sqlserver' || kind === 'postgres' || kind === 'mysql';
}

function formatBadgeLabel(format?: string): string {
  switch (format) {
    case 'sqlite':
      return 'SQLite database';
    case 'access':
      return 'Microsoft Access database (.accdb / .mdb)';
    case 'pg_custom':
      return 'PostgreSQL custom archive (.dump)';
    case 'gzip':
      return 'Gzip archive';
    case 'sql':
      return 'SQL script';
    default:
      return 'Backup file';
  }
}

function engineBackupNote(kind: Source['kind']): string {
  switch (kind) {
    case 'local':
      return 'Creates a portable VCORE Local snapshot (SQLite database + channel assets) inside your profile backups folder.';
    case 'sqlite':
      return 'Runs SQLite online Backup API (WAL-safe, non-blocking) to write an atomic .db copy.';
    case 'access':
      return 'Creates an atomic copy of your Microsoft Access (.accdb / .mdb) file with one-click download and safe restore.';
    case 'sqlserver':
      return 'Runs native BACKUP DATABASE TO DISK on the SQL Server host. You can download the resulting .bak file directly to your PC.';
    case 'postgres':
      return 'Uses pg_dump when installed (supports .sql or custom .dump archives), or falls back automatically to the built-in SQL dumper.';
    case 'mysql':
      return 'Uses mysqldump when installed (with routines and triggers), or falls back automatically to the built-in SQL dumper.';
    case 'odbc':
      return 'Exports visible tables and rows over ODBC as a portable logical SQL script.';
    default:
      return '';
  }
}

function ElapsedClock({ running }: { running: boolean }) {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (!running) return;
    const t0 = Date.now();
    const id = window.setInterval(() => {
      setSecs(Math.floor((Date.now() - t0) / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, [running]);
  if (!running) return null;
  return <span className="db-bkp-elapsed">{secs}s</span>;
}

export const BackupManager = memo(function BackupManager({
  open,
  sources,
  activeSource,
  onClose,
  onRestoreLocalCopy,
  onRestored,
}: {
  open: boolean;
  sources: Source[];
  activeSource: Source;
  onClose: () => void;
  onRestoreLocalCopy: (snapshotFileName: string) => void;
  onRestored?: (source: Source, database: string) => void;
}) {
  const [tab, setTab] = useState<TabKey>('backup');
  const [selectedSourceId, setSelectedSourceId] = useState<string>(activeSource.id);
  const selectedSource = useMemo(
    () => sources.find((s) => s.id === selectedSourceId) || activeSource,
    [sources, selectedSourceId, activeSource],
  );

  // Databases list per server connection
  const [databases, setDatabases] = useState<string[]>(EMPTY_STRINGS);
  const [loadingDbs, setLoadingDbs] = useState(false);

  // Backup form state
  const [backupDb, setBackupDb] = useState('');
  const [pgFormat, setPgFormat] = useState<'sql' | 'custom'>('sql');
  const [backupPath, setBackupPath] = useState('');
  const [backupPathDirty, setBackupPathDirty] = useState(false);
  const [defaultDir, setDefaultDir] = useState('');
  const [remoteHost, setRemoteHost] = useState(false);
  const [mssqlCompression, setMssqlCompression] = useState(false);
  const [mssqlVerify, setMssqlVerify] = useState(false);
  const [runningBackup, setRunningBackup] = useState(false);
  const [backupResult, setBackupResult] = useState<BackupRunResult | null>(null);
  const [backupError, setBackupError] = useState('');

  // Restore form state
  const [restoreDb, setRestoreDb] = useState('');
  const [restorePath, setRestorePath] = useState('');
  const [dataFile, setDataFile] = useState('');
  const [logFile, setLogFile] = useState('');
  const [closeConnections, setCloseConnections] = useState(true);
  const [confirmDbInput, setConfirmDbInput] = useState('');
  const [preview, setPreview] = useState<RestorePreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [runningRestore, setRunningRestore] = useState(false);
  const [restoreResult, setRestoreResult] = useState<BackupRunResult | null>(null);
  const [restoreError, setRestoreError] = useState('');

  // File browser state
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseData, setBrowseData] = useState<BrowseResult | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState('');
  const [sortBy, setSortBy] = useState<'name' | 'date'>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // History state
  const [history, setHistory] = useState<HistoryRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyScope, setHistoryScope] = useState<'all' | 'current'>('all');

  // Copy & download feedback
  const [copiedPath, setCopiedPath] = useState('');
  const [downloadingPath, setDownloadingPath] = useState('');
  const [downloadNotice, setDownloadNotice] = useState('');

  const busy = runningBackup || runningRestore;
  const safeClose = useCallback(() => {
    if (busy) return;
    setConfirmOpen(false);
    onClose();
  }, [busy, onClose]);

  const backdrop = useBackdropDismiss(safeClose);
  const confirmBackdrop = useBackdropDismiss(() => {
    if (!runningRestore) setConfirmOpen(false);
  });

  // Sync activeSource when modal opens
  const prevOpenRef = useRef(false);
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      const t = window.setTimeout(() => {
        setSelectedSourceId(activeSource.id);
        setBackupResult(null);
        setBackupError('');
        setRestoreResult(null);
        setRestoreError('');
        setDownloadNotice('');
        setConfirmOpen(false);
      }, 0);
      prevOpenRef.current = true;
      return () => window.clearTimeout(t);
    }
    if (!open) prevOpenRef.current = false;
  }, [open, activeSource.id]);

  // Escape key closes confirm dialog first, then main dialog
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[data-combobox-menu]')) return;
      e.stopPropagation();
      if (confirmOpen) {
        if (!runningRestore) setConfirmOpen(false);
        return;
      }
      safeClose();
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, confirmOpen, runningRestore, safeClose]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await request<{ items?: HistoryRecord[] }>('backup_history', {
        connId: historyScope === 'current' ? selectedSource.id : '',
        limit: 100,
      });
      setHistory(Array.isArray(res?.items) ? res.items : []);
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  }, [historyScope, selectedSource.id]);

  // Load history whenever modal opens or scope/source changes
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => void loadHistory(), 0);
    return () => window.clearTimeout(t);
  }, [open, loadHistory]);

  // Load default backup dir & databases when selectedSource changes
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const initDb =
      selectedSource.database ||
      (selectedSource.kind === 'local' ? 'VCORE Local' : selectedSource.name);

    const t = window.setTimeout(() => {
      if (!alive) return;
      setBackupDb(initDb);
      setRestoreDb(initDb);
      setBackupPathDirty(false);
      setBackupPath('');
      setRestorePath('');
      setDataFile('');
      setLogFile('');
      setConfirmDbInput('');
      setPreview(null);
      setPreviewError('');
      setBackupResult(null);
      setBackupError('');
      setRestoreResult(null);
      setRestoreError('');
      setBrowseOpen(false);
      setBrowseData(null);
      setBrowseError('');
    }, 0);

    void request<{ path?: string; remoteHost?: boolean }>('backup_default_path', {
      source: selectedSource,
    })
      .then((res) => {
        if (!alive) return;
        setDefaultDir(res?.path || '');
        setRemoteHost(!!res?.remoteHost);
      })
      .catch(() => {
        if (!alive) return;
        setDefaultDir('');
        setRemoteHost(selectedSource.kind === 'sqlserver');
      });

    if (isServerEngine(selectedSource.kind)) {
      const t2 = window.setTimeout(() => {
        if (alive) setLoadingDbs(true);
      }, 0);
      void request<{ databases?: string[] }>('databases', { source: selectedSource })
        .then((res) => {
          if (!alive) return;
          const list = Array.isArray(res?.databases) ? res.databases : [];
          setDatabases(list);
          if (!selectedSource.database && list.length > 0) {
            setBackupDb(list[0]);
            setRestoreDb(list[0]);
          }
        })
        .catch(() => {
          if (alive) setDatabases(EMPTY_STRINGS);
        })
        .finally(() => {
          window.clearTimeout(t2);
          if (alive) setLoadingDbs(false);
        });
    } else {
      const t2 = window.setTimeout(() => {
        if (alive) {
          setDatabases(EMPTY_STRINGS);
          setLoadingDbs(false);
        }
      }, 0);
      return () => {
        alive = false;
        window.clearTimeout(t);
        window.clearTimeout(t2);
      };
    }

    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [open, selectedSource]);

  // Auto-generate backup filename whenever db / defaultDir / pgFormat changes (unless manually edited)
  const suggestedBackupPath = useMemo(() => {
    if (selectedSource.kind === 'local') return '';
    const dbBase = sanitizeFileBase(backupDb || selectedSource.name);
    const ext = defaultExtension(selectedSource, pgFormat);
    const fname = `${dbBase}_${timestampSlug()}${ext}`;
    return defaultDir ? `${defaultDir}${fname}` : fname;
  }, [selectedSource, backupDb, pgFormat, defaultDir]);

  const effectiveBackupPath = backupPathDirty ? backupPath : suggestedBackupPath;

  // Debounced restore preview
  useEffect(() => {
    if (!open || tab !== 'restore' || selectedSource.kind === 'local') return;
    const pathTrim = restorePath.trim();
    const dbTrim = restoreDb.trim();
    if (!pathTrim || (isServerEngine(selectedSource.kind) && !dbTrim)) {
      const t = window.setTimeout(() => {
        setPreview(null);
        setPreviewError('');
        setPreviewLoading(false);
      }, 0);
      return () => window.clearTimeout(t);
    }

    let alive = true;
    const timer = window.setTimeout(() => {
      setPreviewLoading(true);
      setPreviewError('');
      void request<RestorePreviewResult>('restore_preview', {
        source: selectedSource,
        database: dbTrim,
        filePath: pathTrim,
        dataFile: dataFile.trim() || undefined,
        logFile: logFile.trim() || undefined,
      })
        .then((res) => {
          if (!alive) return;
          setPreview(res);
          setPreviewError('');
        })
        .catch((e) => {
          if (!alive) return;
          setPreview(null);
          setPreviewError(errorText(e));
        })
        .finally(() => {
          if (alive) setPreviewLoading(false);
        });
    }, 350);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, tab, selectedSource, restoreDb, restorePath, dataFile, logFile]);

  const openBrowser = useCallback(
    async (startPath?: string) => {
      setBrowseOpen(true);
      setBrowseLoading(true);
      setBrowseError('');
      const targetDir = startPath !== undefined ? startPath : defaultDir;
      try {
        const res = await request<BrowseResult>('backup_browse', {
          source: selectedSource,
          path: targetDir,
        });
        setBrowseData(res);
      } catch (e) {
        setBrowseError(errorText(e));
      } finally {
        setBrowseLoading(false);
      }
    },
    [selectedSource, defaultDir],
  );

  const sortedFiles = useMemo(() => {
    const list = browseData?.files ? [...browseData.files] : [];
    const mul = sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (sortBy === 'date') {
        const ad = a.modifiedAt || '';
        const bd = b.modifiedAt || '';
        if (ad !== bd) return ad.localeCompare(bd) * mul;
      }
      return a.name.localeCompare(b.name) * mul;
    });
    return list;
  }, [browseData, sortBy, sortDir]);

  const toggleSort = useCallback((col: 'name' | 'date') => {
    setSortBy((prev) => {
      if (prev === col) {
        setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        return prev;
      }
      setSortDir(col === 'date' ? 'desc' : 'asc');
      return col;
    });
  }, []);

  const copyToClipboard = useCallback((value: string) => {
    if (!value) return;
    void navigator.clipboard?.writeText(value);
    setCopiedPath(value);
    window.setTimeout(() => setCopiedPath((p) => (p === value ? '' : p)), 1800);
  }, []);

  const handleDownloadFile = useCallback(
    async (filePath: string, sourceForDownload: Source) => {
      if (!filePath || downloadingPath) return;
      const suggestedName = fileBaseName(filePath);
      setDownloadingPath(filePath);
      setDownloadNotice('');
      let jobId: number | null = null;
      try {
        if (!isTauriDesktop()) {
          throw new Error('Downloading backup files requires the desktop app.');
        }
        const picked = await window.__TAURI_INTERNALS__!.invoke<{
          cancelled?: boolean;
          path?: string;
          dir?: string;
          name?: string;
        }>('prepare_download_path', {
          fileName: suggestedName,
          defaultDir: getDownloadDir() || undefined,
          ask: getAskDownloadLocation(),
        });
        if (!picked || picked.cancelled || !picked.path) {
          return;
        }
        jobId = addDownloadJob(picked.name || suggestedName);
        setDownloadTarget(jobId, {
          path: picked.path,
          dir: picked.dir || '',
          name: picked.name || suggestedName,
        });
        setDownloadStatus(jobId, 'downloading');

        const res = await request<{ path?: string; bytes?: number; transport?: string }>('backup_download', {
          source: sourceForDownload,
          filePath,
          targetPath: picked.path,
        });
        const finalPath = res?.path || picked.path;
        const bytes = res?.bytes || 0;
        finishDownloadJob(jobId, { received: bytes });
        setDownloadNotice(`Saved ${suggestedName} (${formatBytes(bytes)}) to ${finalPath}`);
        toast.success(`Backup saved to ${finalPath}`);
      } catch (e) {
        const msg = errorText(e);
        if (jobId !== null) failDownloadJob(jobId, msg);
        setDownloadNotice(`Download failed: ${msg}`);
        toast.error(msg);
      } finally {
        setDownloadingPath('');
      }
    },
    [downloadingPath],
  );

  const handleRunBackup = useCallback(async () => {
    setRunningBackup(true);
    setBackupError('');
    setBackupResult(null);
    setDownloadNotice('');
    try {
      const res = await request<BackupRunResult>('backup_run', {
        source: selectedSource,
        database: backupDb.trim(),
        filePath: selectedSource.kind === 'local' ? '' : effectiveBackupPath.trim(),
        compression: selectedSource.kind === 'sqlserver' ? mssqlCompression : undefined,
        verify: selectedSource.kind === 'sqlserver' ? mssqlVerify : undefined,
      });
      setBackupResult(res);
      toast.success(res.message || 'Backup completed.');
      void loadHistory();
    } catch (e) {
      setBackupError(errorText(e));
    } finally {
      setRunningBackup(false);
    }
  }, [selectedSource, backupDb, effectiveBackupPath, mssqlCompression, mssqlVerify, loadHistory]);

  const handleRunRestore = useCallback(async () => {
    setConfirmOpen(false);
    setRunningRestore(true);
    setRestoreError('');
    setRestoreResult(null);
    setDownloadNotice('');
    try {
      const res = await request<BackupRunResult>('restore_run', {
        source: selectedSource,
        database: restoreDb.trim(),
        filePath: restorePath.trim(),
        confirmDatabase: confirmDbInput.trim(),
        dataFile: selectedSource.kind === 'sqlserver' && dataFile.trim() ? dataFile.trim() : undefined,
        logFile: selectedSource.kind === 'sqlserver' && logFile.trim() ? logFile.trim() : undefined,
        closeConnections: selectedSource.kind === 'sqlserver' ? closeConnections : undefined,
      });
      setRestoreResult(res);
      setConfirmDbInput('');
      toast.success(res.message || 'Database restored.');
      void loadHistory();
      onRestored?.(selectedSource, restoreDb.trim());
    } catch (e) {
      setRestoreError(errorText(e));
    } finally {
      setRunningRestore(false);
    }
  }, [
    selectedSource,
    restoreDb,
    restorePath,
    confirmDbInput,
    dataFile,
    logFile,
    closeConnections,
    loadHistory,
    onRestored,
  ]);

  const connectionOptions = useMemo(
    () =>
      sources.map((s) => ({
        value: s.id,
        label: s.name,
        icon: <DbEngineIcon engine={s.engine} kind={s.kind} size={15} />,
        sublabel: s.engine,
        badge: s.env?.toUpperCase(),
      })),
    [sources],
  );

  const dbOptions = useMemo(() => {
    const set = new Set<string>(databases);
    if (selectedSource.database) set.add(selectedSource.database);
    if (backupDb) set.add(backupDb);
    return Array.from(set).map((d) => ({ value: d, label: d, icon: <Database size={12} /> }));
  }, [databases, selectedSource.database, backupDb]);

  const targetDbLabel =
    selectedSource.kind === 'local'
      ? 'VCORE Local'
      : isServerEngine(selectedSource.kind)
        ? restoreDb.trim()
        : selectedSource.name;

  const canStartBackup =
    !runningBackup &&
    (selectedSource.kind === 'local' ||
      (effectiveBackupPath.trim().length > 0 && (!isServerEngine(selectedSource.kind) || backupDb.trim().length > 0)));

  const fileReadOnlyBlocked =
    (selectedSource.kind === 'sqlite' || selectedSource.kind === 'access') && !selectedSource.writable;
  const canStartRestore =
    !runningRestore &&
    selectedSource.kind !== 'local' &&
    !fileReadOnlyBlocked &&
    restorePath.trim().length > 0 &&
    targetDbLabel.length > 0 &&
    confirmDbInput.trim() === targetDbLabel &&
    !previewError &&
    !previewLoading;

  if (!open) return null;

  return (
    <div className="db-veil" {...backdrop}>
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Backup & Restore"
        className="db-dialog db-wide db-bkp-dialog oc-surface-floating"
      >
        <div className="db-bar db-bkp-header">
          <HardDrive size={15} className="shrink-0" />
          <strong>Backup &amp; Restore</strong>
          <div className="db-bkp-tabs" role="tablist" aria-label="Backup manager views">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'backup'}
              className={'db-bkp-tab' + (tab === 'backup' ? ' db-bkp-tab-active' : '')}
              onClick={() => {
                setTab('backup');
                setBrowseOpen(false);
              }}
            >
              <HardDrive size={13} />
              Backup
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'restore'}
              className={'db-bkp-tab' + (tab === 'restore' ? ' db-bkp-tab-active' : '')}
              onClick={() => {
                setTab('restore');
                setBrowseOpen(false);
              }}
            >
              <RotateCcw size={13} />
              Restore
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'history'}
              className={'db-bkp-tab' + (tab === 'history' ? ' db-bkp-tab-active' : '')}
              onClick={() => {
                setTab('history');
                setBrowseOpen(false);
                void loadHistory();
              }}
            >
              <History size={13} />
              History
              {history.length > 0 && <span className="db-bkp-count">{history.length}</span>}
            </button>
          </div>
          <span className="grow" />
          <Action icon={X} title="Close dialog" click={safeClose} disabled={busy} />
        </div>

        <div className="db-body db-bkp-body">
          {downloadNotice && (
            <div className="db-bkp-banner db-bkp-banner-info" role="status">
              <Download size={14} className="shrink-0" />
              <span className="min-w-0 truncate" title={downloadNotice}>
                {downloadNotice}
              </span>
              <button
                type="button"
                className="db-bkp-icon-btn"
                aria-label="Dismiss notice"
                onClick={() => setDownloadNotice('')}
              >
                <X size={12} />
              </button>
            </div>
          )}

          {tab !== 'history' && (
            <div className="db-bkp-target-grid">
              <div className="db-field">
                <span>Connection</span>
                <Combobox
                  size="sm"
                  ariaLabel="Backup connection"
                  searchable={sources.length > 4}
                  value={selectedSource.id}
                  options={connectionOptions}
                  onChange={setSelectedSourceId}
                />
              </div>

              {isServerEngine(selectedSource.kind) ? (
                <div className="db-field">
                  <span>
                    {tab === 'backup' ? 'Database' : 'Target database'}
                    {loadingDbs && <small className="db-muted"> (loading...)</small>}
                  </span>
                  {tab === 'backup' ? (
                    dbOptions.length > 0 ? (
                      <Combobox
                        size="sm"
                        ariaLabel="Database to back up"
                        searchable={dbOptions.length > 5}
                        value={backupDb}
                        options={dbOptions}
                        onChange={(v) => {
                          setBackupDb(v);
                          setBackupPathDirty(false);
                        }}
                      />
                    ) : (
                      <input
                        className="border"
                        value={backupDb}
                        onChange={(e) => {
                          setBackupDb(e.target.value);
                          setBackupPathDirty(false);
                        }}
                        placeholder="Database name"
                      />
                    )
                  ) : (
                    <div className="db-row">
                      <input
                        className="border grow"
                        value={restoreDb}
                        onChange={(e) => {
                          setRestoreDb(e.target.value);
                          setDataFile('');
                          setLogFile('');
                        }}
                        placeholder="Existing or new database name"
                      />
                      {dbOptions.length > 0 && (
                        <Combobox
                          size="sm"
                          ariaLabel="Pick existing database"
                          className="w-36 shrink-0"
                          searchable={dbOptions.length > 5}
                          placeholder="Pick existing..."
                          value={databases.includes(restoreDb) ? restoreDb : ''}
                          options={dbOptions}
                          onChange={(v) => {
                            setRestoreDb(v);
                            setDataFile('');
                            setLogFile('');
                          }}
                        />
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="db-field">
                  <span>Database</span>
                  <div className="db-bkp-static-val" title={selectedSource.path || selectedSource.dsn || selectedSource.name}>
                    <DbEngineIcon engine={selectedSource.engine} kind={selectedSource.kind} size={14} />
                    <span className="truncate">
                      {selectedSource.kind === 'local'
                        ? 'VCORE Local (SQLite profile)'
                        : selectedSource.path || selectedSource.dsn || selectedSource.name}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ==================== BACKUP TAB ==================== */}
          {tab === 'backup' && (
            <div className="db-bkp-pane">
              <p className="db-bkp-note">{engineBackupNote(selectedSource.kind)}</p>

              {selectedSource.kind === 'postgres' && (
                <div className="db-field">
                  <span>Backup format</span>
                  <Combobox
                    size="sm"
                    ariaLabel="PostgreSQL backup format"
                    className="w-64"
                    value={pgFormat}
                    options={[
                      { value: 'sql', label: 'Plain SQL script (.sql)', sublabel: 'Portable, works without pg_dump' },
                      { value: 'custom', label: 'Custom archive (.dump)', sublabel: 'Compressed, requires pg_dump / pg_restore' },
                    ]}
                    onChange={(v) => {
                      setPgFormat(v as 'sql' | 'custom');
                      setBackupPathDirty(false);
                    }}
                  />
                </div>
              )}

              {selectedSource.kind !== 'local' && (
                <div className="db-field">
                  <span>
                    {remoteHost ? 'Server backup file path' : 'Backup file path'}
                  </span>
                  <div className="db-row">
                    <input
                      className="border grow db-mono-input"
                      value={effectiveBackupPath}
                      onChange={(e) => {
                        setBackupPath(e.target.value);
                        setBackupPathDirty(true);
                      }}
                      placeholder={
                        selectedSource.kind === 'sqlserver'
                          ? 'C:\\Backups\\mydb_20260101_1200.bak'
                          : 'Select or enter destination file path'
                      }
                    />
                    <Action
                      icon={FolderOpen}
                      label="Browse"
                      active={browseOpen}
                      click={() => {
                        if (browseOpen) setBrowseOpen(false);
                        else void openBrowser();
                      }}
                    />
                    {backupPathDirty && (
                      <Action
                        icon={RefreshCw}
                        title="Reset to auto-generated path"
                        click={() => setBackupPathDirty(false)}
                      />
                    )}
                  </div>
                </div>
              )}

              {selectedSource.kind === 'sqlserver' && (
                <div className="db-row db-bkp-checks">
                  <label className="db-check">
                    <input
                      type="checkbox"
                      checked={mssqlCompression}
                      onChange={(e) => setMssqlCompression(e.target.checked)}
                    />
                    Use backup compression (Standard / Enterprise editions)
                  </label>
                  <label className="db-check">
                    <input
                      type="checkbox"
                      checked={mssqlVerify}
                      onChange={(e) => setMssqlVerify(e.target.checked)}
                    />
                    Verify backup integrity after completion (RESTORE VERIFYONLY)
                  </label>
                </div>
              )}

              {browseOpen && selectedSource.kind !== 'local' && (
                <FileBrowserPanel
                  mode="backup"
                  remoteHost={remoteHost}
                  data={browseData}
                  loading={browseLoading}
                  error={browseError}
                  files={sortedFiles}
                  sortBy={sortBy}
                  sortDir={sortDir}
                  downloadingPath={downloadingPath}
                  onToggleSort={toggleSort}
                  onNavigate={(p) => void openBrowser(p)}
                  onRefresh={() => void openBrowser(browseData?.path ?? defaultDir)}
                  onUseFolder={(folder) => {
                    const base = fileBaseName(effectiveBackupPath) || `${sanitizeFileBase(backupDb || selectedSource.name)}_${timestampSlug()}${defaultExtension(selectedSource, pgFormat)}`;
                    const sep = folder.endsWith('\\') || folder.endsWith('/') ? '' : folder.includes('\\') ? '\\' : '/';
                    setBackupPath(`${folder}${sep}${base}`);
                    setBackupPathDirty(true);
                    setBrowseOpen(false);
                  }}
                  onSelectFile={(f) => {
                    setBackupPath(f.path);
                    setBackupPathDirty(true);
                    setBrowseOpen(false);
                  }}
                  onDownloadFile={(f) => void handleDownloadFile(f.path, selectedSource)}
                />
              )}

              <div className="db-row db-bkp-actions">
                <Action
                  icon={runningBackup ? Loader2 : HardDrive}
                  label={runningBackup ? 'Backing up...' : 'Start Backup'}
                  primary
                  disabled={!canStartBackup}
                  click={() => void handleRunBackup()}
                />
                <ElapsedClock running={runningBackup} />
              </div>

              {backupError && (
                <div className="db-bkp-banner db-bkp-banner-error" role="alert">
                  <XCircle size={15} className="shrink-0" />
                  <span>{backupError}</span>
                </div>
              )}

              {backupResult && (
                <div className="db-bkp-result-card">
                  <div className="db-row">
                    <CheckCircle2 size={16} className="db-bkp-ok-icon shrink-0" />
                    <strong>{backupResult.message || 'Backup completed'}</strong>
                    <span className="grow" />
                    <small className="db-muted">
                      {formatBytes(backupResult.sizeBytes)} · {formatDuration(backupResult.durationMs)}
                    </small>
                  </div>
                  <div className="db-bkp-path-row">
                    <code className="truncate" title={backupResult.filePath}>
                      {backupResult.filePath}
                    </code>
                    <Action
                      icon={copiedPath === backupResult.filePath ? Check : Copy}
                      label={copiedPath === backupResult.filePath ? 'Copied' : 'Copy path'}
                      click={() => copyToClipboard(backupResult.filePath)}
                    />
                    <Action
                      icon={downloadingPath === backupResult.filePath ? Loader2 : Download}
                      label={downloadingPath === backupResult.filePath ? 'Downloading...' : 'Download'}
                      primary
                      disabled={!!downloadingPath}
                      click={() => void handleDownloadFile(backupResult.filePath, selectedSource)}
                    />
                    {selectedSource.kind === 'local' ? (
                      <Action
                        icon={RotateCcw}
                        label="Restore copy"
                        click={() => onRestoreLocalCopy(fileBaseName(backupResult.filePath))}
                      />
                    ) : (
                      <Action
                        icon={RotateCcw}
                        label="Use for Restore"
                        click={() => {
                          setRestoreDb(backupDb);
                          setRestorePath(backupResult.filePath);
                          setTab('restore');
                        }}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ==================== RESTORE TAB ==================== */}
          {tab === 'restore' && (
            <div className="db-bkp-pane">
              {selectedSource.kind === 'local' ? (
                <>
                  <div className="db-bkp-banner db-bkp-banner-warn">
                    <AlertTriangle size={15} className="shrink-0" />
                    <div>
                      <strong>VCORE Local is the live running app database.</strong>
                      <div>
                        It cannot be overwritten in-place. Pick any snapshot below (or from History) to open it as a
                        separate editable SQLite copy, or download the file to store externally.
                      </div>
                    </div>
                  </div>
                  <div className="db-row">
                    <Action
                      icon={FolderOpen}
                      label={browseOpen ? 'Hide snapshots folder' : 'Browse local snapshots'}
                      active={browseOpen}
                      click={() => {
                        if (browseOpen) setBrowseOpen(false);
                        else void openBrowser();
                      }}
                    />
                  </div>
                  {browseOpen && (
                    <FileBrowserPanel
                      mode="restore"
                      remoteHost={false}
                      data={browseData}
                      loading={browseLoading}
                      error={browseError}
                      files={sortedFiles}
                      sortBy={sortBy}
                      sortDir={sortDir}
                      downloadingPath={downloadingPath}
                      onToggleSort={toggleSort}
                      onNavigate={(p) => void openBrowser(p)}
                      onRefresh={() => void openBrowser(browseData?.path ?? defaultDir)}
                      onSelectFile={(f) => onRestoreLocalCopy(f.name)}
                      onDownloadFile={(f) => void handleDownloadFile(f.path, selectedSource)}
                    />
                  )}
                </>
              ) : (
                <>
                  <div className="db-bkp-banner db-bkp-banner-danger">
                    <AlertTriangle size={15} className="shrink-0" />
                    <div>
                      <strong>Destructive action: restoring overwrites the target database.</strong>
                      <div>
                        {selectedSource.kind === 'sqlite'
                          ? 'PRAGMA integrity_check runs first, and a pre-restore safety copy is saved automatically next to the target .db file.'
                          : selectedSource.kind === 'access'
                            ? 'The Jet/ACE file header is verified first, and a pre-restore safety copy is saved automatically next to the target Access file.'
                            : 'Make sure you have a fresh backup before proceeding.'}
                      </div>
                    </div>
                  </div>

                  {fileReadOnlyBlocked && (
                    <div className="db-bkp-banner db-bkp-banner-warn">
                      <AlertTriangle size={15} className="shrink-0" />
                      <span>
                        This {selectedSource.engine} connection is currently read-only. Enable writes in Connection
                        Settings before restoring into it.
                      </span>
                    </div>
                  )}

                  <div className="db-field">
                    <span>{remoteHost ? 'Server backup file path' : 'Backup file path'}</span>
                    <div className="db-row">
                      <input
                        className="border grow db-mono-input"
                        value={restorePath}
                        onChange={(e) => setRestorePath(e.target.value)}
                        placeholder={
                          selectedSource.kind === 'sqlserver'
                            ? 'C:\\Backups\\mydb.bak'
                            : 'Select or enter backup file path to restore'
                        }
                      />
                      <Action
                        icon={FolderOpen}
                        label="Browse"
                        active={browseOpen}
                        click={() => {
                          if (browseOpen) setBrowseOpen(false);
                          else void openBrowser();
                        }}
                      />
                      {restorePath.trim() && (
                        <Action
                          icon={downloadingPath === restorePath.trim() ? Loader2 : Download}
                          title="Download this backup file"
                          disabled={!!downloadingPath}
                          click={() => void handleDownloadFile(restorePath.trim(), selectedSource)}
                        />
                      )}
                    </div>
                  </div>

                  {browseOpen && (
                    <FileBrowserPanel
                      mode="restore"
                      remoteHost={remoteHost}
                      data={browseData}
                      loading={browseLoading}
                      error={browseError}
                      files={sortedFiles}
                      sortBy={sortBy}
                      sortDir={sortDir}
                      downloadingPath={downloadingPath}
                      onToggleSort={toggleSort}
                      onNavigate={(p) => void openBrowser(p)}
                      onRefresh={() => void openBrowser(browseData?.path ?? defaultDir)}
                      onSelectFile={(f) => {
                        setRestorePath(f.path);
                        setBrowseOpen(false);
                      }}
                      onDownloadFile={(f) => void handleDownloadFile(f.path, selectedSource)}
                    />
                  )}

                  {selectedSource.kind === 'sqlserver' && (
                    <>
                      <div className="db-bkp-target-grid">
                        <label className="db-field">
                          <span>Data file (.mdf) override</span>
                          <input
                            className="border db-mono-input"
                            value={dataFile}
                            onChange={(e) => setDataFile(e.target.value)}
                            placeholder={preview?.defaultDataFile || 'Auto-detected from target database / SQL Server'}
                          />
                        </label>
                        <label className="db-field">
                          <span>Log file (.ldf) override</span>
                          <input
                            className="border db-mono-input"
                            value={logFile}
                            onChange={(e) => setLogFile(e.target.value)}
                            placeholder={preview?.defaultLogFile || 'Auto-detected from target database / SQL Server'}
                          />
                        </label>
                      </div>
                      <div className="db-row">
                        <label className="db-check">
                          <input
                            type="checkbox"
                            checked={closeConnections}
                            onChange={(e) => setCloseConnections(e.target.checked)}
                          />
                          Close existing connections before restore (SET SINGLE_USER WITH ROLLBACK IMMEDIATE)
                        </label>
                        {(dataFile || logFile) && (
                          <Action
                            icon={RefreshCw}
                            label="Reset paths"
                            click={() => {
                              setDataFile('');
                              setLogFile('');
                            }}
                          />
                        )}
                      </div>
                    </>
                  )}

                  {/* Restore Plan Preview */}
                  {previewLoading && (
                    <div className="db-bkp-preview-box db-muted">
                      <Loader2 size={13} className="animate-spin inline mr-1.5" />
                      Inspecting backup file...
                    </div>
                  )}

                  {previewError && (
                    <div className="db-bkp-banner db-bkp-banner-error" role="alert">
                      <XCircle size={15} className="shrink-0" />
                      <span>{previewError}</span>
                    </div>
                  )}

                  {preview && !previewLoading && !previewError && (
                    <div className="db-bkp-preview-box">
                      {preview.kind === 'sqlserver' && preview.files.length > 0 ? (
                        <>
                          <div className="db-row db-bkp-preview-head">
                            <strong>Files this restore will write</strong>
                            <span className="grow" />
                            <small className="db-muted">{preview.files.length} logical file(s)</small>
                          </div>
                          <div className="db-bkp-plan-list">
                            {preview.files.map((f) => (
                              <div key={f.logicalName + ':' + f.targetPath} className="db-bkp-plan-row">
                                <span className={'db-bkp-pill db-bkp-pill-' + f.kind.toLowerCase()}>{f.kind}</span>
                                <span className="db-bkp-plan-logical" title={f.logicalName}>
                                  {f.logicalName}
                                </span>
                                <span className={'db-bkp-src-pill db-bkp-src-' + f.source}>
                                  {f.source === 'existing' ? 'kept' : f.source === 'user' ? 'edited' : 'new'}
                                </span>
                                <code className="truncate" title={f.targetPath}>
                                  {f.targetPath}
                                </code>
                              </div>
                            ))}
                          </div>
                        </>
                      ) : (
                        <div className="db-row">
                          <FileArchive size={14} className="shrink-0" />
                          <strong>{formatBadgeLabel(preview.format)}</strong>
                          <span className="db-muted">· {formatBytes(preview.sizeBytes)}</span>
                          <span className="grow" />
                          <code className="truncate" title={preview.filePath}>
                            {fileBaseName(preview.filePath)}
                          </code>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="db-field">
                    <span>
                      Type <code>{targetDbLabel || 'database name'}</code> to confirm restore
                    </span>
                    <input
                      className="border"
                      value={confirmDbInput}
                      onChange={(e) => setConfirmDbInput(e.target.value)}
                      placeholder={targetDbLabel}
                    />
                  </div>

                  <div className="db-row db-bkp-actions">
                    <Action
                      icon={runningRestore ? Loader2 : RotateCcw}
                      label={runningRestore ? 'Restoring...' : 'Restore Database'}
                      danger
                      disabled={!canStartRestore}
                      click={() => setConfirmOpen(true)}
                    />
                    <ElapsedClock running={runningRestore} />
                  </div>

                  {restoreError && (
                    <div className="db-bkp-banner db-bkp-banner-error" role="alert">
                      <XCircle size={15} className="shrink-0" />
                      <span>{restoreError}</span>
                    </div>
                  )}

                  {restoreResult && (
                    <div className="db-bkp-result-card">
                      <div className="db-row">
                        <CheckCircle2 size={16} className="db-bkp-ok-icon shrink-0" />
                        <strong>{restoreResult.message || 'Database restored'}</strong>
                        <span className="grow" />
                        <small className="db-muted">{formatDuration(restoreResult.durationMs)}</small>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ==================== HISTORY TAB ==================== */}
          {tab === 'history' && (
            <div className="db-bkp-pane">
              <div className="db-row">
                <Combobox
                  size="sm"
                  ariaLabel="History filter"
                  className="w-48"
                  value={historyScope}
                  options={[
                    { value: 'all', label: 'All connections' },
                    { value: 'current', label: `Only ${selectedSource.name}` },
                  ]}
                  onChange={(v) => setHistoryScope(v as 'all' | 'current')}
                />
                <span className="grow" />
                <Action
                  icon={RefreshCw}
                  label="Refresh"
                  disabled={historyLoading}
                  click={() => void loadHistory()}
                />
              </div>

              {historyLoading ? (
                <div className="db-bkp-empty">
                  <Loader2 size={16} className="animate-spin" /> Loading backup history...
                </div>
              ) : history.length === 0 ? (
                <div className="db-bkp-empty">
                  No backups or restores recorded yet. Create a backup from the Backup tab to see it here.
                </div>
              ) : (
                <div className="db-bkp-history-list">
                  {history.map((item) => {
                    const matchedSource =
                      sources.find((s) => s.id === item.connId) ||
                      (item.kind === 'local' ? sources.find((s) => s.kind === 'local') : undefined) ||
                      selectedSource;
                    const isDownloading = downloadingPath === item.filePath;
                    return (
                      <div key={item.id} className="db-bkp-history-row">
                        <div className="db-bkp-history-top">
                          <span className={'db-bkp-op-pill db-bkp-op-' + item.operation.toLowerCase()}>
                            {item.operation}
                          </span>
                          <span className={'db-bkp-st-pill db-bkp-st-' + item.status.toLowerCase()}>
                            {item.status === 'SUCCESS' ? <CheckCircle2 size={11} /> : <XCircle size={11} />}
                            {item.status}
                          </span>
                          <DbEngineIcon engine={item.engine} kind={item.kind as Source['kind']} size={13} />
                          <strong>{item.databaseName}</strong>
                          <small className="db-muted">({item.connName})</small>
                          <span className="grow" />
                          <small className="db-muted">
                            {formatBytes(item.sizeBytes)} · {formatDuration(item.durationMs)} ·{' '}
                            <Clock size={10} className="inline" /> {formatTimestamp(item.startedAt)}
                          </small>
                        </div>

                        <div className="db-bkp-history-bottom">
                          <code className="truncate" title={item.filePath}>
                            {item.filePath}
                          </code>
                          <Action
                            icon={copiedPath === item.filePath ? Check : Copy}
                            title="Copy file path"
                            click={() => copyToClipboard(item.filePath)}
                          />
                          {item.status === 'SUCCESS' && item.filePath && (
                            <Action
                              icon={isDownloading ? Loader2 : Download}
                              label={isDownloading ? 'Saving...' : 'Download'}
                              disabled={!!downloadingPath}
                              click={() => void handleDownloadFile(item.filePath, matchedSource)}
                            />
                          )}
                          {item.status === 'SUCCESS' && item.filePath && (
                            item.kind === 'local' ? (
                              <Action
                                icon={RotateCcw}
                                label="Restore copy"
                                click={() => onRestoreLocalCopy(fileBaseName(item.filePath))}
                              />
                            ) : (
                              <Action
                                icon={RotateCcw}
                                label="Restore"
                                click={() => {
                                  if (sources.some((s) => s.id === item.connId)) {
                                    setSelectedSourceId(item.connId);
                                  }
                                  setTab('restore');
                                  window.setTimeout(() => {
                                    setRestoreDb(item.databaseName);
                                    setRestorePath(item.filePath);
                                  }, 20);
                                }}
                              />
                            )
                          )}
                        </div>
                        {item.message && (
                          <div className={'db-bkp-history-msg' + (item.status === 'FAILED' ? ' db-bkp-msg-err' : '')}>
                            {item.message}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {confirmOpen && (
        <div className="db-veil db-bkp-confirm-veil" {...confirmBackdrop}>
          <section
            role="alertdialog"
            aria-modal="true"
            aria-label="Confirm database restore"
            className="db-dialog oc-surface-floating"
          >
            <div className="db-bar">
              <AlertTriangle size={15} className="text-red-500 shrink-0" />
              <strong>Confirm Restore</strong>
              <span className="grow" />
              <Action icon={X} title="Cancel" click={() => setConfirmOpen(false)} />
            </div>
            <div className="db-body">
              <p>
                You are about to overwrite <strong>{targetDbLabel}</strong> on <strong>{selectedSource.name}</strong>{' '}
                ({selectedSource.engine}) using:
              </p>
              <code className="db-bkp-confirm-code">{restorePath.trim()}</code>
              {preview && preview.files.length > 0 && (
                <div className="db-bkp-plan-list">
                  {preview.files.map((f) => (
                    <div key={f.logicalName + ':' + f.targetPath} className="db-bkp-plan-row">
                      <span className={'db-bkp-pill db-bkp-pill-' + f.kind.toLowerCase()}>{f.kind}</span>
                      <code className="truncate" title={f.targetPath}>
                        {f.targetPath}
                      </code>
                    </div>
                  ))}
                </div>
              )}
              <div className="db-row">
                <span className="grow" />
                <Action label="Cancel" click={() => setConfirmOpen(false)} />
                <Action
                  icon={RotateCcw}
                  label="Yes, Restore Now"
                  danger
                  click={() => void handleRunRestore()}
                />
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
});

const FileBrowserPanel = memo(function FileBrowserPanel({
  mode,
  remoteHost,
  data,
  loading,
  error,
  files,
  sortBy,
  sortDir,
  downloadingPath,
  onToggleSort,
  onNavigate,
  onRefresh,
  onUseFolder,
  onSelectFile,
  onDownloadFile,
}: {
  mode: 'backup' | 'restore';
  remoteHost: boolean;
  data: BrowseResult | null;
  loading: boolean;
  error: string;
  files: BrowseEntry[];
  sortBy: 'name' | 'date';
  sortDir: 'asc' | 'desc';
  downloadingPath: string;
  onToggleSort: (col: 'name' | 'date') => void;
  onNavigate: (path: string) => void;
  onRefresh: () => void;
  onUseFolder?: (folder: string) => void;
  onSelectFile: (entry: BrowseEntry) => void;
  onDownloadFile: (entry: BrowseEntry) => void;
}) {
  const SortIcon = sortDir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <div className="db-bkp-browser">
      <div className="db-bar db-bkp-browser-bar">
        <span className="db-bkp-browser-label">
          {remoteHost ? 'SQL Server host' : 'Local filesystem'}
        </span>
        <code className="truncate grow" title={data?.path || 'Drives'}>
          {data?.path || 'Drives'}
        </code>
        {data && data.parent !== null && (
          <Action label="Up" click={() => onNavigate(data.parent || '')} disabled={loading} />
        )}
        <Action icon={RefreshCw} title="Refresh folder" click={onRefresh} disabled={loading} />
        {mode === 'backup' && data?.path && onUseFolder && (
          <Action label="Use this folder" primary click={() => onUseFolder(data.path)} />
        )}
      </div>

      {error && (
        <div className="db-bkp-banner db-bkp-banner-error" role="alert">
          <XCircle size={14} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="db-bkp-empty">
          <Loader2 size={14} className="animate-spin" /> Listing directory...
        </div>
      ) : (
        <div className="db-bkp-browser-list">
          <div className="db-bkp-browser-head">
            <button type="button" className="db-bkp-sort-btn grow" onClick={() => onToggleSort('name')}>
              Name {sortBy === 'name' && <SortIcon size={11} />}
            </button>
            <button type="button" className="db-bkp-sort-btn db-bkp-col-date" onClick={() => onToggleSort('date')}>
              Date modified {sortBy === 'date' && <SortIcon size={11} />}
            </button>
            <span className="db-bkp-col-size">Size</span>
            <span className="db-bkp-col-dl" />
          </div>

          {(data?.directories || []).map((d) => (
            <button
              key={'d:' + d.path}
              type="button"
              className="db-bkp-browser-item"
              onClick={() => onNavigate(d.path)}
            >
              <Folder size={13} className="shrink-0 db-bkp-folder-icon" />
              <span className="truncate grow">{d.name}</span>
              <span className="db-bkp-col-date db-muted">Folder</span>
              <span className="db-bkp-col-size" />
              <span className="db-bkp-col-dl" />
            </button>
          ))}

          {files.map((f) => {
            const busyDl = downloadingPath === f.path;
            return (
              <div key={'f:' + f.path} className="db-bkp-browser-item db-bkp-browser-file">
                <button
                  type="button"
                  className="db-bkp-file-pick grow"
                  onClick={() => onSelectFile(f)}
                  title={f.path}
                >
                  <FileArchive size={13} className="shrink-0 db-muted" />
                  <span className="truncate grow">{f.name}</span>
                  <span className="db-bkp-col-date db-muted">{f.modifiedAt || '-'}</span>
                  <span className="db-bkp-col-size db-muted">{formatBytes(f.sizeBytes)}</span>
                </button>
                <button
                  type="button"
                  className="db-bkp-icon-btn db-bkp-col-dl"
                  title="Download this backup file"
                  aria-label={`Download ${f.name}`}
                  disabled={!!downloadingPath}
                  onClick={() => onDownloadFile(f)}
                >
                  {busyDl ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                </button>
              </div>
            );
          })}

          {!data?.directories?.length && !files.length && !error && (
            <div className="db-bkp-empty">No folders or backup files found here.</div>
          )}
        </div>
      )}
    </div>
  );
});
