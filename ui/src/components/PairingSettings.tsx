import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Laptop,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  RefreshCw,
  Shield,
  Smartphone,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { getApiBase, req } from '../lib/api';
import { isTauriDesktop, nativeBrowser, tauriBridge } from '../lib/tauri';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { Combobox } from './ui/Combobox';
import { McpConnectorSection } from './McpConnectorSection';
import { Switch } from './ui/Switch';

type TunnelMode =
  | 'lan'
  | 'cloudflare-quick'
  | 'cloudflare-login'
  | 'cloudflare-token'
  | 'devtunnel'
  | 'tailscale'
  | 'ngrok'
  | 'custom';

interface PairedDeviceDto {
  id: string;
  label: string;
  pairedAt: string;
  lastSeen: string;
}

interface TunnelLoginSessionDto {
  provider: string;
  status: string;
  authUrl: string | null;
  deviceCode: string | null;
  message: string | null;
  error: string | null;
}

interface TunnelProvidersDto {
  cloudflared: { installed: boolean; loggedIn: boolean };
  devtunnel: { installed: boolean; loggedIn: boolean; account: string | null };
  tailscale: { installed: boolean; loggedIn: boolean; account: string | null; dnsName: string | null };
  ngrok: { installed: boolean; hasToken: boolean };
}

interface PairingStatusDto {
  enabled: boolean;
  port: number;
  httpsEnabled?: boolean;
  tunnelEnabled?: boolean;
  certFingerprint?: string | null;
  certValidUntil?: string | null;
  certSans?: string[];
  tunnelMode: TunnelMode;
  customUrl: string;
  cloudflareDomain: string;
  hasCloudflareToken: boolean;
  cloudflareTunnelName?: string;
  cloudflareLoginHostname?: string;
  devtunnelId?: string;
  devtunnelProvider?: string;
  hasNgrokToken?: boolean;
  ngrokDomain?: string;
  tailscaleMode?: string;
  cloudflaredInstalled: boolean;
  providers?: TunnelProvidersDto;
  loginSession?: TunnelLoginSessionDto | null;
  tunnelActionUrl?: string | null;
  lanIp: string | null;
  lanUrl: string | null;
  tunnelUrl: string | null;
  tunnelStatus: string;
  tunnelError: string | null;
  code: string | null;
  codeExpiresAt: string | null;
  pairUrl: string | null;
  lanPairUrl: string | null;
  devices: PairedDeviceDto[];
}

const TUNNEL_OPTIONS: Array<{ value: TunnelMode; label: string; sublabel: string }> = [
  { value: 'lan', label: 'Local Wi-Fi / LAN only', sublabel: 'Connect via local IP address (no internet needed)' },
  { value: 'cloudflare-quick', label: 'Cloudflare Quick Tunnel (Free)', sublabel: 'Instant random *.trycloudflare.com HTTPS URL' },
  { value: 'cloudflare-login', label: 'Cloudflare Named Tunnel (Browser Login)', sublabel: 'Sign in with Cloudflare to auto-bind a static custom domain' },
  { value: 'cloudflare-token', label: 'Cloudflare Named Tunnel (Zero Trust Token)', sublabel: 'Use an existing Zero Trust tunnel token & domain' },
  { value: 'devtunnel', label: 'Microsoft Dev Tunnels (GitHub / Microsoft)', sublabel: 'Interactive login for a free static *.devtunnels.ms URL' },
  { value: 'tailscale', label: 'Tailscale Funnel / Serve', sublabel: 'Interactive login for a free static *.ts.net URL' },
  { value: 'ngrok', label: 'ngrok Tunnel', sublabel: 'Supports free static *.ngrok-free.app domain via authtoken' },
  { value: 'custom', label: 'Custom / External Tunnel URL', sublabel: 'frp, Bore, Caddy, Nginx, or other reverse proxy' },
];

const TAILSCALE_MODE_OPTIONS: Array<{ value: string; label: string; sublabel: string }> = [
  { value: 'funnel', label: 'Tailscale Funnel (Public internet)', sublabel: 'Reachable from any browser with a static *.ts.net HTTPS URL' },
  { value: 'serve', label: 'Tailscale Serve (Private tailnet)', sublabel: 'Reachable only from devices signed in to your Tailscale network' },
];

export function PairingSettings({ serverOnline }: { serverOnline: boolean }) {
  const [status, setStatus] = useState<PairingStatusDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [installingTool, setInstallingTool] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [keepScreenActive, setKeepScreenActive] = useState(false);
  const [qrSource, setQrSource] = useState<'internet' | 'lan'>('internet');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  const [portDraft, setPortDraft] = useState('8792');
  const [customUrlDraft, setCustomUrlDraft] = useState('');
  const [cfDomainDraft, setCfDomainDraft] = useState('');
  const [cfTokenDraft, setCfTokenDraft] = useState('');
  const [cfLoginHostnameDraft, setCfLoginHostnameDraft] = useState('');
  const [cfTunnelNameDraft, setCfTunnelNameDraft] = useState('vcore-cowork');
  const [ngrokTokenDraft, setNgrokTokenDraft] = useState('');
  const [ngrokDomainDraft, setNgrokDomainDraft] = useState('');
  const openedAuthUrlRef = useRef<string | null>(null);
  const draftsHydratedRef = useRef(false);

  const inTauri = isTauriDesktop();
  const closeModal = useCallback(() => setPairModalOpen(false), []);
  const modalBackdrop = useBackdropDismiss(closeModal);

  const openExternalUrl = useCallback(
    (url: string) => {
      if (inTauri) {
        void nativeBrowser.openExternal(url).catch(() => {
          window.open(url, '_blank', 'noopener,noreferrer');
        });
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },
    [inTauri],
  );

  const load = useCallback(async () => {
    if (!serverOnline) return;
    try {
      const data = await req<PairingStatusDto>('/api/pairing/status');
      setStatus(data);
      if (!draftsHydratedRef.current) {
        draftsHydratedRef.current = true;
        setPortDraft(String(data.port || 8792));
        setCustomUrlDraft(data.customUrl || '');
        setCfDomainDraft(data.cloudflareDomain || '');
        setCfLoginHostnameDraft(data.cloudflareLoginHostname || '');
        setCfTunnelNameDraft(data.cloudflareTunnelName || 'vcore-cowork');
        setNgrokDomainDraft(data.ngrokDomain || '');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [serverOnline]);

  useEffect(() => {
    const t = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(t);
  }, [load]);

  useEffect(() => {
    if (!inTauri) return;
    void tauriBridge
      .getKeepScreenActive()
      .then((v) => {
        if (typeof v === 'boolean') setKeepScreenActive(v);
      })
      .catch(() => {});
  }, [inTauri]);

  const loginActive =
    status?.loginSession?.status === 'starting' || status?.loginSession?.status === 'waiting';

  // Auto-open the browser once when an interactive login URL arrives.
  useEffect(() => {
    const url = status?.loginSession?.authUrl;
    if (!loginActive || !url) {
      if (!loginActive) openedAuthUrlRef.current = null;
      return;
    }
    if (openedAuthUrlRef.current !== url) {
      openedAuthUrlRef.current = url;
      openExternalUrl(url);
    }
  }, [loginActive, status?.loginSession?.authUrl, openExternalUrl]);

  // Poll while a tunnel is booting or an interactive login flow is waiting for browser approval.
  useEffect(() => {
    if (!serverOnline) return;
    if (!pairModalOpen && status?.tunnelStatus !== 'starting' && !loginActive) return;
    const t = window.setInterval(() => void load(), loginActive ? 1500 : 2000);
    return () => window.clearInterval(t);
  }, [serverOnline, pairModalOpen, status?.tunnelStatus, loginActive, load]);

  useEffect(() => {
    if (!pairModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pairModalOpen, closeModal]);

  const hasInternetLink = Boolean(status?.pairUrl && status.pairUrl !== status.lanPairUrl);
  const activeQrUrl =
    qrSource === 'internet' && hasInternetLink
      ? status?.pairUrl ?? null
      : status?.lanPairUrl || status?.pairUrl || null;

  const qrKey = pairModalOpen && activeQrUrl ? activeQrUrl : '';
  const [prevQrKey, setPrevQrKey] = useState(qrKey);
  if (prevQrKey !== qrKey) {
    setPrevQrKey(qrKey);
    if (!qrKey) setQrDataUrl(null);
  }

  useEffect(() => {
    if (!pairModalOpen || !activeQrUrl) return;
    let cancelled = false;
    void QRCode.toDataURL(activeQrUrl, {
      width: 210,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#111111', light: '#ffffff' },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [pairModalOpen, activeQrUrl]);

  async function installTool(tool: 'cloudflared' | 'devtunnel' | 'ngrok') {
    setInstallingTool(tool);
    setError(null);
    try {
      const next = await req<PairingStatusDto>('/api/pairing/install-tool', {
        method: 'POST',
        body: JSON.stringify({ tool }),
      });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setInstallingTool(null);
    }
  }

  async function startLogin(provider: 'cloudflare' | 'devtunnel-github' | 'devtunnel-microsoft' | 'tailscale') {
    setBusy(true);
    setError(null);
    openedAuthUrlRef.current = null;
    try {
      const next = await req<PairingStatusDto>('/api/pairing/login/start', {
        method: 'POST',
        body: JSON.stringify({ provider }),
      });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function cancelLogin() {
    setBusy(true);
    setError(null);
    try {
      const next = await req<PairingStatusDto>('/api/pairing/login/cancel', { method: 'POST' });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function logoutProvider(provider: 'cloudflare' | 'devtunnel' | 'ngrok') {
    setBusy(true);
    setError(null);
    try {
      const next = await req<PairingStatusDto>('/api/pairing/logout', {
        method: 'POST',
        body: JSON.stringify({ provider }),
      });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function refreshProviders() {
    setBusy(true);
    setError(null);
    try {
      const next = await req<PairingStatusDto>('/api/pairing/refresh-providers', { method: 'POST' });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveConfig(patch: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const next = await req<PairingStatusDto>('/api/pairing/config', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function openPairModal() {
    setBusy(true);
    setError(null);
    try {
      const next = await req<PairingStatusDto>('/api/pairing/code', { method: 'POST' });
      setStatus(next);
      setPairModalOpen(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function revokeDevice(id: string) {
    setBusy(true);
    setError(null);
    try {
      const next = await req<PairingStatusDto>(`/api/pairing/devices/${id}`, { method: 'DELETE' });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function regenerateCert() {
    setBusy(true);
    setError(null);
    try {
      const next = await req<PairingStatusDto>('/api/pairing/cert/regenerate', { method: 'POST' });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function downloadCert() {
    const token = localStorage.getItem('vcore.accessToken');
    const pairToken = localStorage.getItem('vcore.pairToken');
    const authHeader: Record<string, string> = {};
    if (token) authHeader.Authorization = `Bearer ${token}`;
    else if (pairToken) authHeader.Authorization = `Bearer ${pairToken}`;
    if (pairToken) authHeader['X-Vcore-Pair-Token'] = pairToken;
    void fetch(`${getApiBase()}/api/pairing/cert`, { headers: authHeader })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'vcore-pairing.crt';
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }

  function copy(key: string, text: string) {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
  }

  const mode = status?.tunnelMode ?? 'lan';
  const enabled = Boolean(status?.enabled);
  const httpsEnabled = Boolean(status?.httpsEnabled);
  const formattedCode = status?.code ? `${status.code.slice(0, 3)} ${status.code.slice(3)}` : '------';

  return (
    <div className="space-y-4 text-xs">
      <div>
        <h2 className="text-base font-semibold tracking-tight">Pairing</h2>
        <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
          Connect a phone, tablet, browser, or mobile app to this machine&apos;s VCORE Cowork server over local Wi-Fi or the internet.
        </p>
      </div>

      {/* Primary OpenCode-style Pairing card */}
      <div
        className="rounded-xl border divide-y"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
          <div className="min-w-0">
            <div className="font-semibold text-[13px]">Pair a device</div>
            <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Generate a one-time 6-digit pairing code and link for a phone, tablet, or another computer (cookie + Bearer token ready for Android/iOS apps).
            </div>
          </div>
          <button
            type="button"
            disabled={!serverOnline || busy}
            onClick={() => void openPairModal()}
            className="h-8 px-3.5 rounded-lg border font-medium shrink-0 hover:bg-[var(--bg-hover)] disabled:opacity-40 transition-colors"
            style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)', color: 'var(--text)' }}
          >
            Pair device
          </button>
        </div>

        <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
          <div className="min-w-0">
            <div className="font-semibold text-[13px]">Remote access</div>
            <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Allow paired devices to reach this computer&apos;s VCORE server. Turning it off immediately stops the gateway and tunnel.
            </div>
          </div>
          <Switch
            checked={enabled}
            disabled={!serverOnline || busy}
            ariaLabel="Remote access"
            onCheckedChange={(checked) => void saveConfig({ enabled: checked })}
          />
        </div>

        <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
          <div className="min-w-0">
            <div className="font-semibold text-[13px] flex items-center gap-1.5">
              <Lock size={13} /> Local HTTPS (Self-signed)
            </div>
            <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Serve the LAN Pairing gateway over HTTPS with a long-lived self-signed certificate (valid until 9999-12-31). Enables microphone access (Record Audio &amp; Voice Mode) over local Wi-Fi without needing a tunnel.
            </div>
          </div>
          <Switch
            checked={httpsEnabled}
            disabled={!serverOnline || busy}
            ariaLabel="Local HTTPS (Self-signed)"
            onCheckedChange={(checked) => void saveConfig({ httpsEnabled: checked })}
          />
        </div>

        <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border-muted)' }}>
          <div className="min-w-0">
            <div className="font-semibold text-[13px]">Keep screen active</div>
            <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Prevent this computer&apos;s display and system from sleeping while VCORE Cowork is running.
            </div>
          </div>
          <Switch
            checked={keepScreenActive}
            disabled={!inTauri}
            ariaLabel="Keep screen active"
            onCheckedChange={async (checked) => {
              const res = await tauriBridge.setKeepScreenActive(checked);
              setKeepScreenActive(Boolean(res));
            }}
          />
        </div>
      </div>

      {/* Transport & Tunnel Mode */}
      <div
        className="rounded-xl border p-4 space-y-3"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="font-semibold text-[13px]">Connection &amp; Tunnel</div>
            <div style={{ color: 'var(--text-muted)' }}>
              Choose Local LAN, Cloudflare, Microsoft Dev Tunnels, Tailscale, ngrok, or a custom URL.
            </div>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {enabled && (
              <span
                className="px-2 py-0.5 rounded-full text-[10.5px] font-medium border shrink-0"
                style={{
                  borderColor: status?.tunnelError
                    ? 'var(--error)'
                    : status?.tunnelStatus === 'disabled'
                      ? 'var(--border)'
                      : 'var(--border-strong)',
                  color: status?.tunnelError
                    ? 'var(--error)'
                    : status?.tunnelStatus === 'disabled'
                      ? 'var(--text-muted)'
                      : 'var(--success)',
                  background: 'var(--bg)',
                }}
              >
                {status?.tunnelError
                  ? 'Tunnel error'
                  : status?.tunnelStatus === 'disabled'
                    ? 'Tunnel paused'
                    : status?.tunnelStatus === 'starting'
                      ? 'Starting tunnel...'
                      : status?.tunnelUrl
                        ? 'Tunnel online'
                        : 'LAN active'}
              </span>
            )}
            {mode !== 'lan' && (
              <Switch
                checked={status?.tunnelEnabled ?? true}
                disabled={!serverOnline || busy}
                ariaLabel="Enable tunnel"
                onCheckedChange={(checked) => void saveConfig({ tunnelEnabled: checked })}
              />
            )}
          </div>
        </div>
        {mode !== 'lan' && status?.tunnelEnabled === false && (
          <div
            className="px-3 py-2 rounded-lg border text-[11px]"
            style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text-muted)' }}
          >
            Tunnel is paused. Your sign-in session, domain, and credentials are preserved - flip the switch back on anytime to reconnect without signing in again.
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-[1fr_110px] gap-2.5">
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
              Access mode
            </label>
            <Combobox
              value={mode}
              options={TUNNEL_OPTIONS}
              disabled={busy}
              onChange={(val) => void saveConfig({ tunnelMode: val })}
              className="w-full"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
              Gateway port
            </label>
            <input
              type="number"
              min={1024}
              max={65535}
              value={portDraft}
              onChange={(e) => setPortDraft(e.target.value)}
              onBlur={() => {
                const n = Number(portDraft);
                if (Number.isInteger(n) && n >= 1024 && n <= 65535 && n !== status?.port) {
                  void saveConfig({ port: n });
                }
              }}
              className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none font-mono"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
            />
          </div>
        </div>

        {(mode === 'cloudflare-quick' || mode === 'cloudflare-login' || mode === 'cloudflare-token') &&
          !status?.cloudflaredInstalled && (
            <div
              className="p-3 rounded-lg border text-[11px] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)' }}
            >
              <div style={{ color: 'var(--text-muted)' }}>
                <strong style={{ color: 'var(--text)' }}>cloudflared</strong> is required for Cloudflare Tunnels. Download and install it directly inside VCORE Cowork (no restart needed).
              </div>
              <button
                type="button"
                disabled={installingTool !== null || busy}
                onClick={() => void installTool('cloudflared')}
                className="h-7 px-3 rounded-lg text-[11px] font-medium inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              >
                {installingTool === 'cloudflared' ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Download size={12} />
                )}
                {installingTool === 'cloudflared' ? 'Installing...' : 'Install cloudflared'}
              </button>
            </div>
          )}

        {/* Interactive browser sign-in banner */}
        {status?.loginSession &&
          (status.loginSession.status === 'starting' ||
            status.loginSession.status === 'waiting' ||
            status.loginSession.status === 'error') && (
            <div
              className="p-3 rounded-lg border space-y-2.5 text-[11px]"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--text)' }}>
                  {loginActive ? (
                    <Loader2 size={13} className="animate-spin shrink-0" />
                  ) : (
                    <Shield size={13} style={{ color: 'var(--error)' }} />
                  )}
                  <span>
                    {status.loginSession.error
                      ? status.loginSession.error
                      : status.loginSession.message || 'Waiting for browser authorization...'}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void cancelLogin()}
                  className="h-6 px-2 rounded border text-[10.5px] hover:bg-[var(--bg-hover)] shrink-0"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                >
                  {loginActive ? 'Cancel' : 'Dismiss'}
                </button>
              </div>
              {status.loginSession.deviceCode && (
                <div className="flex flex-wrap items-center gap-2">
                  <span style={{ color: 'var(--text-muted)' }}>Device code:</span>
                  <code
                    className="px-2.5 py-1 rounded border font-mono text-[13px] font-semibold tracking-wider select-all"
                    style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-subtle)' }}
                  >
                    {status.loginSession.deviceCode}
                  </code>
                  <button
                    type="button"
                    onClick={() => copy('device-code', status.loginSession!.deviceCode!)}
                    className="h-7 px-2 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    {copiedKey === 'device-code' ? <Check size={11} /> : <Copy size={11} />}
                    {copiedKey === 'device-code' ? 'Copied' : 'Copy code'}
                  </button>
                </div>
              )}
              {status.loginSession.authUrl && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openExternalUrl(status.loginSession!.authUrl!)}
                    className="h-7 px-3 rounded-lg font-medium inline-flex items-center gap-1.5"
                    style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                  >
                    <ExternalLink size={12} /> Open Login Page
                  </button>
                  <button
                    type="button"
                    onClick={() => copy('auth-url', status.loginSession!.authUrl!)}
                    className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    {copiedKey === 'auth-url' ? <Check size={11} /> : <Copy size={11} />}
                    Copy URL
                  </button>
                </div>
              )}
            </div>
          )}

        {mode === 'cloudflare-login' && status?.cloudflaredInstalled && (
          <div className="space-y-3">
            <div
              className="p-3 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-[11px]"
              style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
            >
              <div style={{ color: 'var(--text-muted)' }}>
                {status.providers?.cloudflared.loggedIn ? (
                  <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--success)' }}>
                    <Check size={13} /> Signed in to Cloudflare (origin certificate saved)
                  </span>
                ) : (
                  <span>Sign in with your Cloudflare account in the browser to create and route a static domain automatically.</span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {status.providers?.cloudflared.loggedIn ? (
                  <>
                    <button
                      type="button"
                      disabled={busy || loginActive}
                      onClick={() => void startLogin('cloudflare')}
                      className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <LogIn size={11} /> Switch account
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void logoutProvider('cloudflare')}
                      className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                      style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                    >
                      <LogOut size={11} /> Sign out
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy || loginActive}
                    onClick={() => void startLogin('cloudflare')}
                    className="h-7 px-3 rounded-lg font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                    style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                  >
                    <LogIn size={12} /> Sign in with Cloudflare
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                  Static hostname (in your Cloudflare zone)
                </label>
                <input
                  value={cfLoginHostnameDraft}
                  onChange={(e) => setCfLoginHostnameDraft(e.target.value)}
                  placeholder="cowork.yourdomain.com"
                  className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none"
                  style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                  Tunnel name
                </label>
                <input
                  value={cfTunnelNameDraft}
                  onChange={(e) => setCfTunnelNameDraft(e.target.value)}
                  placeholder="vcore-cowork"
                  className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none font-mono"
                  style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
                />
              </div>
              <div className="sm:col-span-2 flex justify-end">
                <button
                  type="button"
                  disabled={busy || !status.providers?.cloudflared.loggedIn}
                  onClick={() =>
                    void saveConfig({
                      enabled: true,
                      cloudflareLoginHostname: cfLoginHostnameDraft,
                      cloudflareTunnelName: cfTunnelNameDraft,
                    })
                  }
                  className="h-7 px-3 rounded-lg text-[11px] font-medium disabled:opacity-40"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                >
                  Save &amp; Connect Static Tunnel
                </button>
              </div>
            </div>
          </div>
        )}

        {mode === 'devtunnel' && (
          <div className="space-y-2.5">
            {!status?.providers?.devtunnel.installed ? (
              <div
                className="p-3 rounded-lg border text-[11px] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)' }}
              >
                <div style={{ color: 'var(--text-muted)' }}>
                  <strong style={{ color: 'var(--text)' }}>devtunnel</strong> (Microsoft Dev Tunnels) gives you a free persistent static HTTPS URL using a GitHub or Microsoft login - no custom domain needed.
                </div>
                <button
                  type="button"
                  disabled={installingTool !== null || busy}
                  onClick={() => void installTool('devtunnel')}
                  className="h-7 px-3 rounded-lg text-[11px] font-medium inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                >
                  {installingTool === 'devtunnel' ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Download size={12} />
                  )}
                  {installingTool === 'devtunnel' ? 'Installing...' : 'Install devtunnel'}
                </button>
              </div>
            ) : (
              <div
                className="p-3 rounded-lg border space-y-2.5 text-[11px]"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div style={{ color: 'var(--text-muted)' }}>
                    {status.providers.devtunnel.loggedIn ? (
                      <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--success)' }}>
                        <Check size={13} /> {status.providers.devtunnel.account || 'Signed in to Dev Tunnels'}
                      </span>
                    ) : (
                      <span>Sign in with GitHub or Microsoft to get a free persistent static <code className="font-mono">*.devtunnels.ms</code> URL.</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {status.providers.devtunnel.loggedIn ? (
                      <>
                        {status.devtunnelId && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void saveConfig({ devtunnelId: '' })}
                            className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                            title="Create a brand new persistent tunnel ID"
                          >
                            <RefreshCw size={11} /> New URL
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void logoutProvider('devtunnel')}
                          className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                          style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                        >
                          <LogOut size={11} /> Sign out
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busy || loginActive}
                          onClick={() => void startLogin('devtunnel-github')}
                          className="h-7 px-3 rounded-lg font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                          style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                        >
                          <LogIn size={12} /> Sign in with GitHub
                        </button>
                        <button
                          type="button"
                          disabled={busy || loginActive}
                          onClick={() => void startLogin('devtunnel-microsoft')}
                          className="h-7 px-3 rounded-lg border font-medium inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                          style={{ borderColor: 'var(--border-strong)' }}
                        >
                          <LogIn size={12} /> Sign in with Microsoft
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {status.devtunnelId && (
                  <div className="text-[10.5px] font-mono" style={{ color: 'var(--text-dim)' }}>
                    Persistent tunnel ID: {status.devtunnelId}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {mode === 'tailscale' && (
          <div className="space-y-2.5">
            {!status?.providers?.tailscale.installed ? (
              <div
                className="p-3 rounded-lg border text-[11px] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)' }}
              >
                <div style={{ color: 'var(--text-muted)' }}>
                  <strong style={{ color: 'var(--text)' }}>Tailscale</strong> was not detected on this computer. Install Tailscale for a free static <code className="font-mono">*.ts.net</code> URL.
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => openExternalUrl('https://tailscale.com/download')}
                    className="h-7 px-3 rounded-lg text-[11px] font-medium inline-flex items-center gap-1.5"
                    style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                  >
                    <ExternalLink size={12} /> Download Tailscale
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void refreshProviders()}
                    className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <RefreshCw size={11} /> Re-check
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div
                  className="p-3 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                >
                  <div style={{ color: 'var(--text-muted)' }}>
                    {status.providers.tailscale.loggedIn ? (
                      <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--success)' }}>
                        <Check size={13} /> Connected
                        {status.providers.tailscale.account ? ` (${status.providers.tailscale.account})` : ''}
                        {status.providers.tailscale.dnsName ? ` - ${status.providers.tailscale.dnsName}` : ''}
                      </span>
                    ) : (
                      <span>Sign in to Tailscale in your browser to activate your static <code className="font-mono">*.ts.net</code> domain.</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {!status.providers.tailscale.loggedIn && (
                      <button
                        type="button"
                        disabled={busy || loginActive}
                        onClick={() => void startLogin('tailscale')}
                        className="h-7 px-3 rounded-lg font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                        style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                      >
                        <LogIn size={12} /> Sign in with Tailscale
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void refreshProviders()}
                      className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <RefreshCw size={11} /> Refresh
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                    Tailscale exposure
                  </label>
                  <Combobox
                    value={status.tailscaleMode || 'funnel'}
                    options={TAILSCALE_MODE_OPTIONS}
                    disabled={busy}
                    onChange={(val) => void saveConfig({ tailscaleMode: val })}
                    className="w-full"
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {mode === 'ngrok' && (
          <div className="space-y-2.5">
            {!status?.providers?.ngrok.installed ? (
              <div
                className="p-3 rounded-lg border text-[11px] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)' }}
              >
                <div style={{ color: 'var(--text-muted)' }}>
                  <strong style={{ color: 'var(--text)' }}>ngrok</strong> is required for ngrok tunnels (includes 1 free static <code className="font-mono">*.ngrok-free.app</code> domain per account).
                </div>
                <button
                  type="button"
                  disabled={installingTool !== null || busy}
                  onClick={() => void installTool('ngrok')}
                  className="h-7 px-3 rounded-lg text-[11px] font-medium inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                >
                  {installingTool === 'ngrok' ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Download size={12} />
                  )}
                  {installingTool === 'ngrok' ? 'Installing...' : 'Install ngrok'}
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div
                  className="p-3 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                >
                  <span style={{ color: 'var(--text-muted)' }}>
                    Sign in to ngrok Dashboard to copy your Authtoken and claim your free static domain.
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => openExternalUrl('https://dashboard.ngrok.com/get-started/your-authtoken')}
                      className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-strong)' }}
                    >
                      <ExternalLink size={11} /> Get Authtoken
                    </button>
                    <button
                      type="button"
                      onClick={() => openExternalUrl('https://dashboard.ngrok.com/domains')}
                      className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <ExternalLink size={11} /> Static Domains
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                      ngrok Authtoken {status.hasNgrokToken ? '(saved)' : ''}
                    </label>
                    <input
                      type="password"
                      value={ngrokTokenDraft}
                      onChange={(e) => setNgrokTokenDraft(e.target.value)}
                      placeholder={status.hasNgrokToken ? 'Leave blank to keep saved token' : '2abc...'}
                      className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none font-mono"
                      style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                      Static domain (optional)
                    </label>
                    <input
                      value={ngrokDomainDraft}
                      onChange={(e) => setNgrokDomainDraft(e.target.value)}
                      placeholder="your-static-name.ngrok-free.app"
                      className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none"
                      style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
                    />
                  </div>
                  <div className="sm:col-span-2 flex items-center justify-end gap-2">
                    {status.hasNgrokToken && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void logoutProvider('ngrok')}
                        className="h-7 px-2.5 rounded-lg border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                      >
                        <LogOut size={11} /> Clear token
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void saveConfig({
                          enabled: true,
                          ngrokDomain: ngrokDomainDraft,
                          ...(ngrokTokenDraft.trim() ? { ngrokAuthtoken: ngrokTokenDraft.trim() } : {}),
                        })
                      }
                      className="h-7 px-3 rounded-lg text-[11px] font-medium"
                      style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                    >
                      Save &amp; Connect ngrok
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {mode === 'cloudflare-token' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                Fixed public URL
              </label>
              <input
                value={cfDomainDraft}
                onChange={(e) => setCfDomainDraft(e.target.value)}
                placeholder="https://cowork.yourdomain.com"
                className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                Cloudflare Tunnel Token {status?.hasCloudflareToken ? '(saved)' : ''}
              </label>
              <input
                type="password"
                value={cfTokenDraft}
                onChange={(e) => setCfTokenDraft(e.target.value)}
                placeholder={status?.hasCloudflareToken ? 'Leave blank to keep saved token' : 'eyJhIjoi...'}
                className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none font-mono"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
              />
            </div>
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void saveConfig({
                    cloudflareDomain: cfDomainDraft,
                    ...(cfTokenDraft.trim() ? { cloudflareToken: cfTokenDraft.trim() } : {}),
                  })
                }
                className="h-7 px-3 rounded-lg text-[11px] font-medium"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              >
                Save Cloudflare Tunnel
              </button>
            </div>
          </div>
        )}

        {httpsEnabled && (
          <div
            className="p-3 rounded-lg border space-y-2 text-[11px]"
            style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text)' }}>
                <Shield size={13} style={{ color: 'var(--success)' }} />
                <span>Self-signed TLS certificate active</span>
                {status?.certValidUntil && (
                  <span
                    className="px-1.5 py-0.5 rounded-full border text-[10px] font-mono"
                    style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                  >
                    Valid until {status.certValidUntil}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={busy}
                  onClick={downloadCert}
                  className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                  title="Download vcore-pairing.crt to install as a trusted certificate on your phone or PC"
                >
                  <Download size={11} /> Download .crt
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void regenerateCert()}
                  className="h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                  title="Regenerate certificate for the current LAN IP address"
                >
                  <RefreshCw size={11} /> Regenerate
                </button>
              </div>
            </div>
            {status?.certFingerprint && (
              <div className="font-mono text-[10px] break-all" style={{ color: 'var(--text-dim)' }}>
                SHA-256: {status.certFingerprint}
              </div>
            )}
            <div style={{ color: 'var(--text-muted)' }}>
              On first visit in a browser, tap <strong>Advanced &rarr; Proceed</strong> to trust this local certificate (or install <code className="font-mono">vcore-pairing.crt</code> once as a Trusted Root CA for zero warnings).
            </div>
          </div>
        )}

        {mode === 'custom' && (
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                External public URL (pointing to {httpsEnabled ? 'https' : 'http'}://127.0.0.1:{status?.port ?? 8792})
              </label>
              <input
                value={customUrlDraft}
                onChange={(e) => setCustomUrlDraft(e.target.value)}
                placeholder="https://my-pc.tailnet.ts.net or https://abc.ngrok-free.app"
                className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
              />
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveConfig({ customUrl: customUrlDraft })}
              className="h-8 px-3 rounded-lg text-[11px] font-medium shrink-0"
              style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            >
              Save URL
            </button>
          </div>
        )}

        {/* Active endpoints summary */}
        {enabled && (
          <div className="pt-1 space-y-1.5">
            {status?.lanUrl && (
              <div
                className="px-3 py-2 rounded-lg border flex items-center justify-between gap-2"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Wifi size={13} style={{ color: 'var(--text-muted)' }} className="shrink-0" />
                  <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>Local LAN:</span>
                  <code className="font-mono text-[11.5px] truncate">{status.lanUrl}</code>
                </div>
                <button
                  type="button"
                  onClick={() => copy('lan', status.lanUrl!)}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] shrink-0"
                  title="Copy LAN URL"
                >
                  {copiedKey === 'lan' ? <Check size={12} /> : <Copy size={12} />}
                </button>
              </div>
            )}
            {status?.tunnelUrl && (
              <div
                className="px-3 py-2 rounded-lg border flex items-center justify-between gap-2"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Globe size={13} style={{ color: 'var(--success)' }} className="shrink-0" />
                  <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>Internet:</span>
                  <code className="font-mono text-[11.5px] truncate">{status.tunnelUrl}</code>
                </div>
                <button
                  type="button"
                  onClick={() => copy('tunnel', status.tunnelUrl!)}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] shrink-0"
                  title="Copy Internet URL"
                >
                  {copiedKey === 'tunnel' ? <Check size={12} /> : <Copy size={12} />}
                </button>
              </div>
            )}
          </div>
        )}

        {(error || status?.tunnelError) && (
          <div className="space-y-1.5 text-[11px]" style={{ color: 'var(--error)' }} role="alert">
            <div>{error || status?.tunnelError}</div>
            {status?.tunnelActionUrl && (
              <button
                type="button"
                onClick={() => openExternalUrl(status.tunnelActionUrl!)}
                className="h-7 px-3 rounded-lg font-medium inline-flex items-center gap-1.5"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              >
                <ExternalLink size={12} /> Open Authorization Link
              </button>
            )}
          </div>
        )}
      </div>

      {/* Remote MCP Connector */}
      <McpConnectorSection
        serverOnline={serverOnline}
        tunnelUrl={status?.tunnelUrl ?? null}
        tunnelEnabled={!!status?.enabled}
      />

      {/* Paired Devices */}
      <div
        className="rounded-xl border p-4 space-y-2.5"
        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      >
        <div className="flex items-center justify-between">
          <div className="font-semibold text-[13px] flex items-center gap-1.5">
            <Shield size={13} style={{ color: 'var(--text-muted)' }} />
            Paired devices ({status?.devices.length ?? 0})
          </div>
        </div>
        {!status?.devices.length ? (
          <div className="text-[11.5px] py-2" style={{ color: 'var(--text-dim)' }}>
            No devices paired yet. Click <strong>Pair device</strong> above to connect a phone, tablet, or browser.
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-muted)' }}>
            {status.devices.map((d) => (
              <div key={d.id} className="py-2 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  {/iphone|ipad|android/i.test(d.label) ? (
                    <Smartphone size={14} style={{ color: 'var(--text-muted)' }} className="shrink-0" />
                  ) : (
                    <Laptop size={14} style={{ color: 'var(--text-muted)' }} className="shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium truncate">{d.label}</div>
                    <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                      Last seen {new Date(d.lastSeen).toLocaleString()}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void revokeDevice(d.id)}
                  className="h-7 px-2.5 rounded-lg border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                >
                  <Trash2 size={11} /> Revoke
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Pair Device Modal */}
      {pairModalOpen && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-[1050] flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.62)', backdropFilter: 'blur(3px)' }}
          {...modalBackdrop}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Pair a device"
            className="w-[440px] max-w-full rounded-2xl border shadow-2xl overflow-hidden"
            style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
          >
            <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--border)' }}>
              <h3 className="text-[14px] font-semibold m-0">Pair a device</h3>
              <button
                type="button"
                aria-label="Close"
                onClick={closeModal}
                className="w-7 h-7 rounded-lg inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
              >
                <X size={15} />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs max-h-[82vh] overflow-y-auto">
              {/* QR Code */}
              {qrDataUrl && (
                <div className="flex flex-col items-center gap-2.5">
                  {hasInternetLink && status?.lanPairUrl && (
                    <div
                      className="inline-flex p-0.5 rounded-lg border text-[11px]"
                      style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                    >
                      <button
                        type="button"
                        onClick={() => setQrSource('internet')}
                        className="px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1 transition-colors"
                        style={
                          qrSource === 'internet'
                            ? { background: 'var(--bg-elevated)', color: 'var(--text)' }
                            : { color: 'var(--text-muted)' }
                        }
                      >
                        <Globe size={11} /> Internet Tunnel
                      </button>
                      <button
                        type="button"
                        onClick={() => setQrSource('lan')}
                        className="px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1 transition-colors"
                        style={
                          qrSource === 'lan'
                            ? { background: 'var(--bg-elevated)', color: 'var(--text)' }
                            : { color: 'var(--text-muted)' }
                        }
                      >
                        <Wifi size={11} /> Local Wi-Fi
                      </button>
                    </div>
                  )}
                  <div className="p-2.5 rounded-xl bg-white shadow-sm border" style={{ borderColor: 'var(--border)' }}>
                    <img
                      src={qrDataUrl}
                      alt="Scan QR code to pair device"
                      className="w-[188px] h-[188px] block rounded"
                    />
                  </div>
                  <div className="text-[11px] text-center" style={{ color: 'var(--text-muted)' }}>
                    Scan with your phone camera or VCORE mobile app to pair instantly
                  </div>
                </div>
              )}

              <div className="text-center space-y-2 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
                <div className="text-[11px] uppercase tracking-wider font-semibold" style={{ color: 'var(--text-muted)' }}>
                  One-time pairing code (valid 5 min)
                </div>
                <div
                  className="py-3 px-4 rounded-xl border font-mono text-2xl font-bold tracking-[0.28em] select-all"
                  style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)' }}
                >
                  {formattedCode}
                </div>
                <div className="flex items-center justify-center gap-2 pt-1">
                  {status?.code && (
                    <button
                      type="button"
                      onClick={() => copy('code', status.code!)}
                      className="h-7 px-2.5 rounded-lg border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-strong)' }}
                    >
                      {copiedKey === 'code' ? <Check size={12} /> : <Copy size={12} />} Copy code
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void openPairModal()}
                    className="h-7 px-2.5 rounded-lg border text-[11px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border-strong)' }}
                  >
                    <RefreshCw size={12} /> Regenerate
                  </button>
                </div>
              </div>

              <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
                <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                  Or open a one-click pairing link on your other device:
                </div>
                {status?.lanPairUrl && (
                  <div
                    className="px-2.5 py-2 rounded-lg border flex items-center justify-between gap-2"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                  >
                    <div className="min-w-0">
                      <div className="text-[10px]" style={{ color: 'var(--text-dim)' }}>Local Wi-Fi / LAN</div>
                      <code className="font-mono text-[11px] block truncate">{status.lanPairUrl}</code>
                    </div>
                    <button
                      type="button"
                      onClick={() => copy('lan-link', status.lanPairUrl!)}
                      className="px-2 py-1 rounded border text-[11px] shrink-0 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-strong)' }}
                    >
                      {copiedKey === 'lan-link' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                )}
                {status?.pairUrl && status.pairUrl !== status.lanPairUrl && (
                  <div
                    className="px-2.5 py-2 rounded-lg border flex items-center justify-between gap-2"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                  >
                    <div className="min-w-0">
                      <div className="text-[10px]" style={{ color: 'var(--success)' }}>Internet Tunnel</div>
                      <code className="font-mono text-[11px] block truncate">{status.pairUrl}</code>
                    </div>
                    <button
                      type="button"
                      onClick={() => copy('pub-link', status.pairUrl!)}
                      className="px-2 py-1 rounded border text-[11px] shrink-0 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-strong)' }}
                    >
                      {copiedKey === 'pub-link' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                )}
                {status?.tunnelStatus === 'starting' && (
                  <div className="text-[11px] vc-shimmer-text">
                    Starting tunnel to get your public HTTPS URL...
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
