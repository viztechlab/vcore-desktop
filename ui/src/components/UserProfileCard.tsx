import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AtSign, Mail, Phone, Shield, X } from 'lucide-react';
import type { UserDto } from '../lib/api';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';

const PRESENCE_LABEL: Record<string, string> = {
  online: 'Online',
  idle: 'Idle',
  dnd: 'Do not disturb',
  offline: 'Offline',
};

const PRESENCE_DOT: Record<string, string> = {
  online: '#22c55e',
  idle: '#f59e0b',
  dnd: '#ef4444',
  offline: '#6b7280',
};

export interface UserProfileCardProps {
  user: UserDto;
  onClose: () => void;
}

/**
 * Discord-style member profile modal showing bio, email, phone, role, and presence.
 */
export function UserProfileCard({ user, onClose }: UserProfileCardProps) {
  const backdrop = useBackdropDismiss(onClose);
  const name = user.displayName || user.username || 'User';
  const initial = name.trim().charAt(0).toUpperCase();
  const statusKey = user.presenceStatus && PRESENCE_LABEL[user.presenceStatus] ? user.presenceStatus : 'online';
  const statusLabel = PRESENCE_LABEL[statusKey];
  const statusDot = PRESENCE_DOT[statusKey];
  const customStatus = user.presenceMessage?.trim() ?? '';
  const email = user.email?.trim() ?? '';
  const phone = user.phone?.trim() ?? '';
  const nickname = user.nickname?.trim() ?? '';
  const aboutMe = user.bio?.trim() ?? '';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      data-user-profile-card
      className="fixed inset-0 z-[1050] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.58)', backdropFilter: 'blur(2px)' }}
      {...backdrop}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${name}'s profile`}
        onClick={(e) => e.stopPropagation()}
        className="w-[390px] max-w-full overflow-hidden rounded-2xl border shadow-2xl"
        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
      >
        <div
          className="h-16 border-b"
          style={{
            background: 'linear-gradient(135deg, var(--bg-elevated) 0%, var(--bg-subtle) 100%)',
            borderColor: 'var(--border)',
          }}
        />
        <div className="-mt-10 px-5 pb-5">
          <div className="flex items-end gap-3">
            <div className="relative shrink-0">
              {user.avatarUrl ? (
                <img
                  src={user.avatarUrl}
                  alt={name}
                  className="w-20 h-20 rounded-full object-cover"
                  style={{ border: '4px solid var(--bg-popover)' }}
                />
              ) : (
                <div
                  className="w-20 h-20 rounded-full flex items-center justify-center text-2xl font-semibold"
                  style={{
                    background: 'var(--bg-elevated)',
                    border: '4px solid var(--bg-popover)',
                    color: 'var(--text)',
                  }}
                >
                  {initial}
                </div>
              )}
              <span
                className="w-4 h-4 rounded-full absolute bottom-1 right-1"
                style={{ background: statusDot, border: '3px solid var(--bg-popover)' }}
                title={statusLabel}
              />
            </div>

            {customStatus ? (
              <div
                className="mb-1 min-w-0 flex-1 rounded-xl border px-3 py-1.5 text-[12px] leading-snug"
                style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border)', color: 'var(--text)' }}
              >
                {customStatus}
              </div>
            ) : (
              <span
                title={statusLabel}
                className="mb-1.5 ml-auto shrink-0 inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10px] font-semibold"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: statusDot }} />
                {statusLabel}
              </span>
            )}
          </div>

          <div className="mt-2.5 flex w-full min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[16px] font-semibold">
              {name}
            </span>
            {customStatus && (
              <span
                title={statusLabel}
                className="shrink-0 inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10px] font-semibold"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: statusDot }} />
                {statusLabel}
              </span>
            )}
          </div>

          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]" style={{ color: 'var(--text-muted)' }}>
            {user.username && (
              <span className="inline-flex items-center gap-1 font-mono">
                <AtSign className="h-3 w-3 shrink-0 opacity-70" />
                {user.username}
              </span>
            )}
            {nickname && nickname.toLowerCase() !== name.toLowerCase() && (
              <span style={{ color: 'var(--text-dim)' }}>({nickname})</span>
            )}
          </div>

          <div className="mt-3.5 w-full border-t pt-3 space-y-1.5" style={{ borderColor: 'var(--border)' }}>
            <div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              About me
            </div>
            <p className="whitespace-pre-line text-left text-[12px] leading-relaxed" style={{ color: aboutMe ? 'var(--text)' : 'var(--text-dim)' }}>
              {aboutMe || 'No bio yet.'}
            </p>
          </div>

          <div className="mt-3.5 w-full border-t pt-3 space-y-2 text-[12px]" style={{ borderColor: 'var(--border)' }}>
            <div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              Details
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <Mail className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-dim)' }} />
              <span className="truncate" style={{ color: email ? 'var(--text)' : 'var(--text-dim)' }} title={email || undefined}>
                {email || 'No email set'}
              </span>
            </div>
            {phone && (
              <div className="flex items-center gap-2 min-w-0">
                <Phone className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-dim)' }} />
                <span className="truncate" style={{ color: 'var(--text)' }} title={phone}>
                  {phone}
                </span>
              </div>
            )}
            <div className="flex items-center gap-2 min-w-0">
              <Shield className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-dim)' }} />
              <span style={{ color: 'var(--text-muted)' }}>
                {user.isAdmin ? 'Administrator' : 'Member'}
              </span>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t flex w-full justify-end" style={{ borderColor: 'var(--border)' }}>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex items-center gap-1.5 rounded-lg border bg-transparent px-3.5 py-1.5 text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
            >
              <X className="h-3.5 w-3.5" />
              Close
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
