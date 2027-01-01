import { useState } from 'react';
import type { RemoteWorkspaceDto } from '../lib/api';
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

export interface RemoteMode {
  name: string;
  openTerminal: () => void;
}
export function RemoteAgyMode({
  remote,
  local,
  running,
  save,
}: {
  remote: RemoteMode;
  local: boolean;
  running: boolean;
  save: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer font-medium">
        Antigravity · {local ? 'Local + Remote MCP' : 'Remote Native'}
      </summary>
      <Combobox
        size="sm"
        className="w-full"
        value={local ? 'mcp' : 'native'}
        disabled={busy || running}
        options={[
          { value: 'native', label: 'Remote Native', sublabel: 'Run AGY on ' + remote.name },
          { value: 'mcp', label: 'Local + Remote MCP', sublabel: 'Use the local AGY account' },
        ]}
        onChange={async (value) => {
          setBusy(true);
          setError('');
          try {
            await save({ agyLocalMcp: value === 'mcp' });
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      <p className="text-[var(--text-muted)]">
        {local
          ? 'AGY runs on this device. It uses a temporary MCP server for remote files, Git and commands. Sign in locally.'
          : 'Install and sign in on ' + remote.name + ' under Terminal > Antigravity setup.'}
      </p>
      {!local && (
        <button
          type="button"
          className="rounded-md border border-[var(--border-muted)] px-2 py-1 hover:bg-[var(--bg-hover)]"
          onClick={remote.openTerminal}
        >
          Open remote terminal
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
