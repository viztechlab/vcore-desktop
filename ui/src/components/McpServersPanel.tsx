import {
  Activity, ArrowLeft, Blocks, CheckCircle2, ExternalLink, Key, Pencil,
  Plus, RefreshCw, Search, Share2, ShieldCheck, Trash2,
} from 'lucide-react';
import { FormEvent, useMemo, useState } from 'react';
import { McpServerDto, McpTemplateDto, ShareGrantDto, vcoreApi } from '../lib/api';
import { ShareResourceType, summarizeResourceShares } from './ShareDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { Combobox } from './ui/Combobox';
import { Switch } from './ui/Switch';

interface McpServersPanelProps {
  templates: McpTemplateDto[];
  servers: McpServerDto[];
  acpInfo: { protocolVersion: string; serverName: string; methods: string[] } | null;
  shares: ShareGrantDto[];
  onRefresh: () => Promise<void>;
  onShare: (target: { type: ShareResourceType; id: string; name: string }) => void;
  onNotice: (msg: string) => void;
}

type McpTab = 'enabled' | 'mine' | 'shared' | 'fallbacks' | 'catalog' | 'acp';

const CATEGORY_LABELS: Record<string, string> = {
  all: 'All',
  product: 'Project tools',
  project_tools: 'Project tools',
  cloud: 'Cloud',
  code: 'Code',
  databases: 'Databases',
  design: 'Design',
  ai: 'AI',
  communication: 'Communication',
  crm: 'Sales & CRM',
  analytics: 'Analytics',
  finance: 'Finance',
  more: 'More',
};

function categoryLabel(cat: string): string {
  return CATEGORY_LABELS[cat.toLowerCase()] || cat.charAt(0).toUpperCase() + cat.slice(1);
}

function hostOf(raw?: string | null): string {
  if (!raw) return '';
  try {
    return new URL(raw).host;
  } catch {
    return raw;
  }
}

function authBadgeStyle(t: McpTemplateDto): { label: string; bg: string; fg: string } {
  if (t.authType === 'oauth2' || t.authType === 'oauth2_pkce') {
    return { label: 'OAuth', bg: 'rgba(59, 130, 246, 0.14)', fg: '#60a5fa' };
  }
  if (t.authType === 'header' || t.authType === 'query' || t.authType === 'basic') {
    return {
      label: t.apiKeyRequired ? 'API Token' : 'Optional Token',
      bg: 'rgba(245, 158, 11, 0.14)',
      fg: '#fbbf24',
    };
  }
  return { label: 'No sign-in', bg: 'rgba(16, 185, 129, 0.14)', fg: '#34d399' };
}

function McpIconBox({ icon, name, size = 36 }: { icon?: string | null; name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (icon && !failed) {
    return (
      <img
        src={icon}
        alt={name}
        style={{ width: size, height: size, background: 'var(--bg)', borderColor: 'var(--border)' }}
        className="rounded-xl object-contain p-1.5 border shrink-0"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span
      style={{ width: size, height: size, background: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
      className="rounded-xl border inline-flex items-center justify-center font-bold text-xs shrink-0"
    >
      {(name[0] || 'M').toUpperCase()}
    </span>
  );
}

export function McpServersPanel({
  templates,
  servers,
  acpInfo,
  shares,
  onRefresh,
  onShare,
  onNotice,
}: McpServersPanelProps) {
  const [tab, setTab] = useState<McpTab>(servers.length === 0 ? 'catalog' : 'enabled');
  const [search, setSearch] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string } | null>(null);
  const [category, setCategory] = useState('all');
  const [authFilter, setAuthFilter] = useState('all');
  const [editing, setEditing] = useState<{
    mode: 'new' | 'edit' | 'template';
    id?: string;
    template?: McpTemplateDto;
    name: string;
    transport: string;
    role: string;
    url: string;
    command: string;
    argsText: string;
    token: string;
    headersText: string;
    notes: string;
    icon?: string | null;
    isActive: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [probingId, setProbingId] = useState<string | null>(null);

  const sharedSet = useMemo(() => {
    const s = new Set<string>();
    shares.filter((g) => g.resourceType === 'mcp_server').forEach((g) => s.add(g.resourceId));
    return s;
  }, [shares]);

  const categories = useMemo(() => {
    const set = new Set<string>(['all']);
    templates.forEach((t) => set.add(t.category || 'more'));
    return Array.from(set);
  }, [templates]);

  const filteredServers = useMemo(() => {
    let list = servers;
    if (tab === 'enabled') list = list.filter((s) => s.isActive);
    else if (tab === 'shared') list = list.filter((s) => sharedSet.has(s.id));
    else if (tab === 'fallbacks') list = list.filter((s) => s.role === 'FALLBACK');
    const q = search.trim().toLowerCase();
    if (q) list = list.filter((s) => `${s.name} ${s.url || ''} ${s.command || ''}`.toLowerCase().includes(q));
    return list;
  }, [servers, tab, search, sharedSet]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((t) => {
      if (category !== 'all' && t.category !== category) return false;
      if (authFilter === 'oauth2' && t.authType !== 'oauth2') return false;
      if (authFilter === 'token' && !['header', 'query', 'basic'].includes(t.authType)) return false;
      if (authFilter === 'none' && t.authType !== 'none') return false;
      if (q && !`${t.name} ${t.description} ${t.baseUrl || ''} ${t.category}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [templates, category, authFilter, search]);

  function openNewServer() {
    setEditing({
      mode: 'new',
      name: '',
      transport: 'streamable-http',
      role: 'MAIN',
      url: '',
      command: '',
      argsText: '',
      token: '',
      headersText: '',
      notes: '',
      icon: null,
      isActive: true,
    });
  }

  function openFromTemplate(t: McpTemplateDto) {
    setEditing({
      mode: 'template',
      template: t,
      name: t.name,
      transport: t.transport || 'streamable-http',
      role: 'MAIN',
      url: t.baseUrl || '',
      command: t.transport === 'stdio' ? `npx -y @modelcontextprotocol/server-${t.slug}` : '',
      argsText: '',
      token: '',
      headersText: '',
      notes: t.notes || t.description,
      icon: t.icon,
      isActive: true,
    });
  }

  function openEditServer(s: McpServerDto) {
    setEditing({
      mode: 'edit',
      id: s.id,
      name: s.name,
      transport: s.transport,
      role: s.role,
      url: s.url || '',
      command: s.command || '',
      argsText: (s.args || []).join(' '),
      token: '',
      headersText: '',
      notes: '',
      icon: `/assets/mcp-icons/${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.svg`,
      isActive: s.isActive,
    });
  }

  async function handleSaveEditor(e: FormEvent) {
    e.preventDefault();
    if (!editing || !editing.name.trim()) return;
    setSaving(true);
    try {
      let headers: Record<string, string> | undefined;
      if (editing.headersText.trim()) {
        headers = JSON.parse(editing.headersText);
      }
      if (editing.token.trim()) {
        headers = { ...(headers || {}), Authorization: `Bearer ${editing.token.trim()}` };
      }
      const args = editing.argsText.trim() ? editing.argsText.trim().split(/\s+/) : [];
      const isStdio = editing.transport === 'stdio';

      if (editing.mode === 'edit' && editing.id) {
        await vcoreApi.updateMcpServer(editing.id, {
          name: editing.name.trim(),
          transport: editing.transport,
          role: editing.role,
          url: isStdio ? undefined : editing.url.trim() || undefined,
          command: isStdio ? editing.command.trim() || undefined : undefined,
          args,
          headers,
          isActive: editing.isActive,
        });
      } else {
        await vcoreApi.createMcpServer({
          name: editing.name.trim(),
          transport: editing.transport,
          role: editing.role,
          url: isStdio ? undefined : editing.url.trim() || undefined,
          command: isStdio ? editing.command.trim() || undefined : undefined,
          args,
          headers,
        });
      }
      setEditing(null);
      setTab('enabled');
      await onRefresh();
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Failed to save MCP server');
    } finally {
      setSaving(false);
    }
  }

  // FULL-PAGE MCP SERVER EDITOR (Matching VCORE Cowork /mcp/new & /mcp/[id])
  if (editing) {
    const isStdio = editing.transport === 'stdio';
    return (
      <form onSubmit={handleSaveEditor} className="space-y-4">
        <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--border-muted)' }}>
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="h-8 px-3 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
              style={{ borderColor: 'var(--border)' }}
              onClick={() => setEditing(null)}
            >
              <ArrowLeft size={13} /> Back to MCP Servers
            </button>
            <McpIconBox icon={editing.icon} name={editing.name || 'MCP'} size={34} />
            <div>
              <h2 className="text-base font-semibold">
                {editing.mode === 'edit' ? `Edit MCP Server · ${editing.name}` : editing.mode === 'template' ? `Connect ${editing.name}` : 'New MCP Server'}
              </h2>
              {editing.template?.homepage && (
                <a href={editing.template.homepage} target="_blank" rel="noreferrer" className="text-[11px] flex items-center gap-1 hover:underline" style={{ color: 'var(--text-muted)' }}>
                  {hostOf(editing.template.homepage)} <ExternalLink size={10} />
                </a>
              )}
            </div>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="h-8 px-4 rounded-lg font-medium"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
          >
            {saving ? 'Saving…' : editing.mode === 'edit' ? 'Save Changes' : 'Add Integration'}
          </button>
        </div>

        {editing.notes && (
          <div className="p-3.5 rounded-xl border text-xs leading-relaxed" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
            {editing.notes}
          </div>
        )}

        <div className="p-4 rounded-xl border space-y-4" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="space-y-1 block">
              <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Server Name *</span>
              <input
                className="w-full h-8 px-2.5 rounded-lg border outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                placeholder="e.g. Linear, Cloudflare, GitHub"
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                required
              />
            </label>

            <div className="space-y-1">
              <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>Transport</span>
              <Combobox
                className="w-full"
                value={editing.transport}
                options={[
                  { value: 'streamable-http', label: 'Streamable HTTP', sublabel: 'Hosted / remote MCP endpoint' },
                  { value: 'sse', label: 'SSE', sublabel: 'Server-Sent Events' },
                  { value: 'stdio', label: 'Stdio Command', sublabel: 'Local subprocess (npx / uvx)' },
                ]}
                onChange={(v) => setEditing({ ...editing, transport: v })}
              />
            </div>

            <div className="space-y-1">
              <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>Role</span>
              <Combobox
                className="w-full"
                value={editing.role}
                options={[
                  { value: 'MAIN', label: 'Primary (MAIN)' },
                  { value: 'FALLBACK', label: 'Fallback Connector' },
                ]}
                onChange={(v) => setEditing({ ...editing, role: v })}
              />
            </div>
          </div>

          {!isStdio ? (
            <label className="space-y-1 block">
              <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Endpoint URL *</span>
              <input
                className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                placeholder="https://mcp.example.com/mcp"
                value={editing.url}
                onChange={(e) => setEditing({ ...editing, url: e.target.value })}
              />
            </label>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Command *</span>
                <input
                  className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none"
                  style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                  placeholder="npx"
                  value={editing.command}
                  onChange={(e) => setEditing({ ...editing, command: e.target.value })}
                />
              </label>
              <label className="space-y-1 block">
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Arguments (space-separated)</span>
                <input
                  className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none"
                  style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                  placeholder="-y @modelcontextprotocol/server-github"
                  value={editing.argsText}
                  onChange={(e) => setEditing({ ...editing, argsText: e.target.value })}
                />
              </label>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="space-y-1 block">
              <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>API Token / Bearer Secret (AES-256-GCM)</span>
              <input
                type="password"
                className="w-full h-8 px-2.5 rounded-lg border outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                placeholder={editing.template?.authType === 'oauth2' ? 'Optional personal access token' : 'Paste API token or leave blank…'}
                value={editing.token}
                onChange={(e) => setEditing({ ...editing, token: e.target.value })}
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Custom Headers (JSON optional)</span>
              <input
                className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                placeholder='{"x-api-key": "..."}'
                value={editing.headersText}
                onChange={(e) => setEditing({ ...editing, headersText: e.target.value })}
              />
            </label>
          </div>

          {editing.mode === 'edit' && (
            <div className="flex items-center justify-between pt-2 border-t" style={{ borderColor: 'var(--border-muted)' }}>
              <span>Server Active (enabled in agent runs)</span>
              <Switch checked={editing.isActive} onCheckedChange={(v) => setEditing({ ...editing, isActive: v })} />
            </div>
          )}
        </div>
      </form>
    );
  }

  return (
    <div className="space-y-4">
      {/* VCORE Header matching screenshot */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h2 className="text-base font-semibold tracking-tight">MCP Servers</h2>
          <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            Connect external tools via the Model Context Protocol. Browse the Official Catalog to add hosted vendor MCP integrations with OAuth or API tokens, or configure custom stdio/HTTP bridges.
          </p>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-60">
            <Search size={13} className="absolute left-2.5 top-2.5" style={{ color: 'var(--text-dim)' }} />
            <input
              className="w-full h-8 pl-8 pr-2.5 rounded-lg border outline-none text-xs"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              placeholder="Search integrations…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <button
            className="h-8 px-3.5 rounded-lg font-medium flex items-center gap-1.5 shrink-0"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            onClick={openNewServer}
          >
            <Plus size={13} /> New server
          </button>
        </div>
      </div>

      {/* Underline Tab Strip (Matching VCORE screenshot) */}
      <div className="flex flex-wrap items-center gap-5 border-b text-xs" style={{ borderColor: 'var(--border-muted)' }}>
        {(
          [
            ['enabled', 'Enabled', servers.filter((s) => s.isActive).length],
            ['mine', 'My MCP', servers.length],
            ['shared', 'Shared with me', servers.filter((s) => sharedSet.has(s.id)).length],
            ['fallbacks', 'Fallbacks', servers.filter((s) => s.role === 'FALLBACK').length],
            ['catalog', 'Official Catalog', templates.length],
            ['acp', 'Server ACP', acpInfo ? 1 : 0],
          ] as const
        ).map(([key, label, count]) => {
          const active = tab === key;
          return (
            <button
              key={key}
              className="pb-2.5 border-b-2 flex items-center gap-1.5 transition-colors -mb-[1px]"
              style={{
                borderBottomColor: active ? 'var(--accent)' : 'transparent',
                color: active ? 'var(--text)' : 'var(--text-muted)',
                fontWeight: active ? 600 : 400,
              }}
              onClick={() => setTab(key)}
            >
              <span>{label}</span>
              <span
                className="px-1.5 py-0.2 rounded-full text-[10px] font-mono"
                style={{
                  background: active ? 'var(--btn-primary-bg)' : 'var(--bg-subtle)',
                  color: active ? 'var(--btn-primary-fg)' : 'var(--text-dim)',
                }}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* TAB: OFFICIAL CATALOG (3-Column Grid with 150+ Official Hosted MCP Cards) */}
      {tab === 'catalog' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {categories.map((c) => {
                const active = category === c;
                return (
                  <button
                    key={c}
                    className="px-2.5 py-1 rounded-full text-[11px] border transition-colors"
                    style={{
                      background: active ? 'var(--btn-primary-bg)' : 'var(--bg-subtle)',
                      color: active ? 'var(--btn-primary-fg)' : 'var(--text-muted)',
                      borderColor: active ? 'var(--btn-primary-bg)' : 'var(--border)',
                    }}
                    onClick={() => setCategory(c)}
                  >
                    {categoryLabel(c)}
                  </button>
                );
              })}
            </div>
            <Combobox
              size="sm"
              className="w-36"
              value={authFilter}
              options={[
                { value: 'all', label: 'Auth: All' },
                { value: 'oauth2', label: 'OAuth' },
                { value: 'token', label: 'API Token' },
                { value: 'none', label: 'No sign-in' },
              ]}
              onChange={setAuthFilter}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredTemplates.map((t) => {
              const badge = authBadgeStyle(t);
              const host = hostOf(t.baseUrl) || hostOf(t.homepage) || t.transport;
              return (
                <div
                  key={t.id}
                  className="p-3.5 rounded-xl border flex flex-col justify-between gap-3 transition-colors hover:border-[var(--border-hover)]"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start gap-3">
                      <McpIconBox icon={t.icon} name={t.name} size={38} />
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-[13px] truncate">{t.name}</div>
                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                          <span
                            className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                            style={{ background: badge.bg, color: badge.fg }}
                          >
                            {badge.label}
                          </span>
                          <span
                            className="px-1.5 py-0.5 rounded text-[10px]"
                            style={{ background: 'var(--bg)', color: 'var(--text-dim)' }}
                          >
                            {categoryLabel(t.category)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <p className="text-[11px] line-clamp-2 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                      {t.description}
                    </p>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t gap-2" style={{ borderColor: 'var(--border-muted)' }}>
                    {t.homepage ? (
                      <a
                        href={t.homepage}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] font-mono truncate flex items-center gap-1 hover:underline"
                        style={{ color: 'var(--text-dim)' }}
                      >
                        <span className="truncate">{host}</span>
                        <ExternalLink size={10} className="shrink-0" />
                      </a>
                    ) : (
                      <span className="text-[11px] font-mono truncate" style={{ color: 'var(--text-dim)' }}>{host}</span>
                    )}
                    <button
                      className="h-7 px-3 rounded-lg font-medium shrink-0 border hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                      onClick={() => openFromTemplate(t)}
                    >
                      + Add
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB: SERVER ACP */}
      {tab === 'acp' && (
        <div className="p-4 rounded-xl border space-y-2" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
          {acpInfo ? (
            <>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-semibold">
                  <ShieldCheck size={15} style={{ color: 'var(--success)' }} />
                  <span>Agent Client Protocol (ACP) v{acpInfo.protocolVersion}</span>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--bg)', color: 'var(--success)' }}>Warm Pool Ready</span>
              </div>
              <div className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Server: {acpInfo.serverName} · Supported JSON-RPC Methods: {acpInfo.methods.join(', ')}
              </div>
            </>
          ) : (
            <div style={{ color: 'var(--text-muted)' }}>ACP capability handshake unavailable offline.</div>
          )}
        </div>
      )}

      {/* TABS: CONNECTED SERVERS (Enabled / My MCP / Shared / Fallbacks) */}
      {tab !== 'catalog' && tab !== 'acp' && (
        <div className="space-y-2">
          {filteredServers.length === 0 ? (
            <div className="p-8 rounded-xl border text-center space-y-2" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
              <Blocks size={22} className="mx-auto opacity-50" />
              <div className="font-medium">No MCP servers in this view</div>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Browse the Official Catalog ({templates.length} vendor integrations) or click New server to connect a custom stdio/HTTP bridge.
              </p>
              <button
                className="h-7 px-3 rounded-lg border hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
                onClick={() => setTab('catalog')}
              >
                Browse Official Catalog ({templates.length})
              </button>
            </div>
          ) : (
            filteredServers.map((s) => {
              const shareLabel = summarizeResourceShares(shares, 'mcp_server', s.id);
              const slugGuess = s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
              return (
                <div
                  key={s.id}
                  onClick={() => openEditServer(s)}
                  className="p-3.5 rounded-xl border cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors hover:border-[var(--border-hover)]"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <McpIconBox icon={`/assets/mcp-icons/${slugGuess}.svg`} name={s.name} size={36} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[13px] truncate">{s.name}</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--bg)', color: 'var(--text-muted)' }}>Custom</span>
                        {s.role === 'FALLBACK' && (
                          <span className="px-2 py-0.5 rounded-full text-[10px]" style={{ background: 'rgba(245,158,11,0.14)', color: '#fbbf24' }}>Fallback</span>
                        )}
                        {shareLabel !== 'Private' && (
                          <span className="px-2 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--btn-sec-bg)', color: 'var(--success)' }}>{shareLabel}</span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {s.transport.toUpperCase()} · {s.url || s.command || 'configured'}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <Switch
                      checked={s.isActive}
                      ariaLabel={`Enable ${s.name}`}
                      onCheckedChange={async (checked) => {
                        await vcoreApi.updateMcpServer(s.id, { isActive: checked });
                        await onRefresh();
                      }}
                    />
                    <button
                      className="h-7 px-2.5 rounded-lg border flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                      onClick={async () => {
                        setProbingId(s.id);
                        try {
                          const r = await vcoreApi.probeMcpServer(s.id);
                          onNotice(r.ok ? `Probed ${s.name}: healthy` : `Probe error (${s.name}): ${r.error}`);
                        } finally {
                          setProbingId(null);
                        }
                      }}
                    >
                      {probingId === s.id ? <RefreshCw size={11} className="animate-spin" /> : <Activity size={11} />} Probe
                    </button>
                    <button className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }} title="Share MCP" onClick={() => onShare({ type: 'mcp_server', id: s.id, name: s.name })}>
                      <Share2 size={11} />
                    </button>
                    <button className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }} title="Edit" onClick={() => openEditServer(s)}>
                      <Pencil size={11} />
                    </button>
                    <button
                      className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                      title="Delete"
                      onClick={() => setConfirmDelete({ id: s.id, name: s.name })}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {confirmDelete && (
        <ConfirmDialog
          variant="danger"
          title="Delete MCP server?"
          message={
            <>
              Are you sure you want to delete <span className="font-semibold text-[var(--text)]">{confirmDelete.name}</span>?
            </>
          }
          confirmText="Delete"
          onNo={() => setConfirmDelete(null)}
          onYes={async () => {
            await vcoreApi.deleteMcpServer(confirmDelete.id);
            await onRefresh();
          }}
        />
      )}
    </div>
  );
}
