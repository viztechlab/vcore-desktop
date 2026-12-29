import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { Loader2 } from 'lucide-react';

interface Props {
  title: string;
  message: ReactNode;
  /** Awaited so the dialog keeps a spinner up while the action runs. */
  onYes: () => void | Promise<void>;
  onNo: () => void;
  variant?: 'primary' | 'danger';
  confirmText?: string;
  cancelText?: string;
}

/**
 * Yes/no confirmation (DPCORE `ConfirmDialog` parity). The confirm button
 * spins and both buttons are disabled while `onYes` is pending, then the
 * dialog closes through `onNo`.
 */
export function ConfirmDialog({
  title,
  message,
  onYes,
  onNo,
  variant = 'primary',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
}: Props) {
  const [busy, setBusy] = useState(false);
  const backdrop = useBackdropDismiss(() => { if (!busy) onNo(); });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onNo();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onNo]);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onYes();
    } catch {
      // The caller reports its own failure (status bar / toast).
    } finally {
      setBusy(false);
      onNo();
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.55)' }}
      {...backdrop}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-[26rem] rounded-xl border p-4 space-y-3 text-xs shadow-2xl"
        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
      >
        <div className="text-sm font-semibold">{title}</div>
        <div className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          {message}
        </div>
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onNo}
            className="h-7 px-3 rounded-lg border text-xs disabled:opacity-40"
            style={{ borderColor: 'var(--border)', background: 'transparent', color: 'var(--text)' }}
          >
            {cancelText}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run()}
            className="h-7 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
            style={
              variant === 'danger'
                ? { background: 'var(--error)', color: '#fff', border: 'none' }
                : { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', border: 'none' }
            }
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
            <span>{confirmText}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
