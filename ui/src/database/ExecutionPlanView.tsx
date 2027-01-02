import { memo, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Code2, GitFork, ListTree } from 'lucide-react';
import { Action } from './Controls';
import { text, type Grid } from './model';

type PlanNode = {
  key: string;
  depth: number;
  label: string;
  detail: string;
  badge?: { text: string; tone: 'warn' | 'ok' | 'info' };
};

function classifyOp(line: string): { text: string; tone: 'warn' | 'ok' | 'info' } | undefined {
  const u = line.toUpperCase();
  if (/\b(FULL|TABLE SCAN|SEQ SCAN|SCAN\b|ALL\b)/.test(u) && !/\bINDEX\b/.test(u)) {
    return { text: 'FULL SCAN', tone: 'warn' };
  }
  if (/\b(INDEX SEEK|SEARCH|USING INDEX|INDEX ONLY|COVERING INDEX|EQ_REF|CONST|REF)\b/.test(u)) {
    return { text: 'INDEX', tone: 'ok' };
  }
  if (/\b(TEMP B-TREE|SORT|FILESORT|TEMPORARY|HASH MATCH|NESTED LOOPS|MERGE JOIN)\b/.test(u)) {
    return { text: /\bJOIN|LOOPS|HASH\b/.test(u) ? 'JOIN' : 'SORT / TEMP', tone: 'info' };
  }
  return undefined;
}

function parsePlanNodes(grid?: Grid): PlanNode[] {
  if (!grid?.rows.length) return [];
  const colsLower = grid.columns.map((c) => c.toLowerCase());

  // SQLite EXPLAIN QUERY PLAN: columns [id, parent, notused, detail]
  const detailIdx = colsLower.indexOf('detail');
  const idIdx = colsLower.indexOf('id');
  const parentIdx = colsLower.indexOf('parent');
  if (detailIdx >= 0 && idIdx >= 0 && parentIdx >= 0) {
    const parentOf = new Map<string, string>();
    for (const r of grid.rows) {
      parentOf.set(text(r[idIdx]), text(r[parentIdx]));
    }
    const depthOf = (id: string) => {
      let d = 0;
      let cur = parentOf.get(id);
      const seen = new Set<string>([id]);
      while (cur && cur !== '0' && !seen.has(cur) && d < 12) {
        seen.add(cur);
        d += 1;
        cur = parentOf.get(cur);
      }
      return d;
    };
    return grid.rows.map((r, i) => {
      const detail = text(r[detailIdx]);
      const id = text(r[idIdx]);
      return {
        key: `sq-${i}`,
        depth: depthOf(id),
        label: detail,
        detail: `Node #${id}`,
        badge: classifyOp(detail),
      };
    });
  }

  // MySQL EXPLAIN tabular format: [id, select_type, table, partitions, type, possible_keys, key, key_len, ref, rows, filtered, Extra]
  const typeIdx = colsLower.indexOf('type');
  const tableIdx = colsLower.indexOf('table');
  const keyIdx = colsLower.indexOf('key');
  const rowsIdx = colsLower.indexOf('rows');
  const extraIdx = colsLower.indexOf('extra');
  if (typeIdx >= 0 && tableIdx >= 0) {
    return grid.rows.map((r, i) => {
      const tbl = text(r[tableIdx]);
      const access = text(r[typeIdx]);
      const key = keyIdx >= 0 ? text(r[keyIdx]) : '';
      const est = rowsIdx >= 0 ? text(r[rowsIdx]) : '';
      const extra = extraIdx >= 0 ? text(r[extraIdx]) : '';
      const summary = `${access.toUpperCase()} on ${tbl}${key && key !== 'NULL' ? ` using ${key}` : ''}`;
      return {
        key: `my-${i}`,
        depth: 0,
        label: summary,
        detail: [est ? `~${est} rows` : '', extra && extra !== 'NULL' ? extra : ''].filter(Boolean).join(' · '),
        badge: classifyOp(`${access} ${extra}`),
      };
    });
  }

  // Generic indented text plans (SQL Server SHOWPLAN_TEXT / PostgreSQL EXPLAIN)
  return grid.rows.map((r, i) => {
    const line = r.map(text).join('  ');
    const lead = line.match(/^[\s|+-]*/)?.[0] || '';
    const depth = Math.min(10, Math.floor(lead.length / 2));
    const cleaned = line.replace(/^[\s|+-]+/, '').trim() || line.trim();
    const costMatch = cleaned.match(/\(cost=[^)]+\)/i);
    return {
      key: `tx-${i}`,
      depth,
      label: costMatch ? cleaned.replace(costMatch[0], '').trim() : cleaned,
      detail: costMatch ? costMatch[0] : '',
      badge: classifyOp(cleaned),
    };
  });
}

export const ExecutionPlanView = memo(function ExecutionPlanView({ grid }: { grid?: Grid }) {
  const [rawMode, setRawMode] = useState(false);
  const nodes = useMemo(() => parsePlanNodes(grid), [grid]);
  const rawLines = useMemo(
    () => (grid?.rows || []).map((r, i) => ({ key: `raw-${i}`, text: r.map(text).join('  ') })),
    [grid],
  );
  const warnCount = useMemo(() => nodes.filter((n) => n.badge?.tone === 'warn').length, [nodes]);

  if (!nodes.length) {
    return <p className="db-empty">No execution plan rows returned.</p>;
  }

  return (
    <div className="db-plan-wrap db-scroll">
      <div className="db-plan-head">
        <span className="db-badge">
          <GitFork size={11} /> {nodes.length} operator{nodes.length === 1 ? '' : 's'}
        </span>
        {warnCount > 0 ? (
          <span className="db-plan-pill db-plan-warn">
            <AlertTriangle size={11} /> {warnCount} full scan{warnCount === 1 ? '' : 's'}
          </span>
        ) : (
          <span className="db-plan-pill db-plan-ok">
            <CheckCircle2 size={11} /> Indexed / selective plan
          </span>
        )}
        <span className="grow" />
        <Action
          icon={rawMode ? ListTree : Code2}
          label={rawMode ? 'Visual tree' : 'Raw text'}
          click={() => setRawMode((v) => !v)}
        />
      </div>

      {rawMode ? (
        <div className="db-body">
          {rawLines.map((l) => (
            <pre key={l.key}>{l.text}</pre>
          ))}
        </div>
      ) : (
        <div className="db-plan-tree">
          {nodes.map((n) => (
            <div
              key={n.key}
              className="db-plan-node"
              style={{ marginLeft: `${n.depth * 18}px` }}
            >
              {n.badge && (
                <span className={`db-plan-pill db-plan-${n.badge.tone}`}>{n.badge.text}</span>
              )}
              <span className="db-plan-label">{n.label}</span>
              {n.detail && <small className="db-plan-detail">{n.detail}</small>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
