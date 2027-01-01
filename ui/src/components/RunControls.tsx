import { RawMessages } from './RawMessages';
import { AgentOptions } from './AgentOptions';
import { Settings2, SlidersHorizontal, History, FlaskConical, GitBranch, Activity } from 'lucide-react';
import { CliMode, type CliWorkspace } from './RemoteAgySetup';
import { isCliAgentProvider } from '../lib/providerCatalog';
import { AgentLab, money, type Lab } from './AgentLab';
import { compareModels, reviewRun, type RunTrace as Trace } from '../lib/run-review';
import { useRef, useState } from 'react';
import type { MessageDto } from '../lib/api';
import { findLastMatching, reversedCopy } from '../lib/array-order';

export interface Controls {
  settings: Record<string, unknown>;
  save: (patch: Record<string, unknown>) => Promise<void>;
  resume: () => void;
  fork: (messageId: string) => void;
  review: () => void;
  refresh: () => Promise<void>;
  running: boolean;
  loadHistory?: () => void;
  agentSettings?: () => void;
  providerType?: string | null;
  cliWorkspace?: CliWorkspace;
  lab?: Lab;
  worktree?: () => Promise<void>;
}

export function RunControls({
  settings,
  save,
  messages,
  running,
  resume,
  fork,
  review,
  refresh,
  worktree,
  lab,
  cliWorkspace,
  providerType,
  agentSettings,
  loadHistory,
}: Controls & { messages: MessageDto[] }) {
  const [page, setPage] = useState('Run');
  const replayRef = useRef<HTMLDetailsElement>(null);
  const [cursor, setCursor] = useState<string>();
  const [checkout, setCheckout] = useState('');
  const [status, setStatus] = useState('');
  const [approvalState, setApprovalState] = useState('');
  const approvals = Array.isArray(settings.alwaysAllowedTools)
    ? settings.alwaysAllowedTools.filter((name): name is string => typeof name === 'string')
    : [];
  const latest = findLastMatching(messages, (m) => !!m.metadataJson?.harness);
  const trace = latest?.metadataJson?.harness as Trace | undefined;
  const checkStatus = trace?.verified
    ? 'Passed'
    : trace?.check?.blocked
      ? 'Blocked or unfinished'
      : trace?.check?.pending
        ? 'Recheck pending'
        : trace?.check?.failed
          ? 'Failed'
          : 'Unverified';
  const last = findLastMatching(messages, (m) => m.senderType === 'assistant' || m.senderType === 'user');
  const steps = messages.filter((m) => m.metadataJson?.harness);
  const runs = new Map<string, MessageDto>();
  for (const message of steps) {
    const id = (message.metadataJson?.harness as Trace | undefined)?.runId;
    if (id) runs.set(id, message);
  }
  const priced = Array.from(runs.values()).flatMap((m) => {
    const usd = (m.metadataJson?.harness as Trace)?.usage?.cost?.usd;
    return usd == null ? [] : [usd];
  });
  const tasks = running
    ? messages.flatMap((m) => (m.toolCallsJson ?? []).filter((t) => t.status === 'running' && t.name === 'task'))
    : [];
  const byModel = new Map<string, { tokens: number; input: number; cached: number; usd: number; missing: boolean }>();
  for (const run of runs.values()) {
    const runTrace = run.metadataJson?.harness as Trace;
    for (const line of runTrace.usage?.cost?.lines ?? []) {
      const value = byModel.get(line.model) ?? { tokens: 0, input: 0, cached: 0, usd: 0, missing: false };
      value.tokens += line.input + line.output;
      value.input += line.input;
      value.cached += line.cacheRead ?? 0;
      value.usd += line.usd ?? 0;
      value.missing ||= line.usd == null || !!line.missing;
      byModel.set(line.model, value);
    }
  }
  const selected = steps.find((m) => m.id === cursor) ?? latest;
  const index = selected ? steps.indexOf(selected) : -1;
  const field =
    'mt-1 w-full rounded-md border border-[var(--border-muted)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text)]';
  const button =
    'rounded-md border border-[var(--border-muted)] px-2 py-1.5 hover:bg-[var(--bg)] disabled:opacity-50';
  return (
    <section className="mt-3 space-y-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-muted)] p-3 text-[0.6875rem] leading-snug [&_summary]:font-medium [&_strong]:font-medium">
      <header className="flex items-center gap-2">
        <span
          className={
            'h-2 w-2 rounded-full ' + (running ? 'animate-pulse bg-emerald-500' : 'bg-[var(--text-muted)]')
          }
        />
        <span className="text-xs font-medium">Agent run</span>
        <span className="mr-auto text-[var(--text-muted)]">
          {running ? 'Working' : last?.status === 'failed' ? 'Stopped' : 'Idle'}
        </span>
        {agentSettings && (
          <button
            type="button"
            title="Agent settings"
            aria-label="Agent settings"
            className="rounded p-1 hover:bg-[var(--bg-hover)]"
            onClick={agentSettings}
          >
            <Settings2 size={12} />
          </button>
        )}
      </header>
      <nav aria-label="Agent run sections" className="flex gap-1 rounded-lg bg-[var(--bg)] p-1">
        {(
          [
            ['Run', Activity],
            ['History', History],
            ['Git', GitBranch],
            ['Lab', FlaskConical],
            ['Overrides', SlidersHorizontal],
          ] as const
        ).map(([name, Icon]) =>
          name === 'Lab' && !lab ? null : (
            <button
              key={name}
              type="button"
              aria-pressed={page === name}
              aria-label={name}
              title={name}
              onClick={() => {
                setPage(name);
                if (name === 'History' || name === 'Lab') loadHistory?.();
              }}
              className={
                'flex flex-1 items-center justify-center gap-1 rounded-md p-1.5 ' +
                (page === name
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)]')
              }
            >
              <Icon size={12} />
              {page === name && name}
            </button>
          ),
        )}
      </nav>
      <div hidden={page !== 'Run'} className="space-y-3">
        {cliWorkspace && <div className="truncate text-[var(--text-muted)]">Workspace · {cliWorkspace.name}</div>}
        {trace && (
          <div className="grid grid-cols-3 gap-1">
            {[
              ['Steps', String(trace.step) + (trace.steps ? ' / ' + trace.steps : '')],
              ['Calls', trace.usage?.calls ?? '-'],
              ['Elapsed', trace.usage ? trace.usage.seconds + 's' : '-'],
            ].map(([label, value]) => (
              <div key={label} className="rounded-md bg-[var(--bg)] p-2">
                <div className="text-[var(--text-muted)]">{label}</div>
                <strong className="text-sm font-normal tabular-nums">{value}</strong>
              </div>
            ))}
          </div>
        )}
        {isCliAgentProvider(providerType) && cliWorkspace && (
          <CliMode providerType={providerType ?? undefined} workspace={cliWorkspace} settings={settings} running={running} save={save} />
        )}
        {!!tasks.length && (
          <details>
            <summary className="cursor-pointer">Active subagents ({tasks.length})</summary>
            {tasks.map((t) => (
              <p key={t.id} className="truncate">
                {String(((t.args ?? t.arguments) as { description?: string })?.description ?? 'Running task')}
              </p>
            ))}
          </details>
        )}
        {trace?.usage?.cost && (
          <details>
            <summary className="cursor-pointer">Estimated run cost · {money(trace.usage.cost.usd)}</summary>
            {trace.usage.cost.lines.map((line) => (
              <div className="my-1 break-all" key={line.id + line.model}>
                {lab?.models.find((m) => m.id === line.id)?.name ?? line.id} · {line.model} · {line.input} in /{' '}
                {line.output} out · {money(line.usd)}
                {!!line.missing && ' · Incomplete usage'}
              </div>
            ))}
          </details>
        )}
        {trace?.usage && (
          <p className="text-[var(--text-muted)]">
            {trace.usage.tokens.toLocaleString()} reported tokens
            {Number(settings.tokenBudget) > 0 && (
              <progress
                aria-label="Token budget"
                className="mt-1 h-1 w-full"
                max={Number(settings.tokenBudget)}
                value={trace.usage.tokens}
              />
            )}
          </p>
        )}
        {trace?.stop && <p>{trace.stop}</p>}
        {trace?.instructions?.length ? (
          <p className="break-all text-[var(--text-muted)]">Instructions · {trace.instructions.join(', ')}</p>
        ) : null}
        {trace?.verification && (
          <p className="break-words">
            {checkStatus} · {trace.verification}
            {!!trace.check?.limit && (
              <span className="block text-[var(--text-muted)]">
                Verification attempts · {trace.check.attempts} / {trace.check.limit}
              </span>
            )}
          </p>
        )}
        {last?.senderType === 'assistant' && last.status === 'failed' && !running && (
          <button type="button" className={button} onClick={resume}>
            Review state and resume
          </button>
        )}
        <details>
          <summary className="cursor-pointer">Task instructions</summary>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const value = String(new FormData(e.currentTarget).get('taskBrief')).trim();
              try {
                await save({ taskBrief: value || null });
                setStatus('Saved for the next run.');
              } catch (err) {
                setStatus(String(err));
              }
            }}
          >
            <label className="block">
              Task notes and acceptance criteria
              <textarea
                name="taskBrief"
                rows={3}
                maxLength={4000}
                defaultValue={String(settings.taskBrief ?? '')}
                className={field}
              />
            </label>
            <button className={button}>Save instructions</button>
            <p role="status">{status}</p>
          </form>
        </details>
        <button type="button" className={button} onClick={review}>
          Review changes
        </button>
      </div>
      <div hidden={page !== 'Overrides'} className="space-y-3">
        <strong>This chat only</strong>
        <details>
          <summary className="cursor-pointer">Run settings</summary>
          <AgentOptions settings={settings} save={save} worktree={!!worktree} />
        </details>
        <details
          onToggle={(event) => {
            if (event.currentTarget.open) void refresh();
          }}
        >
          <summary className="cursor-pointer">Saved tool approvals · {approvals.length}</summary>
          <p className="my-2 text-[var(--text-muted)]">
            Revoking an approval restores the current permission mode for future runs. To block a tool, add a deny
            rule in Run settings.
          </p>
          {approvals.map((name) => (
            <div className="mb-2 flex items-center justify-between gap-2" key={name}>
              <code className="break-all">{name}</code>
              <button
                type="button"
                className={button}
                disabled={running || approvalState === 'Revoking...'}
                onClick={async () => {
                  setApprovalState('Revoking...');
                  try {
                    await save({ revokeTool: name });
                    setApprovalState('Revoked approval for ' + name + '.');
                  } catch (error) {
                    setApprovalState(error instanceof Error ? error.message : 'Could not revoke approval.');
                  }
                }}
              >
                Revoke
              </button>
            </div>
          ))}
          {running && <p>Wait for this run to finish before revoking approvals.</p>}
          <p role="status">{approvalState}</p>
        </details>
      </div>
      <div hidden={page !== 'Git'} className="space-y-2">
        <button type="button" className={button} onClick={review}>
          Open Git panel
        </button>
        {worktree && (
          <details>
            <summary className="cursor-pointer">Isolated Git workspace</summary>
            <p className="my-2 text-[var(--text-muted)]">
              Start a new chat on a new branch from HEAD. Uncommitted changes stay here. The checkout and branch
              remain after the chat is deleted.
            </p>
            <button
              type="button"
              className={button}
              disabled={running || checkout === 'Creating...'}
              onClick={async () => {
                setCheckout('Creating...');
                try {
                  await worktree();
                  setCheckout('');
                } catch (error) {
                  setCheckout(error instanceof Error ? error.message : 'Cannot create worktree.');
                }
              }}
            >
              Create worktree and open chat
            </button>
            <p role="status">{checkout}</p>
          </details>
        )}
      </div>
      {lab && (
        <AgentLab
          section={page}
          lab={lab}
          settings={settings}
          save={save}
          local={!!worktree}
          running={running}
          review={review}
        />
      )}
      <div hidden={page !== 'History'} className="space-y-3">
        <strong>Run history</strong>
        {byModel.size > 0 && (
          <details>
            <summary className="cursor-pointer">Usage by model</summary>
            {[...byModel].map(([model, v]) => (
              <div className="my-2 break-all" key={model}>
                {model}
                <div className="text-[var(--text-muted)]">
                  {v.input > 0 && v.cached > 0 && (
                    <div>{v.cached.toLocaleString()} cached input tokens ({(100*v.cached/v.input).toFixed(1)}%)</div>
                  )}
                  {v.tokens.toLocaleString()} tokens · {v.missing ? 'Incomplete cost' : money(v.usd)}
                </div>
              </div>
            ))}
          </details>
        )}
        {!selected && <p>No recorded steps yet.</p>}
        {runs.size > 0 && (
          <div className="rounded-lg bg-[var(--bg)] p-3">
            <p className="text-[var(--text-muted)]">Usage in loaded runs</p>
            <p className="font-semibold">
              {[...runs.values()]
                .reduce((sum, m) => sum + ((m.metadataJson?.harness as Trace)?.usage?.tokens ?? 0), 0)
                .toLocaleString()}{' '}
              tokens · {priced.length ? money(priced.reduce((a, b) => a + b, 0)) : 'Cost unavailable'}
            </p>
            <p>
              {priced.length} of {runs.size} runs priced
            </p>
          </div>
        )}
        {selected && (
          <details ref={replayRef}>
            <summary className="cursor-pointer">Step replay · {steps.length}</summary>
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                className={button}
                disabled={index <= 0}
                onClick={() => setCursor(steps[index - 1].id)}
              >
                Previous
              </button>
              <input
                className="min-w-0 flex-1"
                type="range"
                aria-label="Recorded step"
                value={index}
                min={0}
                max={steps.length - 1}
                onChange={(e) => setCursor(steps[Number(e.target.value)].id)}
              />
              <button
                type="button"
                className={button}
                disabled={index >= steps.length - 1}
                onClick={() => setCursor(steps[index + 1].id)}
              >
                Next
              </button>
            </div>
            <div className="my-2 text-[var(--text-muted)]">
              {index + 1} / {steps.length} · {new Date(selected.createdAt).toLocaleString()} · {selected.status}
            </div>
            <p className="max-h-36 overflow-auto whitespace-pre-wrap break-words">{selected.content}</p>
            <details className="my-2">
              <summary className="cursor-pointer">Review and hand off</summary>
              <p className="my-2 text-[var(--text-muted)]">
                From loaded steps through this response. Check Git for shell edits. Fork to continue with another
                model.
              </p>
              <textarea
                readOnly
                aria-label="Handoff summary"
                rows={7}
                className={field}
                value={reviewRun(messages, selected)}
                onFocus={(e) => e.currentTarget.select()}
              />
              <div className="mt-2 flex flex-wrap gap-2">
                <button className={button} type="button" onClick={review}>
                  Review Git changes
                </button>
                <button
                  className={button}
                  type="button"
                  disabled={running || selected.status !== 'sent'}
                  onClick={() => fork(selected.id)}
                >
                  Fork at this step
                </button>
              </div>
            </details>
            {selected.toolCallsJson?.map((t) => (
              <details key={t.id} className="mt-2">
                <summary className="cursor-pointer">
                  {t.name} · {t.status} {t.durationMs != null ? t.durationMs + ' ms' : ''}
                </summary>
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all">
                  {JSON.stringify(
                    { arguments: t.arguments ?? t.args, result: t.result ?? t.resultPreview },
                    null,
                    2,
                  )?.slice(0, 5000)}
                </pre>
              </details>
            ))}
          </details>
        )}
        {runs.size > 0 && (
          <details>
            <summary className="cursor-pointer">Compare runs · {runs.size}</summary>
            <p className="mt-2 text-[var(--text-muted)]">
              Last recorded totals in the loaded conversation. Select a run to inspect its final recorded step.
            </p>
            {priced.length > 0 && (
              <p className="my-2 font-medium">
                Estimated cost · {money(priced.reduce((a, b) => a + b, 0))} across {priced.length} of {runs.size}{' '}
                runs
              </p>
            )}
            {compareModels(Array.from(runs.values())).map(([model, score]) => (
              <div key={model} className="my-2 rounded-md bg-[var(--bg)] p-2">
                <div className="break-all font-medium">
                  {model} · {score.runs} runs
                </div>
                <div>
                  {Math.round(score.tokens / score.runs).toLocaleString()} tokens/run ·{' '}
                  {Math.round(score.seconds / score.runs)}s/run
                </div>
                <div>
                  {score.checked
                    ? score.passed + ' / ' + score.checked + ' modified runs verified'
                    : 'No verification samples'}
                </div>
              </div>
            ))}
            {reversedCopy(Array.from(runs.values())).map((m) => {
              const info = m.metadataJson?.harness as Trace;
              return (
                <button
                  type="button"
                  key={m.id}
                  className="mt-2 block w-full border-t border-[var(--border-muted)] pt-2 text-left"
                  onClick={() => {
                    setCursor(m.id);
                    const replay = replayRef.current;
                    if (replay) {
                      replay.open = true;
                      replay.scrollIntoView({ block: 'nearest' });
                    }
                  }}
                >
                  <span className="block truncate">
                    {m.metadataJson?.model} · {new Date(m.createdAt).toLocaleString()}
                  </span>
                  <span className="text-[var(--text-muted)]">
                    {info.step} steps · {info.usage?.calls} calls · {info.usage?.tokens} tokens ·{' '}
                    {info.usage?.seconds}s · {money(info.usage?.cost?.usd)}
                  </span>
                  <span className="block">
                    {info.stop ?? (info.verified ? 'Check passed' : info.verification ? 'Unverified' : m.status)}
                  </span>
                </button>
              );
            })}
          </details>
        )}
        <RawMessages messages={messages} />
      </div>
    </section>
  );
}
