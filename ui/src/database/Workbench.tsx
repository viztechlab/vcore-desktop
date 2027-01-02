import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  type Ref,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent,
} from 'react';
import { sql as sqlLanguage, SQLite, MySQL, PostgreSQL, MSSQL, StandardSQL } from '@codemirror/lang-sql';
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { diffLines } from 'diff';
import {
  Activity,
  Bookmark,
  Braces,
  Check,
  Code2,
  Copy,
  Database,
  FileCode2,
  FolderOpen,
  GitCommitHorizontal,
  GitCompareArrows,
  KeyRound,
  Link2,
  ListFilter,
  ListTree,
  Maximize2,
  Network,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Table2,
  Trash2,
  Undo2,
  Waypoints,
  WrapText,
  X,
  Zap,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CollapsibleWidth } from '../components/ui/CollapsibleWidth';
import { sortedCopy } from '../lib/array-order';
import { useKeyedState } from '../lib/use-keyed-state';
import { useCommittedRef } from '../lib/use-committed-ref';
import type { ThreadDto } from '../lib/api';
import { Action, Dialog, Field } from './Controls';
import { DbEngineIcon } from './DbIcons';
import { ExplorerSidebar } from './ExplorerSidebar';
import { SqlEditorPane } from './SqlEditorPane';
import { AiAssistantSidebar } from './AiAssistantSidebar';
import { ActivityMonitor } from './ActivityMonitor';
import { GridView } from './GridView';
import { DashboardPanel } from './Charts';
import { ErDiagram } from './ErDiagram';
import { Compare, ExportData, ImportData, TableBuilder } from './Tools';
import {
  browse,
  catalog,
  eqPredicate,
  errorText,
  historyAdd,
  historyClear,
  historyList,
  initialSql,
  isFile,
  languages,
  objectKey,
  read,
  readPageSize,
  request,
  routineStub,
  stateGet,
  statePut,
  uuid,
  write,
  type AggKind,
  type Cell,
  type ChartKind,
  type DashboardCard,
  type DbObject,
  type Draft,
  type FilterRule,
  type Grid,
  type HistoryItem,
  type Output,
  type Source,
  type StudioChat,
} from './model';
import {
  fuzzyScore,
  inferEditableObject,
  newObjectTemplate,
  scriptObjectSql,
  type NewObjectKind,
  type ScriptAction,
} from './sql-utils';

type Tab = Draft & {
  out?: Output;
  error?: string;
  last?: string;
  prior?: string;
  plan?: boolean;
};

type Run = {
  sql: string;
  tab: Tab;
  plan?: boolean;
  refresh?: boolean;
  singleRow?: boolean;
  params?: Cell[];
};

type Props = {
  source: Source;
  storage: string;
  sources: Source[];
  actions: Ref<(name: string) => void>;
  left: boolean;
  ai: boolean;
  leftWidth: number;
  rightWidth: number;
  setAI: (v: boolean) => void;
  chat?: StudioChat;
  onResize?: (cssVar: '--db-left' | '--db-right' | '--db-editor', px: number) => void;
  onSwitchSource: (id: string) => void;
};

const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.keyword, color: 'var(--accent)', fontWeight: '650' },
    { tag: [tags.string, tags.number], color: 'var(--success)' },
    { tag: tags.comment, color: 'var(--text-muted)', fontStyle: 'italic' },
    { tag: tags.operator, color: 'var(--warning)' },
  ]),
);

const RunningTimer = memo(function RunningTimer() {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const started = performance.now();
    const id = window.setInterval(() => setMs(performance.now() - started), 100);
    return () => window.clearInterval(id);
  }, []);
  return <span className="db-run-timer">{(ms / 1000).toFixed(1)}s</span>;
});

function parseErrorLine(err: string): number | null {
  const m =
    err.match(/\bLine\s+(\d+)\b/i) ||
    err.match(/\bLINE\s+(\d+):/i) ||
    err.match(/\bat line\s+(\d+)\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function sqlSnippets(kind: Source['kind']): { label: string; desc: string; sql: string }[] {
  const limitTop = kind === 'sqlserver' || kind === 'access' ? 'SELECT TOP 100 *' : 'SELECT *';
  const limitTail = kind === 'sqlserver' || kind === 'access' ? '' : '\nLIMIT 100';
  return [
    {
      label: 'CTE (WITH)',
      desc: 'Common Table Expression query',
      sql: `WITH summary AS (\n  SELECT col1, COUNT(*) AS total\n  FROM table_name\n  GROUP BY col1\n)\n${limitTop}\nFROM summary\nORDER BY total DESC${limitTail};`,
    },
    {
      label: 'Window function',
      desc: 'ROW_NUMBER() partitioned ranking',
      sql: `SELECT *,\n  ROW_NUMBER() OVER (PARTITION BY group_col ORDER BY created_at DESC) AS rn\nFROM table_name;`,
    },
    {
      label: 'Group & Having',
      desc: 'Find duplicates or grouped aggregates',
      sql: `SELECT key_col, COUNT(*) AS cnt\nFROM table_name\nGROUP BY key_col\nHAVING COUNT(*) > 1\nORDER BY cnt DESC;`,
    },
    {
      label: 'Upsert / Merge',
      desc: 'Insert or update existing row',
      sql:
        kind === 'sqlserver'
          ? `MERGE INTO target_table AS t\nUSING (SELECT 1 AS id, 'value' AS name) AS s\n  ON t.id = s.id\nWHEN MATCHED THEN UPDATE SET t.name = s.name\nWHEN NOT MATCHED THEN INSERT (id, name) VALUES (s.id, s.name);`
          : kind === 'mysql'
            ? `INSERT INTO table_name (id, name)\nVALUES (1, 'value')\nON DUPLICATE KEY UPDATE name = VALUES(name);`
            : `INSERT INTO table_name (id, name)\nVALUES (1, 'value')\nON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;`,
    },
    {
      label: 'Transaction block',
      desc: 'Atomic BEGIN / COMMIT template',
      sql:
        kind === 'sqlserver'
          ? `BEGIN TRANSACTION;\n-- Your statements here\nCOMMIT TRANSACTION;`
          : `BEGIN;\n-- Your statements here\nCOMMIT;`,
    },
  ];
}

function fresh(source: Source): Tab {
  return {
    id: uuid(),
    name: source.kind === 'local' ? 'Thread activity' : 'Query 1',
    sql: source.kind === 'local' ? initialSql : '',
  };
}

function drag(
  e: PointerEvent,
  axis: 'x' | 'y',
  key: '--db-left' | '--db-right' | '--db-editor',
  min: number,
  max: number,
  dir = 1,
  onCommit?: (cssVar: '--db-left' | '--db-right' | '--db-editor', px: number) => void,
  targets?: Array<HTMLElement | null>,
) {
  const bar = e.currentTarget as HTMLElement;
  const box = bar.parentElement!;
  const size = axis === 'x' ? box.offsetWidth : box.offsetHeight;
  const start = axis === 'x' ? e.clientX : e.clientY;
  const root = box.closest<HTMLElement>('.db-studio')!;
  let latest = size;
  let rafId: number | null = null;
  let pendingCoord = start;

  bar.classList.add('db-dragging');
  document.body.classList.add('db-resizing');
  bar.setPointerCapture(e.pointerId);

  const flush = () => {
    rafId = null;
    latest = Math.round(Math.max(min, Math.min(max, size + dir * (pendingCoord - start))));
    if (targets && targets.length > 0) {
      const prop = axis === 'x' ? 'width' : 'height';
      for (const el of targets) {
        if (el) el.style[prop] = latest + 'px';
      }
    } else {
      root.style.setProperty(key, latest + 'px');
    }
  };

  const move = (p: globalThis.PointerEvent) => {
    pendingCoord = axis === 'x' ? p.clientX : p.clientY;
    if (rafId === null) rafId = requestAnimationFrame(flush);
  };

  bar.addEventListener('pointermove', move);
  bar.addEventListener(
    'lostpointercapture',
    () => {
      bar.removeEventListener('pointermove', move);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        flush();
      }
      bar.classList.remove('db-dragging');
      document.body.classList.remove('db-resizing');
      root.style.setProperty(key, latest + 'px');
      onCommit?.(key, latest);
    },
    { once: true },
  );
}

function isMutatingSql(sql: string): boolean {
  const cleaned = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
  return /\b(insert|update|delete|drop|truncate|alter|merge|create|exec|execute|grant|revoke)\b/i.test(
    cleaned,
  );
}

function normalizeOutput(raw: Output): Output {
  const rawResults: unknown = raw?.results;
  const list = Array.isArray(rawResults)
    ? rawResults
    : rawResults && typeof rawResults === 'object'
      ? [rawResults]
      : [];
  const results = list.map((item) => {
    const g = (item && typeof item === 'object' ? item : {}) as Partial<Output['results'][number]>;
    const cols = Array.isArray(g.columns) ? g.columns : g.columns ? [String(g.columns)] : [];
    const rawRows: unknown = g.rows;
    const rowsList = Array.isArray(rawRows) ? rawRows : rawRows ? [rawRows] : [];
    const rows = rowsList.map((r) => (Array.isArray(r) ? r : [r as Cell]));
    return {
      columns: cols,
      rows,
      affected: typeof g.affected === 'number' ? g.affected : 0,
      truncated: Boolean(g.truncated),
    };
  });
  return {
    ms: typeof raw?.ms === 'number' ? raw.ms : 0,
    results,
    ...(raw?.inTransaction !== undefined ? { inTransaction: raw.inTransaction } : {}),
  };
}

export const Workbench = memo(function Workbench({
  source,
  storage,
  sources,
  actions,
  left,
  ai,
  leftWidth,
  rightWidth,
  setAI,
  chat,
  onResize,
  onSwitchSource,
}: Props) {
  const leftWrapRef = useRef<HTMLDivElement>(null);
  const leftInnerRef = useRef<HTMLDivElement>(null);
  const rightWrapRef = useRef<HTMLDivElement>(null);
  const rightInnerRef = useRef<HTMLDivElement>(null);
  const [tabs, setTabs] = useState<Tab[]>(() => {
    const saved = read<Draft[]>(storage + '.tabs', []);
    return saved.length ? saved : [fresh(source)];
  });
  const [activeId, activate] = useState(() => read(storage + '.active', tabs[0].id));
  const tab = tabs.find((x) => x.id === activeId) || tabs[0];

  const [objects, setObjects] = useState<DbObject[]>([]);
  const [pins, setPins] = useState<string[]>(() => read<string[]>(storage + '.pins', []));
  const [loading, load] = useState(true);
  const [status, note] = useState('');
  const [modal, show] = useState('');
  const [title, rename] = useState('');
  const [inspectObj, setInspectObj] = useState<DbObject | null>(null);
  const [alterTarget, setAlterTarget] = useState<DbObject | undefined>(undefined);
  const [saved, save] = useState<Draft[]>(() => read(storage + '.saved', []));
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historySearch, setHistorySearch] = useState('');
  const [busy, running] = useState('');
  const [pageSize, setPageSize] = useState<number>(() => readPageSize());
  const [wordWrap, setWordWrap] = useState<boolean>(() => {
    try {
      return localStorage.getItem('vcore.db.wordWrap') !== 'false';
    } catch {
      return true;
    }
  });
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const snippetsRef = useRef<HTMLDivElement | null>(null);
  const [pinnedByTab, setPinnedByTab] = useState<Record<string, { label: string; grid: Grid }>>({});
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editTabName, setEditTabName] = useState('');
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [tabCtx, setTabCtx] = useState<{ x: number; y: number; tab: Tab } | null>(null);
  const tabCtxRef = useRef<HTMLDivElement | null>(null);
  const [defTab, setDefTab] = useState<'columns' | 'keys' | 'triggers' | 'ddl'>('columns');
  const [defColSearch, setDefColSearch] = useState('');
  const [grid, exportGrid] = useState<Grid>();
  const [context, choose] = useState<string[]>([]);
  const [contextSearch, setContextSearch] = useState('');
  const [focus, maximize] = useState(false);
  const [suggestion, suggest] = useState('');
  const [reviewChanges, setReviewChanges] = useState<boolean>(() => {
    try {
      const savedPref = localStorage.getItem('vcore.database.reviewChanges');
      return savedPref === null ? true : savedPref === 'true';
    } catch {
      return true;
    }
  });
  const [aiEdits, setAiEdits] = useState<
    Record<string, { before: string; after: string; created?: boolean }>
  >({});

  // Manual transaction state (for writable SQLite copies/files, PostgreSQL, MySQL)
  const [txId, setTxId] = useState('');
  const canManualTx =
    (source.kind === 'sqlite' && !!source.writable) ||
    source.kind === 'postgres' ||
    source.kind === 'mysql';

  // Quick Search (Ctrl+P / Ctrl+K)
  const [qsQuery, setQsQuery] = useState('');
  const [qsIdx, setQsIdx] = useState(0);

  // Persistent BI Dashboard cards
  const [dashCards, setDashCards] = useState<DashboardCard[]>(() => read(storage + '.dash', []));
  const [dashGrids, setDashGrids] = useState<Record<string, Grid | undefined>>({});
  const [dashLoading, setDashLoading] = useState(false);

  const task = useRef('');
  const schemaSeq = useRef(0);
  const editor = useRef<EditorView | null>(null);
  const hydratedRef = useRef(false);

  const reviewRef = useCommittedRef(reviewChanges);
  const tabsRef = useCommittedRef(tabs);
  const tabRef = useCommittedRef(tab);
  const objectsRef = useCommittedRef(objects);
  const sourceRef = useCommittedRef(source);
  const txIdRef = useCommittedRef(txId);
  const chatRef = useCommittedRef(chat);
  const contextRef = useCommittedRef(context);
  const aiEditsRef = useCommittedRef(aiEdits);
  const onResizeRef = useCommittedRef(onResize);
  const pageSizeRef = useCommittedRef(pageSize);

  const activeObject = useMemo(
    () => (tab.table ? objects.find((o) => objectKey(o) === tab.table) : undefined),
    [objects, tab.table],
  );
  const inferredObject = useMemo(
    () => (!tab.out || activeObject ? undefined : inferEditableObject(tab.last || '', objects)),
    [tab.out, activeObject, tab.last, objects],
  );
  const activeAiEdit = aiEdits[tab.id];
  const tables = useMemo(() => objects.filter((o) => o.type === 'table'), [objects]);

  const extensions = useMemo(() => {
    const sqlSchema: Record<string, string[] | Record<string, string[]>> = {};
    for (const o of objects) {
      if (o.type !== 'table' && o.type !== 'view') continue;
      const cols = o.cols.map((c) => c.name);
      if (o.schema) {
        const existing = sqlSchema[o.schema];
        const bucket =
          existing && !Array.isArray(existing) ? existing : (sqlSchema[o.schema] = {});
        bucket[o.name] = cols;
        if (!(o.name in sqlSchema)) sqlSchema[o.name] = cols;
      } else {
        sqlSchema[o.name] = cols;
      }
    }
    const defaultSchema =
      source.kind === 'sqlserver'
        ? 'dbo'
        : source.kind === 'postgres'
          ? 'public'
          : source.kind === 'mysql'
            ? source.database || undefined
            : undefined;
    const list = [
      ...(wordWrap ? [EditorView.lineWrapping] : []),
      highlight,
      sqlLanguage({
        dialect: {
          local: SQLite,
          sqlite: SQLite,
          access: MSSQL,
          postgres: PostgreSQL,
          mysql: MySQL,
          sqlserver: MSSQL,
          odbc: StandardSQL,
        }[source.kind],
        schema: sqlSchema,
        defaultSchema,
      }),
    ];
    return list;
  }, [source.kind, source.database, objects, wordWrap]);

  // Hydrate tabs, saved queries, pins, dashboards from Rust SQLite state store
  useEffect(() => {
    let alive = true;
    void Promise.all([
      stateGet<Draft[]>(storage + '.tabs', []),
      stateGet<string>(storage + '.active', ''),
      stateGet<Draft[]>(storage + '.saved', []),
      stateGet<string[]>(storage + '.pins', []),
      stateGet<DashboardCard[]>(storage + '.dash', []),
      historyList(source.id, '', 150),
    ]).then(([t, act, s, p, d, h]) => {
      if (!alive) return;
      if (t.length) setTabs(t);
      if (act) activate(act);
      if (s.length) save(s);
      if (p.length) setPins(p);
      if (d.length) setDashCards(d);
      if (h.length) setHistory(h);
      hydratedRef.current = true;
    });
    return () => {
      alive = false;
    };
  }, [storage, source.id]);

  const refresh = useCallback(async () => {
    const seq = ++schemaSeq.current;
    try {
      const data = await catalog(source);
      if (seq === schemaSeq.current) {
        setObjects(data.objects);
        note(data.truncated ? 'Catalog limited to 20,000 columns.' : '');
      }
    } catch (e) {
      if (seq === schemaSeq.current) note(errorText(e));
    } finally {
      if (seq === schemaSeq.current) load(false);
    }
  }, [source]);

  useEffect(() => {
    const cancel = () => {
      schemaSeq.current++;
      if (task.current) void request('stop', { runId: task.current }).catch(() => {});
    };
    const initial = window.setTimeout(() => void refresh(), 0);
    return () => {
      window.clearTimeout(initial);
      cancel();
    };
  }, [refresh]);

  useEffect(() => {
    write(storage + '.active', tab.id);
    write(storage + '.saved', saved);
    write(storage + '.pins', pins);
    write(storage + '.dash', dashCards);
    if (hydratedRef.current) {
      void statePut(storage + '.active', tab.id);
      void statePut(storage + '.saved', saved);
      void statePut(storage + '.pins', pins);
      void statePut(storage + '.dash', dashCards);
    }
  }, [storage, tab.id, saved, pins, dashCards]);

  useEffect(() => {
    const persistTabs = () => {
      const payload = tabsRef.current.map(
        ({ id, name, sql, table, map, page, where, sort, filters, filterMode }) => ({
          id,
          name,
          sql,
          table,
          map,
          page,
          where,
          sort,
          filters,
          filterMode,
        }),
      );
      write(storage + '.tabs', payload);
      if (hydratedRef.current) {
        void statePut(storage + '.tabs', payload);
      }
    };
    const timer = window.setTimeout(persistTabs, 450);
    return () => {
      window.clearTimeout(timer);
    };
  }, [storage, tabs, tabsRef]);

  // Close tab context menu & snippets popover on outside mousedown / Escape
  useEffect(() => {
    if (!tabCtx && !snippetsOpen) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (tabCtx && tabCtxRef.current && !tabCtxRef.current.contains(e.target as Node)) {
        setTabCtx(null);
      }
      if (snippetsOpen && snippetsRef.current && !snippetsRef.current.contains(e.target as Node)) {
        setSnippetsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTabCtx(null);
        setSnippetsOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [tabCtx, snippetsOpen]);

  // Global keyboard shortcuts inside Workbench: Ctrl+P / Ctrl+K for Quick Search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'p' || e.key === 'k')) {
        if ((e.target as HTMLElement)?.closest('.db-studio')) {
          e.preventDefault();
          setQsQuery('');
          setQsIdx(0);
          show('quicksearch');
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const patch = useCallback(
    (data: Partial<Tab>, key?: string) => {
      const targetKey = key ?? tabRef.current.id;
      setTabs((ts) => ts.map((t) => (t.id === targetKey ? { ...t, ...data } : t)));
    },
    [tabRef],
  );

  const add = useCallback(
    (data: Partial<Tab> = {}) => {
      const entry: Tab = {
        id: uuid(),
        name: 'Query ' + (tabsRef.current.length + 1),
        sql: '',
        ...data,
      };
      setTabs((ts) => [...ts, entry]);
      activate(entry.id);
      show('');
      return entry;
    },
    [tabsRef],
  );

  const close = useCallback(
    (t: Tab) => {
      const remaining = tabsRef.current.filter((x) => x.id !== t.id);
      if (!remaining.length) remaining.push({ id: uuid(), name: 'Query 1', sql: '' });
      setTabs(remaining);
      if (tabRef.current.id === t.id) activate(remaining.at(-1)!.id);
    },
    [tabsRef, tabRef],
  );

  const toggleReviewChanges = useCallback(() => {
    setReviewChanges((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('vcore.database.reviewChanges', String(next));
      } catch {
        // ignore storage errors
      }
      if (!next) setAiEdits({});
      return next;
    });
  }, []);

  const acceptAiEdit = useCallback((tabId: string) => {
    setAiEdits((prev) => {
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setTabs((ts) => ts.map((t) => (t.id === tabId ? { ...t, prior: undefined } : t)));
  }, []);

  const undoAiEdit = useCallback(
    (tabId: string) => {
      const edit = aiEditsRef.current[tabId];
      setAiEdits((prev) => {
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
      if (!edit) return;
      if (edit.created && !edit.before) {
        const target = tabsRef.current.find((t) => t.id === tabId);
        if (target) close(target);
        return;
      }
      setTabs((ts) =>
        ts.map((t) => (t.id === tabId ? { ...t, sql: edit.before, prior: undefined } : t)),
      );
    },
    [aiEditsRef, tabsRef, close],
  );

  const togglePin = useCallback((key: string) => {
    setPins((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [key, ...prev]));
  }, []);

  const stop = useCallback(() => {
    if (task.current) void request('stop', { runId: task.current }).catch((e) => note(errorText(e)));
  }, []);

  async function beginTx() {
    try {
      const res = await request<{ txId: string }>('tx_begin', { source });
      setTxId(res.txId);
      note('Manual transaction started. Changes stay uncommitted until you click Commit.');
    } catch (e) {
      note(errorText(e));
    }
  }

  async function finishTx(commit: boolean) {
    if (!txId) return;
    try {
      await request(commit ? 'tx_commit' : 'tx_rollback', { txId });
      setTxId('');
      note(commit ? 'Transaction committed.' : 'Transaction rolled back.');
      void refresh();
    } catch (e) {
      note(errorText(e));
    }
  }

  const execute = useCallback(
    async (run: Run, writeMode = false) => {
      const curSource = sourceRef.current;
      const curTx = txIdRef.current;
      if (task.current) {
        note('Stop the current run before starting another.');
        return;
      }
      const runId = uuid();
      task.current = runId;
      running(run.tab.id);
      note('');
      try {
        const curLimit = pageSizeRef.current;
        const opName = run.plan && curSource.kind === 'sqlserver' ? 'explain' : 'query';
        const out = normalizeOutput(
          await request<Output>(opName, {
            source: curSource,
            sql: run.sql,
            runId,
            write: writeMode,
            confirmed: true,
            singleRow: run.singleRow,
            txId: curTx || undefined,
            params: run.params?.length ? run.params : undefined,
            maxRows: curLimit,
          }),
        );
        const entry: HistoryItem = {
          id: runId,
          sql: run.sql,
          name: run.tab.name,
          ms: out.ms,
          rows: out.results.reduce((sum, g) => sum + g.rows.length, 0),
          ok: true,
          error: '',
          createdAt: Date.now(),
        };
        setHistory((h) => [entry, ...h].slice(0, 200));
        void historyAdd(curSource.id, entry);

        if (run.refresh) {
          const next = normalizeOutput(
            await request<Output>('query', {
              source: curSource,
              sql: run.tab.sql,
              runId: uuid(),
              confirmed: true,
              txId: curTx || undefined,
              maxRows: curLimit,
            }),
          );
          patch({ out: next, last: run.tab.sql, error: '', plan: false }, run.tab.id);
        } else {
          patch(
            {
              ...(run.tab.table
                ? {
                    page: run.tab.page,
                    where: run.tab.where,
                    sort: run.tab.sort,
                    filters: run.tab.filters,
                    filterMode: run.tab.filterMode,
                    sql: run.tab.sql,
                  }
                : {}),
              out,
              last: run.sql,
              error: '',
              plan: run.plan,
            },
            run.tab.id,
          );
        }
        if (writeMode || (!isFile(curSource) && !run.tab.table)) void refresh();
      } catch (e) {
        const msg = errorText(e);
        patch({ error: msg }, run.tab.id);
        const entry: HistoryItem = {
          id: runId,
          sql: run.sql,
          name: run.tab.name,
          ms: 0,
          rows: 0,
          ok: false,
          error: msg,
          createdAt: Date.now(),
        };
        setHistory((h) => [entry, ...h].slice(0, 200));
        void historyAdd(curSource.id, entry);
      } finally {
        task.current = '';
        running('');
      }
    },
    [sourceRef, txIdRef, pageSizeRef, patch, refresh],
  );

  const confirmRun = useCallback(
    (run: Run) => {
      if (!run.sql.trim()) {
        note('Enter SQL first.');
        return;
      }
      const curSource = sourceRef.current;
      const writeMode = Boolean(
        curSource.writable && (run.singleRow || run.refresh || isMutatingSql(run.sql)),
      );
      void execute(run, writeMode);
    },
    [sourceRef, execute],
  );

  const openNewTemplate = useCallback(
    (kind: NewObjectKind) => {
      const tpl = newObjectTemplate(sourceRef.current, kind);
      add({ name: tpl.title, sql: tpl.sql });
    },
    [sourceRef, add],
  );

  const runScriptAction = useCallback(
    (o: DbObject, action: ScriptAction, autoRun = false) => {
      const curSource = sourceRef.current;
      const sql = scriptObjectSql(curSource, o, action);
      const labelMap: Record<ScriptAction, string> = {
        select_top: `Top 1000 ${o.name}`,
        select: `SELECT ${o.name}`,
        insert: `INSERT ${o.name}`,
        update: `UPDATE ${o.name}`,
        delete: `DELETE ${o.name}`,
        create: `CREATE ${o.name}`,
        alter: `ALTER ${o.name}`,
        drop: `DROP ${o.name}`,
        drop_create: `DROP+CREATE ${o.name}`,
        execute: `EXEC ${o.name}`,
      };
      const next = add({ name: labelMap[action], sql });
      if (autoRun) {
        if (isFile(curSource)) void execute({ sql, tab: next });
        else confirmRun({ tab: next, sql });
      }
    },
    [sourceRef, add, execute, confirmRun],
  );

  const openObject = useCallback(
    (o: DbObject) => {
      const curSource = sourceRef.current;
      const name = objectKey(o);
      if (['index', 'trigger', 'procedure', 'function'].includes(o.type)) {
        setInspectObj(o);
        show('definition');
        return;
      }
      const existing = tabsRef.current.find((x) => x.table === name);
      if (existing) {
        if (!existing.out && isFile(curSource)) void execute({ sql: existing.sql, tab: existing });
        activate(existing.id);
        return;
      }
      const next = add({ name, table: name, sql: browse(curSource, o, 0, '', '', pageSizeRef.current) });
      if (isFile(curSource)) void execute({ sql: next.sql, tab: next });
      else confirmRun({ tab: next, sql: next.sql });
    },
    [sourceRef, tabsRef, pageSizeRef, add, execute, confirmRun],
  );

  const openRelated = useCallback(
    (targetTable: string, col: string, value: Cell) => {
      const curSource = sourceRef.current;
      const targetObj = objectsRef.current.find(
        (o) =>
          (o.type === 'table' || o.type === 'view') &&
          (o.name === targetTable || objectKey(o) === targetTable),
      );
      if (!targetObj) {
        note(`Referenced table "${targetTable}" is not visible in this catalog.`);
        return;
      }
      const where = eqPredicate(curSource, col, value);
      const sql = browse(curSource, targetObj, 0, where, '', pageSizeRef.current);
      const next = add({
        name: `${targetObj.name} (${col}=${value === null ? 'NULL' : String(value).slice(0, 14)})`,
        table: objectKey(targetObj),
        sql,
        where,
        page: 0,
      });
      if (isFile(curSource)) void execute({ sql, tab: next });
      else confirmRun({ tab: next, sql });
    },
    [sourceRef, objectsRef, pageSizeRef, add, execute, confirmRun],
  );

  const selectedSql = useCallback(() => {
    const curTab = tabRef.current;
    const view = editor.current;
    const sel = view?.state.selection.main;
    if (!curTab.table && view && sel && !sel.empty) {
      return view.state.sliceDoc(sel.from, sel.to);
    }
    if (!curTab.table && view) {
      return view.state.doc.toString();
    }
    return curTab.sql;
  }, [tabRef]);

  const runEditor = useCallback(
    (plan = false) => {
      const q = selectedSql();
      const kind = sourceRef.current.kind;
      const sqlToRun =
        plan && kind !== 'sqlserver'
          ? (isFile(sourceRef.current) ? 'EXPLAIN QUERY PLAN ' : 'EXPLAIN ') + q
          : q;
      confirmRun({ sql: sqlToRun, tab: tabRef.current, plan });
    },
    [selectedSql, sourceRef, tabRef, confirmRun],
  );

  const jumpToLine = useCallback((lineNo: number) => {
    const view = editor.current;
    if (!view) return;
    const clamped = Math.max(1, Math.min(view.state.doc.lines, lineNo));
    const line = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: line.from, head: line.to },
      effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
    });
    view.focus();
  }, []);

  const handleDropSqlFile = useCallback(
    (name: string, sqlText: string) => {
      add({ name: name || 'Imported SQL', sql: sqlText });
      note(`Opened "${name}.sql" in a new tab.`);
    },
    [add],
  );

  const handlePinResult = useCallback(
    (g: Grid) => {
      const cur = tabRef.current;
      setPinnedByTab((prev) => ({
        ...prev,
        [cur.id]: { label: cur.name, grid: g },
      }));
    },
    [tabRef],
  );

  const handleUnpinResult = useCallback(() => {
    const id = tabRef.current.id;
    setPinnedByTab((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, [tabRef]);

  function reorderTabs(fromId: string, toId: string) {
    if (fromId === toId) return;
    setTabs((prev) => {
      const fromIdx = prev.findIndex((t) => t.id === fromId);
      const toIdx = prev.findIndex((t) => t.id === toId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  }

  function startRenameTab(t: Tab) {
    setEditingTabId(t.id);
    setEditTabName(t.name);
  }

  function commitRenameTab() {
    if (!editingTabId) return;
    const trimmed = editTabName.trim();
    if (trimmed) {
      setTabs((prev) => prev.map((t) => (t.id === editingTabId ? { ...t, name: trimmed } : t)));
    }
    setEditingTabId(null);
  }

  function duplicateTab(t: Tab) {
    add({
      name: `${t.name} copy`,
      sql: t.id === tab.id ? selectedSql() : t.sql,
      table: t.table,
      where: t.where,
      sort: t.sort,
    });
  }

  function closeOtherTabs(keepId: string) {
    setTabs((prev) => {
      const kept = prev.filter((t) => t.id === keepId);
      return kept.length ? kept : [fresh(source)];
    });
    activate(keepId);
  }

  function closeTabsToRight(pivotId: string) {
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === pivotId);
      if (idx < 0) return prev;
      const next = prev.slice(0, idx + 1);
      if (!next.some((t) => t.id === tab.id)) activate(pivotId);
      return next;
    });
  }

  function closeAllTabs() {
    const next = { id: uuid(), name: 'Query 1', sql: '' };
    setTabs([next]);
    activate(next.id);
  }

  function insertSnippet(snippetSql: string) {
    const view = editor.current;
    if (view && !tab.table) {
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: snippetSql },
        selection: { anchor: from + snippetSql.length },
      });
      view.focus();
      patch({ sql: view.state.doc.toString() });
    } else {
      patch({ sql: (tab.sql ? tab.sql + '\n\n' : '') + snippetSql });
    }
    setSnippetsOpen(false);
  }

  useImperativeHandle(actions, () => (name: string) => {
    maximize(false);
    if (name === 'query') add();
    else if (name === 'quicksearch') {
      setQsQuery('');
      setQsIdx(0);
      show('quicksearch');
    } else if (name === 'map') {
      const existing = tabsRef.current.find((x) => x.map);
      if (existing) activate(existing.id);
      else add({ name: 'Schema map', map: true });
    } else {
      exportGrid(tabRef.current.out?.results[0]);
      if (name === 'builder') setAlterTarget(undefined);
      show(name);
    }
  });

  const promptAI = useCallback(
    (goal: string) => {
      const curSource = sourceRef.current;
      const curContext = contextRef.current;
      const curTab = tabRef.current;
      const schema = objectsRef.current
        .filter((o) => curContext.includes(objectKey(o)))
        .map((o) => {
          if (o.type === 'procedure' || o.type === 'function') {
            return `${o.type.toUpperCase()} ${objectKey(o)}(${o.params || ''})\n${o.ddl || ''}`;
          }
          return (
            objectKey(o) +
            ' (' +
            o.cols.map((c) => c.name + ' ' + c.type + (c.pk ? ' PK' : '')).join(', ') +
            ')'
          );
        })
        .join('\n\n');
      chatRef.current?.insert(
        [
          goal +
            ' for ' +
            curSource.engine +
            '. Use the Database Studio sql_* tools to inspect schema, update the query tab, or execute SQL when permitted.',
          schema ? 'Selected schema:\n' + schema : '',
          curTab.map ? '' : 'SQL draft:\n' + selectedSql(),
        ]
          .filter(Boolean)
          .join('\n\n'),
      );
    },
    [sourceRef, contextRef, tabRef, objectsRef, chatRef, selectedSql],
  );

  const [threadId, setThreadId] = useState(() => read(storage + '.thread', ''));
  const [opening, setOpening] = useState(false);
  const [confirmDeleteThread, setConfirmDeleteThread] = useState<ThreadDto | null>(null);
  const [filesOpen, setFilesOpen] = useKeyedState(threadId || '__none__', false);
  const chatReady = !!threadId && chat?.threadId === threadId;

  const chatThreads = chat?.threads;
  const aiThreads = useMemo(() => {
    if (!chatThreads) return [] as ThreadDto[];
    const list = chatThreads.filter((t) => t.threadType === 'ai');
    return sortedCopy(
      list,
      (a, b) =>
        new Date(b.lastMessageAt ?? b.createdAt).getTime() -
        new Date(a.lastMessageAt ?? a.createdAt).getTime(),
    );
  }, [chatThreads]);
  const aiThreadsRef = useCommittedRef(aiThreads);
  const openingRef = useCommittedRef(opening);
  const threadIdRef = useCommittedRef(threadId);
  const savedThread = useMemo(() => aiThreads.find((t) => t.id === threadId) ?? null, [aiThreads, threadId]);
  const activeChatThread = chatReady ? savedThread : null;

  const fixErrorWithAI = useCallback(
    (errMsg: string) => {
      setAI(true);
      maximize(false);
      const curTab = tabRef.current;
      const sqlText = curTab.last || selectedSql();
      if (chatRef.current && threadIdRef.current && chatRef.current.threadId === threadIdRef.current) {
        chatRef.current.insert(
          [
            `Fix this ${sourceRef.current.engine} SQL error and update the active query tab:`,
            `Error:\n${errMsg}`,
            `SQL:\n\`\`\`sql\n${sqlText}\n\`\`\``,
          ].join('\n\n'),
        );
      } else {
        note('Select or start an AI conversation on the right, then click Fix with AI.');
      }
    },
    [setAI, tabRef, selectedSql, chatRef, threadIdRef, sourceRef],
  );

  const openAssistant = useCallback(
    async (targetId?: string) => {
      const curChat = chatRef.current;
      const tid = targetId ?? threadIdRef.current;
      if (!curChat || openingRef.current) return;
      if (tid && curChat.openThread && aiThreadsRef.current.some((t) => t.id === tid)) {
        curChat.openThread(tid);
        setThreadId(tid);
        write(storage + '.thread', tid);
        return;
      }
      setOpening(true);
      try {
        const id = await curChat.start(tid, sourceRef.current.name);
        setThreadId(id);
        write(storage + '.thread', id);
      } catch (error) {
        note(errorText(error));
      } finally {
        setOpening(false);
      }
    },
    [chatRef, threadIdRef, openingRef, aiThreadsRef, sourceRef, storage],
  );

  const startNewConversation = useCallback(async () => {
    const curChat = chatRef.current;
    if (!curChat || openingRef.current) return;
    setOpening(true);
    try {
      const id = curChat.createNew
        ? await curChat.createNew(sourceRef.current.name)
        : await curChat.start('', sourceRef.current.name);
      setThreadId(id);
      write(storage + '.thread', id);
    } catch (error) {
      note(errorText(error));
    } finally {
      setOpening(false);
    }
  }, [chatRef, openingRef, sourceRef, storage]);

  const selectThread = useCallback(
    (id: string) => {
      const curChat = chatRef.current;
      if (!curChat) return;
      if (curChat.openThread) {
        curChat.openThread(id);
        setThreadId(id);
        write(storage + '.thread', id);
        return;
      }
      void openAssistant(id);
    },
    [chatRef, storage, openAssistant],
  );

  const [sessionId] = useState(() => uuid());
  const lastCtxKeyRef = useRef('');

  // Register live Database Studio context with Rust so sql_* agent tools are scoped ONLY to this session.
  // Structural changes (connection, tab switch, thread bind) sync immediately; SQL keystrokes debounce 350ms.
  useEffect(() => {
    if (!chatReady || !threadId) return;
    const structKey = `${threadId}|${sessionId}|${source.id}|${source.database || ''}|${tab.id}`;
    const immediate = lastCtxKeyRef.current !== structKey;
    lastCtxKeyRef.current = structKey;
    const send = () => {
      void request('agent_context', {
        threadId,
        sessionId,
        source,
        sources: sources.map((s) => ({
          id: s.id,
          name: s.name,
          kind: s.kind,
          engine: s.engine,
          env: s.env,
          host: s.host,
          port: s.port,
          database: s.database,
          dsn: s.dsn,
          writable: s.writable,
        })),
        tabs: tabs.map((t) => ({
          id: t.id,
          name: t.name,
          sql: t.sql,
          prior: t.prior,
          table: t.table,
          map: t.map,
        })),
        activeTabId: tab.id,
      }).catch(() => {});
    };
    if (immediate) {
      send();
      return;
    }
    const timer = window.setTimeout(send, 350);
    return () => window.clearTimeout(timer);
  }, [chatReady, threadId, sessionId, source, sources, tabs, tab.id]);

  // Clear active Database Studio context on unmount so sql_* tools never leak outside Database Studio.
  useEffect(() => {
    const activeTid = threadId;
    return () => {
      if (activeTid) {
        void request('agent_context_clear', {
          threadId: activeTid,
          sessionId,
        }).catch(() => {});
      }
    };
  }, [threadId, sessionId]);

  // Receive live editor/query updates pushed by Database Studio AI tools (sql_create_tab, sql_update_tab, sql_execute, etc.)
  useEffect(() => {
    if (!threadId) return;
    type SyncEvent = {
      threadId?: string;
      action?: string;
      tabId?: string;
      title?: string;
      sql?: string;
      focus?: boolean;
      output?: Output;
    };
    const onSync = (ev: Event) => {
      const detail = (ev as CustomEvent<SyncEvent>).detail;
      if (!detail || detail.threadId !== threadId) return;
      if (detail.action === 'create_tab' && detail.tabId) {
        const entry: Tab = {
          id: detail.tabId,
          name: detail.title || 'AI Query',
          sql: detail.sql || '',
        };
        setTabs((ts) => (ts.some((x) => x.id === entry.id) ? ts : [...ts, entry]));
        if (detail.focus !== false) activate(entry.id);
        if (reviewRef.current && entry.sql.trim()) {
          setAiEdits((prev) => ({
            ...prev,
            [entry.id]: { before: '', after: entry.sql, created: true },
          }));
        }
      } else if (detail.action === 'update_tab' && detail.tabId) {
        const targetId = detail.tabId;
        const existing = tabsRef.current.find((t) => t.id === targetId);
        const beforeSql = existing?.sql ?? '';
        const nextSql = detail.sql ?? beforeSql;
        setTabs((ts) =>
          ts.map((t) =>
            t.id === targetId
              ? {
                  ...t,
                  name: detail.title || t.name,
                  prior: t.prior ?? t.sql,
                  sql: nextSql,
                }
              : t,
          ),
        );
        if (reviewRef.current && nextSql !== beforeSql) {
          setAiEdits((prev) => {
            const origBefore = prev[targetId]?.before ?? beforeSql;
            if (origBefore === nextSql) {
              const next = { ...prev };
              delete next[targetId];
              return next;
            }
            return {
              ...prev,
              [targetId]: {
                before: origBefore,
                after: nextSql,
                created: prev[targetId]?.created,
              },
            };
          });
        }
      } else if (detail.action === 'focus_tab' && detail.tabId) {
        activate(detail.tabId);
      } else if (detail.action === 'revert_tab' && detail.tabId) {
        const targetId = detail.tabId;
        setTabs((ts) =>
          ts.map((t) =>
            t.id === targetId ? { ...t, sql: detail.sql ?? t.prior ?? t.sql, prior: undefined } : t,
          ),
        );
        setAiEdits((prev) => {
          if (!prev[targetId]) return prev;
          const next = { ...prev };
          delete next[targetId];
          return next;
        });
      } else if (detail.action === 'execution_result' && detail.tabId && detail.output) {
        const normalized = normalizeOutput(detail.output);
        setTabs((ts) =>
          ts.map((t) =>
            t.id === detail.tabId
              ? {
                  ...t,
                  out: normalized,
                  last: detail.sql || t.sql,
                  error: '',
                  plan: false,
                }
              : t,
          ),
        );
      }
    };
    window.addEventListener('vcore:db-studio-sync', onSync);
    return () => window.removeEventListener('vcore:db-studio-sync', onSync);
  }, [threadId, reviewRef, tabsRef]);

  async function refreshDashboard() {
    if (!dashCards.length) return;
    setDashLoading(true);
    try {
      const entries = await Promise.all(
        dashCards.map(async (c) => {
          try {
            const out = await request<Output>('query', {
              source,
              sql: c.sql,
              confirmed: true,
            });
            return [c.id, out.results[0]] as const;
          } catch {
            return [c.id, undefined] as const;
          }
        }),
      );
      setDashGrids(Object.fromEntries(entries));
    } finally {
      setDashLoading(false);
    }
  }

  const pinChartToDashboard = useCallback(
    (cfg: { chartKind: ChartKind; labelCol: number; metricCol: number; agg: AggKind }) => {
      const curTab = tabRef.current;
      const card: DashboardCard = {
        id: uuid(),
        title: curTab.name,
        sql: curTab.last || curTab.sql,
        ...cfg,
      };
      setDashCards((prev) => [card, ...prev]);
      if (curTab.out?.results[0]) {
        setDashGrids((prev) => ({ ...prev, [card.id]: curTab.out!.results[0] }));
      }
      note(`Pinned "${curTab.name}" chart to Dashboard.`);
    },
    [tabRef],
  );

  // Stable callbacks for GridView, ExplorerSidebar, SqlEditorPane, AiAssistantSidebar
  const handleGridExport = useCallback((g: Grid) => {
    exportGrid(g);
    show('export');
  }, []);

  const handleGridChange = useCallback(
    (sql: string, singleRow?: boolean) => {
      confirmRun({ sql, tab: tabRef.current, refresh: true, singleRow });
    },
    [confirmRun, tabRef],
  );

  const handleGridBrowse = useCallback(
    (
      sql: string,
      page: number,
      where: string,
      sort: string,
      filters?: FilterRule[],
      filterMode?: 'builder' | 'raw',
    ) => {
      confirmRun({
        sql,
        tab: { ...tabRef.current, sql, page, where, sort, filters, filterMode },
      });
    },
    [confirmRun, tabRef],
  );

  const handlePageSizeChange = useCallback(
    (nextSize: number) => {
      setPageSize(nextSize);
      pageSizeRef.current = nextSize;
      try {
        localStorage.setItem('vcore.db.pageSize', String(nextSize));
      } catch {
        // ignore storage errors
      }
      const curTab = tabRef.current;
      if (curTab.table) {
        const obj = objectsRef.current.find((o) => objectKey(o) === curTab.table);
        if (obj) {
          const sql = browse(
            sourceRef.current,
            obj,
            0,
            curTab.where || '',
            curTab.sort || '',
            nextSize,
          );
          confirmRun({ sql, tab: { ...curTab, sql, page: 0 } });
        }
      }
    },
    [pageSizeRef, tabRef, objectsRef, sourceRef, confirmRun],
  );

  const handleExplorerRefresh = useCallback(() => {
    load(true);
    void refresh();
  }, [refresh]);

  const handleExplorerOpenBuilder = useCallback((target?: DbObject) => {
    setAlterTarget(target);
    show('builder');
  }, []);

  const handleExplorerInspect = useCallback((o: DbObject) => {
    setInspectObj(o);
    setDefTab(o.cols.length > 0 ? 'columns' : 'ddl');
    setDefColSearch('');
    show('definition');
  }, []);

  const handleExplorerCopyName = useCallback((qn: string) => {
    void navigator.clipboard?.writeText(qn);
    note(`Copied "${qn}"`);
  }, []);

  const handleOpenSaved = useCallback(() => show('saved'), []);
  const handleOpenHistory = useCallback(() => {
    show('history');
    void historyList(sourceRef.current.id, '', 150).then((items) => {
      if (items.length) setHistory(items);
    });
  }, [sourceRef]);
  const handleOpenDashboard = useCallback(() => show('dashboard'), []);

  const handleLeftSplitterDown = useCallback(
    (e: PointerEvent) => {
      drag(e, 'x', '--db-left', 185, 420, 1, onResizeRef.current, [
        leftWrapRef.current,
        leftInnerRef.current,
      ]);
    },
    [onResizeRef],
  );

  const handleRightSplitterDown = useCallback(
    (e: PointerEvent) => {
      drag(e, 'x', '--db-right', 320, 720, -1, onResizeRef.current, [
        rightWrapRef.current,
        rightInnerRef.current,
      ]);
    },
    [onResizeRef],
  );

  const handleEditorSplitterDown = useCallback(
    (e: PointerEvent, editorEl: HTMLDivElement | null) => {
      drag(
        e,
        'y',
        '--db-editor',
        85,
        window.innerHeight * 0.65,
        1,
        onResizeRef.current,
        editorEl ? [editorEl] : undefined,
      );
    },
    [onResizeRef],
  );

  const handleCloseAI = useCallback(() => setAI(false), [setAI]);
  const handleToggleFiles = useCallback(() => setFilesOpen((v) => !v), [setFilesOpen]);
  const handleCloseFiles = useCallback(() => setFilesOpen(false), [setFilesOpen]);
  const handleStartNew = useCallback(() => void startNewConversation(), [startNewConversation]);
  const handleResume = useCallback((id: string) => void openAssistant(id), [openAssistant]);
  const handleOpenContext = useCallback(() => show('context'), []);
  const handleReviewSuggestion = useCallback((sql: string) => {
    suggest(sql);
    show('diff');
  }, []);

  type QuickItem =
    | { id: string; kind: string; title: string; sub: string; action: 'object'; obj: DbObject }
    | { id: string; kind: string; title: string; sub: string; action: 'saved'; draft: Draft }
    | { id: string; kind: string; title: string; sub: string; action: 'conn'; connId: string };

  const qsItems = useMemo(() => {
    if (modal !== 'quicksearch') return [] as QuickItem[];
    const items: QuickItem[] = [];
    for (const o of objects) {
      items.push({
        id: `obj:${o.type}:${objectKey(o)}`,
        kind: o.type,
        title: objectKey(o),
        sub: o.type === 'procedure' || o.type === 'function' ? `(${o.params || ''})` : `${o.cols.length} cols`,
        action: 'object',
        obj: o,
      });
    }
    for (const s of saved) {
      items.push({
        id: `saved:${s.id}`,
        kind: 'saved',
        title: s.name,
        sub: s.sql.slice(0, 60),
        action: 'saved',
        draft: s,
      });
    }
    for (const c of sources) {
      if (c.id !== source.id) {
        items.push({
          id: `conn:${c.id}`,
          kind: 'connection',
          title: c.name,
          sub: c.engine,
          action: 'conn',
          connId: c.id,
        });
      }
    }
    const scored = items
      .map((item) => ({ item, score: fuzzyScore(qsQuery, item.title + ' ' + item.sub) }))
      .filter((x) => x.score >= 0);
    // oxlint-disable-next-line unicorn/no-array-sort
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 30).map((x) => x.item);
  }, [modal, objects, saved, sources, source.id, qsQuery]);

  function runQuickItem(it: QuickItem) {
    if (it.action === 'object') {
      show('');
      openObject(it.obj);
    } else if (it.action === 'saved') {
      add({ name: it.draft.name, sql: it.draft.sql });
    } else {
      show('');
      onSwitchSource(it.connId);
    }
  }

  const sqlSyncRef = useRef<number | null>(null);
  const handleSqlChange = useCallback(
    (value: string) => {
      if (sqlSyncRef.current !== null) window.clearTimeout(sqlSyncRef.current);
      sqlSyncRef.current = window.setTimeout(() => {
        sqlSyncRef.current = null;
        setTabs((ts) => ts.map((t) => (t.id === activeId ? { ...t, sql: value } : t)));
      }, 160);
    },
    [activeId],
  );
  useEffect(
    () => () => {
      if (sqlSyncRef.current !== null) window.clearTimeout(sqlSyncRef.current);
    },
    [activeId],
  );

  const filteredHistory = useMemo(() => {
    if (modal !== 'history') return history;
    const q = historySearch.trim().toLowerCase();
    return q
      ? history.filter((h) => h.sql.toLowerCase().includes(q) || h.name.toLowerCase().includes(q))
      : history;
  }, [modal, history, historySearch]);

  const latest = tab.out?.results[0];
  const editorKey = `${source.id}:${source.database || ''}:${tab.id}`;

  return (
    <>
      <div
        className="db-main"
        onKeyDown={(e) => {
          if ((e.target as HTMLElement).closest('.db-editor')) {
            if (e.key === 'F5' || (e.ctrlKey && e.key === 'Enter')) {
              e.preventDefault();
              if (!busy) runEditor(false);
            }
          }
        }}
      >
        <CollapsibleWidth
          open={left && !focus}
          width={leftWidth}
          wrapRef={leftWrapRef}
          innerRef={leftInnerRef}
          className="db-sidewrap"
          innerClassName="db-sidewrap-inner"
          fade
        >
          <ExplorerSidebar
            source={source}
            objects={objects}
            pins={pins}
            loading={loading}
            savedCount={saved.length}
            historyCount={history.length}
            dashCount={dashCards.length}
            onRefresh={handleExplorerRefresh}
            onOpenBuilder={handleExplorerOpenBuilder}
            onOpenObject={openObject}
            onInspectObject={handleExplorerInspect}
            onRunScriptAction={runScriptAction}
            onOpenNewTemplate={openNewTemplate}
            onTogglePin={togglePin}
            onCopyName={handleExplorerCopyName}
            onOpenSaved={handleOpenSaved}
            onOpenHistory={handleOpenHistory}
            onOpenDashboard={handleOpenDashboard}
            onSplitterPointerDown={handleLeftSplitterDown}
          />
        </CollapsibleWidth>

        <section className="db-center">
          <div
            className="db-tabs"
            onWheel={(e) => {
              if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                e.currentTarget.scrollLeft += e.deltaY;
              }
            }}
          >
            {tabs.map((t) => {
              const isEditing = editingTabId === t.id;
              return (
                <div
                  key={t.id}
                  draggable={!isEditing}
                  className={[
                    tab.id === t.id ? 'db-current' : '',
                    dragTabId === t.id ? 'db-tab-dragging' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onDragStart={(e) => {
                    setDragTabId(t.id);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', t.id);
                  }}
                  onDragOver={(e) => {
                    if (dragTabId && dragTabId !== t.id) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragTabId) reorderTabs(dragTabId, t.id);
                    setDragTabId(null);
                  }}
                  onDragEnd={() => setDragTabId(null)}
                  onAuxClick={(e) => {
                    if (e.button === 1 && !busy) {
                      e.preventDefault();
                      close(t);
                    }
                  }}
                  onContextMenu={(e: ReactMouseEvent) => {
                    e.preventDefault();
                    setTabCtx({
                      x: Math.min(e.clientX, window.innerWidth - 200),
                      y: Math.min(e.clientY, window.innerHeight - 230),
                      tab: t,
                    });
                  }}
                >
                  {isEditing ? (
                    <input
                      autoFocus
                      className="db-tab-rename"
                      value={editTabName}
                      onChange={(e) => setEditTabName(e.target.value)}
                      onBlur={commitRenameTab}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRenameTab();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setEditingTabId(null);
                        }
                      }}
                    />
                  ) : (
                    <Action
                      icon={t.map ? Network : t.table ? Table2 : FileCode2}
                      title={
                        aiEdits[t.id]
                          ? `${t.name} (AI edit pending review - double-click to rename)`
                          : `${t.name} (double-click to rename, right-click for tab actions)`
                      }
                      click={() => activate(t.id)}
                      onDoubleClick={() => startRenameTab(t)}
                    >
                      {aiEdits[t.id] && <span className="db-tab-ai-dot" aria-label="AI edit pending" />}
                      <span className="truncate">
                        {t.name}
                        {!t.map && !t.table ? '.sql' : ''}
                      </span>
                    </Action>
                  )}
                  <Action
                    icon={X}
                    disabled={!!busy}
                    title={'Close ' + t.name}
                    click={() => {
                      if (!t.table && !t.map && t.sql.trim() && !saved.some((s) => s.sql === t.sql)) {
                        activate(t.id);
                        show('discard');
                      } else close(t);
                    }}
                  />
                </div>
              );
            })}
            <Action icon={Plus} title="New SQL tab" click={() => add()} />
          </div>
          {status && (
            <div className="db-notice">
              <span>{status}</span>
              <Action icon={X} title="Dismiss" click={() => note('')} />
            </div>
          )}
          {tab.map ? (
            <ErDiagram objects={objects} storageKey={storage} open={openObject} />
          ) : (
            <>
              <div className="db-bar">
                <Action
                  icon={busy ? Square : Play}
                  primary
                  label={busy ? 'Stop' : tab.table ? 'Load rows' : 'Run'}
                  title={busy ? 'Stop query' : 'Run selection or entire script (F5 / Ctrl+Enter)'}
                  click={() => (busy ? stop() : runEditor(false))}
                />
                {busy === tab.id && <RunningTimer />}
                {tab.table ? (
                  <>
                    <Action icon={Code2} label="Open SQL" click={() => add({ sql: tab.sql })} />
                    <Action
                      icon={ListTree}
                      label="Structure"
                      click={() => {
                        setInspectObj(activeObject || null);
                        setDefTab(activeObject?.cols.length ? 'columns' : 'ddl');
                        setDefColSearch('');
                        show('definition');
                      }}
                    />
                    {activeObject && source.kind !== 'local' && (
                      <Action
                        icon={Pencil}
                        label="Alter table"
                        click={() => {
                          setAlterTarget(activeObject);
                          show('builder');
                        }}
                      />
                    )}
                  </>
                ) : (
                  <>
                    <Action
                      icon={ListFilter}
                      label="Format"
                      click={() => {
                        const liveSql = selectedSql();
                        void import('sql-formatter')
                          .then(({ format }) =>
                            patch({
                              prior: liveSql,
                              sql: format(liveSql, { language: languages[source.kind], keywordCase: 'upper' }),
                            }),
                          )
                          .catch((e) => note(errorText(e)));
                      }}
                    />
                    {source.kind !== 'odbc' && source.kind !== 'access' && (
                      <Action icon={Waypoints} label="Explain" disabled={!!busy} click={() => runEditor(true)} />
                    )}
                    <div className="db-popover-wrap" ref={snippetsRef}>
                      <Action
                        icon={Braces}
                        label="Snippets"
                        active={snippetsOpen}
                        title="Insert SQL template snippet"
                        click={() => setSnippetsOpen((v) => !v)}
                      />
                      {snippetsOpen && (
                        <div className="db-popover db-snippets-pop oc-surface-floating">
                          <div className="db-popover-head">
                            <strong>SQL Snippets ({source.engine})</strong>
                          </div>
                          <div className="db-popover-list">
                            {sqlSnippets(source.kind).map((sn) => (
                              <button
                                key={sn.label}
                                type="button"
                                className="db-snippet-item"
                                onClick={() => insertSnippet(sn.sql)}
                              >
                                <strong>{sn.label}</strong>
                                <small>{sn.desc}</small>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                    <Action
                      icon={Sparkles}
                      label="Optimize"
                      click={() => {
                        setAI(true);
                        maximize(false);
                        if (chatReady) promptAI('Optimize the query and explain the tradeoffs');
                        else note('Open the database conversation and choose Optimize to prepare a prompt.');
                      }}
                    />
                    {canManualTx && (
                      <>
                        {!txId ? (
                          <Action
                            icon={GitCommitHorizontal}
                            label="Begin TX"
                            title="Start manual transaction (changes uncommitted until Commit)"
                            disabled={!!busy}
                            click={() => void beginTx()}
                          />
                        ) : (
                          <div className="db-tx-group">
                            <span className="db-tx-badge">IN TX</span>
                            <Action icon={Check} label="Commit" primary disabled={!!busy} click={() => void finishTx(true)} />
                            <Action icon={RotateCcw} label="Rollback" disabled={!!busy} click={() => void finishTx(false)} />
                          </div>
                        )}
                      </>
                    )}
                    <span className="grow" />
                    <Action
                      icon={WrapText}
                      active={wordWrap}
                      title={wordWrap ? 'Word wrap: ON' : 'Word wrap: OFF'}
                      click={() => {
                        setWordWrap((prev) => {
                          const next = !prev;
                          try {
                            localStorage.setItem('vcore.db.wordWrap', String(next));
                          } catch {
                            // ignore
                          }
                          return next;
                        });
                      }}
                    />
                    <Action
                      icon={GitCompareArrows}
                      label="Review changes"
                      active={reviewChanges}
                      title={
                        reviewChanges
                          ? 'Review AI changes: ON (shows diff panel with Accept / Undo when AI edits SQL)'
                          : 'Review AI changes: OFF (AI edits apply directly)'
                      }
                      click={toggleReviewChanges}
                    />
                    {tab.prior !== undefined && !activeAiEdit && (
                      <Action
                        icon={Undo2}
                        title="Revert draft"
                        click={() => patch({ sql: tab.prior!, prior: undefined })}
                      />
                    )}
                    <Action icon={FolderOpen} title="Open SQL file" click={() => show('import')} />
                    <Action
                      icon={Bookmark}
                      title="Save query"
                      click={() => {
                        rename(tab.name);
                        show('save');
                      }}
                    />
                  </>
                )}
                <Action icon={Maximize2} active={focus} title="Focus workspace" click={() => maximize(!focus)} />
              </div>

              {!tab.table && (
                <SqlEditorPane
                  editorKey={editorKey}
                  value={tab.sql}
                  extensions={extensions}
                  editorRef={editor}
                  activeAiEdit={activeAiEdit}
                  tabId={tab.id}
                  onChange={handleSqlChange}
                  onAcceptAiEdit={acceptAiEdit}
                  onUndoAiEdit={undoAiEdit}
                  onDropSqlFile={handleDropSqlFile}
                  onSplitterPointerDown={handleEditorSplitterDown}
                />
              )}

              {tab.error ? (
                <div className="db-error">
                  <div className="db-error-head">
                    <strong>Query failed</strong>
                    <span className="grow" />
                    {(() => {
                      const errLine = !tab.table ? parseErrorLine(tab.error) : null;
                      return errLine ? (
                        <Action
                          icon={Code2}
                          label={`Jump to line ${errLine}`}
                          click={() => jumpToLine(errLine)}
                        />
                      ) : null;
                    })()}
                    {chat && (
                      <Action
                        icon={Sparkles}
                        label="Fix with AI"
                        primary
                        click={() => fixErrorWithAI(tab.error!)}
                      />
                    )}
                    <Action label="Dismiss" click={() => patch({ error: '' })} />
                  </div>
                  <pre>{tab.error}</pre>
                </div>
              ) : tab.out ? (
                <GridView
                  key={tab.id + ':' + tab.last + ':' + tab.out.ms}
                  output={tab.out}
                  plan={!!tab.plan}
                  source={source}
                  object={activeObject}
                  editableObject={inferredObject}
                  page={tab.page || 0}
                  pageSize={pageSize}
                  onPageSizeChange={handlePageSizeChange}
                  disabled={!!busy}
                  where={tab.where}
                  sort={tab.sort}
                  initialFilters={tab.filters}
                  initialFilterMode={tab.filterMode}
                  openRelated={openRelated}
                  onPinChart={pinChartToDashboard}
                  pinnedGrid={pinnedByTab[tab.id]}
                  onPinResult={handlePinResult}
                  onUnpinResult={handleUnpinResult}
                  exportRows={handleGridExport}
                  change={handleGridChange}
                  browse={handleGridBrowse}
                />
              ) : (
                <div className="db-empty">
                  <Database size={24} />
                  {busy === tab.id
                    ? 'Running...'
                    : tab.table
                      ? 'Load rows to browse this table.'
                      : 'Run a query to see results (F5 or Ctrl+Enter runs selection or full script).'}
                </div>
              )}
            </>
          )}
        </section>

        {chat && (
          <CollapsibleWidth
            open={ai && !focus}
            width={rightWidth}
            wrapRef={rightWrapRef}
            innerRef={rightInnerRef}
            className="db-sidewrap"
            innerClassName="db-sidewrap-inner"
            fade
          >
            <AiAssistantSidebar
              chat={chat}
              sourceName={source.name}
              threadId={threadId}
              chatReady={chatReady}
              opening={opening}
              contextCount={context.length}
              filesOpen={filesOpen}
              aiThreads={aiThreads}
              savedThread={savedThread}
              activeChatThread={activeChatThread}
              onClose={handleCloseAI}
              onSelectThread={selectThread}
              onRequestDeleteThread={setConfirmDeleteThread}
              onToggleFiles={handleToggleFiles}
              onCloseFiles={handleCloseFiles}
              onStartNew={handleStartNew}
              onResume={handleResume}
              onOpenContext={handleOpenContext}
              onPromptAI={promptAI}
              onReviewSuggestion={handleReviewSuggestion}
              onSplitterPointerDown={handleRightSplitterDown}
            />
          </CollapsibleWidth>
        )}
      </div>

      <div className="db-footer">
        <DbEngineIcon engine={source.engine} kind={source.kind} size={13} />
        {source.name} · {source.engine}
        {txId && <span className="db-tx-badge">MANUAL TX ACTIVE</span>}
        <span className="grow" />
        {busy && <Activity size={12} />} {busy ? 'Running' : objects.length + ' objects'} ·{' '}
        {isFile(source) ? '15 s' : '60 s'} · {pageSize.toLocaleString()} grid / 500k stream export · Ctrl+P search
      </div>

      {modal && (
        <Dialog
          title={
            (
              {
                save: 'Save query',
                saved: 'Saved queries',
                history: 'Query history',
                discard: 'Close draft?',
                definition: inspectObj ? `${inspectObj.type} · ${objectKey(inspectObj)}` : 'Object definition',
                context: 'Select @schema context',
                diff: 'Review suggested SQL diff',
                import: 'Import data or SQL',
                export: 'Export data or SQL',
                dashboard: 'BI Dashboard',
                compare: 'Structural Schema Diff',
                activity: `Activity Monitor · ${source.name}`,
                builder: alterTarget ? `Alter table · ${objectKey(alterTarget)}` : 'Table designer',
                quicksearch: 'Quick search (Ctrl+P)',
              } as Record<string, string>
            )[modal]
          }
          wide={['diff', 'compare', 'dashboard', 'builder', 'import', 'definition', 'activity'].includes(modal)}
          close={() => show('')}
        >
          {modal === 'quicksearch' && (
            <>
              <label className="db-search">
                <Search size={14} />
                <input
                  autoFocus
                  value={qsQuery}
                  placeholder="Jump to table, view, procedure, function, saved query, or connection..."
                  onChange={(e) => {
                    setQsQuery(e.target.value);
                    setQsIdx(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setQsIdx((i) => Math.min(qsItems.length - 1, i + 1));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setQsIdx((i) => Math.max(0, i - 1));
                    } else if (e.key === 'Enter' && qsItems[qsIdx]) {
                      e.preventDefault();
                      runQuickItem(qsItems[qsIdx]);
                    }
                  }}
                />
              </label>
              <div className="db-qs-list">
                {qsItems.map((it, idx) => (
                  <button
                    type="button"
                    key={it.id}
                    className={'db-qs-item' + (idx === qsIdx ? ' db-active' : '')}
                    onMouseEnter={() => setQsIdx(idx)}
                    onClick={() => runQuickItem(it)}
                  >
                    <span className="db-badge">{it.kind}</span>
                    <strong>{it.title}</strong>
                    <small className="truncate">{it.sub}</small>
                  </button>
                ))}
                {!qsItems.length && <p className="db-muted">No matching items.</p>}
              </div>
            </>
          )}

          {modal === 'discard' && (
            <>
              <p className="db-muted">Closing removes this unsaved SQL draft. You can save it first or discard it.</p>
              <div className="db-modal-actions">
                <Action
                  label="Discard"
                  danger
                  click={() => {
                    close(tab);
                    show('');
                  }}
                />
                <span className="grow" />
                <Action label="Cancel" click={() => show('')} />
                <Action
                  label="Save query"
                  primary
                  click={() => {
                    rename(tab.name);
                    show('save');
                  }}
                />
              </div>
            </>
          )}

          {modal === 'definition' && inspectObj && (() => {
            const keyLower = objectKey(inspectObj).toLowerCase();
            const bareLower = inspectObj.name.toLowerCase();
            const objIndexes = objects.filter(
              (o) =>
                o.type === 'index' &&
                ((o.table || '').toLowerCase() === bareLower ||
                  `${o.schema || ''}.${o.table || ''}`.toLowerCase() === keyLower),
            );
            const objTriggers = objects.filter(
              (o) =>
                o.type === 'trigger' &&
                ((o.table || '').toLowerCase() === bareLower ||
                  `${o.schema || ''}.${o.table || ''}`.toLowerCase() === keyLower),
            );
            const ddlText =
              inspectObj.ddl ||
              inspectObj.cols.map((c) => `${c.name} ${c.type}${c.pk ? ' PRIMARY KEY' : ''}`).join('\n') ||
              'Definition unavailable.';
            const qCol = defColSearch.trim().toLowerCase();
            const filteredCols = qCol
              ? inspectObj.cols.filter(
                  (c) => c.name.toLowerCase().includes(qCol) || c.type.toLowerCase().includes(qCol),
                )
              : inspectObj.cols;
            return (
              <>
                {(inspectObj.type === 'procedure' || inspectObj.type === 'function') && (
                  <div className="db-row" style={{ marginTop: 0 }}>
                    <span className="db-badge">{inspectObj.type.toUpperCase()}</span>
                    {inspectObj.params && <small>Params: ({inspectObj.params})</small>}
                    {inspectObj.returns && <small>Returns: {inspectObj.returns}</small>}
                    <span className="grow" />
                    <Action
                      primary
                      icon={Play}
                      label={inspectObj.type === 'procedure' ? 'Generate CALL / EXEC' : 'Generate SELECT call'}
                      click={() =>
                        add({
                          name: `Call ${inspectObj.name}`,
                          sql: routineStub(source, inspectObj),
                        })
                      }
                    />
                  </div>
                )}
                <div className="db-struct-tabs">
                  {inspectObj.cols.length > 0 && (
                    <Action
                      label={`Columns (${inspectObj.cols.length})`}
                      active={defTab === 'columns'}
                      click={() => setDefTab('columns')}
                    />
                  )}
                  {(inspectObj.type === 'table' || objIndexes.length > 0 || inspectObj.links.length > 0) && (
                    <Action
                      label={`Keys & Indexes (${inspectObj.links.length + objIndexes.length})`}
                      active={defTab === 'keys'}
                      click={() => setDefTab('keys')}
                    />
                  )}
                  {(inspectObj.type === 'table' || objTriggers.length > 0) && (
                    <Action
                      label={`Triggers (${objTriggers.length})`}
                      active={defTab === 'triggers'}
                      click={() => setDefTab('triggers')}
                    />
                  )}
                  <Action label="DDL" active={defTab === 'ddl'} click={() => setDefTab('ddl')} />
                  <span className="grow" />
                  <Action
                    icon={Copy}
                    label="Copy DDL"
                    click={() => {
                      void navigator.clipboard?.writeText(ddlText);
                      note('Copied DDL to clipboard.');
                    }}
                  />
                  <Action
                    icon={Code2}
                    label="Open in tab"
                    click={() => add({ name: `DDL ${inspectObj.name}`, sql: ddlText })}
                  />
                </div>
                {defTab === 'columns' && inspectObj.cols.length > 0 && (
                  <>
                    <label className="db-search" style={{ margin: '8px 0 6px' }}>
                      <Search size={13} />
                      <input
                        value={defColSearch}
                        placeholder="Filter columns by name or type..."
                        onChange={(e) => setDefColSearch(e.target.value)}
                      />
                    </label>
                    <div className="db-struct-cols">
                      {filteredCols.map((c) => (
                        <div key={c.name} className="db-struct-row">
                          <span>
                            {c.pk && <KeyRound size={11} className="db-icon-pk" />} <strong>{c.name}</strong>
                          </span>
                          <small>{c.type}</small>
                          <small>{c.nullable === false ? 'NOT NULL' : 'NULL'}</small>
                          <small>{c.default ? `DEFAULT ${c.default}` : ''}</small>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {defTab === 'keys' && (
                  <div className="db-struct-cols" style={{ marginTop: 8 }}>
                    {inspectObj.cols
                      .filter((c) => c.pk)
                      .map((c) => (
                        <div key={`pk-${c.name}`} className="db-struct-row">
                          <span>
                            <KeyRound size={11} className="db-icon-pk" /> <strong>{c.name}</strong>
                          </span>
                          <small>PRIMARY KEY</small>
                          <small>{c.type}</small>
                          <small />
                        </div>
                      ))}
                    {inspectObj.links.map((l) => (
                      <div key={`fk-${l.from}-${l.table}`} className="db-struct-row">
                        <span>
                          <Link2 size={11} className="db-icon-fk" /> <strong>{l.from}</strong>
                        </span>
                        <small>FOREIGN KEY</small>
                        <small>{`-> ${l.table}${l.to ? '.' + l.to : ''}`}</small>
                        <small />
                      </div>
                    ))}
                    {objIndexes.map((idx) => (
                      <div key={`idx-${objectKey(idx)}`} className="db-struct-row">
                        <span>
                          <ListTree size={11} /> <strong>{idx.name}</strong>
                        </span>
                        <small>INDEX</small>
                        <small className="truncate">{idx.ddl || ''}</small>
                        <small />
                      </div>
                    ))}
                    {!inspectObj.cols.some((c) => c.pk) && !inspectObj.links.length && !objIndexes.length && (
                      <p className="db-muted p-2">No keys or indexes reported for this object.</p>
                    )}
                  </div>
                )}
                {defTab === 'triggers' && (
                  <div style={{ marginTop: 8 }}>
                    {!objTriggers.length ? (
                      <p className="db-muted">No triggers defined on this table.</p>
                    ) : (
                      objTriggers.map((trg) => (
                        <div key={`trg-${objectKey(trg)}`} className="db-diff-card">
                          <div className="db-row" style={{ margin: 0 }}>
                            <strong>
                              <Zap size={11} style={{ display: 'inline', marginRight: 4 }} />
                              {trg.name}
                            </strong>
                            <Action
                              icon={Code2}
                              label="Open SQL"
                              click={() => add({ name: trg.name, sql: trg.ddl || '' })}
                            />
                          </div>
                          {trg.ddl && <pre>{trg.ddl}</pre>}
                        </div>
                      ))
                    )}
                  </div>
                )}
                {defTab === 'ddl' && <pre>{ddlText}</pre>}
              </>
            );
          })()}

          {modal === 'save' && (
            <>
              <Field label="Name" value={title} set={rename} />
              <p className="db-muted">Saved queries persist in the local profile database per connection.</p>
              <div className="db-modal-actions">
                <Action label="Cancel" click={() => show('')} />
                <Action
                  label="Save"
                  primary
                  disabled={!title.trim()}
                  click={() => {
                    const liveSql = selectedSql();
                    save([...saved, { id: uuid(), name: title, sql: liveSql }]);
                    patch({ name: title, sql: liveSql });
                    show('');
                  }}
                />
              </div>
            </>
          )}

          {modal === 'saved' &&
            (!saved.length ? (
              <p className="db-muted">No saved queries yet.</p>
            ) : (
              saved.map((x) => (
                <div className="db-row" key={x.id}>
                  <Action label={x.name} click={() => add({ name: x.name, sql: x.sql })} />
                  <Action
                    icon={X}
                    title="Remove saved query"
                    click={() => save(saved.filter((f) => f.id !== x.id))}
                  />
                </div>
              ))
            ))}

          {modal === 'history' && (
            <>
              <div className="db-row">
                <label className="db-search" style={{ margin: 0, flex: 1 }}>
                  <Search size={13} />
                  <input
                    value={historySearch}
                    placeholder="Filter query history..."
                    onChange={(e) => setHistorySearch(e.target.value)}
                  />
                </label>
                {history.length > 0 && (
                  <Action
                    icon={Trash2}
                    label="Clear"
                    click={() => {
                      setHistory([]);
                      void historyClear(source.id);
                    }}
                  />
                )}
              </div>
              {!filteredHistory.length ? (
                <p className="db-muted">No matching history entries.</p>
              ) : (
                filteredHistory.map((x) => (
                  <button
                    type="button"
                    className="db-entry"
                    key={x.id}
                    onClick={() => add({ sql: x.sql, name: x.name })}
                  >
                    <div className="db-row" style={{ margin: 0 }}>
                      <span>
                        {new Date(x.createdAt).toLocaleTimeString()} · <strong>{x.name}</strong>
                      </span>
                      <span className={x.ok ? 'db-badge' : 'db-warning'}>
                        {x.ok ? `${x.rows} rows · ${x.ms} ms` : 'Error'}
                      </span>
                    </div>
                    <pre>{x.sql.slice(0, 350)}</pre>
                  </button>
                ))
              )}
            </>
          )}

          {modal === 'context' && (
            <>
              <p className="db-muted">
                Pick tables, views, procedures, or functions to include in the AI prompt.
              </p>
              <label className="db-search">
                <Search size={13} />
                <input
                  value={contextSearch}
                  placeholder="Filter @objects..."
                  onChange={(e) => setContextSearch(e.target.value)}
                />
              </label>
              <div className="db-ctx-list">
                {objects
                  .filter(
                    (o) =>
                      !contextSearch.trim() ||
                      objectKey(o).toLowerCase().includes(contextSearch.toLowerCase()),
                  )
                  .map((o) => {
                    const key = objectKey(o);
                    return (
                      <label className="db-check" key={`${o.type}:${key}`}>
                        <input
                          type="checkbox"
                          checked={context.includes(key)}
                          onChange={(e) =>
                            choose(e.target.checked ? [...context, key] : context.filter((c) => c !== key))
                          }
                        />
                        <span className="db-badge">{o.type}</span>
                        <span>{key}</span>
                      </label>
                    );
                  })}
              </div>
            </>
          )}

          {modal === 'diff' && (
            <>
              <div className="db-diff-box">
                {diffLines(tab.sql || '', suggestion || '').map((part) => (
                  <pre
                    key={(part.added ? '+' : part.removed ? '-' : '=') + ':' + part.value.slice(0, 40) + ':' + part.count}
                    className={
                      part.added ? 'db-diff-add-line' : part.removed ? 'db-diff-del-line' : 'db-diff-ctx-line'
                    }
                  >
                    {part.value}
                  </pre>
                ))}
              </div>
              <div className="db-row">
                <Action label="Open new draft" click={() => add({ sql: suggestion })} />
                {!tab.table && !tab.map && (
                  <Action
                    label="Apply to draft"
                    primary
                    click={() => {
                      patch({ sql: suggestion, prior: tab.sql });
                      show('');
                    }}
                  />
                )}
              </div>
            </>
          )}

          {modal === 'export' && <ExportData source={source} grid={grid || latest} draft={tab} />}
          {modal === 'import' && (
            <ImportData source={source} tables={tables} open={(sql, name) => add({ sql, name })} />
          )}
          {modal === 'builder' && (
            <TableBuilder
              source={source}
              existing={alterTarget}
              tables={tables}
              open={(sql, name) => add({ sql, name })}
            />
          )}
          {modal === 'compare' && (
            <Compare
              source={source}
              sources={sources}
              objects={objects}
              openMigration={(sql, name) => add({ sql, name })}
            />
          )}
          {modal === 'activity' && <ActivityMonitor source={source} />}
          {modal === 'dashboard' && (
            <DashboardPanel
              cards={dashCards}
              grids={dashGrids}
              loading={dashLoading}
              openGrids={tabs
                .filter((t) => t.out?.results[0])
                .map((t) => ({ id: t.id, name: t.name, grid: t.out!.results[0] }))}
              onRefresh={() => void refreshDashboard()}
              onRemove={(id) => setDashCards((prev) => prev.filter((c) => c.id !== id))}
            />
          )}
        </Dialog>
      )}

      {tabCtx && (
        <div
          ref={tabCtxRef}
          className="db-ctx-menu oc-surface-floating"
          style={{ left: tabCtx.x, top: tabCtx.y }}
          role="menu"
        >
          <button
            type="button"
            onClick={() => {
              const t = tabCtx.tab;
              setTabCtx(null);
              startRenameTab(t);
            }}
          >
            <Pencil size={12} /> Rename tab
          </button>
          <button
            type="button"
            onClick={() => {
              const t = tabCtx.tab;
              setTabCtx(null);
              duplicateTab(t);
            }}
          >
            <Copy size={12} /> Duplicate tab
          </button>
          {!tabCtx.tab.map && (
            <button
              type="button"
              onClick={() => {
                const t = tabCtx.tab;
                const sqlText = t.id === tab.id ? selectedSql() : t.sql;
                setTabCtx(null);
                void navigator.clipboard?.writeText(sqlText);
                note(`Copied SQL from "${t.name}".`);
              }}
            >
              <Code2 size={12} /> Copy SQL
            </button>
          )}
          <div className="db-ctx-sep" />
          <button
            type="button"
            disabled={!!busy}
            onClick={() => {
              const t = tabCtx.tab;
              setTabCtx(null);
              close(t);
            }}
          >
            <X size={12} /> Close
          </button>
          <button
            type="button"
            disabled={!!busy || tabs.length <= 1}
            onClick={() => {
              const t = tabCtx.tab;
              setTabCtx(null);
              closeOtherTabs(t.id);
            }}
          >
            Close others
          </button>
          <button
            type="button"
            disabled={!!busy || tabs.at(-1)?.id === tabCtx.tab.id}
            onClick={() => {
              const t = tabCtx.tab;
              setTabCtx(null);
              closeTabsToRight(t.id);
            }}
          >
            Close to the right
          </button>
          <button
            type="button"
            className="db-ctx-danger"
            disabled={!!busy}
            onClick={() => {
              setTabCtx(null);
              closeAllTabs();
            }}
          >
            Close all
          </button>
        </div>
      )}

      {confirmDeleteThread && (
        <ConfirmDialog
          title="Delete chat?"
          message={`"${confirmDeleteThread.title || 'Untitled chat'}" and its messages are deleted for good. This cannot be undone.`}
          confirmText="Delete"
          variant="danger"
          onYes={() => {
            const targetId = confirmDeleteThread.id;
            setConfirmDeleteThread(null);
            void chat?.deleteThread?.(targetId);
            if (targetId === threadId) {
              setThreadId('');
              write(storage + '.thread', '');
              void request('agent_context_clear', { threadId: targetId }).catch(() => {});
            }
          }}
          onNo={() => setConfirmDeleteThread(null)}
        />
      )}
    </>
  );
});
