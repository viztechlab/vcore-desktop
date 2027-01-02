import {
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
import CodeMirror from '@uiw/react-codemirror';
import { sql as sqlLanguage, SQLite, MySQL, PostgreSQL, MSSQL, StandardSQL } from '@codemirror/lang-sql';
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { diffLines } from 'diff';
import {
  Activity,
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Database,
  ExternalLink,
  Eye,
  FileCode2,
  Folder,
  FolderOpen,
  FolderTree,
  FunctionSquare,
  GitCommitHorizontal,
  GitCompareArrows,
  History,
  KeyRound,
  LayoutDashboard,
  Link2,
  ListFilter,
  ListTree,
  Maximize2,
  MessageSquarePlus,
  Network,
  PanelRightClose,
  Pencil,
  Pin,
  Play,
  PlaySquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Star,
  Table2,
  Terminal,
  Trash2,
  TriangleAlert,
  Type,
  Undo2,
  Waypoints,
  X,
  Zap,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ExplorerPanel } from '../components/ExplorerPanel';
import { ThreadPicker } from '../rooms/ThreadPicker';
import { sortedCopy } from '../lib/array-order';
import { useKeyedState } from '../lib/use-keyed-state';
import { useCommittedRef } from '../lib/use-committed-ref';
import type { ThreadDto } from '../lib/api';
import { Action, Choice, Dialog, Field } from './Controls';
import { DbEngineIcon } from './DbIcons';
import { GridView } from './GridView';
import { SimpleDiff } from './SimpleDiff';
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
  type Grid,
  type HistoryItem,
  type Output,
  type Source,
  type StudioChat,
} from './model';
import {
  applyParameters,
  extractParameters,
  fuzzyScore,
  inferEditableObject,
  scriptObjectSql,
  splitStatements,
  statementAtCursor,
  type ParamToken,
  type ParamValue,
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

const groups = [
  ['table', 'Tables', Table2],
  ['view', 'Views', Eye],
  ['procedure', 'Procedures', Terminal],
  ['function', 'Functions', FunctionSquare],
  ['index', 'Indexes', ListTree],
  ['trigger', 'Triggers', Zap],
] as const;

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
) {
  const bar = e.currentTarget as HTMLElement,
    box = bar.parentElement!;
  const size = axis === 'x' ? box.offsetWidth : box.offsetHeight;
  const start = axis === 'x' ? e.clientX : e.clientY;
  const root = box.closest<HTMLElement>('.db-studio')!;
  let latest = size;
  bar.classList.add('db-dragging');
  bar.setPointerCapture(e.pointerId);
  const move = (p: globalThis.PointerEvent) => {
    latest = Math.round(
      Math.max(min, Math.min(max, size + dir * ((axis === 'x' ? p.clientX : p.clientY) - start))),
    );
    root.style.setProperty(key, latest + 'px');
  };
  bar.addEventListener('pointermove', move);
  bar.addEventListener(
    'lostpointercapture',
    () => {
      bar.removeEventListener('pointermove', move);
      bar.classList.remove('db-dragging');
      onCommit?.(key, latest);
    },
    { once: true },
  );
}

export function Workbench({
  source,
  storage,
  sources,
  actions,
  left,
  ai,
  setAI,
  chat,
  onResize,
  onSwitchSource,
}: Props) {
  const [tabs, setTabs] = useState<Tab[]>(() => {
    const saved = read<Draft[]>(storage + '.tabs', []);
    return saved.length ? saved : [fresh(source)];
  });
  const [activeId, activate] = useState(() => read(storage + '.active', tabs[0].id));
  const tab = tabs.find((x) => x.id === activeId) || tabs[0];

  const [objects, setObjects] = useState<DbObject[]>([]);
  const [selectedObjKey, setSelectedObjKey] = useState('');
  const [explorerCtx, setExplorerCtx] = useState<{
    x: number;
    y: number;
    obj: DbObject;
    subOpen?: boolean;
  } | null>(null);
  const explorerCtxRef = useRef<HTMLDivElement | null>(null);
  const [search, filter] = useState('');
  const [expanded, toggle] = useState<string[]>(['table', 'procedure']);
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
  const [review, setReview] = useState<Run>();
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
  const reviewRef = useCommittedRef(reviewChanges);
  const tabsRef = useCommittedRef(tabs);

  function toggleReviewChanges() {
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
  }

  function acceptAiEdit(tabId: string) {
    setAiEdits((prev) => {
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setTabs((ts) => ts.map((t) => (t.id === tabId ? { ...t, prior: undefined } : t)));
  }

  function undoAiEdit(tabId: string) {
    const edit = aiEdits[tabId];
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
  }

  // Manual transaction state (for writable SQLite copies/files, PostgreSQL, MySQL)
  const [txId, setTxId] = useState('');
  const canManualTx =
    (source.kind === 'sqlite' && !!source.writable) ||
    source.kind === 'postgres' ||
    source.kind === 'mysql';

  // Bind parameters dialog state
  const [paramPrompt, setParamPrompt] = useState<{
    run: Run;
    tokens: ParamToken[];
    values: Record<string, ParamValue>;
  } | null>(null);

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

  const activeObject = objects.find((o) => objectKey(o) === tab.table);
  const inferredObject = useMemo(
    () => (activeObject ? undefined : inferEditableObject(tab.last || tab.sql, objects)),
    [activeObject, tab.last, tab.sql, objects],
  );
  const activeAiEdit = aiEdits[tab.id];
  const tables = useMemo(() => objects.filter((o) => o.type === 'table'), [objects]);
  const { indexesByTable, triggersByTable } = useMemo(() => {
    const idxMap = new Map<string, DbObject[]>();
    const trgMap = new Map<string, DbObject[]>();
    for (const o of objects) {
      if (o.type !== 'index' && o.type !== 'trigger') continue;
      const tbl = (o.table || '').trim();
      if (!tbl) continue;
      const map = o.type === 'index' ? idxMap : trgMap;
      const keys = [tbl.toLowerCase()];
      if (o.schema) keys.push(`${o.schema}.${tbl}`.toLowerCase());
      for (const k of keys) {
        const arr = map.get(k);
        if (arr) arr.push(o);
        else map.set(k, [o]);
      }
    }
    return { indexesByTable: idxMap, triggersByTable: trgMap };
  }, [objects]);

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
    return [
      EditorView.lineWrapping,
      highlight,
      sqlLanguage({
        dialect: {
          local: SQLite,
          sqlite: SQLite,
          postgres: PostgreSQL,
          mysql: MySQL,
          sqlserver: MSSQL,
          odbc: StandardSQL,
        }[source.kind],
        schema: sqlSchema,
        defaultSchema,
      }),
    ];
  }, [source.kind, source.database, objects]);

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
    const payload = tabs.map(({ id, name, sql, table, map, page, where, sort, filters, filterMode }) => ({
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
    }));
    write(storage + '.tabs', payload);
    write(storage + '.active', tab.id);
    write(storage + '.saved', saved);
    write(storage + '.pins', pins);
    write(storage + '.dash', dashCards);
    if (hydratedRef.current) {
      void statePut(storage + '.tabs', payload);
      void statePut(storage + '.active', tab.id);
      void statePut(storage + '.saved', saved);
      void statePut(storage + '.pins', pins);
      void statePut(storage + '.dash', dashCards);
    }
  }, [storage, tabs, tab.id, saved, pins, dashCards]);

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

  function patch(data: Partial<Tab>, key = tab.id) {
    setTabs((ts) => ts.map((t) => (t.id === key ? { ...t, ...data } : t)));
  }

  function add(data: Partial<Tab> = {}) {
    const entry = { id: uuid(), name: 'Query ' + (tabs.length + 1), sql: '', ...data };
    setTabs((ts) => [...ts, entry]);
    activate(entry.id);
    show('');
    return entry;
  }

  function close(t: Tab) {
    const remaining = tabs.filter((x) => x.id !== t.id);
    if (!remaining.length) remaining.push({ id: uuid(), name: 'Query 1', sql: '' });
    setTabs(remaining);
    if (tab.id === t.id) activate(remaining.at(-1)!.id);
  }

  function togglePin(key: string) {
    setPins((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [key, ...prev]));
  }

  // Close explorer context menu on outside mousedown or Escape
  useEffect(() => {
    if (!explorerCtx) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (explorerCtxRef.current && !explorerCtxRef.current.contains(e.target as Node)) {
        setExplorerCtx(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExplorerCtx(null);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [explorerCtx]);

  function openExplorerMenu(e: ReactMouseEvent, o: DbObject) {
    e.preventDefault();
    e.stopPropagation();
    const key = objectKey(o);
    setSelectedObjKey(`${o.type}:${key}`);
    const x = Math.min(e.clientX, window.innerWidth - 240);
    const y = Math.min(e.clientY, window.innerHeight - 320);
    setExplorerCtx({ x: Math.max(8, x), y: Math.max(8, y), obj: o, subOpen: false });
  }

  function runScriptAction(o: DbObject, action: ScriptAction, autoRun = false) {
    const sql = scriptObjectSql(source, o, action);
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
    setExplorerCtx(null);
    if (autoRun) {
      if (isFile(source)) void execute({ sql, tab: next });
      else confirmRun({ tab: next, sql });
    }
  }

  function openObject(o: DbObject) {
    const name = objectKey(o);
    if (['index', 'trigger', 'procedure', 'function'].includes(o.type)) {
      setInspectObj(o);
      show('definition');
      return;
    }
    const existing = tabs.find((x) => x.table === name);
    if (existing) {
      if (!existing.out && isFile(source)) void execute({ sql: existing.sql, tab: existing });
      activate(existing.id);
      return;
    }
    const next = add({ name, table: name, sql: browse(source, o) });
    if (isFile(source)) void execute({ sql: next.sql, tab: next });
    else confirmRun({ tab: next, sql: next.sql });
  }

  function openRelated(targetTable: string, col: string, value: Cell) {
    const targetObj = objects.find(
      (o) => (o.type === 'table' || o.type === 'view') && (o.name === targetTable || objectKey(o) === targetTable),
    );
    if (!targetObj) {
      note(`Referenced table "${targetTable}" is not visible in this catalog.`);
      return;
    }
    const where = eqPredicate(source, col, value);
    const sql = browse(source, targetObj, 0, where);
    const next = add({
      name: `${targetObj.name} (${col}=${value === null ? 'NULL' : String(value).slice(0, 14)})`,
      table: objectKey(targetObj),
      sql,
      where,
      page: 0,
    });
    if (isFile(source)) void execute({ sql, tab: next });
    else confirmRun({ tab: next, sql });
  }

  function stop() {
    if (task.current) void request('stop', { runId: task.current }).catch((e) => note(errorText(e)));
  }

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

  async function execute(run: Run, writeMode = false) {
    if (task.current) {
      note('Stop the current run before starting another.');
      return;
    }
    setReview(undefined);
    const runId = uuid();
    task.current = runId;
    running(run.tab.id);
    note('');
    try {
      const out = await request<Output>('query', {
        source,
        sql: run.sql,
        runId,
        write: writeMode,
        confirmed: true,
        singleRow: run.singleRow,
        txId: txId || undefined,
        params: run.params?.length ? run.params : undefined,
      });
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
      void historyAdd(source.id, entry);

      if (run.refresh) {
        const next = await request<Output>('query', {
          source,
          sql: run.tab.sql,
          runId: uuid(),
          confirmed: true,
          txId: txId || undefined,
        });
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
      if (writeMode || (!isFile(source) && !run.tab.table)) void refresh();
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
      void historyAdd(source.id, entry);
    } finally {
      task.current = '';
      running('');
    }
  }

  function confirmRun(run: Run) {
    if (!run.sql.trim()) {
      note('Enter SQL first.');
      return;
    }
    // Prompt for parameters if placeholders exist and haven't been bound yet
    if (!run.params && !run.tab.table) {
      const tokens = extractParameters(run.sql);
      if (tokens.length) {
        const defaults: Record<string, ParamValue> = {};
        for (const t of tokens) defaults[t.key] = { value: '', type: 'string' };
        setParamPrompt({ run, tokens, values: defaults });
        return;
      }
    }
    if (!isFile(source) || (source.writable && (!run.tab.table || run.singleRow || run.refresh))) {
      setReview(run);
    } else {
      void execute(run);
    }
  }

  function submitParameters() {
    if (!paramPrompt) return;
    try {
      const prepared = applyParameters(paramPrompt.run.sql, paramPrompt.values, isFile(source));
      const nextRun: Run = { ...paramPrompt.run, sql: prepared.sql, params: prepared.params };
      setParamPrompt(null);
      if (!isFile(source) || source.writable) setReview(nextRun);
      else void execute(nextRun);
    } catch (e) {
      note(errorText(e));
    }
  }

  function selectedSql(mode: 'smart' | 'all' = 'smart') {
    const view = editor.current;
    const sel = view?.state.selection.main;
    if (!tab.table && view && sel && !sel.empty) {
      return view.state.sliceDoc(sel.from, sel.to);
    }
    if (mode === 'smart' && !tab.table && view && sel) {
      return statementAtCursor(tab.sql, sel.head, source.kind);
    }
    return tab.sql;
  }

  function runEditor(plan = false, mode: 'smart' | 'all' = 'smart') {
    const q = selectedSql(mode);
    const prefix = isFile(source) ? 'EXPLAIN QUERY PLAN ' : 'EXPLAIN ';
    confirmRun({ sql: plan ? prefix + q : q, tab, plan });
  }

  const stmtCount = useMemo(
    () => (tab.table || tab.map ? 0 : splitStatements(tab.sql, source.kind).length),
    [tab.sql, tab.table, tab.map, source.kind],
  );

  useImperativeHandle(actions, () => (name: string) => {
    maximize(false);
    if (name === 'query') add();
    else if (name === 'quicksearch') {
      setQsQuery('');
      setQsIdx(0);
      show('quicksearch');
    } else if (name === 'map') {
      const existing = tabs.find((x) => x.map);
      if (existing) activate(existing.id);
      else add({ name: 'Schema map', map: true });
    } else {
      exportGrid(tab.out?.results[0]);
      if (name === 'builder') setAlterTarget(undefined);
      show(name);
    }
  });

  function flip(key: string) {
    toggle((keys) => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]));
  }

  function promptAI(goal: string) {
    const schema = objects
      .filter((o) => context.includes(objectKey(o)))
      .map((o) => {
        if (o.type === 'procedure' || o.type === 'function') {
          return `${o.type.toUpperCase()} ${objectKey(o)}(${o.params || ''})\n${o.ddl || ''}`;
        }
        return objectKey(o) + ' (' + o.cols.map((c) => c.name + ' ' + c.type + (c.pk ? ' PK' : '')).join(', ') + ')';
      })
      .join('\n\n');
    chat?.insert(
      [
        goal +
          ' for ' +
          source.engine +
          '. Use the Database Studio sql_* tools to inspect schema, update the query tab, or execute SQL when permitted.',
        schema ? 'Selected schema:\n' + schema : '',
        tab.map ? '' : 'SQL draft:\n' + selectedSql('all'),
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
  }

  const [threadId, bindThread] = useState(() => read(storage + '.thread', ''));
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
  const savedThread = aiThreads.find((t) => t.id === threadId) ?? null;
  const activeChatThread = chatReady ? savedThread : null;

  async function openAssistant(targetId = threadId) {
    if (!chat || opening) return;
    if (targetId && chat.openThread && aiThreads.some((t) => t.id === targetId)) {
      chat.openThread(targetId);
      bindThread(targetId);
      write(storage + '.thread', targetId);
      return;
    }
    setOpening(true);
    try {
      const id = await chat.start(targetId, source.name);
      bindThread(id);
      write(storage + '.thread', id);
    } catch (error) {
      note(errorText(error));
    } finally {
      setOpening(false);
    }
  }

  async function startNewConversation() {
    if (!chat || opening) return;
    setOpening(true);
    try {
      const id = chat.createNew
        ? await chat.createNew(source.name)
        : await chat.start('', source.name);
      bindThread(id);
      write(storage + '.thread', id);
    } catch (error) {
      note(errorText(error));
    } finally {
      setOpening(false);
    }
  }

  function selectThread(id: string) {
    if (!chat) return;
    if (chat.openThread) {
      chat.openThread(id);
      bindThread(id);
      write(storage + '.thread', id);
      return;
    }
    void openAssistant(id);
  }

  // Register live Database Studio context with Rust so sql_* agent tools are scoped ONLY to this session.
  useEffect(() => {
    if (!chatReady || !threadId) return;
    void request('agent_context', {
      threadId,
      source,
      sources: sources.map((s) => ({
        id: s.id,
        name: s.name,
        kind: s.kind,
        engine: s.engine,
        env: s.env,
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
  }, [chatReady, threadId, source, sources, tabs, tab.id]);

  // Clear active Database Studio context on unmount so sql_* tools never leak outside Database Studio.
  useEffect(() => {
    const activeTid = threadId;
    return () => {
      if (activeTid) void request('agent_context_clear', { threadId: activeTid }).catch(() => {});
    };
  }, [threadId]);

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
        setTabs((ts) =>
          ts.map((t) =>
            t.id === detail.tabId
              ? {
                  ...t,
                  out: detail.output,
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

  function pinChartToDashboard(cfg: { chartKind: ChartKind; labelCol: number; metricCol: number; agg: AggKind }) {
    const card: DashboardCard = {
      id: uuid(),
      title: tab.name,
      sql: tab.last || tab.sql,
      ...cfg,
    };
    setDashCards((prev) => [card, ...prev]);
    if (tab.out?.results[0]) {
      setDashGrids((prev) => ({ ...prev, [card.id]: tab.out!.results[0] }));
    }
    note(`Pinned "${tab.name}" chart to Dashboard.`);
  }

  type QuickItem =
    | { id: string; kind: string; title: string; sub: string; action: 'object'; obj: DbObject }
    | { id: string; kind: string; title: string; sub: string; action: 'saved'; draft: Draft }
    | { id: string; kind: string; title: string; sub: string; action: 'conn'; connId: string };

  const qsItems = useMemo(() => {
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
  }, [objects, saved, sources, source.id, qsQuery]);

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

  const pinnedObjects = useMemo(
    () => pins.map((k) => objects.find((o) => objectKey(o) === k)).filter((o): o is DbObject => !!o),
    [pins, objects],
  );

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return q
      ? history.filter((h) => h.sql.toLowerCase().includes(q) || h.name.toLowerCase().includes(q))
      : history;
  }, [history, historySearch]);

  const latest = tab.out?.results[0];

  return (
    <>
      <div
        className="db-main"
        onKeyDown={(e) => {
          if ((e.target as HTMLElement).closest('.db-editor')) {
            if (e.key === 'F5' || (e.ctrlKey && e.shiftKey && e.key === 'Enter')) {
              e.preventDefault();
              if (!busy) runEditor(false, 'all');
            } else if (e.ctrlKey && e.key === 'Enter') {
              e.preventDefault();
              if (!busy) runEditor(false, 'smart');
            }
          }
        }}
      >
        {left && !focus && (
          <aside className="db-explorer">
            <div className="db-bar">
              <strong>Explorer</strong>
              <span className="grow" />
              <Action
                icon={RefreshCw}
                title="Refresh schema"
                disabled={loading}
                click={() => {
                  load(true);
                  void refresh();
                }}
              />
              <Action
                icon={Plus}
                title="Table designer"
                click={() => {
                  setAlterTarget(undefined);
                  show('builder');
                }}
              />
            </div>
            <label className="db-search">
              <Search size={13} />
              <input value={search} placeholder="Filter objects or columns..." onChange={(e) => filter(e.target.value)} />
            </label>
            <div className="db-scroll db-tree">
              {loading && <p className="db-muted p-2">Loading schema...</p>}
              {pinnedObjects.length > 0 && !search && (
                <div className="db-pin-group">
                  <div className="db-pin-heading">
                    <Pin size={11} /> Pinned
                  </div>
                  {pinnedObjects.map((o) => {
                    const key = objectKey(o);
                    const selId = `${o.type}:${key}`;
                    return (
                      <div
                        key={'pin:' + selId}
                        className={'db-leaf ' + (selectedObjKey === selId ? 'db-active' : '')}
                        onContextMenu={(e) => openExplorerMenu(e, o)}
                      >
                        <Action
                          icon={Table2}
                          title={`${key} (right-click for actions)`}
                          click={() => setSelectedObjKey(selId)}
                        >
                          <span className="truncate">{key}</span>
                        </Action>
                        <button
                          type="button"
                          className="db-pin-btn db-pinned"
                          title="Unpin"
                          onClick={() => togglePin(key)}
                        >
                          <Pin size={10} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              {groups.map(([kind, name, Icon]) => {
                const q = search.trim().toLowerCase();
                const list = objects.filter(
                  (o) =>
                    o.type === kind &&
                    (!q ||
                      objectKey(o).toLowerCase().includes(q) ||
                      o.cols.some((c) => c.name.toLowerCase().includes(q))),
                );
                const open = !!q || expanded.includes(kind);
                return (
                  <div key={kind}>
                    <Action label={name} icon={open ? ChevronDown : ChevronRight} click={() => flip(kind)}>
                      <small>{list.length}</small>
                    </Action>
                    {open &&
                      list.map((o) => {
                        const key = objectKey(o);
                        const selId = `${kind}:${key}`;
                        const isPinned = pins.includes(key);
                        const lookupKey = key.toLowerCase();
                        const bareKey = o.name.toLowerCase();
                        const tblIndexes =
                          o.type === 'table'
                            ? indexesByTable.get(lookupKey) || indexesByTable.get(bareKey) || []
                            : [];
                        const tblTriggers =
                          o.type === 'table' || o.type === 'view'
                            ? triggersByTable.get(lookupKey) || triggersByTable.get(bareKey) || []
                            : [];
                        const routineParams =
                          (o.type === 'procedure' || o.type === 'function') && o.params
                            ? o.params
                                .split(',')
                                .map((s) => s.trim())
                                .filter(Boolean)
                            : [];
                        const canExpand =
                          o.type === 'table' ||
                          (o.type === 'view' && (o.cols.length > 0 || tblTriggers.length > 0)) ||
                          routineParams.length > 0;
                        const colMatch = !!q && o.cols.some((c) => c.name.toLowerCase().includes(q));
                        const nodeExpanded = expanded.includes(selId) || colMatch;
                        const fkCols = new Set(o.links.map((l) => l.from.toLowerCase()));
                        const pkList = o.cols.filter((c) => c.pk);
                        const keyCount = pkList.length + o.links.length;
                        const colsFolderId = `${selId}::columns`;
                        const keysFolderId = `${selId}::keys`;
                        const idxFolderId = `${selId}::indexes`;
                        const trgFolderId = `${selId}::triggers`;
                        const paramsFolderId = `${selId}::params`;
                        const showCols = expanded.includes(colsFolderId) || colMatch;
                        const showKeys = expanded.includes(keysFolderId);
                        const showIdx = expanded.includes(idxFolderId);
                        const showTrg = expanded.includes(trgFolderId);
                        const showParams = expanded.includes(paramsFolderId);

                        return (
                          <div key={selId}>
                            <div
                              className={'db-leaf ' + (selectedObjKey === selId ? 'db-active' : '')}
                              onContextMenu={(e) => openExplorerMenu(e, o)}
                            >
                              <Action
                                icon={nodeExpanded ? ChevronDown : ChevronRight}
                                disabled={!canExpand}
                                title={canExpand ? 'Expand ' + key : key}
                                click={() => flip(selId)}
                              />
                              <Action
                                icon={Icon}
                                title={(o.params ? `${key}(${o.params})` : key) + ' (right-click for actions)'}
                                click={() => setSelectedObjKey(selId)}
                                onDoubleClick={() => {
                                  if (canExpand) flip(selId);
                                }}
                              >
                                <span className="truncate">{key}</span>
                              </Action>
                              <button
                                type="button"
                                className={'db-pin-btn' + (isPinned ? ' db-pinned' : '')}
                                title={isPinned ? 'Unpin' : 'Pin to top'}
                                onClick={() => togglePin(key)}
                              >
                                <Pin size={10} />
                              </button>
                            </div>
                            {nodeExpanded && (o.type === 'table' || o.type === 'view') && (
                              <div className="db-subfolders">
                                <button
                                  type="button"
                                  className="db-subfolder"
                                  onClick={() => flip(colsFolderId)}
                                >
                                  {showCols ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                                  <Folder size={12} className="db-folder-icon" />
                                  <span>Columns</span>
                                  <small>{o.cols.length}</small>
                                </button>
                                {showCols &&
                                  o.cols.map((c) => {
                                    const isFk = fkCols.has(c.name.toLowerCase());
                                    return (
                                      <div
                                        key={c.name}
                                        className="db-col db-col-nested"
                                        title={`${c.name} ${c.type}${c.pk ? ' (PK)' : ''}${isFk ? ' (FK)' : ''}${c.nullable === false ? ' NOT NULL' : ''}`}
                                      >
                                        {c.pk ? (
                                          <KeyRound size={11} className="db-icon-pk" />
                                        ) : isFk ? (
                                          <Link2 size={11} className="db-icon-fk" />
                                        ) : (
                                          <Type size={11} />
                                        )}
                                        <span className="truncate">{c.name}</span>
                                        <small>{c.type}</small>
                                      </div>
                                    );
                                  })}

                                {o.type === 'table' && (source.kind !== 'odbc' || keyCount > 0) && (
                                  <>
                                    <button
                                      type="button"
                                      className="db-subfolder"
                                      onClick={() => flip(keysFolderId)}
                                    >
                                      {showKeys ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                                      <Folder size={12} className="db-folder-icon" />
                                      <span>Keys</span>
                                      <small>{keyCount}</small>
                                    </button>
                                    {showKeys && (
                                      <>
                                        {pkList.map((c) => (
                                          <div key={'pk:' + c.name} className="db-col db-col-nested">
                                            <KeyRound size={11} className="db-icon-pk" />
                                            <span className="truncate">{c.name}</span>
                                            <small>PK</small>
                                          </div>
                                        ))}
                                        {o.links.map((l) => (
                                          <div
                                            key={`fk:${l.from}:${l.table}:${l.to || ''}`}
                                            className="db-col db-col-nested"
                                            title={`${l.from} -> ${l.table}${l.to ? '.' + l.to : ''}`}
                                          >
                                            <Link2 size={11} className="db-icon-fk" />
                                            <span className="truncate">{l.from}</span>
                                            <small>{`-> ${l.table}`}</small>
                                          </div>
                                        ))}
                                        {keyCount === 0 && (
                                          <div className="db-col db-col-nested db-muted">No keys</div>
                                        )}
                                      </>
                                    )}
                                  </>
                                )}

                                {o.type === 'table' && source.kind !== 'odbc' && (
                                  <>
                                    <button
                                      type="button"
                                      className="db-subfolder"
                                      onClick={() => flip(idxFolderId)}
                                    >
                                      {showIdx ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                                      <Folder size={12} className="db-folder-icon" />
                                      <span>Indexes</span>
                                      <small>{tblIndexes.length}</small>
                                    </button>
                                    {showIdx &&
                                      (tblIndexes.length ? (
                                        tblIndexes.map((idx) => (
                                          <div
                                            key={'idx:' + objectKey(idx)}
                                            className="db-col db-col-nested db-col-clickable"
                                            title={`${idx.name} (right-click for actions)`}
                                            onContextMenu={(e) => openExplorerMenu(e, idx)}
                                          >
                                            <KeyRound size={11} />
                                            <span className="truncate">{idx.name}</span>
                                            <small>IDX</small>
                                          </div>
                                        ))
                                      ) : (
                                        <div className="db-col db-col-nested db-muted">No indexes</div>
                                      ))}
                                  </>
                                )}

                                {(o.type === 'table' && source.kind !== 'odbc') || tblTriggers.length > 0 ? (
                                  <>
                                    <button
                                      type="button"
                                      className="db-subfolder"
                                      onClick={() => flip(trgFolderId)}
                                    >
                                      {showTrg ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                                      <Folder size={12} className="db-folder-icon" />
                                      <span>Triggers</span>
                                      <small>{tblTriggers.length}</small>
                                    </button>
                                    {showTrg &&
                                      (tblTriggers.length ? (
                                        tblTriggers.map((trg) => (
                                          <div
                                            key={'trg:' + objectKey(trg)}
                                            className="db-col db-col-nested db-col-clickable"
                                            title={`${trg.name} (right-click for actions)`}
                                            onContextMenu={(e) => openExplorerMenu(e, trg)}
                                          >
                                            <Zap size={11} />
                                            <span className="truncate">{trg.name}</span>
                                            <small>TRG</small>
                                          </div>
                                        ))
                                      ) : (
                                        <div className="db-col db-col-nested db-muted">No triggers</div>
                                      ))}
                                  </>
                                ) : null}
                              </div>
                            )}
                            {nodeExpanded && routineParams.length > 0 && (
                              <div className="db-subfolders">
                                <button
                                  type="button"
                                  className="db-subfolder"
                                  onClick={() => flip(paramsFolderId)}
                                >
                                  {showParams ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                                  <Folder size={12} className="db-folder-icon" />
                                  <span>Parameters</span>
                                  <small>{routineParams.length}</small>
                                </button>
                                {showParams &&
                                  routineParams.map((p) => (
                                    <div key={p} className="db-col db-col-nested">
                                      <Type size={11} />
                                      <span className="truncate">{p}</span>
                                    </div>
                                  ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>
                );
              })}
            </div>
            <div className="db-library">
              <Action label="Saved queries" icon={Star} click={() => show('saved')}>
                <small>{saved.length}</small>
              </Action>
              <Action
                label="Query history"
                icon={History}
                click={() => {
                  show('history');
                  void historyList(source.id, '', 150).then((items) => {
                    if (items.length) setHistory(items);
                  });
                }}
              >
                <small>{history.length}</small>
              </Action>
              <Action label="Dashboard" icon={LayoutDashboard} click={() => show('dashboard')}>
                <small>{dashCards.length}</small>
              </Action>
            </div>
            <div className="db-split" onPointerDown={(e) => drag(e, 'x', '--db-left', 185, 420, 1, onResize)} />
          </aside>
        )}

        <section className="db-center">
          <div className="db-tabs">
            {tabs.map((t) => (
              <div className={tab.id === t.id ? 'db-current' : ''} key={t.id}>
                <Action
                  icon={t.map ? Network : t.table ? Table2 : FileCode2}
                  title={aiEdits[t.id] ? `${t.name} (AI edit pending review)` : t.name}
                  click={() => activate(t.id)}
                >
                  {aiEdits[t.id] && <span className="db-tab-ai-dot" aria-label="AI edit pending" />}
                  <span className="truncate">
                    {t.name}
                    {!t.map && !t.table ? '.sql' : ''}
                  </span>
                </Action>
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
            ))}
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
                  title={busy ? 'Stop query' : 'Run selection or tab (Ctrl+Enter)'}
                  click={() => (busy ? stop() : runEditor(false, 'smart'))}
                />
                {!tab.table && stmtCount > 1 && (
                  <Action
                    icon={PlaySquare}
                    label={`Run all (${stmtCount})`}
                    title="Run all statements in tab (F5 / Ctrl+Shift+Enter)"
                    disabled={!!busy}
                    click={() => runEditor(false, 'all')}
                  />
                )}
                {tab.table ? (
                  <>
                    <Action icon={Code2} label="Open SQL" click={() => add({ sql: tab.sql })} />
                    <Action
                      icon={ListTree}
                      label="Structure"
                      click={() => {
                        setInspectObj(activeObject || null);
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
                        void import('sql-formatter')
                          .then(({ format }) =>
                            patch({
                              prior: tab.sql,
                              sql: format(tab.sql, { language: languages[source.kind], keywordCase: 'upper' }),
                            }),
                          )
                          .catch((e) => note(errorText(e)));
                      }}
                    />
                    {source.kind !== 'sqlserver' && source.kind !== 'odbc' && (
                      <Action icon={Waypoints} label="Explain" disabled={!!busy} click={() => runEditor(true, 'smart')} />
                    )}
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
                <div className="db-editor">
                  <div className="db-editor-split">
                    <div className="db-editor-code">
                      <CodeMirror
                        key={`${source.id}:${source.database || ''}:${tab.id}`}
                        height="100%"
                        theme="none"
                        value={tab.sql}
                        extensions={extensions}
                        onCreateEditor={(v) => (editor.current = v)}
                        onChange={(value) => patch({ sql: value })}
                        basicSetup={{ foldGutter: false, highlightActiveLineGutter: false }}
                      />
                    </div>
                    {activeAiEdit && (
                      <div className="db-diff-pane">
                        <div className="db-diff-bar">
                          <TriangleAlert size={12} />
                          <strong className="grow">AI edit</strong>
                          <Action
                            icon={Check}
                            label="Accept"
                            primary
                            title="Accept AI changes"
                            click={() => acceptAiEdit(tab.id)}
                          />
                          <Action
                            icon={RotateCcw}
                            label="Undo"
                            title="Undo AI changes and restore previous SQL"
                            click={() => undoAiEdit(tab.id)}
                          />
                        </div>
                        <div className="db-diff-body">
                          <SimpleDiff before={activeAiEdit.before} after={activeAiEdit.after} fill />
                        </div>
                      </div>
                    )}
                  </div>
                  <div
                    className="db-split db-horizontal"
                    onPointerDown={(e) => drag(e, 'y', '--db-editor', 85, innerHeight * 0.65, 1, onResize)}
                  />
                </div>
              )}

              {tab.error ? (
                <div className="db-error">
                  <strong>Query failed</strong>
                  <pre>{tab.error}</pre>
                  <Action label="Dismiss" click={() => patch({ error: '' })} />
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
                  disabled={!!busy}
                  where={tab.where}
                  sort={tab.sort}
                  initialFilters={tab.filters}
                  initialFilterMode={tab.filterMode}
                  openRelated={openRelated}
                  onPinChart={pinChartToDashboard}
                  exportRows={(g) => {
                    exportGrid(g);
                    show('export');
                  }}
                  change={(sql, singleRow) => confirmRun({ sql, tab, refresh: true, singleRow })}
                  browse={(sql, page, where, sort, filters, filterMode) =>
                    confirmRun({
                      sql,
                      tab: { ...tab, sql, page, where, sort, filters, filterMode },
                    })
                  }
                />
              ) : (
                <div className="db-empty">
                  <Database size={24} />
                  {busy === tab.id
                    ? 'Running...'
                    : tab.table
                      ? 'Load rows to browse this table.'
                      : 'Run a query to see results (Ctrl+Enter runs current statement, F5 runs all).'}
                </div>
              )}
            </>
          )}
        </section>

        {ai && !focus && chat && (
          <aside className="db-ai">
            <div className="db-split" onPointerDown={(e) => drag(e, 'x', '--db-right', 320, 720, -1, onResize)} />
            <div className="db-bar">
              <Sparkles size={14} />
              <strong>AI assistant</strong>
              <span className="grow" />
              <Action icon={PanelRightClose} title="Close assistant" click={() => setAI(false)} />
            </div>
            <div className="db-ai-body">
              <div className="db-threadbar">
                <ThreadPicker
                  threads={aiThreads}
                  activeId={chatReady ? threadId : null}
                  projects={chat.projects ?? []}
                  placeholder={aiThreads.length ? 'Select conversation...' : 'No conversation yet'}
                  onPick={(id) => selectThread(id)}
                  onRename={(id, t) => chat.renameThread?.(id, t)}
                  onDelete={(t) => setConfirmDeleteThread(t)}
                  disabled={opening}
                />
                {chatReady && chat.openPreviewFile && chat.addFileToChat && (
                  <button
                    type="button"
                    className={'db-iconbtn' + (filesOpen ? ' chosen' : '')}
                    title={filesOpen ? 'Hide workspace files' : 'Show workspace files'}
                    aria-label={filesOpen ? 'Hide workspace files' : 'Show workspace files'}
                    aria-pressed={filesOpen || undefined}
                    onClick={() => setFilesOpen((v) => !v)}
                  >
                    <FolderTree size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className="db-iconbtn"
                  title="New conversation"
                  aria-label="New conversation"
                  disabled={opening}
                  onClick={() => void startNewConversation()}
                >
                  <MessageSquarePlus size={14} />
                </button>
                {chat.refreshThreads && (
                  <button
                    type="button"
                    className="db-iconbtn"
                    title="Reload conversations"
                    aria-label="Reload conversations"
                    onClick={() => chat.refreshThreads?.()}
                  >
                    <RefreshCw size={14} />
                  </button>
                )}
                {chatReady && chat.openFullChat && (
                  <button
                    type="button"
                    className="db-iconbtn"
                    title="Open in full chat"
                    aria-label="Open in full chat"
                    onClick={() => chat.openFullChat?.(threadId)}
                  >
                    <ExternalLink size={14} />
                  </button>
                )}
              </div>
              {chatReady ? (
                <>
                  <div className="db-bar">
                    <Action label={'Context (' + context.length + ')'} click={() => show('context')} />
                    <Action label="Explain" click={() => promptAI('Explain this SQL')} />
                    <Action label="Optimize" click={() => promptAI('Optimize the query')} />
                    <Action label="Generate" click={() => promptAI('Generate a query')} />
                    {chat.suggestion && (
                      <Action
                        label="Review SQL"
                        primary
                        click={() => {
                          suggest(chat.suggestion);
                          show('diff');
                        }}
                      />
                    )}
                  </div>
                  <div className="flex flex-col min-h-0 flex-1 min-w-0">{chat.render()}</div>
                </>
              ) : (
                <div className="db-empty">
                  <p>
                    Pick an existing conversation above or start a new one for {source.name}. Database Studio tools
                    attach automatically while this workspace is open.
                  </p>
                  <div className="db-row">
                    {savedThread ? (
                      <>
                        <Action
                          primary
                          label={'Resume "' + (savedThread.title || 'conversation') + '"'}
                          disabled={opening}
                          click={() => void openAssistant(savedThread.id)}
                        />
                        <Action
                          label="New conversation"
                          disabled={opening}
                          click={() => void startNewConversation()}
                        />
                      </>
                    ) : (
                      <Action
                        primary
                        label="New conversation"
                        disabled={opening}
                        click={() => void startNewConversation()}
                      />
                    )}
                  </div>
                </div>
              )}
              {filesOpen && chatReady && chat.openPreviewFile && chat.addFileToChat && (
                <div className="db-ai-files">
                  <ExplorerPanel
                    threadId={threadId}
                    workspaceKey={activeChatThread?.workspaceKey || threadId}
                    onOpenFile={(path) => chat.openPreviewFile?.(path, threadId)}
                    onAddToChat={(path) => chat.addFileToChat?.(path)}
                    agentActive={false}
                    notConnected={false}
                    onClose={() => setFilesOpen(false)}
                  />
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      <div className="db-footer">
        <DbEngineIcon engine={source.engine} kind={source.kind} size={13} />
        {source.name} · {source.engine}
        {txId && <span className="db-tx-badge">MANUAL TX ACTIVE</span>}
        <span className="grow" />
        {busy && <Activity size={12} />} {busy ? 'Running' : objects.length + ' objects'} ·{' '}
        {isFile(source) ? '15 s' : '30 s'} · 1,000 grid / 500k stream export · Ctrl+P search
      </div>

      {paramPrompt && (
        <Dialog title="Bind SQL parameters" close={() => setParamPrompt(null)}>
          <p className="db-muted">Provide typed values for the placeholders detected in your statement.</p>
          {paramPrompt.tokens.map((t) => {
            const val = paramPrompt.values[t.key] || { value: '', type: 'string' };
            return (
              <div key={t.key} className="db-row">
                <Field
                  label={t.label}
                  value={val.value}
                  placeholder={val.type === 'null' ? 'NULL' : 'Enter value...'}
                  set={(v) =>
                    setParamPrompt({
                      ...paramPrompt,
                      values: { ...paramPrompt.values, [t.key]: { ...val, value: v } },
                    })
                  }
                />
                <Choice
                  value={val.type}
                  options={['string', 'number', 'boolean', 'null']}
                  set={(type) =>
                    setParamPrompt({
                      ...paramPrompt,
                      values: {
                        ...paramPrompt.values,
                        [t.key]: { ...val, type: type as ParamValue['type'] },
                      },
                    })
                  }
                />
              </div>
            );
          })}
          <div className="db-row">
            <Action label="Cancel" click={() => setParamPrompt(null)} />
            <span className="grow" />
            <Action primary icon={Play} label="Run with parameters" click={submitParameters} />
          </div>
        </Dialog>
      )}

      {review && (
        <Dialog title={'Review SQL on ' + source.name} close={() => setReview(undefined)}>
          <p>
            {txId
              ? 'This batch executes inside your active manual transaction. Click Commit or Rollback when ready.'
              : isFile(source)
                ? 'This batch runs in one transaction. Successful changes are committed to the selected file.'
                : 'This batch uses your database account permissions. Changes can commit immediately.'}
          </p>
          <p className="db-muted">
            {source.engine} · {source.path || source.dsn || [source.host, source.database].join(' / ')}
          </p>
          <pre>{review.sql}</pre>
          <div className="db-row">
            <Action label="Cancel" click={() => setReview(undefined)} />
            <span className="grow" />
            <Action
              primary
              disabled={!!busy}
              label="Run reviewed SQL"
              click={() => void execute(review, !!source.writable)}
            />
          </div>
        </Dialog>
      )}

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
                builder: alterTarget ? `Alter table · ${objectKey(alterTarget)}` : 'Table designer',
                quicksearch: 'Quick search (Ctrl+P)',
              } as Record<string, string>
            )[modal]
          }
          wide={['diff', 'compare', 'dashboard', 'builder', 'import', 'definition'].includes(modal)}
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

          {modal === 'definition' && (
            <>
              {inspectObj && (inspectObj.type === 'procedure' || inspectObj.type === 'function') && (
                <div className="db-row">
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
              {inspectObj && inspectObj.cols.length > 0 && (
                <div className="db-struct-cols">
                  {inspectObj.cols.map((c) => (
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
              )}
              <pre>
                {inspectObj?.ddl ||
                  inspectObj?.cols.map((c) => `${c.name} ${c.type}${c.pk ? ' PRIMARY KEY' : ''}`).join('\n') ||
                  'Definition unavailable.'}
              </pre>
            </>
          )}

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
                    save([...saved, { id: uuid(), name: title, sql: tab.sql }]);
                    patch({ name: title });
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
      {explorerCtx && (
        <div
          ref={explorerCtxRef}
          className="db-ctx-menu"
          style={{ left: explorerCtx.x, top: explorerCtx.y }}
          role="menu"
        >
          {explorerCtx.obj.type === 'table' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setExplorerCtx(null);
                  setAlterTarget(undefined);
                  show('builder');
                }}
              >
                <Plus size={12} /> New Table...
              </button>
              <button
                type="button"
                onClick={() => {
                  const o = explorerCtx.obj;
                  setExplorerCtx(null);
                  if (source.kind !== 'local') {
                    setAlterTarget(o);
                    show('builder');
                  } else {
                    setInspectObj(o);
                    show('definition');
                  }
                }}
              >
                <Pencil size={12} /> Design
              </button>
              <button
                type="button"
                onClick={() => runScriptAction(explorerCtx.obj, 'select_top', true)}
              >
                <Play size={12} /> Select Top 1000 Rows
              </button>
              <button
                type="button"
                onClick={() => {
                  const o = explorerCtx.obj;
                  setExplorerCtx(null);
                  openObject(o);
                }}
              >
                <Table2 size={12} /> Edit Top 200 Rows
              </button>
              <div className="db-ctx-sep" />
            </>
          )}
          {explorerCtx.obj.type === 'view' && (
            <>
              <button
                type="button"
                onClick={() => runScriptAction(explorerCtx.obj, 'select_top', true)}
              >
                <Play size={12} /> Select Top 1000 Rows
              </button>
              <button
                type="button"
                onClick={() => {
                  const o = explorerCtx.obj;
                  setExplorerCtx(null);
                  openObject(o);
                }}
              >
                <Eye size={12} /> Browse View Rows
              </button>
              <div className="db-ctx-sep" />
            </>
          )}
          {(explorerCtx.obj.type === 'procedure' || explorerCtx.obj.type === 'function') && (
            <>
              <button
                type="button"
                onClick={() => runScriptAction(explorerCtx.obj, 'execute', false)}
              >
                <Play size={12} />{' '}
                {explorerCtx.obj.type === 'procedure' ? 'Execute Stored Procedure...' : 'Call Function...'}
              </button>
              <button
                type="button"
                onClick={() => runScriptAction(explorerCtx.obj, 'alter', false)}
              >
                <Pencil size={12} /> Modify (ALTER)
              </button>
              <div className="db-ctx-sep" />
            </>
          )}

          <div
            className="db-ctx-subwrap"
            onMouseEnter={() => setExplorerCtx((c) => (c ? { ...c, subOpen: true } : null))}
            onMouseLeave={() => setExplorerCtx((c) => (c ? { ...c, subOpen: false } : null))}
          >
            <button
              type="button"
              onClick={() => setExplorerCtx((c) => (c ? { ...c, subOpen: !c.subOpen } : null))}
            >
              <Code2 size={12} />
              <span className="grow">
                Script{' '}
                {explorerCtx.obj.type === 'table'
                  ? 'Table'
                  : explorerCtx.obj.type === 'view'
                    ? 'View'
                    : explorerCtx.obj.type === 'procedure'
                      ? 'Procedure'
                      : explorerCtx.obj.type === 'function'
                        ? 'Function'
                        : explorerCtx.obj.type === 'index'
                          ? 'Index'
                          : 'Trigger'}{' '}
                as
              </span>
              <ChevronRight size={12} />
            </button>
            {explorerCtx.subOpen && (
              <div
                className={
                  'db-ctx-submenu' + (explorerCtx.x + 420 > window.innerWidth ? ' db-ctx-submenu-left' : '')
                }
              >
                <button type="button" onClick={() => runScriptAction(explorerCtx.obj, 'create')}>
                  CREATE To New Query Tab
                </button>
                {(explorerCtx.obj.type === 'table' ||
                  explorerCtx.obj.type === 'view' ||
                  explorerCtx.obj.type === 'procedure' ||
                  explorerCtx.obj.type === 'function') && (
                  <button type="button" onClick={() => runScriptAction(explorerCtx.obj, 'alter')}>
                    ALTER To New Query Tab
                  </button>
                )}
                <button type="button" onClick={() => runScriptAction(explorerCtx.obj, 'drop')}>
                  DROP To New Query Tab
                </button>
                <button type="button" onClick={() => runScriptAction(explorerCtx.obj, 'drop_create')}>
                  DROP And CREATE To
                </button>
                {(explorerCtx.obj.type === 'table' || explorerCtx.obj.type === 'view') && (
                  <>
                    <div className="db-ctx-sep" />
                    <button type="button" onClick={() => runScriptAction(explorerCtx.obj, 'select')}>
                      SELECT To New Query Tab
                    </button>
                  </>
                )}
                {explorerCtx.obj.type === 'table' && (
                  <>
                    <button type="button" onClick={() => runScriptAction(explorerCtx.obj, 'insert')}>
                      INSERT To New Query Tab
                    </button>
                    <button type="button" onClick={() => runScriptAction(explorerCtx.obj, 'update')}>
                      UPDATE To New Query Tab
                    </button>
                    <button type="button" onClick={() => runScriptAction(explorerCtx.obj, 'delete')}>
                      DELETE To New Query Tab
                    </button>
                  </>
                )}
                {(explorerCtx.obj.type === 'procedure' || explorerCtx.obj.type === 'function') && (
                  <>
                    <div className="db-ctx-sep" />
                    <button type="button" onClick={() => runScriptAction(explorerCtx.obj, 'execute')}>
                      EXECUTE To New Query Tab
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="db-ctx-sep" />
          <button
            type="button"
            onClick={() => {
              const o = explorerCtx.obj;
              setExplorerCtx(null);
              setInspectObj(o);
              show('definition');
            }}
          >
            <ListTree size={12} /> Properties / Definition
          </button>
          <button
            type="button"
            onClick={() => {
              const key = objectKey(explorerCtx.obj);
              setExplorerCtx(null);
              togglePin(key);
            }}
          >
            <Pin size={12} /> {pins.includes(objectKey(explorerCtx.obj)) ? 'Unpin' : 'Pin to top'}
          </button>
          <button
            type="button"
            onClick={() => {
              const qn = objectKey(explorerCtx.obj);
              setExplorerCtx(null);
              void navigator.clipboard?.writeText(qn);
              note(`Copied "${qn}"`);
            }}
          >
            <Copy size={12} /> Copy Name
          </button>
          <div className="db-ctx-sep" />
          <button
            type="button"
            onClick={() => {
              setExplorerCtx(null);
              load(true);
              void refresh();
            }}
          >
            <RefreshCw size={12} /> Refresh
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
              bindThread('');
              write(storage + '.thread', '');
              void request('agent_context_clear', { threadId: targetId }).catch(() => {});
            }
          }}
          onNo={() => setConfirmDeleteThread(null)}
        />
      )}
    </>
  );
}
