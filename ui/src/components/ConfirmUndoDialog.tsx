import { useEffect, useRef, useState } from 'react';
import { Check, CornerDownLeft, FileCode2, Loader2, X } from 'lucide-react';
import { vcoreApi } from '../lib/api';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { useCommittedRef } from '../lib/use-committed-ref';
import { useDialogKeyboardNav } from './use-dialog-keyboard-nav';

interface ConfirmUndoDialogProps {
  threadId?: string | null;
  messageId: string;
  onConfirm: (revertFiles: boolean) => Promise<void> | void;
  onClose: () => void;
}

/**
 * Antigravity-style Confirm Undo dialog:
 * - Previews whether code/file changes exist since the target message
 * - "Revert file changes" checkbox checked by default
 * - Cancel + Confirm (Enter) actions
 */
export function ConfirmUndoDialog({
  threadId,
  messageId,
  onConfirm,
  onClose,
}: ConfirmUndoDialogProps) {
  const [revertFiles, setRevertFiles] = useState(true);
  const [loading, setLoading] = useState(Boolean(threadId));
  const [changedFiles, setChangedFiles] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  // Arrow keys move between Cancel/Confirm; Enter/Space activates the focused
  // button. Enter still confirms when nothing has focus yet.
  useDialogKeyboardNav([cancelRef, confirmRef], { active: true, initialFocusDelay: 120 });

  const backdrop = useBackdropDismiss(() => {
    if (!busy) onClose();
  });

  const undoKey = `${threadId ?? ''}|${messageId}`;
  const [prevUndoKey, setPrevUndoKey] = useState(undoKey);
  if (prevUndoKey !== undoKey) {
    setPrevUndoKey(undoKey);
    setLoading(Boolean(threadId));
  }

  useEffect(() => {
    if (!threadId) return;
    let active = true;
    vcoreApi
      .previewUndo(threadId, messageId)
      .then((res) => {
        if (!active) return;
        setChangedFiles(Array.isArray(res?.changedFiles) ? res.changedFiles : []);
      })
      .catch(() => {
        if (active) setChangedFiles([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [threadId, messageId]);

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm(revertFiles);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const onCloseRef = useCommittedRef(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCloseRef]);

  const willRevertFiles = revertFiles && changedFiles.length > 0;

  return (
    <div
      className="fixed inset-0 z-[1050] flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]"
      {...backdrop}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-undo-title"
        className="w-full max-w-[440px] rounded-2xl border p-5 shadow-2xl space-y-4 oc-surface-floating"
        style={{
          background: 'var(--bg-popover)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text)',
        }}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <h3 id="confirm-undo-title" className="text-[15px] font-semibold tracking-tight">
            Confirm Undo
          </h3>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close"
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-40"
            style={{ color: 'var(--text-muted)' }}
          >
            <X size={15} />
          </button>
        </div>

        {/* Dynamic code-change summary */}
        <div className="space-y-2.5 text-[13px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          {loading ? (
            <div className="flex items-center gap-2 text-xs">
              <Loader2 size={13} className="animate-spin" />
              <span>Checking file changes…</span>
            </div>
          ) : willRevertFiles ? (
            <>
              <p>
                This undo action will revert code changes in{' '}
                <span className="font-medium" style={{ color: 'var(--text)' }}>
                  {changedFiles.length} {changedFiles.length === 1 ? 'file' : 'files'}
                </span>
                :
              </p>
              <div
                className="max-h-32 overflow-y-auto rounded-lg border px-2.5 py-2 space-y-1 font-mono text-[11px]"
                style={{
                  borderColor: 'var(--border)',
                  background: 'var(--bg-subtle)',
                  color: 'var(--text)',
                }}
              >
                {changedFiles.map((file) => (
                  <div key={file} className="flex items-center gap-1.5 truncate" title={file}>
                    <FileCode2 size={12} className="shrink-0" style={{ color: 'var(--text-dim)' }} />
                    <span className="truncate">{file}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p>This undo action will not make any code changes.</p>
          )}
        </div>

        {/* Revert file changes checkbox (checked by default, Antigravity style) */}
        <label className="inline-flex items-center gap-2.5 cursor-pointer select-none group">
          <span className="relative inline-flex items-center justify-center">
            <input
              type="checkbox"
              checked={revertFiles}
              disabled={busy}
              onChange={(e) => setRevertFiles(e.target.checked)}
              className="peer sr-only"
            />
            <span
              className="w-[17px] h-[17px] rounded-[4px] border flex items-center justify-center transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[#3b82f6]"
              style={
                revertFiles
                  ? {
                      background: '#3b82f6',
                      borderColor: '#3b82f6',
                      color: '#ffffff',
                    }
                  : {
                      background: 'var(--input-bg)',
                      borderColor: 'var(--border-hover)',
                      color: 'transparent',
                    }
              }
            >
              <Check size={12} strokeWidth={3} />
            </span>
          </span>
          <span className="text-[13px] font-medium" style={{ color: 'var(--text)' }}>
            Revert file changes
          </span>
        </label>

        {/* Actions */}
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            ref={cancelRef}
            type="button"
            disabled={busy}
            onClick={onClose}
            className="h-9 px-3.5 rounded-full text-[13px] font-medium hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-40"
            style={{ color: 'var(--text-muted)' }}
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            disabled={busy}
            onClick={() => void handleConfirm()}
            className="h-9 px-4 rounded-full text-[13px] font-semibold inline-flex items-center gap-1.5 transition-opacity hover:opacity-90 disabled:opacity-50"
            style={{
              background: '#3b82f6',
              color: '#ffffff',
            }}
          >
            {busy ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <>
                <span>Confirm</span>
                <CornerDownLeft size={13} strokeWidth={2.3} />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
