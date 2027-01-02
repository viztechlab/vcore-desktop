import { useMemo } from 'react';

type DiffLine = { type: 'same' | 'add' | 'del' | 'gap'; text: string };

const CONTEXT = 3;
const MAX_RENDER = 400;

function lineDiff(before: string[], after: string[]): DiffLine[] {
  const n = before.length;
  const m = after.length;
  if (n * m > 400_000) {
    return [
      ...before.map((text): DiffLine => ({ type: 'del', text })),
      ...after.map((text): DiffLine => ({ type: 'add', text })),
    ];
  }
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array.from({ length: m + 1 }, () => 0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] =
        before[i] === after[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) {
      out.push({ type: 'same', text: before[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'del', text: before[i] });
      i += 1;
    } else {
      out.push({ type: 'add', text: after[j] });
      j += 1;
    }
  }
  while (i < n) {
    out.push({ type: 'del', text: before[i] });
    i += 1;
  }
  while (j < m) {
    out.push({ type: 'add', text: after[j] });
    j += 1;
  }
  return out;
}

function trimContext(lines: DiffLine[]): DiffLine[] {
  const keep = Array.from({ length: lines.length }, () => false);
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].type === 'same') continue;
    const from = Math.max(0, i - CONTEXT);
    const to = Math.min(lines.length - 1, i + CONTEXT);
    for (let j = from; j <= to; j += 1) keep[j] = true;
  }
  const out: DiffLine[] = [];
  let skipped = 0;
  const flush = () => {
    if (skipped === 0) return;
    out.push({ type: 'gap', text: `${skipped} unchanged line${skipped === 1 ? '' : 's'}` });
    skipped = 0;
  };
  for (let i = 0; i < lines.length; i += 1) {
    if (keep[i]) {
      flush();
      out.push(lines[i]);
    } else {
      skipped += 1;
    }
  }
  flush();
  return out;
}

function capRender(lines: DiffLine[]): DiffLine[] {
  if (lines.length <= MAX_RENDER) return lines;
  return [
    ...lines.slice(0, MAX_RENDER),
    {
      type: 'gap',
      text: `${lines.length - MAX_RENDER} more line(s) hidden - Undo to restore previous SQL`,
    },
  ];
}

export function SimpleDiff({
  before,
  after,
  fill = false,
}: {
  before: string;
  after: string;
  fill?: boolean;
}) {
  const diff = useMemo(
    () => lineDiff(before.split(/\r?\n/), after.split(/\r?\n/)),
    [before, after],
  );
  const stats = useMemo(
    () => ({
      added: diff.filter((l) => l.type === 'add').length,
      removed: diff.filter((l) => l.type === 'del').length,
    }),
    [diff],
  );
  const lines = useMemo(
    () =>
      capRender(trimContext(diff)).map((line, idx) => ({
        type: line.type,
        text: line.text,
        key: `${idx}:${line.type}`,
      })),
    [diff],
  );

  if (stats.added === 0 && stats.removed === 0) {
    return <div className="db-diff-empty">No line changed.</div>;
  }

  return (
    <div className={'db-diff-wrap' + (fill ? ' db-diff-fill' : '')}>
      <div className="db-diff-head">
        <span className="db-diff-plus">+{stats.added}</span>
        <span className="db-diff-minus">-{stats.removed}</span>
        <span className="db-diff-label">lines changed</span>
      </div>
      <div className="db-diff db-scroll">
        {lines.map((line) => (
          <div key={line.key} className={'db-diff-line db-diff-' + line.type}>
            {line.type === 'gap'
              ? `... ${line.text}`
              : `${line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '} ${line.text || ' '}`}
          </div>
        ))}
      </div>
    </div>
  );
}
