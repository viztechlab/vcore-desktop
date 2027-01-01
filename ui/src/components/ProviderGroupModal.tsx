import { useCommittedRef } from '../lib/use-committed-ref';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, Layers, Loader2, RefreshCw, Search, Trash2, X } from 'lucide-react';
import {
  DiscoveredModelDto,
  ProviderDto,
  ProviderGroupDto,
  SyncModelInput,
  vcoreApi,
} from '../lib/api';
import { formatContextWindow } from './ModelPicker';
import { ProviderMark } from './ProviderMark';
import { Combobox } from './ui/Combobox';
import { AuthModeFields } from './AuthModeFields';
import { AntigravityCliNotice } from './AntigravityCliNotice';
import { CliAgentNotice } from './CliAgentNotice';
import { PROVIDER_CATALOG, cliAgentShortName, isCliAgentProvider, providerDefaultAuthMode, providerDefaultName } from '../lib/providerCatalog';
import type { AuthMode } from '../lib/providerCatalog';

const GROUP_PROVIDER_CATALOG = PROVIDER_CATALOG.filter((c) => c.value !== 'orchestrator');
const DEFAULT_GROUP_PROVIDER = 'opencode_go';

interface ProviderGroupModalProps {
  open: boolean;
  group: ProviderGroupDto | null;
  existingModels: ProviderDto[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  onRequestDelete?: (group: ProviderGroupDto) => void;
}

function generateSessionId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fallback
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function ProviderGroupModal({ open, group, existingModels, onClose, onSaved, onRequestDelete }: ProviderGroupModalProps) {
  const isEdit = Boolean(group);
  const [providerType, setProviderType] = useState<string>('opencode_go');
  const [name, setName] = useState('');
  const [cliDefaultMode, setCliDefaultMode] = useState('mcp');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [authMode, setAuthMode] = useState<AuthMode>('api_key');
  const [oauthAttemptId, setOauthAttemptId] = useState<string | null>(null);
  const [oauthAccount, setOauthAccount] = useState('');
  const [oauthExpiresAt, setOauthExpiresAt] = useState('');
  const [hasExistingOAuth, setHasExistingOAuth] = useState(false);
  const [clearOAuth, setClearOAuth] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discovered, setDiscovered] = useState<DiscoveredModelDto[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState('');
  const [removeMissing, setRemoveMissing] = useState(false);

  const existingModelsRef = useCommittedRef(existingModels);
  const groupRef = useCommittedRef(group);
  const groupId = group?.id ?? null;

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
    const currentGroup = groupRef.current;
    const currentModels = existingModelsRef.current;
    setError(null);
    setFilter('');
    setRemoveMissing(false);
    setOauthAttemptId(null);
    setClearOAuth(false);
    setCliDefaultMode(currentGroup?.cliDefaultMode ?? 'mcp');
    if (currentGroup) {
      setProviderType(currentGroup.providerType);
      setName(currentGroup.name);
      setBaseUrl(currentGroup.baseUrl || '');
      setApiKey('');
      setAuthMode(currentGroup.authMode === 'oauth' ? 'oauth' : 'api_key');
      setHasExistingOAuth(Boolean(currentGroup.hasOAuth));
      setOauthAccount(currentGroup.oauthAccount || '');
      setOauthExpiresAt(currentGroup.oauthExpiresAt || '');
      const preSelected = new Set(currentModels.map((m) => m.modelId));
      setSelectedIds(preSelected);
      setDiscovered(
        currentModels.map((m) => ({
          id: m.modelId,
          displayName: m.name !== m.modelId ? m.name : null,
          contextWindow: m.effectiveContextWindow ?? m.contextWindow ?? null,
          maxTokens: m.maxTokens ?? null,
          isVision: m.isVision,
          supportsPdf: m.supportsPdf,
          supportsAudio: m.supportsAudio,
          supportsVideo: m.supportsVideo,
          supportsImageGen: m.supportsImageGen,
          contextSource: m.contextWindow ? 'api' : m.effectiveContextWindow ? 'catalog' : 'unknown',
        })),
      );
    } else {
      const def = GROUP_PROVIDER_CATALOG.find((c) => c.value === DEFAULT_GROUP_PROVIDER) || GROUP_PROVIDER_CATALOG[0];
      setProviderType(def.value);
      setName(providerDefaultName(def.value));
      setBaseUrl(def.defaultUrl);
      setApiKey('');
      setAuthMode(providerDefaultAuthMode(def.value));
      setHasExistingOAuth(false);
      setOauthAccount('');
      setOauthExpiresAt('');
      setDiscovered([]);
      setSelectedIds(new Set());
    }
    }, 0);
    return () => window.clearTimeout(t);
  }, [existingModelsRef, groupRef, open, groupId]);

  const catEntry = useMemo(
    () =>
      GROUP_PROVIDER_CATALOG.find((c) => c.value === providerType) ||
      GROUP_PROVIDER_CATALOG.find((c) => c.value === 'custom') ||
      GROUP_PROVIDER_CATALOG[GROUP_PROVIDER_CATALOG.length - 1],
    [providerType],
  );

  const visibleModels = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return discovered;
    return discovered.filter(
      (m) => m.id.toLowerCase().includes(q) || (m.displayName || '').toLowerCase().includes(q),
    );
  }, [discovered, filter]);

  async function handleDiscover() {
    setError(null);
    setLoadingModels(true);
    try {
      const customHeaders: Record<string, string> | undefined =
        providerType === 'opencode_go'
          ? {
              ...group?.customHeaders,
              ...(group?.customHeaders?.['x-opencode-session']
                ? {}
                : { 'x-opencode-session': generateSessionId() }),
            }
          : group?.customHeaders || undefined;

      const res = await vcoreApi.discoverModels({
        providerType,
        baseUrl: baseUrl.trim() || catEntry.defaultUrl || undefined,
        apiKey: apiKey.trim() || undefined,
        groupId: group?.id,
        oauthAttemptId: authMode === 'oauth' && oauthAttemptId ? oauthAttemptId : undefined,
        customHeaders,
      });

      const list: DiscoveredModelDto[] =
        res.detailedModels && res.detailedModels.length > 0
          ? res.detailedModels
          : (res.models || []).map((id) => ({
              id,
              displayName: null,
              contextWindow: null,
              maxTokens: null,
              isVision: false,
              supportsPdf: false,
              supportsAudio: false,
              supportsVideo: false,
              supportsImageGen: false,
              contextSource: 'unknown',
            }));

      setDiscovered(list);
      if (!isEdit && list.length > 0 && selectedIds.size === 0) {
        // Select all discovered models by default only when reasonable size; otherwise let user pick.
        if (list.length <= 25) {
          setSelectedIds(new Set(list.map((m) => m.id)));
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load models from provider.');
    } finally {
      setLoadingModels(false);
    }
  }

  function toggleModel(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleSave() {
    setError(null);
    if (!name.trim()) {
      setError('Group name is required.');
      return;
    }
    if (authMode === 'oauth' && !oauthAttemptId && !hasExistingOAuth) {
      setError('Sign in with OAuth before saving this group, or switch authentication to API Key.');
      return;
    }
    const chosen: SyncModelInput[] = discovered
      .filter((m) => selectedIds.has(m.id))
      .map((m) => ({
        id: m.id,
        displayName: m.displayName || m.id,
        contextWindow: m.contextWindow ?? undefined,
        maxTokens: m.maxTokens ?? undefined,
        isVision: m.isVision,
        supportsPdf: m.supportsPdf,
        supportsAudio: m.supportsAudio,
        supportsVideo: m.supportsVideo,
        supportsImageGen: m.supportsImageGen,
      }));

    const customHeaders: Record<string, string> | undefined =
      providerType === 'opencode_go'
        ? {
            ...group?.customHeaders,
            ...(group?.customHeaders?.['x-opencode-session']
              ? {}
              : { 'x-opencode-session': generateSessionId() }),
          }
        : group?.customHeaders || undefined;

    setSaving(true);
    try {
      if (group) {
        await vcoreApi.updateProviderGroup(group.id, {
          name: name.trim(),
          providerType,
          cliDefaultMode: isCliAgentProvider(providerType) ? cliDefaultMode : undefined,
          apiType: catEntry.apiType,
          baseUrl: baseUrl.trim() || null,
          apiKey: apiKey.trim() || undefined,
          authMode,
          oauthAttemptId: authMode === 'oauth' && oauthAttemptId ? oauthAttemptId : undefined,
          clearOAuth: clearOAuth || undefined,
          customHeaders: customHeaders || null,
        });
        await vcoreApi.syncProviderGroup(group.id, {
          models: chosen,
          removeMissing,
        });
      } else {
        await vcoreApi.createProviderGroup({
          name: name.trim(),
          providerType,
          cliDefaultMode: isCliAgentProvider(providerType) ? cliDefaultMode : undefined,
          apiType: catEntry.apiType,
          baseUrl: baseUrl.trim() || catEntry.defaultUrl || null,
          apiKey: apiKey.trim() || undefined,
          authMode,
          oauthAttemptId: authMode === 'oauth' && oauthAttemptId ? oauthAttemptId : undefined,
          clearOAuth: clearOAuth || undefined,
          customHeaders: customHeaders || null,
          isActive: true,
          models: chosen,
        });
      }
      await onSaved();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save provider group.');
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.58)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isEdit ? 'Manage Provider Group' : 'New Provider Group'}
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border shadow-2xl text-xs"
        style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2">
            <Layers size={15} />
            <span className="text-sm font-semibold">
              {isEdit ? `Manage Group: ${group?.name}` : 'New Provider Group (Bulk Models)'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
          >
            <X size={15} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div
              className="px-3 py-2 rounded-lg border text-xs"
              style={{ borderColor: 'var(--error)', color: 'var(--error)', background: 'rgba(242,139,130,0.08)' }}
            >
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                Provider Type
              </label>
              <Combobox
                className="w-full"
                searchable
                value={providerType}
                options={GROUP_PROVIDER_CATALOG.map((c) => ({
                  value: c.value,
                  label: c.label,
                  sublabel: c.defaultUrl || c.apiType,
                  icon: <ProviderMark providerType={c.value} size={15} variant="plain" />,
                  badge: c.badge,
                }))}
                onChange={(val) => {
                  setProviderType(val);
                  const found = GROUP_PROVIDER_CATALOG.find((c) => c.value === val);
                  if (found && !isEdit) {
                    setBaseUrl(found.defaultUrl);
                    setName(providerDefaultName(found.value));
                  }
                  setAuthMode(providerDefaultAuthMode(val));
                  setOauthAttemptId(null);
                  setOauthAccount('');
                  setOauthExpiresAt('');
                  setHasExistingOAuth(false);
                  setClearOAuth(false);
                }}
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                Group Name
              </label>
              <input
                className="w-full h-8 px-2.5 rounded-lg border outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. OpenCode Go"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                Base URL
              </label>
              <input
                className="w-full h-8 px-2.5 rounded-lg border outline-none font-mono text-[11px]"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={catEntry.defaultUrl || 'https://api.example.com/v1'}
              />
            </div>
              <AuthModeFields
                providerType={providerType}
                authMode={authMode}
                onAuthModeChange={setAuthMode}
                apiKey={apiKey}
                onApiKeyChange={setApiKey}
                onClearApiKey={() => setApiKey('')}
                clearApiKey={false}
                hasExistingKey={isEdit && Boolean(group?.hasApiKey)}
                hasExistingOAuth={hasExistingOAuth}
                oauthAccount={oauthAccount || null}
                oauthExpiresAt={oauthExpiresAt || null}
                oauthAttemptId={oauthAttemptId}
                onOAuthAttemptChange={(attemptId, account, expiresAt) => {
                  setOauthAttemptId(attemptId);
                  if (account != null) setOauthAccount(account);
                  if (expiresAt != null) setOauthExpiresAt(expiresAt);
                  if (attemptId) setClearOAuth(false);
                }}
                onClearStoredOAuth={() => {
                  setHasExistingOAuth(false);
                  setOauthAccount('');
                  setOauthExpiresAt('');
                  setOauthAttemptId(null);
                  setClearOAuth(true);
                }}
                variant="modal"
              />
          </div>

          {open && isCliAgentProvider(providerType) && (() => {
            const short = cliAgentShortName(providerType);
            return (
              <>
                {providerType === 'antigravity' ? (
                  <AntigravityCliNotice active={open} />
                ) : (
                  <CliAgentNotice providerType={providerType} active={open} />
                )}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-muted)] bg-[var(--bg-subtle)] p-3 text-xs">
                  <div className="min-w-0 flex-1 basis-52">
                    <div className="font-semibold">Default execution mode</div>
                    <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                      Applies to models in this group. A manual choice in Context takes priority.
                      {cliDefaultMode === 'native'
                        ? ` Install ${short} and sign in on the workspace host.`
                        : ` Remote tool results are sent to local ${short}.`}
                      {cliDefaultMode === 'hybrid' && ' Native actions may bypass VCORE permissions.'}
                    </p>
                  </div>
                  <Combobox
                    ariaLabel={`Default ${short} execution mode`}
                    size="sm"
                    align="end"
                    value={cliDefaultMode}
                    disabled={saving}
                    onChange={setCliDefaultMode}
                    options={[
                      { value: 'mcp', label: 'VCORE MCP', badge: 'Recommended', sublabel: `Local ${short} with VCORE tools` },
                      { value: 'native', label: 'Native', sublabel: `${short} on the workspace host` },
                      { value: 'hybrid', label: 'Hybrid', sublabel: `Local ${short} with native and MCP tools` },
                    ]}
                  />
                </div>
              </>
            );
          })()}

          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              1 connection shared by all checked models. Changing authentication updates every model in this group.
            </div>
            <button
              type="button"
              onClick={() => void handleDiscover()}
              disabled={loadingModels}
              className="shrink-0 h-8 px-3 rounded-lg border font-medium inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50"
              style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
            >
              {loadingModels ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span>{loadingModels ? 'Loading…' : 'Load Models'}</span>
            </button>
          </div>

          {/* Model checklist */}
          <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
            <div className="flex items-center justify-between gap-2 px-3 py-2 border-b" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <Search size={13} className="shrink-0 text-[var(--text-dim)]" />
                <input
                  className="bg-transparent outline-none flex-1 min-w-0 text-xs"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Filter loaded models…"
                />
              </div>
              <span className="shrink-0 text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {selectedIds.size} selected
              </span>
              <button
                type="button"
                className="shrink-0 text-[11px] px-2 py-0.5 rounded hover:bg-[var(--bg-hover)]"
                onClick={() => setSelectedIds(new Set(visibleModels.map((m) => m.id)))}
              >
                Select all
              </button>
              <button
                type="button"
                className="shrink-0 text-[11px] px-2 py-0.5 rounded hover:bg-[var(--bg-hover)]"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear
              </button>
            </div>

            <div className="max-h-64 overflow-y-auto divide-y">
              {visibleModels.length === 0 ? (
                <div className="p-6 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {discovered.length === 0
                    ? 'Sign in or enter your API key, then click "Load Models" to fetch available models with auto context sizes.'
                    : 'No models match your filter.'}
                </div>
              ) : (
                visibleModels.map((m) => {
                  const checked = selectedIds.has(m.id);
                  const ctxLabel = formatContextWindow(m.contextWindow);
                  return (
                    <label
                      key={m.id}
                      className="flex items-center gap-2.5 px-3 py-2 cursor-pointer hover:bg-[var(--bg-hover)]"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleModel(m.id)}
                        className="accent-[var(--text)]"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="font-mono text-[11px] truncate">{m.id}</div>
                        {m.displayName && (
                          <div className="text-[10px] truncate" style={{ color: 'var(--text-dim)' }}>
                            {m.displayName}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {m.isVision && (
                          <span
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px]"
                            style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}
                            title="Vision capable"
                          >
                            <Eye size={10} />
                          </span>
                        )}
                        {m.supportsPdf && (
                          <span
                            className="px-1.5 py-0.5 rounded text-[9px] font-medium"
                            style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}
                            title="Native PDF input"
                          >
                            PDF
                          </span>
                        )}
                        {m.supportsAudio && (
                          <span
                            className="px-1.5 py-0.5 rounded text-[9px] font-medium"
                            style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}
                            title="Native audio input"
                          >
                            Audio
                          </span>
                        )}
                        {m.supportsVideo && (
                          <span
                            className="px-1.5 py-0.5 rounded text-[9px] font-medium"
                            style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}
                            title="Native video input"
                          >
                            Video
                          </span>
                        )}
                        {m.supportsImageGen && (
                          <span
                            className="px-1.5 py-0.5 rounded text-[9px] font-medium"
                            style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}
                            title="Can generate images"
                          >
                            Img
                          </span>
                        )}
                        {ctxLabel && (
                          <span
                            className="px-1.5 py-0.5 rounded text-[10px] font-mono border"
                            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                            title={`Context: ${m.contextWindow?.toLocaleString()} tokens (${m.contextSource})`}
                          >
                            {ctxLabel}
                          </span>
                        )}
                      </div>
                    </label>
                  );
                })
              )}
            </div>
          </div>

          {isEdit && (
            <label className="flex items-center gap-2 text-[11px] cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <input
                type="checkbox"
                checked={removeMissing}
                onChange={(e) => setRemoveMissing(e.target.checked)}
              />
              <span>Remove unchecked models from this group (unchecked models are kept by default).</span>
            </label>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t" style={{ borderColor: 'var(--border)' }}>
          <div>
            {isEdit && group && onRequestDelete && (
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  onClose();
                  onRequestDelete(group);
                }}
                className="h-8 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-40"
                style={{ borderColor: 'var(--error)', color: 'var(--error)', background: 'transparent' }}
              >
                <Trash2 size={12} />
                <span>Delete Group</span>
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="h-8 px-3 rounded-lg border text-xs disabled:opacity-40"
            style={{ borderColor: 'var(--border)', background: 'transparent' }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="h-8 px-4 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
          >
            {saving && <Loader2 size={13} className="animate-spin" />}
            <span>{isEdit ? 'Save & Sync Group' : `Create Group (${selectedIds.size})`}</span>
          </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
