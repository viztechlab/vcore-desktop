import { useMemo, useState } from 'react';
import { Pin, RefreshCw, Trash2 } from 'lucide-react';
import { Action, Choice } from './Controls';
import {
  text,
  type AggKind,
  type ChartKind,
  type DashboardCard,
  type Grid,
} from './model';

const PALETTE = [
  'var(--accent)',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
  '#f97316',
  '#84cc16',
];

const CHART_LABELS: Record<ChartKind, string> = {
  bar: 'Bars',
  hbar: 'Horizontal bars',
  line: 'Line',
  area: 'Area',
  pie: 'Pie',
  scatter: 'Scatter',
  kpi: 'KPI summary',
};

const AGG_LABELS: Record<AggKind, string> = {
  none: 'Raw rows',
  sum: 'SUM',
  avg: 'AVG',
  count: 'COUNT',
  min: 'MIN',
  max: 'MAX',
};

function aggregatePoints(
  grid: Grid,
  labelIdx: number,
  metricIdx: number,
  agg: AggKind,
): { key: string; label: string; value: number; count: number }[] {
  const raw = grid.rows.slice(0, 200);
  if (agg === 'none') {
    const seen = new Map<string, number>();
    return raw.slice(0, 60).map((r) => {
      const lbl = text(r[labelIdx]);
      const n = (seen.get(lbl) || 0) + 1;
      seen.set(lbl, n);
      return {
        key: `${lbl}#${n}`,
        label: lbl,
        value: Number(r[metricIdx]) || 0,
        count: 1,
      };
    });
  }
  const map = new Map<string, number[]>();
  for (const r of raw) {
    const k = text(r[labelIdx]);
    const v = Number(r[metricIdx]);
    const list = map.get(k) || [];
    list.push(Number.isFinite(v) ? v : 0);
    map.set(k, list);
  }
  const out: { key: string; label: string; value: number; count: number }[] = [];
  for (const [label, vals] of map.entries()) {
    let value = 0;
    if (agg === 'count') value = vals.length;
    else if (agg === 'sum') value = vals.reduce((a, b) => a + b, 0);
    else if (agg === 'avg') value = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
    else if (agg === 'min') value = Math.min(...vals);
    else if (agg === 'max') value = Math.max(...vals);
    out.push({ key: label, label, value: Math.round(value * 100) / 100, count: vals.length });
  }
  return out.slice(0, 40);
}

function fmtNum(n: number): string {
  if (Math.abs(n) >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M';
  if (Math.abs(n) >= 10_000) return (n / 1_000).toFixed(1) + 'k';
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

export function Chart({
  grid,
  initialKind = 'bar',
  initialLabel,
  initialMetric,
  initialAgg = 'none',
  compact = false,
  onPin,
}: {
  grid: Grid;
  initialKind?: ChartKind;
  initialLabel?: number;
  initialMetric?: number;
  initialAgg?: AggKind;
  compact?: boolean;
  onPin?: (cfg: { chartKind: ChartKind; labelCol: number; metricCol: number; agg: AggKind }) => void;
}) {
  const numeric = useMemo(
    () => grid.columns.map((_, i) => i).filter((i) => grid.rows.some((r) => typeof r[i] === 'number')),
    [grid],
  );
  const [kind, setKind] = useState<ChartKind>(initialKind);
  const [agg, setAgg] = useState<AggKind>(initialAgg);
  const [metric, setMetric] = useState<number>(
    initialMetric !== undefined && initialMetric < grid.columns.length
      ? initialMetric
      : (numeric.find((i) => grid.columns[i] !== 'id') ?? numeric[0] ?? 0),
  );
  const [label, setLabel] = useState<number>(
    initialLabel !== undefined && initialLabel < grid.columns.length
      ? initialLabel
      : Math.max(
          0,
          grid.columns.findIndex((_, i) => typeof grid.rows[0]?.[i] === 'string'),
        ),
  );
  const [hoverIdx, setHoverIdx] = useState<number>(-1);

  const points = useMemo(() => aggregatePoints(grid, label, metric, agg), [grid, label, metric, agg]);
  const colOptions = useMemo(() => grid.columns.map((c, i) => `${i + 1} · ${c}`), [grid.columns]);

  if (!grid.rows.length) return <p className="db-muted">No rows to visualize.</p>;
  if (!numeric.length && agg !== 'count') {
    return (
      <div className="db-chart">
        <p className="db-muted">No numeric columns in the displayed rows. Switch aggregation to COUNT to chart categories.</p>
        <Action label="Use COUNT aggregation" click={() => setAgg('count')} />
      </div>
    );
  }

  const values = points.map((p) => p.value);
  const maxAbs = Math.max(1, ...values.map(Math.abs));
  const total = values.reduce((a, b) => a + b, 0);
  const avg = total / Math.max(1, values.length);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);

  const kindEntries = Object.entries(CHART_LABELS) as [ChartKind, string][];
  const aggEntries = Object.entries(AGG_LABELS) as [AggKind, string][];

  return (
    <div className="db-chart">
      {!compact && (
        <div className="db-chart-controls">
          <Choice
            value={CHART_LABELS[kind]}
            options={kindEntries.map(([, l]) => l)}
            set={(lbl) => {
              const found = kindEntries.find(([, l]) => l === lbl);
              if (found) setKind(found[0]);
            }}
          />
          <Choice
            value={colOptions[label] || colOptions[0]}
            options={colOptions}
            set={(s) => setLabel(Math.max(0, colOptions.indexOf(s)))}
          />
          <Choice
            value={colOptions[metric] || colOptions[0]}
            options={(agg === 'count' ? grid.columns.map((_, i) => i) : numeric).map((i) => colOptions[i])}
            set={(s) => setMetric(Math.max(0, colOptions.indexOf(s)))}
          />
          <Choice
            value={AGG_LABELS[agg]}
            options={aggEntries.map(([, l]) => l)}
            set={(lbl) => {
              const found = aggEntries.find(([, l]) => l === lbl);
              if (found) setAgg(found[0]);
            }}
          />
          <span className="grow" />
          {onPin && (
            <Action
              icon={Pin}
              label="Pin to dashboard"
              click={() => onPin({ chartKind: kind, labelCol: label, metricCol: metric, agg })}
            />
          )}
        </div>
      )}

      {kind === 'kpi' && (
        <div className="db-kpi-grid">
          <div className="db-kpi-card">
            <small>Total ({grid.columns[metric]})</small>
            <strong>{fmtNum(total)}</strong>
          </div>
          <div className="db-kpi-card">
            <small>Average</small>
            <strong>{fmtNum(avg)}</strong>
          </div>
          <div className="db-kpi-card">
            <small>Minimum</small>
            <strong>{fmtNum(minVal)}</strong>
          </div>
          <div className="db-kpi-card">
            <small>Maximum</small>
            <strong>{fmtNum(maxVal)}</strong>
          </div>
          <div className="db-kpi-card">
            <small>Points</small>
            <strong>{points.length}</strong>
          </div>
        </div>
      )}

      {kind === 'hbar' && (
        <div className="db-hbar-list">
          {points.map((p, i) => (
            <div className="db-hbar-row" key={p.key}>
              <span className="truncate db-hbar-lbl" title={p.label}>
                {p.label}
              </span>
              <div className="db-hbar-track">
                <div
                  className="db-hbar-fill"
                  style={{
                    width: `${(Math.abs(p.value) / maxAbs) * 100}%`,
                    background: p.value < 0 ? 'var(--warning)' : PALETTE[i % PALETTE.length],
                  }}
                />
              </div>
              <span className="db-hbar-val">{fmtNum(p.value)}</span>
            </div>
          ))}
        </div>
      )}

      {kind === 'bar' && (
        <div className="db-svg-wrap">
          <svg viewBox="0 0 640 230" className="db-chart-svg">
            <line x1="44" y1="190" x2="625" y2="190" stroke="var(--border-strong)" />
            <line x1="44" y1="20" x2="44" y2="190" stroke="var(--border-strong)" />
            <text x="38" y="26" textAnchor="end" fontSize="10" fill="var(--text-muted)">
              {fmtNum(maxAbs)}
            </text>
            <text x="38" y="192" textAnchor="end" fontSize="10" fill="var(--text-muted)">
              0
            </text>
            {points.map((p, i) => {
              const slot = 576 / Math.max(1, points.length);
              const bw = Math.max(4, Math.min(34, slot * 0.72));
              const h = (Math.abs(p.value) / maxAbs) * 165;
              const x = 48 + i * slot + (slot - bw) / 2;
              const y = 190 - h;
              return (
                <g
                  key={p.key}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(-1)}
                >
                  <rect
                    x={x}
                    y={y}
                    width={bw}
                    height={Math.max(1, h)}
                    rx={3}
                    fill={p.value < 0 ? 'var(--warning)' : 'var(--accent)'}
                    opacity={hoverIdx === -1 || hoverIdx === i ? 0.92 : 0.45}
                  >
                    <title>{`${p.label}: ${p.value}`}</title>
                  </rect>
                  {(points.length <= 16 || i % Math.ceil(points.length / 12) === 0) && (
                    <text
                      x={x + bw / 2}
                      y={208}
                      textAnchor="middle"
                      fontSize="9.5"
                      fill="var(--text-muted)"
                    >
                      {p.label.length > 10 ? p.label.slice(0, 9) + '..' : p.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      )}

      {(kind === 'line' || kind === 'area') && (
        <div className="db-svg-wrap">
          <svg viewBox="0 0 640 230" className="db-chart-svg">
            <line x1="44" y1="190" x2="625" y2="190" stroke="var(--border-strong)" />
            <line x1="44" y1="20" x2="44" y2="190" stroke="var(--border-strong)" />
            <text x="38" y="26" textAnchor="end" fontSize="10" fill="var(--text-muted)">
              {fmtNum(maxAbs)}
            </text>
            <text x="38" y="192" textAnchor="end" fontSize="10" fill="var(--text-muted)">
              0
            </text>
            {(() => {
              const coords = points.map((p, i) => {
                const x = 52 + (564 * i) / Math.max(1, points.length - 1);
                const y = 190 - (165 * Math.max(0, p.value)) / maxAbs;
                return [x, y] as const;
              });
              const lineStr = coords.map(([x, y]) => `${x},${y}`).join(' ');
              const areaStr = `52,190 ${lineStr} ${coords[coords.length - 1]?.[0] ?? 52},190`;
              return (
                <>
                  {kind === 'area' && (
                    <polygon points={areaStr} fill="var(--accent)" fillOpacity={0.16} />
                  )}
                  <polyline
                    points={lineStr}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={2}
                    strokeLinejoin="round"
                  />
                  {coords.map(([x, y], i) => (
                    <circle
                      key={points[i].key}
                      cx={x}
                      cy={y}
                      r={hoverIdx === i ? 5 : 3}
                      fill="var(--accent)"
                      onMouseEnter={() => setHoverIdx(i)}
                      onMouseLeave={() => setHoverIdx(-1)}
                    >
                      <title>{`${points[i].label}: ${points[i].value}`}</title>
                    </circle>
                  ))}
                </>
              );
            })()}
          </svg>
        </div>
      )}

      {kind === 'scatter' && (
        <div className="db-svg-wrap">
          <svg viewBox="0 0 640 230" className="db-chart-svg">
            <line x1="44" y1="190" x2="625" y2="190" stroke="var(--border-strong)" />
            <line x1="44" y1="20" x2="44" y2="190" stroke="var(--border-strong)" />
            {points.map((p, i) => {
              const x = 56 + (556 * i) / Math.max(1, points.length - 1);
              const y = 190 - (165 * Math.abs(p.value)) / maxAbs;
              return (
                <circle
                  key={p.key}
                  cx={x}
                  cy={y}
                  r={hoverIdx === i ? 6 : 4}
                  fill={PALETTE[i % PALETTE.length]}
                  opacity={0.85}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(-1)}
                >
                  <title>{`${p.label}: ${p.value}`}</title>
                </circle>
              );
            })}
          </svg>
        </div>
      )}

      {kind === 'pie' && (
        <div className="db-pie-wrap">
          <svg viewBox="0 0 220 220" className="db-pie-svg">
            {(() => {
              const positive = points.filter((p) => p.value > 0).slice(0, 12);
              const sum = positive.reduce((a, b) => a + b.value, 0) || 1;
              let angle = -Math.PI / 2;
              return positive.map((p, i) => {
                const slice = (p.value / sum) * Math.PI * 2;
                const x1 = 110 + 90 * Math.cos(angle);
                const y1 = 110 + 90 * Math.sin(angle);
                angle += slice;
                const x2 = 110 + 90 * Math.cos(angle);
                const y2 = 110 + 90 * Math.sin(angle);
                const large = slice > Math.PI ? 1 : 0;
                const d =
                  positive.length === 1
                    ? 'M110,20 A90,90 0 1,1 109.9,20 Z'
                    : `M110,110 L${x1},${y1} A90,90 0 ${large},1 ${x2},${y2} Z`;
                return (
                  <path
                    key={p.key}
                    d={d}
                    fill={PALETTE[i % PALETTE.length]}
                    stroke="var(--bg)"
                    strokeWidth={1.5}
                    onMouseEnter={() => setHoverIdx(i)}
                    onMouseLeave={() => setHoverIdx(-1)}
                  >
                    <title>{`${p.label}: ${p.value} (${((p.value / sum) * 100).toFixed(1)}%)`}</title>
                  </path>
                );
              });
            })()}
            <circle cx="110" cy="110" r="44" fill="var(--bg)" />
            <text x="110" y="106" textAnchor="middle" fontSize="11" fill="var(--text-muted)">
              Total
            </text>
            <text x="110" y="124" textAnchor="middle" fontSize="13" fontWeight="600" fill="var(--text)">
              {fmtNum(total)}
            </text>
          </svg>
          <div className="db-pie-legend">
            {points
              .filter((p) => p.value > 0)
              .slice(0, 12)
              .map((p, i) => (
                <div key={p.key} className="db-pie-item">
                  <span className="db-dot" style={{ background: PALETTE[i % PALETTE.length] }} />
                  <span className="truncate">{p.label}</span>
                  <small>{fmtNum(p.value)}</small>
                </div>
              ))}
          </div>
        </div>
      )}

      {hoverIdx >= 0 && points[hoverIdx] && (
        <div className="db-chart-hover">
          <strong>{points[hoverIdx].label}</strong>: {points[hoverIdx].value}
        </div>
      )}
    </div>
  );
}

export function DashboardPanel({
  cards,
  grids,
  openGrids,
  onRefresh,
  onRemove,
  loading,
}: {
  cards: DashboardCard[];
  grids: Record<string, Grid | undefined>;
  openGrids: { id: string; name: string; grid: Grid }[];
  onRefresh: () => void;
  onRemove: (id: string) => void;
  loading: boolean;
}) {
  return (
    <div className="db-dashboard">
      <div className="db-row">
        <p className="db-muted">
          Saved charts persist per connection. Click Refresh to re-run saved queries on demand.
        </p>
        {cards.length > 0 && (
          <Action icon={RefreshCw} label={loading ? 'Refreshing...' : 'Refresh all'} disabled={loading} click={onRefresh} />
        )}
      </div>
      {cards.length > 0 && (
        <div className="db-dash-grid">
          {cards.map((c) => {
            const g = grids[c.id];
            return (
              <div key={c.id} className="db-dash-card">
                <div className="db-row">
                  <strong className="truncate">{c.title}</strong>
                  <Action icon={Trash2} title="Remove card" click={() => onRemove(c.id)} />
                </div>
                {g ? (
                  <Chart
                    grid={g}
                    initialKind={c.chartKind}
                    initialLabel={c.labelCol}
                    initialMetric={c.metricCol}
                    initialAgg={c.agg}
                    compact
                  />
                ) : (
                  <p className="db-muted">Click Refresh all to load data.</p>
                )}
              </div>
            );
          })}
        </div>
      )}
      {openGrids.length > 0 && (
        <>
          <strong className="db-dash-section">Open tab previews</strong>
          <div className="db-dash-grid">
            {openGrids.map((t) => (
              <div key={t.id} className="db-dash-card">
                <strong>{t.name}</strong>
                <Chart grid={t.grid} compact />
              </div>
            ))}
          </div>
        </>
      )}
      {!cards.length && !openGrids.length && (
        <p className="db-muted">Run a query and click Pin to dashboard from the Chart view to build a dashboard.</p>
      )}
    </div>
  );
}
