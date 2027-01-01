import { Check, ChevronRight, CircleAlert, LoaderCircle } from 'lucide-react';
import { createPatch } from 'diff';
import { useClock } from '../lib/use-clock';
import { ChangeView } from './ChangeView';
import { parseToolArgs, toolLabel, toolSubject } from '../lib/tool-activity';
import type { OpenChange, UiToolCall } from './ToolCallsGroup';

type Child = { id?: string; name?: string; role?: string; state?: string };
type StepResult = {
  output?: unknown;
  error?: unknown;
  diff?: string;
  subagents?: Child[];
  usage?: Record<string, number>;
};
function display(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function changes(saved: string | undefined, params: Record<string, unknown>, path: string) {
  if (saved) return [{ title: 'File diff', patch: saved }];
  if (params.Overwrite === false && typeof params.CodeContent === 'string') {
    return [{ title: 'New file', patch: createPatch(path, '', params.CodeContent) }];
  }
  const chunks = Array.isArray(params.ReplacementChunks) ? params.ReplacementChunks : [params];
  return chunks
    .flatMap((c, i) => {
      const before = c?.TargetContent ?? c?.old_string ?? c?.oldText ?? c?.target;
      const after = c?.ReplacementContent ?? c?.new_string ?? c?.newText ?? c?.replacement;
      if (typeof before !== 'string' || typeof after !== 'string' || before === after) return [];
      return [
        {
          title: 'Fragment diff' + (chunks.length > 1 ? ' ' + (i + 1) : ''),
          patch: createPatch(path, before, after, undefined, undefined, { timeout: 100 }) ?? '',
        },
      ];
    })
    .filter((d) => d.patch);
}

const empty: Record<string, unknown> = {};

export function AgyStep({ tc, openChange }: { tc: UiToolCall; openChange: OpenChange }) {
  const args = parseToolArgs(tc);
  const result = (tc.result ?? {}) as StepResult;
  const params = (args.parameters ?? empty) as Record<string, unknown>;
  const subject = toolSubject(tc)?.text;
  const path = String(params.TargetFile ?? params.AbsolutePath ?? params.path ?? params.file_path ?? 'Workspace');
  const diffs = tc.status === 'ok' ? changes(result.diff, params, path) : [];
  const lines = diffs.flatMap((d) => d.patch.split('\n'));
  const adds = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
  const dels = lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length;
  const running = tc.status === 'running',
    failed = tc.status === 'error';
  const Icon = running ? LoaderCircle : failed ? CircleAlert : Check;
  const usage = result.usage;
  const now = useClock(running, 1000);
  const duration =
    tc.durationMs ??
    (running && typeof args.startedAt === 'number' ? Math.max(0, now - args.startedAt) : undefined);
  const details = [
    ['Parameters', args.parameters],
    ['Output', result.output],
    ['Error', result.error],
  ] as const;
  return (
    <details className="my-1 min-w-0 rounded-md border border-[var(--border-muted)] text-xs">
      <summary className="group flex min-w-0 cursor-pointer list-none items-center gap-2 px-2 py-2 hover:bg-[var(--bg-hover)]">
        <Icon
          aria-label={running ? 'Running' : failed ? 'Failed' : 'Completed'}
          className={
            'h-3.5 w-3.5 shrink-0 ' +
            (running ? 'animate-spin' : failed ? 'text-[var(--error)]' : 'text-emerald-500')
          }
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium" title={subject}>
            {toolLabel(tc)} {subject && <span className="ml-1 font-mono font-normal">{subject}</span>}
          </span>
          <span className="block truncate text-[11px] text-[var(--text-muted)]">
            {String(args.location)} · Step {String(args.stepIndex)}
            {duration != null
              ? ' · ' + (duration < 1000 ? duration + ' ms' : (duration / 1000).toFixed(1) + ' s')
              : ''}
            {usage &&
              ' · ' +
                (usage.total_tokens ?? (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0)).toLocaleString() +
                ' tokens'}
          </span>
        </span>
        {!!diffs.length && (
          <span className="font-mono">
            <span className="text-emerald-500">+{adds}</span> <span className="text-red-500">-{dels}</span>
          </span>
        )}
        <ChevronRight className="h-3 w-3 shrink-0 group-open:rotate-90" />
      </summary>
      <div className="min-w-0 space-y-2 border-t border-[var(--border-muted)] p-2">
        <p className="break-all text-[var(--text-muted)]">
          {String(args.provider ?? 'Antigravity')} · {String(args.tool ?? 'Step')} · {running ? 'Running' : failed ? 'Failed' : 'Completed'}
        </p>
        {usage && (
          <p className="break-words">
            {Object.entries(usage)
              .filter(([, v]) => typeof v === 'number')
              .map(([k, v]) => k.replace(/_/g, ' ') + ' ' + v.toLocaleString())
              .join(' · ')}
          </p>
        )}
        {result.subagents?.map((child, i) => (
          <details key={child.id ?? i} className="ml-1 border-l-2 border-[var(--border-muted)] pl-3">
            <summary className="cursor-pointer break-words">
              {child.name || 'Subagent'} {child.state ?? ''}
            </summary>
            <p className="break-words">{child.role || 'No role reported'}</p>
            <code className="break-all">{child.id}</code>
          </details>
        ))}
        {diffs.map((d, i) => (
          <div key={d.title}>
            <div className="mb-1 text-[var(--text-muted)]">{d.title}</div>
            <ChangeView patch={d.patch} compact onExpand={() => openChange(path, d.patch, tc.id + '-' + i)} />
          </div>
        ))}
        {details.map(
          ([label, value]) =>
            value != null &&
            value !== '' && (
              <div key={label}>
                <p className={label === 'Error' ? 'text-[var(--error)]' : 'text-[var(--text-muted)]'}>{label}</p>
                <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded bg-[var(--bg)] p-2 text-[11px]">
                  {display(value)}
                </pre>
              </div>
            ),
        )}
      </div>
    </details>
  );
}
