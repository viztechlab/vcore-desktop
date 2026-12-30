import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { AntigravityInstallState, vcoreApi } from '../lib/api';

interface AgyCliStatus {
  installed: boolean;
  path?: string | null;
  version?: string | null;
  installHint?: string | null;
}

interface AntigravityCliNoticeProps {
  /** Whether this notice should actively check / poll the CLI status. */
  active?: boolean;
  className?: string;
}

/**
 * Shared Antigravity CLI (`agy`) status banner + one-click installer.
 * Used by both the single-model backend editor (AiBackendsPanel) and the
 * bulk provider-group modal (ProviderGroupModal) so both surfaces offer the
 * same Download AGY CLI / Re-check affordance.
 */
export function AntigravityCliNotice({ active = true, className }: AntigravityCliNoticeProps) {
  const [agyStatus, setAgyStatus] = useState<AgyCliStatus | null>(null);
  const [agyChecking, setAgyChecking] = useState(false);
  const [agyInstall, setAgyInstall] = useState<AntigravityInstallState | null>(null);
  const [agyInstallStarting, setAgyInstallStarting] = useState(false);

  const checkAgyStatus = useCallback(async () => {
    setAgyChecking(true);
    try {
      const status = await vcoreApi.getAntigravityStatus();
      setAgyStatus(status);
      if (status.installed) {
        setAgyInstall(null);
      }
    } catch {
      setAgyStatus({
        installed: false,
        installHint: 'Could not check Antigravity CLI status. Make sure the local server is running.',
      });
    } finally {
      setAgyChecking(false);
    }
  }, []);

  const startAgyInstall = useCallback(async () => {
    setAgyInstallStarting(true);
    try {
      const state = await vcoreApi.startAntigravityInstall();
      setAgyInstall(state);
    } catch (e) {
      setAgyInstall({
        installing: false,
        stage: null,
        downloadedBytes: 0,
        totalBytes: null,
        error: e instanceof Error ? e.message : 'Failed to start the Antigravity CLI download.',
      });
    } finally {
      setAgyInstallStarting(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    const t = window.setTimeout(() => { void checkAgyStatus(); }, 0);
    return () => window.clearTimeout(t);
  }, [active, checkAgyStatus]);

  // Poll progress while the background download is running.
  useEffect(() => {
    if (!active || !agyInstall?.installing) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const state = await vcoreApi.getAntigravityInstallStatus();
        if (cancelled) return;
        setAgyInstall(state);
        if (!state.installing) {
          void checkAgyStatus();
        }
      } catch {
        /* keep polling; transient network error */
      }
    }, 700);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active, agyInstall?.installing, checkAgyStatus]);

  const installing = Boolean(agyInstall?.installing);
  const pct =
    agyInstall && agyInstall.totalBytes && agyInstall.totalBytes > 0
      ? Math.min(100, Math.round((agyInstall.downloadedBytes / agyInstall.totalBytes) * 100))
      : null;
  const downloadedMb = agyInstall ? (agyInstall.downloadedBytes / (1024 * 1024)).toFixed(1) : '0.0';
  const totalMb =
    agyInstall?.totalBytes && agyInstall.totalBytes > 0
      ? (agyInstall.totalBytes / (1024 * 1024)).toFixed(1)
      : null;

  return (
    <div
      className={
        className ??
        'rounded-xl border px-3 py-2.5 flex items-start justify-between gap-3 text-[12px]'
      }
      style={{
        background: agyStatus?.installed ? 'rgba(16, 185, 129, 0.08)' : 'rgba(245, 158, 11, 0.08)',
        borderColor: agyStatus?.installed ? 'rgba(16, 185, 129, 0.35)' : 'rgba(245, 158, 11, 0.35)',
      }}
    >
      <div className="space-y-0.5 min-w-0">
        <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--text)' }}>
          <span
            className="inline-block w-2 h-2 rounded-full shrink-0"
            style={{ background: agyStatus?.installed ? '#10b981' : '#f59e0b' }}
          />
          {agyChecking && !agyStatus
            ? 'Checking Antigravity CLI (agy)...'
            : agyStatus?.installed
              ? `Antigravity CLI detected${agyStatus.version ? ` (${agyStatus.version})` : ''}`
              : 'Antigravity CLI (agy) not found'}
        </div>
        {agyStatus?.installed && agyStatus.path && (
          <div className="text-[11px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
            {agyStatus.path}
          </div>
        )}
        {!agyStatus?.installed && (
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {agyStatus?.installHint ||
              'Install the official Antigravity CLI (agy), then run `agy` in your terminal to sign in with Google.'}
          </div>
        )}
        {installing && (
          <div className="pt-1 space-y-1">
            <div
              className="h-1.5 w-full max-w-[260px] overflow-hidden rounded-full"
              style={{ background: 'var(--bg-active)' }}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct ?? undefined}
            >
              <div
                className={
                  pct === null
                    ? 'h-full rounded-full animate-pulse'
                    : 'h-full rounded-full transition-[width] duration-150'
                }
                style={{
                  width: pct === null ? '38%' : `${pct}%`,
                  background: 'var(--btn-primary-bg)',
                }}
              />
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {agyInstall?.stage || 'Downloading Antigravity CLI...'}
              {pct !== null ? ` (${pct}%)` : ''}{' '}
              {totalMb ? ` ${downloadedMb} / ${totalMb} MB` : ` ${downloadedMb} MB`}
            </div>
          </div>
        )}
        {!installing && agyInstall?.error && (
          <div className="text-[11px]" style={{ color: 'var(--error)' }}>
            {agyInstall.error}
          </div>
        )}
        {!installing && !agyInstall?.error && agyInstall?.stage === 'installed' && (
          <div className="text-[11px]" style={{ color: 'var(--success)' }}>
            Antigravity CLI installed. Run `agy` in your terminal to sign in with Google.
          </div>
        )}
      </div>
      <div className="flex flex-col gap-1.5 shrink-0 items-end">
        {!installing && Boolean(agyStatus) && !agyStatus?.installed && (
          <button
            type="button"
            onClick={() => void startAgyInstall()}
            disabled={agyInstallStarting}
            className="h-7 px-2.5 rounded-lg border text-[11px] flex items-center gap-1 hover:opacity-90 disabled:opacity-50 font-medium"
            style={{
              background: 'var(--btn-primary-bg)',
              borderColor: 'var(--btn-primary-bg)',
              color: 'var(--btn-primary-fg)',
            }}
          >
            <Download size={11} />
            {agyInstallStarting ? 'Starting...' : 'Download AGY CLI'}
          </button>
        )}
        <button
          type="button"
          onClick={() => void checkAgyStatus()}
          disabled={agyChecking}
          className="h-7 px-2.5 rounded-lg border text-[11px] flex items-center gap-1 hover:opacity-90 disabled:opacity-50"
          style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
        >
          <RefreshCw size={11} className={agyChecking ? 'animate-spin' : ''} />
          Re-check
        </button>
      </div>
    </div>
  );
}
