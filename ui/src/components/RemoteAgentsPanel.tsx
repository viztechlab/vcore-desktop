import { FolderPickerModal } from './FolderPickerModal';
import { AgentSetup } from './AgentSetup';
import { post } from './TeamsBoardModal';
import { CheckCircle2, Download, Eye, EyeOff, KeyRound, Loader2, Lock, Pencil, Plus, RefreshCw, Trash2, XCircle } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { RemoteProbeResult, RemoteWorkspaceDto, req, vcoreApi } from '../lib/api';

function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}
import { ConfirmDialog } from './ConfirmDialog';
import { Combobox } from './ui/Combobox';

type AgentInstallState = {
  workspaceId: string;
  workspaceName: string;
  kind?: 'linux' | 'exe';
  phase: 'running' | 'done' | 'error';
  message: string;
};

interface RemoteAgentsPanelProps {
  onRemoteOpen: (id: string) => Promise<void>;
  serverOnline: boolean;
  workspaces: RemoteWorkspaceDto[];
  onRefresh: () => Promise<void>;
}

export function RemoteAgentsPanel({
  serverOnline,
  workspaces,
  onRefresh,
  onRemoteOpen,
}: RemoteAgentsPanelProps) {
  const [browsing, setBrowsing] = useState(false);
  const [token, setToken] = useState(''),
    [folder, setFolder] = useState(''),
    [target, setTarget] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function connect() {
    setBusy(true);
    setError('');
    try {
      const data = await post<{ id: string }>('/api/remote/' + target + '/open', { folder });
      await onRemoteOpen(data.id);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<'exe' | 'ssh'>('exe');
  const [baseUrl, setBaseUrl] = useState('https://workspace.example:8799');
  const [sshHost, setSshHost] = useState('');
  const [sshPort, setSshPort] = useState('22');
  const [sshUsername, setSshUsername] = useState('');
  const [sshAuthMode, setSshAuthMode] = useState<'key' | 'password'>('key');
  const [sshAuth, setSshAuth] = useState('');
  const [showSshPassword, setShowSshPassword] = useState(false);
  const [lastToken, setLastToken] = useState<string | null>(null);
  const [probeMap, setProbeMap] = useState<Record<string, RemoteProbeResult>>({});
  const [formOpen, setFormOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [install, setInstall] = useState<AgentInstallState | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<RemoteWorkspaceDto | null>(null);
  const [latestVersions, setLatestVersions] = useState<{ exe: string | null; linux: string | null }>({
    exe: null,
    linux: null,
  });

  useEffect(() => {
    if (!serverOnline) return;
    let alive = true;
    req<{ targets?: Array<{ file?: string; present?: boolean; version?: string | null }> }>('/api/agents')
      .then((data) => {
        if (!alive) return;
        const targets = data.targets ?? [];
        const exe = targets.find((t) => t.file === 'vcore-workspace.exe' && t.present)?.version ?? null;
        const linux = targets.find((t) => t.file === 'vcore-agent-linux-x64.tar.gz' && t.present)?.version ?? null;
        setLatestVersions({ exe, linux });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [serverOnline, workspaces.length]);

  const editingWorkspace = editingId ? workspaces.find((w) => w.id === editingId) ?? null : null;

  function openCreateForm() {
    setEditingId(null);
    setName('');
    setTransport('exe');
    setBaseUrl('https://workspace.example:8799');
    setToken('');
    setSshHost('');
    setSshPort('22');
    setSshUsername('');
    setSshAuthMode('key');
    setSshAuth('');
    setShowSshPassword(false);
    setError('');
    setFormOpen(true);
  }

  function openEditForm(w: RemoteWorkspaceDto) {
    setEditingId(w.id);
    setName(w.name);
    setTransport(w.transport === 'ssh' ? 'ssh' : 'exe');
    setBaseUrl(w.baseUrl || 'https://workspace.example:8799');
    setToken('');
    setSshHost(w.sshHost || '');
    setSshPort(String(w.sshPort || 22));
    setSshUsername(w.sshUsername || '');
    setSshAuthMode(w.sshAuthMode === 'password' ? 'password' : 'key');
    setSshAuth('');
    setShowSshPassword(false);
    setError('');
    setFormOpen(true);
  }

  function closeForm() {
    setFormOpen(false);
    setEditingId(null);
    setSshAuth('');
    setShowSshPassword(false);
  }

  async function installLinuxAgent(ws: Pick<RemoteWorkspaceDto, 'id' | 'name'>) {
    setInstall({
      workspaceId: ws.id,
      workspaceName: ws.name,
      phase: 'running',
      message:
        'Uploading the Linux agent (~195 MB) over SSH, extracting, starting it and checking /health. This can take a few minutes.',
    });
    try {
      const res = await post<{ ok?: boolean; version?: string; adopted?: boolean }>(
        '/api/agents/' + ws.id + '/update',
        { installLinux: true },
      );
      setInstall({
        workspaceId: ws.id,
        workspaceName: ws.name,
        phase: 'done',
        message: res.adopted
          ? res.version
            ? `Existing Linux agent v${res.version} is already running on ${ws.name} - connected without reinstalling.`
            : `Existing Linux agent is already running on ${ws.name} - connected without reinstalling.`
          : res.version
            ? `Linux agent v${res.version} installed and healthy on ${ws.name}.`
            : `Linux agent installed and healthy on ${ws.name}.`,
      });
      await onRefresh();
      try {
        const probe = await vcoreApi.testRemoteWorkspace(ws.id);
        setProbeMap((p) => ({ ...p, [ws.id]: probe }));
      } catch {
        // install already succeeded; test is just a convenience probe
      }
    } catch (e) {
      setInstall({
        workspaceId: ws.id,
        workspaceName: ws.name,
        phase: 'error',
        message: String(e),
      });
    }
  }

  async function pushExeUpdate(ws: Pick<RemoteWorkspaceDto, 'id' | 'name'>, reinstall = false) {
    const targetVer = latestVersions.exe;
    setInstall({
      workspaceId: ws.id,
      workspaceName: ws.name,
      kind: 'exe',
      phase: 'running',
      message: targetVer
        ? `${reinstall ? 'Reinstalling' : 'Pushing'} v${targetVer} to ${ws.name} - the client will download, verify SHA-256 and restart automatically…`
        : `${reinstall ? 'Reinstalling' : 'Pushing update'} to ${ws.name}…`,
    });
    try {
      const res = await post<{ ok?: boolean; version?: string; detail?: string }>(
        '/api/agents/' + ws.id + '/update',
        { reinstall },
      );
      const offeredVersion = res.version || targetVer || '';
      setInstall({
        workspaceId: ws.id,
        workspaceName: ws.name,
        kind: 'exe',
        phase: 'running',
        message: offeredVersion
          ? `Update v${offeredVersion} accepted by ${ws.name}. Waiting for the client to download and restart…`
          : `Update accepted by ${ws.name}. Waiting for the client to restart…`,
      });
      // Poll /test briefly so the updated version appears automatically once the EXE finishes restarting.
      let finishedProbe: RemoteProbeResult | null = null;
      for (let attempt = 0; attempt < 24; attempt++) {
        // oxlint-disable-next-line no-await-in-loop -- Sequential polling waits for the remote EXE restart.
        await new Promise((r) => setTimeout(r, 3000));
        try {
          // oxlint-disable-next-line no-await-in-loop -- Sequential probe per polling attempt.
          const probe = await vcoreApi.testRemoteWorkspace(ws.id);
          if (probe.ok) {
            setProbeMap((p) => ({ ...p, [ws.id]: probe }));
            const caps = (probe.capabilities ?? {}) as Record<string, unknown>;
            const ver = typeof caps.version === 'string' ? caps.version : null;
            if (!offeredVersion || !ver || compareVersions(ver, offeredVersion) >= 0) {
              if (!reinstall || attempt >= 2) {
                finishedProbe = probe;
                break;
              }
            }
          }
        } catch {
          // client is restarting; keep polling
        }
      }
      await onRefresh();
      const finalCaps = (finishedProbe?.capabilities ?? {}) as Record<string, unknown>;
      const finalVer = typeof finalCaps.version === 'string' ? finalCaps.version : offeredVersion;
      setInstall({
        workspaceId: ws.id,
        workspaceName: ws.name,
        kind: 'exe',
        phase: 'done',
        message: finalVer
          ? `${ws.name} is now running Client v${finalVer}.`
          : `Update sent to ${ws.name}. Click Test once the client finishes restarting.`,
      });
    } catch (e) {
      setInstall({
        workspaceId: ws.id,
        workspaceName: ws.name,
        kind: 'exe',
        phase: 'error',
        message: String(e),
      });
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !serverOnline || creating) return;
    setError('');
    if (transport === 'ssh' && (!sshHost.trim() || !sshUsername.trim())) {
      setError('SSH host and username are required.');
      return;
    }
    const switchingToPassword =
      editingWorkspace !== null &&
      (editingWorkspace.sshAuthMode ?? 'key') !== 'password' &&
      sshAuthMode === 'password';
    if (
      transport === 'ssh' &&
      sshAuthMode === 'password' &&
      (!editingWorkspace || switchingToPassword || !editingWorkspace.hasSshAuth) &&
      sshAuth.length === 0
    ) {
      setError('SSH password is required when using Username & Password authentication.');
      return;
    }
    setCreating(true);
    try {
      if (editingWorkspace) {
        const sshAuthPayload =
          transport !== 'ssh'
            ? undefined
            : sshAuthMode === 'password'
              ? sshAuth.length > 0
                ? sshAuth
                : undefined
              : sshAuth.trim().length > 0
                ? sshAuth.trim()
                : undefined;
        await vcoreApi.updateRemoteWorkspace(editingWorkspace.id, {
          name: name.trim(),
          transport,
          baseUrl: transport === 'exe' ? baseUrl.trim() : undefined,
          token: transport === 'exe' ? token.trim() || undefined : undefined,
          sshHost: transport === 'ssh' ? sshHost.trim() : undefined,
          sshPort: transport === 'ssh' ? Number(sshPort) || 22 : undefined,
          sshUsername: transport === 'ssh' ? sshUsername.trim() : undefined,
          sshAuthMode: transport === 'ssh' ? sshAuthMode : undefined,
          sshAuth: sshAuthPayload,
        });
        closeForm();
        await onRefresh();
      } else {
        const res = await vcoreApi.createRemoteWorkspace({
          token: transport === 'exe' ? token.trim() || undefined : undefined,
          name: name.trim(),
          transport,
          baseUrl: transport === 'exe' ? baseUrl.trim() : undefined,
          sshHost: transport === 'ssh' ? sshHost.trim() : undefined,
          sshPort: transport === 'ssh' ? Number(sshPort) || 22 : undefined,
          sshUsername: transport === 'ssh' ? sshUsername.trim() : undefined,
          sshAuthMode: transport === 'ssh' ? sshAuthMode : undefined,
          sshAuth:
            transport === 'ssh'
              ? sshAuthMode === 'password'
                ? sshAuth || undefined
                : sshAuth.trim() || undefined
              : undefined,
        });
        setLastToken(transport === 'exe' && !token ? res.plainToken : '');
        setToken('');
        setName('');
        setSshAuth('');
        setShowSshPassword(false);
        setFormOpen(false);
        await onRefresh();
        if (transport === 'ssh') void installLinuxAgent(res.workspace);
      }
    } catch (saveError) {
      setError(String(saveError));
    } finally {
      setCreating(false);
    }
  }

  async function handleTest(id: string) {
    setError('');
    try {
      const res = await vcoreApi.testRemoteWorkspace(id);
      setProbeMap((p) => ({ ...p, [id]: res }));
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="space-y-4">
      <div
        className="flex items-start justify-between gap-3 border-b pb-3"
        style={{ borderColor: 'var(--border-muted)' }}
      >
        <div className="min-w-0">
          <h2 className="text-base font-semibold">Remote Workspaces</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Windows uses the DPCORE agent over HTTPS or a localhost tunnel. Linux SSH workspaces support both
            SSH Key and Username &amp; Password authentication, then auto-provision the Linux agent over SSH.
          </p>
        </div>
        <button
          type="button"
          className="shrink-0 whitespace-nowrap h-8 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-opacity hover:opacity-90"
          style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
          aria-expanded={formOpen}
          onClick={() => (formOpen ? closeForm() : openCreateForm())}
        >
          <Plus size={13} /> {formOpen ? 'Close' : 'Add Remote'}
        </button>
      </div>

      <AgentSetup open={onRemoteOpen} remotes={workspaces} reload={onRefresh} />

      {install && (
        <div
          className="p-3.5 rounded-xl border text-xs space-y-2"
          style={{
            borderColor:
              install.phase === 'error'
                ? 'var(--error)'
                : install.phase === 'done'
                  ? 'var(--success)'
                  : 'var(--border-strong)',
            background: 'var(--bg-subtle)',
          }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-medium min-w-0">
              {install.phase === 'running' ? (
                <Loader2 size={14} className="animate-spin shrink-0" />
              ) : install.phase === 'done' ? (
                <CheckCircle2 size={14} className="shrink-0" style={{ color: 'var(--success)' }} />
              ) : (
                <XCircle size={14} className="shrink-0" style={{ color: 'var(--error)' }} />
              )}
              <span className="truncate">
                {install.kind === 'exe'
                  ? install.phase === 'running'
                    ? 'Updating Windows client'
                    : install.phase === 'done'
                      ? 'Windows client updated'
                      : 'Windows client update failed'
                  : install.phase === 'running'
                    ? 'Installing Linux agent'
                    : install.phase === 'done'
                      ? 'Linux agent installed'
                      : 'Linux agent install failed'}{' '}
                · {install.workspaceName}
              </span>
            </div>
            {install.phase !== 'running' && (
              <button
                type="button"
                className="shrink-0 px-2 py-0.5 rounded border text-[11px] hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                onClick={() => setInstall(null)}
              >
                Dismiss
              </button>
            )}
          </div>
          <p style={{ color: install.phase === 'error' ? 'var(--error)' : 'var(--text-muted)' }}>
            {install.message}
          </p>
          {install.phase === 'running' && (
            <div className="h-1 rounded-full overflow-hidden" style={{ background: 'var(--bg-active)' }}>
              <div
                className="h-full w-1/3 rounded-full animate-pulse"
                style={{ background: 'var(--brand)' }}
              />
            </div>
          )}
          {install.phase === 'error' && (
            <button
              type="button"
              className="px-2.5 py-1 rounded-full border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)' }}
              onClick={() => {
                const ws = workspaces.find((w) => w.id === install.workspaceId);
                if (!ws) return;
                if (install.kind === 'exe') void pushExeUpdate(ws);
                else void installLinuxAgent(ws);
              }}
            >
              <RefreshCw size={11} /> {install.kind === 'exe' ? 'Retry update' : 'Retry install'}
            </button>
          )}
        </div>
      )}

      {!target && error && <p role="alert">{error}</p>}
      {target && browsing && <FolderPickerModal
        remoteId={target}
        title={'Choose folder · ' + workspaces.find(w => w.id === target)?.name}
        initialPath={folder || null}
        onSelect={path => {setFolder(path);setBrowsing(false)}}
        onClose={() => setBrowsing(false)}
      />}
      {target && (
        <div className="vc-channel">
          <strong>{workspaces.find((w) => w.id === target)?.name}</strong>
          <div className="vc-row mt-2">
            <input
              placeholder={
                workspaces.find((w) => w.id === target)?.transport === 'ssh'
                  ? '/home/user/project'
                  : 'C:/Projects/App'
              }
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
            />
            <button onClick={() => setBrowsing(true)}>Browse…</button>
            <button disabled={!folder.trim() || busy} onClick={connect}>
              {busy ? 'Connecting…' : 'Open remote chat'}
            </button>
            <button onClick={() => setTarget('')}>Cancel</button>
          </div>
          {error && <p role="alert">{error}</p>}
        </div>
      )}
      {lastToken && (
        <div
          className="p-3 rounded-xl border text-xs space-y-1"
          style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
        >
          <div className="font-medium">Agent Bearer Token (copy now - stored encrypted via AES-256-GCM):</div>
          <code className="block font-mono text-[11px] select-all">{lastToken}</code>
        </div>
      )}

      {formOpen && (
        <form
          className="p-4 rounded-xl border space-y-3 text-xs"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          onSubmit={handleSubmit}
        >
          {editingWorkspace && (
            <div className="flex items-center justify-between gap-2 pb-1 border-b" style={{ borderColor: 'var(--border-muted)' }}>
              <span className="font-semibold">Edit Remote Workspace · {editingWorkspace.name}</span>
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Leave secret fields blank to keep saved credentials
              </span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <input
              className="h-8 px-2.5 rounded-md border outline-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              placeholder="Workspace Name (e.g. Linux Build Box)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
            <Combobox
              className="w-full"
              value={transport}
              options={[
                { value: 'exe', label: 'Desktop EXE Agent (HTTP/HTTPS)' },
                { value: 'ssh', label: 'Linux Agent (SSH Tunnel)' },
              ]}
              onChange={(v) => setTransport(v as 'exe' | 'ssh')}
            />
          </div>
          {transport === 'exe' ? (
            <input
              className="w-full h-8 px-2.5 rounded-md border outline-none font-mono"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              placeholder="https://workspace.example:8799"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          ) : (
            <>
              <div className="grid grid-cols-3 gap-2">
                <input
                  className="h-8 px-2.5 rounded-md border outline-none font-mono"
                  style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                  placeholder="Host / IP"
                  value={sshHost}
                  onChange={(e) => setSshHost(e.target.value)}
                />
                <input
                  className="h-8 px-2.5 rounded-md border outline-none font-mono"
                  style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                  placeholder="22"
                  value={sshPort}
                  onChange={(e) => setSshPort(e.target.value)}
                />
                <input
                  className="h-8 px-2.5 rounded-md border outline-none font-mono"
                  style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                  placeholder="Username"
                  value={sshUsername}
                  onChange={(e) => setSshUsername(e.target.value)}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                  SSH Authentication
                </span>
                <div
                  role="radiogroup"
                  aria-label="SSH Authentication mode"
                  className="inline-flex items-center rounded-full border p-0.5 shrink-0"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                >
                  {(
                    [
                      { value: 'key', label: 'SSH Key', Icon: KeyRound },
                      { value: 'password', label: 'Password', Icon: Lock },
                    ] as const
                  ).map(({ value, label, Icon }) => {
                    const active = sshAuthMode === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => {
                          setSshAuthMode(value);
                          setSshAuth('');
                          setShowSshPassword(false);
                        }}
                        className="h-6 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors"
                        style={{
                          background: active ? 'var(--bg-active)' : 'transparent',
                          color: active ? 'var(--text)' : 'var(--text-muted)',
                        }}
                      >
                        <Icon size={11} />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {sshAuthMode === 'key' ? (
                <>
                  <input
                    className="w-full h-8 px-2.5 rounded-md border outline-none font-mono"
                    style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                    placeholder={
                      editingWorkspace && editingWorkspace.sshAuthMode !== 'password' && editingWorkspace.hasSshAuth
                        ? 'Saved SSH key path · enter new path to replace'
                        : 'SSH key file (optional) - e.g. C:\\Users\\you\\.ssh\\id_ed25519'
                    }
                    value={sshAuth}
                    onChange={(e) => setSshAuth(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    Leave the key file empty to use OpenSSH defaults / ssh-agent. The host key is trusted on first
                    use (OpenSSH rejects a changed key).
                    {!editingWorkspace &&
                      ' Saving immediately uploads and starts the Linux x64 agent over SSH.'}
                  </p>
                </>
              ) : (
                <>
                  <div className="relative">
                    <input
                      type={showSshPassword ? 'text' : 'password'}
                      className="w-full h-8 pl-2.5 pr-8 rounded-md border outline-none font-mono"
                      style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                      placeholder={
                        editingWorkspace && editingWorkspace.sshAuthMode === 'password' && editingWorkspace.hasSshAuth
                          ? 'Saved SSH password · leave blank to keep current'
                          : 'SSH Password'
                      }
                      value={sshAuth}
                      onChange={(e) => setSshAuth(e.target.value)}
                      autoComplete="new-password"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      onClick={() => setShowSshPassword((v) => !v)}
                      aria-label={showSshPassword ? 'Hide password' : 'Show password'}
                      title={showSshPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded flex items-center justify-center hover:bg-[var(--bg-hover)]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {showSshPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                  </div>
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    Password is encrypted locally with AES-256-GCM and supplied to OpenSSH via{' '}
                    <code className="font-mono">SSH_ASKPASS</code> (never passed in command-line arguments). The
                    host key is trusted on first use.
                    {!editingWorkspace &&
                      ' Saving immediately uploads and starts the Linux x64 agent over SSH.'}
                  </p>
                </>
              )}
            </>
          )}
          {transport === 'exe' && (
            <input
              type="password"
              className="w-full h-8 px-2 rounded border"
              placeholder={
                editingWorkspace
                  ? 'Agent bearer token · leave blank to keep existing'
                  : 'Agent bearer token · leave empty to generate'
              }
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="px-3 py-1 rounded-full border"
              style={{ borderColor: 'var(--border)' }}
              onClick={closeForm}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="px-3.5 py-1 rounded-full font-medium inline-flex items-center gap-1 disabled:opacity-50"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              {creating && <Loader2 size={11} className="animate-spin" />}
              {creating
                ? editingWorkspace
                  ? 'Saving…'
                  : 'Creating…'
                : editingWorkspace
                  ? 'Save Changes'
                  : transport === 'ssh'
                    ? 'Create & install agent'
                    : 'Save Remote'}
            </button>
          </div>
        </form>
      )}

      <div
        className="rounded-xl border divide-y"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        {workspaces.length === 0 ? (
          <div className="p-4 text-xs" style={{ color: 'var(--text-muted)' }}>
            No remote agents registered yet.
          </div>
        ) : (
          workspaces.map((w) => {
            const probe = probeMap[w.id];
            const caps = (probe?.ok ? probe.capabilities : w.agentCapabilities ?? {}) as Record<string, unknown>;
            const features = (caps.capabilities ?? caps) as Record<string, unknown>;
            const agentVersion =
              typeof caps.agentVersion === 'string'
                ? caps.agentVersion
                : typeof caps.version === 'string'
                  ? caps.version
                  : null;
            const latestVer = w.transport === 'ssh' ? latestVersions.linux : latestVersions.exe;
            const updateAvailable = Boolean(
              agentVersion && latestVer && compareVersions(agentVersion, latestVer) < 0,
            );
            const installing = install?.workspaceId === w.id && install.phase === 'running';
            return (
              <div key={w.id} className="p-3.5 flex items-center justify-between text-xs gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="font-medium flex items-center gap-2 flex-wrap">
                    <span>{w.name}</span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] uppercase"
                      style={{ background: 'var(--btn-sec-bg)' }}
                    >
                      {w.transport}
                    </span>
                    {w.transport === 'ssh' ? (
                      <>
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px] inline-flex items-center gap-1"
                          style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}
                        >
                          {w.sshAuthMode === 'password' ? <Lock size={9} /> : <KeyRound size={9} />}
                          {w.sshAuthMode === 'password' ? 'Password' : 'SSH Key'}
                        </span>
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px]"
                          style={
                            agentVersion
                              ? { background: 'var(--accent-soft)', color: 'var(--success)' }
                              : { background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }
                          }
                        >
                          {agentVersion ? `Linux x64 · Agent v${agentVersion}` : 'Linux x64 · Agent not installed'}
                        </span>
                      </>
                    ) : (
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px]"
                        style={
                          agentVersion
                            ? { background: 'var(--accent-soft)', color: 'var(--success)' }
                            : { background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }
                        }
                      >
                        {agentVersion ? `Client v${agentVersion}` : 'Client · click Test to read version'}
                      </span>
                    )}
                    {updateAvailable && latestVer && (
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                        style={{ background: 'rgba(245, 158, 11, 0.14)', color: '#f59e0b' }}
                      >
                        Update available: v{latestVer}
                      </span>
                    )}
                  </div>
                  <div className="font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                    {w.transport === 'exe'
                      ? w.baseUrl
                      : `${w.sshUsername || 'root'}@${w.sshHost}:${w.sshPort || 22}`}
                  </div>
                  {probe?.ok && (
                    <div className="flex flex-wrap gap-1 py-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {Object.entries({ terminal: 'Terminal', browser: 'Browser', batch: 'Patch & undo', lsp: 'TypeScript' }).map(([key, label]) => (
                        <span className="rounded px-1.5 py-0.5" style={{ background: 'var(--btn-sec-bg)' }} key={key}>
                          {label} {features[key] ? '✓' : features[key] === false ? 'unavailable' : 'unverified'}
                        </span>
                      ))}
                    </div>
                  )}
                  {probe && (
                    <div
                      className="font-mono text-[11px] flex items-center gap-1"
                      style={{ color: probe.ok ? 'var(--success)' : 'var(--error)' }}
                    >
                      {probe.ok ? <CheckCircle2 size={11} /> : <XCircle size={11} />}{' '}
                      {probe.ok
                        ? `Reachable (${probe.latencyMs}ms ${probe.banner || ''})${
                            probe.tlsFingerprint
                              ? ` · certificate pinned (${probe.tlsFingerprint.slice(0, 12)}…)`
                              : ''
                          }`
                        : probe.error}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                  {w.transport === 'ssh' ? (
                    <button
                      className="px-2.5 py-1 rounded-full border flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                      style={
                        updateAvailable
                          ? { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', borderColor: 'transparent' }
                          : { borderColor: 'var(--border)' }
                      }
                      disabled={installing}
                      title={
                        agentVersion
                          ? 'Reinstall / update the Linux agent over SSH'
                          : 'Upload, install and start the Linux agent over SSH'
                      }
                      onClick={() => void installLinuxAgent(w)}
                    >
                      {installing ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}
                      {installing ? 'Installing…' : updateAvailable ? `Update to v${latestVer}` : agentVersion ? 'Update agent' : 'Install agent'}
                    </button>
                  ) : (
                    <button
                      className="px-2.5 py-1 rounded-full border flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                      style={
                        updateAvailable
                          ? { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', borderColor: 'transparent' }
                          : { borderColor: 'var(--border)' }
                      }
                      disabled={installing || !latestVersions.exe}
                      title={
                        !latestVersions.exe
                          ? 'Build vcore-workspace.exe in Agent Setup first'
                          : updateAvailable
                            ? `Push v${latestVersions.exe} to ${w.name} (self-update)`
                            : `Reinstall v${latestVersions.exe} on ${w.name} (same version allowed)`
                      }
                      onClick={() => void pushExeUpdate(w, !updateAvailable)}
                    >
                      {installing ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}
                      {installing ? 'Updating…' : updateAvailable ? `Update to v${latestVersions.exe}` : 'Update client'}
                    </button>
                  )}
                  <button
                    className="px-2.5 py-1 rounded-full border flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border)' }}
                    onClick={() => handleTest(w.id)}
                  >
                    <RefreshCw size={11} /> Test
                  </button>
                  <button
                    className="px-2 py-1 border rounded-full"
                    onClick={() => {
                      setTarget(w.id);
                      setBrowsing(true);
                      setFolder('');
                      setError('');
                    }}
                  >
                    Open folder
                  </button>
                  {w.transport !== 'ssh' && (
                    <button
                      className="p-1.5 rounded hover:bg-[var(--bg-hover)]"
                      title="Regenerate Token"
                      onClick={async () => {
                        const res = await vcoreApi.regenerateRemoteToken(w.id);
                        setLastToken(res.plainToken);
                      }}
                    >
                      <KeyRound size={12} />
                    </button>
                  )}
                  <button
                    className="p-1.5 rounded hover:bg-[var(--bg-hover)]"
                    title="Edit workspace"
                    aria-label={`Edit ${w.name}`}
                    onClick={() => openEditForm(w)}
                  >
                    <Pencil size={12} />
                  </button>
                  <button
                    className="p-1.5 rounded hover:bg-[var(--bg-hover)]"
                    title="Delete"
                    onClick={() => setConfirmDelete(w)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {confirmDelete && (
        <ConfirmDialog
          variant="danger"
          title="Delete remote workspace?"
          message={
            <>
              Are you sure you want to remove{' '}
              <span className="font-semibold text-[var(--text)]">{confirmDelete.name}</span>?
            </>
          }
          confirmText="Delete"
          onNo={() => setConfirmDelete(null)}
          onYes={async () => {
            await vcoreApi.deleteRemoteWorkspace(confirmDelete.id);
            await onRefresh();
          }}
        />
      )}
    </div>
  );
}
