import { useState } from 'react';
const limits = [
  ['steps', 'Steps', 'Unlimited'],
  ['subagentSteps', 'Steps per subagent', 'Inherit'],
  ['subagentConcurrency', 'Parallel tasks', '6'],
  ['toolBudget', 'Tool calls', 'Unlimited'],
  ['tokenBudget', 'Reported tokens', 'Unlimited'],
  ['runSeconds', 'Seconds', 'Unlimited'],
] as const;

export function AgentOptions({
  settings,
  save,
  worktree,
  defaults = false,
}: {
  settings: Record<string, unknown>;
  save: (patch: Record<string, unknown>) => Promise<void>;
  worktree: boolean;
  defaults?: boolean;
}) {
  const [status, setStatus] = useState('');
  const rules = (settings.toolRules ?? []) as { action: string; tool: string; resource: string }[];
  const field =
    'mt-1 w-full rounded-md border border-[var(--border-muted)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text)]';
  const button =
    'rounded-md border border-[var(--border-muted)] px-2 py-1.5 hover:bg-[var(--bg)] disabled:opacity-50';
  return (
    <form
      className="mt-2 space-y-3 [&_input[type=checkbox]]:accent-[var(--accent)]"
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
        patch.verification = String(data.get('verification')).trim() || null;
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
          setStatus(defaults ? 'Saved for new chats.' : 'Saved for the next run.');
        } catch (error) {
          setStatus(error instanceof Error ? error.message : 'Could not save settings.');
        }
      }}
    >
      <h4 className="font-semibold">Run limits</h4>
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
              max={key === 'subagentConcurrency' ? 6 : 1000000}
              name={key}
              placeholder={hint}
              defaultValue={String(settings[key] ?? '')}
              className={field}
            />
          </label>
        ))}
      </div>
      <h4 className="border-t border-[var(--border-muted)] pt-3 font-semibold">Verification</h4>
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
        Set 1-5 to run this command after edits in interactive local Agent chats. Only use trusted commands. Normal
        permissions apply. A failed check requires another edit before an automatic retry.
      </p>
      <h4 className="border-t border-[var(--border-muted)] pt-3 font-semibold">Permissions</h4>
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
      <h4 className="border-t border-[var(--border-muted)] pt-3 font-semibold">Recovery and subagents</h4>
      <label className="block">
        <input type="checkbox" name="resumeInference" defaultChecked={settings.resumeInference === true} /> Retry
        interrupted first responses on restart
      </label>
      <p className="text-[var(--text-muted)]">
        Eligible local chats only. One read-only response without tools within an hour. May use additional tokens.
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
        <input type="checkbox" name="autoDiagnostics" defaultChecked={settings.autoDiagnostics === true} /> Check
        local JS and TS after edits
      </label>
      <h4 className="border-t border-[var(--border-muted)] pt-3 font-semibold">Integrations</h4>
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
  );
}
