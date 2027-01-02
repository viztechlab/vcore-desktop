import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
} from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChartColumn,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  Filter,
  KeyRound,
  Link2,
  Network,
  PanelRight,
  Pin,
  Plus,
  RotateCcw,
  Rows3,
  Search,
  Table2,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { Combobox } from '../components/ui/Combobox';
import { Action, Choice, Dialog } from './Controls';
import { Chart } from './Charts';
import { CellEditorModal } from './CellEditorModal';
import { ExecutionPlanView } from './ExecutionPlanView';
import {
  browse,
  DEFAULT_PAGE_SIZE,
  eqPredicate,
  literal,
  objectKey,
  PAGE_SIZES,
  qualified,
  quote,
  text,
  uuid,
  type AggKind,
  type Cell,
  type ChartKind,
  type DbObject,
  type FilterRule,
  type Grid,
  type Output,
  type Source,
} from './model';
import {
  buildWhereClause,
  FILTER_OPERATORS,
  formatRowsForCopy,
  type CopyFormat,
} from './sql-utils';

type Density = 'compact' | 'cozy';
type CellPos = { r: number; c: number };
type CellRange = { anchor: CellPos; focus: CellPos };
type SelBounds = { r1: number; r2: number; c1: number; c2: number };

type StagedEdit = {
  /** Keyed by original row index -> Map<colIndex, newValue> */
  updates: Map<number, Map<number, Cell>>;
  deletes: Set<number>;
  inserts: { id: string; values: Cell[] }[];
};

const emptyStage = (): StagedEdit => ({
  updates: new Map(),
  deletes: new Set(),
  inserts: [],
});

const PAGE_SIZE_OPTIONS = PAGE_SIZES.map((n) => ({
  value: String(n),
  label: `${n.toLocaleString()} / page`,
}));

function parseTypedInput(raw: string, orig: Cell): Cell {
  if (typeof orig === 'number' && /^-?\d+(\.\d+)?$/.test(raw.trim())) return Number(raw.trim());
  if (typeof orig === 'boolean' && (raw === 'true' || raw === 'false')) return raw === 'true';
  return raw;
}

function measureSingleColumnWidth(col: string, rows: Cell[][], colIdx: number): number {
  const sample = rows.slice(0, 200);
  let chars = col.length + 4;
  for (const r of sample) {
    const s = text(r[colIdx]);
    if (s.length > chars) chars = s.length;
  }
  return Math.max(72, Math.min(420, Math.round(chars * 7.2 + 30)));
}

function measureColumnWidths(columns: string[], rows: Cell[][]): number[] {
  const sample = rows.slice(0, 40);
  return columns.map((col, i) => {
    let chars = col.length + 4;
    for (const r of sample) {
      const s = text(r[i]);
      if (s.length > chars) chars = s.length;
    }
    return Math.max(82, Math.min(260, Math.round(chars * 7.2 + 30)));
  });
}

function formatTsvCell(v: Cell): string {
  if (v === null || v === undefined) return '';
  const raw = typeof v === 'object' ? text(v) : String(v);
  if (/[\t\r\n"]/.test(raw)) {
    return '"' + raw.replaceAll('"', '""') + '"';
  }
  return raw;
}

function isCellEmpty(v: Cell): boolean {
  return v === null || v === undefined || v === '';
}

function fmtStat(n: number): string {
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n)
    ? n.toLocaleString()
    : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

type Props = {
  source: Source;
  object?: DbObject;
  editableObject?: DbObject;
  page: number;
  pageSize?: number;
  onPageSizeChange?: (size: number) => void;
  output: Output;
  plan: boolean;
  disabled: boolean;
  where?: string;
  sort?: string;
  initialFilters?: FilterRule[];
  initialFilterMode?: 'builder' | 'raw';
  change: (sql: string, singleRow?: boolean) => void;
  browse: (
    sql: string,
    page: number,
    where: string,
    sort: string,
    filters?: FilterRule[],
    filterMode?: 'builder' | 'raw',
  ) => void;
  openRelated?: (targetTable: string, col: string, value: Cell) => void;
  exportRows: (grid: Grid) => void;
  onPinChart?: (cfg: { chartKind: ChartKind; labelCol: number; metricCol: number; agg: AggKind }) => void;
  pinnedGrid?: { label: string; grid: Grid };
  onPinResult?: (grid: Grid) => void;
  onUnpinResult?: () => void;
};

export const GridView = memo(function GridView({
  source,
  object,
  editableObject,
  page,
  pageSize = DEFAULT_PAGE_SIZE,
  onPageSizeChange,
  output,
  plan,
  disabled,
  where: currentWhere,
  sort: currentSort,
  initialFilters,
  initialFilterMode,
  change,
  browse: load,
  openRelated,
  exportRows,
  onPinChart,
  pinnedGrid,
  onPinResult,
  onUnpinResult,
}: Props) {
  const [index, select] = useState(0);
  const [view, show] = useState<'Results' | 'Pinned' | 'Chart' | 'Plan' | 'Messages'>(
    plan ? 'Plan' : output.results[0]?.columns.length ? 'Results' : 'Messages',
  );
  const [recordOpen, setRecordOpen] = useState(false);
  const [recordSearch, setRecordSearch] = useState('');
  const [pageJump, setPageJump] = useState('');
  const [density, setDensity] = useState<Density>(() =>
    localStorage.getItem('vcore.db.density') === 'cozy' ? 'cozy' : 'compact',
  );
  const [filter, setFilter] = useState('');
  const deferredFilter = useDeferredValue(filter);
  const [clientSort, setClientSort] = useState<{ col: number; desc: boolean }>({ col: -1, desc: false });
  const [offset, setOffset] = useState(0);

  // Filter builder / Raw SQL WHERE state
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterMode, setFilterMode] = useState<'builder' | 'raw'>(initialFilterMode || 'builder');
  const [rawWhere, setRawWhere] = useState(currentWhere || '');
  const [rules, setRules] = useState<FilterRule[]>(() =>
    initialFilters?.length
      ? initialFilters
      : [{ id: uuid(), logic: 'AND', column: object?.cols[0]?.name || '', operator: '=', value: '' }],
  );

  // Column visibility, pinning & widths
  const grid = output.results[index];
  const columns = useMemo(() => grid?.columns || [], [grid]);
  const [colWidths, setColWidths] = useState<number[]>(() => measureColumnWidths(columns, grid?.rows || []));
  const [hiddenCols, setHiddenCols] = useState<Set<number>>(() => new Set());
  const [pinnedCols, setPinnedCols] = useState<Set<number>>(() => new Set());
  const [colMenuOpen, setColMenuOpen] = useState(false);
  const colMenuRef = useRef<HTMLDivElement | null>(null);

  // Inline editing & staged changes
  const [staged, setStaged] = useState<StagedEdit>(emptyStage);
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set());
  const [editingCell, setEditingCell] = useState<{ rowKey: string; colIdx: number; value: string } | null>(null);
  const [previewSql, setPreviewSql] = useState('');

  // Excel-style rectangular cell range selection (O(1) memory & render cost)
  const [cellSel, setCellSel] = useState<CellRange | null>(null);
  const draggingSelRef = useRef(false);

  // Cell inspector / code editor modal & context menu
  const [inspectCell, setInspectCell] = useState<{
    col: string;
    colIdx: number;
    rowIdx: number;
    isInsert?: string;
    value: Cell;
    row: Cell[];
  } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    rowIdx: number;
    row: Cell[];
    colIdx: number;
    visRowIdx?: number;
    visColPos?: number;
    isInsert?: string;
  } | null>(null);
  const ctxRef = useRef<HTMLDivElement | null>(null);
  const [toast, setToast] = useState('');

  // Virtualization scroll tracking (rAF-coalesced)
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(420);

  const onGridScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      if (scrollRef.current) setScrollTop(scrollRef.current.scrollTop);
    });
  }, []);

  const columnKeys = useMemo(() => columns.map((c, i) => `${c}#${i}`), [columns]);
  const pinnedColMeta = useMemo(
    () => (pinnedGrid?.grid.columns || []).map((name, i) => ({ name, key: `pc:${name}#${i}`, idx: i })),
    [pinnedGrid],
  );
  const pinnedSlice = useMemo(
    () => (pinnedGrid?.grid.rows || []).slice(0, 1000).map((r, i) => ({ row: r, num: i + 1, key: `pr#${i}` })),
    [pinnedGrid],
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight || 420));
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    };
  }, [view]);

  useEffect(() => {
    const stopDrag = () => {
      draggingSelRef.current = false;
    };
    window.addEventListener('mouseup', stopDrag);
    return () => window.removeEventListener('mouseup', stopDrag);
  }, []);

  useEffect(() => {
    if (!colMenuOpen && !ctxMenu) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (colMenuOpen && colMenuRef.current && !colMenuRef.current.contains(e.target as Node)) {
        setColMenuOpen(false);
      }
      if (ctxMenu && ctxRef.current && !ctxRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setColMenuOpen(false);
        setCtxMenu(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [colMenuOpen, ctxMenu]);

  function flash(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2200);
  }

  const resultKeys = output.results.map((_, i) => 'Set ' + (i + 1));
  const paged = !!(object && source.kind !== 'odbc' && source.kind !== 'access');

  // Parse active server sort column & direction when browsing a table
  const serverSortInfo = useMemo(() => {
    if (!currentSort) return { col: '', desc: false };
    const m = currentSort.trim().match(/^["`[]?([^"`[\]\s]+)["`\]]?\s*(DESC|ASC)?$/i);
    return m ? { col: m[1], desc: (m[2] || '').toUpperCase() === 'DESC' } : { col: '', desc: false };
  }, [currentSort]);

  const targetObj = object || editableObject;

  const fkByCol = useMemo(() => {
    const map = new Map<string, { table: string; to: string }>();
    if (!targetObj) return map;
    for (const l of targetObj.links) {
      map.set(l.from, { table: l.table, to: l.to || 'id' });
    }
    return map;
  }, [targetObj]);

  const pkCols = useMemo(
    () => new Set((targetObj?.cols.filter((c) => c.pk).map((c) => c.name.toLowerCase())) || []),
    [targetObj],
  );

  const editable = !!(
    source.kind !== 'local' &&
    (source.kind !== 'sqlite' || source.writable) &&
    targetObj?.type === 'table' &&
    pkCols.size > 0 &&
    Array.from(pkCols).every((pk) => columns.some((c) => c.toLowerCase() === pk))
  );

  // Ordered visible column indices (pinned columns first)
  const visibleColIndices = useMemo(() => {
    const all = columns.map((_, i) => i).filter((i) => !hiddenCols.has(i));
    const pinned = all.filter((i) => pinnedCols.has(i));
    const rest = all.filter((i) => !pinnedCols.has(i));
    return [...pinned, ...rest];
  }, [columns, hiddenCols, pinnedCols]);

  // Indexed rows preserving original row index for staged edits
  const indexedRows = useMemo(() => {
    const base = (grid?.rows || []).map((r, origIdx) => ({ r, origIdx }));
    const q = deferredFilter.trim().toLowerCase();
    const filtered = !q
      ? base
      : base.filter(({ r }) => r.some((v) => text(v).toLowerCase().includes(q)));
    if (!paged && clientSort.col >= 0) {
      filtered.sort(
        (a, b) =>
          (clientSort.desc ? -1 : 1) *
          text(a.r[clientSort.col]).localeCompare(text(b.r[clientSort.col]), undefined, { numeric: true }),
      );
    }
    return filtered;
  }, [grid, deferredFilter, paged, clientSort]);

  const first = paged ? page * pageSize : offset;
  const pageSlice = useMemo(
    () => (paged ? indexedRows : indexedRows.slice(offset, offset + pageSize)),
    [paged, indexedRows, offset, pageSize],
  );

  // Clamped & normalized rectangular selection bounds
  const selBounds = useMemo<SelBounds | null>(() => {
    if (!cellSel || !pageSlice.length || !visibleColIndices.length) return null;
    const maxR = pageSlice.length - 1;
    const maxC = visibleColIndices.length - 1;
    const ar = Math.min(maxR, Math.max(0, cellSel.anchor.r));
    const ac = Math.min(maxC, Math.max(0, cellSel.anchor.c));
    const fr = Math.min(maxR, Math.max(0, cellSel.focus.r));
    const fc = Math.min(maxC, Math.max(0, cellSel.focus.c));
    return {
      r1: Math.min(ar, fr),
      r2: Math.max(ar, fr),
      c1: Math.min(ac, fc),
      c2: Math.max(ac, fc),
    };
  }, [cellSel, pageSlice.length, visibleColIndices.length]);

  const focusPos = useMemo<CellPos | null>(() => {
    if (!cellSel || !pageSlice.length || !visibleColIndices.length) return null;
    return {
      r: Math.min(pageSlice.length - 1, Math.max(0, cellSel.focus.r)),
      c: Math.min(visibleColIndices.length - 1, Math.max(0, cellSel.focus.c)),
    };
  }, [cellSel, pageSlice.length, visibleColIndices.length]);

  // Row virtualization math
  const rowH = density === 'compact' ? 25 : 30;
  const overscan = 10;
  const totalVisible = pageSlice.length;
  const startIdx = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
  const endIdx = Math.min(totalVisible, Math.ceil((scrollTop + viewportH) / rowH) + overscan);
  const padTop = startIdx * rowH;
  const padBottom = Math.max(0, (totalVisible - endIdx) * rowH);
  const windowRows = pageSlice.slice(startIdx, endIdx);

  const pendingCount = staged.updates.size + staged.deletes.size + staged.inserts.length;

  const effectiveCell = useCallback(
    (origIdx: number, colIdx: number, original: Cell): Cell => {
      const rowMap = staged.updates.get(origIdx);
      return rowMap && rowMap.has(colIdx) ? rowMap.get(colIdx)! : original;
    },
    [staged.updates],
  );

  // Excel-style live selection summary (count, sum, avg for multi-cell ranges)
  const selStats = useMemo(() => {
    if (!selBounds) return null;
    const rowsCount = selBounds.r2 - selBounds.r1 + 1;
    const colsCount = selBounds.c2 - selBounds.c1 + 1;
    const totalCells = rowsCount * colsCount;
    if (totalCells <= 1) return null;
    let numCount = 0;
    let sum = 0;
    const capped = totalCells > 100_000;
    if (!capped) {
      for (let r = selBounds.r1; r <= selBounds.r2; r += 1) {
        const entry = pageSlice[r];
        if (!entry) continue;
        for (let c = selBounds.c1; c <= selBounds.c2; c += 1) {
          const ci = visibleColIndices[c];
          const v = effectiveCell(entry.origIdx, ci, entry.r[ci]);
          if (typeof v === 'number' && Number.isFinite(v)) {
            numCount += 1;
            sum += v;
          }
        }
      }
    }
    return {
      rowsCount,
      colsCount,
      totalCells,
      numCount,
      sum,
      avg: numCount > 0 ? sum / numCount : 0,
    };
  }, [selBounds, pageSlice, visibleColIndices, effectiveCell]);

  function stageUpdate(origIdx: number, colIdx: number, newVal: Cell, original: Cell) {
    setStaged((prev) => {
      const updates = new Map(prev.updates);
      const rowMap = new Map(updates.get(origIdx) || []);
      if (newVal === original || (typeof original === 'number' && String(original) === newVal)) {
        rowMap.delete(colIdx);
      } else {
        rowMap.set(colIdx, newVal);
      }
      if (rowMap.size) updates.set(origIdx, rowMap);
      else updates.delete(origIdx);
      return { ...prev, updates };
    });
  }

  function stageInsertUpdate(insertId: string, colIdx: number, newVal: Cell) {
    setStaged((prev) => ({
      ...prev,
      inserts: prev.inserts.map((ins) =>
        ins.id === insertId
          ? { ...ins, values: ins.values.map((v, i) => (i === colIdx ? newVal : v)) }
          : ins,
      ),
    }));
  }

  function buildStagedSql(): string {
    if (!targetObj) return '';
    const table = qualified(source, targetObj);
    const qCols = columns.map((c) => quote(source, c));
    const pkIndices = columns
      .map((c, i) => (pkCols.has(c.toLowerCase()) ? i : -1))
      .filter((i) => i >= 0);
    const whereIndices = pkIndices.length ? pkIndices : columns.map((_, i) => i);
    const stmts: string[] = [];

    for (const ins of staged.inserts) {
      const colList: string[] = [];
      const valList: string[] = [];
      for (let i = 0; i < columns.length; i += 1) {
        const val = ins.values[i];
        const isPk = pkCols.has(columns[i].toLowerCase());
        if (isPk && (val === null || val === '')) continue;
        colList.push(qCols[i]);
        valList.push(literal(val));
      }
      if (colList.length) {
        stmts.push(`INSERT INTO ${table} (${colList.join(', ')}) VALUES (${valList.join(', ')});`);
      } else {
        stmts.push(`INSERT INTO ${table} DEFAULT VALUES;`);
      }
    }
    for (const [origIdx, colMap] of staged.updates.entries()) {
      if (staged.deletes.has(origIdx)) continue;
      const origRow = grid?.rows[origIdx];
      if (!origRow) continue;
      const sets: string[] = [];
      for (const [ci, val] of colMap.entries()) {
        sets.push(`${qCols[ci]} = ${literal(val)}`);
      }
      if (!sets.length) continue;
      const wheres = whereIndices.map((i) => eqPredicate(source, columns[i], origRow[i]));
      stmts.push(`UPDATE ${table} SET ${sets.join(', ')} WHERE ${wheres.join(' AND ')};`);
    }
    for (const origIdx of staged.deletes) {
      const origRow = grid?.rows[origIdx];
      if (!origRow) continue;
      const wheres = whereIndices.map((i) => eqPredicate(source, columns[i], origRow[i]));
      stmts.push(`DELETE FROM ${table} WHERE ${wheres.join(' AND ')};`);
    }
    return stmts.join('\n');
  }

  function commitStaged() {
    try {
      const sql = buildStagedSql();
      if (!sql) return;
      const single = pendingCount === 1;
      setPreviewSql('');
      change(sql, single);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  function handleHeaderClick(colIdx: number) {
    const colName = columns[colIdx];
    if (paged && object) {
      const nextDesc = serverSortInfo.col === colName && !serverSortInfo.desc;
      const nextSort = `${quote(source, colName)} ${nextDesc ? 'DESC' : 'ASC'}`;
      load(
        browse(source, object, 0, currentWhere || '', nextSort, pageSize),
        0,
        currentWhere || '',
        nextSort,
        rules,
        filterMode,
      );
    } else {
      setClientSort((prev) => ({ col: colIdx, desc: prev.col === colIdx && !prev.desc }));
    }
  }

  function applyWhere(nextWhere: string, nextRules = rules, nextMode = filterMode) {
    if (!object) return;
    load(
      browse(source, object, 0, nextWhere, currentSort || '', pageSize),
      0,
      nextWhere,
      currentSort || '',
      nextRules,
      nextMode,
    );
  }

  function loadPage(p: number, reset = false) {
    if (!object) return;
    const w = reset ? '' : currentWhere || '';
    const s = reset ? '' : currentSort || '';
    if (reset) {
      setRawWhere('');
      setRules([{ id: uuid(), logic: 'AND', column: object.cols[0]?.name || '', operator: '=', value: '' }]);
    }
    load(browse(source, object, p, w, s, pageSize), p, w, s, reset ? undefined : rules, filterMode);
  }

  function autoFitCol(colIdx: number) {
    const w = measureSingleColumnWidth(columns[colIdx] || '', grid?.rows || [], colIdx);
    setColWidths((prev) => prev.map((v, i) => (i === colIdx ? w : v)));
  }

  function cloneRow(srcRow: Cell[], origIdx: number) {
    if (!editable) return;
    const values = columns.map((col, ci) => {
      if (pkCols.has(col.toLowerCase())) return null;
      return origIdx >= 0 ? effectiveCell(origIdx, ci, srcRow[ci]) : srcRow[ci];
    });
    setStaged((prev) => ({
      ...prev,
      inserts: [{ id: uuid(), values }, ...prev.inserts],
    }));
    flash('Staged cloned row at top');
  }

  function jumpToPage(raw: string) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) return;
    setCellSel(null);
    if (paged) {
      loadPage(n - 1);
    } else {
      const maxPage = Math.max(1, Math.ceil(indexedRows.length / pageSize));
      const clamped = Math.min(maxPage, n);
      setOffset((clamped - 1) * pageSize);
    }
    setPageJump('');
  }

  function startColResize(e: MouseEvent, colIdx: number) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const origW = colWidths[colIdx] || 120;
    let rafId: number | null = null;
    let pendingW = origW;
    const flush = () => {
      rafId = null;
      const nextW = pendingW;
      setColWidths((prev) => (prev[colIdx] === nextW ? prev : prev.map((v, i) => (i === colIdx ? nextW : v))));
    };
    const onMove = (mv: globalThis.MouseEvent) => {
      pendingW = Math.max(54, Math.min(560, origW + (mv.clientX - startX)));
      if (rafId === null) rafId = requestAnimationFrame(flush);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        flush();
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function copyWithFormat(fmt: CopyFormat, targetRows: Cell[][], colIdx = 0) {
    try {
      const content = formatRowsForCopy(source, object, columns, targetRows, fmt, colIdx);
      void navigator.clipboard.writeText(content);
      flash(`Copied as ${fmt.toUpperCase()}`);
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    }
  }

  function copySelectionTsv(withHeaders: boolean) {
    if (!pageSlice.length || !visibleColIndices.length) return;
    const bounds: SelBounds = selBounds ?? {
      r1: 0,
      r2: pageSlice.length - 1,
      c1: 0,
      c2: visibleColIndices.length - 1,
    };
    const lines: string[] = [];
    if (withHeaders) {
      const hdr: string[] = [];
      for (let c = bounds.c1; c <= bounds.c2; c += 1) {
        hdr.push(formatTsvCell(columns[visibleColIndices[c]] ?? ''));
      }
      lines.push(hdr.join('\t'));
    }
    for (let r = bounds.r1; r <= bounds.r2; r += 1) {
      const entry = pageSlice[r];
      if (!entry) continue;
      const cells: string[] = [];
      for (let c = bounds.c1; c <= bounds.c2; c += 1) {
        const ci = visibleColIndices[c];
        cells.push(formatTsvCell(effectiveCell(entry.origIdx, ci, entry.r[ci])));
      }
      lines.push(cells.join('\t'));
    }
    void navigator.clipboard?.writeText(lines.join('\n'));
    const count = (bounds.r2 - bounds.r1 + 1) * (bounds.c2 - bounds.c1 + 1);
    const unit = count === 1 ? '1 cell' : `${count.toLocaleString()} cells`;
    flash(`Copied ${unit}${withHeaders ? ' with headers' : ''}`);
  }

  function getSelectedRowSlice(fallbackRow: Cell[]): Cell[][] {
    if (!selBounds) return [fallbackRow];
    const rows: Cell[][] = [];
    for (let r = selBounds.r1; r <= selBounds.r2; r += 1) {
      const entry = pageSlice[r];
      if (entry) {
        rows.push(entry.r.map((v, ci) => effectiveCell(entry.origIdx, ci, v)));
      }
    }
    return rows.length ? rows : [fallbackRow];
  }

  // Compute left sticky offsets for pinned columns
  const pinnedOffsets = useMemo(() => {
    const map = new Map<number, number>();
    let left = 38; // row number column width
    for (const ci of visibleColIndices) {
      if (pinnedCols.has(ci)) {
        map.set(ci, left);
        left += colWidths[ci] || 120;
      }
    }
    return map;
  }, [visibleColIndices, pinnedCols, colWidths]);

  const pinnedTotalWidth = useMemo(() => {
    let total = 38;
    for (const ci of visibleColIndices) {
      if (pinnedCols.has(ci)) total += colWidths[ci] || 120;
    }
    return total;
  }, [visibleColIndices, pinnedCols, colWidths]);

  // Auto-scroll virtual viewport so a target cell is visible vertically & horizontally
  function revealCell(r: number, c: number) {
    const el = scrollRef.current;
    if (!el) return;
    const headerH = rowH + 2;
    const cellTop = (staged.inserts.length + r) * rowH;
    const cellBottom = cellTop + rowH;
    const viewTop = el.scrollTop;
    const viewBottom = el.scrollTop + el.clientHeight - headerH;
    if (cellTop < viewTop) {
      el.scrollTop = cellTop;
      setScrollTop(cellTop);
    } else if (cellBottom > viewBottom) {
      const nextTop = Math.max(0, cellBottom - (el.clientHeight - headerH));
      el.scrollTop = nextTop;
      setScrollTop(nextTop);
    }

    const ci = visibleColIndices[c];
    if (ci !== undefined && !pinnedCols.has(ci)) {
      let colLeft = 38;
      for (let i = 0; i < c; i += 1) {
        colLeft += colWidths[visibleColIndices[i]] || 120;
      }
      const colW = colWidths[ci] || 120;
      const colRight = colLeft + colW;
      const visibleLeft = el.scrollLeft + pinnedTotalWidth;
      const visibleRight = el.scrollLeft + el.clientWidth;
      if (colLeft < visibleLeft) {
        el.scrollLeft = Math.max(0, colLeft - pinnedTotalWidth);
      } else if (colRight > visibleRight) {
        el.scrollLeft = Math.max(0, colRight - el.clientWidth);
      }
    }
  }

  // Excel-style edge jump for Ctrl+Arrow and Ctrl+Shift+Arrow
  function jumpEdge(r: number, c: number, dr: number, dc: number): CellPos {
    const maxR = pageSlice.length - 1;
    const maxC = visibleColIndices.length - 1;
    if (maxR < 0 || maxC < 0) return { r: 0, c: 0 };

    const cellAt = (rr: number, cc: number): Cell => {
      const entry = pageSlice[rr];
      const ci = visibleColIndices[cc];
      return entry && ci !== undefined ? effectiveCell(entry.origIdx, ci, entry.r[ci]) : null;
    };

    let nr = r + dr;
    let nc = c + dc;
    if (nr < 0 || nr > maxR || nc < 0 || nc > maxC) return { r, c };

    const startNonEmpty = !isCellEmpty(cellAt(r, c));
    const nextNonEmpty = !isCellEmpty(cellAt(nr, nc));

    if (startNonEmpty && nextNonEmpty) {
      // Advance along contiguous non-empty block until last non-empty cell before a gap or edge
      while (nr + dr >= 0 && nr + dr <= maxR && nc + dc >= 0 && nc + dc <= maxC) {
        if (isCellEmpty(cellAt(nr + dr, nc + dc))) break;
        nr += dr;
        nc += dc;
      }
      return { r: nr, c: nc };
    }

    // Starting on empty or immediately before a gap: jump across empty cells to next non-empty or edge
    while (nr >= 0 && nr <= maxR && nc >= 0 && nc <= maxC) {
      if (!isCellEmpty(cellAt(nr, nc))) return { r: nr, c: nc };
      const tr = nr + dr;
      const tc = nc + dc;
      if (tr < 0 || tr > maxR || tc < 0 || tc > maxC) return { r: nr, c: nc };
      nr = tr;
      nc = tc;
    }
    return {
      r: Math.min(maxR, Math.max(0, nr)),
      c: Math.min(maxC, Math.max(0, nc)),
    };
  }

  function handleGridKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (editingCell) return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    const maxR = pageSlice.length - 1;
    const maxC = visibleColIndices.length - 1;
    if (maxR < 0 || maxC < 0) return;

    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;

    if (mod && (key === 'c' || key === 'C')) {
      e.preventDefault();
      copySelectionTsv(e.shiftKey);
      return;
    }
    if (mod && (key === 'a' || key === 'A')) {
      e.preventDefault();
      setCellSel({ anchor: { r: 0, c: 0 }, focus: { r: maxR, c: maxC } });
      return;
    }
    if (key === 'Escape') {
      if (cellSel) {
        e.preventDefault();
        setCellSel(null);
      }
      return;
    }

    const curAnchor = cellSel?.anchor ?? { r: 0, c: 0 };
    const curFocus = focusPos ?? { r: 0, c: 0 };

    if ((key === 'Enter' || key === 'F2') && editable && cellSel) {
      const entry = pageSlice[curFocus.r];
      const ci = visibleColIndices[curFocus.c];
      if (entry && ci !== undefined && !staged.deletes.has(entry.origIdx)) {
        e.preventDefault();
        openCellEditor('row:' + entry.origIdx, ci, effectiveCell(entry.origIdx, ci, entry.r[ci]));
      }
      return;
    }

    let nextFocus: CellPos | null = null;
    if (key === 'ArrowDown') {
      nextFocus = mod
        ? jumpEdge(curFocus.r, curFocus.c, 1, 0)
        : { r: Math.min(maxR, curFocus.r + 1), c: curFocus.c };
    } else if (key === 'ArrowUp') {
      nextFocus = mod
        ? jumpEdge(curFocus.r, curFocus.c, -1, 0)
        : { r: Math.max(0, curFocus.r - 1), c: curFocus.c };
    } else if (key === 'ArrowRight') {
      nextFocus = mod
        ? jumpEdge(curFocus.r, curFocus.c, 0, 1)
        : { r: curFocus.r, c: Math.min(maxC, curFocus.c + 1) };
    } else if (key === 'ArrowLeft') {
      nextFocus = mod
        ? jumpEdge(curFocus.r, curFocus.c, 0, -1)
        : { r: curFocus.r, c: Math.max(0, curFocus.c - 1) };
    } else if (key === 'Home') {
      nextFocus = mod ? { r: 0, c: 0 } : { r: curFocus.r, c: 0 };
    } else if (key === 'End') {
      nextFocus = mod ? { r: maxR, c: maxC } : { r: curFocus.r, c: maxC };
    } else if (key === 'PageDown') {
      const step = Math.max(1, Math.floor(viewportH / rowH) - 1);
      nextFocus = { r: Math.min(maxR, curFocus.r + step), c: curFocus.c };
    } else if (key === 'PageUp') {
      const step = Math.max(1, Math.floor(viewportH / rowH) - 1);
      nextFocus = { r: Math.max(0, curFocus.r - step), c: curFocus.c };
    }

    if (nextFocus) {
      e.preventDefault();
      if (e.shiftKey) {
        setCellSel({ anchor: curAnchor, focus: nextFocus });
      } else {
        setCellSel({ anchor: nextFocus, focus: nextFocus });
      }
      revealCell(nextFocus.r, nextFocus.c);
    }
  }

  function toggleDensity() {
    const next: Density = density === 'compact' ? 'cozy' : 'compact';
    setDensity(next);
    localStorage.setItem('vcore.db.density', next);
  }

  function openCellEditor(rowKey: string, colIdx: number, val: Cell) {
    if (!editable) return;
    if (!rowKey.startsWith('ins:') && pkCols.has((columns[colIdx] || '').toLowerCase())) {
      flash('Primary key columns cannot be edited on existing rows.');
      return;
    }
    if (val !== null && typeof val === 'object') {
      flash('Binary values cannot be edited inline.');
      return;
    }
    if (typeof val === 'boolean') {
      if (rowKey.startsWith('ins:')) {
        stageInsertUpdate(rowKey.slice(4), colIdx, !val);
      } else {
        const origIdx = Number(rowKey.slice(4));
        const origVal = grid?.rows[origIdx]?.[colIdx] ?? null;
        stageUpdate(origIdx, colIdx, !val, origVal);
      }
      return;
    }
    setEditingCell({ rowKey, colIdx, value: val === null ? '' : String(val) });
  }

  function finishCellEdit(commit: boolean) {
    if (!editingCell) return;
    if (commit) {
      if (editingCell.rowKey.startsWith('ins:')) {
        const insId = editingCell.rowKey.slice(4);
        stageInsertUpdate(insId, editingCell.colIdx, editingCell.value);
      } else {
        const origIdx = Number(editingCell.rowKey.slice(4));
        const origVal = grid?.rows[origIdx]?.[editingCell.colIdx] ?? null;
        stageUpdate(origIdx, editingCell.colIdx, parseTypedInput(editingCell.value, origVal), origVal);
      }
    }
    setEditingCell(null);
  }

  const filteredRawRows = useMemo(() => indexedRows.map((x) => x.r), [indexedRows]);

  return (
    <section className="db-results">
      <div className="db-bar db-results-header">
        {(
          [
            ['Results', Table2],
            ['Chart', ChartColumn],
            ['Plan', Network],
            ['Messages', Terminal],
          ] as const
        ).map(([name, Icon]) =>
          name !== 'Plan' || plan ? (
            <Action key={name} icon={Icon} label={name} active={name === view} click={() => show(name)} />
          ) : null,
        )}
        {pinnedGrid && (
          <div className="db-pinned-tab">
            <Action
              icon={Pin}
              label={`Pinned (${pinnedGrid.grid.rows.length.toLocaleString()})`}
              active={view === 'Pinned'}
              click={() => show('Pinned')}
            />
            {onUnpinResult && (
              <button
                type="button"
                className="db-pin-close"
                title="Unpin comparison result"
                aria-label="Unpin comparison result"
                onClick={() => {
                  if (view === 'Pinned') show('Results');
                  onUnpinResult();
                }}
              >
                <X size={11} />
              </button>
            )}
          </div>
        )}
        <span className="grow" />
        {toast && <span className="db-toast">{toast}</span>}
        <small>{output.ms} ms</small>
        {onPinResult && grid && view === 'Results' && (
          <Action
            icon={Pin}
            title="Pin current result set for comparison"
            active={!!pinnedGrid}
            click={() => {
              onPinResult({ ...grid, rows: filteredRawRows });
              flash('Pinned result set');
            }}
          />
        )}
        {view === 'Results' && (
          <Action
            icon={PanelRight}
            title={recordOpen ? 'Hide record view (transpose)' : 'Show record view (transpose active row)'}
            active={recordOpen}
            click={() => setRecordOpen((v) => !v)}
          />
        )}
        <Action
          icon={Rows3}
          title={density === 'compact' ? 'Switch to cozy rows' : 'Switch to compact rows'}
          active={density === 'compact'}
          click={toggleDensity}
        />
        <Action icon={Download} title="Export filtered rows" click={() => exportRows({ ...grid, rows: filteredRawRows })} />
      </div>

      {view === 'Messages' ? (
        <div className="db-scroll db-body">
          {output.results.map((g, i) => (
            <p key={resultKeys[i]}>
              Statement {i + 1} · {g.rows.length.toLocaleString()} rows returned · {Math.max(0, g.affected)} affected
              {g.truncated ? ` · Truncated at ${pageSize.toLocaleString()} rows (adjust page size or use Export)` : ''}
            </p>
          ))}
        </div>
      ) : view === 'Pinned' && pinnedGrid ? (
        <div className="db-scroll db-grid db-grid-compact">
          <table>
            <thead>
              <tr>
                <th className="db-gutter-col">#</th>
                {pinnedColMeta.map((c) => (
                  <th key={c.key}>{c.name}</th>
                ))}
                <th className="db-filler-col" />
              </tr>
            </thead>
            <tbody>
              {pinnedSlice.map((entry) => (
                <tr key={entry.key}>
                  <td className="db-gutter-col">{entry.num}</td>
                  {pinnedColMeta.map((c) => (
                    <td key={c.key}>
                      <span className={entry.row[c.idx] === null ? 'db-null-pill' : 'truncate'}>
                        {text(entry.row[c.idx])}
                      </span>
                    </td>
                  ))}
                  <td className="db-filler-col" />
                </tr>
              ))}
            </tbody>
          </table>
          {pinnedGrid.grid.rows.length > 1000 && (
            <p className="db-muted p-2">
              Showing first 1,000 of {pinnedGrid.grid.rows.length.toLocaleString()} pinned rows.
            </p>
          )}
        </div>
      ) : view === 'Chart' ? (
        <div className="db-scroll">
          {grid && <Chart grid={{ ...grid, rows: filteredRawRows }} onPin={onPinChart} />}
        </div>
      ) : view === 'Plan' ? (
        <ExecutionPlanView grid={grid} />
      ) : (
        <>
          <div className="db-bar db-filter">
            {output.results.length > 1 && (
              <Choice
                options={resultKeys}
                value={'Set ' + (index + 1)}
                set={(v) => {
                  const nextIdx = Number(v.slice(4)) - 1;
                  const nextGrid = output.results[nextIdx];
                  select(nextIdx);
                  setClientSort({ col: -1, desc: false });
                  setOffset(0);
                  setFilter('');
                  setColWidths(measureColumnWidths(nextGrid?.columns || [], nextGrid?.rows || []));
                  setHiddenCols(new Set());
                  setPinnedCols(new Set());
                  setStaged(emptyStage());
                  setSelectedRows(new Set());
                  setCellSel(null);
                  setEditingCell(null);
                }}
              />
            )}
            <Filter size={12} />
            <input
              placeholder="Quick filter loaded rows..."
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setOffset(0);
                setCellSel(null);
              }}
            />
            {paged && (
              <Action
                label={currentWhere ? 'Where (active)' : 'Where'}
                active={filterOpen || !!currentWhere}
                click={() => setFilterOpen(!filterOpen)}
              />
            )}
            <Action
              icon={Plus}
              label="New row"
              disabled={!editable}
              title={editable ? 'Stage a new row at the top' : 'Read-only result (needs writable table with primary key)'}
              click={() =>
                setStaged((prev) => ({
                  ...prev,
                  inserts: [{ id: uuid(), values: columns.map(() => null) }, ...prev.inserts],
                }))
              }
            />
            <Action
              icon={Trash2}
              label={selectedRows.size ? `Delete (${selectedRows.size})` : 'Delete'}
              disabled={!editable || selectedRows.size === 0}
              title={editable ? 'Mark selected rows for deletion' : 'Read-only result'}
              click={() => {
                setStaged((prev) => {
                  const deletes = new Set(prev.deletes);
                  for (const idx of selectedRows) deletes.add(idx);
                  return { ...prev, deletes };
                });
                setSelectedRows(new Set());
              }}
            />
            <div className="db-popover-wrap" ref={colMenuRef}>
              <Action
                icon={Columns3}
                title="Show, hide, or pin columns"
                active={colMenuOpen || hiddenCols.size > 0 || pinnedCols.size > 0}
                click={() => setColMenuOpen(!colMenuOpen)}
              />
              {colMenuOpen && (
                <div className="db-popover oc-surface-floating">
                  <div className="db-popover-head">
                    <strong>Columns ({columns.length - hiddenCols.size}/{columns.length})</strong>
                    <button
                      type="button"
                      className="db-link-btn"
                      onClick={() => {
                        setHiddenCols(new Set());
                        setPinnedCols(new Set());
                      }}
                    >
                      Reset
                    </button>
                  </div>
                  <div className="db-popover-list">
                    {columns.map((c, i) => (
                      <div key={columnKeys[i]} className="db-popover-row">
                        <label className="db-check">
                          <input
                            type="checkbox"
                            checked={!hiddenCols.has(i)}
                            onChange={(e) => {
                              setHiddenCols((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.delete(i);
                                else if (next.size < columns.length - 1) next.add(i);
                                return next;
                              });
                            }}
                          />
                          <span className="truncate">{c}</span>
                        </label>
                        <button
                          type="button"
                          className={'db-pin-btn' + (pinnedCols.has(i) ? ' db-pinned' : '')}
                          title={pinnedCols.has(i) ? 'Unpin column' : 'Pin column left'}
                          onClick={() =>
                            setPinnedCols((prev) => {
                              const next = new Set(prev);
                              if (next.has(i)) next.delete(i);
                              else next.add(i);
                              return next;
                            })
                          }
                        >
                          <Pin size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <Action
              icon={Copy}
              label="Copy"
              title="Copy selected cells without headers (Ctrl+C)"
              click={() => copySelectionTsv(false)}
            />
            <Action
              label="w/ headers"
              title="Copy selected cells with headers (Ctrl+Shift+C)"
              click={() => copySelectionTsv(true)}
            />
            <span
              className="db-grid-status"
              title={
                editable && targetObj
                  ? `Editable table: ${objectKey(targetObj)} (double-click or press Enter/F2 to edit)`
                  : 'Read-only (local DB, join/view, or missing primary key)'
              }
            >
              {editable && targetObj ? (
                <>
                  <Database size={11} /> {objectKey(targetObj)}
                </>
              ) : (
                'Read-only'
              )}
            </span>
          </div>

          {filterOpen && paged && (
            <div className="db-filter-builder">
              <div className="db-fb-head">
                <Action
                  label={filterMode === 'builder' ? 'Builder' : 'Raw SQL'}
                  active
                  click={() => setFilterMode(filterMode === 'builder' ? 'raw' : 'builder')}
                />
                {filterMode === 'builder' && (
                  <Action
                    icon={Plus}
                    label="Condition"
                    click={() =>
                      setRules((prev) => [
                        ...prev,
                        { id: uuid(), logic: 'AND', column: columns[0] || '', operator: '=', value: '' },
                      ])
                    }
                  />
                )}
                <span className="grow" />
                <Action
                  primary
                  label="Apply filter"
                  click={() => {
                    const nextW =
                      filterMode === 'raw' ? rawWhere.trim() : buildWhereClause(source, rules);
                    setRawWhere(nextW);
                    applyWhere(nextW, rules, filterMode);
                  }}
                />
                <Action label="Reset" click={() => loadPage(0, true)} />
              </div>
              {filterMode === 'raw' ? (
                <input
                  className="db-raw-where border"
                  placeholder="SQL WHERE condition, e.g. status = 'active' AND id > 10"
                  value={rawWhere}
                  onChange={(e) => setRawWhere(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyWhere(rawWhere.trim(), rules, 'raw');
                  }}
                />
              ) : (
                <div className="db-fb-rows">
                  {rules.map((r, idx) => (
                    <div key={r.id} className="db-fb-row">
                      {idx === 0 ? (
                        <span className="db-fb-tag">WHERE</span>
                      ) : (
                        <button
                          type="button"
                          className="db-fb-logic"
                          onClick={() =>
                            setRules((prev) =>
                              prev.map((x) =>
                                x.id === r.id ? { ...x, logic: x.logic === 'AND' ? 'OR' : 'AND' } : x,
                              ),
                            )
                          }
                        >
                          {r.logic}
                        </button>
                      )}
                      <Choice
                        value={r.column || columns[0] || ''}
                        options={columns}
                        set={(col) =>
                          setRules((prev) => prev.map((x) => (x.id === r.id ? { ...x, column: col } : x)))
                        }
                      />
                      <Choice
                        value={r.operator}
                        options={[...FILTER_OPERATORS]}
                        set={(operator) =>
                          setRules((prev) => prev.map((x) => (x.id === r.id ? { ...x, operator } : x)))
                        }
                      />
                      {r.operator !== 'IS NULL' && r.operator !== 'IS NOT NULL' && (
                        <input
                          className="border db-fb-input"
                          placeholder={
                            r.operator === 'IN'
                              ? 'a, b, c'
                              : r.operator === 'BETWEEN'
                                ? 'min, max'
                                : 'Value'
                          }
                          value={r.value}
                          onChange={(e) =>
                            setRules((prev) =>
                              prev.map((x) => (x.id === r.id ? { ...x, value: e.target.value } : x)),
                            )
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              const nextW = buildWhereClause(source, rules);
                              setRawWhere(nextW);
                              applyWhere(nextW, rules, 'builder');
                            }
                          }}
                        />
                      )}
                      {rules.length > 1 && (
                        <Action
                          icon={X}
                          title="Remove condition"
                          click={() => setRules((prev) => prev.filter((x) => x.id !== r.id))}
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {pendingCount > 0 && (
            <div className="db-pending-bar">
              <span>
                <strong>{pendingCount}</strong> pending change{pendingCount === 1 ? '' : 's'}
                {staged.updates.size ? ` · ${staged.updates.size} edited` : ''}
                {staged.inserts.length ? ` · ${staged.inserts.length} inserted` : ''}
                {staged.deletes.size ? ` · ${staged.deletes.size} deleted` : ''}
              </span>
              <span className="grow" />
              <Action
                icon={Eye}
                label="Preview SQL"
                click={() => {
                  try {
                    setPreviewSql(buildStagedSql());
                  } catch (e) {
                    flash(e instanceof Error ? e.message : String(e));
                  }
                }}
              />
              <Action
                icon={RotateCcw}
                label="Discard"
                click={() => {
                  setStaged(emptyStage());
                  setEditingCell(null);
                }}
              />
              <Action
                icon={Check}
                label="Apply changes"
                primary
                disabled={disabled}
                click={commitStaged}
              />
            </div>
          )}

          <div className="db-grid-stage">
          <div
            ref={scrollRef}
            tabIndex={0}
            className={'db-scroll db-grid ' + (density === 'compact' ? 'db-grid-compact' : 'db-grid-cozy')}
            onScroll={onGridScroll}
            onKeyDown={handleGridKeyDown}
          >
            <table>
              <thead>
                <tr>
                  <th
                    className="db-gutter-col"
                    title={editable ? 'Select all visible rows' : 'Click to select all cells (Ctrl+A)'}
                    onClick={() => {
                      if (!editable && pageSlice.length && visibleColIndices.length) {
                        setCellSel({
                          anchor: { r: 0, c: 0 },
                          focus: { r: pageSlice.length - 1, c: visibleColIndices.length - 1 },
                        });
                        scrollRef.current?.focus({ preventScroll: true });
                      }
                    }}
                  >
                    {editable ? (
                      <input
                        type="checkbox"
                        className="db-gutter-check"
                        title="Select all visible rows"
                        checked={pageSlice.length > 0 && pageSlice.every(({ origIdx }) => selectedRows.has(origIdx))}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedRows(new Set(pageSlice.map((x) => x.origIdx)));
                          } else {
                            setSelectedRows(new Set());
                          }
                        }}
                      />
                    ) : (
                      '#'
                    )}
                  </th>
                  {visibleColIndices.map((ci, colPos) => {
                    const colName = columns[ci];
                    const isSorted = paged
                      ? serverSortInfo.col === colName
                      : clientSort.col === ci;
                    const isDesc = paged ? serverSortInfo.desc : clientSort.desc;
                    const pinLeft = pinnedOffsets.get(ci);
                    const isPk = pkCols.has(colName.toLowerCase());
                    const isFk = fkByCol.has(colName);
                    const colSelected =
                      selBounds !== null && colPos >= selBounds.c1 && colPos <= selBounds.c2;
                    return (
                      <th
                        key={`${colName}:${ci}`}
                        style={{
                          width: colWidths[ci] || 120,
                          minWidth: colWidths[ci] || 120,
                          maxWidth: colWidths[ci] || 120,
                          ...(pinLeft !== undefined ? { left: pinLeft, zIndex: 3 } : {}),
                        }}
                        className={[
                          pinLeft !== undefined ? 'db-col-pinned' : '',
                          colSelected ? 'db-th-sel' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        <button type="button" onClick={() => handleHeaderClick(ci)} title={colName}>
                          {isPk && <KeyRound size={10} className="db-icon-pk" />}
                          {!isPk && isFk && <Link2 size={10} className="db-icon-fk" />}
                          <span className="truncate">{colName}</span>
                          {isSorted && (isDesc ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
                        </button>
                        <span
                          className="db-col-resizer"
                          title="Drag to resize, double-click to auto-fit"
                          onMouseDown={(e) => startColResize(e, ci)}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            autoFitCol(ci);
                          }}
                        />
                      </th>
                    );
                  })}
                  <th className="db-filler-col" />
                </tr>
              </thead>
              <tbody>
                {staged.inserts.map((ins, iIdx) => (
                  <tr key={ins.id} className="db-row-insert">
                    <td className="db-gutter-col">
                      <button
                        type="button"
                        className="db-del-insert"
                        title="Remove staged row"
                        onClick={() =>
                          setStaged((prev) => ({
                            ...prev,
                            inserts: prev.inserts.filter((x) => x.id !== ins.id),
                          }))
                        }
                      >
                        +{iIdx + 1}
                      </button>
                    </td>
                    {visibleColIndices.map((ci) => {
                      const val = ins.values[ci];
                      const rKey = 'ins:' + ins.id;
                      const isEd = editingCell?.rowKey === rKey && editingCell.colIdx === ci;
                      const pinLeft = pinnedOffsets.get(ci);
                      return (
                        <td
                          key={ci}
                          style={{
                            width: colWidths[ci] || 120,
                            maxWidth: colWidths[ci] || 120,
                            ...(pinLeft !== undefined ? { left: pinLeft } : {}),
                          }}
                          className={pinLeft !== undefined ? 'db-col-pinned' : ''}
                          onClick={() => openCellEditor(rKey, ci, val)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setCtxMenu({
                              x: e.clientX,
                              y: e.clientY,
                              rowIdx: -1,
                              row: ins.values,
                              colIdx: ci,
                              isInsert: ins.id,
                            });
                          }}
                        >
                          {isEd ? (
                            <input
                              autoFocus
                              className="db-cell-input"
                              value={editingCell.value}
                              onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                              onBlur={() => finishCellEdit(true)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  finishCellEdit(true);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  finishCellEdit(false);
                                }
                              }}
                            />
                          ) : (
                            <span className={val === null ? 'db-null-pill' : ''}>{text(val)}</span>
                          )}
                        </td>
                      );
                    })}
                    <td className="db-filler-col" />
                  </tr>
                ))}

                {padTop > 0 && (
                  <tr className="db-spacer-row" style={{ height: padTop }}>
                    <td colSpan={visibleColIndices.length + 2} />
                  </tr>
                )}

                {windowRows.map(({ r, origIdx }, localIdx) => {
                  const displayIdx = startIdx + localIdx;
                  const isDeleted = staged.deletes.has(origIdx);
                  const isSelected = selectedRows.has(origIdx);
                  const rowEdits = staged.updates.get(origIdx);
                  const rowInSel =
                    selBounds !== null && displayIdx >= selBounds.r1 && displayIdx <= selBounds.r2;
                  return (
                    <tr
                      key={origIdx}
                      className={
                        isDeleted
                          ? 'db-row-delete'
                          : rowEdits
                            ? 'db-row-dirty'
                            : isSelected
                              ? 'db-row-selected'
                              : ''
                      }
                    >
                      <td
                        className={'db-gutter-col' + (rowInSel ? ' db-gutter-sel' : '')}
                        onClick={(e) => {
                          if (editable) {
                            setSelectedRows((prev) => {
                              const next = new Set(prev);
                              if (next.has(origIdx)) next.delete(origIdx);
                              else next.add(origIdx);
                              return next;
                            });
                          } else if (visibleColIndices.length) {
                            const lastC = visibleColIndices.length - 1;
                            if (e.shiftKey && cellSel) {
                              setCellSel({
                                anchor: { r: cellSel.anchor.r, c: 0 },
                                focus: { r: displayIdx, c: lastC },
                              });
                            } else {
                              setCellSel({
                                anchor: { r: displayIdx, c: 0 },
                                focus: { r: displayIdx, c: lastC },
                              });
                            }
                            scrollRef.current?.focus({ preventScroll: true });
                          }
                        }}
                        onDoubleClick={() =>
                          setInspectCell({
                            col: columns[0] || '',
                            colIdx: 0,
                            rowIdx: origIdx,
                            value: effectiveCell(origIdx, 0, r[0] ?? null),
                            row: r,
                          })
                        }
                        title={
                          editable
                            ? 'Click to select row for delete, double-click to inspect'
                            : 'Click to select row (Shift+Click for range), double-click to inspect'
                        }
                      >
                        {editable ? (
                          <input
                            type="checkbox"
                            className="db-gutter-check"
                            checked={isSelected}
                            onChange={() => {}}
                            aria-label={`Select row ${first + displayIdx + 1}`}
                          />
                        ) : (
                          first + displayIdx + 1
                        )}
                      </td>
                      {visibleColIndices.map((ci, colPos) => {
                        const origVal = r[ci];
                        const val = effectiveCell(origIdx, ci, origVal);
                        const isDirty = rowEdits?.has(ci) || false;
                        const rKey = 'row:' + origIdx;
                        const isEd = editingCell?.rowKey === rKey && editingCell.colIdx === ci;
                        const pinLeft = pinnedOffsets.get(ci);
                        const isNum = typeof val === 'number';
                        const isBool = typeof val === 'boolean';
                        const fk = fkByCol.get(columns[ci]);

                        const inSel =
                          selBounds !== null &&
                          displayIdx >= selBounds.r1 &&
                          displayIdx <= selBounds.r2 &&
                          colPos >= selBounds.c1 &&
                          colPos <= selBounds.c2;
                        const isFocus =
                          focusPos !== null && focusPos.r === displayIdx && focusPos.c === colPos;

                        return (
                          <td
                            key={ci}
                            style={{
                              width: colWidths[ci] || 120,
                              maxWidth: colWidths[ci] || 120,
                              ...(pinLeft !== undefined ? { left: pinLeft } : {}),
                            }}
                            className={[
                              pinLeft !== undefined ? 'db-col-pinned' : '',
                              isDirty ? 'db-cell-dirty' : '',
                              isNum ? 'db-cell-num' : '',
                              inSel ? 'db-cell-sel' : '',
                              isFocus ? 'db-cell-focus' : '',
                              inSel && displayIdx === selBounds!.r1 ? 'db-sel-top' : '',
                              inSel && displayIdx === selBounds!.r2 ? 'db-sel-bottom' : '',
                              inSel && colPos === selBounds!.c1 ? 'db-sel-left' : '',
                              inSel && colPos === selBounds!.c2 ? 'db-sel-right' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            onMouseDown={(e) => {
                              if (e.button !== 0 || isEd) return;
                              if ((e.target as HTMLElement).closest('button, input')) return;
                              scrollRef.current?.focus({ preventScroll: true });
                              if (e.shiftKey && cellSel) {
                                setCellSel({ anchor: cellSel.anchor, focus: { r: displayIdx, c: colPos } });
                              } else {
                                setCellSel({
                                  anchor: { r: displayIdx, c: colPos },
                                  focus: { r: displayIdx, c: colPos },
                                });
                                draggingSelRef.current = true;
                              }
                            }}
                            onMouseEnter={() => {
                              if (!draggingSelRef.current) return;
                              setCellSel((prev) => {
                                if (!prev) return prev;
                                if (prev.focus.r === displayIdx && prev.focus.c === colPos) return prev;
                                return { anchor: prev.anchor, focus: { r: displayIdx, c: colPos } };
                              });
                            }}
                            onDoubleClick={() => {
                              if (editable && !isDeleted) openCellEditor(rKey, ci, val);
                              else
                                setInspectCell({
                                  col: columns[ci],
                                  colIdx: ci,
                                  rowIdx: origIdx,
                                  value: val,
                                  row: r,
                                });
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              if (!inSel) {
                                setCellSel({
                                  anchor: { r: displayIdx, c: colPos },
                                  focus: { r: displayIdx, c: colPos },
                                });
                              }
                              setCtxMenu({
                                x: e.clientX,
                                y: e.clientY,
                                rowIdx: origIdx,
                                row: r,
                                colIdx: ci,
                                visRowIdx: displayIdx,
                                visColPos: colPos,
                              });
                            }}
                          >
                            {isEd ? (
                              <input
                                autoFocus
                                className="db-cell-input"
                                value={editingCell.value}
                                onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                                onBlur={() => finishCellEdit(true)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    finishCellEdit(true);
                                    scrollRef.current?.focus({ preventScroll: true });
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    finishCellEdit(false);
                                    scrollRef.current?.focus({ preventScroll: true });
                                  } else if (e.key === 'Tab') {
                                    e.preventDefault();
                                    finishCellEdit(true);
                                    const nextPos = colPos + (e.shiftKey ? -1 : 1);
                                    const nextCi = visibleColIndices[nextPos];
                                    if (nextCi !== undefined) {
                                      setCellSel({
                                        anchor: { r: displayIdx, c: nextPos },
                                        focus: { r: displayIdx, c: nextPos },
                                      });
                                      openCellEditor(rKey, nextCi, effectiveCell(origIdx, nextCi, r[nextCi]));
                                    }
                                  }
                                }}
                              />
                            ) : (
                              <div className="db-cell-inner">
                                <span
                                  className={
                                    val === null
                                      ? 'db-null-pill'
                                      : isBool
                                        ? 'db-bool-pill'
                                        : typeof val === 'object'
                                          ? 'db-blob-pill'
                                          : columns[ci] === 'status'
                                            ? 'db-badge'
                                            : 'truncate'
                                  }
                                  title={val === null ? 'NULL' : text(val)}
                                >
                                  {text(val)}
                                </span>
                                {fk && val !== null && openRelated && (
                                  <button
                                    type="button"
                                    className="db-fk-jump"
                                    title={`Jump to ${fk.table}.${fk.to} = ${text(val)}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openRelated(fk.table, fk.to, val);
                                    }}
                                  >
                                    <ExternalLink size={10} />
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        );
                      })}
                      <td className="db-filler-col" />
                    </tr>
                  );
                })}

                {padBottom > 0 && (
                  <tr className="db-spacer-row" style={{ height: padBottom }}>
                    <td colSpan={visibleColIndices.length + 2} />
                  </tr>
                )}
              </tbody>
            </table>
            {!pageSlice.length && !staged.inserts.length && <p className="db-empty">No matching rows.</p>}
          </div>

          {recordOpen && (() => {
            const activeRowEntry = pageSlice[focusPos?.r ?? 0];
            const rq = recordSearch.trim().toLowerCase();
            return (
              <aside className="db-record-pane">
                <div className="db-record-head">
                  <strong>
                    {activeRowEntry ? `Row #${first + (focusPos?.r ?? 0) + 1}` : 'Record view'}
                  </strong>
                  <span className="grow" />
                  <Action icon={X} title="Close record view" click={() => setRecordOpen(false)} />
                </div>
                <div className="db-record-search">
                  <Search size={12} />
                  <input
                    value={recordSearch}
                    placeholder="Filter columns..."
                    onChange={(e) => setRecordSearch(e.target.value)}
                  />
                </div>
                <div className="db-scroll db-record-list">
                  {!activeRowEntry ? (
                    <p className="db-muted p-2">Select a row to inspect fields vertically.</p>
                  ) : (
                    columns.map((col, ci) => {
                      if (rq && !col.toLowerCase().includes(rq)) return null;
                      const val = effectiveCell(activeRowEntry.origIdx, ci, activeRowEntry.r[ci]);
                      const isPk = pkCols.has(col.toLowerCase());
                      return (
                        <div key={columnKeys[ci]} className="db-record-item">
                          <div className="db-record-col">
                            {isPk && <KeyRound size={10} className="db-icon-pk" />}
                            <span className="truncate" title={col}>
                              {col}
                            </span>
                            <span className="grow" />
                            <button
                              type="button"
                              className="db-record-btn"
                              title="Copy value"
                              onClick={() => {
                                void navigator.clipboard?.writeText(val === null ? '' : text(val));
                                flash(`Copied ${col}`);
                              }}
                            >
                              <Copy size={11} />
                            </button>
                            <button
                              type="button"
                              className="db-record-btn"
                              title="Open in code editor"
                              onClick={() =>
                                setInspectCell({
                                  col,
                                  colIdx: ci,
                                  rowIdx: activeRowEntry.origIdx,
                                  value: val,
                                  row: activeRowEntry.r,
                                })
                              }
                            >
                              <Eye size={11} />
                            </button>
                          </div>
                          <div
                            className={'db-record-val' + (val === null ? ' db-muted' : '')}
                            title={val === null ? 'NULL' : text(val)}
                          >
                            {val === null ? <span className="db-null-pill">NULL</span> : text(val)}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </aside>
            );
          })()}
          </div>

          <div className="db-bar db-pager">
            <span>
              {indexedRows.length ? (first + 1).toLocaleString() : 0} - {(first + pageSlice.length).toLocaleString()}{' '}
              {paged ? 'on this page' : 'of ' + indexedRows.length.toLocaleString()}
              {grid?.truncated ? ` · Truncated (${pageSize.toLocaleString()} cap)` : ''}
              {editable ? ' · Double-click / F2 to edit' : ''}
            </span>
            {selStats && (
              <span className="db-sel-stats">
                {selStats.totalCells.toLocaleString()} cells ({selStats.rowsCount.toLocaleString()}x
                {selStats.colsCount})
                {selStats.numCount > 0 &&
                  ` · Sum: ${fmtStat(selStats.sum)} · Avg: ${fmtStat(selStats.avg)}`}
              </span>
            )}
            <span className="grow" />
            {onPageSizeChange && (
              <Combobox
                size="sm"
                ariaLabel="Rows per page"
                className="w-28 shrink-0"
                value={String(pageSize)}
                options={PAGE_SIZE_OPTIONS}
                onChange={(v) => {
                  const nextSize = Number(v);
                  if (Number.isFinite(nextSize) && nextSize > 0) {
                    setOffset(0);
                    setCellSel(null);
                    onPageSizeChange(nextSize);
                  }
                }}
              />
            )}
            <Action
              icon={ChevronLeft}
              title="Previous page"
              disabled={disabled || first === 0}
              click={() => {
                setCellSel(null);
                if (paged) loadPage(page - 1);
                else setOffset(Math.max(0, offset - pageSize));
              }}
            />
            <input
              type="text"
              inputMode="numeric"
              className="db-page-jump"
              aria-label="Jump to page"
              title="Current page (type a number and press Enter to jump)"
              value={pageJump}
              placeholder={`Pg ${paged ? page + 1 : Math.floor(offset / pageSize) + 1}`}
              onChange={(e) => setPageJump(e.target.value.replace(/[^0-9]/g, ''))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  jumpToPage(pageJump);
                } else if (e.key === 'Escape') {
                  setPageJump('');
                }
              }}
              onBlur={() => {
                if (pageJump) jumpToPage(pageJump);
              }}
            />
            <Action
              icon={ChevronRight}
              title="Next page"
              disabled={
                disabled ||
                (paged ? (grid?.rows.length || 0) < pageSize : indexedRows.length <= offset + pageSize)
              }
              click={() => {
                setCellSel(null);
                if (paged) loadPage(page + 1);
                else setOffset(offset + pageSize);
              }}
            />
          </div>
        </>
      )}

      {ctxMenu && (
        <div
          ref={ctxRef}
          className="db-ctx-menu oc-surface-floating"
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 230),
            top: Math.min(ctxMenu.y, window.innerHeight - 380),
          }}
        >
          <button
            type="button"
            onClick={() => {
              copySelectionTsv(false);
              setCtxMenu(null);
            }}
          >
            <Copy size={12} /> Copy <small className="db-ctx-kbd">Ctrl+C</small>
          </button>
          <button
            type="button"
            onClick={() => {
              copySelectionTsv(true);
              setCtxMenu(null);
            }}
          >
            <Copy size={12} /> Copy with headers <small className="db-ctx-kbd">Ctrl+Shift+C</small>
          </button>
          <button
            type="button"
            onClick={() => {
              const v = ctxMenu.isInsert
                ? ctxMenu.row[ctxMenu.colIdx]
                : effectiveCell(ctxMenu.rowIdx, ctxMenu.colIdx, ctxMenu.row[ctxMenu.colIdx]);
              void navigator.clipboard.writeText(v === null ? '' : text(v));
              flash('Copied cell value');
              setCtxMenu(null);
            }}
          >
            <Copy size={12} /> Copy cell value
          </button>
          {ctxMenu.visRowIdx !== undefined && ctxMenu.visColPos !== undefined && (
            <>
              <div className="db-ctx-sep" />
              <button
                type="button"
                onClick={() => {
                  setCellSel({
                    anchor: { r: ctxMenu.visRowIdx!, c: 0 },
                    focus: { r: ctxMenu.visRowIdx!, c: Math.max(0, visibleColIndices.length - 1) },
                  });
                  setCtxMenu(null);
                  scrollRef.current?.focus({ preventScroll: true });
                }}
              >
                Select entire row
              </button>
              <button
                type="button"
                onClick={() => {
                  setCellSel({
                    anchor: { r: 0, c: ctxMenu.visColPos! },
                    focus: { r: Math.max(0, pageSlice.length - 1), c: ctxMenu.visColPos! },
                  });
                  setCtxMenu(null);
                  scrollRef.current?.focus({ preventScroll: true });
                }}
              >
                Select entire column
              </button>
              <button
                type="button"
                onClick={() => {
                  setCellSel({
                    anchor: { r: 0, c: 0 },
                    focus: {
                      r: Math.max(0, pageSlice.length - 1),
                      c: Math.max(0, visibleColIndices.length - 1),
                    },
                  });
                  setCtxMenu(null);
                  scrollRef.current?.focus({ preventScroll: true });
                }}
              >
                Select all <small className="db-ctx-kbd">Ctrl+A</small>
              </button>
            </>
          )}
          <div className="db-ctx-sep" />
          <button
            type="button"
            onClick={() => {
              const v = ctxMenu.isInsert
                ? ctxMenu.row[ctxMenu.colIdx]
                : effectiveCell(ctxMenu.rowIdx, ctxMenu.colIdx, ctxMenu.row[ctxMenu.colIdx]);
              setInspectCell({
                col: columns[ctxMenu.colIdx],
                colIdx: ctxMenu.colIdx,
                rowIdx: ctxMenu.rowIdx,
                isInsert: ctxMenu.isInsert,
                value: v,
                row: ctxMenu.row,
              });
              setCtxMenu(null);
            }}
          >
            <Eye size={12} /> {editable ? 'Edit / inspect JSON & text' : 'Inspect cell / JSON'}
          </button>
          {paged && object && (
            <button
              type="button"
              onClick={() => {
                const col = columns[ctxMenu.colIdx];
                const val = ctxMenu.row[ctxMenu.colIdx];
                const w = eqPredicate(source, col, val);
                setRawWhere(w);
                applyWhere(w);
                setCtxMenu(null);
              }}
            >
              <Filter size={12} /> Filter by this value
            </button>
          )}
          {fkByCol.has(columns[ctxMenu.colIdx]) && openRelated && ctxMenu.row[ctxMenu.colIdx] !== null && (
            <button
              type="button"
              onClick={() => {
                const fk = fkByCol.get(columns[ctxMenu.colIdx])!;
                openRelated(fk.table, fk.to, ctxMenu.row[ctxMenu.colIdx]);
                setCtxMenu(null);
              }}
            >
              <ExternalLink size={12} /> Jump to {fkByCol.get(columns[ctxMenu.colIdx])!.table}
            </button>
          )}
          <div className="db-ctx-sep" />
          <button
            type="button"
            onClick={() => {
              copyWithFormat('insert', getSelectedRowSlice(ctxMenu.row));
              setCtxMenu(null);
            }}
          >
            Copy row(s) as SQL INSERT
          </button>
          <button
            type="button"
            onClick={() => {
              copyWithFormat('update', getSelectedRowSlice(ctxMenu.row));
              setCtxMenu(null);
            }}
          >
            Copy row(s) as SQL UPDATE
          </button>
          <button
            type="button"
            onClick={() => {
              copyWithFormat('in', getSelectedRowSlice(ctxMenu.row).slice(0, 500), ctxMenu.colIdx);
              setCtxMenu(null);
            }}
          >
            Copy column as SQL IN (...)
          </button>
          <button
            type="button"
            onClick={() => {
              copyWithFormat('json', getSelectedRowSlice(ctxMenu.row));
              setCtxMenu(null);
            }}
          >
            Copy row(s) as JSON
          </button>
          <button
            type="button"
            onClick={() => {
              copyWithFormat('markdown', getSelectedRowSlice(ctxMenu.row));
              setCtxMenu(null);
            }}
          >
            Copy row(s) as Markdown
          </button>
          {editable && (
            <>
              <div className="db-ctx-sep" />
              <button
                type="button"
                onClick={() => {
                  if (ctxMenu.isInsert) stageInsertUpdate(ctxMenu.isInsert, ctxMenu.colIdx, null);
                  else stageUpdate(ctxMenu.rowIdx, ctxMenu.colIdx, null, ctxMenu.row[ctxMenu.colIdx]);
                  setCtxMenu(null);
                }}
              >
                Set cell to NULL
              </button>
              {!ctxMenu.isInsert && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      cloneRow(ctxMenu.row, ctxMenu.rowIdx);
                      setCtxMenu(null);
                    }}
                  >
                    <Plus size={12} /> Clone / duplicate row
                  </button>
                  <button
                    type="button"
                    className="db-ctx-danger"
                    onClick={() => {
                      setStaged((prev) => {
                        const deletes = new Set(prev.deletes);
                        if (deletes.has(ctxMenu.rowIdx)) deletes.delete(ctxMenu.rowIdx);
                        else deletes.add(ctxMenu.rowIdx);
                        return { ...prev, deletes };
                      });
                      setCtxMenu(null);
                    }}
                  >
                    <Trash2 size={12} /> {staged.deletes.has(ctxMenu.rowIdx) ? 'Undo delete row' : 'Stage delete row'}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}

      {inspectCell && (
        <CellEditorModal
          col={inspectCell.col}
          value={inspectCell.value}
          row={inspectCell.row}
          columns={columns}
          columnKeys={columnKeys}
          kind={source.kind}
          editable={
            editable &&
            (!!inspectCell.isInsert || !pkCols.has(inspectCell.col.toLowerCase())) &&
            (inspectCell.value === null || typeof inspectCell.value !== 'object')
          }
          onApply={(nextVal) => {
            if (inspectCell.isInsert) {
              stageInsertUpdate(inspectCell.isInsert, inspectCell.colIdx, nextVal);
            } else if (inspectCell.rowIdx >= 0) {
              const origVal = grid?.rows[inspectCell.rowIdx]?.[inspectCell.colIdx] ?? null;
              stageUpdate(
                inspectCell.rowIdx,
                inspectCell.colIdx,
                parseTypedInput(nextVal, origVal),
                origVal,
              );
            }
            flash(`Updated ${inspectCell.col}`);
          }}
          onClose={() => setInspectCell(null)}
        />
      )}

      {previewSql && (
        <Dialog title="Review staged SQL changes" close={() => setPreviewSql('')} wide>
          <p className="db-muted">
            These {pendingCount} change{pendingCount === 1 ? '' : 's'} will execute together inside one transaction.
          </p>
          <pre>{previewSql}</pre>
          <div className="db-row">
            <Action label="Close" click={() => setPreviewSql('')} />
            <span className="grow" />
            <Action primary icon={Check} label="Apply changes" disabled={disabled} click={commitStaged} />
          </div>
        </Dialog>
      )}
    </section>
  );
});
