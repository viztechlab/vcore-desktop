import { useState, useEffect, useRef } from 'react';
import { req, type ProviderDto } from '../lib/api';
import { usePreferences } from '../lib/preferences';
import type { ExecMode, PermMode } from '../lib/ui-state';
import { ModelRates } from './AgentLab';
import { AgentOptions } from './AgentOptions';
import { Combobox } from './ui/Combobox';

type Settings = Record<string, unknown>;
type Snapshot = { values: Settings; global: Settings; overrides: Settings };
const panel = 'rounded-xl border border-[var(--border-muted)] bg-[var(--bg-subtle)] p-4 space-y-3';
export function AgentSettings({
  projects,
  approvals,
  providers,
}: {
  approvals?: {
    id: string;
    title: string;
    project?: unknown;
    tool: string;
    running: boolean;
    revoke: () => Promise<void>;
  }[];
  projects: { id: string; name: string }[];
  providers: ProviderDto[];
}) {
  const [scope, setScope] = useState('global');
  const visible = (approvals ?? []).filter((row) => scope === 'global' || row.project === scope);
  const [prefs, patchPrefs] = usePreferences();
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [revision, setRevision] = useState(0);
  const global = scope === 'global';
  const url = '/api/ai-cowork/agent-defaults' + (global ? '' : '?project=' + encodeURIComponent(scope));
  useEffect(() => {
    let live = true;
    req<Snapshot>(url)
      .then((d) => {
        if (live) setData(d);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [url, revision]);
  async function save(patch: Settings, reset = false) {
    if (!data || lock.current) throw new Error('Wait for the current save to finish.');
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const overrides: Settings = reset ? {} : { ...data.overrides };
      delete overrides.cliMode;
      for (const [key, value] of Object.entries(patch)) {
        const base = global ? undefined : data.global[key];
        const empty = key === 'toolRules' ? [] : typeof value === 'boolean' ? false : null;
        if (JSON.stringify(value ?? empty) === JSON.stringify(base ?? empty)) delete overrides[key];
        else overrides[key] = value;
      }
      await req(url, { method: 'PUT', body: JSON.stringify(overrides) });
      if (reset) {
        setData(undefined);
        setRevision((n) => n + 1);
        return;
      }
      setData({ ...data, overrides, values: { ...data.values, ...patch } });
    } catch (e) {
      setError(String(e));
      throw e;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const models = providers.filter((p) => p.isActive && p.providerType !== 'orchestrator');
  return (
    <div className="space-y-6 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold tracking-tight">Agent defaults</h2>
        <Combobox
          ariaLabel="Default scope"
          searchable
          size="sm"
          disabled={busy}
          value={scope}
          onChange={(value) => {
            if (value === scope) return;
            setError('');
            setData(undefined);
            setScope(value);
          }}
          options={[
            { value: 'global', label: 'All projects' },
            ...projects.map((p) => ({ value: p.id, label: p.name })),
          ]}
        />
      </div>
      <p className="text-[var(--text-muted)]">
        Defaults apply when a private chat starts. Project choices override global defaults. Adjust existing chats
        in Agent run under Overrides.
      </p>
      {error && (
        <p role="alert" className="text-red-500">
          {error}
        </p>
      )}
      {!data && !error && <p>Loading defaults...</p>}
      {data && (
        <fieldset disabled={busy} className="min-w-0 space-y-4" key={scope + revision}>
          <section className={panel}>
            <h3 className="font-semibold">Execution and permissions</h3>
            {global && (
              <div
                className="pt-3 border-t flex flex-wrap items-center justify-between gap-3"
                style={{ borderColor: 'var(--border-muted)' }}
              >
                <div className="min-w-0">
                  <div className="font-semibold">Default execution mode</div>
                  <div style={{ color: 'var(--text-muted)' }}>Mode applied when starting a new conversation.</div>
                </div>
                <Combobox
                  size="pill"
                  align="end"
                  className="shrink-0"
                  ariaLabel="Default execution mode"
                  value={prefs.defaultExecMode}
                  onChange={(v) => patchPrefs({ defaultExecMode: v as ExecMode })}
                  options={[
                    { value: 'agent', label: 'Agent', sublabel: 'Run tools & edit files' },
                    { value: 'plan', label: 'Plan', sublabel: 'Plan before acting' },
                    { value: 'ask', label: 'Ask', sublabel: 'Chat without edits' },
                  ]}
                />
              </div>
            )}
            {global ? (
              <div
                className="pt-3 border-t flex flex-wrap items-center justify-between gap-3"
                style={{ borderColor: 'var(--border-muted)' }}
              >
                <div className="min-w-0">
                  <div className="font-semibold">Default permission mode</div>
                  <div style={{ color: 'var(--text-muted)' }}>
                    Tool approval policy for newly created conversations.
                  </div>
                </div>
                <Combobox
                  size="pill"
                  align="end"
                  className="shrink-0"
                  ariaLabel="Default permission mode"
                  value={prefs.defaultPermMode}
                  onChange={(v) => patchPrefs({ defaultPermMode: v as PermMode })}
                  options={[
                    {
                      value: 'auto',
                      label: 'Auto',
                      sublabel: 'Allow safe edits & commands; ask on destructive actions',
                    },
                    {
                      value: 'allow',
                      label: 'Allow all (Turbo)',
                      sublabel: 'Auto-approve all tools & commands without asking',
                    },
                    {
                      value: 'ask',
                      label: 'Ask (Recommended)',
                      sublabel: 'Confirm before every write or shell command',
                    },
                    { value: 'deny-readonly', label: 'Read-only', sublabel: 'Block write & shell tools' },
                  ]}
                />
              </div>
            ) : (
              <p>Set the project permission mode in Edit project.</p>
            )}
            {!global && (
              <button
                type="button"
                disabled={!Object.keys(data.overrides).length}
                className="text-[var(--accent)]"
                onClick={() => void save({}, true).catch(() => {})}
              >
                Reset agent overrides to global defaults
              </button>
            )}
          </section>
          <details className={panel}>
            <summary className="cursor-pointer font-semibold">Saved tool approvals ({visible.length})</summary>
            <p className="text-xs text-[var(--text-muted)]">
              Approvals in current chats. Revoking an approval restores that chat's permission policy.
            </p>
            {visible.map((row) => (
              <div key={row.id + ':' + row.tool} className="flex items-center gap-3">
                <span className="min-w-0 flex-1 truncate">{row.title}</span>
                <code className="max-w-[40%] truncate">{row.tool}</code>
                <button
                  type="button"
                  className="rounded-md border border-[var(--border-muted)] px-2 py-1 disabled:opacity-50"
                  disabled={row.running || busy}
                  onClick={async () => {
                    setBusy(true);
                    setError('');
                    try {
                      await row.revoke();
                    } catch (e) {
                      setError(String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Revoke
                </button>
              </div>
            ))}
          </details>
          <section className={panel}>
            <AgentOptions defaults worktree settings={data.values} save={save} />
          </section>
          <section className={panel}>
            <h3 className="font-semibold">Usage and cost</h3>
            <p className="text-[var(--text-muted)]">
              View reported totals and compare runs in Agent run under History.
            </p>
            <ModelRates models={models} settings={data.values} save={save} />
          </section>
        </fieldset>
      )}
    </div>
  );
}
