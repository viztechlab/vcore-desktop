import { useCallback, useEffect, useState } from 'react';
import { useCommittedRef } from '../lib/use-committed-ref';
import {
  AlertTriangle,
  Check,
  ExternalLink,
  GitBranch,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  Plus,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react';
import {
  GitBindingState,
  GitBindingTransport,
  GitCredentialInfo,
  GitMachineLoginState,
  GitOAuthStatus,
  GitStatus,
  vcoreApi,
} from '../lib/api';
import { isTauriDesktop, nativeBrowser } from '../lib/tauri';
import { toast } from '../lib/toast';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';

type Tab = 'connect' | 'clone' | 'credentials';

const PROVIDERS: Array<{ key: string; label: string; defaultUrl: string; tokenHint: string }> = [
  { key: 'github', label: 'GitHub', defaultUrl: 'https://github.com', tokenHint: 'ghp_… / github_pat_… (classic or fine-grained PAT)' },
  { key: 'gitlab', label: 'GitLab', defaultUrl: 'https://gitlab.com', tokenHint: 'glpat-… (GitLab personal access token)' },
  { key: 'bitbucket', label: 'Bitbucket', defaultUrl: 'https://bitbucket.org', tokenHint: 'Bitbucket access token' },
];

function providerMeta(key: string | null | undefined) {
  const k = (key || '').toLowerCase();
  return PROVIDERS.find((p) => p.key === k) || PROVIDERS[0];
}

function providerLabel(key: string | null | undefined): string {
  return providerMeta(key).label;
}

function guessProvider(url: string): string {
  const u = (url || '').toLowerCase();
  if (u.includes('gitlab')) return 'gitlab';
  if (u.includes('bitbucket')) return 'bitbucket';
  return 'github';
}

function normalizeRepoUrl(value: string): string {
  const v = value.trim();
  if (!v) return v;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return v;
  if (/^[\w.-]+@[\w.-]+:/.test(v)) return v;
  return `https://${v}`;
}

function hostOf(serverUrl: string, provider: string): string {
  let raw = (serverUrl || '').trim().toLowerCase();
  raw = raw.replace(/^https?:\/\//, '').replace(/^ssh:\/\//, '');
  raw = raw.split('/')[0];
  if (raw.includes('@')) raw = raw.split('@').pop() || raw;
  if (raw.includes(':') && !raw.includes('[')) raw = raw.split(':')[0];
  return raw || providerMeta(provider).defaultUrl.replace(/^https?:\/\//, '');
}

function openExternalUrl(url: string): void {
  if (!url) return;
  if (isTauriDesktop()) {
    void nativeBrowser.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function GitRemoteModal({
  open,
  threadId,
  initialTab = 'connect',
  status,
  onClose,
  onChanged,
}: {
  open: boolean;
  threadId: string | null;
  initialTab?: Tab;
  status: GitStatus | null;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const backdrop = useBackdropDismiss(onClose);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [binding, setBinding] = useState<GitBindingState | null>(null);
  const [login, setLogin] = useState<GitMachineLoginState | null>(null);
  const [credential, setCredential] = useState<GitCredentialInfo | null>(null);
  const [oauth, setOauth] = useState<GitOAuthStatus | null>(null);
  const [device, setDevice] = useState<{
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    expiresIn: number;
    interval: number;
  } | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [sshKey, setSshKey] = useState('');
  const [loginToken, setLoginToken] = useState('');
  const [remoteUrl, setRemoteUrl] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [provider, setProvider] = useState('github');
  const [serverUrl, setServerUrl] = useState('https://github.com');
  const [accountToken, setAccountToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [defaultOwner, setDefaultOwner] = useState('');
  const [defaultRepo, setDefaultRepo] = useState('');

  const load = useCallback(async () => {
    if (!threadId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await vcoreApi.scGitBinding(threadId);
      setBinding(res);
      if (res.sshKeyPath) setSshKey(res.sshKeyPath);
      try {
        setLogin(await vcoreApi.scGitLoginState(threadId));
      } catch {
        setLogin(null);
      }
      try {
        const cred = await vcoreApi.getGitCredential();
        setCredential(cred);
        if (cred) {
          const p = cred.provider === 'gitlab' || cred.provider === 'bitbucket' ? cred.provider : 'github';
          setProvider(p);
          setServerUrl(`https://${cred.host || hostOf(providerMeta(p).defaultUrl, p)}`);
          setDefaultOwner(cred.defaultOwner || '');
          setDefaultRepo(cred.defaultRepo || '');
        }
      } catch {
        setCredential(null);
      }
      try {
        setOauth(await vcoreApi.gitOauthStatus());
      } catch {
        setOauth(null);
      }
    } catch (e) {
      setBinding(null);
      setError(e instanceof Error ? e.message : 'Could not read this repository’s git setup.');
    } finally {
      setLoading(false);
    }
  }, [threadId]);

  const modalOpenKey = `${open ? 1 : 0}|${initialTab}`;
  const [prevModalOpenKey, setPrevModalOpenKey] = useState('');
  if (prevModalOpenKey !== modalOpenKey) {
    setPrevModalOpenKey(modalOpenKey);
    if (open) {
      setTab(initialTab);
      setRemoteUrl(status?.remoteUrl || '');
      setRepoUrl('');
      setLoginToken('');
      setAccountToken('');
      setShowToken(false);
      setError(null);
      setDevice(null);
      setOauthBusy(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(t);
  }, [open, initialTab, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const onChangedRef = useCommittedRef(onChanged);
  // Poll the GitHub device flow until the user approves the code at
  // github.com/login/device. The device code stays in this component only;
  // the server is stateless between polls.
  useEffect(() => {
    if (!open || !device) return;
    let cancelled = false;
    let timer: number | null = null;
    const deadline = Date.now() + device.expiresIn * 1000;
    const wait = Math.max(5, device.interval) * 1000;
    const step = async () => {
      if (cancelled) return;
      if (Date.now() > deadline) {
        setDevice(null);
        toast.error('The GitHub code expired. Start again.');
        return;
      }
      try {
        const res = await vcoreApi.gitOauthPoll(device.deviceCode);
        if (cancelled) return;
        if (res.status === 'done') {
          setDevice(null);
          toast.success(res.login ? `Connected as @${res.login}.` : 'GitHub connected.');
          await load();
          onChangedRef.current?.();
          return;
        }
        if (res.status && res.status !== 'pending' && res.status !== 'slow_down') {
          setDevice(null);
          toast.error(res.error ?? 'GitHub authorization failed.');
          return;
        }
      } catch {
        // A failed poll is transient - keep waiting until the code expires.
      }
      if (!cancelled) timer = window.setTimeout(() => void step(), wait);
    };
    void step();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [open, device, load, onChangedRef]);

  if (!open) return null;

  const transport: GitBindingTransport = binding?.transport ?? 'system';
  const remoteHost = (binding?.remote?.host || '').trim().toLowerCase();
  const connectedHost = (credential?.host || '').trim().toLowerCase();
  const bindingProvider = remoteHost
    ? connectedHost === remoteHost
      ? (credential?.provider || guessProvider(remoteHost))
      : guessProvider(remoteHost)
    : (credential?.provider || provider);
  const bindingProviderName = providerLabel(bindingProvider);
  const accountHost = remoteHost || connectedHost || hostOf(providerMeta(provider).defaultUrl, provider);
  const accountMatches = Boolean(credential?.hasToken && connectedHost === accountHost);
  const repoLabel = binding?.remote?.host
    ? `${binding.remote.host}/${binding.remote.path ?? ''}`
    : (binding?.remoteUrl || 'no remote');
  const meta = providerMeta(provider);
  const hasSavedAccount = Boolean(credential?.hasToken);

  const refreshAll = async () => {
    await load();
    onChanged?.();
  };

  const applyBinding = async (next: GitBindingTransport) => {
    if (!threadId || busy) return;
    setBusy(next);
    try {
      const res = await vcoreApi.scApplyGitBinding(threadId, {
        transport: next,
        sshKeyPath: next === 'ssh-key' ? sshKey.trim() : undefined,
      });
      setBinding(res);
      setError(null);
      toast.success(
        next === 'system'
          ? 'This repository uses the machine’s own git credentials again.'
          : next === 'ssh-key'
            ? 'Bound to that SSH key - git commands will use it.'
            : `Bound. Shell git now uses the workspace’s ${bindingProviderName} account.`,
      );
      onChanged?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not change the repository binding.');
    } finally {
      setBusy(null);
    }
  };

  const removeBinding = async () => {
    if (!threadId || busy) return;
    setBusy('remove');
    try {
      const res = await vcoreApi.scRemoveGitBinding(threadId);
      setBinding(res);
      setError(null);
      toast.success('Binding removed - this repository uses the machine’s own git credentials again.');
      onChanged?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not remove the repository binding.');
    } finally {
      setBusy(null);
    }
  };

  const saveAccount = async () => {
    if (busy) return;
    if (!hasSavedAccount && !accountToken.trim()) {
      toast.error('Enter a personal access token.');
      return;
    }
    setBusy('account');
    try {
      const saved = await vcoreApi.saveGitCredential({
        provider,
        host: hostOf(serverUrl, provider),
        token: accountToken.trim(),
        defaultOwner: defaultOwner.trim(),
        defaultRepo: defaultRepo.trim(),
      });
      setCredential(saved);
      setAccountToken('');
      toast.success(
        saved.username ? `Connected ${providerLabel(saved.provider)} as @${saved.username}.` : `${providerLabel(saved.provider)} account saved.`,
      );
      await refreshAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : `Could not save the ${providerLabel(provider)} account.`);
    } finally {
      setBusy(null);
    }
  };

  const disconnectAccount = async () => {
    if (busy) return;
    setBusy('account-delete');
    try {
      await vcoreApi.deleteGitCredential();
      setCredential(null);
      setAccountToken('');
      setDevice(null);
      setOauth((prev) => (prev ? { ...prev, connected: false, login: null, error: null } : prev));
      toast.success('Git account disconnected.');
      await refreshAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not disconnect the git account.');
    } finally {
      setBusy(null);
    }
  };

  const startOauth = async () => {
    if (oauthBusy) return;
    setOauthBusy(true);
    try {
      const res = await vcoreApi.gitOauthStart();
      if (!res.deviceCode) {
        const message = res.error ?? 'Could not start GitHub authorization.';
        toast.error(message);
        setOauth((prev) => (prev ? { ...prev, error: message } : prev));
        return;
      }
      setOauth((prev) => (prev ? { ...prev, error: null } : prev));
      setDevice({
        deviceCode: String(res.deviceCode),
        userCode: String(res.userCode ?? ''),
        verificationUri: String(res.verificationUri ?? 'https://github.com/login/device'),
        expiresIn: Number(res.expiresIn) || 900,
        interval: Math.max(5, Number(res.interval) || 5),
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not start GitHub authorization.');
    } finally {
      setOauthBusy(false);
    }
  };

  const doConnect = async () => {
    if (!threadId || busy) return;
    const url = normalizeRepoUrl(remoteUrl);
    if (!url) {
      toast.error('Enter a repository URL.');
      return;
    }
    setBusy('connect');
    try {
      await vcoreApi.scRemoteSet(threadId, url, 'origin');
      setRemoteUrl(url);
      toast.success(status?.remoteUrl ? 'Remote updated.' : 'Remote connected.');
      await refreshAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not connect the remote.');
    } finally {
      setBusy(null);
    }
  };

  const doDisconnectRemote = async () => {
    if (!threadId || busy) return;
    setBusy('disconnect');
    try {
      await vcoreApi.scRemoteRemove(threadId, 'origin');
      setRemoteUrl('');
      toast.success('Remote disconnected.');
      await refreshAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not disconnect the remote.');
    } finally {
      setBusy(null);
    }
  };

  const doClone = async () => {
    if (!threadId || busy) return;
    const url = normalizeRepoUrl(repoUrl);
    if (!url) {
      toast.error('Enter a repository URL.');
      return;
    }
    setBusy('clone');
    try {
      await vcoreApi.scClone(threadId, url);
      toast.success('Repository cloned.');
      onChanged?.();
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not clone the repository.');
    } finally {
      setBusy(null);
    }
  };

  const machineLogin = async (source: 'account' | 'token') => {
    if (!threadId || busy) return;
    if (source === 'token' && !loginToken.trim()) return;
    setBusy(source === 'account' ? 'login-account' : 'login-token');
    try {
      const res = await vcoreApi.scGitLogin(
        threadId,
        source === 'account' ? { from: 'account' } : { token: loginToken.trim() },
      );
      setLogin(res);
      if (source === 'token') setLoginToken('');
      toast.success(`Signed in on this machine${res.host ? ` for ${res.host}` : ''} - terminal git uses it now.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not sign in on this machine.');
    } finally {
      setBusy(null);
    }
  };

  const machineLogout = async () => {
    if (!threadId || busy) return;
    setBusy('logout');
    try {
      const res = await vcoreApi.scGitLogout(threadId, login?.host);
      setLogin(res);
      toast.success('Signed out on this machine - the stored credential was removed.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not sign out on this machine.');
    } finally {
      setBusy(null);
    }
  };

  const onRepoUrlChange = (value: string) => {
    if (tab === 'connect') {
      const normalized = normalizeRepoUrl(value);
      if (normalized) {
        const guessed = guessProvider(normalized);
        if (guessed !== provider) {
          setProvider(guessed);
          setServerUrl(providerMeta(guessed).defaultUrl);
        }
      }
      setRemoteUrl(value);
    } else {
      const normalized = normalizeRepoUrl(value);
      if (normalized) {
        const guessed = guessProvider(normalized);
        if (guessed !== provider) {
          setProvider(guessed);
          setServerUrl(providerMeta(guessed).defaultUrl);
        }
      }
      setRepoUrl(value);
    }
  };

  const renderGitHubOAuthCard = () => {
    if (!oauth || provider !== 'github' || hostOf(serverUrl, provider) !== 'github.com') return null;
    if (!oauth.configured) {
      return (
        <div className="rounded-lg border border-dashed p-2.5" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Globe size={13} style={{ color: 'var(--text-muted)' }} />
              <span className="text-[12px] font-medium">GitHub account</span>
            </div>
            <span className="text-[10.5px] font-medium" style={{ color: 'var(--text-muted)' }}>Not configured</span>
          </div>
          <p className="mt-1 text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
            "Connect with GitHub" is switched off because <code className="rounded px-1 font-mono text-[10px]" style={{ background: 'var(--bg-elevated)' }}>GITHUB_OAUTH_CLIENT_ID</code> is empty. A personal access token below works the same way, private repositories included.
          </p>
        </div>
      );
    }
    return (
      <div className="rounded-lg border p-2.5 space-y-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Globe size={13} style={{ color: 'var(--text-muted)' }} />
            <span className="text-[12px] font-medium">GitHub account</span>
          </div>
          <span className="flex items-center gap-1 text-[10.5px] font-medium" style={{ color: oauth.connected ? '#40B0A6' : 'var(--text-muted)' }}>
            {oauth.connected ? (
              <>
                <Check size={11} />
                {oauth.login ? `@${oauth.login}` : 'Connected'}
              </>
            ) : 'Not connected'}
          </span>
        </div>
        {oauth.connected ? (
          <div className="flex items-start justify-between gap-2">
            <p className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
              Git commands run with this account. The token is stored encrypted for you alone and is never written into the remote URL.
            </p>
            <button
              type="button"
              onClick={() => void disconnectAccount()}
              disabled={busy !== null || oauthBusy}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-[11px] font-medium disabled:opacity-40 shrink-0"
              style={{ borderColor: 'rgba(248, 113, 113, 0.3)', color: 'var(--error)' }}
            >
              {busy === 'account-delete' ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}
              Disconnect
            </button>
          </div>
        ) : device ? (
          <div className="space-y-1.5">
            <p className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
              Open{' '}
              <button
                type="button"
                onClick={() => openExternalUrl(device.verificationUri)}
                className="inline-flex items-center gap-1 underline"
                style={{ color: 'var(--accent)' }}
              >
                {device.verificationUri.replace(/^https?:\/\//, '')}
                <ExternalLink size={11} />
              </button>{' '}
              and enter this code:
            </p>
            <div className="flex items-center gap-2">
              <span
                className="px-2.5 py-1 rounded-md border font-mono text-[15px] tracking-[0.18em] select-all"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-elevated)', color: 'var(--text)' }}
              >
                {device.userCode}
              </span>
              <Loader2 size={13} className="animate-spin" style={{ color: 'var(--text-muted)' }} />
              <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>Waiting for approval...</span>
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => setDevice(null)}
                className="text-[11px] hover:underline"
                style={{ color: 'var(--text-muted)' }}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div>
            <button
              type="button"
              onClick={() => void startOauth()}
              disabled={oauthBusy || busy !== null}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-medium disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              {oauthBusy ? <Loader2 size={13} className="animate-spin" /> : <Globe size={13} />}
              Connect with GitHub
            </button>
            <p className="mt-1.5 text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
              Opens github.com/login/device. No password is stored, and the token belongs to your account - never to this server.
            </p>
            {oauth.error && <p className="mt-1.5 text-[10.5px]" style={{ color: 'var(--error)' }}>{oauth.error}</p>}
          </div>
        )}
      </div>
    );
  };

  const renderAccountCard = () => (
    <div className="rounded-lg border p-2.5 space-y-2" style={{ borderColor: 'var(--border)' }}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Lock size={13} style={{ color: 'var(--text-muted)' }} />
          <span className="text-[12px] font-medium">Personal access token</span>
        </div>
        <span className="text-[10.5px] font-medium" style={{ color: hasSavedAccount ? '#40B0A6' : 'var(--text-muted)' }}>
          {hasSavedAccount
            ? `Saved${credential?.username ? ` · @${credential.username}` : ''}`
            : 'Not set'}
        </span>
      </div>
      {hasSavedAccount && (
        <p className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
          {providerLabel(credential?.provider)} account{credential?.username ? ` @${credential.username}` : ''} on {credential?.host}. One token slot per user - saving a different provider or server replaces it.
        </p>
      )}
      {oauth?.connected && (
        <p className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
          "Saved" above is the GitHub account token - a token and an account share one slot per user, so saving one here replaces the other.
        </p>
      )}
      <div className="grid grid-cols-3 gap-1.5">
        {PROVIDERS.map((p) => {
          const active = provider === p.key;
          return (
            <button
              key={p.key}
              type="button"
              onClick={() => {
                setProvider(p.key);
                setServerUrl(p.defaultUrl);
              }}
              className="px-2 py-1.5 rounded-md text-[11.5px] font-medium border transition-colors"
              style={
                active
                  ? { borderColor: 'var(--brand-border)', background: 'var(--brand-soft)', color: 'var(--text)' }
                  : { borderColor: 'var(--border)', color: 'var(--text-muted)' }
              }
            >
              {p.label}
            </button>
          );
        })}
      </div>
      <label className="block">
        <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>Server URL (self-hosted optional)</span>
        <input
          value={serverUrl}
          onChange={(e) => setServerUrl(e.target.value)}
          placeholder={meta.defaultUrl}
          spellCheck={false}
          className="mt-0.5 w-full h-8 px-2.5 rounded-md border text-[11.5px] outline-none"
        />
      </label>
      <label className="block">
        <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
          Personal access token ({hasSavedAccount ? 'leave blank to keep existing' : 'required'})
        </span>
        <div className="relative mt-0.5">
          <input
            type={showToken ? 'text' : 'password'}
            value={accountToken}
            onChange={(e) => setAccountToken(e.target.value)}
            placeholder={meta.tokenHint}
            spellCheck={false}
            autoComplete="off"
            className="w-full h-8 px-2.5 pr-8 rounded-md border text-[11.5px] font-mono outline-none"
          />
          <button
            type="button"
            onClick={() => setShowToken((v) => !v)}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
            title={showToken ? 'Hide token' : 'Show token'}
          >
            <Lock size={12} />
          </button>
        </div>
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>Default owner</span>
          <input
            value={defaultOwner}
            onChange={(e) => setDefaultOwner(e.target.value)}
            placeholder="octocat"
            className="mt-0.5 w-full h-8 px-2.5 rounded-md border text-[11.5px] outline-none"
          />
        </label>
        <label className="block">
          <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>Default repo</span>
          <input
            value={defaultRepo}
            onChange={(e) => setDefaultRepo(e.target.value)}
            placeholder="my-repo"
            className="mt-0.5 w-full h-8 px-2.5 rounded-md border text-[11.5px] outline-none"
          />
        </label>
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => void saveAccount()}
          disabled={busy !== null || (!hasSavedAccount && !accountToken.trim())}
          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md border text-[11px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
          style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
        >
          {busy === 'account' ? <Loader2 size={12} className="animate-spin" /> : <Lock size={12} />}
          {hasSavedAccount ? 'Update Token / Defaults' : 'Save Token'}
        </button>
        {hasSavedAccount && (
          <button
            type="button"
            onClick={() => void disconnectAccount()}
            disabled={busy !== null}
            className="px-2.5 py-1.5 rounded-md border text-[11px] font-medium disabled:opacity-40"
            style={{ borderColor: 'rgba(248, 113, 113, 0.3)', color: 'var(--error)' }}
          >
            {busy === 'account-delete' ? <Loader2 size={12} className="animate-spin" /> : 'Disconnect'}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      {...backdrop}
    >
      <div
        className="w-full max-w-[600px] max-h-[88vh] rounded-2xl border flex flex-col overflow-hidden oc-surface-floating"
        style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-popover)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 pt-4 pb-3 border-b" style={{ borderColor: 'var(--border-muted)' }}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold">Git Remote &amp; Credentials</div>
              <p className="text-[11px] leading-snug mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Connect or clone a repository and choose which credentials git uses
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded hover:bg-[var(--bg-hover)] shrink-0"
              style={{ color: 'var(--text-muted)' }}
              aria-label="Close"
            >
              <X size={15} />
            </button>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-1 p-1 rounded-lg border text-[11.5px]" style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}>
            {([
              ['connect', 'Connect'],
              ['clone', 'Clone'],
              ['credentials', 'Shell Credentials'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className="px-2 py-1.5 rounded-md font-medium transition-colors"
                style={
                  tab === id
                    ? { background: 'var(--brand-soft)', color: 'var(--text)', boxShadow: 'inset 0 0 0 1px var(--brand-border)' }
                    : { color: 'var(--text-muted)' }
                }
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
          {error && !loading && (
            <div className="flex items-start gap-2 rounded-lg border p-2.5" style={{ borderColor: 'rgba(245, 158, 11, 0.45)', background: 'rgba(245, 158, 11, 0.06)' }}>
              <AlertTriangle size={14} className="shrink-0 text-amber-500 mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="text-[11.5px] font-medium">Could not read this repository</div>
                <p className="text-[11px] leading-snug mt-0.5 break-words" style={{ color: 'var(--text-muted)' }}>{error}</p>
              </div>
            </div>
          )}
          {loading && !binding && (
            <div className="flex items-center gap-2 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
              <Loader2 size={13} className="animate-spin" /> Reading repository state…
            </div>
          )}

          {!error && binding && (tab === 'connect' || tab === 'clone') && (
            <>
              <div className="flex items-center gap-1.5 text-[11px] leading-snug rounded-lg border p-2.5" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                {tab === 'clone' ? <Globe size={13} className="shrink-0" /> : <Plus size={13} className="shrink-0" />}
                <span>
                  {tab === 'clone'
                    ? 'Clones the remote repo into this empty workspace. VCORE’s own folders are preserved; a workspace with existing files must use Connect instead.'
                    : 'Attaches this folder’s repository to a remote without downloading anything. Use Clone when you want the remote history/files here; use Connect to publish files that already exist (commit, then push).'}
                </span>
              </div>
              {renderGitHubOAuthCard()}
              {renderAccountCard()}
              <div className="rounded-lg border p-2.5 space-y-2" style={{ borderColor: 'var(--border)' }}>
                <label className="block">
                  <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    Repository URL ({tab === 'clone' ? 'to clone' : 'to connect'})
                  </span>
                  <div className="relative mt-0.5">
                    <GitBranch size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--text-muted)' }} />
                    <input
                      value={tab === 'clone' ? repoUrl : remoteUrl}
                      onChange={(e) => onRepoUrlChange(e.target.value)}
                      onBlur={(e) => {
                        const normalized = normalizeRepoUrl(e.target.value);
                        if (normalized !== e.target.value) onRepoUrlChange(normalized);
                      }}
                      placeholder="https://github.com/owner/repo.git"
                      spellCheck={false}
                      className="w-full h-9 pl-8 pr-2.5 rounded-md border text-[12px] outline-none"
                    />
                  </div>
                </label>
                {tab === 'connect' ? (
                  <>
                    {status?.remoteUrl && (
                      <p className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                        Connected remote: <span className="font-mono">{status.remoteUrl}</span>
                      </p>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      {status?.remoteUrl ? (
                        <button
                          type="button"
                          onClick={() => void doDisconnectRemote()}
                          disabled={busy !== null}
                          className="px-2.5 py-1.5 rounded-md border text-[11px] font-medium disabled:opacity-40"
                          style={{ borderColor: 'rgba(248, 113, 113, 0.35)', color: 'var(--error)' }}
                        >
                          {busy === 'disconnect' ? <Loader2 size={12} className="animate-spin" /> : 'Remove Remote'}
                        </button>
                      ) : (
                        <span />
                      )}
                      <button
                        type="button"
                        onClick={() => void doConnect()}
                        disabled={busy !== null || !remoteUrl.trim()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11.5px] font-medium disabled:opacity-40"
                        style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                      >
                        {busy === 'connect' ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
                        {busy === 'connect' ? 'Connecting…' : status?.remoteUrl ? 'Update Remote' : 'Connect Remote'}
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => void doClone()}
                    disabled={busy !== null || !repoUrl.trim()}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md text-[11.5px] font-medium disabled:opacity-40"
                    style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                  >
                    {busy === 'clone' ? <Loader2 size={12} className="animate-spin" /> : <Globe size={12} />}
                    {busy === 'clone' ? 'Cloning…' : 'Clone Repository'}
                  </button>
                )}
              </div>
              <p className="text-[10.5px] leading-snug" style={{ color: 'var(--text-dim)' }}>
                Source Control uses the saved {providerLabel(provider)} account automatically for HTTPS push/pull when its host matches the remote; otherwise the machine’s own credentials are used.
              </p>
            </>
          )}

          {!error && binding && tab === 'credentials' && (
            <>
              <div className="flex items-center gap-2.5 rounded-lg border p-2.5" style={{ borderColor: 'var(--border)' }}>
                <Terminal size={15} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
                <div className="min-w-0 flex-1">
                  <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>Repository on this machine</div>
                  <div className="text-[12px] font-medium truncate" title={binding.remoteUrl ?? undefined}>{repoLabel}</div>
                </div>
                <button
                  type="button"
                  onClick={() => void load()}
                  disabled={loading}
                  title="Re-read the binding and reload the credential"
                  className="flex items-center gap-1 px-2 py-1 rounded-md border text-[10.5px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40 shrink-0"
                  style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                >
                  {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                  Refresh
                </button>
              </div>

              {!binding.initialized ? (
                <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  This folder is not a git repository yet. Clone or initialize a repository first, then bind shell credentials.
                </p>
              ) : (
                <>
                  <div className="space-y-1.5">
                    {([
                      {
                        value: 'system' as GitBindingTransport,
                        label: 'This machine’s own git credentials',
                        hint: 'Git Credential Manager, ~/.git-credentials or an SSH key already set up on this computer. Nothing from VCORE is used.',
                        disabled: false,
                      },
                      {
                        value: 'https-token' as GitBindingTransport,
                        label: `The workspace’s ${bindingProviderName} account`,
                        hint: accountMatches
                          ? `Your ${bindingProviderName} account (@${credential?.username || 'connected'}) for ${accountHost}. The same token VCORE stores, so a shell push behaves like Source Control.`
                          : `Connect a ${bindingProviderName} account for ${accountHost} first - use the Connect tab.`,
                        disabled: !accountMatches,
                      },
                      {
                        value: 'ssh-key' as GitBindingTransport,
                        label: 'An SSH key on this machine',
                        hint: 'Only for a repository whose origin is git@host:owner/repo. The key must already exist here - VCORE stores no key material.',
                        disabled: !sshKey.trim(),
                      },
                    ]).map((opt) => {
                      const active = transport === opt.value;
                      const disabled = busy !== null || opt.disabled;
                      return (
                        <div
                          key={opt.value}
                          className="rounded-lg border p-2.5"
                          style={{
                            borderColor: active ? 'var(--brand-border)' : 'var(--border)',
                            background: active ? 'var(--brand-soft)' : 'transparent',
                          }}
                        >
                          <div className="flex items-start gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="text-[12px] font-medium">{opt.label}</span>
                                {active && <Check size={13} className="shrink-0" style={{ color: 'var(--text)' }} />}
                              </div>
                              <p className="text-[10.5px] leading-snug mt-0.5" style={{ color: 'var(--text-muted)' }}>{opt.hint}</p>
                            </div>
                            {!active && (
                              <button
                                type="button"
                                disabled={disabled}
                                onClick={() => void applyBinding(opt.value)}
                                className="px-2.5 py-1 rounded-md border text-[10.5px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40 shrink-0"
                                style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                              >
                                {busy === opt.value ? <Loader2 size={12} className="animate-spin" /> : 'Use'}
                              </button>
                            )}
                          </div>
                          {opt.value === 'ssh-key' && (
                            <input
                              value={sshKey}
                              onChange={(e) => setSshKey(e.target.value)}
                              placeholder="~/.ssh/id_ed25519"
                              spellCheck={false}
                              className="mt-2 w-full h-8 px-2 rounded-md border text-[11.5px] font-mono outline-none"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {transport === 'https-token' && (
                    <p className="text-[10.5px] leading-snug" style={{ color: binding.credentialLoaded ? '#40B0A6' : '#f59e0b' }}>
                      {binding.credentialLoaded
                        ? 'Credential loaded in memory while VCORE runs. Restarting the app means pressing Refresh once.'
                        : 'The binding is written, but no credential is loaded right now. Press Refresh (or reconnect the account).'}
                    </p>
                  )}
                  {binding.helperAvailable === false && (
                    <p className="text-[10.5px] leading-snug text-amber-500">
                      The credential helper is unavailable
                      {binding.helperError ? ` (${binding.helperError})` : ''} - fix that before binding an account.
                    </p>
                  )}

                  <div className="flex items-start justify-between gap-2">
                    <p className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                      The choice is written into this repository’s own <code className="rounded bg-[var(--bg-elevated)] px-1 font-mono text-[10px]">.git/config</code>; the token itself is never written there.
                    </p>
                    {transport !== 'system' && (
                      <button
                        type="button"
                        onClick={() => void removeBinding()}
                        disabled={busy !== null}
                        className="flex items-center gap-1 px-2 py-1 rounded-md border text-[10.5px] font-medium disabled:opacity-40 shrink-0"
                        style={{ borderColor: 'rgba(248, 113, 113, 0.35)', color: 'var(--error)' }}
                      >
                        {busy === 'remove' ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}
                        Remove binding
                      </button>
                    )}
                  </div>

                  <div className="rounded-lg border p-2.5 space-y-2" style={{ borderColor: 'var(--border)' }}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Globe size={13} className="shrink-0" style={{ color: 'var(--text-muted)' }} />
                        <span className="text-[12px] font-medium truncate">
                          {bindingProviderName} account for {accountHost}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setTab('connect')}
                        className="text-[10.5px] font-medium underline shrink-0"
                        style={{ color: 'var(--accent)' }}
                      >
                        {accountMatches ? `Connected as @${credential?.username || 'account'}` : 'Connect account'}
                      </button>
                    </div>
                    {!accountMatches && (
                      <p className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                        No {bindingProviderName} account is connected for {accountHost}. Open the Connect tab to save one.
                      </p>
                    )}
                  </div>

                  <div className="rounded-lg border p-2.5 space-y-2" style={{ borderColor: 'var(--border)' }}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <LogIn size={13} style={{ color: 'var(--text-muted)' }} />
                        <span className="text-[12px] font-medium">Sign in on this machine</span>
                      </div>
                      <span className="text-[10.5px]" style={{ color: login?.loggedIn ? '#40B0A6' : 'var(--text-muted)' }}>
                        {login?.loggedIn
                          ? `signed in${login.username ? ` as ${login.username}` : ''}${login.host ? ` - ${login.host}` : ''}`
                          : 'not signed in'}
                      </span>
                    </div>
                    <p className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                      What <code className="rounded bg-[var(--bg-elevated)] px-1 font-mono text-[10px]">gh auth login</code> /{' '}
                      <code className="rounded bg-[var(--bg-elevated)] px-1 font-mono text-[10px]">glab auth login</code> would do, from here: the token is written on this machine (<code className="rounded bg-[var(--bg-elevated)] px-1 font-mono text-[10px]">~/.git-credentials</code>, plain text) so every repository here - and any terminal script - can clone and push without VCORE.
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void machineLogin('account')}
                        disabled={busy !== null || !accountMatches}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-md border text-[10.5px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
                        style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                      >
                        {busy === 'login-account' ? <Loader2 size={12} className="animate-spin" /> : <LogIn size={12} />}
                        {accountMatches && credential?.username ? `Sign in as ${credential.username}` : `Sign in with ${bindingProviderName} account`}
                      </button>
                      {login?.loggedIn && (
                        <button
                          type="button"
                          onClick={() => void machineLogout()}
                          disabled={busy !== null}
                          className="px-2.5 py-1 rounded-md border text-[10.5px] font-medium disabled:opacity-40"
                          style={{ borderColor: 'rgba(248, 113, 113, 0.3)', color: 'var(--error)' }}
                        >
                          {busy === 'logout' ? <Loader2 size={12} className="animate-spin" /> : 'Sign out'}
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="password"
                        value={loginToken}
                        onChange={(e) => setLoginToken(e.target.value)}
                        placeholder={`or paste another token (${provider === 'bitbucket' ? 'Bitbucket access token' : provider === 'gitlab' ? 'glpat-…' : 'ghp_… / github_pat_…'})`}
                        spellCheck={false}
                        autoComplete="off"
                        className="flex-1 min-w-0 h-8 px-2 rounded-md border text-[11.5px] font-mono outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void machineLogin('token')}
                        disabled={busy !== null || !loginToken.trim()}
                        className="px-2.5 py-1.5 rounded-md border text-[10.5px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40 shrink-0"
                        style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                      >
                        {busy === 'login-token' ? <Loader2 size={12} className="animate-spin" /> : 'Use token'}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-t text-[10.5px]" style={{ borderColor: 'var(--border-muted)', color: 'var(--text-dim)' }}>
          <span className="inline-flex items-center gap-1">
            <KeyRound size={11} /> Credentials are bound to this repository and machine only
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1 rounded-md border text-[11px] font-medium hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
