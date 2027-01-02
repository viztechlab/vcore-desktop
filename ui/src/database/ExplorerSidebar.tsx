import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Eye,
  Folder,
  FunctionSquare,
  History,
  KeyRound,
  LayoutDashboard,
  Link2,
  ListTree,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Search,
  Star,
  Table2,
  Terminal,
  Type,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { Action } from './Controls';
import { isFile, objectKey, type Column, type DbObject, type ForeignKeyLink, type Source } from './model';
import type { NewObjectKind, ScriptAction } from './sql-utils';

const GROUPS: ReadonlyArray<readonly [string, string, LucideIcon]> = [
  ['table', 'Tables', Table2],
  ['view', 'Views', Eye],
  ['procedure', 'Procedures', Terminal],
  ['function', 'Functions', FunctionSquare],
  ['index', 'Indexes', ListTree],
  ['trigger', 'Triggers', Zap],
];

const GROUP_ICON: Record<string, LucideIcon> = {
  table: Table2,
  view: Eye,
  procedure: Terminal,
  function: FunctionSquare,
  index: ListTree,
  trigger: Zap,
};

const ROW_H = 26;
const OVERSCAN = 12;

type SearchMode = 'objects' | 'columns' | 'all';

const SEARCH_MODE_META: Record<SearchMode, { label: string; placeholder: string; next: SearchMode }> = {
  objects: { label: 'Objects', placeholder: 'Filter objects...', next: 'columns' },
  columns: { label: 'Columns', placeholder: 'Filter columns...', next: 'all' },
  all: { label: 'All', placeholder: 'Filter objects & columns...', next: 'objects' },
};

type IndexedObject = {
  obj: DbObject;
  key: string;
  selId: string;
  keyLower: string;
  colNamesLower: string[];
  pkList: Column[];
  fkSet: Set<string>;
  routineParams: string[];
  tblIndexes: DbObject[];
  tblTriggers: DbObject[];
  canExpand: boolean;
};

type FlatRow =
  | { id: string; kind: 'pin-heading' }
  | { id: string; kind: 'pin'; item: IndexedObject }
  | { id: string; kind: 'group'; objKind: string; label: string; count: number; open: boolean }
  | { id: string; kind: 'object'; item: IndexedObject; expanded: boolean }
  | { id: string; kind: 'subfolder'; folderId: string; label: string; count: number; open: boolean }
  | { id: string; kind: 'col'; col: Column; isFk: boolean }
  | { id: string; kind: 'pk'; col: Column }
  | { id: string; kind: 'fk'; link: ForeignKeyLink }
  | { id: string; kind: 'idx'; obj: DbObject }
  | { id: string; kind: 'trg'; obj: DbObject }
  | { id: string; kind: 'param'; text: string }
  | { id: string; kind: 'empty'; text: string };

type Props = {
  source: Source;
  objects: DbObject[];
  pins: string[];
  loading: boolean;
  savedCount: number;
  historyCount: number;
  dashCount: number;
  onRefresh: () => void;
  onOpenBuilder: (target?: DbObject) => void;
  onOpenObject: (obj: DbObject) => void;
  onInspectObject: (obj: DbObject) => void;
  onRunScriptAction: (obj: DbObject, action: ScriptAction, autoRun?: boolean) => void;
  onOpenNewTemplate: (kind: NewObjectKind) => void;
  onTogglePin: (key: string) => void;
  onCopyName: (name: string) => void;
  onOpenSaved: () => void;
  onOpenHistory: () => void;
  onOpenDashboard: () => void;
  onSplitterPointerDown: (e: PointerEvent) => void;
};

export const ExplorerSidebar = memo(function ExplorerSidebar({
  source,
  objects,
  pins,
  loading,
  savedCount,
  historyCount,
  dashCount,
  onRefresh,
  onOpenBuilder,
  onOpenObject,
  onInspectObject,
  onRunScriptAction,
  onOpenNewTemplate,
  onTogglePin,
  onCopyName,
  onOpenSaved,
  onOpenHistory,
  onOpenDashboard,
  onSplitterPointerDown,
}: Props) {
  const [search, setSearch] = useState('');
  const [searchMode, setSearchMode] = useState<SearchMode>('objects');
  const deferredSearch = useDeferredValue(search);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['table', 'procedure']));
  const [selectedObjKey, setSelectedObjKey] = useState('');
  const [explorerCtx, setExplorerCtx] = useState<{
    x: number;
    y: number;
    obj: DbObject;
    subOpen?: boolean;
  } | null>(null);
  const [groupCtx, setGroupCtx] = useState<{
    x: number;
    y: number;
    kind: string;
    label: string;
  } | null>(null);
  const explorerCtxRef = useRef<HTMLDivElement | null>(null);
  const groupCtxRef = useRef<HTMLDivElement | null>(null);

  // Virtualized scroll viewport
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(520);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight || 520));
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const onTreeScroll = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      if (scrollRef.current) setScrollTop(scrollRef.current.scrollTop);
    });
  }, []);

  const flip = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // Precompute all object lookup metadata once per schema load
  const indexed = useMemo(() => {
    const idxMap = new Map<string, DbObject[]>();
    const trgMap = new Map<string, DbObject[]>();
    for (const o of objects) {
      if (o.type !== 'index' && o.type !== 'trigger') continue;
      const tbl = (o.table || '').trim();
      if (!tbl) continue;
      const map = o.type === 'index' ? idxMap : trgMap;
      const bare = tbl.toLowerCase();
      const arrBare = map.get(bare);
      if (arrBare) arrBare.push(o);
      else map.set(bare, [o]);
      if (o.schema) {
        const qual = `${o.schema}.${tbl}`.toLowerCase();
        if (qual !== bare) {
          const arrQual = map.get(qual);
          if (arrQual) arrQual.push(o);
          else map.set(qual, [o]);
        }
      }
    }

    const byKey = new Map<string, IndexedObject>();
    const byKind: Record<string, IndexedObject[]> = {};
    for (const [kind] of GROUPS) byKind[kind] = [];

    for (const obj of objects) {
      const bucket = byKind[obj.type];
      if (!bucket) continue;
      const key = objectKey(obj);
      const keyLower = key.toLowerCase();
      const bareLower = obj.name.toLowerCase();
      const tblIndexes =
        obj.type === 'table' ? idxMap.get(keyLower) || idxMap.get(bareLower) || [] : [];
      const tblTriggers =
        obj.type === 'table' || obj.type === 'view'
          ? trgMap.get(keyLower) || trgMap.get(bareLower) || []
          : [];
      const routineParams =
        (obj.type === 'procedure' || obj.type === 'function') && obj.params
          ? obj.params
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      const canExpand =
        obj.type === 'table' ||
        (obj.type === 'view' && (obj.cols.length > 0 || tblTriggers.length > 0)) ||
        routineParams.length > 0;
      const item: IndexedObject = {
        obj,
        key,
        selId: `${obj.type}:${key}`,
        keyLower,
        colNamesLower: obj.cols.map((c) => c.name.toLowerCase()),
        pkList: obj.cols.filter((c) => c.pk),
        fkSet: new Set(obj.links.map((l) => l.from.toLowerCase())),
        routineParams,
        tblIndexes,
        tblTriggers,
        canExpand,
      };
      bucket.push(item);
      if (!byKey.has(key)) byKey.set(key, item);
    }

    return { byKey, byKind };
  }, [objects]);

  const pinSet = useMemo(() => new Set(pins), [pins]);

  const pinnedItems = useMemo(
    () => pins.map((k) => indexed.byKey.get(k)).filter((x): x is IndexedObject => !!x),
    [pins, indexed],
  );

  // Flatten only visible rows for O(1) DOM rendering via virtualization
  const flatRows = useMemo(() => {
    const rows: FlatRow[] = [];
    const q = deferredSearch.trim().toLowerCase();

    if (!q && pinnedItems.length > 0) {
      rows.push({ id: 'pin-heading', kind: 'pin-heading' });
      for (const item of pinnedItems) {
        rows.push({ id: 'pin:' + item.selId, kind: 'pin', item });
      }
    }

    for (const [objKind, label] of GROUPS) {
      const sourceList = indexed.byKind[objKind] || [];
      let matched: { item: IndexedObject; colMatchIndices: number[] | null }[];

      if (!q) {
        matched = sourceList.map((item) => ({ item, colMatchIndices: null }));
      } else if (searchMode === 'objects') {
        matched = [];
        for (const item of sourceList) {
          if (item.keyLower.includes(q)) {
            matched.push({ item, colMatchIndices: null });
          }
        }
      } else {
        matched = [];
        for (const item of sourceList) {
          const nameHit = searchMode === 'all' && item.keyLower.includes(q);
          let colHits: number[] | null = null;
          if (item.colNamesLower.length > 0) {
            for (let i = 0; i < item.colNamesLower.length; i += 1) {
              if (item.colNamesLower[i].includes(q)) {
                if (!colHits) colHits = [];
                colHits.push(i);
              }
            }
          }
          if (nameHit || colHits) {
            matched.push({ item, colMatchIndices: colHits });
          }
        }
      }

      const groupOpen = !!q || expanded.has(objKind);
      rows.push({
        id: 'grp:' + objKind,
        kind: 'group',
        objKind,
        label,
        count: matched.length,
        open: groupOpen,
      });

      if (!groupOpen) continue;

      for (const { item, colMatchIndices } of matched) {
        const { obj, selId, fkSet, pkList, routineParams, tblIndexes, tblTriggers } = item;
        const manualNodeOpen = expanded.has(selId);
        // Only auto-expand matching columns when query is >= 2 chars to avoid exploding on single-letter typing
        const autoExpandCols = q.length >= 2 && !!colMatchIndices;
        const nodeExpanded = manualNodeOpen || autoExpandCols;

        rows.push({ id: selId, kind: 'object', item, expanded: nodeExpanded });
        if (!nodeExpanded) continue;

        if (obj.type === 'table' || obj.type === 'view') {
          const colsFolderId = `${selId}::columns`;
          const manualColsOpen = expanded.has(colsFolderId);
          const showCols = manualColsOpen || autoExpandCols;
          rows.push({
            id: colsFolderId,
            kind: 'subfolder',
            folderId: colsFolderId,
            label: 'Columns',
            count: obj.cols.length,
            open: showCols,
          });
          if (showCols) {
            // When auto-expanded by search (not manually opened), show only matching columns for clarity & speed
            const colIndices =
              !manualColsOpen && autoExpandCols && colMatchIndices
                ? colMatchIndices
                : null;
            if (colIndices) {
              for (const ci of colIndices) {
                const col = obj.cols[ci];
                rows.push({
                  id: `${colsFolderId}:${col.name}`,
                  kind: 'col',
                  col,
                  isFk: fkSet.has(col.name.toLowerCase()),
                });
              }
            } else {
              for (const col of obj.cols) {
                rows.push({
                  id: `${colsFolderId}:${col.name}`,
                  kind: 'col',
                  col,
                  isFk: fkSet.has(col.name.toLowerCase()),
                });
              }
            }
          }

          if (manualNodeOpen) {
            const keyCount = pkList.length + obj.links.length;
            if (obj.type === 'table' && (source.kind !== 'odbc' || keyCount > 0)) {
              const keysFolderId = `${selId}::keys`;
              const showKeys = expanded.has(keysFolderId);
              rows.push({
                id: keysFolderId,
                kind: 'subfolder',
                folderId: keysFolderId,
                label: 'Keys',
                count: keyCount,
                open: showKeys,
              });
              if (showKeys) {
                for (const c of pkList) {
                  rows.push({ id: `${keysFolderId}:pk:${c.name}`, kind: 'pk', col: c });
                }
                for (const l of obj.links) {
                  rows.push({
                    id: `${keysFolderId}:fk:${l.from}:${l.table}:${l.to || ''}`,
                    kind: 'fk',
                    link: l,
                  });
                }
                if (keyCount === 0) {
                  rows.push({ id: `${keysFolderId}:empty`, kind: 'empty', text: 'No keys' });
                }
              }
            }

            if (obj.type === 'table' && source.kind !== 'odbc') {
              const idxFolderId = `${selId}::indexes`;
              const showIdx = expanded.has(idxFolderId);
              rows.push({
                id: idxFolderId,
                kind: 'subfolder',
                folderId: idxFolderId,
                label: 'Indexes',
                count: tblIndexes.length,
                open: showIdx,
              });
              if (showIdx) {
                if (tblIndexes.length) {
                  for (const idxObj of tblIndexes) {
                    rows.push({ id: `${idxFolderId}:${objectKey(idxObj)}`, kind: 'idx', obj: idxObj });
                  }
                } else {
                  rows.push({ id: `${idxFolderId}:empty`, kind: 'empty', text: 'No indexes' });
                }
              }
            }

            if ((obj.type === 'table' && source.kind !== 'odbc') || tblTriggers.length > 0) {
              const trgFolderId = `${selId}::triggers`;
              const showTrg = expanded.has(trgFolderId);
              rows.push({
                id: trgFolderId,
                kind: 'subfolder',
                folderId: trgFolderId,
                label: 'Triggers',
                count: tblTriggers.length,
                open: showTrg,
              });
              if (showTrg) {
                if (tblTriggers.length) {
                  for (const trgObj of tblTriggers) {
                    rows.push({ id: `${trgFolderId}:${objectKey(trgObj)}`, kind: 'trg', obj: trgObj });
                  }
                } else {
                  rows.push({ id: `${trgFolderId}:empty`, kind: 'empty', text: 'No triggers' });
                }
              }
            }
          }
        } else if (routineParams.length > 0) {
          const paramsFolderId = `${selId}::params`;
          const showParams = expanded.has(paramsFolderId);
          rows.push({
            id: paramsFolderId,
            kind: 'subfolder',
            folderId: paramsFolderId,
            label: 'Parameters',
            count: routineParams.length,
            open: showParams,
          });
          if (showParams) {
            for (let pi = 0; pi < routineParams.length; pi += 1) {
              rows.push({ id: `${paramsFolderId}:${pi}`, kind: 'param', text: routineParams[pi] });
            }
          }
        }
      }
    }

    return rows;
  }, [deferredSearch, searchMode, pinnedItems, indexed, expanded, source.kind]);

  // Close context menus on outside mousedown or Escape
  useEffect(() => {
    if (!explorerCtx && !groupCtx) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (explorerCtxRef.current && !explorerCtxRef.current.contains(e.target as Node)) {
        setExplorerCtx(null);
      }
      if (groupCtxRef.current && !groupCtxRef.current.contains(e.target as Node)) {
        setGroupCtx(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExplorerCtx(null);
        setGroupCtx(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [explorerCtx, groupCtx]);

  const openExplorerMenu = useCallback((e: ReactMouseEvent, o: DbObject) => {
    e.preventDefault();
    e.stopPropagation();
    setGroupCtx(null);
    const key = objectKey(o);
    setSelectedObjKey(`${o.type}:${key}`);
    const x = Math.min(e.clientX, window.innerWidth - 240);
    const y = Math.min(e.clientY, window.innerHeight - 320);
    setExplorerCtx({ x: Math.max(8, x), y: Math.max(8, y), obj: o, subOpen: false });
  }, []);

  const openGroupMenu = useCallback((e: ReactMouseEvent, kind: string, label: string) => {
    e.preventDefault();
    e.stopPropagation();
    setExplorerCtx(null);
    const x = Math.min(e.clientX, window.innerWidth - 230);
    const y = Math.min(e.clientY, window.innerHeight - 200);
    setGroupCtx({ x: Math.max(8, x), y: Math.max(8, y), kind, label });
  }, []);

  // Virtual window slice
  const totalRows = flatRows.length;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const endIdx = Math.min(totalRows, Math.ceil((scrollTop + viewportH) / ROW_H) + OVERSCAN);
  const padTop = startIdx * ROW_H;
  const padBottom = Math.max(0, (totalRows - endIdx) * ROW_H);
  const visibleRows = flatRows.slice(startIdx, endIdx);

  return (
    <aside className="db-explorer">
      <div className="db-bar">
        <strong>Explorer</strong>
        <span className="grow" />
        <Action icon={RefreshCw} title="Refresh schema" disabled={loading} click={onRefresh} />
        <Action icon={Plus} title="Table designer" click={() => onOpenBuilder(undefined)} />
      </div>
      <div className="db-search">
        <Search size={13} />
        <button
          type="button"
          className="db-search-mode"
          title={`Search mode: ${SEARCH_MODE_META[searchMode].label} (click to switch: Objects -> Columns -> All)`}
          aria-label={`Search mode: ${SEARCH_MODE_META[searchMode].label}`}
          onClick={() => {
            setSearchMode((m) => SEARCH_MODE_META[m].next);
            if (scrollRef.current && scrollRef.current.scrollTop !== 0) {
              scrollRef.current.scrollTop = 0;
              setScrollTop(0);
            }
          }}
        >
          {SEARCH_MODE_META[searchMode].label}
        </button>
        <input
          value={search}
          placeholder={SEARCH_MODE_META[searchMode].placeholder}
          onChange={(e) => {
            setSearch(e.target.value);
            if (scrollRef.current && scrollRef.current.scrollTop !== 0) {
              scrollRef.current.scrollTop = 0;
              setScrollTop(0);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && search) {
              e.preventDefault();
              setSearch('');
            }
          }}
        />
        {search && (
          <button
            type="button"
            className="db-search-clear"
            title="Clear filter"
            aria-label="Clear filter"
            onClick={() => setSearch('')}
          >
            <X size={12} />
          </button>
        )}
      </div>
      <div ref={scrollRef} className="db-scroll db-tree" onScroll={onTreeScroll}>
        {loading && <p className="db-muted p-2">Loading schema...</p>}
        {padTop > 0 && <div style={{ height: padTop }} aria-hidden />}
        {visibleRows.map((row) => {
          switch (row.kind) {
            case 'pin-heading':
              return (
                <div key={row.id} className="db-vrow db-pin-heading">
                  <Pin size={11} /> Pinned
                </div>
              );
            case 'pin': {
              const { obj, key, selId } = row.item;
              return (
                <div
                  key={row.id}
                  className={'db-vrow db-leaf db-pin-leaf ' + (selectedObjKey === selId ? 'db-active' : '')}
                  onContextMenu={(e) => openExplorerMenu(e, obj)}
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
                    onClick={() => onTogglePin(key)}
                  >
                    <Pin size={10} />
                  </button>
                </div>
              );
            }
            case 'group':
              return (
                <div
                  key={row.id}
                  className="db-vrow db-group-row"
                  onContextMenu={(e) => openGroupMenu(e, row.objKind, row.label)}
                >
                  <Action
                    label={row.label}
                    icon={row.open ? ChevronDown : ChevronRight}
                    title={`${row.label} (right-click for actions)`}
                    click={() => flip(row.objKind)}
                  >
                    <small>{row.count}</small>
                  </Action>
                </div>
              );
            case 'object': {
              const { obj, key, selId, canExpand } = row.item;
              const isPinned = pinSet.has(key);
              const Icon = GROUP_ICON[obj.type] || Table2;
              return (
                <div
                  key={row.id}
                  className={'db-vrow db-leaf ' + (selectedObjKey === selId ? 'db-active' : '')}
                  onContextMenu={(e) => openExplorerMenu(e, obj)}
                >
                  <Action
                    icon={row.expanded ? ChevronDown : ChevronRight}
                    disabled={!canExpand}
                    title={canExpand ? 'Expand ' + key : key}
                    click={() => flip(selId)}
                  />
                  <Action
                    icon={Icon}
                    title={(obj.params ? `${key}(${obj.params})` : key) + ' (right-click for actions)'}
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
                    onClick={() => onTogglePin(key)}
                  >
                    <Pin size={10} />
                  </button>
                </div>
              );
            }
            case 'subfolder':
              return (
                <button
                  key={row.id}
                  type="button"
                  className="db-vrow db-subfolder"
                  onClick={() => flip(row.folderId)}
                >
                  {row.open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  <Folder size={12} className="db-folder-icon" />
                  <span>{row.label}</span>
                  <small>{row.count}</small>
                </button>
              );
            case 'col': {
              const { col: c, isFk } = row;
              return (
                <div
                  key={row.id}
                  className="db-vrow db-col db-col-nested"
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
            }
            case 'pk':
              return (
                <div key={row.id} className="db-vrow db-col db-col-nested">
                  <KeyRound size={11} className="db-icon-pk" />
                  <span className="truncate">{row.col.name}</span>
                  <small>PK</small>
                </div>
              );
            case 'fk':
              return (
                <div
                  key={row.id}
                  className="db-vrow db-col db-col-nested"
                  title={`${row.link.from} -> ${row.link.table}${row.link.to ? '.' + row.link.to : ''}`}
                >
                  <Link2 size={11} className="db-icon-fk" />
                  <span className="truncate">{row.link.from}</span>
                  <small>{`-> ${row.link.table}`}</small>
                </div>
              );
            case 'idx':
              return (
                <div
                  key={row.id}
                  className="db-vrow db-col db-col-nested db-col-clickable"
                  title={`${row.obj.name} (right-click for actions)`}
                  onContextMenu={(e) => openExplorerMenu(e, row.obj)}
                >
                  <KeyRound size={11} />
                  <span className="truncate">{row.obj.name}</span>
                  <small>IDX</small>
                </div>
              );
            case 'trg':
              return (
                <div
                  key={row.id}
                  className="db-vrow db-col db-col-nested db-col-clickable"
                  title={`${row.obj.name} (right-click for actions)`}
                  onContextMenu={(e) => openExplorerMenu(e, row.obj)}
                >
                  <Zap size={11} />
                  <span className="truncate">{row.obj.name}</span>
                  <small>TRG</small>
                </div>
              );
            case 'param':
              return (
                <div key={row.id} className="db-vrow db-col db-col-nested">
                  <Type size={11} />
                  <span className="truncate">{row.text}</span>
                </div>
              );
            case 'empty':
              return (
                <div key={row.id} className="db-vrow db-col db-col-nested db-muted">
                  {row.text}
                </div>
              );
          }
        })}
        {padBottom > 0 && <div style={{ height: padBottom }} aria-hidden />}
      </div>
      <div className="db-library">
        <Action label="Saved queries" icon={Star} click={onOpenSaved}>
          <small>{savedCount}</small>
        </Action>
        <Action label="Query history" icon={History} click={onOpenHistory}>
          <small>{historyCount}</small>
        </Action>
        <Action label="Dashboard" icon={LayoutDashboard} click={onOpenDashboard}>
          <small>{dashCount}</small>
        </Action>
      </div>
      <div className="db-split" onPointerDown={onSplitterPointerDown} />

      {groupCtx && (
        <div
          ref={groupCtxRef}
          className="db-ctx-menu"
          style={{ left: groupCtx.x, top: groupCtx.y }}
          role="menu"
        >
          {groupCtx.kind === 'table' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setGroupCtx(null);
                  onOpenBuilder(undefined);
                }}
              >
                <Plus size={12} /> New Table (Designer)...
              </button>
              <button
                type="button"
                onClick={() => {
                  setGroupCtx(null);
                  onOpenNewTemplate('table');
                }}
              >
                <Code2 size={12} /> New Table (SQL)...
              </button>
              <div className="db-ctx-sep" />
            </>
          )}
          {groupCtx.kind === 'view' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setGroupCtx(null);
                  onOpenNewTemplate('view');
                }}
              >
                <Plus size={12} /> New View...
              </button>
              <div className="db-ctx-sep" />
            </>
          )}
          {groupCtx.kind === 'procedure' && !isFile(source) && (
            <>
              <button
                type="button"
                onClick={() => {
                  setGroupCtx(null);
                  onOpenNewTemplate('procedure');
                }}
              >
                <Plus size={12} /> New Stored Procedure...
              </button>
              <div className="db-ctx-sep" />
            </>
          )}
          {groupCtx.kind === 'function' && !isFile(source) && (
            <>
              <button
                type="button"
                onClick={() => {
                  setGroupCtx(null);
                  onOpenNewTemplate('function_scalar');
                }}
              >
                <Plus size={12} /> New Scalar Function...
              </button>
              {(source.kind === 'sqlserver' || source.kind === 'postgres') && (
                <button
                  type="button"
                  onClick={() => {
                    setGroupCtx(null);
                    onOpenNewTemplate('function_table');
                  }}
                >
                  <Plus size={12} /> New Table-Valued Function...
                </button>
              )}
              <div className="db-ctx-sep" />
            </>
          )}
          {groupCtx.kind === 'index' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setGroupCtx(null);
                  onOpenNewTemplate('index');
                }}
              >
                <Plus size={12} /> New Index...
              </button>
              <div className="db-ctx-sep" />
            </>
          )}
          {groupCtx.kind === 'trigger' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setGroupCtx(null);
                  onOpenNewTemplate('trigger');
                }}
              >
                <Plus size={12} /> New Trigger...
              </button>
              <div className="db-ctx-sep" />
            </>
          )}
          <button
            type="button"
            onClick={() => {
              flip(groupCtx.kind);
              setGroupCtx(null);
            }}
          >
            {expanded.has(groupCtx.kind) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{' '}
            {expanded.has(groupCtx.kind) ? 'Collapse' : 'Expand'} {groupCtx.label}
          </button>
          <button
            type="button"
            onClick={() => {
              setGroupCtx(null);
              onRefresh();
            }}
          >
            <RefreshCw size={12} /> Refresh
          </button>
        </div>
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
                  onOpenBuilder(undefined);
                }}
              >
                <Plus size={12} /> New Table...
              </button>
              <button
                type="button"
                onClick={() => {
                  const o = explorerCtx.obj;
                  setExplorerCtx(null);
                  if (source.kind !== 'local') onOpenBuilder(o);
                  else onInspectObject(o);
                }}
              >
                <Pencil size={12} /> Design
              </button>
              <button
                type="button"
                onClick={() => {
                  const o = explorerCtx.obj;
                  setExplorerCtx(null);
                  onRunScriptAction(o, 'select_top', true);
                }}
              >
                <Play size={12} /> Select Top 1000 Rows
              </button>
              <button
                type="button"
                onClick={() => {
                  const o = explorerCtx.obj;
                  setExplorerCtx(null);
                  onOpenObject(o);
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
                onClick={() => {
                  const o = explorerCtx.obj;
                  setExplorerCtx(null);
                  onRunScriptAction(o, 'select_top', true);
                }}
              >
                <Play size={12} /> Select Top 1000 Rows
              </button>
              <button
                type="button"
                onClick={() => {
                  const o = explorerCtx.obj;
                  setExplorerCtx(null);
                  onOpenObject(o);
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
                onClick={() => {
                  const o = explorerCtx.obj;
                  setExplorerCtx(null);
                  onRunScriptAction(o, 'execute', false);
                }}
              >
                <Play size={12} />{' '}
                {explorerCtx.obj.type === 'procedure' ? 'Execute Stored Procedure...' : 'Call Function...'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const o = explorerCtx.obj;
                  setExplorerCtx(null);
                  onRunScriptAction(o, 'alter', false);
                }}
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
                <button
                  type="button"
                  onClick={() => {
                    const o = explorerCtx.obj;
                    setExplorerCtx(null);
                    onRunScriptAction(o, 'create');
                  }}
                >
                  CREATE To New Query Tab
                </button>
                {(explorerCtx.obj.type === 'table' ||
                  explorerCtx.obj.type === 'view' ||
                  explorerCtx.obj.type === 'procedure' ||
                  explorerCtx.obj.type === 'function') && (
                  <button
                    type="button"
                    onClick={() => {
                      const o = explorerCtx.obj;
                      setExplorerCtx(null);
                      onRunScriptAction(o, 'alter');
                    }}
                  >
                    ALTER To New Query Tab
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const o = explorerCtx.obj;
                    setExplorerCtx(null);
                    onRunScriptAction(o, 'drop');
                  }}
                >
                  DROP To New Query Tab
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const o = explorerCtx.obj;
                    setExplorerCtx(null);
                    onRunScriptAction(o, 'drop_create');
                  }}
                >
                  DROP And CREATE To
                </button>
                {(explorerCtx.obj.type === 'table' || explorerCtx.obj.type === 'view') && (
                  <>
                    <div className="db-ctx-sep" />
                    <button
                      type="button"
                      onClick={() => {
                        const o = explorerCtx.obj;
                        setExplorerCtx(null);
                        onRunScriptAction(o, 'select');
                      }}
                    >
                      SELECT To New Query Tab
                    </button>
                  </>
                )}
                {explorerCtx.obj.type === 'table' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const o = explorerCtx.obj;
                        setExplorerCtx(null);
                        onRunScriptAction(o, 'insert');
                      }}
                    >
                      INSERT To New Query Tab
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const o = explorerCtx.obj;
                        setExplorerCtx(null);
                        onRunScriptAction(o, 'update');
                      }}
                    >
                      UPDATE To New Query Tab
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const o = explorerCtx.obj;
                        setExplorerCtx(null);
                        onRunScriptAction(o, 'delete');
                      }}
                    >
                      DELETE To New Query Tab
                    </button>
                  </>
                )}
                {(explorerCtx.obj.type === 'procedure' || explorerCtx.obj.type === 'function') && (
                  <>
                    <div className="db-ctx-sep" />
                    <button
                      type="button"
                      onClick={() => {
                        const o = explorerCtx.obj;
                        setExplorerCtx(null);
                        onRunScriptAction(o, 'execute');
                      }}
                    >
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
              onInspectObject(o);
            }}
          >
            <ListTree size={12} /> Properties / Definition
          </button>
          <button
            type="button"
            onClick={() => {
              const key = objectKey(explorerCtx.obj);
              setExplorerCtx(null);
              onTogglePin(key);
            }}
          >
            <Pin size={12} /> {pinSet.has(objectKey(explorerCtx.obj)) ? 'Unpin' : 'Pin to top'}
          </button>
          <button
            type="button"
            onClick={() => {
              const qn = objectKey(explorerCtx.obj);
              setExplorerCtx(null);
              onCopyName(qn);
            }}
          >
            <Copy size={12} /> Copy Name
          </button>
          <div className="db-ctx-sep" />
          <button
            type="button"
            onClick={() => {
              setExplorerCtx(null);
              onRefresh();
            }}
          >
            <RefreshCw size={12} /> Refresh
          </button>
        </div>
      )}
    </aside>
  );
});
