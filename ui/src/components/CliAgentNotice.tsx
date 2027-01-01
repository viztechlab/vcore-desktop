import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { CliAgentStatusDto, vcoreApi } from '../lib/api';
import { cliAgentShortName } from '../lib/providerCatalog';

interface CliAgentNoticeProps {
  providerType: string;
  active?: boolean;
  className?: string;
}

/**
 * Shared status banner for built-in CLI coding agent providers (Claude Code,
 * Codex CLI, GitHub Copilot CLI, Gemini CLI, OpenCode ACP, Cursor CLI, Kiro
 * CLI, Qwen Code, Cline CLI). Checks local binary availability and version.
 */
export function CliAgentNotice({ providerType, active = true, className }: CliAgentNoticeProps) {
  const [status, setStatus] = useState<CliAgentStatusDto | null>(null);
  const [checking, setChecking] = useState(false);

  const checkStatus = useCallback(async () => {
    setChecking(true);
    try {
      const res = await vcoreApi.getCliAgentStatus(providerType);
      setStatus(res);
    } catch {
      setStatus({
        providerType,
        displayName: cliAgentShortName(providerType),
        binaryName: providerType,
        installed: false,
        installHint: 'Could not check CLI status. Make sure the local server is running.',
        supportsAcp: false,
        supportsNative: true,
        supportsMcp: true,
        supportsHybrid: true,
      });
    } finally {
      setChecking(false);
    }
  }, [providerType]);

  useEffect(() => {
    if (!active) return;
    const t = window.setTimeout(() => {
      void checkStatus();
    }, 0);
    return () => window.clearTimeout(t);
  }, [active, checkStatus]);

  const label = status?.displayName || cliAgentShortName(providerType);

  return (
    <div
      className={
        className ??
        'rounded-xl border px-3 py-2.5 flex items-start justify-between gap-3 text-[12px]'
      }
      style={{
        background: status?.installed ? 'rgba(16, 185, 129, 0.08)' : 'rgba(245, 158, 11, 0.08)',
        borderColor: status?.installed ? 'rgba(16, 185, 129, 0.35)' : 'rgba(245, 158, 11, 0.35)',
      }}
    >
      <div className="space-y-0.5 min-w-0">
        <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--text)' }}>
          <span
            className="inline-block w-2 h-2 rounded-full shrink-0"
            style={{ background: status?.installed ? '#10b981' : '#f59e0b' }}
          />
          {checking && !status
            ? `Checking ${label} CLI...`
            : status?.installed
              ? `${label} detected${status.version ? ` (${status.version})` : ''}`
              : `${label} (${status?.binaryName ?? providerType}) not found`}
        </div>
        {status?.installed && status.path && (
          <div className="text-[11px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
            {status.path}
          </div>
        )}
        {!status?.installed && (
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {status?.installHint || `Install the official ${label} CLI and sign in locally.`}
          </div>
        )}
        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          Supports Native, VCORE MCP, and Hybrid modes{status?.supportsAcp ? ' (ACP)' : ''}.
        </div>
      </div>

      <button
        type="button"
        onClick={() => void checkStatus()}
        disabled={checking}
        className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
        style={{ borderColor: 'var(--border-muted)', color: 'var(--text)' }}
      >
        <RefreshCw className={`h-3 w-3 ${checking ? 'animate-spin' : ''}`} />
        Re-check
      </button>
    </div>
  );
}
