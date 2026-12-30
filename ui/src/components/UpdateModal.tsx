import { useEffect } from 'react';
import { ArrowDownToLine, CheckCircle2, RefreshCw, X } from 'lucide-react';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import type { tauriBridge } from '../lib/tauri';

export type DesktopUpdateInfo = NonNullable<Awaited<ReturnType<typeof tauriBridge.checkForUpdates>>>;
export type DesktopUpdateProgress = NonNullable<Awaited<ReturnType<typeof tauriBridge.getUpdateProgress>>>;

interface UpdateModalProps {
  open: boolean;
  onClose: () => void;
  info: DesktopUpdateInfo | null;
  checking: boolean;
  installing: boolean;
  progress: DesktopUpdateProgress | null;
  error: string | null;
  onCheckAgain: () => void;
  onInstall: () => void;
}

export function UpdateModal({
  open,
  onClose,
  info,
  checking,
  installing,
  progress,
  error,
  onCheckAgain,
  onInstall,
}: UpdateModalProps) {
  const backdrop = useBackdropDismiss(() => {
    if (!installing) onClose();
  });

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !installing) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, installing, onClose]);

  if (!open) return null;

  const sizeMb = info?.asset?.size ? `${(info.asset.size / (1024 * 1024)).toFixed(1)} MB` : null;
  const activeProgress =
    progress && (progress.stage === 'downloading' || progress.stage === 'verifying' || progress.stage === 'applying');

  return (
    <div
      className="fixed inset-0 z-[1100] flex items-center justify-center p-4"
      style={{ background: 'rgba(0, 0, 0, 0.56)', backdropFilter: 'blur(3px)' }}
      {...backdrop}
    >
      <div
        className="w-full max-w-md rounded-xl border shadow-2xl overflow-hidden"
        style={{
          background: 'var(--bg-elevated)',
          borderColor: 'var(--border)',
          color: 'var(--text)',
        }}
      >
        <div
          className="px-4 py-3 border-b flex items-center justify-between gap-2"
          style={{ borderColor: 'var(--border-muted)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <ArrowDownToLine size={16} style={{ color: 'var(--accent)' }} />
            <span className="font-semibold text-sm truncate">Software Update</span>
            {info?.installMode && (
              <span
                className="px-1.5 py-0.5 rounded text-[10.5px] capitalize"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
              >
                {info.installMode}
              </span>
            )}
          </div>
          {!installing && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-md hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
              aria-label="Close"
            >
              <X size={15} />
            </button>
          )}
        </div>

        <div className="p-4 space-y-3 text-xs">
          {checking ? (
            <div className="flex items-center gap-2 py-3" style={{ color: 'var(--text-muted)' }}>
              <RefreshCw size={14} className="animate-spin" />
              <span>Checking GitHub Releases for updates...</span>
            </div>
          ) : error ? (
            <div
              className="rounded-lg border p-3"
              style={{
                borderColor: 'rgba(239, 68, 68, 0.35)',
                background: 'rgba(239, 68, 68, 0.08)',
                color: 'var(--text)',
              }}
            >
              <div className="font-medium text-red-400 mb-1">Update check failed</div>
              <div className="text-[11.5px] break-words" style={{ color: 'var(--text-muted)' }}>
                {error}
              </div>
            </div>
          ) : info?.updateAvailable ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold">
                    VCORE Cowork Desktop v{info.latestVersion}
                  </div>
                  <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    Current: v{info.currentVersion}
                    {sizeMb ? ` - ${sizeMb}` : ''}
                  </div>
                </div>
              </div>

              {info.notes && (
                <div
                  className="rounded-lg border p-3 whitespace-pre-wrap max-h-44 overflow-y-auto text-[11.5px] leading-relaxed"
                  style={{
                    background: 'var(--bg)',
                    borderColor: 'var(--border-muted)',
                    color: 'var(--text-muted)',
                  }}
                >
                  {info.notes}
                </div>
              )}

              {activeProgress && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-[11.5px] font-medium" style={{ color: 'var(--text)' }}>
                    <span className="flex items-center gap-1.5">
                      <RefreshCw size={12} className="animate-spin shrink-0" style={{ color: 'var(--btn-primary-bg)' }} />
                      {progress.message}
                    </span>
                    {progress.percent !== null && progress.percent !== undefined && (
                      <span className="font-mono tabular-nums">{progress.percent}%</span>
                    )}
                  </div>
                  <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
                    <div
                      className="h-full rounded-full transition-all duration-200"
                      style={{
                        width: `${Math.max(4, progress.percent ?? 100)}%`,
                        background: 'var(--btn-primary-bg)',
                      }}
                    />
                  </div>
                  <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    Keep this window open. The app will restart automatically when the update finishes.
                  </div>
                </div>
              )}
            </>
          ) : info ? (
            <div className="flex items-center gap-2.5 py-2">
              <CheckCircle2 size={18} className="text-emerald-400 shrink-0" />
              <div>
                <div className="font-medium text-sm">You are up to date</div>
                <div style={{ color: 'var(--text-muted)' }}>
                  VCORE Cowork Desktop v{info.currentVersion} ({info.installMode}) is the latest version.
                </div>
              </div>
            </div>
          ) : (
            <div style={{ color: 'var(--text-muted)' }}>
              Click Check Again to look for newer VCORE Cowork Desktop releases.
            </div>
          )}
        </div>

        <div
          className="px-4 py-3 border-t flex items-center justify-end gap-2 text-xs"
          style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
        >
          {!installing && (
            <button
              type="button"
              onClick={onCheckAgain}
              disabled={checking}
              className="px-3 py-1.5 rounded-lg border font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50"
              style={{ borderColor: 'var(--border)' }}
            >
              Check Again
            </button>
          )}
          {info?.updateAvailable ? (
            <button
              type="button"
              onClick={onInstall}
              disabled={installing || checking}
              className="px-3.5 py-1.5 rounded-lg font-medium flex items-center gap-1.5 disabled:opacity-60"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              <ArrowDownToLine size={13} />
              {installing ? 'Updating...' : `Download & Install v${info.latestVersion}`}
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg font-medium"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
