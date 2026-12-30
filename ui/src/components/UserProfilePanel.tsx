import type { AvatarDto } from '../lib/api';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { Camera, Check, Loader2, Trash2 } from 'lucide-react';
import { UserDto, vcoreApi } from '../lib/api';
import { AvatarPicker } from './ui/AvatarPicker';
import { AvatarCropModal, readImageFileAsDataUrl } from './AvatarCropModal';

interface UserProfilePanelProps {
  serverOnline: boolean;
  user: UserDto | null;
  openStudio:()=>void;
  onUserUpdated: (updated: UserDto) => void;
}

/** Resize & center-crop an uploaded image to a crisp 256×256 data URL. */
export function resizeAvatarFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('error', () => reject(new Error('Could not read image file.')));
    reader.addEventListener('load', () => {
      const img = new Image();
      img.addEventListener('error', () => reject(new Error('Unsupported image format.')));
      img.addEventListener('load', () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas not available.'));
          return;
        }
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.88));
      });
      img.src = String(reader.result);
    });
    reader.readAsDataURL(file);
  });
}

export function UserProfilePanel({ serverOnline, user, onUserUpdated, openStudio }: UserProfilePanelProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [nickname, setNickname] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [bio, setBio] = useState('');
  const [presenceMessage, setPresenceMessage] = useState('');
  const [avatars, setAvatars] = useState<AvatarDto[]>([]);
  const [scene, setScene] = useState(user?.sceneAvatarId || '');
  useEffect(()=>{if(serverOnline)void vcoreApi.listAvatars().then(setAvatars).catch(()=>{});},[serverOnline]);
  useEffect(()=>setScene(user?.sceneAvatarId||''),[user?.id,user?.sceneAvatarId]);
  const [avatarUrl, setAvatarUrl] = useState<string>('');
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    setDisplayName(user.displayName || '');
    setNickname(user.nickname || '');
    setEmail(user.email || '');
    setPhone(user.phone || '');
    setBio(user.bio || '');
    setPresenceMessage(user.presenceMessage || '');
    setAvatarUrl(user.avatarUrl || '');
    setError(null);
    setSavedMsg(null);
  }, [user?.id, user?.displayName, user?.nickname, user?.email, user?.phone, user?.bio, user?.presenceMessage, user?.avatarUrl]);

  if (!user) {
    return (
      <div className="p-6 text-xs" style={{ color: 'var(--text-muted)' }}>
        No active user profile loaded yet. Connect to the local server to manage your profile.
      </div>
    );
  }

  const initial = (displayName || user.username || 'U').trim().charAt(0).toUpperCase();

  async function handleFilePick(file: File | undefined) {
    if (!file) return;
    setError(null);
    setSavedMsg(null);
    if (!file.type.startsWith('image/')) {
      setError('Please select an image file (PNG, JPG, WebP, etc.).');
      return;
    }
    try {
      const dataUrl = await readImageFileAsDataUrl(file);
      setCropSrc(dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process image.');
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!user || !serverOnline) return;
    setError(null);
    setSavedMsg(null);
    if (!displayName.trim()) {
      setError('Display name cannot be empty.');
      return;
    }
    setSaving(true);
    try {
      const updated = await vcoreApi.updateUser(user.id, {
        displayName: displayName.trim(),
        nickname: nickname.trim(),
        email: email.trim(),
        phone: phone.trim(),
        bio: bio.trim(),
        presenceMessage: presenceMessage.trim(),
        avatarUrl,
        sceneAvatarId:scene,
      });
      onUserUpdated(updated);
      setSavedMsg('Profile saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSave} className="max-w-2xl space-y-5 text-xs">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">User Profile</h2>
        <p style={{ color: 'var(--text-muted)' }}>
          Your photo, display name, and contact info shown in the sidebar and across workspaces.
        </p>
      </div>

      <div className="rounded-xl border border-[var(--border)] p-4 flex items-center justify-between gap-4 flex-wrap" style={{ background: 'var(--bg-subtle)' }}>
        <div className="flex-1 min-w-[220px] space-y-2">
          <div>
            <div className="font-medium">Scene avatar</div>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              Your character in Virtual Office. Your chat photo stays separate.
            </p>
          </div>
          <AvatarPicker
            value={scene}
            avatars={avatars}
            onChange={setScene}
            emptyLabel="Default character"
            emptySublabel="Use standard Virtual Office sprite"
            ariaLabel="Scene avatar"
            onOpenStudio={openStudio}
            className="max-w-sm"
          />
        </div>
        <button
          type="button"
          className="h-8 px-3 rounded-lg border text-xs font-medium hover:bg-[var(--bg-hover)] shrink-0"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)' }}
          onClick={openStudio}
        >
          Create or edit avatar
        </button>
      </div>
      {/* Avatar card */}
      <div
        className="flex items-center gap-4 p-4 rounded-xl border"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div className="relative group shrink-0">
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt={displayName || user.username}
              className="w-16 h-16 rounded-full object-cover border"
              style={{ borderColor: 'var(--border-strong)' }}
            />
          ) : (
            <div
              className="w-16 h-16 rounded-full flex items-center justify-center text-xl font-semibold border"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
            >
              {initial}
            </div>
          )}
          <button
            type="button"
            title="Change profile picture"
            onClick={() => fileRef.current?.click()}
            className="absolute inset-0 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
            style={{ background: 'rgba(0,0,0,0.55)', color: '#fff' }}
          >
            <Camera size={18} />
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              void handleFilePick(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>

        <div className="flex-1 min-w-0 space-y-1.5">
          <div className="font-medium text-sm truncate">{displayName || user.username}</div>
          <div className="text-[11px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
            @{user.username}{email ? ` · ${email}` : ''}
          </div>
          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="h-7 px-3 rounded-lg border text-xs inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
            >
              <Camera size={12} /> Upload Photo
            </button>
            {avatarUrl && (
              <button
                type="button"
                onClick={() => setAvatarUrl('')}
                className="h-7 px-2.5 rounded-lg border text-xs inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
              >
                <Trash2 size={12} /> Remove
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Form fields */}
      <div
        className="p-4 rounded-xl border space-y-3.5"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          <label className="space-y-1 block">
            <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
              Display Name *
            </span>
            <input
              className="w-full h-8 px-2.5 rounded-lg border outline-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Your full name"
              required
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
              Nickname
            </span>
            <input
              className="w-full h-8 px-2.5 rounded-lg border outline-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder="Short name"
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
              Email
            </span>
            <input
              type="email"
              className="w-full h-8 px-2.5 rounded-lg border outline-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
              Phone
            </span>
            <input
              className="w-full h-8 px-2.5 rounded-lg border outline-none"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+62..."
            />
          </label>
        </div>

        <label className="space-y-1 block">
          <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
            Status Message
          </span>
          <input
            className="w-full h-8 px-2.5 rounded-lg border outline-none"
            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
            value={presenceMessage}
            onChange={(e) => setPresenceMessage(e.target.value)}
            placeholder="e.g. Working on VCORE Desktop"
          />
        </label>

        <label className="space-y-1 block">
          <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
            Bio
          </span>
          <textarea
            rows={3}
            className="w-full px-2.5 py-2 rounded-lg border outline-none resize-none"
            style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            placeholder="A short note about yourself…"
          />
        </label>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={saving || !serverOnline}
          className="h-8 px-4 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
          style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
        >
          {saving ? <Loader2 size={13} className="animate-spin" /> : null}
          <span>{saving ? 'Saving…' : 'Save Profile'}</span>
        </button>
        {savedMsg && (
          <span className="inline-flex items-center gap-1 text-xs" style={{ color: 'var(--success)' }}>
            <Check size={13} /> {savedMsg}
          </span>
        )}
        {error && (
          <span className="text-xs" style={{ color: 'var(--error)' }}>
            {error}
          </span>
        )}
      </div>
      {cropSrc && (
        <AvatarCropModal
          imageSrc={cropSrc}
          title="Crop profile picture"
          shape="round"
          outputSize={256}
          onClose={() => setCropSrc(null)}
          onSave={(dataUrl) => {
            setAvatarUrl(dataUrl);
            setCropSrc(null);
          }}
        />
      )}
    </form>
  );
}
