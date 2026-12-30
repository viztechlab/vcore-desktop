import { useState, useEffect, useRef } from 'react';
import { getApiBase, req, vcoreApi, type RemoteWorkspaceDto } from '../lib/api';
import {
  CheckCircle2,
  Download,
  KeyRound,
  Loader2,
  Monitor,
  Package,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { isTauriDesktop, nativeBrowser } from '../lib/tauri';
import { interceptDownloadClick } from '../lib/downloads';
import { post } from './TeamsBoardModal';
import { Combobox } from './ui/Combobox';
type AgentTarget = {
  id: string;
  label: string;
  file: string;
  present: boolean;
  version?: string | null;
  bytes?: number | null;
  sha256?: string | null;
};
type Catalog = {
  host: boolean;
  files: { name: string; version: string; bytes: number; sha256: string }[];
  targets?: AgentTarget[];
  sourceAvailable?: boolean;
  sourcePath?: string | null;
  sourceError?: string | null;
  addresses: string[];
  shares: [string, string, string][];
};
type BuildJob = {
  id: string;
  target: string;
  status: 'running' | 'done' | 'error';
  percent: number;
  phase: string;
  log: string[];
  error?: string | null;
  generated?: string[];
};
type Preflight = {
  ok: boolean;
  checkedAt?: string;
  nodeDownloadUrl: string;
  nodeWinget?: string;
  recommendedNode?: string;
  node: {
    ok: boolean;
    version?: string | null;
    required?: string;
    error?: string | null;
    downloadUrl?: string;
    winget?: string;
  };
  npm: { ok: boolean; version?: string | null; error?: string | null };
  source: { ok: boolean; path?: string | null; error?: string | null };
  dpcoreDeps: { ok: boolean; missing?: string[]; installCommand?: string | null; autoInstall?: boolean };
  workspaceDeps: { ok: boolean; missing?: string[]; installCommand?: string | null; autoInstall?: boolean };
};
export function AgentSetup({
  open,
  remotes,
  reload,
}: {
  open: (id: string) => Promise<void>;
  remotes: RemoteWorkspaceDto[];
  reload: () => Promise<void>;
}) {
  const [catalog, set] = useState<Catalog>(),
    [name, title] = useState(''),
    [folder, path] = useState(''),
    [access, role] = useState('view'),
    [ticket, code] = useState(''),
    [host, url] = useState(''),
    [input, paste] = useState(''),
    [note, status] = useState(''),
    [busy, lock] = useState(false),
    [inspect, check] = useState<{ id: string; fingerprint: string; key: string }>(),
    [address, choose] = useState(''),
    [selected, select] = useState(''),
    [confirm, ask] = useState(''),
    [job, setJob] = useState<BuildJob | null>(null),
    [building, setBuilding] = useState(false),
    [preflight, setPreflight] = useState<Preflight | null>(null),
    [checkingTools, setCheckingTools] = useState(false);
  const buildLogRef = useRef<HTMLPreElement | null>(null);
  const stickBuildLogRef = useRef(true);
  useEffect(() => {
    stickBuildLogRef.current = true;
  }, [job?.id]);
  useEffect(() => {
    const el = buildLogRef.current;
    if (!el || !stickBuildLogRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [job?.log.length, job?.status]);
  async function load() {
    const c = await req<Catalog>('/api/agents');
    set(c);
    choose((a) => a || c.addresses[0]);
  }
  async function refreshPreflight() {
    setCheckingTools(true);
    try {
      setPreflight(await req<Preflight>('/api/agents/preflight'));
    } catch {
      /* keep the last visible status; the build click still re-checks */
    } finally {
      setCheckingTools(false);
    }
  }
  async function openExternalUrl(targetUrl: string) {
    const target = targetUrl || 'https://nodejs.org/en/download';
    try {
      if (isTauriDesktop()) await nativeBrowser.openExternal(target);
      else window.open(target, '_blank', 'noopener,noreferrer');
    } catch (e) {
      status(String(e));
    }
  }
  useEffect(() => {
    const t = window.setTimeout(() => {
      void load().catch((e) => status(String(e)));
      void refreshPreflight();
    }, 0);
    return () => window.clearTimeout(t);
  }, []);
  async function startBuild(target: string) {
    if (building) return;
    setBuilding(true);
    setJob(null);
    status('');
    try {
      const pre = await req<Preflight>('/api/agents/preflight');
      setPreflight(pre);
      const needsWorkspace = target === 'windows-workspace' || target === 'all';
      if (!pre.ok || (needsWorkspace && !pre.workspaceDeps.ok)) {
        setBuilding(false);
        return;
      }
      const started = await post<BuildJob>('/api/agents/build', { target });
      setJob(started);
    } catch (e) {
      setBuilding(false);
      void refreshPreflight();
      status(String(e));
    }
  }
  const jobId = job?.id;
  const jobStatus = job?.status;
  useEffect(() => {
    if (!jobId || jobStatus !== 'running') return;
    let stop = false;
    const timer = window.setInterval(async () => {
      try {
        const next = await req<BuildJob>('/api/agents/build/' + jobId);
        if (stop) return;
        setJob(next);
        if (next.status !== 'running') {
          window.clearInterval(timer);
          setBuilding(false);
          if (next.status === 'done') {
            status(`Agent build complete: ${next.generated?.join(', ') || next.target}.`);
            await load();
          } else {
            status(next.error || 'Agent build failed.');
          }
          void refreshPreflight();
        }
      } catch (e) {
        if (!stop) status(String(e));
      }
    }, 500);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [jobId, jobStatus]);
  async function perform(action: () => Promise<void>) {
    lock(true);
    status('');
    try {
      await action();
    } catch (e) {
      status(String(e));
    } finally {
      lock(false);
    }
  }
  const windows = remotes.filter((w) => w.transport === 'exe'),
    file = catalog?.files.find((f) => f.name.endsWith('.exe'));
  const targets: AgentTarget[] =
    catalog?.targets ??
    (catalog?.files ?? []).map((f) => ({
      id: f.name,
      label: f.name,
      file: f.name,
      present: true,
      version: f.version,
      bytes: f.bytes,
      sha256: f.sha256,
    }));
  return (
    <fieldset disabled={busy} className="vc-channel space-y-3">
      <h3 className="font-semibold">Agent only</h3>
      <small>
        Linux SSH workspaces install the agent automatically when you add them (or with Install agent on a
        row). Agent files are not bundled in this app: if one is missing, click Generate agent to build it
        locally from the bundled builder source into app data. Windows uses the portable app or bundle below: launch it
        on the other PC, then add its HTTPS address and token here.
      </small>
      {catalog && !catalog.sourceAvailable && (
        <small style={{ color: 'var(--warning)' }}>
          Bundled build source not found{catalog.sourceError ? `: ${catalog.sourceError}` : '.'}
        </small>
      )}
      {catalog?.sourceAvailable && catalog.sourcePath && (
        <small style={{ color: 'var(--text-dim)' }}>
          Bundled remote workspace source: {catalog.sourcePath}
          {preflight?.node.ok && preflight.npm.ok
            ? ` | Node ${preflight.node.version || '?'} | npm ${preflight.npm.version || '?'}`
            : ''}
        </small>
      )}
      {preflight && (preflight.dpcoreDeps.autoInstall || preflight.workspaceDeps.autoInstall) && (
        <small style={{ color: 'var(--text-dim)' }}>
          Build dependencies install automatically on the first Generate agent.
        </small>
      )}
      {preflight && (!preflight.ok || !preflight.workspaceDeps.ok) && (
        <div
          className="p-3.5 rounded-xl border space-y-2 text-xs"
          style={{
            borderColor: preflight.ok ? 'var(--warning)' : 'var(--error)',
            background: 'var(--bg-subtle)',
          }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-medium min-w-0">
              <XCircle
                size={14}
                className="shrink-0"
                style={{ color: preflight.ok ? 'var(--warning)' : 'var(--error)' }}
              />
              <span>
                {preflight.ok
                  ? 'Some build dependencies are missing'
                  : 'Local build tools need attention'}
              </span>
            </div>
            <button
              type="button"
              disabled={checkingTools}
              className="shrink-0 px-2 py-0.5 rounded border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              onClick={() => void refreshPreflight()}
            >
              <RefreshCw size={11} className={checkingTools ? 'animate-spin' : ''} /> Check again
            </button>
          </div>

          {!preflight.node.ok && (
            <div className="space-y-1">
              <div style={{ color: 'var(--error)' }}>
                <strong>Node.js</strong>: {preflight.node.error || 'Not found'}
              </div>
              <div style={{ color: 'var(--text-muted)' }}>
                {preflight.node.required || 'Node.js 22 LTS or newer'} is required on this computer
                to build agents locally. npm is included in the Node.js installer.
              </div>
            </div>
          )}
          {!preflight.npm.ok && (
            <div style={{ color: 'var(--error)' }}>
              <strong>npm</strong>: {preflight.npm.error || 'Not found'}
            </div>
          )}
          {(!preflight.node.ok || !preflight.npm.ok) && (
            <div className="space-y-1.5 pt-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="px-3 py-1.5 rounded-lg font-medium inline-flex items-center gap-1.5"
                  style={{
                    background: 'var(--btn-primary-bg)',
                    color: 'var(--btn-primary-fg)',
                  }}
                  onClick={() =>
                    void openExternalUrl(
                      preflight.nodeDownloadUrl ||
                        preflight.node.downloadUrl ||
                        'https://nodejs.org/en/download',
                    )
                  }
                >
                  <Download size={12} /> Download Node.js
                </button>
                <span style={{ color: 'var(--text-muted)' }}>
                  Official page:{' '}
                  <button
                    type="button"
                    className="font-mono underline"
                    style={{ color: 'var(--accent)' }}
                    onClick={() =>
                      void openExternalUrl(
                        preflight.nodeDownloadUrl ||
                          preflight.node.downloadUrl ||
                          'https://nodejs.org/en/download',
                      )
                    }
                  >
                    nodejs.org/en/download
                  </button>
                </span>
              </div>
              {(preflight.nodeWinget || preflight.node.winget) && (
                <div style={{ color: 'var(--text-muted)' }}>
                  Or in a terminal:{' '}
                  <code className="font-mono select-all" style={{ color: 'var(--text)' }}>
                    {preflight.nodeWinget || preflight.node.winget}
                  </code>
                </div>
              )}
              <div style={{ color: 'var(--text-dim)' }}>
                After installing Node.js, click <strong>Check again</strong> then retry the build.
              </div>
            </div>
          )}

          {!preflight.source.ok && (
            <div style={{ color: 'var(--error)' }}>
              <strong>Remote workspace source</strong>:{' '}
              {preflight.source.error ||
                'Bundled builder source not found. Reinstall VCORE Cowork Desktop.'}
            </div>
          )}
          {preflight.source.ok && !preflight.dpcoreDeps.ok && (
            <div style={{ color: 'var(--error)' }}>
              <strong>Build node_modules</strong>: incomplete
              {preflight.dpcoreDeps.missing?.length
                ? ` (${preflight.dpcoreDeps.missing.join(', ')})`
                : ''}
              . Run:{' '}
              <code className="font-mono select-all">
                {preflight.dpcoreDeps.installCommand || 'npm install'}
              </code>
            </div>
          )}
          {preflight.source.ok && !preflight.workspaceDeps.ok && (
            <div style={{ color: preflight.ok ? 'var(--warning)' : 'var(--error)' }}>
              <strong>Remote-workspace dependencies (Windows desktop app)</strong>:{' '}
              {preflight.workspaceDeps.missing?.length
                ? `${preflight.workspaceDeps.missing.join(', ')}. `
                : ''}
              Run:{' '}
              <code className="font-mono select-all">
                {preflight.workspaceDeps.installCommand ||
                  'npm install --prefix apps/desktop/remote-workspace'}
              </code>
            </div>
          )}
          {preflight.ok && (
            <div style={{ color: 'var(--text-muted)' }}>
              SSH agent builds (Linux/Windows) are ready. Remote-workspace dependencies are only
              needed for the Windows desktop app target.
            </div>
          )}
        </div>
      )}
      {targets.map((t) => {
        const f = catalog?.files.find((item) => item.name === t.file);
        const active = building && job?.target === t.id;
        return (
          <div className="vc-row" key={t.id}>
            {t.present ? (
              <a
                className="flex items-center gap-2 text-blue-500"
                title={'SHA-256 ' + (t.sha256 || f?.sha256 || '')}
                download={t.file}
                href={getApiBase() + '/api/agents/download/' + t.file}
                onClick={(e) => {
                  interceptDownloadClick(e, getApiBase() + '/api/agents/download/' + t.file, t.file);
                }}
              >
                <Download size={14} />
                {t.file}
              </a>
            ) : (
              <span className="flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                <Package size={14} />
                {t.file} <em>not generated</em>
              </span>
            )}
            {t.present && (
              <small>
                v{t.version ?? f?.version ?? '?'} ·{' '}
                {Math.round(Number(t.bytes ?? f?.bytes ?? 0) / 1048576)} MiB
              </small>
            )}
            {!t.present ? (
              <button
                type="button"
                disabled={building || !catalog?.sourceAvailable}
                title={
                  catalog?.sourceAvailable
                    ? `Build ${t.label} locally from the bundled builder source`
                    : 'Bundled builder source not found - reinstall VCORE Cowork Desktop'
                }
                onClick={() => void startBuild(t.id)}
              >
                {active ? 'Building…' : 'Generate agent'}
              </button>
            ) : (
              catalog?.sourceAvailable && (
                <button
                  type="button"
                  disabled={building}
                  title={`Rebuild ${t.label} locally (local build, may take a few minutes)`}
                  onClick={() => void startBuild(t.id)}
                >
                  Rebuild
                </button>
              )
            )}
            {t.present && catalog?.host && (
              <button
                type="button"
                onClick={() =>
                  perform(() => navigator.clipboard.writeText('https://' + address + '/agents/' + t.file))
                }
              >
                Copy LAN link
              </button>
            )}
          </div>
        );
      })}
      {job && (
        <div
          className="p-3.5 rounded-xl border space-y-2 text-xs"
          style={{
            borderColor:
              job.status === 'error'
                ? 'var(--error)'
                : job.status === 'done'
                  ? 'var(--success)'
                  : 'var(--border-strong)',
            background: 'var(--bg-subtle)',
          }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-medium min-w-0">
              {job.status === 'running' ? (
                <Loader2 size={14} className="animate-spin shrink-0" />
              ) : job.status === 'done' ? (
                <CheckCircle2 size={14} className="shrink-0" style={{ color: 'var(--success)' }} />
              ) : (
                <XCircle size={14} className="shrink-0" style={{ color: 'var(--error)' }} />
              )}
              <span className="truncate">
                {job.status === 'running'
                  ? 'Generating agent locally'
                  : job.status === 'done'
                    ? 'Agent generated'
                    : 'Agent build failed'}{' '}
                · {job.target} · {job.percent}%
              </span>
            </div>
            {job.status !== 'running' && (
              <button
                type="button"
                className="shrink-0 px-2 py-0.5 rounded border text-[11px] hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                onClick={() => setJob(null)}
              >
                Dismiss
              </button>
            )}
          </div>
          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-active)' }}>
            <div
              className="h-full rounded-full transition-[width] duration-300"
              style={{
                width: `${Math.max(2, Math.min(100, job.percent))}%`,
                background:
                  job.status === 'error'
                    ? 'var(--error)'
                    : job.status === 'done'
                      ? 'var(--success)'
                      : 'var(--brand)',
              }}
            />
          </div>
          <div
            className="text-[11px]"
            style={{ color: job.status === 'error' ? 'var(--error)' : 'var(--text-muted)' }}
          >
            {job.error || job.phase}
          </div>
          {job.log.length > 0 && (
            <pre
              ref={buildLogRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                stickBuildLogRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
              }}
              className="max-h-44 overflow-auto rounded-lg border p-2 text-[10.5px] leading-relaxed whitespace-pre-wrap break-all select-text"
              style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text-muted)' }}
            >
              {job.log.slice(-60).join('\n')}
            </pre>
          )}
        </div>
      )}
      {catalog?.host && (
        <div className="vc-row">
          Host address
          <Combobox
            value={address}
            options={catalog.addresses.map((a) => ({ value: a, label: a }))}
            onChange={choose}
            size="sm"
            ariaLabel="Host address"
          />
        </div>
      )}
      {!!windows.length && (
        <>
          <div className="vc-row">
            <Combobox
              value={selected}
              options={[
                { value: '', label: 'Choose a Windows agent' },
                ...windows.map((w) => ({ value: w.id, label: w.name })),
              ]}
              onChange={(v) => {
                select(v);
                check(undefined);
                ask('');
              }}
              placeholder="Choose a Windows agent"
              size="sm"
              ariaLabel="Windows agent"
            />
            <button
              disabled={!selected}
              onClick={() =>
                perform(async () => {
                  const data = await post<{ fingerprint: string; key: string }>(
                    '/api/agents/' + selected + '/inspect',
                    {},
                  );
                  check({ ...data, id: selected });
                })
              }
            >
              <ShieldCheck size={14} />
              Inspect TLS
            </button>
            {catalog?.host && file && (
              <button disabled={!selected} onClick={() => ask(selected)}>
                Update to {file.version}
              </button>
            )}
          </div>
          {confirm && (
            <div className="vc-row">
              The remote Windows app may restart. Save work first.
              <button
                onClick={() =>
                  perform(async () => {
                    await post('/api/agents/' + confirm + '/update', { address });
                    ask('');
                    status('Update request accepted. Use Test after restart.');
                  })
                }
              >
                Send update
              </button>
              <button onClick={() => ask('')}>Cancel</button>
            </div>
          )}
          {inspect && (
            <div className="space-y-2">
              <p>
                Check this SHA-256 fingerprint with the other PC before trusting the self-signed certificate.
              </p>
              <code className="break-all select-text">{inspect.fingerprint}</code>
              <button
                onClick={() =>
                  perform(async () => {
                    await vcoreApi.trustRemoteHostKey(inspect.id, inspect.key);
                    check(undefined);
                    await reload();
                    status('Certificate pinned. Test the connection.');
                  })
                }
              >
                Trust verified certificate
              </button>
            </div>
          )}
        </>
      )}
      <h3 className="font-semibold flex gap-2">
        <Monitor size={16} />
        Use this desktop as an agent
      </h3>
      {catalog?.host ? (
        <>
          <div className="vc-row">
            <input placeholder="Connection name" value={name} onChange={(e) => title(e.target.value)} />
            <input
              placeholder="Absolute project folder"
              value={folder}
              onChange={(e) => path(e.target.value)}
            />
          </div>
          <div className="vc-row">
            <Combobox
              value={access}
              options={[
                { value: 'view', label: 'View only' },
                { value: 'edit', label: 'Edit files' },
                { value: 'run', label: 'Edit + host commands' },
              ]}
              onChange={role}
              size="sm"
              ariaLabel="Agent access"
            />
            <button
              disabled={!name.trim() || !folder.trim()}
              onClick={() =>
                perform(async () => {
                  const r = await post<{ code: string }>('/api/agents', {
                    name,
                    folder,
                    write: access !== 'view',
                    execute: access === 'run',
                  });
                  code(r.code);
                  await load();
                })
              }
            >
              Create pairing code
            </button>
          </div>
          {access === 'run' && (
            <p role="alert">Commands run with your OS account and can access files outside the folder.</p>
          )}
          {ticket && (
            <div className="vc-row">
              <input readOnly value={ticket} onFocus={(e) => e.target.select()} />
              <button onClick={() => perform(() => navigator.clipboard.writeText(ticket))}>
                Copy code · 30 min
              </button>
            </div>
          )}
          {catalog.shares.map(([id, n, root]) => (
            <div className="vc-row" key={id}>
              {n}
              <small>{root}</small>
              <button
                onClick={() =>
                  perform(async () => {
                    await vcoreApi.deleteThread(id);
                    code('');
                    await load();
                  })
                }
              >
                Revoke access
              </button>
            </div>
          ))}
        </>
      ) : (
        <small>Enable Host mode to share one project. Each pairing gets its own permissions.</small>
      )}
      <div className="vc-row">
        <input placeholder="Host IP:port" value={host} onChange={(e) => url(e.target.value)} />
        <input
          type="password"
          placeholder="Desktop pairing code"
          value={input}
          onChange={(e) => paste(e.target.value)}
        />
        <button
          disabled={!input || !host}
          onClick={() =>
            perform(async () => {
              const r = await post<{ id: string }>('/api/channels/join', {
                agent: true,
                host: host.trim(),
                code: input.trim(),
              });
              paste('');
              await open(r.id);
            })
          }
        >
          <KeyRound size={14} />
          Pair and open private chat
        </button>
      </div>
      <p role="status">{busy && !note ? 'Working…' : note}</p>
    </fieldset>
  );
}
