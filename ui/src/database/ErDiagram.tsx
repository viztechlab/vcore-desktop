import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import {
  Download,
  KeyRound,
  LayoutGrid,
  Link2,
  Maximize2,
  Search,
  Table2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { saveBlobDownload } from '../lib/downloads';
import { useCommittedRef } from '../lib/use-committed-ref';
import { Action } from './Controls';
import { objectKey, stateGet, statePut, type DbObject } from './model';

type Pos = { x: number; y: number };
type LayoutMap = Record<string, Pos>;

const CARD_W = 224;
const ROW_H = 21;
const HEAD_H = 34;

function escXml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function autoLayout(tables: DbObject[]): LayoutMap {
  // Place tables with the most relationships near the center in a clean layered grid.
  const degree = new Map<string, number>();
  for (const t of tables) {
    const k = objectKey(t);
    degree.set(k, (degree.get(k) || 0) + t.links.length);
    for (const l of t.links) {
      degree.set(l.table, (degree.get(l.table) || 0) + 1);
    }
  }
  // oxlint-disable-next-line unicorn/no-array-sort
  const sorted = [...tables].sort((a, b) => (degree.get(objectKey(b)) || 0) - (degree.get(objectKey(a)) || 0));
  const cols = Math.max(2, Math.ceil(Math.sqrt(sorted.length)));
  const positions: LayoutMap = {};
  const colHeights = Array.from({ length: cols }, () => 40);
  sorted.forEach((t, idx) => {
    const col = idx % cols;
    const x = 40 + col * (CARD_W + 76);
    const y = colHeights[col];
    positions[objectKey(t)] = { x, y };
    const cardH = HEAD_H + Math.min(14, t.cols.length) * ROW_H + 20;
    colHeights[col] += cardH + 38;
  });
  return positions;
}

export const ErDiagram = memo(function ErDiagram({
  objects,
  storageKey,
  open,
}: {
  objects: DbObject[];
  storageKey: string;
  open: (o: DbObject) => void;
}) {
  const allTables = useMemo(() => objects.filter((o) => o.type === 'table'), [objects]);
  const [scope, setScope] = useState<'all' | 'focus'>('all');
  const [focusKey, setFocusKey] = useState<string>('');
  const [search, setSearch] = useState('');
  const [positions, setPositions] = useState<LayoutMap>({});
  const [zoom, setZoom] = useState(0.95);
  const [pan, setPan] = useState<Pos>({ x: 0, y: 0 });
  const [hovered, setHovered] = useState<string>('');
  const dragRef = useRef<{
    kind: 'pan' | 'node';
    key?: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    latestX: number;
    latestY: number;
  } | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const positionsRef = useCommittedRef(positions);

  useEffect(
    () => () => {
      if (dragRafRef.current !== null) cancelAnimationFrame(dragRafRef.current);
    },
    [],
  );

  useEffect(() => {
    let alive = true;
    void stateGet<LayoutMap>(storageKey + '.er', {}).then((saved) => {
      if (!alive) return;
      const base = autoLayout(allTables);
      setPositions({ ...base, ...saved });
    });
    return () => {
      alive = false;
    };
  }, [storageKey, allTables]);

  const tables = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = allTables;
    if (scope === 'focus' && focusKey) {
      const root = allTables.find((t) => objectKey(t) === focusKey);
      if (root) {
        const names = new Set<string>([objectKey(root), root.name]);
        for (const l of root.links) names.add(l.table);
        for (const t of allTables) {
          if (t.links.some((l) => l.table === root.name || l.table === objectKey(root))) {
            names.add(objectKey(t));
            names.add(t.name);
          }
        }
        list = allTables.filter((t) => names.has(objectKey(t)) || names.has(t.name));
      }
    }
    if (q) list = list.filter((t) => objectKey(t).toLowerCase().includes(q));
    return list;
  }, [allTables, scope, focusKey, search]);

  const tableByKey = useMemo(() => {
    const map = new Map<string, DbObject>();
    for (const t of tables) {
      map.set(objectKey(t), t);
      map.set(t.name, t);
    }
    return map;
  }, [tables]);

  const edges = useMemo(() => {
    const list: {
      id: string;
      fromKey: string;
      toKey: string;
      fromCol: string;
      toCol: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }[] = [];
    for (const t of tables) {
      const fk = objectKey(t);
      const fromPos = positions[fk];
      if (!fromPos) continue;
      for (const l of t.links) {
        const target = tableByKey.get(l.table);
        if (!target) continue;
        const tk = objectKey(target);
        const toPos = positions[tk];
        if (!toPos) continue;
        const fromColIdx = Math.max(0, Math.min(13, t.cols.findIndex((c) => c.name === l.from)));
        const toColIdx = Math.max(
          0,
          Math.min(13, target.cols.findIndex((c) => (l.to ? c.name === l.to : c.pk))),
        );
        const leftToRight = fromPos.x <= toPos.x;
        const x1 = leftToRight ? fromPos.x + CARD_W : fromPos.x;
        const x2 = leftToRight ? toPos.x : toPos.x + CARD_W;
        const y1 = fromPos.y + HEAD_H + fromColIdx * ROW_H + ROW_H / 2;
        const y2 = toPos.y + HEAD_H + toColIdx * ROW_H + ROW_H / 2;
        list.push({
          id: `${fk}.${l.from}->${tk}.${l.to || 'pk'}`,
          fromKey: fk,
          toKey: tk,
          fromCol: l.from,
          toCol: l.to || 'PK',
          x1,
          y1,
          x2,
          y2,
        });
      }
    }
    return list;
  }, [tables, positions, tableByKey]);

  function onCanvasPointerDown(e: PointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('.db-er-node')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
      latestX: pan.x,
      latestY: pan.y,
    };
  }

  function onNodePointerDown(e: PointerEvent<HTMLDivElement>, key: string) {
    if ((e.target as HTMLElement).closest('button')) return;
    e.stopPropagation();
    const pos = positions[key] || { x: 40, y: 40 };
    canvasRef.current?.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: 'node',
      key,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
      latestX: pos.x,
      latestY: pos.y,
    };
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (d.kind === 'pan') {
      d.latestX = d.origX + dx;
      d.latestY = d.origY + dy;
      if (dragRafRef.current === null) {
        dragRafRef.current = requestAnimationFrame(() => {
          dragRafRef.current = null;
          if (stageRef.current && dragRef.current) {
            stageRef.current.style.transform = `translate(${dragRef.current.latestX}px, ${dragRef.current.latestY}px) scale(${zoom})`;
          }
        });
      }
    } else if (d.key) {
      d.latestX = Math.max(0, Math.round(d.origX + dx / zoom));
      d.latestY = Math.max(0, Math.round(d.origY + dy / zoom));
      const key = d.key;
      if (dragRafRef.current === null) {
        dragRafRef.current = requestAnimationFrame(() => {
          dragRafRef.current = null;
          if (!dragRef.current) return;
          const nx = dragRef.current.latestX;
          const ny = dragRef.current.latestY;
          setPositions((prev) => ({ ...prev, [key]: { x: nx, y: ny } }));
        });
      }
    }
  }

  function onPointerUp() {
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    const d = dragRef.current;
    if (d?.kind === 'pan') {
      setPan({ x: d.latestX, y: d.latestY });
    } else if (d?.kind === 'node' && d.key) {
      const next = { ...positionsRef.current, [d.key]: { x: d.latestX, y: d.latestY } };
      setPositions(next);
      void statePut(storageKey + '.er', next);
    }
    dragRef.current = null;
  }

  function resetLayout() {
    const fresh = autoLayout(allTables);
    setPositions(fresh);
    setPan({ x: 0, y: 0 });
    setZoom(0.95);
    void statePut(storageKey + '.er', fresh);
  }

  async function exportSvg() {
    let maxX = 800;
    let maxY = 500;
    for (const t of tables) {
      const p = positions[objectKey(t)];
      if (!p) continue;
      maxX = Math.max(maxX, p.x + CARD_W + 80);
      maxY = Math.max(maxY, p.y + HEAD_H + Math.min(14, t.cols.length) * ROW_H + 80);
    }
    const paths = edges
      .map((e) => {
        const dx = Math.max(40, Math.abs(e.x2 - e.x1) * 0.45);
        const c1x = e.x1 < e.x2 ? e.x1 + dx : e.x1 - dx;
        const c2x = e.x1 < e.x2 ? e.x2 - dx : e.x2 + dx;
        return `<path d="M${e.x1},${e.y1} C${c1x},${e.y1} ${c2x},${e.y2} ${e.x2},${e.y2}" fill="none" stroke="#6366f1" stroke-width="1.6"/>`;
      })
      .join('');
    const boxes = tables
      .map((t) => {
        const k = objectKey(t);
        const p = positions[k] || { x: 40, y: 40 };
        const visibleCols = t.cols.slice(0, 14);
        const h = HEAD_H + visibleCols.length * ROW_H + 10;
        const colsSvg = visibleCols
          .map(
            (c, i) =>
              `<text x="${p.x + 10}" y="${p.y + HEAD_H + i * ROW_H + 14}" font-size="11" fill="#e5e7eb">${c.pk ? 'PK ' : ''}${escXml(c.name)}</text><text x="${p.x + CARD_W - 10}" y="${p.y + HEAD_H + i * ROW_H + 14}" text-anchor="end" font-size="10" fill="#9ca3af">${escXml(c.type)}</text>`,
          )
          .join('');
        return `<rect x="${p.x}" y="${p.y}" width="${CARD_W}" height="${h}" rx="8" fill="#18181b" stroke="#3f3f46"/><text x="${p.x + 10}" y="${p.y + 22}" font-size="12" font-weight="600" fill="#ffffff">${escXml(k)}</text>${colsSvg}`;
      })
      .join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${maxX}" height="${maxY}" style="background:#0f1117;font-family:system-ui,sans-serif">${paths}${boxes}</svg>`;
    await saveBlobDownload(new Blob([svg], { type: 'image/svg+xml' }), 'schema-er-diagram.svg');
  }

  if (!allTables.length) return <p className="db-empty">No tables available in this schema.</p>;

  return (
    <div className="db-er-shell">
      <div className="db-bar db-er-bar">
        <strong>ER Diagram</strong>
        <span className="db-badge">
          {tables.length} tables · {edges.length} links
        </span>
        <label className="db-er-search">
          <Search size={13} />
          <input value={search} placeholder="Filter tables..." onChange={(e) => setSearch(e.target.value)} />
        </label>
        <Action
          label={scope === 'all' ? 'All tables' : 'Focused (1-hop)'}
          active={scope === 'focus'}
          click={() => {
            if (scope === 'all' && !focusKey && allTables[0]) setFocusKey(objectKey(allTables[0]));
            setScope(scope === 'all' ? 'focus' : 'all');
          }}
        />
        <span className="grow" />
        <Action icon={ZoomOut} title="Zoom out" click={() => setZoom((z) => Math.max(0.4, Math.round((z - 0.12) * 100) / 100))} />
        <small>{Math.round(zoom * 100)}%</small>
        <Action icon={ZoomIn} title="Zoom in" click={() => setZoom((z) => Math.min(1.8, Math.round((z + 0.12) * 100) / 100))} />
        <Action icon={Maximize2} title="Reset pan & zoom" click={() => { setPan({ x: 0, y: 0 }); setZoom(0.95); }} />
        <Action icon={LayoutGrid} label="Auto layout" click={resetLayout} />
        <Action icon={Download} label="Export SVG" click={() => void exportSvg()} />
      </div>
      <div
        ref={canvasRef}
        className="db-er-canvas db-map"
        onPointerDown={onCanvasPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            setZoom((z) => Math.max(0.4, Math.min(1.8, Math.round((z - e.deltaY * 0.001) * 100) / 100)));
          }
        }}
      >
        <div
          ref={stageRef}
          className="db-er-stage"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        >
          <svg className="db-er-edges" width={4000} height={4000}>
            <defs>
              <marker id="db-fk-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)" />
              </marker>
            </defs>
            {edges.map((e) => {
              const dx = Math.max(40, Math.abs(e.x2 - e.x1) * 0.45);
              const c1x = e.x1 < e.x2 ? e.x1 + dx : e.x1 - dx;
              const c2x = e.x1 < e.x2 ? e.x2 - dx : e.x2 + dx;
              const active = hovered && (hovered === e.fromKey || hovered === e.toKey);
              return (
                <path
                  key={e.id}
                  d={`M${e.x1},${e.y1} C${c1x},${e.y1} ${c2x},${e.y2} ${e.x2},${e.y2}`}
                  fill="none"
                  stroke={active ? 'var(--accent)' : 'var(--border-hover)'}
                  strokeWidth={active ? 2.2 : 1.4}
                  opacity={hovered && !active ? 0.25 : 0.9}
                  markerEnd="url(#db-fk-arrow)"
                >
                  <title>{`${e.fromKey}.${e.fromCol} -> ${e.toKey}.${e.toCol}`}</title>
                </path>
              );
            })}
          </svg>
          {tables.map((t) => {
            const k = objectKey(t);
            const p = positions[k] || { x: 40, y: 40 };
            const fkCols = new Set(t.links.map((l) => l.from));
            const visibleCols = t.cols.slice(0, 14);
            return (
              <div
                key={k}
                className={'db-er-node' + (hovered === k || focusKey === k ? ' db-er-active' : '')}
                style={{ left: p.x, top: p.y, width: CARD_W }}
                onPointerDown={(e) => onNodePointerDown(e, k)}
                onMouseEnter={() => setHovered(k)}
                onMouseLeave={() => setHovered('')}
              >
                <div className="db-er-head">
                  <button
                    type="button"
                    className="db-er-title"
                    title="Open table data"
                    onClick={() => open(t)}
                  >
                    <Table2 size={13} />
                    <span className="truncate">{k}</span>
                  </button>
                  <button
                    type="button"
                    className="db-er-focus-btn"
                    title="Focus neighborhood"
                    onClick={() => {
                      setFocusKey(k);
                      setScope('focus');
                    }}
                  >
                    1-hop
                  </button>
                </div>
                <div className="db-er-cols">
                  {visibleCols.map((c) => (
                    <div key={c.name} className="db-er-col">
                      {c.pk ? (
                        <KeyRound size={11} className="db-icon-pk" />
                      ) : fkCols.has(c.name) ? (
                        <Link2 size={11} className="db-icon-fk" />
                      ) : (
                        <span className="db-er-spacer" />
                      )}
                      <span className="truncate">{c.name}</span>
                      <small>{c.type}</small>
                    </div>
                  ))}
                  {t.cols.length > 14 && (
                    <div className="db-er-more">+{t.cols.length - 14} more columns</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});
