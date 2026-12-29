import { useEffect, useState } from 'react';
import { CheckCircle2, Download, Loader2, X, XCircle } from 'lucide-react';
import {
  getDownloadJobs,
  requestCancelDownload,
  dismissDownloadJob,
  subscribeDownloadCenter,
  type DownloadJob,
} from '../lib/download-center';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function statusLine(job: DownloadJob): string {
  const percent =
    job.total > 0 ? Math.min(100, Math.round((job.received / job.total) * 100)) : 0;
  if (job.status === 'preparing') return 'Preparing…';
  if (job.status === 'done') return 'Download complete';
  if (job.status === 'cancelled') return 'Cancelled';
  if (job.status === 'error') return job.error || 'Download failed';
  const prefix = job.status === 'saving' ? 'Saving' : 'Downloading';
  const size =
    job.total > 0
      ? `${percent}% · ${formatBytes(job.received)} / ${formatBytes(job.total)}`
      : `${formatBytes(job.received)} downloaded`;
  const speed =
    job.speedBps > 0 ? ` · ${formatBytes(job.speedBps)}/s` : '';
  return `${prefix} ${size}${speed}`;
}

function activePercent(job: DownloadJob): number | null {
  if (job.total <= 0) return null;
  return Math.min(100, Math.max(0, (job.received / job.total) * 100));
}

/**
 * Native-style download progress stack. Rendered inside ToastHost's fixed
 * bottom-right container so it shares the app-wide notification position.
 */
export function DownloadCenter() {
  const [jobs, setJobs] = useState<DownloadJob[]>(() => getDownloadJobs());

  useEffect(() => {
    setJobs(getDownloadJobs());
    return subscribeDownloadCenter(() => setJobs(getDownloadJobs()));
  }, []);

  const visible = [...jobs].reverse().slice(0, 4);
  if (!visible.length) return null;

  return (
    <>
      {visible.map((job) => {
        const active =
          job.status === 'preparing' || job.status === 'downloading' || job.status === 'saving';
        const pct = activePercent(job);
        const done = job.status === 'done';
        const failed = job.status === 'error';
        const cancelled = job.status === 'cancelled';
        return (
          <div
            key={job.id}
            className="vcore-download-card pointer-events-auto w-[340px] max-w-[calc(100vw-2rem)] rounded-xl border px-3 py-2.5 shadow-xl"
            style={{
              background: 'var(--bg-popover)',
              borderColor: 'var(--border-strong)',
              boxShadow: 'var(--oc-elevation-floating)',
            }}
            role="status"
            aria-live="polite"
          >
            <div className="flex items-start gap-2.5">
              <span className="shrink-0 mt-0.5" style={{ color: done ? 'var(--success)' : failed ? 'var(--error)' : 'var(--brand-text)' }}>
                {active ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : done ? (
                  <CheckCircle2 size={15} />
                ) : failed ? (
                  <XCircle size={15} />
                ) : (
                  <Download size={15} style={{ color: 'var(--text-muted)' }} />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div
                  className="text-[12px] font-semibold leading-4 truncate"
                  style={{ color: 'var(--text)' }}
                  title={job.name}
                >
                  {job.name}
                </div>
                {job.dir && (
                  <div
                    className="text-[10px] leading-4 truncate font-mono"
                    style={{ color: 'var(--text-dim)' }}
                    title={job.dir}
                  >
                    {job.dir}
                  </div>
                )}
                <div
                  className="text-[11px] leading-[1.4] mt-0.5 break-words"
                  style={{ color: failed ? 'var(--error)' : done ? 'var(--success)' : 'var(--text-muted)' }}
                >
                  {statusLine(job)}
                </div>
                {active && (
                  <div
                    className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full"
                    style={{ background: 'var(--bg-active)' }}
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct === null ? undefined : Math.round(pct)}
                  >
                    <div
                      className={pct === null ? 'h-full rounded-full animate-pulse' : 'h-full rounded-full transition-[width] duration-150'}
                      style={{
                        width: pct === null ? '38%' : `${pct}%`,
                        background: 'var(--btn-primary-bg)',
                      }}
                    />
                  </div>
                )}
              </div>
              <div className="shrink-0 flex items-center gap-1">
                {active && job.canCancel && (
                  <button
                    type="button"
                    className="text-[10px] px-1.5 py-0.5 rounded border hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                    onClick={() => requestCancelDownload(job.id)}
                  >
                    Cancel
                  </button>
                )}
                {!active && (
                  <button
                    type="button"
                    className="p-1 rounded hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--text-muted)' }}
                    aria-label={cancelled ? 'Dismiss cancelled download' : 'Dismiss download'}
                    onClick={() => dismissDownloadJob(job.id)}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}
