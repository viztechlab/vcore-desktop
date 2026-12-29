import { Lock, Server } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { ModeStatus, UserDto, vcoreApi } from '../lib/api';

interface LoginOverlayProps {
  modeStatus: ModeStatus;
  onAuthenticated: (user: UserDto) => void;
  onSwitchLocal: () => Promise<void>;
}

export function LoginOverlay({ modeStatus, onAuthenticated, onSwitchLocal }: LoginOverlayProps) {
  const needsSetup = modeStatus.mode === 'host' && !modeStatus.hostInitialized;
  const [username, setUsername] = useState('admin');
  const [displayName, setDisplayName] = useState('Host Admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = needsSetup
        ? await vcoreApi.hostSetup({ username, displayName, password, port: modeStatus.port })
        : await vcoreApi.login({ username, password });
      if (res.accessToken) localStorage.setItem('vcore.accessToken', res.accessToken);
      if (res.refreshToken) localStorage.setItem('vcore.refreshToken', res.refreshToken);
      onAuthenticated(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    }
  }

  return (
    <div className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 z-50">
      <form
        className="w-full max-w-sm rounded-2xl border p-6 space-y-4 text-xs"
        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)' }}
        onSubmit={handleSubmit}
      >
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-full flex items-center justify-center" style={{ background: 'var(--btn-sec-bg)' }}>
            {needsSetup ? <Server size={15} /> : <Lock size={15} />}
          </div>
          <div>
            <div className="text-sm font-semibold">
              {needsSetup ? 'Initialize HOST Admin' : `Sign in to ${modeStatus.mode.toUpperCase()} Workspace`}
            </div>
            <div style={{ color: 'var(--text-muted)' }}>
              {needsSetup ? 'Create the primary admin before LAN users join.' : 'JWT + rotating refresh token session'}
            </div>
          </div>
        </div>

        <input className="w-full h-9 px-3 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        {needsSetup && (
          <input className="w-full h-9 px-3 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Display Name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
        )}
        <input type="password" className="w-full h-9 px-3 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Password (min 4 chars)" value={password} onChange={(e) => setPassword(e.target.value)} required />

        {error && <div style={{ color: 'var(--error)' }}>{error}</div>}

        <div className="flex items-center justify-between pt-1">
          <button type="button" className="px-3 py-1.5 rounded-full border" style={{ borderColor: 'var(--border)' }} onClick={onSwitchLocal}>
            Use LOCAL Mode
          </button>
          <button type="submit" className="px-4 py-1.5 rounded-full font-medium" style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}>
            {needsSetup ? 'Create Admin' : 'Sign In'}
          </button>
        </div>
      </form>
    </div>
  );
}
