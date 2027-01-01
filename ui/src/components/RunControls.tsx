import { RemoteAgyMode, type RemoteMode } from './RemoteAgySetup';
import { AgentLab, money, type Lab } from './AgentLab';
import { compareModels, reviewRun, type RunTrace as Trace } from '../lib/run-review';
import { useRef, useState } from 'react';
import type { MessageDto } from '../lib/api';
import { findLastMatching, reversedCopy } from '../lib/array-order';

const limits = [
  ['steps', 'Steps', 'Unlimited'],
  ['subagentSteps', 'Steps per subagent', 'Inherit'],
  ['toolBudget', 'Tool calls', 'Unlimited'],
  ['tokenBudget', 'Reported tokens', 'Unlimited'],
  ['runSeconds', 'Seconds', 'Unlimited'],
] as const;

export interface Controls {
  settings: Record<string, unknown>;
  save: (patch: Record<string, unknown>) => Promise<void>;
  resume: () => void;
  fork: (messageId: string) => void;
  review: () => void;
  refresh: () => Promise<void>;
  running: boolean;
  remoteAgy?: RemoteMode;
  lab?: Lab;
  worktree?: () => Promise<void>;
  activity: { id: string; title: string; waiting: boolean }[];
  open: (id: string) => void;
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
  remoteAgy,
  activity,
  open,
}: Controls & { messages: MessageDto[] }) {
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
  const rules = (settings.toolRules ?? []) as { action: string; tool: string; resource: string }[];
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
  const selected = steps.find((m) => m.id === cursor) ?? latest;
  const index = selected ? steps.indexOf(selected) : -1;
  const field =
    'mt-1 w-full rounded-md border border-[var(--border-muted)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text)]';
  const button =
    'rounded-md border border-[var(--border-muted)] px-2 py-1.5 hover:bg-[var(--bg)] disabled:opacity-50';
  return (
    <section className="mt-3 space-y-2 rounded-lg border border-[var(--border-muted)] p-3 text-xs">
      <div className="flex items-center justify-between">
        <strong>Agent run</strong>
        {trace && (
          <span>
            Step {trace.step}
            {trace.steps ? ' / ' + trace.steps : ''}
          </span>
        )}
      </div>
      {remoteAgy && (
        <RemoteAgyMode remote={remoteAgy} local={settings.agyLocalMcp === true} running={running} save={save} />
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
          {trace.usage.calls} calls · {trace.usage.tokens.toLocaleString()} reported tokens · {trace.usage.seconds}
          s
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
      {activity.length > 0 && (
        <details>
          <summary className="cursor-pointer">Active chats · {activity.length}</summary>
          {activity.map((a) => (
            <button
              type="button"
              key={a.id}
              onClick={() => open(a.id)}
              className="mt-2 flex w-full items-center gap-2 text-left"
            >
              <span className="shrink-0 text-[var(--text-muted)]">{a.waiting ? 'Needs input' : 'Running'}</span>
              <span className="truncate">{a.title}</span>
            </button>
          ))}
        </details>
      )}
      <details>
        <summary className="cursor-pointer">Run settings</summary>
        <form
          className="mt-2 space-y-2"
          onChange={() => setStatus('')}
          onSubmit={async (event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const patch: Record<string, unknown> = {
              verificationAttempts: Number(data.get('verificationAttempts')) || null,
              runEvents: data.has('runEvents'),
              resumeInference: data.has('resumeInference'),
              autoDiagnostics: data.has('autoDiagnostics'),
            };
            if (worktree) patch.isolateSubagents = data.has('isolateSubagents');
            for (const [key] of limits) patch[key] = Number(data.get(key)) || null;
            for (const key of ['taskBrief', 'verification']) patch[key] = String(data.get(key)).trim() || null;
            try {
              if (patch.verificationAttempts && !patch.verification)
                throw new Error('Enter a verification command or clear automatic attempts.');
              const lines = String(data.get('rules'))
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean);
              if (lines.length > 64) throw new Error('Use at most 64 rules.');
              patch.toolRules = lines.map((line) => {
                const match = /^(ask|deny)\s+([\w.*-]+)\s+(.+)$/.exec(line);
                if (!match || match[2].length > 1024 || new TextEncoder().encode(match[3]).length > 1024)
                  throw new Error('Use one rule per line, for example "ask edit src/*".');
                return { action: match[1], tool: match[2], resource: match[3] };
              });
              setStatus('Saving...');
              await save(patch);
              setStatus('Saved for the next run.');
            } catch (error) {
              setStatus(error instanceof Error ? error.message : 'Could not save settings.');
            }
          }}
        >
          <p className="text-[var(--text-muted)]">
            The final step is for a summary. Budgets include subagents and are checked between steps.
          </p>
          <div className="grid grid-cols-2 gap-2">
            {limits.map(([key, title, hint]) => (
              <label key={key}>
                {title}
                <input
                  type="number"
                  min={1}
                  max={1000000}
                  name={key}
                  placeholder={hint}
                  defaultValue={String(settings[key] ?? '')}
                  className={field}
                />
              </label>
            ))}
          </div>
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
          <label className="block">
            Verification command
            <input
              name="verification"
              placeholder="npm test"
              maxLength={4000}
              defaultValue={String(settings.verification ?? '')}
              className={field}
            />
          </label>
          <label className="block">
            Automatic verification attempts
            <input
              type="number"
              name="verificationAttempts"
              min={1}
              max={5}
              defaultValue={String(settings.verificationAttempts ?? '')}
              placeholder="Off"
              className={field}
            />
          </label>
          <p className="text-[var(--text-muted)]">
            Set 1-5 to run this command after edits in interactive local Agent chats. Only use trusted commands.
            Normal permissions apply. A failed check requires another edit before an automatic retry.
          </p>
          <label className="block">
            Extra tool restrictions
            <textarea
              className={field + ' font-mono'}
              rows={3}
              name="rules"
              placeholder={'ask edit src/*\ndeny run_command git push*'}
              defaultValue={rules.map((r) => [r.action, r.tool, r.resource].join(' ')).join('\n')}
            />
          </label>
          <p className="text-[var(--text-muted)]">
            Match a tool and a literal resource or prefix ending in *. These filters do not isolate shell commands.
          </p>
          <label className="block">
            <input type="checkbox" name="resumeInference" defaultChecked={settings.resumeInference === true} />{' '}
            Retry interrupted first responses on restart
          </label>
          <p className="text-[var(--text-muted)]">
            Eligible local chats only. One read-only response without tools within an hour. May use additional
            tokens.
          </p>
          {worktree && (
            <label className="block">
              <input type="checkbox" name="isolateSubagents" defaultChecked={settings.isolateSubagents === true} />{' '}
              Isolate writable subagents
              <span className="block text-[var(--text-muted)]">
                Each starts at committed HEAD. Shell commands are not sandboxed.
              </span>
            </label>
          )}
          <label className="block">
            <input type="checkbox" name="autoDiagnostics" defaultChecked={settings.autoDiagnostics === true} />{' '}
            Check local JS and TS after edits
          </label>
          <label className="block">
            <input type="checkbox" name="runEvents" defaultChecked={settings.runEvents === true} /> Send local run
            events to Automations
          </label>
          <p className="text-[var(--text-muted)]">
            Triggers enabled automations matching agent.step.started, agent.tool.finished, agent.run.finished or
            agent.run.failed.
          </p>
          <button className={button} disabled={status === 'Saving...'}>
            Save settings
          </button>
          <p role="status">{status}</p>
        </form>
      </details>
      {lab && (
        <AgentLab lab={lab} settings={settings} save={save} local={!!worktree} running={running} review={review} />
      )}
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
    </section>
  );
}
