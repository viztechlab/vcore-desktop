import { useClock } from '../lib/use-clock';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Trash2, Users, X } from 'lucide-react';
import type { MessageDto } from '../lib/api';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { useDialogKeyboardNav } from './use-dialog-keyboard-nav';

const DELETE_EVERYONE_WINDOW_MS = 60 * 60 * 60 * 1000;

export interface DeleteMessagesDialogProps {
  messages: MessageDto[];
  isShared: boolean;
  currentUserId?: string | null;
  onConfirm: (scope: 'me' | 'everyone') => Promise<boolean> | boolean;
  onClose: () => void;
}

/**
 * WhatsApp-style message delete confirmation modal:
 * - In shared chats (DM & Team): offers "Delete for everyone" (when all selected
 *   messages are your own recent undeleted messages) and "Delete for me".
 * - In private chats (AI chat & My Space): confirms permanent removal.
 */
export function DeleteMessagesDialog({
  messages,
  isShared,
  currentUserId,
  onConfirm,
  onClose,
}: DeleteMessagesDialogProps) {
  const [busyScope, setBusyScope] = useState<'me' | 'everyone' | null>(null);
  const busy = busyScope !== null;
  const cancelRef = useRef<HTMLButtonElement>(null);
  const deleteMeRef = useRef<HTMLButtonElement>(null);
  const deleteEveryoneRef = useRef<HTMLButtonElement>(null);

  // Arrow keys move between the dialog actions, Enter/Space activate the
  // focused one. The last button (Cancel in shared chats, Delete in private
  // chats) is focused first, matching the shared hook default.
  useDialogKeyboardNav(
    isShared ? [deleteEveryoneRef, deleteMeRef, cancelRef] : [cancelRef, deleteMeRef],
    { active: true, initialFocusDelay: 120 },
  );

  const backdrop = useBackdropDismiss(() => {
    if (!busy) onClose();
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const now = useClock(isShared && messages.length > 0, 1000);
  const canDeleteForEveryone = useMemo(() => {
    if (!isShared || messages.length === 0) return false;
    return messages.every((m) => {
      if (m.senderType !== 'user') return false;
      if (m.metadataJson?.teamPeer === true) return false;
      if (m.deletedAt) return false;
      if (m.senderId && currentUserId && m.senderId !== currentUserId) return false;
      const ts = Date.parse(m.createdAt);
      if (Number.isNaN(ts) || now - ts > DELETE_EVERYONE_WINDOW_MS) return false;
      return true;
    });
  }, [currentUserId, isShared, messages, now]);

  const count = messages.length;
  const noun = count === 1 ? 'message' : `${count} messages`;

  async function run(scope: 'me' | 'everyone') {
    if (busy) return;
    setBusyScope(scope);
    try {
      const ok = await onConfirm(scope);
      if (ok) onClose();
    } finally {
      setBusyScope(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[1050] flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]"
      {...backdrop}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-messages-title"
        className="w-full max-w-[400px] rounded-2xl border p-5 shadow-2xl space-y-4 oc-surface-floating"
        style={{
          background: 'var(--bg-popover)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text)',
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <h3 id="delete-messages-title" className="text-[15px] font-semibold tracking-tight">
            Delete {noun}?
          </h3>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close"
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{ color: 'var(--text-muted)' }}
          >
            <X size={15} />
          </button>
        </div>

        <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
          {isShared
            ? canDeleteForEveryone
              ? count === 1
                ? 'Choose whether to delete this message for everyone in this conversation or only for yourself.'
                : `Choose whether to delete these ${count} messages for everyone in this conversation or only for yourself.`
              : count === 1
                ? 'This message will be removed from your view only. Other participants will still see it.'
                : `These ${count} messages will be removed from your view only. Delete for everyone is only available for your own recent messages.`
            : count === 1
              ? 'This message will be permanently removed from this conversation. This cannot be undone.'
              : `These ${count} messages will be permanently removed from this conversation. This cannot be undone.`}
        </p>

        {isShared ? (
          <div className="flex flex-col gap-2 pt-1">
            {canDeleteForEveryone && (
              <button
                ref={deleteEveryoneRef}
                type="button"
                disabled={busy}
                onClick={() => void run('everyone')}
                className="w-full h-9 px-3.5 rounded-xl text-[12.5px] font-semibold inline-flex items-center justify-center gap-2 transition-opacity hover:opacity-90 disabled:opacity-50"
                style={{ background: '#ef4444', color: '#ffffff' }}
              >
                {busyScope === 'everyone' ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Users size={14} />
                )}
                <span>Delete for everyone</span>
              </button>
            )}
            <button
              ref={deleteMeRef}
              type="button"
              disabled={busy}
              onClick={() => void run('me')}
              className="w-full h-9 px-3.5 rounded-xl border text-[12.5px] font-medium inline-flex items-center justify-center gap-2 hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-50"
              style={{
                borderColor: canDeleteForEveryone ? 'var(--border-strong)' : 'rgba(239, 68, 68, 0.5)',
                background: canDeleteForEveryone ? 'var(--bg)' : 'rgba(239, 68, 68, 0.12)',
                color: canDeleteForEveryone ? 'var(--text)' : '#ef4444',
              }}
            >
              {busyScope === 'me' ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Trash2 size={14} />
              )}
              <span>Delete for me</span>
            </button>
            <button
              ref={cancelRef}
              type="button"
              disabled={busy}
              onClick={onClose}
              className="w-full h-9 px-3.5 rounded-xl text-[12.5px] font-medium hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-40"
              style={{ color: 'var(--text-muted)' }}
            >
              Cancel
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              ref={cancelRef}
              type="button"
              disabled={busy}
              onClick={onClose}
              className="h-9 px-3.5 rounded-full text-[12.5px] font-medium hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-40"
              style={{ color: 'var(--text-muted)' }}
            >
              Cancel
            </button>
            <button
              ref={deleteMeRef}
              type="button"
              disabled={busy}
              onClick={() => void run('me')}
              className="h-9 px-4 rounded-full text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-opacity hover:opacity-90 disabled:opacity-50"
              style={{ background: '#ef4444', color: '#ffffff' }}
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={13} />}
              <span>Delete</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
