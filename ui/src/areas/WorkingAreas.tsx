import { sortedCopy } from '../lib/array-order';
import { useEffect, useState, useMemo, useRef } from 'react';
import { Building2, Layers3, Plus, Search, Pencil, Trash2, Armchair, Copy, UserRound } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Combobox } from '../components/ui/Combobox';
import { type UserDto, req } from '../lib/api';
import { Context, type Studio, type Question } from './StudioContext';
import WorkingAreaEditor from './WorkingAreaEditor';
import { renderScene, type SceneDescriptor } from './pixel-scene';
import type { CustomLayout } from './CustomLayoutEditor';
import './studio.css';

type Area = {
  id: string;
  name: string;
  code: string;
  capacity: number;
  sceneJson: string;
  type: string;
  isDefault: boolean;
  ownerName?: string | null;
  isOwner?: boolean;
  isBuiltin?: boolean;
  usedByRooms?: number;
  slots: unknown[];
};
const root = '/api/agent-visual/working-areas';

/** Floors in a saved scene: ground floor + `upperFloors`. */
function floorCount(sceneJson: string): number {
  try {
    const scene = JSON.parse(sceneJson);
    return 1 + (Array.isArray(scene?.upperFloors) ? scene.upperFloors.length : 0);
  } catch {
    return 1;
  }
}

function areaTypeLabel(type?: string | null): 'General' | 'Private' {
  return String(type ?? 'PRIVATE').toUpperCase() === 'GENERAL' ? 'General' : 'Private';
}
export function Thumbnail({ scene }: { scene: SceneDescriptor & { customLayout?: CustomLayout } }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    const layout = scene.customLayout;
    if (!layout) {
      renderScene(ctx, scene, 0, 0, 1, 0);
      return;
    }
    ctx.imageSmoothingEnabled = false;
    const paint = async () => {
      const visibleLayers = sortedCopy(layout.layers, (a, b) => a.order - b.order).filter(
        (layer) => layer.visible !== false,
      );
      const uniqueSrcs = Array.from(new Set(visibleLayers.map((l) => l.spriteSrc)));
      const imgs = new Map<string, HTMLImageElement>();
      await Promise.all(
        uniqueSrcs.map(async (src) => {
          const image = new Image();
          image.src = layout.sheets?.find((s) => s.src === src)?.png ?? src;
          await image.decode();
          imgs.set(src, image);
        }),
      );
      if (!live) return;
      for (const layer of visibleLayers) {
        const img = imgs.get(layer.spriteSrc)!;
        layer.tiles.forEach((row, r) =>
          row.forEach((tile, c) => {
            if (!tile) return;
            ctx.save();
            ctx.translate(c * 16 + 8, r * 16 + 8);
            ctx.scale(tile.flipH ? -1 : 1, tile.flipV ? -1 : 1);
            ctx.drawImage(img, tile.spriteCol * 32, tile.spriteRow * 32, 32, 32, -8, -8, 16, 16);
            ctx.restore();
          }),
        );
      }
    };
    void paint().catch(() => {});
    return () => {
      live = false;
    };
  }, [scene]);
  return (
    <canvas
      className="h-full w-full object-contain [image-rendering:pixelated]"
      ref={ref}
      width={scene.cols * 16}
      height={scene.rows * 16}
    />
  );
}
function Card({
  row,
  edit,
  remove,
  duplicate,
}: {
  row: Area;
  edit: () => void;
  remove: () => void;
  duplicate: () => void;
}) {
  const scene = useMemo(() => JSON.parse(row.sceneJson), [row.sceneJson]);
  const floors = floorCount(row.sceneJson);
  const typeLabel = areaTypeLabel(row.type);
  const creator = row.isBuiltin
    ? 'Built-in'
    : row.ownerName
      ? `by ${row.ownerName}`
      : row.isOwner === false
        ? 'by unknown user'
        : 'by you';
  return (
    <article className="wa-card group rounded-2xl border overflow-hidden bg-[var(--surface)]">
      <button onClick={edit} className="block w-full text-left">
        <div className="wa-sky relative h-40 p-3">
          <Thumbnail scene={scene} />
          {row.isDefault && (
            <span className="absolute left-3 top-3 rounded-lg bg-[var(--btn-primary-bg)] px-2 py-1 text-[10px] font-semibold text-[var(--btn-primary-fg)]">
              Default
            </span>
          )}
        </div>
        <div className="px-4 pt-3">
          <div className="truncate text-[11px] font-mono text-[var(--text-dim)]">{row.code}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
            <h3 className="min-w-0 truncate text-sm font-semibold">{row.name}</h3>
            <span
              className="shrink-0 rounded-[4px] border px-1.5 py-[1px] text-[10px] font-semibold"
              style={{
                borderColor: typeLabel === 'General' ? 'var(--accent)' : 'var(--border)',
                color: typeLabel === 'General' ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              {typeLabel}
            </span>
            <span
              className="shrink-0 rounded-[4px] border border-[var(--border)] px-1.5 py-[1px] text-[10px] font-medium text-[var(--text-muted)]"
              title={`${floors} ${floors === 1 ? 'floor' : 'floors'}`}
            >
              {floors > 1 ? `Multi-floor (${floors})` : 'Single floor'}
            </span>
          </div>
          <div className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-muted)]"
            title={row.isBuiltin ? 'Built-in area' : creator}>
            <UserRound size={11} className="shrink-0" />
            <span className="truncate">{creator}</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1"><Layers3 size={14} />{floors} {floors === 1 ? 'floor' : 'floors'}</span>
            <span className="inline-flex items-center gap-1"><Armchair size={14} />{row.capacity} seats</span>
          </div>
        </div>
      </button>
      <div className="p-4 flex gap-2">
        <button className="wa-btn flex-1" onClick={edit}>
          <Pencil size={13} />
          Edit
        </button>
        <button title="Duplicate" className="wa-btn" onClick={duplicate}>
          <Copy size={14} />
        </button>
        <button title="Delete" className="wa-btn hover:text-[var(--error)]" onClick={remove}>
          <Trash2 size={14} />
        </button>
      </div>
    </article>
  );
}
export default function WorkingAreas({
  user,
  onDirty,
}: {
  user: UserDto | null;
  onDirty: (value: boolean) => void;
}) {
  const [rows, setRows] = useState<Area[]>(),
    [query, search] = useState(''),
    [scope, setScope] = useState<'mine' | 'all'>('mine'),
    [typeFilter, setTypeFilter] = useState<'ALL' | 'GENERAL' | 'PRIVATE'>('ALL'),
    [floorFilter, setFloorFilter] = useState<'ALL' | 'SINGLE' | 'MULTI'>('ALL'),
    [editing, open] = useState<string | null>(null),
    [question, ask] = useState<(Question & { done: (v: boolean) => void }) | null>(null),
    [message, notify] = useState(''),
    [loadError, fail] = useState(''),
    [version, reload] = useState(0);
  const studio = useMemo<Studio>(() => {
    const replace = (path: string) => {
      const match = path.match(/working-areas\/([^/]+)\/edit/);
      open(match ? match[1] : path.endsWith('/new') ? '' : null);
    };
    return {
      isAdmin: user?.isAdmin ?? false,
      router: { replace, push: replace },
      confirmAsync: (q) => new Promise((done) => ask({ ...q, done })),
      toast: { success: notify, error: notify, info: notify },
    };
  }, [user?.isAdmin]);
  const areasReloadKey = `${editing ?? 'list'}|${version}`;
  const [prevAreasReloadKey, setPrevAreasReloadKey] = useState(areasReloadKey);
  if (prevAreasReloadKey !== areasReloadKey) {
    setPrevAreasReloadKey(areasReloadKey);
    if (editing === null) fail('');
  }
  useEffect(() => {
    if (editing !== null) return;
    let live = true;
    req<Area[]>(root)
      .then((next) => {
        if (live) setRows(next);
      })
      .catch((e) => {
        if (live) fail(String(e));
      });
    return () => {
      live = false;
    };
  }, [editing, version]);
  useEffect(() => {
    if (message) {
      const t = setTimeout(() => notify(''), 5000);
      return () => clearTimeout(t);
    }
  }, [message]);
  async function change(row: Area, copy: boolean) {
    if (
      !copy &&
      !(await studio.confirmAsync({
        title: 'Delete working area?',
        message: 'Permanently delete "' + row.name + '"?',
        destructive: true,
      }))
    )
      return;
    try {
      if (copy) {
        let n = 2;
        while (rows?.some((r) => r.code === row.code + '_' + n)) n++;
        await req(root, {
          method: 'POST',
          body: JSON.stringify({
            ...row,
            isDefault: false,
            name: row.name + ' (copy)',
            code: row.code + '_' + n,
          }),
        });
      } else await req(root + '/' + row.id, { method: 'DELETE' });
      reload((v) => v + 1);
    } catch (e) {
      notify(String(e));
    }
  }
  const hasActiveFilters = typeFilter !== 'ALL' || floorFilter !== 'ALL';
  const visible = rows?.filter((r) => {
    if (scope === 'mine' && r.isOwner === false) return false;
    if (typeFilter !== 'ALL' && String(r.type ?? 'PRIVATE').toUpperCase() !== typeFilter) return false;
    const floors = floorCount(r.sceneJson);
    if (floorFilter === 'SINGLE' && floors > 1) return false;
    if (floorFilter === 'MULTI' && floors <= 1) return false;
    const hay = [r.name, r.code, r.ownerName ?? '', r.type ?? ''].join(' ').toLowerCase();
    return hay.includes(query.toLowerCase().trim());
  });
  return (
    <Context.Provider value={studio}>
      <div className="wa-studio">
        {editing !== null ? (
          <WorkingAreaEditor onDirty={onDirty} areaId={editing || undefined} self={user?.id} />
        ) : (
          <div className="mx-auto max-w-6xl space-y-5">
            <header className="flex items-center gap-4 flex-wrap">
              <div className="flex-1">
                <h2 className="text-xl font-semibold tracking-tight">Working Areas</h2>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Design a workspace, stack floors and assign desks.
                </p>
              </div>
              <button className="wa-btn wa-primary" onClick={() => open('')}>
                <Plus size={15} />
                New working area
              </button>
            </header>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center flex-1 min-w-[220px] gap-2 px-3 py-2 rounded-lg border text-[var(--text-muted)]">
                <Search size={15} />
                <input
                  className="min-w-0 w-full bg-transparent text-xs outline-none"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                  placeholder="Search by name, code, type or owner..."
                />
              </label>
              <div
                role="tablist"
                aria-label="Layout scope"
                className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-0.5 text-xs"
              >
                {(['mine', 'all'] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={scope === key}
                    className="rounded-md px-3 py-1.5 font-medium transition-colors"
                    style={
                      scope === key
                        ? { background: 'var(--accent-soft)', color: 'var(--accent)' }
                        : { color: 'var(--text-muted)' }
                    }
                    onClick={() => setScope(key)}
                  >
                    {key === 'mine' ? 'My Layout' : 'All'}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-[var(--text-muted)]">Filter</span>
              <Combobox
                size="sm"
                className="w-[150px]"
                value={typeFilter}
                ariaLabel="Filter layouts by type"
                options={[
                  { value: 'ALL', label: 'All types' },
                  { value: 'GENERAL', label: 'General' },
                  { value: 'PRIVATE', label: 'Private' },
                ]}
                onChange={(value) => setTypeFilter(value as 'ALL' | 'GENERAL' | 'PRIVATE')}
              />
              <Combobox
                size="sm"
                className="w-[170px]"
                value={floorFilter}
                ariaLabel="Filter layouts by floors"
                options={[
                  { value: 'ALL', label: 'All floors' },
                  { value: 'SINGLE', label: 'Single floor' },
                  { value: 'MULTI', label: 'Multi-floor' },
                ]}
                onChange={(value) => setFloorFilter(value as 'ALL' | 'SINGLE' | 'MULTI')}
              />
              {hasActiveFilters && (
                <button
                  type="button"
                  className="rounded-md px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text)]"
                  onClick={() => {
                    setTypeFilter('ALL');
                    setFloorFilter('ALL');
                  }}
                >
                  Reset filters
                </button>
              )}
            </div>
            {loadError ? (
              <button onClick={() => reload((v) => v + 1)}>{loadError} Retry</button>
            ) : !visible ? (
              'Loading...'
            ) : visible.length ? (
              <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(260px,100%),1fr))]">
                {visible.map((row) => (
                  <Card
                    key={row.id}
                    row={row}
                    edit={() => open(row.id)}
                    remove={() => change(row, false)}
                    duplicate={() => change(row, true)}
                  />
                ))}
              </div>
            ) : (
              <div className="wa-sky rounded-2xl border flex flex-col items-center justify-center gap-3 py-16">
                <Building2 size={40} className="text-[var(--accent)]" />
                <h3 className="font-semibold">
                  {rows?.length ? 'No matching areas' : 'Build your first working area'}
                </h3>
                {!rows?.length && (
                  <>
                    <p className="text-xs text-[var(--text-muted)]">
                      Start with a preset, paint a room or open AI Assist in Canvas Studio.
                    </p>
                    <button className="wa-btn" onClick={() => open('')}>
                      Open editor
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
        {question && (
          <ConfirmDialog
            title={question.title}
            message={question.message}
            variant={question.destructive ? 'danger' : 'primary'}
            onYes={() => question.done(true)}
            onNo={() => {
              question.done(false);
              ask(null);
            }}
          />
        )}
        {message && (
          <button
            role="status"
            className="fixed bottom-6 right-6 max-w-sm z-[12000] rounded-xl border shadow-xl p-4 text-sm bg-[var(--surface)]"
            onClick={() => notify('')}
          >
            {message}
          </button>
        )}
      </div>
    </Context.Provider>
  );
}
