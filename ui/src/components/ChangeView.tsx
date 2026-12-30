import { useMemo, useState } from 'react';
import { Columns2, Rows3, WrapText, ArrowDown, ArrowUp } from 'lucide-react';
import { diffWordsWithSpace } from 'diff';
import { usePreferences } from '../lib/preferences';

type Line = { id: number; kind: 'add' | 'del' | 'same' | 'header'; text: string; old?: number; next?: number };

function parse(patch: string) {
  let old = 0,
    next = 0,
    inside = false;
  const rows: Line[] = [];
  for (const line of patch.split(/\r?\n/)) {
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    if (hunk) {
      old = +hunk[1];
      next = +hunk[2];
      inside = true;
    } else if (line.startsWith('diff --git ')) inside = false;
    const id = rows.length;
    if (inside && line[0] === '-') rows.push({ id, kind: 'del', old: old++, text: line.slice(1) });
    else if (inside && line[0] === '+') rows.push({ id, kind: 'add', next: next++, text: line.slice(1) });
    else if (inside && line[0] === ' ')
      rows.push({ id, kind: 'same', old: old++, next: next++, text: line.slice(1) });
    else if (line && !line.startsWith('index ') && (inside || !/^(---|\+\+\+) /.test(line)))
      rows.push({ id, kind: 'header', text: line });
  }
  return rows;
}

function pairs(rows: Line[]) {
  const result: [Line?, Line?][] = [];
  for (let i = 0; i < rows.length;) {
    if (rows[i].kind !== 'del' && rows[i].kind !== 'add') {
      const row = rows[i++];
      result.push([row, row]);
      continue;
    }
    const left: Line[] = [],
      right: Line[] = [];
    while (rows[i]?.kind === 'del') left.push(rows[i++]);
    while (rows[i]?.kind === 'add') right.push(rows[i++]);
    for (let j = 0; j < Math.max(left.length, right.length); j++) result.push([left[j], right[j]]);
  }
  return result;
}

function highlight(line: Line, other?: Line) {
  if (!other || line === other || line.text.length + other.text.length > 1200) return line.text;
  const parts = diffWordsWithSpace(other.text, line.text, { maxEditLength: 120 });
  let offset = 0;
  return (
    parts?.map((part) => {
      const start = offset;
      offset += part.value.length;
      return part.removed ? null : part.added ? (
        <span key={`${start}:${part.value}`} className={line.kind === 'add' ? 'bg-emerald-500/25' : 'bg-red-500/25'}>
          {part.value}
        </span>
      ) : (
        part.value
      );
    }) ?? line.text
  );
}

function jump(button: HTMLButtonElement, direction: number) {
  const area = button.closest('section')!.querySelector<HTMLElement>('[data-scroll]')!;
  const hunks = Array.from(area.querySelectorAll<HTMLElement>('[data-hunk]'));
  if (direction < 0) hunks.reverse();
  const target = hunks.find((el) => (el.offsetTop - area.scrollTop) * direction > 2) ?? hunks[0];
  if (target) area.scrollTop = target.offsetTop;
}

export function ChangeView({
  patch,
  compact = false,
  onExpand,
}: {
  patch: string;
  compact?: boolean;
  onExpand?: () => void;
}) {
  const [prefs] = usePreferences();
  const resolveSplit = () =>
    prefs.diffLayout === 'side-by-side'
      ? true
      : prefs.diffLayout === 'inline'
        ? false
        : !compact && typeof window !== 'undefined' && window.innerWidth >= 1024;
  const [layout, setLayout] = useState(() => ({ mode: prefs.diffLayout, compact, split: resolveSplit() }));
  if (layout.mode !== prefs.diffLayout || layout.compact !== compact) {
    setLayout({ mode: prefs.diffLayout, compact, split: resolveSplit() });
  }
  const { split } = layout;
  const [wrap, setWrap] = useState(true);
  const [limit, setLimit] = useState(compact ? 80 : 1500);
  const rows = useMemo(() => parse(patch), [patch]);
  const shown = rows.slice(0, limit);
  const adds = rows.filter((r) => r.kind === 'add').length;
  const dels = rows.filter((r) => r.kind === 'del').length;
  const partners = new Map<Line, Line>();
  const paired = pairs(shown);
  for (const [l, r] of paired)
    if (l && r && l !== r) {
      partners.set(l, r);
      partners.set(r, l);
    }

  function cell(r?: Line, right = false) {
    if (!r) return <div className="bg-[var(--bg-hover)]" />;
    const add = r.kind === 'add',
      del = r.kind === 'del';
    return (
      <div className={'flex min-w-0 ' + (add ? 'bg-emerald-500/10' : del ? 'bg-red-500/10' : '')}>
        {(!split || !right) && (
          <span className="w-10 shrink-0 text-right pr-2 select-none text-[var(--text-dim)]">{r.old}</span>
        )}
        {(!split || right) && (
          <span className="w-10 shrink-0 text-right pr-2 select-none text-[var(--text-dim)]">{r.next}</span>
        )}
        <span className={'w-4 shrink-0 select-none ' + (add ? 'text-emerald-500' : 'text-red-500')}>
          {add ? '+' : del ? '−' : ''}
        </span>
        <span className={wrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre'}>
          {highlight(r, partners.get(r))}
        </span>
      </div>
    );
  }
  const header = (r: Line) => (
    <div
      key={r.id}
      data-hunk={r.text.startsWith('@@') || undefined}
      className="px-3 py-1 bg-[var(--bg-elevated)] text-[var(--text-muted)] break-all"
    >
      {r.text}
    </div>
  );
  return (
    <section
      className={
        'flex flex-col min-h-0 text-xs ' + (compact ? 'border rounded-lg overflow-hidden max-h-72' : 'flex-1')
      }
    >
      <div className="flex items-center gap-2 px-3 py-1.5 border-b bg-[var(--bg-subtle)]">
        <span className="font-mono text-emerald-500">+{adds}</span>
        <span className="font-mono text-red-500">−{dels}</span>
        <span className="flex-1" />
        {onExpand && (
          <button className="hover:underline" onClick={onExpand}>
            Open diff ↗
          </button>
        )}
        {!compact && (
          <>
            <button title="Previous change" onClick={(e) => jump(e.currentTarget, -1)}>
              <ArrowUp size={14} />
            </button>
            <button title="Next change" onClick={(e) => jump(e.currentTarget, 1)}>
              <ArrowDown size={14} />
            </button>
            <button
              title="Wrap lines"
              aria-pressed={wrap}
              className="p-1 rounded aria-pressed:bg-[var(--bg-active)]"
              onClick={() => setWrap(!wrap)}
            >
              <WrapText size={14} />
            </button>
            <button
              title={split ? 'Unified diff' : 'Side by side'}
              className="flex items-center gap-1"
              onClick={() => setLayout({ ...layout, split: !split })}
            >
              {split ? <Rows3 size={14} /> : <Columns2 size={14} />}
              {split ? 'Unified' : 'Split'}
            </button>
          </>
        )}
      </div>
      <div
        data-scroll
        className="relative overflow-auto flex-1 bg-[var(--bg-code)] font-mono text-[11px] leading-5 [tab-size:4]"
      >
        {!rows.length && <div className="p-4 text-[var(--text-muted)]">No changes</div>}
        <div className={wrap ? '' : 'w-max min-w-full'}>
          {split
            ? paired.map(([l, r]) =>
                l?.kind === 'header' ? (
                  header(l)
                ) : (
                  <div key={`${l?.id ?? 'n'}:${r?.id ?? 'n'}`} className="grid grid-cols-2 divide-x">
                    {cell(l)}
                    {cell(r, true)}
                  </div>
                ),
              )
            : shown.map((r) => (r.kind === 'header' ? header(r) : <div key={r.id}>{cell(r)}</div>))}
          {limit < rows.length && (
            <button className="px-4 py-2" onClick={() => setLimit(limit + 1500)}>
              Show more lines…
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
