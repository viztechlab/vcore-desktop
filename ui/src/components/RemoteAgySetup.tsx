import { useState } from 'react';
import type { RemoteWorkspaceDto } from '../lib/api';
import { cliAgentShortName } from '../lib/providerCatalog';
import { Combobox } from './ui/Combobox';

export type SetupAction = 'check' | 'install' | 'login';

// Only send fixed commands to a fresh terminal on the selected host.
export function setupCommand(transport: string, action: SetupAction): string {
  if (transport === 'ssh') {
    const install =
      action === 'install'
        ? 'if ! command -v agy >/dev/null; then curl -fsSL https://antigravity.google/cli/install.sh | bash || exit 1; fi; '
        : '';
    const operation =
      action === 'login' ? 'agy login --no-browser && agy login --status' : 'agy --version && agy login --status';
    return (
      'bash -c \'set -o pipefail; cd "$HOME" || exit 1; export PATH="$PATH:$HOME/.local/bin:$HOME/.agy/bin"; ' +
      install +
      operation +
      "'"
    );
  }
  if (transport !== 'exe') throw new Error('Choose a direct remote workspace.');
  const install =
    action === 'install'
      ? 'if (!(Test-Path -LiteralPath $exe) -and !(Get-Command agy.exe -CommandType Application -ErrorAction SilentlyContinue)) { Invoke-RestMethod https://antigravity.google/cli/install.ps1 | Invoke-Expression }; '
      : '';
  const operation =
    action === 'login'
      ? '& $exe login --no-browser; if ($LASTEXITCODE -eq 0) { & $exe login --status }'
      : '& $exe --version; if ($LASTEXITCODE -eq 0) { & $exe login --status }';
  return (
    "& { $ErrorActionPreference='Stop'; Set-Location -LiteralPath $HOME; $exe=Join-Path $env:LOCALAPPDATA 'agy\\bin\\agy.exe'; " +
    install +
    'if (!(Test-Path -LiteralPath $exe)) { $exe=(Get-Command agy.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source }; ' +
    operation +
    ' }'
  );
}

export function RemoteAgySetup({
  host,
  start,
  online,
}: {
  host: RemoteWorkspaceDto;
  start: (action: SetupAction) => void;
  online: boolean;
}) {
  return (
    <details className="border-b border-[var(--border-muted)] px-2 py-1.5 text-xs">
      <summary className="cursor-pointer truncate">Antigravity setup · {host.name}</summary>
      <p className="my-2 text-[var(--text-muted)]">
        Each action opens a new terminal on {host.name}. Install uses Google's installer if AGY is missing. For
        login, open the link and paste the authorization code only in that terminal.
      </p>
      <div className="flex flex-wrap gap-1">
        {(['check', 'install', 'login'] as const).map((action, i) => (
          <button
            key={action}
            type="button"
            className="rounded border border-[var(--border-muted)] px-2 py-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
            disabled={!online}
            onClick={() => start(action)}
          >
            {['Check status', 'Install AGY', 'Sign in'][i]}
          </button>
        ))}
      </div>
    </details>
  );
}

export interface CliWorkspace {
  groupMode?: string | null;
  name: string;
  openTerminal?: () => void;
}

export function CliMode({
  providerType = 'antigravity',
  workspace,
  settings,
  running,
  save,
}: {
  providerType?: string;
  workspace: CliWorkspace;
  settings: Record<string, unknown>;
  running: boolean;
  save: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isAgy = !providerType || providerType === 'antigravity';
  const title = isAgy ? 'Antigravity' : cliAgentShortName(providerType);
  const short = isAgy ? 'AGY' : cliAgentShortName(providerType);
  const remote = !!workspace.openTerminal;
  const mode = settings.cliMode ?? 'native';
  const options = [
    { value: 'native', label: 'Native', sublabel: `Run ${short} on ${workspace.name}` },
    { value: 'mcp', label: 'VCORE MCP', badge: 'Recommended', sublabel: `Local ${short} with VCORE workspace tools` },
    { value: 'hybrid', label: 'Hybrid', sublabel: 'Native actions may bypass VCORE approvals' },
  ];
  const group = options.find((option) => option.value === workspace.groupMode) ?? options[1];
  const selected = mode === 'group' ? group : (options.find((option) => option.value === mode) ?? options[0]);
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer font-medium">{title} · {selected.label}</summary>
      <Combobox
        size="sm"
        className="w-full"
        ariaLabel={`${title} execution mode`}
        value={mode === 'group' ? 'group' : selected.value}
        disabled={busy || running}
        options={[{ value: 'group', label: 'Group default', sublabel: group.label }, ...options]}
        onChange={async (value) => {
          setBusy(true);
          setError('');
          try {
            await save({ cliMode: value });
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      <p className="text-[var(--text-muted)]">
        {selected.value === 'native'
          ? remote
            ? isAgy
              ? 'Install and sign in on ' + workspace.name + ' under Terminal > Antigravity setup.'
              : `Native remote execution is only available for Antigravity. Choose VCORE MCP or Hybrid to use ${short} on ${workspace.name}.`
            : `${short} runs in the local project with its own tools and permissions.`
          : selected.value === 'mcp'
            ? remote
              ? `${short} runs locally and receives tool results from ${workspace.name}.`
              : `${short} uses local VCORE tools. Sign in on this device.`
            : remote
              ? `Sign in locally. ${short} can use native web and planning tools. Project files, Git and commands use MCP on ${workspace.name}.`
              : `Sign in locally. ${short} can use its own tools alongside VCORE tools in the local project.`}
      </p>
      {selected.value === 'hybrid' && (
        <p className="text-amber-500">
          Native actions can run outside VCORE permissions and budgets. Read-only runs use MCP mode.
        </p>
      )}
      {isAgy && remote && selected.value === 'native' && (
        <button
          type="button"
          className="rounded-md border border-[var(--border-muted)] px-2 py-1 hover:bg-[var(--bg-hover)]"
          onClick={workspace.openTerminal}
        >
          Open remote terminal
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
