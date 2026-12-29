import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, X } from 'lucide-react';
import { call } from '../rooms/Entry';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { Combobox } from './ui/Combobox';
import { Switch } from './ui/Switch';

export interface RoomEditTarget {
  id: string;
  name: string;
  kind: string;
  via: string;
  access?: string;
  audio?: boolean;
  archived?: boolean;
  admin?: boolean;
  manage?: boolean;
}

const VISIBILITY_OPTIONS = [
  { value: 'INVITE_ONLY', label: 'Invite only' },
  { value: 'OPEN', label: 'Open' },
  { value: 'PASSWORD', label: 'Password' },
];

/**
 * The "Edit room" dialog shared by the Rooms list actions: same fields and
 * save sequence as the Rooms page (rename, access/password, audio). General is
 * shared, so it only exposes the audio toggle.
 */
export function RoomEditDialog({
  room,
  onClose,
  onSaved,
}: {
  room: RoomEditTarget;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [name, setName] = useState(room.name);
  const [access, setAccess] = useState(room.access || 'INVITE_ONLY');
  const [password, setPassword] = useState('');
  const [audio, setAudio] = useState(Boolean(room.audio));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canEditName = Boolean(room.manage && room.kind !== 'GENERAL' && room.kind !== 'TEAM');
  const canEditAccess = Boolean(room.admin && room.kind !== 'GENERAL' && room.kind !== 'TEAM');
  const canEditAudio = Boolean(room.manage && room.kind !== 'TEAM');
  const backdrop = useBackdropDismiss(() => {
    if (!busy) onClose();
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  async function save() {
    if (busy) return;
    const cleanName = name.trim();
    if (canEditName && !cleanName) {
      setError('Room name is required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (canEditName && cleanName && cleanName !== room.name) {
        await call('rename', { via: room.via, room: room.id, name: cleanName });
      }
      if (canEditAccess && room.kind !== 'TEAM' && (access !== (room.access || 'INVITE_ONLY') || password.trim())) {
        await call('access', { via: room.via, room: room.id, access, password });
      }
      if (canEditAudio && Boolean(room.audio) !== audio) {
        await call('audio', { via: room.via, room: room.id, enabled: audio });
      }
      window.dispatchEvent(new Event('vcore-rooms-changed'));
      onSaved?.();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)' }}
      {...backdrop}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Edit ${room.name}`}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-[26rem] rounded-xl border p-4 space-y-3 text-xs shadow-2xl"
        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-semibold">Edit room</div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="w-6 h-6 flex items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {room.kind === 'GENERAL' ? (
          <p className="leading-relaxed text-[var(--text-muted)]">
            General is the shared office for everyone. It can be hidden or have audio disabled, but it
            cannot be deleted.
          </p>
        ) : (
          <>
            <div className="space-y-1">
              <label className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                Room name
              </label>
              <input
                autoFocus
                value={name}
                disabled={!canEditName || busy}
                placeholder="Room name"
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void save();
                  }
                }}
                className="w-full h-8 px-2.5 rounded-lg border outline-none disabled:opacity-60"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
              />
            </div>
            {room.admin && (
              <div className="space-y-1">
                <label className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                  Access
                </label>
                <Combobox
                  className="w-full"
                  size="sm"
                  value={access}
                  options={VISIBILITY_OPTIONS}
                  onChange={setAccess}
                  disabled={!canEditAccess || busy}
                  title="Who can join"
                />
                {access === 'PASSWORD' && canEditAccess && (
                  <input
                    type="password"
                    value={password}
                    disabled={busy}
                    placeholder="New password · 4 characters minimum"
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg border outline-none disabled:opacity-60"
                    style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
                  />
                )}
              </div>
            )}
          </>
        )}

        <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2" style={{ borderColor: 'var(--border)' }}>
          <span className="text-[12px]">Enable voice, music and screen sharing</span>
          <Switch
            checked={audio}
            onCheckedChange={setAudio}
            disabled={!canEditAudio || busy}
            ariaLabel="Room audio"
          />
        </div>

        {error && (
          <div role="alert" className="text-[11px] leading-relaxed" style={{ color: 'var(--error)' }}>
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="h-7 px-3 rounded-lg border text-xs disabled:opacity-40 cursor-pointer"
            style={{ borderColor: 'var(--border)', background: 'transparent', color: 'var(--text)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void save()}
            className="h-7 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', border: 'none' }}
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
            <span>{busy ? 'Saving…' : 'Save changes'}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
