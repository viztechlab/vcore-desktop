import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Plug,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { req } from '../lib/api';
import { Combobox } from './ui/Combobox';
import { Switch } from './ui/Switch';
import { WorkspaceFootnote } from './WorkspaceFootnote';

type AuthMode = 'both' | 'oauth' | 'bearer';
type ContextTargetMode = 'auto' | 'thread' | 'workspace';

interface McpClientDto {
  id: string;
  clientId: string;
  clientName: string;
  scope: string;
  createdAt: string;
  lastUsed: string;
}

interface McpConnectorStatusDto {
  enabled: boolean;
  authMode: AuthMode;
  bearerToken: string;
  approvalPin: string;
  defaultThreadId: string | null;
  defaultWorkspace: string | null;
  exposeUpstreamMcp: boolean;
  publicMcpUrl: string | null;
  localMcpUrl: string;
  builtinToolCount: number;
  activeUpstreamCount: number;
  activeSessionCount: number;
  clients: McpClientDto[];
  threads: ThreadOptionDto[];
}

interface ThreadOptionDto {
  id: string;
  title: string;
  workspaceKey?: string | null;
}

const AUTH_OPTIONS: Array<{ value: AuthMode; label: string; sublabel: string }> = [
  {
    value: 'both',
    label: 'OAuth 2.1 + Bearer Token (Recommended)',
    sublabel: 'Works with Claude, ChatGPT, Gemini, Grok, and custom header clients',
  },
  {
    value: 'oauth',
    label: 'OAuth 2.1 only',
    sublabel: 'Browser sign-in flow with 6-digit VCORE PIN and per-client revocation',
  },
  {
    value: 'bearer',
    label: 'Bearer Token only',
    sublabel: 'Static Authorization: Bearer header for scripts and simple clients',
  },
];

export function McpConnectorSection({
  serverOnline,
  tunnelUrl,
  tunnelEnabled,
}: {
  serverOnline: boolean;
  tunnelUrl: string | null;
  tunnelEnabled: boolean;
}) {
  const [status, setStatus] = useState<McpConnectorStatusDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [contextModeDraft, setContextModeDraft] = useState<ContextTargetMode | null>(null);

  useEffect(() => {
    if (!serverOnline) return;
    let cancelled = false;
    const fetchStatus = async () => {
      try {
        const data = await req<McpConnectorStatusDto>('/api/mcp-connector/status');
        if (cancelled) return;
        setStatus(data);
        setError(null);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    };
    void fetchStatus();
    if (!status?.enabled) {
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setInterval(() => {
      void fetchStatus();
    }, 3500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [serverOnline, tunnelUrl, tunnelEnabled, status?.enabled]);

  const copy = useCallback((key: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
  }, []);

  const updateConfig = useCallback(
    async (patch: Record<string, unknown>) => {
      setBusy(true);
      setError(null);
      try {
        const next = await req<McpConnectorStatusDto>('/api/mcp-connector/config', {
          method: 'POST',
          body: JSON.stringify(patch),
        });
        setStatus(next);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const rotateToken = useCallback(async () => {
    setBusy(true);
    try {
      const next = await req<McpConnectorStatusDto>('/api/mcp-connector/rotate-token', {
        method: 'POST',
      });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const rotatePin = useCallback(async () => {
    setBusy(true);
    try {
      const next = await req<McpConnectorStatusDto>('/api/mcp-connector/rotate-pin', {
        method: 'POST',
      });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const revokeClient = useCallback(async (id: string) => {
    setBusy(true);
    try {
      const next = await req<McpConnectorStatusDto>(`/api/mcp-connector/clients/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      setStatus(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const enabled = !!status?.enabled;
  const authMode: AuthMode = status?.authMode ?? 'both';
  const showOAuth = authMode === 'both' || authMode === 'oauth';
  const showBearer = authMode === 'both' || authMode === 'bearer';
  const publicUrl = status?.publicMcpUrl ?? (tunnelUrl ? `${tunnelUrl.replace(/\/+$/, '')}/mcp` : null);
  const formattedPin = status?.approvalPin
    ? `${status.approvalPin.slice(0, 3)} ${status.approvalPin.slice(3)}`
    : '--- ---';

  const derivedContextMode: ContextTargetMode = status?.defaultThreadId
    ? 'thread'
    : status?.defaultWorkspace
      ? 'workspace'
      : 'auto';
  const contextMode: ContextTargetMode = contextModeDraft ?? derivedContextMode;

  const threadOptions = (status?.threads ?? []).map((t) => ({
    value: t.id,
    label: t.title || 'Untitled thread',
    sublabel: t.id,
  }));

  return (
    <div
      className="rounded-xl border p-4 space-y-3.5"
      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="font-semibold text-[13px] flex items-center gap-1.5 flex-wrap">
            <Plug size={13} style={{ color: 'var(--text-muted)' }} />
            <span>MCP Connector (Claude, ChatGPT, Gemini, Grok)</span>
            {status && (
              <span
                className="text-[10.5px] px-1.5 py-0.5 rounded-md font-normal"
                style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
              >
                {status.builtinToolCount} tools
                {status.exposeUpstreamMcp && status.activeUpstreamCount > 0
                  ? ` + ${status.activeUpstreamCount} MCP`
                  : ''}
              </span>
            )}
          </div>
          <p className="text-[11.5px] m-0" style={{ color: 'var(--text-muted)' }}>
            Expose VCORE tools over Streamable HTTP (OAuth 2.1 + Bearer) through the same tunnel so web AI connectors can work on your local projects.
          </p>
        </div>
        <Switch
          checked={enabled}
          disabled={!serverOnline || busy}
          onCheckedChange={(v) => void updateConfig({ enabled: v })}
          ariaLabel="Enable MCP Connector"
        />
      </div>

      {error && (
        <div
          className="px-3 py-2 rounded-lg text-[11.5px]"
          style={{ background: 'rgba(242,139,130,0.12)', color: 'var(--error)' }}
        >
          {error}
        </div>
      )}

      {enabled && (
        <div className="space-y-3.5 pt-1 border-t" style={{ borderColor: 'var(--border-muted)' }}>
          {/* Endpoint URLs */}
          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>
              Connector Endpoint URL
            </div>
            {publicUrl && publicUrl.startsWith('https://') ? (
              <div
                className="px-2.5 py-2 rounded-lg border flex items-center justify-between gap-2"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg)' }}
              >
                <div className="min-w-0">
                  <div className="text-[10px] font-medium" style={{ color: 'var(--success)' }}>
                    Public HTTPS URL (for Claude, ChatGPT, Gemini, Grok)
                  </div>
                  <code className="font-mono text-[11.5px] block truncate select-all">{publicUrl}</code>
                </div>
                <button
                  type="button"
                  onClick={() => copy('pub-mcp', publicUrl)}
                  className="h-7 px-2.5 rounded-lg border text-[11px] shrink-0 inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border-strong)' }}
                >
                  {copiedKey === 'pub-mcp' ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === 'pub-mcp' ? 'Copied' : 'Copy'}
                </button>
              </div>
            ) : (
              <div
                className="px-3 py-2 rounded-lg border text-[11.5px]"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text-muted)' }}
              >
                Enable <strong>Remote Access</strong> above with an HTTPS tunnel (Cloudflare Tunnel, Tailscale Funnel, ngrok, or Microsoft Dev Tunnels) to get a public <code>https://.../mcp</code> URL for web AI connectors.
              </div>
            )}

            {publicUrl && publicUrl.includes('.devtunnels.ms') && (
              <div
                className="px-3 py-2 rounded-lg border text-[11px]"
                style={{ borderColor: 'var(--warning, #f59e0b)', background: 'rgba(245,158,11,0.08)', color: 'var(--text-muted)' }}
              >
                Note: Microsoft Dev Tunnels shows an anti-phishing interstitial page on automated server requests, which can cause Gemini / ChatGPT / Claude web connectors to fail account linking. Switch to <strong>Cloudflare Tunnel</strong> or <strong>Tailscale Funnel</strong> for reliable web MCP connectors.
              </div>
            )}

            {status?.localMcpUrl && (
              <div
                className="px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                <div className="min-w-0">
                  <div className="text-[10px]" style={{ color: 'var(--text-dim)' }}>
                    Localhost URL (for local desktop MCP clients)
                  </div>
                  <code className="font-mono text-[11px] block truncate select-all">{status.localMcpUrl}</code>
                </div>
                <button
                  type="button"
                  onClick={() => copy('local-mcp', status.localMcpUrl)}
                  className="h-6 px-2 rounded border text-[10.5px] shrink-0 inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border)' }}
                >
                  {copiedKey === 'local-mcp' ? <Check size={11} /> : <Copy size={11} />}
                  {copiedKey === 'local-mcp' ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
          </div>

          {/* Auth Mode */}
          <div className="space-y-1">
            <label className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>
              Authentication mode
            </label>
            <Combobox
              size="sm"
              value={authMode}
              options={AUTH_OPTIONS}
              disabled={busy}
              onChange={(v) => void updateConfig({ authMode: v })}
            />
          </div>

          {/* OAuth PIN & Static Bearer Token */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {showOAuth && (
              <div
                className="rounded-lg border p-2.5 space-y-1.5"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                    <KeyRound size={11} /> OAuth Approval PIN
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => status?.approvalPin && copy('pin', status.approvalPin)}
                      className="h-6 px-1.5 rounded border text-[10.5px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      {copiedKey === 'pin' ? <Check size={10} /> : <Copy size={10} />}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void rotatePin()}
                      title="Rotate PIN"
                      className="h-6 px-1.5 rounded border text-[10.5px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <RefreshCw size={10} />
                    </button>
                  </div>
                </div>
                <div className="font-mono text-[15px] font-bold tracking-[0.22em] select-all">
                  {formattedPin}
                </div>
                <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                  Enter this PIN when Claude, ChatGPT, or Gemini opens the VCORE OAuth approval screen.
                </div>
              </div>
            )}

            {showBearer && (
              <div
                className="rounded-lg border p-2.5 space-y-1.5"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    Static Bearer Token
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setShowToken((v) => !v)}
                      title={showToken ? 'Hide token' : 'Reveal token'}
                      className="h-6 px-1.5 rounded border text-[10.5px] inline-flex items-center hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      {showToken ? <EyeOff size={10} /> : <Eye size={10} />}
                    </button>
                    <button
                      type="button"
                      onClick={() => status?.bearerToken && copy('bearer', status.bearerToken)}
                      className="h-6 px-1.5 rounded border text-[10.5px] inline-flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      {copiedKey === 'bearer' ? <Check size={10} /> : <Copy size={10} />}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void rotateToken()}
                      title="Rotate token"
                      className="h-6 px-1.5 rounded border text-[10.5px] inline-flex items-center hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <RefreshCw size={10} />
                    </button>
                  </div>
                </div>
                <code className="font-mono text-[11px] block truncate select-all">
                  {showToken ? status?.bearerToken : '••••••••••••••••••••••••••••••••'}
                </code>
                <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                  Pass as <code>Authorization: Bearer &lt;token&gt;</code> for non-OAuth clients.
                </div>
              </div>
            )}
          </div>

          {/* Default Context & Upstream MCP */}
          <div className="space-y-2.5">
            <div className="space-y-1.5">
              <label className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>
                Default context target
              </label>
              <div
                className="inline-flex rounded-lg border p-0.5 text-[11px]"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                {(
                  [
                    ['auto', 'Auto (latest thread)'],
                    ['thread', 'Thread'],
                    ['workspace', 'Workspace folder'],
                  ] as const
                ).map(([val, lbl]) => {
                  const active = contextMode === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setContextModeDraft(val);
                        if (val === 'auto') {
                          void updateConfig({ defaultThreadId: null, defaultWorkspace: null }).then(() =>
                            setContextModeDraft(null),
                          );
                        } else if (val === 'thread') {
                          const firstId = status?.defaultThreadId || status?.threads?.[0]?.id || null;
                          if (firstId) {
                            void updateConfig({ defaultThreadId: firstId, defaultWorkspace: null }).then(() =>
                              setContextModeDraft(null),
                            );
                          }
                        } else if (val === 'workspace') {
                          if (!status?.defaultWorkspace) {
                            void updateConfig({ defaultThreadId: null, defaultWorkspace: 'user' }).then(() =>
                              setContextModeDraft(null),
                            );
                          } else {
                            setContextModeDraft(null);
                          }
                        }
                      }}
                      className="px-2.5 py-1 rounded-md font-medium transition-colors"
                      style={
                        active
                          ? { background: 'var(--bg-active)', color: 'var(--text)' }
                          : { color: 'var(--text-muted)' }
                      }
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>

              {contextMode === 'thread' && (
                <Combobox
                  size="sm"
                  searchable
                  placeholder="Choose a VCORE thread..."
                  value={status?.defaultThreadId ?? ''}
                  options={threadOptions}
                  disabled={busy}
                  onChange={(v) =>
                    void updateConfig({ defaultThreadId: v || null, defaultWorkspace: null }).then(() =>
                      setContextModeDraft(null),
                    )
                  }
                />
              )}

              {contextMode === 'workspace' && (
                <div className="pt-0.5">
                  <WorkspaceFootnote
                    value={status?.defaultWorkspace ?? null}
                    onChange={(key) =>
                      void updateConfig({
                        defaultThreadId: null,
                        defaultWorkspace: key,
                      }).then(() => setContextModeDraft(null))
                    }
                    threads={status?.threads ?? []}
                    variant="project"
                    appearance="pill"
                    disabled={busy}
                  />
                </div>
              )}

              <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                Tip: In any web chat, you can still say &quot;switch to thread &lt;name&gt;&quot; or &quot;switch to workspace &lt;folder&gt;&quot; anytime via <code>vcore_select_context</code>.
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <div className="min-w-0">
                <div className="text-[12px] font-medium">Proxy active VCORE MCP servers</div>
                <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                  Re-expose active local stdio and HTTP MCP servers installed in VCORE through this connector.
                </div>
              </div>
              <Switch
                checked={!!status?.exposeUpstreamMcp}
                disabled={busy}
                onCheckedChange={(v) => void updateConfig({ exposeUpstreamMcp: v })}
                ariaLabel="Proxy active VCORE MCP servers"
              />
            </div>
          </div>

          {/* Connected OAuth Clients */}
          <div className="space-y-1.5 pt-2 border-t" style={{ borderColor: 'var(--border-muted)' }}>
            <div className="text-[11.5px] font-semibold">
              Authorized AI clients ({status?.clients.length ?? 0})
            </div>
            {!status?.clients.length ? (
              <div className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
                No OAuth AI clients authorized yet. Paste the Public HTTPS URL into Claude, ChatGPT, or Gemini Connectors to connect.
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-muted)' }}>
                {status.clients.map((c) => (
                  <div key={c.id} className="py-1.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium truncate">{c.clientName}</div>
                      <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                        Last used {new Date(c.lastUsed).toLocaleString()}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void revokeClient(c.id)}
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
        </div>
      )}
    </div>
  );
}
