import { effortFor, effortLabel, profileFor } from '../lib/thinking';
import { useEffect, useMemo, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  Activity, ArrowDown, ArrowUp, ChevronDown, Copy, Cpu, GitMerge, KeyRound,
  Layers, LayoutGrid, List, Pencil, Plus, RefreshCw, Search, Share2, Sparkles, Star, Trash2, Wrench, X,
} from 'lucide-react';
import {
  DiscoveredModelDto, ModelDefaultsDto, OrchestratorConfig, ProviderDto, ProviderGroupDto, ProviderTestResult, ProviderUpsertPayload, ShareGrantDto, ThinkingProfileDto, UserDto, vcoreApi,
} from '../lib/api';
import { Combobox } from './ui/Combobox';
import { ConfirmDialog } from './ConfirmDialog';
import { formatContextWindow } from './ModelPicker';
import { ProviderMark } from './ProviderMark';
import { ProviderGroupModal } from './ProviderGroupModal';
import { ShareDialog, summarizeResourceShares } from './ShareDialog';
import { PROVIDER_CATALOG, isCliAgentProvider, providerDefaultAuthMode, providerDefaultName, providerTypeLabel } from '../lib/providerCatalog';
import type { AuthMode } from '../lib/providerCatalog';
import { AuthModeFields } from './AuthModeFields';
import { AntigravityCliNotice } from './AntigravityCliNotice';
import { CliAgentNotice } from './CliAgentNotice';

type EditorTab = 'general' | 'fallback' | 'orchestrator' | 'headers' | 'multimodal' | 'params';

interface HeaderRow {
  name: string;
  value: string;
}

function generateSessionId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fall through to the manual UUIDv4 below
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function headerRowsFromObject(raw?: Record<string, string> | null): HeaderRow[] {
  if (!raw) return [];
  return Object.entries(raw)
    .filter(([k, v]) => k.trim() && v != null && String(v).trim())
    .map(([k, v]) => ({ name: k, value: String(v) }));
}

/** OpenCode Go requires x-opencode-session on every request; seed it when missing. */
function ensureGoSessionHeader(rows: HeaderRow[], providerType: string): HeaderRow[] {
  if (providerType !== 'opencode_go') return rows;
  const hasSession = rows.some(
    (h) => h.name.trim().toLowerCase() === 'x-opencode-session' && h.value.trim()
  );
  if (hasSession) return rows;
  return [
    ...rows.filter((h) => h.name.trim().toLowerCase() !== 'x-opencode-session'),
    { name: 'x-opencode-session', value: generateSessionId() },
  ];
}

function customHeadersObject(rows: HeaderRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const k = row.name.trim();
    const v = row.value.trim();
    if (!k || !v) continue;
    out[k] = v;
  }
  return out;
}

type PanelView = 'grouped' | 'detailed';
const VIEW_STORAGE_KEY = 'vcore.aiBackends.view';

function providerHost(baseUrl?: string | null): string {
  if (!baseUrl) return '';
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl.replace(/^[a-z]+:\/\//i, '').split('/')[0];
  }
}

function stripProviderPrefix(name: string, cardName: string): string {
  const n = (name || '').trim();
  const prefix = (cardName || '').trim();
  if (!n || !prefix) return n;
  if (n.toLowerCase().startsWith(prefix.toLowerCase())) {
    const rest = n.slice(prefix.length).replace(/^[\s\-·:|]+/, '').trim();
    if (rest) return rest;
  }
  return n;
}

type PillTone = 'success' | 'warning' | 'accent' | 'info' | 'neutral';

function CardPill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  const tones: Record<PillTone, CSSProperties> = {
    success: { background: 'color-mix(in srgb, var(--success) 15%, transparent)', color: 'var(--success)' },
    warning: { background: 'color-mix(in srgb, var(--warning) 15%, transparent)', color: 'var(--warning)' },
    accent: { background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' },
    info: { background: 'var(--btn-sec-bg)', color: 'var(--text)' },
    neutral: { background: 'var(--bg-active)', color: 'var(--text-muted)' },
  };
  return (
    <span className="max-w-[9.5rem] shrink-0 truncate rounded-full px-2 py-0.5 text-[10px] font-medium leading-none" style={tones[tone]}>
      {children}
    </span>
  );
}

interface GroupedCard {
  key: string;
  kind: 'group' | 'family';
  providerType: string;
  name: string;
  baseUrl?: string | null;
  apiType?: string | null;
  providers: ProviderDto[];
  hasApiKey: boolean;
  hasOAuth: boolean;
  oauthAccount?: string | null;
  authMode?: string | null;
  isActive: boolean;
  group?: ProviderGroupDto;
}

function AuthStatusPill({
  providerType,
  hasApiKey,
  hasOAuth,
  oauthAccount,
  authMode,
}: {
  providerType: string;
  hasApiKey: boolean;
  hasOAuth: boolean;
  oauthAccount?: string | null;
  authMode?: string | null;
}) {
  if ((authMode === 'oauth' || !hasApiKey) && hasOAuth) {
    return (
      <CardPill tone="success">{oauthAccount ? `OAuth · ${oauthAccount}` : 'OAuth signed in'}</CardPill>
    );
  }
  if (providerType === 'opencode_local') {
    return <CardPill tone="success">Local OpenCode CLI</CardPill>;
  }
  if (providerType === 'opencode_zen' && !hasApiKey) {
    return <CardPill tone="success">Free tier</CardPill>;
  }
  if (hasApiKey) return <CardPill tone="success">Key saved</CardPill>;
  if (providerType === 'opencode_go') return <CardPill tone="warning">Key needed</CardPill>;
  if (hasOAuth) {
    return (
      <CardPill tone="success">{oauthAccount ? `OAuth · ${oauthAccount}` : 'OAuth saved'}</CardPill>
    );
  }
  return null;
}

function backendAuthSuffix(p: ProviderDto): string {
  if (p.authMode === 'oauth' && p.hasOAuth) {
    return ` · OAuth${p.oauthAccount ? ` (${p.oauthAccount})` : ' signed in'}`;
  }
  if (p.hasOAuth && !p.hasApiKey) {
    return ` · OAuth saved${p.oauthAccount ? ` (${p.oauthAccount})` : ''}`;
  }
  if (p.providerType === 'opencode_local') return ' · Local OpenCode CLI';
  if (p.providerType === 'opencode_zen' && !p.hasApiKey) return ' · Free Public Keyless';
  if (p.hasApiKey) return ' · Encrypted Key';
  if (p.providerType === 'opencode_go') return ' · API key required';
  return '';
}

interface Props {
  serverOnline: boolean;
  providers: ProviderDto[];
  onProvidersChange: (next: ProviderDto[]) => void;
  users?: UserDto[];
  shares?: ShareGrantDto[];
  onSharesChange?: (next: ShareGrantDto[]) => void;
}

interface DraftState {
  id?: string;
  code: string;
  name: string;
  providerType: string;
  apiType: string;
  baseUrl: string;
  useFullUrl: boolean;
  modelId: string;
  apiKey: string;
  clearApiKey: boolean;
  copySecretsFrom: string;
  hasExistingKey: boolean;
  authMode: AuthMode;
  oauthAttemptId: string | null;
  oauthAccount: string;
  oauthExpiresAt: string;
  hasExistingOAuth: boolean;
  clearOAuth: boolean;
  isActive: boolean;
  isDefault: boolean;
  isVision: boolean;
  supportsPdf: boolean;
  supportsAudio: boolean;
  supportsVideo: boolean;
  supportsImageGen: boolean;
  /** True while context/caps/sampling/thinking follow the model catalog defaults. */
  defaultsAuto: boolean;
  visionProxyBackendId: string;
  pdfProxyBackendId: string;
  audioProxyBackendId: string;
  videoProxyBackendId: string;
  imageGenProxyBackendId: string;
  videoGenProxyBackendId: string;
  maxTokens: string;
  contextWindow: string;
  temperature: string;
  topP: string;
  seed: string;
  thinking: boolean;
  thinkingLevel: string;
  thinkingProfile: string;
  debugReasoning: boolean;
  fallbackBackendIds: string[];
  retryCount: number;
  timeoutMs: number;
  defaultInstruction: string;
  comments: string;
  customHeaders: HeaderRow[];
  orchestrator: OrchestratorConfig;
}

function emptyDraft(presetType = 'opencode_local'): DraftState {
  const meta = PROVIDER_CATALOG.find((p) => p.value === presetType) || PROVIDER_CATALOG[0];
  return {
    code: '',
    name: providerDefaultName(presetType),
    providerType: presetType,
    apiType: meta.apiType,
    baseUrl: meta.defaultUrl,
    useFullUrl: false,
    modelId: meta.placeholder,
    apiKey: '',
    clearApiKey: false,
    copySecretsFrom: '',
    hasExistingKey: false,
    authMode: providerDefaultAuthMode(presetType),
    oauthAttemptId: null,
    oauthAccount: '',
    oauthExpiresAt: '',
    hasExistingOAuth: false,
    clearOAuth: false,
    isActive: true,
    isDefault: false,
    isVision: false,
    supportsPdf: false,
    supportsAudio: false,
    supportsVideo: false,
    supportsImageGen: false,
    defaultsAuto: true,
    visionProxyBackendId: '',
    pdfProxyBackendId: '',
    audioProxyBackendId: '',
    videoProxyBackendId: '',
    imageGenProxyBackendId: '',
    videoGenProxyBackendId: '',
    maxTokens: '8192',
    contextWindow: '131072',
    temperature: '',
    topP: '',
    seed: '',
    thinking: false,
    thinkingLevel: '',
    thinkingProfile: '',
    debugReasoning: false,
    fallbackBackendIds: [],
    retryCount: 1,
    timeoutMs: 120000,
    defaultInstruction: '',
    comments: '',
    customHeaders:
      presetType === 'opencode_go'
        ? [{ name: 'x-opencode-session', value: generateSessionId() }]
        : [],
    orchestrator: {
      coordinatorBackendId: '',
      researchBackendId: '',
      coderBackendId: '',
      browserBackendId: '',
      verifierBackendId: '',
      maxParallelSubagents: 4,
      maxDepth: 2,
      autoPlan: true,
      allowSwarm: true,
      orchestratorPrompt: '',
    },
  };
}

function dtoToDraft(p: ProviderDto): DraftState {
  return {
    id: p.id,
    code: p.code || '',
    name: p.name,
    providerType: p.providerType,
    apiType: p.apiType,
    baseUrl: p.baseUrl || '',
    useFullUrl: p.useFullUrl,
    modelId: p.modelId,
    apiKey: '',
    clearApiKey: false,
    copySecretsFrom: '',
    hasExistingKey: p.hasApiKey,
    authMode: p.authMode === 'oauth' ? 'oauth' : 'api_key',
    oauthAttemptId: null,
    oauthAccount: p.oauthAccount || '',
    oauthExpiresAt: p.oauthExpiresAt || '',
    hasExistingOAuth: Boolean(p.hasOAuth),
    clearOAuth: false,
    isActive: p.isActive,
    isDefault: p.isDefault,
    isVision: p.isVision,
    supportsPdf: p.supportsPdf,
    supportsAudio: p.supportsAudio,
    supportsVideo: p.supportsVideo,
    supportsImageGen: p.supportsImageGen,
    defaultsAuto: false,
    visionProxyBackendId: p.visionProxyBackendId || '',
    pdfProxyBackendId: p.pdfProxyBackendId || '',
    audioProxyBackendId: p.audioProxyBackendId || '',
    videoProxyBackendId: p.videoProxyBackendId || '',
    imageGenProxyBackendId: p.imageGenProxyBackendId || '',
    videoGenProxyBackendId: p.videoGenProxyBackendId || '',
    maxTokens: p.maxTokens != null ? String(p.maxTokens) : '',
    contextWindow: p.contextWindow != null ? String(p.contextWindow) : '',
    temperature: p.temperature != null ? String(p.temperature) : '',
    topP: p.topP != null ? String(p.topP) : '',
    seed: p.seed != null ? String(p.seed) : '',
    thinking: p.thinking,
    thinkingLevel: p.thinkingLevel || '',
    thinkingProfile: p.thinkingProfile || '',
    debugReasoning: p.debugReasoning,
    fallbackBackendIds: p.fallbackBackendIds || [],
    retryCount: p.retryCount ?? 1,
    timeoutMs: p.timeoutMs ?? 120000,
    defaultInstruction: p.defaultInstruction || '',
    comments: p.comments || '',
    customHeaders: ensureGoSessionHeader(headerRowsFromObject(p.customHeaders), p.providerType),
    orchestrator: {
      coordinatorBackendId: p.orchestratorConfig?.coordinatorBackendId || '',
      researchBackendId: p.orchestratorConfig?.researchBackendId || '',
      coderBackendId: p.orchestratorConfig?.coderBackendId || '',
      browserBackendId: p.orchestratorConfig?.browserBackendId || '',
      verifierBackendId: p.orchestratorConfig?.verifierBackendId || '',
      maxParallelSubagents: p.orchestratorConfig?.maxParallelSubagents ?? 4,
      maxDepth: p.orchestratorConfig?.maxDepth ?? 2,
      autoPlan: p.orchestratorConfig?.autoPlan !== false,
      allowSwarm: p.orchestratorConfig?.allowSwarm !== false,
      orchestratorPrompt: p.orchestratorConfig?.orchestratorPrompt || '',
    },
  };
}

const EMPTY_USERS: UserDto[] = [];
const EMPTY_SHARES: ShareGrantDto[] = [];

export function AiBackendsPanel({ serverOnline, providers, onProvidersChange, users = EMPTY_USERS, shares = EMPTY_SHARES, onSharesChange }: Props) {
  const [search, setSearch] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'mine' | 'shared' | 'all'>('mine');
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [shareTarget, setShareTarget] = useState<{
    type: 'ai_backend' | 'ai_provider_group';
    id: string;
    name: string;
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ProviderDto | null>(null);
  const [groups, setGroups] = useState<ProviderGroupDto[]>([]);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<ProviderGroupDto | null>(null);
  const editingGroupModels = useMemo(
    () => (editingGroup ? providers.filter((p) => p.groupId === editingGroup.id) : []),
    [editingGroup, providers],
  );
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState<ProviderGroupDto | null>(null);
  const [refreshingFreeGroupId, setRefreshingFreeGroupId] = useState<string | null>(null);
  const [freeRefreshNotice, setFreeRefreshNotice] = useState<{
    groupId: string;
    ok: boolean;
    message: string;
  } | null>(null);
  const [tab, setTab] = useState<EditorTab>('general');
  const [profiles, setProfiles] = useState<ThinkingProfileDto[]>([]);
  const profile = draft && profileFor(draft, profiles);
  const [modelDefaults, setModelDefaults] = useState<ModelDefaultsDto | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<Array<{ id: string; displayName?: string | null }>>([]);
  const [discoveredQuery, setDiscoveredQuery] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const modelQuery = discoveredQuery.trim().toLowerCase();
  const filteredDiscoveredModels = modelQuery
    ? discoveredModels.filter(
        (m) =>
          m.id.toLowerCase().includes(modelQuery) ||
          (m.displayName || '').toLowerCase().includes(modelQuery)
      )
    : discoveredModels;
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ProviderTestResult>>({});
  const [liveResult, setLiveResult] = useState<ProviderTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [fallbackPick, setFallbackPick] = useState('');
  const [viewMode, setViewMode] = useState<PanelView>(() => {
    try {
      return localStorage.getItem(VIEW_STORAGE_KEY) === 'detailed' ? 'detailed' : 'grouped';
    } catch {
      return 'grouped';
    }
  });
  const [expandedCard, setExpandedCard] = useState<string | null>(null);
  const [collapsedDetailGroups, setCollapsedDetailGroups] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!serverOnline) return;
    vcoreApi.listThinkingProfiles().then(setProfiles).catch(() => undefined);
    vcoreApi.listProviderGroups().then(setGroups).catch(() => undefined);
  }, [serverOnline]);

  // Look up catalog/profile defaults for the model currently being edited.
  const draftProviderType = draft?.providerType ?? '';
  const draftModelId = draft?.modelId ?? '';
  const draftDefaultsAuto = draft?.defaultsAuto ?? false;
  const defaultsFetchKey = `${serverOnline ? 1 : 0}|${draftProviderType}|${draftModelId.trim()}`;
  const [prevDefaultsFetchKey, setPrevDefaultsFetchKey] = useState(defaultsFetchKey);
  if (prevDefaultsFetchKey !== defaultsFetchKey) {
    setPrevDefaultsFetchKey(defaultsFetchKey);
    if (!serverOnline || !draftProviderType || !draftModelId.trim()) setModelDefaults(null);
  }
  useEffect(() => {
    if (!serverOnline || !draftProviderType || !draftModelId.trim()) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      vcoreApi
        .modelDefaults(draftProviderType, draftModelId.trim())
        .then((d) => {
          if (!cancelled) setModelDefaults(d);
        })
        .catch(() => {
          if (!cancelled) setModelDefaults(null);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [serverOnline, draftProviderType, draftModelId]);

  // Apply defaults (context, output ceiling, capabilities, sampling, thinking)
  // while the draft is still on "auto". Editing any field switches to manual.
  const applyDefaultsKey = `${modelDefaults?.providerType ?? ''}|${modelDefaults?.modelId ?? ''}|${modelDefaults?.source ?? ''}|${draftDefaultsAuto ? 1 : 0}`;
  const [prevApplyDefaultsKey, setPrevApplyDefaultsKey] = useState('');
  if (prevApplyDefaultsKey !== applyDefaultsKey) {
    setPrevApplyDefaultsKey(applyDefaultsKey);
    if (modelDefaults) {
      setDraft((prev) => {
        if (!prev || !prev.defaultsAuto) return prev;
        if (prev.providerType !== modelDefaults.providerType) return prev;
        if (prev.modelId.trim().toLowerCase() !== modelDefaults.modelId.trim().toLowerCase()) return prev;
        const matched = modelDefaults.source !== 'unknown' || Boolean(modelDefaults.thinkingProfile);
        const next: DraftState = { ...prev };
        if (matched) {
          if (modelDefaults.contextWindow) next.contextWindow = String(modelDefaults.contextWindow);
          if (modelDefaults.maxTokens) next.maxTokens = String(modelDefaults.maxTokens);
          next.temperature = '';
          next.isVision = modelDefaults.isVision;
          next.supportsPdf = modelDefaults.supportsPdf;
          next.supportsAudio = modelDefaults.supportsAudio;
          next.supportsVideo = modelDefaults.supportsVideo;
          next.supportsImageGen = modelDefaults.supportsImageGen;
          next.thinkingProfile = '';
          next.thinkingLevel = modelDefaults.thinkingLevel || '';
          next.thinking = modelDefaults.thinking;
        } else {
          // No catalog/profile match: fall back to manual capability flags.
          next.temperature = '';
          next.isVision = false;
          next.supportsPdf = false;
          next.supportsAudio = false;
          next.supportsVideo = false;
          next.supportsImageGen = false;
          next.thinkingProfile = '';
          next.thinkingLevel = '';
          next.thinking = false;
        }
        return next;
      });
    }
  }

  const activeModelDefaults =
    draft &&
    modelDefaults &&
    modelDefaults.providerType === draft.providerType &&
    modelDefaults.modelId.trim().toLowerCase() === draft.modelId.trim().toLowerCase()
      ? modelDefaults
      : null;
  const hasModelDefaults = Boolean(
    activeModelDefaults &&
      (activeModelDefaults.source !== 'unknown' || activeModelDefaults.thinkingProfile),
  );

  async function refreshGroupsAndProviders() {
    await Promise.all([
      refreshList(),
      vcoreApi.listProviderGroups().then(setGroups).catch(() => undefined),
    ]);
  }

  const activeCount = useMemo(() => providers.filter((p) => p.isActive).length, [providers]);
  const myProvidersCount = useMemo(() => providers.filter((p) => !p.isSharedWithMe).length, [providers]);
  const sharedProvidersCount = useMemo(() => providers.filter((p) => Boolean(p.isSharedWithMe)).length, [providers]);

  const groupedCards = useMemo<GroupedCard[]>(() => {
    const q = search.trim().toLowerCase();
    const scopedProviders =
      scopeFilter === 'mine'
        ? providers.filter((p) => !p.isSharedWithMe)
        : scopeFilter === 'shared'
          ? providers.filter((p) => Boolean(p.isSharedWithMe))
          : providers;
    const scopedGroups =
      scopeFilter === 'mine'
        ? groups.filter((g) => !g.isSharedWithMe)
        : scopeFilter === 'shared'
          ? groups.filter((g) => Boolean(g.isSharedWithMe))
          : groups;
    const matchesQuery = (p: ProviderDto) =>
      `${p.name} ${p.providerType} ${p.modelId} ${p.code || ''}`.toLowerCase().includes(q);
    const cards: GroupedCard[] = [];
    const seenGroups = new Set<string>();

    for (const g of scopedGroups) {
      seenGroups.add(g.id);
      const all = scopedProviders.filter((p) => p.groupId === g.id);
      if (q && all.length === 0 && g.modelCount === 0) continue;
      const groupMatches = !q || `${g.name} ${g.providerType}`.toLowerCase().includes(q);
      const list = groupMatches ? all : all.filter(matchesQuery);
      if (q && !groupMatches && list.length === 0) continue;
      cards.push({
        key: `g:${g.id}`,
        kind: 'group',
        providerType: g.providerType,
        name: g.name,
        baseUrl: g.baseUrl ?? all[0]?.baseUrl ?? null,
        apiType: g.apiType,
        providers: list,
        hasApiKey: g.hasApiKey || list.some((p) => p.hasApiKey),
        hasOAuth: g.hasOAuth || all.some((p) => p.hasOAuth),
        oauthAccount: g.oauthAccount || all.find((p) => p.oauthAccount)?.oauthAccount || null,
        authMode:
          g.authMode === 'oauth' || all.some((p) => p.authMode === 'oauth')
            ? 'oauth'
            : g.authMode || 'api_key',
        isActive: g.isActive,
        group: g,
      });
    }

    // Defensive: providers whose group row is missing from the groups list.
    const orphanGroupIds = Array.from(
      new Set(scopedProviders.filter((p) => p.groupId && !seenGroups.has(p.groupId)).map((p) => p.groupId as string))
    );
    for (const gid of orphanGroupIds) {
      const all = scopedProviders.filter((p) => p.groupId === gid);
      const list = q ? all.filter(matchesQuery) : all;
      if (q && list.length === 0) continue;
      cards.push({
        key: `g:${gid}`,
        kind: 'group',
        providerType: all[0]?.providerType || 'custom',
        name: all[0]?.groupName || 'Provider group',
        baseUrl: all[0]?.baseUrl ?? null,
        apiType: all[0]?.apiType,
        providers: list,
        hasApiKey: list.some((p) => p.hasApiKey),
        hasOAuth: list.some((p) => p.hasOAuth),
        oauthAccount: list.find((p) => p.oauthAccount)?.oauthAccount || null,
        authMode: list.some((p) => p.authMode === 'oauth') ? 'oauth' : 'api_key',
        isActive: list.some((p) => p.isActive),
      });
    }

    const familyTypes = Array.from(
      new Set(scopedProviders.filter((p) => !p.groupId).map((p) => p.providerType))
    );
    for (const pt of familyTypes) {
      const all = scopedProviders.filter((p) => !p.groupId && p.providerType === pt);
      const label = providerTypeLabel(pt);
      const cardMatches = !q || label.toLowerCase().includes(q) || pt.toLowerCase().includes(q);
      const list = cardMatches ? all : all.filter(matchesQuery);
      if (q && !cardMatches && list.length === 0) continue;
      cards.push({
        key: `t:${pt}`,
        kind: 'family',
        providerType: pt,
        name: label,
        baseUrl: all[0]?.baseUrl ?? null,
        apiType: all[0]?.apiType,
        providers: list,
        hasApiKey: all.some((p) => p.hasApiKey),
        hasOAuth: all.some((p) => p.hasOAuth),
        oauthAccount: all.find((p) => p.oauthAccount)?.oauthAccount || null,
        authMode: all.some((p) => p.authMode === 'oauth') ? 'oauth' : 'api_key',
        isActive: all.some((p) => p.isActive),
      });
    }

    cards.sort((a, b) => {
      const aDefault = a.providers.some((p) => p.isDefault) ? 1 : 0;
      const bDefault = b.providers.some((p) => p.isDefault) ? 1 : 0;
      if (aDefault !== bDefault) return bDefault - aDefault;
      if (a.kind !== b.kind) return a.kind === 'group' ? -1 : 1;
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return cards;
  }, [groups, providers, search, scopeFilter]);

  function changeView(next: PanelView) {
    setViewMode(next);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // localStorage unavailable - keep the in-memory choice
    }
  }

  function toggleCard(key: string) {
    setExpandedCard((prev) => (prev === key ? null : key));
  }

  function startNewForProvider(providerType: string) {
    if (PROVIDER_CATALOG.some((p) => p.value === providerType)) {
      startNew(providerType);
      return;
    }
    const next = emptyDraft('custom');
    next.providerType = providerType;
    next.name = providerTypeLabel(providerType);
    next.modelId = '';
    next.baseUrl = '';
    setDraft(next);
    setTab('general');
    setDiscoveredModels([]);
    setDiscoveredQuery('');
    setLiveResult(null);
    setErrMsg(null);
  }

  const nonOrchestratorBackends = useMemo(
    () => providers.filter((p) => p.providerType !== 'orchestrator' && p.id !== draft?.id),
    [providers, draft?.id]
  );

  const otherActiveBackends = useMemo(
    () => providers.filter((p) => p.id !== draft?.id && p.isActive),
    [providers, draft?.id]
  );

  async function refreshList() {
    if (!serverOnline) return;
    onProvidersChange(await vcoreApi.listProviders());
  }

  async function handleRefreshFreeGroup(groupId: string) {
    if (!serverOnline || refreshingFreeGroupId) return;
    setRefreshingFreeGroupId(groupId);
    setFreeRefreshNotice(null);
    try {
      const res = await vcoreApi.refreshOpenCodeFreeGroup(groupId);
      const [nextProviders, nextGroups] = await Promise.all([
        vcoreApi.listProviders(),
        vcoreApi.listProviderGroups(),
      ]);
      onProvidersChange(nextProviders);
      setGroups(nextGroups);
      const parts = [`${res.total} free model${res.total === 1 ? '' : 's'}`];
      if (res.added > 0) parts.push(`+${res.added} new`);
      if (res.removed > 0) parts.push(`-${res.removed} removed`);
      setFreeRefreshNotice({
        groupId,
        ok: true,
        message: `Synced ${parts.join(' · ')}`,
      });
    } catch (e) {
      setFreeRefreshNotice({
        groupId,
        ok: false,
        message: e instanceof Error ? e.message : 'Failed to refresh OpenCode free models',
      });
    } finally {
      setRefreshingFreeGroupId(null);
    }
  }

  function startNew(presetType = 'opencode_local') {
    const next = emptyDraft(presetType);
    if (presetType === 'orchestrator' && providers.length > 0) {
      const firstReal = providers.find((p) => p.providerType !== 'orchestrator');
      if (firstReal) next.orchestrator.coordinatorBackendId = firstReal.id;
    }
    setDraft(next);
    setTab(presetType === 'orchestrator' ? 'orchestrator' : 'general');
    setDiscoveredModels([]);
    setDiscoveredQuery('');
    setLiveResult(null);
    setErrMsg(null);
  }

  function startEdit(p: ProviderDto) {
    setDraft(dtoToDraft(p));
    setTab('general');
    setDiscoveredModels([]);
    setDiscoveredQuery('');
    setLiveResult(null);
    setErrMsg(null);
  }

  function startDuplicate(p: ProviderDto) {
    const d = dtoToDraft(p);
    d.id = undefined;
    d.code = '';
    d.name = `${p.name} (Copy)`;
    d.isDefault = false;
    d.copySecretsFrom = p.id;
    setDraft(d);
    setTab('general');
    setErrMsg(null);
  }

  function buildPayload(d: DraftState): ProviderUpsertPayload {
    const customHeaders = customHeadersObject(d.customHeaders);
    const resolved = profileFor(d, profiles);
    const level = effortFor(resolved, d.thinkingLevel);
    return {
      code: d.code.trim() || undefined,
      name: d.name.trim(),
      providerType: d.providerType,
      apiType: d.apiType,
      baseUrl: d.baseUrl.trim() || undefined,
      useFullUrl: d.useFullUrl,
      modelId: d.providerType === 'orchestrator' ? d.modelId.trim() || 'orchestrator' : d.modelId.trim(),
      apiKey: d.apiKey.trim() || undefined,
      clearApiKey: d.clearApiKey || undefined,
      authMode: d.authMode,
      oauthAttemptId: d.authMode === 'oauth' && d.oauthAttemptId ? d.oauthAttemptId : undefined,
      clearOAuth: d.clearOAuth || undefined,
      copySecretsFrom: d.copySecretsFrom || undefined,
      isActive: d.isActive,
      isDefault: d.isDefault,
      isVision: d.isVision,
      supportsPdf: d.supportsPdf,
      supportsAudio: d.supportsAudio,
      supportsVideo: d.supportsVideo,
      supportsImageGen: d.supportsImageGen,
      visionProxyBackendId: d.visionProxyBackendId || undefined,
      pdfProxyBackendId: d.pdfProxyBackendId || undefined,
      audioProxyBackendId: d.audioProxyBackendId || undefined,
      videoProxyBackendId: d.videoProxyBackendId || undefined,
      imageGenProxyBackendId: d.imageGenProxyBackendId || undefined,
      videoGenProxyBackendId: d.videoGenProxyBackendId || undefined,
      maxTokens: d.maxTokens ? Number(d.maxTokens) : undefined,
      contextWindow: d.contextWindow ? Number(d.contextWindow) : undefined,
      temperature: d.temperature.trim() !== '' ? Number(d.temperature) : null,
      topP: d.topP.trim() !== '' ? Number(d.topP) : null,
      seed: d.seed.trim() !== '' ? Number(d.seed) : null,
      thinking: profiles.length ? Boolean(level && level !== 'off') : d.thinking,
      thinkingLevel: profiles.length ? level ?? '' : d.thinkingLevel,
      thinkingProfile: profiles.length ? (resolved?.code === d.thinkingProfile ? d.thinkingProfile : '') : d.thinkingProfile,
      debugReasoning: d.debugReasoning,
      fallbackBackendIds: d.fallbackBackendIds,
      retryCount: d.retryCount,
      timeoutMs: d.timeoutMs,
      defaultInstruction: d.defaultInstruction.trim() || undefined,
      comments: d.comments.trim() || undefined,
      customHeaders,
      orchestratorConfig: d.providerType === 'orchestrator' ? d.orchestrator : null,
    };
  }

  async function handleSave() {
    if (!draft) return;
    setErrMsg(null);
    const payload: ProviderUpsertPayload = buildPayload(draft);
    if (!payload.name) {
      setErrMsg('Backend name is required.');
      return;
    }
    if (draft.providerType === 'orchestrator' && !draft.orchestrator.coordinatorBackendId) {
      setErrMsg('Orchestrator requires a Coordinator backend.');
      setTab('orchestrator');
      return;
    }
    if (draft.authMode === 'oauth' && !draft.oauthAttemptId && !draft.hasExistingOAuth) {
      setErrMsg('Sign in with OAuth before saving this backend, or switch authentication to API Key.');
      return;
    }

    // Image Gen Tool is a gate: when a proxy is chosen it must be an active
    // backend that owns the capability too (Image Gen Tool on). The list only
    // offers capable backends; this catches a stale stored id.
    const imageGenProxyId = draft.imageGenProxyBackendId.trim();
    if (draft.supportsImageGen && imageGenProxyId) {
      const imageGenProxy = providers.find((p) => p.id === imageGenProxyId);
      if (
        !imageGenProxy ||
        !imageGenProxy.isActive ||
        imageGenProxy.providerType === 'orchestrator' ||
        !imageGenProxy.supportsImageGen
      ) {
        setErrMsg('Image Generation Proxy must be an active backend with Image Gen Tool enabled. Pick one from the list or leave Self.');
        setTab('multimodal');
        return;
      }
    }

    setSaving(true);
    try {
      if (draft.id) {
        await vcoreApi.updateProvider(draft.id, payload);
      } else {
        await vcoreApi.createProvider(payload);
      }
      await refreshList();
      setDraft(null);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to save backend');
    } finally {
      setSaving(false);
    }
  }

  async function handleDiscoverModels() {
    if (!draft || !serverOnline) return;
    setDiscovering(true);
    setErrMsg(null);
    try {
      const customHeaders = customHeadersObject(draft.customHeaders);
      const res = await vcoreApi.discoverModels({
        providerType: draft.providerType,
        baseUrl: draft.baseUrl.trim() || undefined,
        apiKey: draft.apiKey.trim() || undefined,
        backendId: draft.id,
        oauthAttemptId:
          draft.authMode === 'oauth' && draft.oauthAttemptId ? draft.oauthAttemptId : undefined,
        customHeaders: Object.keys(customHeaders).length ? customHeaders : undefined,
      });
      const detailed: DiscoveredModelDto[] | undefined = res.detailedModels;
      setDiscoveredModels(
        detailed && detailed.length > 0
          ? detailed.map((m) => ({ id: m.id, displayName: m.displayName }))
          : res.models.map((id) => ({ id }))
      );
      setDiscoveredQuery('');
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Model discovery failed');
    } finally {
      setDiscovering(false);
    }
  }

  async function handleTestRow(p: ProviderDto) {
    setTestingId(p.id);
    try {
      const r = await vcoreApi.testProvider(p.id);
      setTestResults((prev) => ({ ...prev, [p.id]: r }));
    } catch (e) {
      setTestResults((prev) => ({
        ...prev,
        [p.id]: { ok: false, modelId: p.modelId, latencyMs: 0, error: e instanceof Error ? e.message : 'Error' },
      }));
    } finally {
      setTestingId(null);
    }
  }

  async function handleTestDraft() {
    if (!draft) return;
    setErrMsg(null);
    setLiveResult(null);
    setTestingId('draft');
    try {
      let r: ProviderTestResult;
      if (draft.authMode === 'oauth') {
        if (draft.oauthAttemptId) {
          r = await vcoreApi.testLiveProvider(buildPayload(draft));
        } else if (draft.id && draft.hasExistingOAuth) {
          r = await vcoreApi.testProvider(draft.id);
        } else {
          setErrMsg('Sign in with OAuth first, then test the connection.');
          setTestingId(null);
          return;
        }
      } else {
        r =
          draft.id && !draft.apiKey.trim() && !draft.clearApiKey
            ? await vcoreApi.testProvider(draft.id)
            : await vcoreApi.testLiveProvider(buildPayload(draft));
      }
      setLiveResult(r);
    } catch (e) {
      setLiveResult({
        ok: false,
        modelId: draft.modelId,
        latencyMs: 0,
        error: e instanceof Error ? e.message : 'Connection failed',
      });
    } finally {
      setTestingId(null);
    }
  }

  function renderProxySelect(
    label: string,
    value: string,
    onChange: (val: string) => void,
    opts?: {
      /** Restrict selectable backends to ones that can own this capability. */
      capable?: (b: ProviderDto) => boolean;
      disabled?: boolean;
      selfLabel?: string;
      hint?: string;
      /** Override option text (e.g. mark a target whose gate will be enabled on save). */
      optionLabel?: (b: ProviderDto) => string;
      optionSublabel?: (b: ProviderDto) => string;
      /** Suffix for a stored proxy that no longer qualifies (still shown so it can be cleared). */
      invalidLabel?: string;
    },
  ) {
    const eligible = otherActiveBackends.filter(
      (b) => b.providerType !== 'orchestrator' && (!opts?.capable || opts.capable(b)),
    );
    const options = [
      { value: '', label: opts?.selfLabel || 'Self / None' },
      ...eligible.map((b) => ({
        value: b.id,
        label: opts?.optionLabel ? opts.optionLabel(b) : b.name,
        sublabel: opts?.optionSublabel ? opts.optionSublabel(b) : b.modelId,
      })),
    ];
    if (value && !eligible.some((b) => b.id === value)) {
      const stored = providers.find((b) => b.id === value);
      options.push({
        value,
        label: stored ? `${stored.name}${opts?.invalidLabel ? ` (${opts.invalidLabel})` : ''}` : value,
        sublabel: stored?.modelId,
      });
    }
    return (
      <div className="space-y-1">
        <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>{label}</span>
        <Combobox
          className="w-full"
          searchable
          value={value}
          onChange={onChange}
          disabled={opts?.disabled}
          options={options}
        />
        {opts?.hint && (
          <p className="text-[10.5px] leading-snug" style={{ color: 'var(--text-dim)' }}>{opts.hint}</p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header + Presets */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold tracking-tight">AI Backends &amp; Providers</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            OpenCode Zen Free default · Multi-model Orchestrator · Ordered Fallback chains · Multimodal proxy routing
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            className="h-8 px-3 rounded-lg text-xs font-medium border hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
            style={{ borderColor: 'var(--border)' }}
            onClick={() => startNew('orchestrator')}
          >
            <GitMerge size={13} /> New Orchestrator
          </button>
          <button
            className="h-8 px-3.5 rounded-lg text-xs font-medium flex items-center gap-1.5"
            style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
            onClick={() => {
              if (viewMode === 'grouped' && !draft) {
                setEditingGroup(null);
                setGroupModalOpen(true);
              } else {
                startNew('opencode_local');
              }
            }}
          >
            <Plus size={13} /> {viewMode === 'grouped' && !draft ? 'Add Provider' : 'Add AI Backend'}
          </button>
        </div>
      </div>

      {/* View switcher */}
      {!draft && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="AI backends view"
            className="inline-flex items-center gap-0.5 rounded-lg border p-0.5"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          >
            {(
              [
                { id: 'grouped' as PanelView, label: 'Grouped', icon: LayoutGrid },
                { id: 'detailed' as PanelView, label: 'Detailed', icon: List },
              ]
            ).map((item) => {
              const IconComp = item.icon;
              const active = viewMode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[11.5px] font-medium transition-colors"
                  style={
                    active
                      ? { background: 'var(--bg-elevated)', color: 'var(--text)', boxShadow: 'var(--oc-elevation-button)' }
                      : { background: 'transparent', color: 'var(--text-muted)' }
                  }
                  onClick={() => changeView(item.id)}
                >
                  <IconComp size={12.5} /> {item.label}
                </button>
              );
            })}
          </div>
          <span className="text-[11px]" style={{ color: 'var(--text-dim)' }}>
            {providers.length} backend{providers.length === 1 ? '' : 's'} · {activeCount} active
            {groups.length > 0 ? ` · ${groups.length} group${groups.length === 1 ? '' : 's'}` : ''}
          </span>
        </div>
      )}

      {/* Quick Presets Bar */}
      {!draft && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span style={{ color: 'var(--text-dim)' }}>Quick preset:</span>
          {[
            { id: 'opencode_local', label: 'OpenCode Free' },
            { id: 'opencode_zen', label: 'OpenCode Zen' },
            { id: 'opencode_go', label: 'OpenCode Go' },
            { id: 'anthropic', label: 'Anthropic' },
            { id: 'openai', label: 'OpenAI' },
            { id: 'gemini', label: 'Google Gemini' },
            { id: 'openrouter', label: 'OpenRouter' },
            { id: 'xai', label: 'xAI' },
            { id: 'deepseek', label: 'DeepSeek' },
            { id: 'groq', label: 'Groq' },
            { id: 'ollama', label: 'Ollama' },
            { id: 'custom', label: 'Custom' },
          ].map((preset) => (
            <button
              key={preset.id}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border hover:bg-[var(--bg-hover)] transition-colors"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
              onClick={() => startNew(preset.id)}
            >
              <ProviderMark providerType={preset.id} size={12} variant="plain" />
              <span>+ {preset.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Editor Card */}
      {draft ? (
        <div className="rounded-xl border overflow-hidden oc-surface-raised" style={{ borderColor: 'var(--border)' }}>
          <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}>
            <div className="flex items-center gap-2">
              <Cpu size={15} />
              <span className="text-xs font-semibold">{draft.id ? `Edit Backend · ${draft.name}` : 'Create AI Backend'}</span>
            </div>
            <button className="p-1 rounded-md hover:bg-[var(--bg-hover)]" onClick={() => setDraft(null)}>
              <X size={14} />
            </button>
          </div>

          {/* Editor Sub-tabs */}
          <div className="px-4 pt-2.5 pb-0 border-b flex flex-wrap gap-1 text-xs" style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}>
            {(
              [
                { id: 'general' as EditorTab, label: 'General & Model', icon: KeyRound },
                { id: 'fallback' as EditorTab, label: `Fallback & Retry (${draft.fallbackBackendIds.length})`, icon: Layers },
                ...(draft.providerType === 'orchestrator' ? [{ id: 'orchestrator' as EditorTab, label: 'Orchestrator Roles', icon: GitMerge }] : []),
                {
                  id: 'headers' as EditorTab,
                  label: `Custom Headers (${Object.keys(customHeadersObject(draft.customHeaders)).length})`,
                  icon: KeyRound,
                },
                { id: 'multimodal' as EditorTab, label: 'Multimodal & Proxies', icon: Sparkles },
                { id: 'params' as EditorTab, label: 'Sampling & Thinking', icon: Wrench },
              ]
            ).map((item) => {
              const IconComp = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className="px-3 py-1.5 rounded-t-lg flex items-center gap-1.5 border-b-2 transition-colors"
                  style={{
                    borderBottomColor: active ? 'var(--accent)' : 'transparent',
                    color: active ? 'var(--text)' : 'var(--text-muted)',
                    background: active ? 'var(--bg)' : 'transparent',
                  }}
                  onClick={() => setTab(item.id)}
                >
                  <IconComp size={12} /> {item.label}
                </button>
              );
            })}
          </div>

          <div className="p-4 space-y-4 text-xs" style={{ background: 'var(--bg)' }}>
            {tab === 'general' && (
              <div className="space-y-3.5">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <label className="space-y-1 block">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Display Name *</span>
                    <input
                      className="w-full h-8 px-2.5 rounded-lg border outline-none"
                      style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                      placeholder="e.g. OpenCode Zen · DeepSeek V4.1 Flash"
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Code (optional unique ID)</span>
                    <input
                      className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none"
                      style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                      placeholder="opencode-zen-free"
                      value={draft.code}
                      onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                    />
                  </label>
                  <div className="space-y-1">
                    <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>Provider Type</span>
                    <Combobox
                      className="w-full"
                      searchable
                      align="end"
                      value={draft.providerType}
                      options={PROVIDER_CATALOG.map((p) => ({
                        value: p.value,
                        label: p.label,
                        sublabel: p.defaultUrl || p.apiType,
                        icon: <ProviderMark providerType={p.value} size={15} variant="plain" />,
                        badge: p.badge,
                      }))}
                      onChange={(pt) => {
                        const meta = PROVIDER_CATALOG.find((x) => x.value === pt);
                        const presetNames = new Set(
                          PROVIDER_CATALOG.map((x) => providerDefaultName(x.value)).filter(Boolean),
                        );
                        const nextName =
                          !draft.id && (!draft.name.trim() || presetNames.has(draft.name.trim()))
                            ? providerDefaultName(pt)
                            : draft.name;
                        setDraft({
                          ...draft,
                          name: nextName,
                          providerType: pt,
                          apiType: meta?.apiType || draft.apiType,
                          baseUrl: meta?.defaultUrl ?? draft.baseUrl,
                          modelId: draft.id ? draft.modelId : meta?.placeholder || draft.modelId,
                          customHeaders: ensureGoSessionHeader(draft.customHeaders, pt),
                          authMode: providerDefaultAuthMode(pt),
                          oauthAttemptId: null,
                          oauthAccount: '',
                          oauthExpiresAt: '',
                          hasExistingOAuth: false,
                          clearOAuth: false,
                          ...(draft.id ? {} : { defaultsAuto: true, thinkingLevel: '', thinkingProfile: '' }),
                        });
                      }}
                    />
                  </div>
                </div>

                {draft.providerType === 'antigravity' && (
                  <AntigravityCliNotice active={draft.providerType === 'antigravity'} />
                )}
                {draft.providerType !== 'antigravity' && isCliAgentProvider(draft.providerType) && (
                  <CliAgentNotice providerType={draft.providerType} active />
                )}

                {draft.providerType !== 'orchestrator' && (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>Wire Protocol</span>
                        <Combobox
                          className="w-full"
                          value={draft.apiType}
                          options={[
                            { value: 'chat-completions', label: 'OpenAI Chat Completions', sublabel: '/chat/completions' },
                            { value: 'responses', label: 'OpenAI Responses', sublabel: '/responses' },
                            { value: 'messages', label: 'Anthropic Messages', sublabel: '/messages' },
                          ]}
                          onChange={(val) => setDraft({ ...draft, apiType: val })}
                        />
                      </div>
                      <label className="space-y-1 block md:col-span-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Base URL</span>
                          <label className="flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                            <input
                              type="checkbox"
                              checked={draft.useFullUrl}
                              onChange={(e) => setDraft({ ...draft, useFullUrl: e.target.checked })}
                            />
                            Use exact URL (skip path append)
                          </label>
                        </div>
                        <input
                          className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none"
                          style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                          placeholder="https://opencode.ai/inference/openai/v1"
                          value={draft.baseUrl}
                          onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 gap-3">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Model ID *</span>
                          <button
                            type="button"
                            className="text-[11px] flex items-center gap-1 hover:underline"
                            style={{ color: 'var(--text)' }}
                            onClick={handleDiscoverModels}
                            disabled={discovering}
                          >
                            <RefreshCw size={11} className={discovering ? 'animate-spin' : ''} />
                            {discovering ? 'Fetching…' : 'Fetch Models'}
                          </button>
                        </div>
                        <input
                          className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none"
                          style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                          placeholder="deepseek-v4.1-flash-free"
                          value={draft.modelId}
                          onChange={(e) => {
                            const value = e.target.value;
                            setDraft({ ...draft, modelId: value });
                            // Typing in Model ID filters the fetched model chips.
                            if (discoveredModels.length > 0) setDiscoveredQuery(value);
                          }}
                        />
                      </div>
                    </div>

                    <AuthModeFields
                        providerType={draft.providerType}
                        authMode={draft.authMode}
                        onAuthModeChange={(mode) => setDraft({ ...draft, authMode: mode })}
                        apiKey={draft.apiKey}
                        onApiKeyChange={(value) => setDraft({ ...draft, apiKey: value, clearApiKey: false })}
                        onClearApiKey={() => setDraft({ ...draft, clearApiKey: true, apiKey: '' })}
                        clearApiKey={draft.clearApiKey}
                        hasExistingKey={draft.hasExistingKey}
                        hasExistingOAuth={draft.hasExistingOAuth}
                        oauthAccount={draft.oauthAccount || null}
                        oauthExpiresAt={draft.oauthExpiresAt || null}
                        oauthAttemptId={draft.oauthAttemptId}
                        onOAuthAttemptChange={(attemptId, account, expiresAt) =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  oauthAttemptId: attemptId,
                                  oauthAccount: account ?? prev.oauthAccount,
                                  oauthExpiresAt: expiresAt ?? prev.oauthExpiresAt,
                                  clearOAuth: attemptId ? false : prev.clearOAuth,
                                }
                              : prev,
                          )
                        }
                        onClearStoredOAuth={() =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  hasExistingOAuth: false,
                                  oauthAccount: '',
                                  oauthExpiresAt: '',
                                  clearOAuth: true,
                                  oauthAttemptId: null,
                                }
                              : prev,
                          )
                        }
                        serverOnline={serverOnline}
                      />

                    {discoveredModels.length > 0 && (
                      <div className="p-2.5 rounded-lg border space-y-1.5" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          Discovered models ({filteredDiscoveredModels.length}
                          {filteredDiscoveredModels.length !== discoveredModels.length ? ` of ${discoveredModels.length}` : ''}) - click to select:
                        </div>
                        <input
                          className="w-full h-7 px-2 rounded-md border font-mono text-[11px] outline-none"
                          style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                          placeholder="Filter loaded models..."
                          value={discoveredQuery}
                          onChange={(e) => setDiscoveredQuery(e.target.value)}
                        />
                        <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                          {filteredDiscoveredModels.map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              title={m.displayName && m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id}
                              className="px-2 py-0.5 rounded-md font-mono text-[11px] border"
                              style={{
                                background: draft.modelId === m.id ? 'var(--btn-primary-bg)' : 'var(--bg)',
                                color: draft.modelId === m.id ? 'var(--btn-primary-fg)' : 'var(--text)',
                                borderColor: 'var(--border)',
                              }}
                              onClick={() => {
                                setDraft({ ...draft, modelId: m.id });
                                setDiscoveredQuery('');
                              }}
                            >
                              {m.displayName || m.id}
                            </button>
                          ))}
                          {filteredDiscoveredModels.length === 0 && (
                            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              No models match your filter.
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </>
                )}

                <div className="flex flex-wrap items-center gap-5 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={draft.isActive} onChange={(e) => setDraft({ ...draft, isActive: e.target.checked })} />
                    <span>Active</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={draft.isDefault} onChange={(e) => setDraft({ ...draft, isDefault: e.target.checked })} />
                    <span>Set as Default Workspace Backend</span>
                  </label>
                </div>
              </div>
            )}

            {tab === 'fallback' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1 block">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Primary Retry Count (0-10)</span>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      className="w-full h-8 px-2.5 rounded-lg border outline-none"
                      style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                      value={draft.retryCount}
                      onChange={(e) => setDraft({ ...draft, retryCount: Number(e.target.value) || 0 })}
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Request Timeout (ms)</span>
                    <input
                      type="number"
                      min={5000}
                      step={1000}
                      className="w-full h-8 px-2.5 rounded-lg border outline-none"
                      style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                      value={draft.timeoutMs}
                      onChange={(e) => setDraft({ ...draft, timeoutMs: Number(e.target.value) || 120000 })}
                    />
                  </label>
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    Ordered Fallback Chain (tried sequentially when primary + retries fail)
                  </div>
                  <div className="flex gap-2">
                    <Combobox
                      className="flex-1"
                      searchable
                      value={fallbackPick}
                      placeholder="Choose a fallback backend…"
                      options={[
                        { value: '', label: 'Choose a fallback backend…' },
                        ...nonOrchestratorBackends
                          .filter((b) => !draft.fallbackBackendIds.includes(b.id))
                          .map((b) => ({ value: b.id, label: b.name, sublabel: b.modelId })),
                      ]}
                      onChange={setFallbackPick}
                    />
                    <button
                      type="button"
                      className="px-3 h-8 rounded-lg text-xs font-medium"
                      style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                      onClick={() => {
                        if (!fallbackPick || draft.fallbackBackendIds.includes(fallbackPick)) return;
                        setDraft({ ...draft, fallbackBackendIds: [...draft.fallbackBackendIds, fallbackPick] });
                        setFallbackPick('');
                      }}
                    >
                      Add Fallback
                    </button>
                  </div>

                  {draft.fallbackBackendIds.length === 0 ? (
                    <div className="p-3 rounded-lg border text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}>
                      No fallback backends added. Add one above for automatic failover.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {draft.fallbackBackendIds.map((fid, idx) => {
                        const target = providers.find((x) => x.id === fid);
                        return (
                          <div key={fid} className="px-3 py-2 rounded-lg border flex items-center justify-between" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded" style={{ background: 'var(--bg)' }}>#{idx + 1}</span>
                              <span className="font-medium truncate">{target ? `${target.name} (${target.modelId})` : fid}</span>
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30"
                                disabled={idx === 0}
                                onClick={() => {
                                  const arr = [...draft.fallbackBackendIds];
                                  [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
                                  setDraft({ ...draft, fallbackBackendIds: arr });
                                }}
                              >
                                <ArrowUp size={12} />
                              </button>
                              <button
                                type="button"
                                className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30"
                                disabled={idx === draft.fallbackBackendIds.length - 1}
                                onClick={() => {
                                  const arr = [...draft.fallbackBackendIds];
                                  [arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]];
                                  setDraft({ ...draft, fallbackBackendIds: arr });
                                }}
                              >
                                <ArrowDown size={12} />
                              </button>
                              <button
                                type="button"
                                className="p-1 rounded hover:bg-[var(--bg-hover)]"
                                style={{ color: 'var(--error)' }}
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    fallbackBackendIds: draft.fallbackBackendIds.filter((x) => x !== fid),
                                  })
                                }
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'headers' && (
              <div className="space-y-3.5">
                <div>
                  <div className="flex flex-wrap items-start justify-between gap-2 mb-2">
                    <div>
                      <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        Custom HTTP Headers
                      </div>
                      <p className="text-[10.5px] leading-4 mt-0.5" style={{ color: 'var(--text-dim)' }}>
                        Sent on every upstream request for this backend (chat runs, model discovery and live tests).
                        Authorization / x-api-key / content-type always win on conflict.
                        {draft.providerType === 'opencode_go'
                          ? ' OpenCode Go requires x-opencode-session on every request.'
                          : draft.providerType === 'opencode_zen'
                            ? ' Useful for OpenCode Zen session or console headers.'
                            : ''}
                      </p>
                    </div>
                    <span
                      className="text-[10px] px-2 py-0.5 rounded-full border shrink-0"
                      style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                    >
                      {draft.providerType}
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    {draft.customHeaders.length === 0 && (
                      <div
                        className="px-2.5 py-3 rounded-lg border text-[11px] text-center"
                        style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
                      >
                        No custom headers yet.
                      </div>
                    )}
                    {draft.customHeaders.map((h, idx) => (
                      // oxlint-disable-next-line react/no-array-index-key -- editable header rows have no stable ID and keying by name would blur the input on each keystroke
                      <div key={idx} className="flex items-center gap-1.5">
                        <input
                          className="flex-1 min-w-0 h-8 px-2.5 rounded-lg border outline-none font-mono text-[11px]"
                          style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                          placeholder="Header name (e.g. x-opencode-session)"
                          value={h.name}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              customHeaders: draft.customHeaders.map((x, i) =>
                                i === idx ? { ...x, name: e.target.value } : x
                              ),
                            })
                          }
                        />
                        <input
                          className="flex-[2] min-w-0 h-8 px-2.5 rounded-lg border outline-none font-mono text-[11px]"
                          style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                          placeholder="Value"
                          value={h.value}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              customHeaders: draft.customHeaders.map((x, i) =>
                                i === idx ? { ...x, value: e.target.value } : x
                              ),
                            })
                          }
                        />
                        <button
                          type="button"
                          className="h-8 w-8 rounded-lg border flex items-center justify-center hover:bg-[var(--bg-hover)] shrink-0"
                          style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                          title="Remove header"
                          aria-label="Remove header"
                          onClick={() =>
                            setDraft({
                              ...draft,
                              customHeaders: draft.customHeaders.filter((_, i) => i !== idx),
                            })
                          }
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
                    <button
                      type="button"
                      className="h-7 px-2.5 rounded-lg border text-[11px] hover:bg-[var(--bg-hover)] flex items-center gap-1"
                      style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          customHeaders: [...draft.customHeaders, { name: '', value: '' }],
                        })
                      }
                    >
                      <Plus size={11} /> Add header
                    </button>
                    <button
                      type="button"
                      className="h-7 px-2.5 rounded-lg border text-[11px] hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                      title="Generate a stable x-opencode-session ID (required by OpenCode Go)"
                      onClick={() => {
                        const idValue = generateSessionId();
                        const ix = draft.customHeaders.findIndex(
                          (h) => h.name.trim().toLowerCase() === 'x-opencode-session'
                        );
                        setDraft({
                          ...draft,
                          customHeaders:
                            ix >= 0
                              ? draft.customHeaders.map((h, i) =>
                                  i === ix ? { ...h, value: idValue } : h
                                )
                              : [
                                  ...draft.customHeaders,
                                  { name: 'x-opencode-session', value: idValue },
                                ],
                        });
                      }}
                    >
                      Generate session ID
                    </button>
                  </div>
                </div>
              </div>
            )}

            {tab === 'orchestrator' && draft.providerType === 'orchestrator' && (
              <div className="space-y-3.5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1 md:col-span-2">
                    <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>Coordinator / Planner Backend *</span>
                    <Combobox
                      className="w-full"
                      searchable
                      value={draft.orchestrator.coordinatorBackendId}
                      placeholder="Select primary coordinator backend…"
                      options={[
                        { value: '', label: 'Select primary coordinator backend…' },
                        ...nonOrchestratorBackends.map((b) => ({ value: b.id, label: b.name, sublabel: b.modelId })),
                      ]}
                      onChange={(val) => setDraft({ ...draft, orchestrator: { ...draft.orchestrator, coordinatorBackendId: val } })}
                    />
                  </div>

                  {(
                    [
                      ['Research Subagent Backend', 'researchBackendId'],
                      ['Coder Subagent Backend', 'coderBackendId'],
                      ['Browser Agent Backend', 'browserBackendId'],
                      ['Verifier / QA Backend', 'verifierBackendId'],
                    ] as const
                  ).map(([label, key]) => (
                    <div key={key} className="space-y-1">
                      <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>{label}</span>
                      <Combobox
                        className="w-full"
                        searchable
                        value={draft.orchestrator[key] || ''}
                        options={[
                          { value: '', label: 'Inherit Coordinator' },
                          ...nonOrchestratorBackends.map((b) => ({ value: b.id, label: b.name, sublabel: b.modelId })),
                        ]}
                        onChange={(val) => setDraft({ ...draft, orchestrator: { ...draft.orchestrator, [key]: val || undefined } })}
                      />
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 items-end">
                  <label className="space-y-1 block">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Max Parallel Subagents</span>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      className="w-full h-8 px-2.5 rounded-lg border outline-none"
                      style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                      value={draft.orchestrator.maxParallelSubagents ?? 4}
                      onChange={(e) => setDraft({ ...draft, orchestrator: { ...draft.orchestrator, maxParallelSubagents: Number(e.target.value) || 4 } })}
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Max Nesting Depth</span>
                    <input
                      type="number"
                      min={1}
                      max={3}
                      className="w-full h-8 px-2.5 rounded-lg border outline-none"
                      style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                      value={draft.orchestrator.maxDepth ?? 2}
                      onChange={(e) => setDraft({ ...draft, orchestrator: { ...draft.orchestrator, maxDepth: Number(e.target.value) || 2 } })}
                    />
                  </label>
                  <label className="flex items-center gap-2 h-8 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.orchestrator.autoPlan !== false}
                      onChange={(e) => setDraft({ ...draft, orchestrator: { ...draft.orchestrator, autoPlan: e.target.checked } })}
                    />
                    <span>Auto-Plan</span>
                  </label>
                  <label className="flex items-center gap-2 h-8 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.orchestrator.allowSwarm !== false}
                      onChange={(e) => setDraft({ ...draft, orchestrator: { ...draft.orchestrator, allowSwarm: e.target.checked } })}
                    />
                    <span>Allow /swarm</span>
                  </label>
                </div>

                <label className="space-y-1 block">
                  <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Custom Orchestrator Directive</span>
                  <textarea
                    rows={3}
                    className="w-full p-2.5 rounded-lg border outline-none resize-y"
                    style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                    placeholder="Optional coordination instructions appended to system prompt…"
                    value={draft.orchestrator.orchestratorPrompt || ''}
                    onChange={(e) => setDraft({ ...draft, orchestrator: { ...draft.orchestrator, orchestratorPrompt: e.target.value } })}
                  />
                </label>
              </div>
            )}

            {tab === 'multimodal' && (
              <div className="space-y-4">
                <p className="text-[11px] leading-relaxed rounded-lg border p-2.5" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
                  Capabilities declare what media this backend accepts. <strong>Off</strong> = attachments of that kind are not processed (the model only gets an explicit note). <strong>On</strong> = delivered natively as content parts, or delegated to the matching proxy below when one is selected. Image Gen Tool is a tool gate: it registers <code>generate_image</code> (drawn by this backend when it can generate images, or by the Image Generation Proxy - any active backend with Image Gen Tool on).
                </p>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Native Model Capabilities</div>
                    {hasModelDefaults && activeModelDefaults ? (
                      draft.defaultsAuto ? (
                        <span className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                          {activeModelDefaults.source === 'catalog'
                            ? `Auto from catalog · ${activeModelDefaults.displayName || activeModelDefaults.modelId}`
                            : 'Auto from model family profile'}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="text-[10.5px] hover:underline"
                          style={{ color: 'var(--text-muted)' }}
                          onClick={() => setDraft({ ...draft, defaultsAuto: true })}
                        >
                          Reset to model defaults
                        </button>
                      )
                    ) : (
                      <span className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                        No catalog defaults - set manually
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
                    {(
                      [
                        ['Vision Input', 'isVision', 'Send attached images to the model natively.'],
                        ['Native PDF', 'supportsPdf', 'Send PDF files to the model natively.'],
                        ['Native Audio', 'supportsAudio', 'Send audio files to the model natively.'],
                        ['Native Video', 'supportsVideo', 'Send video files to the model natively.'],
                        ['Image Gen Tool', 'supportsImageGen', 'Registers the generate_image tool in every chat on this backend. Drawing runs on a backend that can generate images: this one when Image Gen Tool is on here, or the Image Generation Proxy below.'],
                      ] as const
                    ).map(([label, key, tip]) => (
                      <label key={key} title={tip} className="flex items-center gap-2 p-2 rounded-lg border cursor-pointer" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
                        <input
                          type="checkbox"
                          checked={draft[key]}
                          onChange={(e) => setDraft({ ...draft, [key]: e.target.checked, defaultsAuto: false })}
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-medium mb-2" style={{ color: 'var(--text-muted)' }}>
                    Media proxy delegation (proxy handles the modality instead of native input)
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {renderProxySelect('Vision Proxy Backend', draft.visionProxyBackendId, (v) => setDraft({ ...draft, visionProxyBackendId: v }), {
                      capable: (b) => b.isVision,
                      disabled: !draft.isVision,
                      selfLabel: 'Self - native image input',
                      invalidLabel: 'lacks Vision Input',
                      hint: draft.isVision
                        ? 'Leave Self to send attached images natively as image parts. Pick a vision-capable backend to describe images as text first - while selected the proxy always wins over native vision.'
                        : 'Turn Vision Input on first - while off, attached images only reach the model as a note and this proxy is ignored.',
                    })}
                    {renderProxySelect('PDF Proxy Backend', draft.pdfProxyBackendId, (v) => setDraft({ ...draft, pdfProxyBackendId: v }), {
                      capable: (b) => b.supportsPdf,
                      disabled: !draft.supportsPdf,
                      selfLabel: 'Self - native PDF input',
                      invalidLabel: 'lacks PDF input',
                      hint: draft.supportsPdf
                        ? 'Leave Self for native PDF content parts. Pick a PDF-capable backend to extract the document as text first (useful for text-only chat models).'
                        : 'Turn Native PDF on first - while off, attached PDFs only reach the model as a note and this proxy is ignored.',
                    })}
                    {renderProxySelect('Audio Transcription Proxy', draft.audioProxyBackendId, (v) => setDraft({ ...draft, audioProxyBackendId: v }), {
                      capable: (b) => b.supportsAudio,
                      disabled: !draft.supportsAudio,
                      selfLabel: 'Self - native audio input',
                      invalidLabel: 'lacks audio input',
                      hint: draft.supportsAudio
                        ? 'Leave Self for native audio parts. Pick an audio-capable backend to transcribe the recording as text first.'
                        : 'Turn Native Audio on first - while off, attached audio only reaches the model as a note and this proxy is ignored.',
                    })}
                    {renderProxySelect('Video Analysis Proxy', draft.videoProxyBackendId, (v) => setDraft({ ...draft, videoProxyBackendId: v }), {
                      capable: (b) => b.supportsVideo,
                      disabled: !draft.supportsVideo,
                      selfLabel: 'Self - native video input',
                      invalidLabel: 'lacks video input',
                      hint: draft.supportsVideo
                        ? 'Leave Self to send native video parts (models/gateways with video input, e.g. OpenRouter + Gemini). Pick a video-capable backend to describe the clip as text first.'
                        : 'Turn Native Video on first - while off, attached videos only reach the model as a note and this proxy is ignored.',
                    })}
                    {renderProxySelect(
                      'Image Generation Proxy',
                      draft.imageGenProxyBackendId,
                      (v) => setDraft({ ...draft, imageGenProxyBackendId: v }),
                      {
                        // No provider hardcoding: any active backend with
                        // Image Gen Tool (supportsImageGen) on can own image
                        // generation, so future drawing models appear here
                        // automatically.
                        capable: (b) => b.supportsImageGen,
                        disabled: !draft.supportsImageGen,
                        selfLabel: 'Self - this backend draws',
                        invalidLabel: 'Image Gen Tool is off - pick a capable backend',
                        hint: draft.supportsImageGen
                          ? 'Pictures are drawn by an active backend whose Image Gen Tool is on: pick it here, or leave Self when this backend draws itself. Backends with Image Gen Tool off are not listed.'
                          : 'Turn Image Gen Tool on first - without it the generate_image tool is never registered, whatever the proxy says.',
                      },
                    )}
                    {renderProxySelect('Video Generation Proxy', draft.videoGenProxyBackendId, (v) => setDraft({ ...draft, videoGenProxyBackendId: v }))}
                  </div>
                </div>
              </div>
            )}

            {tab === 'params' && (
              <div className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {draft.defaultsAuto && hasModelDefaults && activeModelDefaults
                      ? `Auto defaults from ${activeModelDefaults.source === 'catalog' ? 'models.dev catalog' : 'model family profile'}${
                          activeModelDefaults.reasoning || !activeModelDefaults.temperatureSupported
                            ? ' · sampling stays on the provider default'
                            : ''
                        }`
                      : hasModelDefaults
                        ? 'Manual values (edited or saved) - Reset restores the catalog defaults.'
                        : 'No catalog defaults for this model - fields are manual.'}
                  </div>
                  {hasModelDefaults && !draft.defaultsAuto && (
                    <button
                      type="button"
                      className="text-[10.5px] hover:underline"
                      style={{ color: 'var(--text-muted)' }}
                      onClick={() => setDraft({ ...draft, defaultsAuto: true })}
                    >
                      Reset to model defaults
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <label className="space-y-1 block">
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Context Window</span>
                    <input type="number" className="w-full h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} value={draft.contextWindow} onChange={(e) => setDraft({ ...draft, contextWindow: e.target.value, defaultsAuto: false })} placeholder="131072" />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Max Output Tokens</span>
                    <input type="number" className="w-full h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} value={draft.maxTokens} onChange={(e) => setDraft({ ...draft, maxTokens: e.target.value, defaultsAuto: false })} placeholder="8192" />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Temperature</span>
                    <input type="number" step="0.05" min="0" max="2" className="w-full h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} value={draft.temperature} onChange={(e) => setDraft({ ...draft, temperature: e.target.value, defaultsAuto: false })} placeholder={activeModelDefaults && !activeModelDefaults.temperatureSupported ? 'Not supported' : 'Provider default'} />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Top P</span>
                    <input type="number" step="0.05" min="0" max="1" className="w-full h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} value={draft.topP} onChange={(e) => setDraft({ ...draft, topP: e.target.value })} placeholder="Provider default" />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Seed</span>
                    <input type="number" className="w-full h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} value={draft.seed} onChange={(e) => setDraft({ ...draft, seed: e.target.value })} placeholder="Provider default" />
                  </label>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                  <div className="space-y-1">
                    <span className="text-[11px] block" style={{ color: 'var(--text-muted)' }}>Thinking Profile</span>
                    <Combobox
                      className="w-full"
                      value={profile?.code === draft.thinkingProfile ? draft.thinkingProfile : ''}
                      options={[
                        { value: '', label: 'Auto', sublabel: profileFor({ ...draft, thinkingProfile: '' }, profiles)?.name ?? 'No matching profile' },
                        ...profiles.map((pr) => ({ value: pr.code, label: pr.name, sublabel: pr.apiStyle })),
                      ]}
                      onChange={(val) => setDraft({ ...draft, thinkingProfile: val, thinkingLevel: '', defaultsAuto: false })}
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] block" style={{ color: 'var(--text-muted)' }}>Default Thinking Level</span>
                    <Combobox
                      className="w-full"
                      disabled={!profile}
                      placeholder="Not supported"
                      value={effortFor(profile ?? undefined, draft.thinkingLevel) ?? ''}
                      options={(profile?.levels ?? []).map(lvl => ({ value: lvl, label: effortLabel(lvl), badge: lvl === profile?.defaultLevel ? 'Default' : undefined }))}
                      onChange={(val) => setDraft({ ...draft, thinkingLevel: val, defaultsAuto: false })}
                    />
                  </div>
                  <label className="flex items-center gap-2 h-8 cursor-pointer">
                    <input type="checkbox" checked={draft.debugReasoning} onChange={(e) => setDraft({ ...draft, debugReasoning: e.target.checked })} />
                    <span>Log debug reasoning traces</span>
                  </label>
                </div>

                <label className="space-y-1 block">
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Default System Instruction</span>
                  <textarea rows={2} className="w-full p-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} value={draft.defaultInstruction} onChange={(e) => setDraft({ ...draft, defaultInstruction: e.target.value })} placeholder="Appended whenever this backend runs…" />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Notes / Comments</span>
                  <textarea rows={2} className="w-full p-2 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} value={draft.comments} onChange={(e) => setDraft({ ...draft, comments: e.target.value })} placeholder="Operator notes…" />
                </label>
              </div>
            )}

            {errMsg && (
              <div className="p-2.5 rounded-lg border text-xs" style={{ borderColor: 'var(--error)', color: 'var(--error)', background: 'var(--bg-subtle)' }}>
                {errMsg}
              </div>
            )}

            {liveResult && (
              <div className="p-2.5 rounded-lg border text-xs flex items-center justify-between gap-2" style={{ borderColor: liveResult.ok ? 'var(--success)' : 'var(--error)', background: 'var(--bg-subtle)' }}>
                <span className="truncate">
                  {liveResult.ok ? `OK (${liveResult.latencyMs}ms): ${liveResult.reply}` : `Failed (${liveResult.latencyMs}ms): ${liveResult.error}`}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t" style={{ borderColor: 'var(--border-muted)' }}>
              <button
                type="button"
                className="h-8 px-3 rounded-lg border text-xs flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
                onClick={handleTestDraft}
                disabled={testingId === 'draft'}
              >
                <Activity size={13} /> {testingId === 'draft' ? 'Testing…' : 'Test Live Connection'}
              </button>
              <div className="flex items-center gap-2">
                <button type="button" className="h-8 px-3 rounded-lg border text-xs hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }} onClick={() => setDraft(null)}>Cancel</button>
                <button
                  type="button"
                  className="h-8 px-4 rounded-lg text-xs font-medium"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                  onClick={handleSave}
                  disabled={saving}
                >
                  {saving ? 'Saving…' : draft.id ? 'Update Backend' : 'Save Backend'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div
            className="flex flex-wrap items-center gap-5 border-b text-xs"
            style={{ borderColor: 'var(--border-muted)' }}
          >
            {(
              [
                ['mine', 'My AI Backends', myProvidersCount],
                ['shared', 'Shared with me', sharedProvidersCount],
                ['all', 'All', providers.length],
              ] as const
            ).map(([k, lbl, cnt]) => {
              const active = scopeFilter === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setScopeFilter(k)}
                  className="pb-2.5 border-b-2 flex items-center gap-1.5 -mb-[1px] transition-colors"
                  style={{
                    borderBottomColor: active ? 'var(--accent)' : 'transparent',
                    color: active ? 'var(--text)' : 'var(--text-muted)',
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  <span>{lbl}</span>
                  <span
                    className="px-1.5 rounded-full text-[10px] font-mono"
                    style={{
                      background: active ? 'var(--btn-primary-bg)' : 'var(--bg-subtle)',
                      color: active ? 'var(--btn-primary-fg)' : 'var(--text-dim)',
                    }}
                  >
                    {cnt}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[14rem] max-w-[24rem]">
              <Search
                size={13}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-dim)' }}
              />
              <input
                className="w-full h-8 pl-7 pr-2.5 rounded-lg border text-xs outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                placeholder="Filter AI backends by name, provider, model ID…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            {viewMode === 'detailed' && (
              <button
                type="button"
                className="h-8 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
                onClick={() => {
                  setEditingGroup(null);
                  setGroupModalOpen(true);
                }}
              >
                <Layers size={13} />
                <span>New Group (Bulk)</span>
              </button>
            )}
          </div>

          {viewMode === 'grouped' ? (
            <div className="@container space-y-3">
              {groupedCards.length === 0 && (
                <p className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  No matching AI backends. Try another search or add a provider.
                </p>
              )}
              <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
                {!search.trim() && scopeFilter !== 'shared' && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingGroup(null);
                      setGroupModalOpen(true);
                    }}
                    className="group flex min-h-[152px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-4 text-center transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--text-muted)' }}
                  >
                    <span
                      className="flex size-10 items-center justify-center rounded-[10px] transition-colors"
                      style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-muted)', color: 'var(--text)' }}
                    >
                      <Plus size={18} />
                    </span>
                    <span className="text-[12.5px] font-medium" style={{ color: 'var(--text)' }}>
                      Add Provider
                    </span>
                    <span className="text-[10.5px]">Create a provider group with multiple models</span>
                  </button>
                )}

                {groupedCards.map((card) => {
                  const expanded = expandedCard === card.key;
                  const defaultProvider = card.providers.find((p) => p.isDefault);
                  const activeModels = card.providers.filter((p) => p.isActive).length;
                  const host = providerHost(card.baseUrl);
                  return (
                    <div
                      key={card.key}
                      className={`${expanded ? '@md:col-span-2' : ''} rounded-xl border transition-colors`}
                      style={{
                        borderColor: expanded ? 'var(--border-strong)' : 'var(--border)',
                        background: expanded ? 'var(--bg-elevated)' : 'var(--bg-subtle)',
                        boxShadow: expanded ? 'var(--oc-elevation-raised)' : undefined,
                      }}
                    >
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => toggleCard(card.key)}
                        className="flex w-full flex-col p-4 text-left"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <ProviderMark providerType={card.providerType} size={40} muted={!card.isActive} />
                          <span className="flex min-w-0 flex-wrap justify-end gap-1">
                            {defaultProvider && <CardPill tone="accent">Default</CardPill>}
                            {!card.isActive && <CardPill tone="neutral">Inactive</CardPill>}
                            <AuthStatusPill
                              providerType={card.providerType}
                              hasApiKey={card.hasApiKey}
                              hasOAuth={card.hasOAuth}
                              oauthAccount={card.oauthAccount}
                              authMode={card.authMode}
                            />
                            {card.kind === 'group' && <CardPill tone="info">Group</CardPill>}
                          </span>
                        </div>
                        <div className="mt-3 min-w-0">
                          <div
                            className="truncate text-[13.5px] font-semibold"
                            style={{ color: card.isActive ? 'var(--text)' : 'var(--text-muted)' }}
                            title={card.name}
                          >
                            {card.name}
                          </div>
                          <div
                            className="mt-0.5 truncate font-mono text-[10.5px]"
                            style={{ color: 'var(--text-muted)' }}
                            title={card.baseUrl || card.providerType}
                          >
                            {providerTypeLabel(card.providerType)}
                            {host ? ` · ${host}` : ''}
                          </div>
                        </div>
                        {!expanded && (
                          <div className="mt-2.5 flex flex-wrap gap-1">
                            {card.providers.slice(0, 2).map((p) => (
                              <span
                                key={p.id}
                                className="max-w-full truncate rounded-md px-1.5 py-0.5 font-mono text-[10px]"
                                style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}
                                title={p.modelId}
                              >
                                {p.modelId}
                              </span>
                            ))}
                            {card.providers.length > 2 && (
                              <span
                                className="rounded-md px-1.5 py-0.5 text-[10px]"
                                style={{ background: 'var(--bg-active)', color: 'var(--text-muted)' }}
                              >
                                +{card.providers.length - 2} more
                              </span>
                            )}
                          </div>
                        )}
                        <div className="mt-auto flex w-full flex-wrap items-center gap-x-2.5 gap-y-1 pt-3 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          <span className="inline-flex items-center gap-1 whitespace-nowrap">
                            <Layers size={12} /> {card.providers.length} model{card.providers.length === 1 ? '' : 's'}
                          </span>
                          {activeModels > 0 && (
                            <span className="inline-flex items-center gap-1 whitespace-nowrap">
                              <span className="inline-block size-1.5 rounded-full" style={{ background: 'var(--success)' }} />
                              {activeModels} active
                            </span>
                          )}
                          <ChevronDown
                            size={14}
                            className={`ml-auto shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`}
                          />
                        </div>
                      </button>

                      {expanded && (
                        <div className="space-y-2 border-t px-4 pb-4 pt-3" style={{ borderColor: 'var(--border-muted)' }}>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {card.kind === 'group' && card.group ? (
                              card.group.isSharedWithMe ? (
                                <CardPill tone="info">
                                  Shared by {card.group.ownerName || 'Host'}
                                </CardPill>
                              ) : (
                              <>
                                {card.providerType === 'opencode_local' && (
                                  <button
                                    type="button"
                                    disabled={refreshingFreeGroupId === card.group.id}
                                    className="inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[11px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-60"
                                    style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text)' }}
                                    onClick={() => card.group && handleRefreshFreeGroup(card.group.id)}
                                  >
                                    <RefreshCw
                                      size={11}
                                      className={refreshingFreeGroupId === card.group.id ? 'animate-spin' : ''}
                                    />
                                    {refreshingFreeGroupId === card.group.id ? 'Refreshing…' : 'Refresh free models'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                                  style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text)' }}
                                  onClick={() => {
                                    setEditingGroup(card.group || null);
                                    setGroupModalOpen(true);
                                  }}
                                >
                                  <RefreshCw size={11} /> Manage group &amp; models
                                </button>
                                {onSharesChange && (
                                  <button
                                    type="button"
                                    className="inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                                    style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text)' }}
                                    onClick={() =>
                                      card.group &&
                                      setShareTarget({
                                        type: 'ai_provider_group',
                                        id: card.group.id,
                                        name: card.group.name,
                                      })
                                    }
                                  >
                                    <Share2 size={11} />{' '}
                                    {summarizeResourceShares(shares, 'ai_provider_group', card.group.id) === 'Private'
                                      ? 'Share group'
                                      : summarizeResourceShares(shares, 'ai_provider_group', card.group.id)}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] hover:bg-[var(--bg-hover)]"
                                  style={{ color: 'var(--error)' }}
                                  onClick={() => card.group && setConfirmDeleteGroup(card.group)}
                                >
                                  <Trash2 size={11} /> Delete group
                                </button>
                              </>
                              )
                            ) : card.providers.every((p) => p.isSharedWithMe) ? (
                              <CardPill tone="info">
                                Shared by {card.providers[0]?.ownerName || 'Host'}
                              </CardPill>
                            ) : (
                              <button
                                type="button"
                                className="inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                                style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text)' }}
                                onClick={() => startNewForProvider(card.providerType)}
                              >
                                <Plus size={11} /> Add model
                              </button>
                            )}
                            <span className="ml-auto truncate text-[10.5px] font-mono" style={{ color: 'var(--text-dim)' }}>
                              {card.apiType || card.providerType}
                              {card.group?.customHeaders
                                ? ` · ${Object.keys(card.group.customHeaders).length} headers`
                                : ''}
                            </span>
                          </div>

                          {card.group && freeRefreshNotice?.groupId === card.group.id && (
                            <div
                              className="rounded-md border px-2.5 py-1.5 text-[11px]"
                              style={{
                                borderColor: freeRefreshNotice.ok ? 'var(--border)' : 'var(--error)',
                                background: 'var(--bg-subtle)',
                                color: freeRefreshNotice.ok ? 'var(--success)' : 'var(--error)',
                              }}
                            >
                              {freeRefreshNotice.message}
                            </div>
                          )}

                          {card.providers.length === 0 ? (
                            <p className="py-3 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              No models in this provider yet.
                            </p>
                          ) : (
                            <div className="space-y-1.5">
                              {card.providers.map((p) => {
                                const tr = testResults[p.id];
                                const isTesting = testingId === p.id;
                                const ctx = formatContextWindow(p.effectiveContextWindow ?? p.contextWindow);
                                const displayName = stripProviderPrefix(p.name, card.name);
                                const subtitleParts = [
                                  p.modelId && p.modelId !== displayName ? p.modelId : '',
                                  ctx || '',
                                ].filter(Boolean);
                                const ghostBtn =
                                  'inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text)]';
                                return (
                                  <div
                                    key={p.id}
                                    className="flex min-w-0 items-center gap-2.5 rounded-lg border px-2.5 py-2"
                                    style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="flex min-w-0 items-center gap-1.5">
                                        <span
                                          className="truncate text-[12px] font-medium"
                                          style={{ color: p.isActive ? 'var(--text)' : 'var(--text-muted)' }}
                                        >
                                          {displayName || p.modelId}
                                        </span>
                                        {p.isDefault && <CardPill tone="accent">Default</CardPill>}
                                        {!p.isActive && <CardPill tone="neutral">Inactive</CardPill>}
                                        {p.isSharedWithMe ? (
                                          <CardPill tone="info">
                                            Shared by {p.ownerName || 'Host'}
                                          </CardPill>
                                        ) : (
                                          summarizeResourceShares(shares, 'ai_backend', p.id) !== 'Private' && (
                                            <CardPill tone="info">
                                              {summarizeResourceShares(shares, 'ai_backend', p.id)}
                                            </CardPill>
                                          )
                                        )}
                                        {p.isVision && <CardPill tone="info">Vision</CardPill>}
                                        {(p.authMode === 'oauth' || (!p.hasApiKey && p.hasOAuth)) && p.hasOAuth && (
                                          <CardPill tone="success">
                                            {p.oauthAccount ? `OAuth · ${p.oauthAccount}` : 'OAuth'}
                                          </CardPill>
                                        )}
                                      </div>
                                      <div className="truncate font-mono text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                                        {subtitleParts.join(' · ') || p.providerType}
                                      </div>
                                      {tr && (
                                        <div
                                          className="truncate text-[10.5px]"
                                          style={{ color: tr.ok ? 'var(--success)' : 'var(--error)' }}
                                        >
                                          {tr.ok ? `Healthy (${tr.latencyMs}ms): ${tr.reply}` : `Error: ${tr.error}`}
                                        </div>
                                      )}
                                    </div>
                                    <div className="flex shrink-0 items-center gap-0.5">
                                      <button
                                        type="button"
                                        className="h-7 rounded-md border px-2 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                                        style={{ borderColor: 'var(--border-muted)', color: 'var(--text)' }}
                                        onClick={() => handleTestRow(p)}
                                        disabled={isTesting}
                                      >
                                        {isTesting ? 'Testing…' : 'Test'}
                                      </button>
                                      {!p.isSharedWithMe && !p.isDefault && (
                                        <button
                                          type="button"
                                          className={ghostBtn}
                                          title="Set as Default"
                                          aria-label="Set as Default"
                                          onClick={async () => {
                                            await vcoreApi.updateProvider(p.id, { isDefault: true });
                                            await refreshList();
                                          }}
                                        >
                                          <Star size={13} />
                                        </button>
                                      )}
                                      {!p.isSharedWithMe && onSharesChange && (
                                        <button
                                          type="button"
                                          className={ghostBtn}
                                          title="Share Backend"
                                          aria-label="Share Backend"
                                          onClick={() =>
                                            setShareTarget({ type: 'ai_backend', id: p.id, name: p.name })
                                          }
                                        >
                                          <Share2 size={13} />
                                        </button>
                                      )}
                                      {!p.isSharedWithMe && (
                                        <button
                                          type="button"
                                          className={ghostBtn}
                                          title="Edit"
                                          aria-label="Edit"
                                          onClick={() => startEdit(p)}
                                        >
                                          <Pencil size={13} />
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="@container space-y-3">
              {groupedCards.length === 0 ? (
                <p className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  No matching AI backends. Use the quick presets above to add one.
                </p>
              ) : (
                groupedCards.map((card) => {
                  const defaultProvider = card.providers.find((p) => p.isDefault);
                  const host = providerHost(card.baseUrl);
                  const isCollapsed = Boolean(collapsedDetailGroups[card.key]);
                  const toggleDetailGroup = () =>
                    setCollapsedDetailGroups((prev) => ({ ...prev, [card.key]: !prev[card.key] }));
                  return (
                    <section
                      key={card.key}
                      className="overflow-hidden rounded-xl border"
                      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                    >
                      <div
                        className={`flex flex-wrap items-center gap-2.5 px-3 py-2.5 ${isCollapsed ? '' : 'border-b'}`}
                        style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-elevated)' }}
                      >
                        <button
                          type="button"
                          aria-expanded={!isCollapsed}
                          onClick={toggleDetailGroup}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <ChevronDown
                            size={14}
                            className={`shrink-0 transition-transform ${isCollapsed ? '-rotate-90' : ''}`}
                            style={{ color: 'var(--text-muted)' }}
                          />
                          <ProviderMark providerType={card.providerType} size={30} muted={!card.isActive} />
                          <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span
                                className="truncate text-[13px] font-semibold"
                                style={{ color: card.isActive ? 'var(--text)' : 'var(--text-muted)' }}
                                title={card.name}
                              >
                                {card.name}
                              </span>
                              {defaultProvider && <CardPill tone="accent">Default</CardPill>}
                              {!card.isActive && <CardPill tone="neutral">Inactive</CardPill>}
                              <AuthStatusPill
                                providerType={card.providerType}
                                hasApiKey={card.hasApiKey}
                                hasOAuth={card.hasOAuth}
                                oauthAccount={card.oauthAccount}
                                authMode={card.authMode}
                              />
                              {card.kind === 'group' && <CardPill tone="info">Group</CardPill>}
                            </div>
                            <div
                              className="truncate font-mono text-[10.5px]"
                              style={{ color: 'var(--text-muted)' }}
                              title={card.baseUrl || card.providerType}
                            >
                              {providerTypeLabel(card.providerType)}
                              {host ? ` · ${host}` : ''}
                              {` · ${card.providers.length} model${card.providers.length === 1 ? '' : 's'}`}
                              {card.apiType ? ` · ${card.apiType}` : ''}
                            </div>
                          </div>
                        </button>
                        <div className="flex shrink-0 items-center gap-1">
                          {card.kind === 'group' && card.group ? (
                            <>
                              <button
                                type="button"
                                className="inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                                style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text)' }}
                                onClick={() => {
                                  setEditingGroup(card.group || null);
                                  setGroupModalOpen(true);
                                }}
                              >
                                <RefreshCw size={11} /> Manage models
                              </button>
                              <button
                                type="button"
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--error)]"
                                title="Delete group"
                                aria-label="Delete group"
                                onClick={() => card.group && setConfirmDeleteGroup(card.group)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text)' }}
                              onClick={() => startNewForProvider(card.providerType)}
                            >
                              <Plus size={11} /> Add model
                            </button>
                          )}
                        </div>
                      </div>

                      {!isCollapsed && (card.providers.length === 0 ? (
                        <p className="px-3 py-3 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          No models in this provider yet.
                        </p>
                      ) : (
                        <div className="divide-y">
                          {card.providers.map((p) => {
                            const tr = testResults[p.id];
                            const isTesting = testingId === p.id;
                            const hasProxies = Boolean(p.visionProxyBackendId || p.pdfProxyBackendId || p.audioProxyBackendId || p.videoProxyBackendId || p.imageGenProxyBackendId);
                            const headerCount = p.customHeaders ? Object.keys(p.customHeaders).length : 0;
                            const pill = 'shrink-0 rounded-full px-2 py-px text-[0.625rem] font-medium leading-none';
                            const ghostBtn =
                              'inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text)]';
                            return (
                              <div key={p.id} className="flex min-w-0 items-center gap-3 px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)]">
                                <div className="min-w-0 flex-1">
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <span
                                      className="truncate text-[13px] font-medium leading-snug"
                                      style={{ color: p.isActive ? 'var(--text)' : 'var(--text-muted)' }}
                                    >
                                      {p.name}
                                    </span>
                                    {p.isDefault && (
                                      <span className={pill} style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}>
                                        Default
                                      </span>
                                    )}
                                    {!p.isActive && (
                                      <span className={pill} style={{ background: 'var(--bg-active)', color: 'var(--text-muted)' }}>
                                        Inactive
                                      </span>
                                    )}
                                    {p.providerType === 'orchestrator' && (
                                      <span className={pill} style={{ background: 'var(--btn-sec-bg)', color: 'var(--text)' }}>
                                        Orchestrator
                                      </span>
                                    )}
                                    {p.fallbackBackendIds.length > 0 && (
                                      <span className={pill} style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}>
                                        Fallback ·{p.fallbackBackendIds.length}
                                      </span>
                                    )}
                                    {p.isVision && (
                                      <span className={pill} style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}>
                                        Vision
                                      </span>
                                    )}
                                    {formatContextWindow(p.effectiveContextWindow ?? p.contextWindow) && (
                                      <span
                                        className={pill + ' font-mono'}
                                        style={{ background: 'var(--bg-elevated)', color: 'var(--text-dim)' }}
                                        title={`Context window: ${(p.effectiveContextWindow ?? p.contextWindow)?.toLocaleString()} tokens`}
                                      >
                                        {formatContextWindow(p.effectiveContextWindow ?? p.contextWindow)}
                                      </span>
                                    )}
                                    {hasProxies && (
                                      <span className={pill} style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}>
                                        Proxies
                                      </span>
                                    )}
                                    {headerCount > 0 && (
                                      <span className={pill} style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}>
                                        Headers ·{headerCount}
                                      </span>
                                    )}
                                  </div>

                                  <div className="truncate font-mono text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                                    {p.modelId} · {p.apiType}
                                    {backendAuthSuffix(p)}
                                  </div>

                                  {tr && (
                                    <div className="truncate text-[11px] leading-snug" style={{ color: tr.ok ? 'var(--success)' : 'var(--error)' }}>
                                      {tr.ok ? `Healthy (${tr.latencyMs}ms): ${tr.reply}` : `Error: ${tr.error}`}
                                    </div>
                                  )}
                                </div>

                                <div className="flex shrink-0 items-center gap-0.5">
                                  <button
                                    type="button"
                                    className="h-7 px-2.5 rounded-md border text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                                    style={{ borderColor: 'var(--border-muted)', color: 'var(--text)' }}
                                    onClick={() => handleTestRow(p)}
                                    disabled={isTesting}
                                  >
                                    {isTesting ? 'Testing…' : 'Test'}
                                  </button>
                                  {!p.isSharedWithMe && !p.isDefault && (
                                    <button
                                      type="button"
                                      className={ghostBtn}
                                      title="Set as Default"
                                      aria-label="Set as Default"
                                      onClick={async () => {
                                        await vcoreApi.updateProvider(p.id, { isDefault: true });
                                        await refreshList();
                                      }}
                                    >
                                      <Star size={13} />
                                    </button>
                                  )}
                                  {!p.isSharedWithMe && onSharesChange && (
                                    <button
                                      type="button"
                                      className={ghostBtn}
                                      title="Share Backend"
                                      aria-label="Share Backend"
                                      onClick={() =>
                                        setShareTarget({ type: 'ai_backend', id: p.id, name: p.name })
                                      }
                                    >
                                      <Share2 size={13} />
                                    </button>
                                  )}
                                  {!p.isSharedWithMe && (
                                    <>
                                      <button type="button" className={ghostBtn} title="Duplicate" aria-label="Duplicate" onClick={() => startDuplicate(p)}>
                                        <Copy size={13} />
                                      </button>
                                      <button type="button" className={ghostBtn} title="Edit" aria-label="Edit" onClick={() => startEdit(p)}>
                                        <Pencil size={13} />
                                      </button>
                                      <button
                                        type="button"
                                        className="inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--error)]"
                                        title="Delete"
                                        aria-label="Delete"
                                        onClick={() => setConfirmDelete(p)}
                                      >
                                        <Trash2 size={13} />
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </section>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      {confirmDelete && (
        <ConfirmDialog
          variant="danger"
          title="Delete AI backend?"
          message={
            <>
              Are you sure you want to delete <span className="font-semibold text-[var(--text)]">{confirmDelete.name}</span>?
            </>
          }
          confirmText="Delete"
          onNo={() => setConfirmDelete(null)}
          onYes={async () => {
            await vcoreApi.deleteProvider(confirmDelete.id);
            await refreshGroupsAndProviders();
          }}
        />
      )}

      {confirmDeleteGroup && (
        <ConfirmDialog
          variant="danger"
          title="Delete provider group?"
          message={
            <>
              Are you sure you want to delete group <span className="font-semibold text-[var(--text)]">{confirmDeleteGroup.name}</span> and all {confirmDeleteGroup.modelCount} model(s) inside it?
            </>
          }
          confirmText="Delete Group"
          onNo={() => setConfirmDeleteGroup(null)}
          onYes={async () => {
            await vcoreApi.deleteProviderGroup(confirmDeleteGroup.id);
            await refreshGroupsAndProviders();
          }}
        />
      )}

      <ProviderGroupModal
        open={groupModalOpen}
        group={editingGroup}
        existingModels={editingGroupModels}
        onClose={() => setGroupModalOpen(false)}
        onSaved={refreshGroupsAndProviders}
        onRequestDelete={(g) => setConfirmDeleteGroup(g)}
      />

      {onSharesChange && shareTarget && (
        <ShareDialog
          open={Boolean(shareTarget)}
          resourceType={shareTarget.type}
          resourceId={shareTarget.id}
          resourceName={shareTarget.name}
          users={users}
          shares={shares}
          onSharesChange={onSharesChange}
          onClose={() => setShareTarget(null)}
        />
      )}
    </div>
  );
}
