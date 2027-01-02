import { useKeyedState } from '../lib/use-keyed-state';
import { useCommittedRef } from '../lib/use-committed-ref';
import { ArtifactsPanel } from './ArtifactsPanel';
import {
  ArrowLeft, Blocks, Bot, CalendarClock, Copy, FolderOpen, Github, Globe, KeyRound, Loader2, MessageSquare, Pencil,
  Plus, RotateCcw, Search, Share2, Sparkles, Terminal, Trash2, Upload, Users, Workflow, X, Zap,
} from 'lucide-react';
import { FormEvent, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StudioChat } from '../database/model';
const DatabaseStudio = lazy(() => import('../database/DatabaseStudio'));
import {
  AssistantDto, AssistantToolPolicy, AutomationDto, AvatarDto, ChannelDto, CredentialDto, McpServerDto, McpTemplateDto,
  ProviderDto, ShareGrantDto, SkillDto, ToolCatalogItem, UserDto, vcoreApi, WorkflowDto,
} from '../lib/api';
import { isTauriDesktop } from '../lib/tauri';
import { readStudioTab, writeRoomLaunch, writeStudioTab, type StudioTab } from '../lib/ui-state';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { McpServersPanel } from './McpServersPanel';
import { AvatarCropModal, readImageFileAsDataUrl } from './AvatarCropModal';
import { ConfirmDialog } from './ConfirmDialog';
import { ShareDialog, ShareResourceType, summarizeResourceShares } from './ShareDialog';
import { SkillCommandsSection } from './SkillCommandsSection';
import { SkillFilesSection } from './SkillFilesSection';
import { AvatarPicker } from './ui/AvatarPicker';
import { Combobox } from './ui/Combobox';
import { Switch } from './ui/Switch';
import { WorkflowStudio } from './WorkflowStudio';
import { AutomationsPanel } from './AutomationsPanel';

import {Rooms, type Launch, type RoomActive} from '../rooms/Rooms'
import type { RoomChatBridge } from '../rooms/Entry'
import {Database, DoorOpen} from 'lucide-react'
interface ExtensionsHubProps {
  databaseChat?: StudioChat;
  launch?:Launch;
  onArtifactFix?: (id:string, text:string) => void;
  tabRequest?: { tab: StudioTab; nonce: number } | null;
  /** Rooms side panel: the real ChatStage (compact) + its thread controls. */
  roomChat?: RoomChatBridge;
  serverOnline: boolean;
  activeThreadId: string | null;
  assistants: AssistantDto[];
  onAssistantsChange: (next: AssistantDto[]) => void;
  onStartChatWithAssistant: (code: string) => void;
  users: UserDto[];
  shares: ShareGrantDto[];
  onSharesChange: (next: ShareGrantDto[]) => void;
  /** The room currently open inside Studio (null = not in a room); the shell
   *  uses it to mark the matching sidebar entry as the active place. */
  onRoomActive?: (room: RoomActive | null) => void;
  /** General room archived/hidden state reported by the Rooms list (sidebar hides its entry). */
  onGeneralArchived?: (hidden: boolean) => void;
}

type SubFilter = 'all' | 'official' | 'custom' | 'shared';

const TILE_COLORS = ['#165dff', '#00b42a', '#722ed1', '#f5319d', '#f77234', '#14c9c9'];

const BUILTIN_AVATAR_CODES = [
  'vcore-ai', 'coder', 'vcore-butler', 'cowork', 'planning-with-files',
  'word-creator', 'word-form-creator', 'excel-creator', 'ppt-creator', 'morph-ppt',
  'morph-ppt-3d', 'pitch-deck-creator', 'dashboard-creator', 'financial-model-creator',
  'academic-paper', 'motion-designer', 'ui-ux-pro-max', 'beautiful-mermaid',
  'game-3d', 'human-3-coach', 'story-roleplay', 'social-job-publisher', 'moltbook', 'openclaw-setup',
];

function tileColorFor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return TILE_COLORS[h % TILE_COLORS.length];
}

function SkillTile({ name, size = 40 }: { name: string; size?: number }) {
  const clean = name.replace(/^\//, '');
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-[10px] font-bold uppercase shadow-sm select-none"
      style={{
        width: size,
        height: size,
        backgroundColor: tileColorFor(clean),
        color: '#ffffff',
        fontSize: Math.floor(size * 0.42),
      }}
    >
      {(clean[0] || 'S').toUpperCase()}
    </span>
  );
}

const SECTION_META: Record<Exclude<StudioTab, 'mcp'>, { title: string; subtitle: string }> = {
  database: { title: 'Database', subtitle: '' },
  assistants: {
    title: 'Assistants',
    subtitle: 'Pick a built-in specialist persona or create your own custom assistant with tailored system prompts, 24-character portrait art, and starter prompts.',
  },
  skills: {
    title: 'Skills',
    subtitle: 'Reusable slash-command playbooks (/skill) and auto-injected workspace rules. Duplicate Official skills to customize instructions or share them with your workspace.',
  },
  vault: {
    title: 'Credentials Vault',
    subtitle: 'AES-256-GCM encrypted secrets injected safely as {cred.<code>.token} placeholders only for allowlisted destination hostnames.',
  },
  workflows: {
    title: 'Workflows',
    subtitle: 'Design multi-step visual DAG automations linking triggers, LLM/agent prompts, conditional branches, shell commands, and cron schedules.',
  },
  scheduler: {
    title: 'Automations',
    subtitle: 'Trigger prompts, shell commands, Workflows, or sandboxed JavaScript on a cron schedule, interval, one-shot time, or emitted event - with pause/resume, run now, timeout, expiry, and persisted state.',
  },
  artifacts: {
    title: 'Artifacts',
    subtitle: 'Build HTML and Node apps. Test changes in Dev and release them to Live.',
  },
  rooms:{ title:'Rooms', subtitle:'' },
  channels: {
    title: 'External Channels',
    subtitle: 'Bridge external chat bots (Telegram, Slack, Discord, WhatsApp) into Cowork threads using isolated webhook tokens and pairing.',
  },
};

export function ExtensionsHub({
  databaseChat,
  launch,
  tabRequest,
  onArtifactFix,
  roomChat,
  serverOnline,
  activeThreadId,
  assistants,
  onAssistantsChange,
  onStartChatWithAssistant,
  users,
  shares,
  onSharesChange,
  onRoomActive,
  onGeneralArchived,
}: ExtensionsHubProps) {
  const [tab, setTab] = useState<StudioTab>(
    launch ? 'rooms' : tabRequest?.tab ?? readStudioTab(),
  );
  const [enteredLaunch, setEnteredLaunch] = useKeyedState<Launch | undefined>(launch, launch);
  const [inRoom, setInRoom] = useState(false);
  const [prevTabRequest, setPrevTabRequest] = useState(tabRequest);
  if (tabRequest && prevTabRequest !== tabRequest) {
    setPrevTabRequest(tabRequest);
    setTab(tabRequest.tab);
    if (tabRequest.tab === 'rooms') {
      // Sidebar "Open rooms list": leave any open room and land on the list.
      setEnteredLaunch(undefined);
      setInRoom(false);
    }
  }
  useEffect(() => {
    writeStudioTab(tab);
    if (tab !== 'rooms') {
      writeRoomLaunch(null);
      onRoomActive?.(null);
    }
  }, [tab, onRoomActive]);
  useEffect(() => {
    if (tabRequest?.tab === 'rooms') onRoomActive?.(null);
  }, [tabRequest, onRoomActive]);
  const handleRoomChange = useCallback(
    (room: RoomActive | null) => {
      setInRoom(!!room);
      onRoomActive?.(room);
    },
    [onRoomActive],
  );
  const [skills, setSkills] = useState<SkillDto[]>([]);
  const [templates, setTemplates] = useState<McpTemplateDto[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerDto[]>([]);
  const [acpInfo, setAcpInfo] = useState<{ protocolVersion: string; serverName: string; methods: string[] } | null>(null);
  const [creds, setCreds] = useState<CredentialDto[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowDto[]>([]);
  const [automations, setAutomations] = useState<AutomationDto[]>([]);
  const [channels, setChannels] = useState<ChannelDto[]>([]);
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [pixelAvatars, setPixelAvatars] = useState<AvatarDto[]>([]);
  const [toolsCatalog, setToolsCatalog] = useState<ToolCatalogItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  // Assistant gallery & full-page editor state
  const [asstFilter, setAsstFilter] = useState<SubFilter>('all');
  const [asstSearch, setAsstSearch] = useState('');
  const [asstEditorOpen, setAsstEditorOpen] = useState(false);
  const [editAsstId, setEditAsstId] = useState<string | null>(null);
  const [editAsstIsOfficial, setEditAsstIsOfficial] = useState(false);
  const [asstCode, setAsstCode] = useState('');
  const [asstName, setAsstName] = useState('');
  const [asstCat, setAsstCat] = useState('Custom');
  const [asstAvatar, setAsstAvatar] = useState('/assets/avatars/vcore-ai.jpg');
  const [asstCropSrc, setAsstCropSrc] = useState<string | null>(null);
  const asstAvatarFileRef = useRef<HTMLInputElement>(null);

  function handleUploadAssistantAvatar(file: File | undefined) {
    if (!file || !file.type.startsWith('image/')) return;
    void readImageFileAsDataUrl(file)
      .then((src) => setAsstCropSrc(src))
      .catch(() => {});
  }
  const [asstDesc, setAsstDesc] = useState('');
  const [asstPrompt, setAsstPrompt] = useState('');
  const [asstStarters, setAsstStarters] = useState('');
  const [asstDefaultSkills, setAsstDefaultSkills] = useState<string[]>([]);
  const [asstDefaultMcpIds, setAsstDefaultMcpIds] = useState<string[]>([]);
  const [asstDefaultModelId, setAsstDefaultModelId] = useState('');
  const [asstAgentAvatarId, setAsstAgentAvatarId] = useState('');
  const [asstToolPolicy, setAsstToolPolicy] = useState<AssistantToolPolicy>({});
  const [toolScope, setToolScope] = useState<'local' | 'remote'>('local');
  const [confirmResetAsst, setConfirmResetAsst] = useState<AssistantDto | null>(null);

  // Skills gallery & full-page editor state
  const [skillFilter, setSkillFilter] = useState<SubFilter>('all');
  const [skillSearch, setSkillSearch] = useState('');
  const [skillEditorOpen, setSkillEditorOpen] = useState(false);
  const [editSkillId, setEditSkillId] = useState<string | null>(null);
  const [skName, setSkName] = useState('');
  const [skDesc, setSkDesc] = useState('');
  const [skContent, setSkContent] = useState('');
  const [skAutoInject, setSkAutoInject] = useState(false);
  const [skAutoScope, setSkAutoScope] = useState<'both' | 'local' | 'remote'>('both');
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<'github' | 'folder'>('github');
  const [importUrl, setImportUrl] = useState('');
  const [importName, setImportName] = useState('');
  const [importToken, setImportToken] = useState('');
  const [importFolder, setImportFolder] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [importErr, setImportErr] = useState<string | null>(null);
  const closeImport = useCallback(() => {
    if (!importBusy) setImportOpen(false);
  }, [importBusy]);
  const importBackdrop = useBackdropDismiss(closeImport);
  useEffect(() => {
    if (!importOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !importBusy) setImportOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [importOpen, importBusy]);

  // Vault / Artifacts / Channels forms
  const [credCode, setCredCode] = useState('');
  const [credSecret, setCredSecret] = useState('');
  const [credHosts, setCredHosts] = useState('api.github.com');
  const [chName, setChName] = useState('');
  const [chPlatform, setChPlatform] = useState('telegram');

  const [confirmDelete, setConfirmDelete] = useState<{ label: string; name: string; run: () => Promise<void> } | null>(null);
  const [shareState, setShareState] = useState<{
    open: boolean;
    type: ShareResourceType;
    id: string;
    name: string;
  } | null>(null);

  async function refreshAll() {
    if (!serverOnline) return;
    const [assts, sk, tpl, mcps, acp, cr, wfs, st, chs, provs, avs, tcat] = await Promise.all([
      vcoreApi.listAssistants().catch(() => null),
      vcoreApi.listSkills().catch(() => []),
      vcoreApi.listMcpTemplates().catch(() => []),
      vcoreApi.listMcpServers().catch(() => []),
      vcoreApi.getAcpInfo().catch(() => null),
      vcoreApi.listCredentials().catch(() => []),
      vcoreApi.listWorkflows().catch(() => []),
      vcoreApi.listAutomations().catch(() => []),
      vcoreApi.listChannels().catch(() => []),
      vcoreApi.listProviders().catch(() => []),
      vcoreApi.listAvatars().catch(() => []),
      vcoreApi.listToolsCatalog().catch(() => []),
    ]);
    if (assts) onAssistantsChange(assts);
    setSkills(sk);
    window.dispatchEvent(new Event('vcore-skills-changed'));
    setTemplates(tpl);
    setMcpServers(mcps);
    setAcpInfo(acp);
    setCreds(cr);
    setWorkflows(wfs);
    setAutomations(st);
    setChannels(chs);
    setProviders(provs);
    setPixelAvatars(avs);
    setToolsCatalog(tcat);
  }

  const refreshAllRef = useCommittedRef(refreshAll);
  useEffect(() => {
    refreshAllRef.current().catch(() => undefined);
  }, [serverOnline, refreshAllRef]);

  const sharedSet = useMemo(() => {
    const m = new Set<string>();
    shares.forEach((s) => m.add(`${s.resourceType}:${s.resourceId}`));
    return m;
  }, [shares]);

  const filteredAssistants = useMemo(() => {
    let list = assistants;
    if (asstFilter === 'official') list = list.filter((a) => a.isOfficial);
    else if (asstFilter === 'custom') list = list.filter((a) => !a.isOfficial);
    else if (asstFilter === 'shared') list = list.filter((a) => sharedSet.has(`assistant:${a.id}`));
    if (asstSearch.trim()) {
      const q = asstSearch.trim().toLowerCase();
      list = list.filter((a) => `${a.name} ${a.code} ${a.category} ${a.description}`.toLowerCase().includes(q));
    }
    return list;
  }, [assistants, asstFilter, asstSearch, sharedSet]);

  const filteredSkills = useMemo(() => {
    let list = skills;
    if (skillFilter === 'official') list = list.filter((s) => s.source === 'BUILTIN');
    else if (skillFilter === 'custom') list = list.filter((s) => s.source !== 'BUILTIN');
    else if (skillFilter === 'shared') list = list.filter((s) => sharedSet.has(`skill:${s.id}`));
    if (skillSearch.trim()) {
      const q = skillSearch.trim().toLowerCase();
      list = list.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(q));
    }
    return list;
  }, [skills, skillFilter, skillSearch, sharedSet]);

  function openNewAssistant(preset?: AssistantDto) {
    setEditAsstIsOfficial(false);
    if (preset) {
      setEditAsstId(null);
      setAsstCode(`${preset.code}-custom-${Date.now().toString(36).slice(-3)}`);
      setAsstName(`${preset.name} (Custom)`);
      setAsstCat(preset.category || 'Custom');
      setAsstAvatar(preset.avatar || '/assets/avatars/vcore-ai.jpg');
      setAsstDesc(preset.description);
      setAsstPrompt(preset.systemPrompt || '');
      setAsstStarters((preset.defaultPrompts || []).join('\n'));
      setAsstDefaultSkills([...(preset.defaultSkills || [])]);
      setAsstDefaultMcpIds([...(preset.defaultMcpIds || [])]);
      setAsstDefaultModelId(preset.defaultModelId || '');
      setAsstAgentAvatarId(preset.agentAvatarId || '');
      setAsstToolPolicy(preset.toolPolicy ? { ...preset.toolPolicy } : {});
    } else {
      setEditAsstId(null);
      setAsstCode('');
      setAsstName('');
      setAsstCat('Custom');
      setAsstAvatar('/assets/avatars/vcore-ai.jpg');
      setAsstDesc('');
      setAsstPrompt('');
      setAsstStarters('');
      setAsstDefaultSkills([]);
      setAsstDefaultMcpIds([]);
      setAsstDefaultModelId('');
      setAsstAgentAvatarId('');
      setAsstToolPolicy({});
    }
    setToolScope('local');
    setAsstEditorOpen(true);
  }

  function openEditAssistant(a: AssistantDto) {
    setEditAsstId(a.id);
    setEditAsstIsOfficial(Boolean(a.isOfficial));
    setAsstCode(a.code);
    setAsstName(a.name);
    setAsstCat(a.category || 'Custom');
    setAsstAvatar(a.avatar || '/assets/avatars/vcore-ai.jpg');
    setAsstDesc(a.description || '');
    setAsstPrompt(a.systemPrompt || '');
    setAsstStarters((a.defaultPrompts || []).join('\n'));
    setAsstDefaultSkills([...(a.defaultSkills || [])]);
    setAsstDefaultMcpIds([...(a.defaultMcpIds || [])]);
    setAsstDefaultModelId(a.defaultModelId || '');
    setAsstAgentAvatarId(a.agentAvatarId || '');
    setAsstToolPolicy(a.toolPolicy ? { ...a.toolPolicy } : {});
    setToolScope('local');
    setAsstEditorOpen(true);
  }

  function setToolBucket(toolName: string, bucket: 'default' | 'active' | 'searchable' | 'forbidden') {
    setAsstToolPolicy((prev) => {
      const cur = prev[toolScope] || {};
      const active = (cur.active || []).filter((t) => t !== toolName);
      const searchable = (cur.searchable || []).filter((t) => t !== toolName);
      const forbidden = (cur.forbidden || []).filter((t) => t !== toolName);
      if (bucket === 'active') active.push(toolName);
      else if (bucket === 'searchable') searchable.push(toolName);
      else if (bucket === 'forbidden') forbidden.push(toolName);
      return {
        ...prev,
        [toolScope]: { ...cur, active, searchable, forbidden },
      };
    });
  }

  async function saveAssistant(e: FormEvent) {
    e.preventDefault();
    if (!asstName.trim() || !asstCode.trim()) return;
    const prompts = asstStarters.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 4);
    const payload = {
      code: asstCode.trim().toLowerCase().replace(/\s+/g, '-'),
      name: asstName.trim(),
      category: asstCat,
      description: asstDesc.trim(),
      systemPrompt: asstPrompt.trim(),
      avatar: asstAvatar,
      agentAvatarId: asstAgentAvatarId || null,
      defaultPrompts: prompts,
      defaultSkills: asstDefaultSkills,
      defaultMcpIds: asstDefaultMcpIds,
      defaultModelId: asstDefaultModelId,
      toolPolicy: asstToolPolicy,
    };
    if (editAsstId) {
      await vcoreApi.updateAssistant(editAsstId, payload);
      setNotice(editAsstIsOfficial ? `Updated official assistant "${payload.name}"` : `Updated "${payload.name}"`);
    } else {
      await vcoreApi.createAssistant(payload);
      setNotice(`Created "${payload.name}"`);
    }
    setAsstEditorOpen(false);
    await refreshAll();
  }

  function openNewSkill(preset?: SkillDto) {
    if (preset) {
      setEditSkillId(null);
      setSkName(`${preset.name}-custom`);
      setSkDesc(preset.description);
      setSkContent(preset.content);
      setSkAutoInject(preset.isAutoInject);
      setSkAutoScope(preset.autoInjectScope || 'both');
    } else {
      setEditSkillId(null);
      setSkName('');
      setSkDesc('');
      setSkContent('');
      setSkAutoInject(false);
      setSkAutoScope('both');
    }
    setSkillEditorOpen(true);
  }

  function openEditSkill(s: SkillDto) {
    setEditSkillId(s.id);
    setSkName(s.name);
    setSkDesc(s.description);
    setSkContent(s.content);
    setSkAutoInject(s.isAutoInject);
    setSkAutoScope(s.autoInjectScope || 'both');
    setSkillEditorOpen(true);
  }

  async function saveSkill(e: FormEvent) {
    e.preventDefault();
    if (!skName.trim()) return;
    if (editSkillId) {
      const updated = await vcoreApi.updateSkill(editSkillId, {
        name: skName.trim(),
        description: skDesc.trim(),
        content: skContent,
        isAutoInject: skAutoInject,
        autoInjectScope: skAutoScope,
      });
      setSkName(updated.name);
      setSkDesc(updated.description);
      setSkContent(updated.content);
      setSkAutoInject(updated.isAutoInject);
      setSkAutoScope(updated.autoInjectScope || 'both');
      setNotice(`Saved /${updated.name}`);
      await refreshAll();
    } else {
      const created = await vcoreApi.createSkill({
        name: skName.trim(),
        description: skDesc.trim(),
        content: skContent,
        isAutoInject: skAutoInject,
        autoInjectScope: skAutoScope,
      });
      setEditSkillId(created.id);
      setSkName(created.name);
      setSkDesc(created.description);
      setSkContent(created.content);
      setSkAutoInject(created.isAutoInject);
      setSkAutoScope(created.autoInjectScope || 'both');
      setNotice(`Created /${created.name} - you can now add commands, upload files, and configure sharing.`);
      await refreshAll();
    }
  }

  async function submitImportSkill(e: FormEvent) {
    e.preventDefault();
    setImportBusy(true);
    setImportErr(null);
    try {
      const created =
        importMode === 'github'
          ? await vcoreApi.importSkillGithub({
              url: importUrl.trim(),
              name: importName.trim() || undefined,
              token: importToken.trim() || undefined,
            })
          : await vcoreApi.importSkillFolder({
              path: importFolder.trim(),
              name: importName.trim() || undefined,
            });
      setImportOpen(false);
      setImportUrl('');
      setImportName('');
      setImportToken('');
      setImportFolder('');
      await refreshAll();
      setNotice(`Imported skill /${created.name}`);
      openEditSkill(created);
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setImportBusy(false);
    }
  }

  function handleTabSwitch(next: StudioTab) {
    setTab(next);
    // A normal tab click on Rooms always lands on the room list, never the
    // previously launched/restored room. Launch is only for explicit
    // openRooms()/restore and is consumed once.
    if (next === 'rooms') setEnteredLaunch(undefined);
    setInRoom(false);
    setAsstEditorOpen(false);
    setSkillEditorOpen(false);
  }

  const activeMeta = tab !== 'mcp' && tab !== 'database' ? SECTION_META[tab] : null;
  const isInsideRoom = tab === 'rooms' && inRoom;
  const fullWidth = isInsideRoom || tab === 'database';

  return (
    <div className={fullWidth ? 'flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden' : 'flex-1 overflow-y-auto p-3.5 sm:p-6 md:p-8 min-w-0'}>
      <div className={fullWidth ? 'flex-1 min-h-0 flex flex-col w-full text-xs' : 'max-w-6xl mx-auto space-y-5 text-xs'}>
        {/* Top Studio Navigation Pill Bar (hidden inside an active room for more space) */}
        {!isInsideRoom && (
        <div className={`flex items-center md:justify-center gap-3 border-b pb-3 ${tab === 'database' ? 'pt-3 px-3' : ''}`} style={{ borderColor: 'var(--border-muted)' }}>
          <div className="flex flex-nowrap md:flex-wrap p-1 rounded-xl border gap-0.5 max-w-full vc-scroll-x-clean" style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border)' }}>
            {([
              ['assistants', 'Assistants', Users],
              ['rooms', 'Rooms', DoorOpen],
              ['skills', 'Skills', Sparkles],
              ['mcp', 'MCP & ACP', Blocks],
              ['vault', 'Vault', KeyRound],
              ['workflows', 'Workflows', Workflow],
              ['scheduler', 'Automations', CalendarClock],
              ['artifacts', 'Artifacts', Globe],
              ['channels', 'Channels', Bot],
              ['database', 'Database', Database],
            ] as const).map(([key, label, Icon]) => {
              if (key === 'database' && !isTauriDesktop()) return null;
              const active = tab === key;
              return (
                <button
                  key={key}
                  className="px-3 py-1.5 rounded-lg flex items-center gap-1.5 shrink-0 whitespace-nowrap transition-colors"
                  style={active ? { background: 'var(--bg-elevated)', color: 'var(--text)', boxShadow: 'var(--oc-elevation-button)' } : { color: 'var(--text-muted)' }}
                  onClick={() => handleTabSwitch(key)}
                >
                  <Icon size={13} /> {label}
                </button>
              );
            })}
          </div>
        </div>
        )}

        {notice && (
          <div className="px-3.5 py-2.5 rounded-xl border flex items-center justify-between oc-surface-raised" style={{ borderColor: 'var(--border-strong)' }}>
            <span>{notice}</span>
            <button className="underline text-[11px]" onClick={() => setNotice(null)}>Dismiss</button>
          </div>
        )}

        {/* Section Explanatory Header for non-MCP tabs (MCP renders its own header inside McpServersPanel) */}
        {tab==='database' && <Suspense fallback={<div className="p-4">Loading Database Studio...</div>}>
          <DatabaseStudio chat={databaseChat}/>
        </Suspense>}
        {tab==='rooms' && (
          <Rooms
            key={tabRequest?.tab === 'rooms' ? tabRequest.nonce : 'rooms'}
            launch={enteredLaunch}
            chat={roomChat}
            onRoomChange={handleRoomChange}
            onGeneralArchived={onGeneralArchived}
          />
        )}
        {tab!=='rooms' && activeMeta && !(tab === 'assistants' && asstEditorOpen) && !(tab === 'skills' && skillEditorOpen) && (
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="max-w-2xl">
              <h1 className="text-lg font-semibold tracking-tight">{activeMeta.title}</h1>
              <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                {activeMeta.subtitle}
              </p>
            </div>
            {tab === 'assistants' && (
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <div className="relative flex-1 sm:w-56">
                  <Search size={12} className="absolute left-2.5 top-2.5" style={{ color: 'var(--text-dim)' }} />
                  <input
                    className="w-full h-8 pl-7 pr-2.5 rounded-lg border outline-none"
                    style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                    placeholder="Search assistants…"
                    value={asstSearch}
                    onChange={(e) => setAsstSearch(e.target.value)}
                  />
                </div>
                <button
                  className="h-8 px-3.5 rounded-lg font-medium flex items-center gap-1.5 shrink-0"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                  onClick={() => openNewAssistant()}
                >
                  <Plus size={13} /> New assistant
                </button>
              </div>
            )}
            {tab === 'skills' && (
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <div className="relative flex-1 sm:w-56">
                  <Search size={12} className="absolute left-2.5 top-2.5" style={{ color: 'var(--text-dim)' }} />
                  <input
                    className="w-full h-8 pl-7 pr-2.5 rounded-lg border outline-none"
                    style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                    placeholder="Search skills…"
                    value={skillSearch}
                    onChange={(e) => setSkillSearch(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="h-8 px-3 rounded-lg border font-medium flex items-center gap-1.5 shrink-0 hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border)' }}
                  onClick={() => {
                    setImportErr(null);
                    setImportOpen(true);
                  }}
                >
                  <Upload size={13} /> Import…
                </button>
                <button
                  className="h-8 px-3.5 rounded-lg font-medium flex items-center gap-1.5 shrink-0"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                  onClick={() => openNewSkill()}
                >
                  <Plus size={13} /> New skill
                </button>
              </div>
            )}
          </div>
        )}

        {/* ASSISTANTS TAB (Gallery + Full-Page Editor) */}
        {tab === 'assistants' && (
          asstEditorOpen ? (
            <form onSubmit={saveAssistant} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--border-muted)' }}>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    className="h-8 px-3 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
                    style={{ borderColor: 'var(--border)' }}
                    onClick={() => setAsstEditorOpen(false)}
                  >
                    <ArrowLeft size={13} /> Back to Assistants
                  </button>
                  <img src={asstAvatar} alt="" className="w-8 h-8 rounded-lg object-cover border" style={{ borderColor: 'var(--border-strong)' }} />
                  <h2 className="text-base font-semibold">{editAsstId ? `Edit Assistant · ${asstName}` : 'New Custom Assistant'}</h2>
                </div>
                <div className="flex items-center gap-2">
                  {editAsstId && (
                    <button
                      type="button"
                      className="h-8 px-3 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
                      style={{ borderColor: 'var(--border)' }}
                      onClick={() => setShareState({ open: true, type: 'assistant', id: editAsstId, name: asstName })}
                    >
                      <Share2 size={12} /> Share…
                    </button>
                  )}
                  <button type="submit" className="h-8 px-4 rounded-lg font-medium" style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}>
                    {editAsstId ? 'Save Changes' : 'Create Assistant'}
                  </button>
                </div>
              </div>

              <div className="p-5 rounded-xl border space-y-4" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <label className="space-y-1 block">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Assistant Name *</span>
                    <input className="w-full h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="e.g. Rust Systems Lead" value={asstName} onChange={(e) => setAsstName(e.target.value)} required />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Slug Code *</span>
                    <input className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="rust-systems-lead" value={asstCode} onChange={(e) => setAsstCode(e.target.value)} required disabled={Boolean(editAsstId)} />
                  </label>
                  <div className="space-y-1">
                    <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>Category</span>
                    <Combobox
                      className="w-full"
                      value={asstCat}
                      options={['Core', 'Engineering', 'Office', 'Media & UI', 'Specialized', 'Custom'].map((c) => ({ value: c, label: c }))}
                      onChange={setAsstCat}
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>
                      Character Avatar (24 Official Presets or Upload Custom)
                    </span>
                    <div className="flex items-center gap-2">
                      <img
                        src={asstAvatar}
                        alt="Selected avatar"
                        className="w-6 h-6 rounded-md object-cover border"
                        style={{ borderColor: 'var(--border-strong)' }}
                      />
                      <input
                        ref={asstAvatarFileRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          handleUploadAssistantAvatar(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => asstAvatarFileRef.current?.click()}
                        className="h-7 px-2.5 rounded-lg border text-[11px] inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
                      >
                        <Upload size={11} /> Upload Custom
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-8 sm:grid-cols-12 gap-2 p-2.5 rounded-xl border" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
                    {BUILTIN_AVATAR_CODES.map((code) => {
                      const url = `/assets/avatars/${code}.jpg`;
                      const active = asstAvatar === url;
                      return (
                        <button
                          key={code}
                          type="button"
                          className="rounded-lg overflow-hidden border-2 transition-transform hover:scale-105"
                          style={{ borderColor: active ? 'var(--accent)' : 'transparent' }}
                          title={code}
                          onClick={() => setAsstAvatar(url)}
                        >
                          <img src={url} alt={code} className="w-full aspect-square object-cover" />
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="space-y-1 block">
                  <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Description</span>
                  <input className="w-full h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Concise summary of what this assistant specializes in…" value={asstDesc} onChange={(e) => setAsstDesc(e.target.value)} />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>System Prompt Instructions</span>
                  <textarea rows={7} className="w-full p-3 rounded-lg border font-mono text-[11px] outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="System prompt rules, tone, and constraints…" value={asstPrompt} onChange={(e) => setAsstPrompt(e.target.value)} />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Starter Prompts (one per line, shown on empty chat stage)</span>
                  <textarea rows={3} className="w-full p-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Audit security boundaries&#10;Summarize recent changes" value={asstStarters} onChange={(e) => setAsstStarters(e.target.value)} />
                </label>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t" style={{ borderColor: 'var(--border-muted)' }}>
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>
                      Default Model (optional)
                    </span>
                    <Combobox
                      className="w-full"
                      searchable
                      searchPlaceholder="Search models…"
                      value={asstDefaultModelId}
                      options={[
                        { value: '', label: 'Use active workspace model' },
                        ...providers.map((p) => ({
                          value: p.id,
                          label: p.name,
                          sublabel: p.modelId,
                        })),
                      ]}
                      onChange={setAsstDefaultModelId}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>
                      Scene Avatar (Virtual Office Pixel Sprite)
                    </span>
                    <AvatarPicker
                      value={asstAgentAvatarId}
                      avatars={pixelAvatars}
                      onChange={setAsstAgentAvatarId}
                      emptyLabel="No sprite (use default)"
                      emptySublabel="Standard assistant character"
                      ariaLabel="Assistant scene avatar"
                    />
                  </div>
                  {editAsstId && editAsstIsOfficial && (
                    <div className="flex items-end">
                      <button
                        type="button"
                        className="h-8 px-3 rounded-lg border text-xs inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                        onClick={() => {
                          const target = assistants.find((x) => x.id === editAsstId);
                          if (target) setConfirmResetAsst(target);
                        }}
                      >
                        <RotateCcw size={12} /> Reset Official to Default
                      </button>
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      Default Skills ({asstDefaultSkills.length} attached)
                    </span>
                    {asstDefaultSkills.length > 0 && (
                      <button type="button" className="text-[10px] hover:underline" style={{ color: 'var(--text-dim)' }} onClick={() => setAsstDefaultSkills([])}>
                        Clear
                      </button>
                    )}
                  </div>
                  {skills.length === 0 ? (
                    <div className="text-[11px] p-2.5 rounded-lg border" style={{ borderColor: 'var(--border-muted)', color: 'var(--text-dim)' }}>
                      No skills available yet. Create one in the Skills tab.
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 p-2.5 rounded-lg border max-h-36 overflow-y-auto" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
                      {skills.map((sk) => {
                        const checked = asstDefaultSkills.includes(sk.id) || asstDefaultSkills.includes(sk.name);
                        return (
                          <button
                            key={sk.id}
                            type="button"
                            onClick={() =>
                              setAsstDefaultSkills((prev) =>
                                checked ? prev.filter((x) => x !== sk.id && x !== sk.name) : [...prev, sk.id],
                              )
                            }
                            className="px-2 py-1 rounded-md border text-[11px] transition-colors"
                            style={{
                              borderColor: checked ? 'var(--text)' : 'var(--border)',
                              background: checked ? 'var(--bg-active)' : 'transparent',
                              color: checked ? 'var(--text)' : 'var(--text-muted)',
                            }}
                            title={sk.description}
                          >
                            {sk.name}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      Default MCP Servers ({asstDefaultMcpIds.length} attached)
                    </span>
                    {asstDefaultMcpIds.length > 0 && (
                      <button type="button" className="text-[10px] hover:underline" style={{ color: 'var(--text-dim)' }} onClick={() => setAsstDefaultMcpIds([])}>
                        Clear
                      </button>
                    )}
                  </div>
                  {mcpServers.length === 0 ? (
                    <div className="text-[11px] p-2.5 rounded-lg border" style={{ borderColor: 'var(--border-muted)', color: 'var(--text-dim)' }}>
                      No MCP servers connected yet. Add one in the MCP Servers tab.
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 p-2.5 rounded-lg border max-h-36 overflow-y-auto" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
                      {mcpServers.map((m) => {
                        const checked = asstDefaultMcpIds.includes(m.id);
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() =>
                              setAsstDefaultMcpIds((prev) =>
                                checked ? prev.filter((x) => x !== m.id) : [...prev, m.id],
                              )
                            }
                            className="px-2 py-1 rounded-md border text-[11px] transition-colors"
                            style={{
                              borderColor: checked ? 'var(--text)' : 'var(--border)',
                              background: checked ? 'var(--bg-active)' : 'transparent',
                              color: checked ? 'var(--text)' : 'var(--text-muted)',
                            }}
                          >
                            {m.name}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Tools Policy (Local PC vs Remote Workspace) */}
                <div className="space-y-2.5 pt-3 border-t" style={{ borderColor: 'var(--border-muted)' }}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        Tools Policy ({toolScope === 'local' ? 'Local PC - This Computer' : 'Remote Workspace - Future Stage'})
                      </div>
                      <div className="text-[10px]" style={{ color: 'var(--text-dim)' }}>
                        {toolScope === 'local'
                          ? 'Controls which tools this assistant can use on your local computer.'
                          : 'Pre-configure tool permissions when running on remote agent workspaces.'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="flex p-0.5 rounded-full border text-[10px]" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
                        {(['local', 'remote'] as const).map((sc) => (
                          <button
                            key={sc}
                            type="button"
                            onClick={() => setToolScope(sc)}
                            className="px-2.5 py-0.5 rounded-full font-medium transition-colors"
                            style={toolScope === sc ? { background: 'var(--bg-elevated)', color: 'var(--text)' } : { color: 'var(--text-muted)' }}
                          >
                            {sc === 'local' ? 'Local PC' : 'Remote'}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="h-6 px-2 rounded border text-[10px] hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                        onClick={() =>
                          setAsstToolPolicy((prev) => ({
                            ...prev,
                            [toolScope]: {},
                          }))
                        }
                      >
                        Reset scope
                      </button>
                    </div>
                  </div>

                  {toolsCatalog.length === 0 ? (
                    <div className="text-[11px] p-2.5 rounded-lg border" style={{ borderColor: 'var(--border-muted)', color: 'var(--text-dim)' }}>
                      Tool catalog unavailable. Connect to server to customize per-tool policy.
                    </div>
                  ) : (
                    <div className="max-h-60 overflow-y-auto rounded-lg border divide-y" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
                      {toolsCatalog.map((tool) => {
                        const sp = asstToolPolicy[toolScope] || {};
                        const bucket: 'default' | 'active' | 'searchable' | 'forbidden' =
                          (sp.forbidden || []).includes(tool.name)
                            ? 'forbidden'
                            : (sp.active || []).includes(tool.name)
                              ? 'active'
                              : (sp.searchable || []).includes(tool.name)
                                ? 'searchable'
                                : 'default';
                        return (
                          <div key={tool.name} className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px]">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono font-medium truncate">{tool.name}</span>
                                <span className="px-1.5 rounded text-[9px]" style={{ background: 'var(--bg-subtle)', color: 'var(--text-dim)' }}>
                                  {tool.category}
                                </span>
                                {tool.readOnly && (
                                  <span className="px-1 rounded text-[9px]" style={{ background: 'var(--btn-sec-bg)', color: 'var(--text-muted)' }}>
                                    RO
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                              {(['default', 'active', 'searchable', 'forbidden'] as const).map((b) => {
                                const on = bucket === b;
                                const label = b === 'default' ? 'Auto' : b === 'active' ? 'Active' : b === 'searchable' ? 'Search' : 'Block';
                                return (
                                  <button
                                    key={b}
                                    type="button"
                                    onClick={() => setToolBucket(tool.name, b)}
                                    className="px-1.5 py-0.5 rounded text-[10px] border transition-colors"
                                    style={
                                      on
                                        ? b === 'forbidden'
                                          ? { borderColor: 'var(--error)', background: 'rgba(242,139,130,0.14)', color: 'var(--error)' }
                                          : { borderColor: 'var(--border-strong)', background: 'var(--bg-active)', color: 'var(--text)' }
                                        : { borderColor: 'transparent', color: 'var(--text-dim)' }
                                    }
                                  >
                                    {label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              {/* Underline sub-tabs */}
              <div className="flex flex-wrap items-center gap-5 border-b" style={{ borderColor: 'var(--border-muted)' }}>
                {([
                  ['all', 'All', assistants.length],
                  ['official', 'Official', assistants.filter((a) => a.isOfficial).length],
                  ['custom', 'My Assistants', assistants.filter((a) => !a.isOfficial).length],
                  ['shared', 'Shared with me', assistants.filter((a) => sharedSet.has(`assistant:${a.id}`)).length],
                ] as const).map(([k, lbl, cnt]) => {
                  const active = asstFilter === k;
                  return (
                    <button
                      key={k}
                      className="pb-2.5 border-b-2 flex items-center gap-1.5 -mb-[1px]"
                      style={{
                        borderBottomColor: active ? 'var(--accent)' : 'transparent',
                        color: active ? 'var(--text)' : 'var(--text-muted)',
                        fontWeight: active ? 600 : 400,
                      }}
                      onClick={() => setAsstFilter(k)}
                    >
                      <span>{lbl}</span>
                      <span className="px-1.5 rounded-full text-[10px] font-mono" style={{ background: active ? 'var(--btn-primary-bg)' : 'var(--bg-subtle)', color: active ? 'var(--btn-primary-fg)' : 'var(--text-dim)' }}>{cnt}</span>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {filteredAssistants.map((a) => {
                  const shareLabel = !a.isOfficial ? summarizeResourceShares(shares, 'assistant', a.id) : 'Official';
                  return (
                    <div
                      key={a.id}
                      className="p-3.5 rounded-xl border flex flex-col justify-between gap-3 transition-colors hover:border-[var(--border-hover)]"
                      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                    >
                      <div className="flex items-start gap-3">
                        <img
                          src={a.avatar || `/assets/avatars/${a.code}.jpg`}
                          alt={a.name}
                          className="w-11 h-11 rounded-xl object-cover border shrink-0"
                          style={{ borderColor: 'var(--border-strong)' }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[13px] truncate">{a.name}</span>
                            <span className="px-2 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--bg)', color: 'var(--text-muted)' }}>
                              {a.isOfficial ? 'Official' : 'Custom'}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] border" style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}>
                              {a.category}
                            </span>
                            {!a.isOfficial && shareLabel !== 'Private' && (
                              <span className="px-2 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--btn-sec-bg)', color: 'var(--success)' }}>
                                {shareLabel}
                              </span>
                            )}
                            {(a.defaultSkills?.length ?? 0) > 0 && (
                              <span className="px-1.5 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--bg)', color: 'var(--text-muted)' }}>
                                {a.defaultSkills!.length} skill{a.defaultSkills!.length === 1 ? '' : 's'}
                              </span>
                            )}
                            {(a.defaultMcpIds?.length ?? 0) > 0 && (
                              <span className="px-1.5 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--bg)', color: 'var(--text-muted)' }}>
                                {a.defaultMcpIds!.length} MCP
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] line-clamp-2 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                            {a.description}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t gap-2" style={{ borderColor: 'var(--border-muted)' }}>
                        <button
                          className="h-7 px-3 rounded-lg font-medium flex items-center gap-1.5"
                          style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                          onClick={() => onStartChatWithAssistant(a.code)}
                        >
                          <MessageSquare size={12} /> Chat
                        </button>
                        <div className="flex items-center gap-1">
                          <button
                            className="h-7 px-2.5 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1"
                            style={{ borderColor: 'var(--border)' }}
                            onClick={() => openNewAssistant(a)}
                            title="Duplicate to My Assistants"
                          >
                            <Copy size={11} /> {a.isOfficial ? 'Copy to mine' : 'Copy'}
                          </button>
                          <button
                            className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]"
                            style={{ borderColor: 'var(--border)' }}
                            onClick={() => openEditAssistant(a)}
                            title={a.isOfficial ? 'Edit official assistant' : 'Edit'}
                          >
                            <Pencil size={11} />
                          </button>
                          {a.isOfficial ? (
                            <button
                              className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]"
                              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                              onClick={() => setConfirmResetAsst(a)}
                              title="Reset to default"
                            >
                              <RotateCcw size={11} />
                            </button>
                          ) : (
                            <>
                              <button
                                className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]"
                                style={{ borderColor: 'var(--border)' }}
                                onClick={() => setShareState({ open: true, type: 'assistant', id: a.id, name: a.name })}
                                title="Share Assistant"
                              >
                                <Share2 size={11} />
                              </button>
                              <button
                                className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]"
                                style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                                onClick={() => setConfirmDelete({ label: 'assistant', name: a.name, run: async () => { await vcoreApi.deleteAssistant(a.id); await refreshAll(); } })}
                                title="Delete"
                              >
                                <Trash2 size={11} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )
        )}

        {/* SKILLS TAB (Gallery + Full-Page Editor) */}
        {tab === 'skills' && (
          skillEditorOpen ? (
            <form onSubmit={saveSkill} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--border-muted)' }}>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    className="h-8 px-3 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
                    style={{ borderColor: 'var(--border)' }}
                    onClick={() => setSkillEditorOpen(false)}
                  >
                    <ArrowLeft size={13} /> Back to Skills
                  </button>
                  <SkillTile name={skName || 'S'} size={34} />
                  <h2 className="text-base font-semibold">
                    {editSkillId
                      ? skills.find((x) => x.id === editSkillId)?.source === 'BUILTIN'
                        ? `Official Skill · /${skName}`
                        : `Edit Skill · /${skName}`
                      : 'New Custom Skill'}
                  </h2>
                </div>
                <div className="flex items-center gap-2">
                  {editSkillId && skills.find((x) => x.id === editSkillId)?.source === 'BUILTIN' ? (
                    <button
                      type="button"
                      className="h-8 px-3.5 rounded-lg font-medium flex items-center gap-1.5"
                      style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                      onClick={async () => {
                        const copy = await vcoreApi.duplicateSkill(editSkillId);
                        await refreshAll();
                        setNotice(`Duplicated to /${copy.name} - you can now customize it.`);
                        openEditSkill(copy);
                      }}
                    >
                      <Copy size={12} /> Copy to My Skills
                    </button>
                  ) : (
                    <>
                      {editSkillId && (
                        <button
                          type="button"
                          className="h-8 px-3 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
                          style={{ borderColor: 'var(--border)' }}
                          onClick={() => setShareState({ open: true, type: 'skill', id: editSkillId, name: skName })}
                        >
                          <Share2 size={12} /> Share…
                        </button>
                      )}
                      <button type="submit" className="h-8 px-4 rounded-lg font-medium" style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}>
                        {editSkillId ? 'Save Changes' : 'Create Skill'}
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="p-5 rounded-xl border space-y-4" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
                {editSkillId && skills.find((x) => x.id === editSkillId)?.source === 'BUILTIN' && (
                  <div className="px-3.5 py-2.5 rounded-xl border text-[11.5px]" style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text-muted)' }}>
                    This is an <strong className="text-[var(--text)]">Official (read-only)</strong> skill. Click <strong className="text-[var(--text)]">Copy to My Skills</strong> to edit instructions, commands, or files.
                  </div>
                )}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="space-y-1 block">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Skill Slug *</span>
                    <input className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none disabled:opacity-60" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="rust-perf" value={skName} onChange={(e) => setSkName(e.target.value)} disabled={Boolean(editSkillId)} required />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Short Description</span>
                    <input className="w-full h-8 px-2.5 rounded-lg border outline-none disabled:opacity-60" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="When should the agent load this skill?" value={skDesc} onChange={(e) => setSkDesc(e.target.value)} disabled={Boolean(editSkillId && skills.find((x) => x.id === editSkillId)?.source === 'BUILTIN')} />
                  </label>
                </div>

                <label className="space-y-1 block">
                  <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>SKILL.md Instructions (Markdown)</span>
                  <textarea rows={10} className="w-full p-3 rounded-lg border font-mono text-[11px] outline-none disabled:opacity-70" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="# Skill Instructions&#10;1. Always run unit tests before concluding..." value={skContent} onChange={(e) => setSkContent(e.target.value)} disabled={Boolean(editSkillId && skills.find((x) => x.id === editSkillId)?.source === 'BUILTIN')} />
                </label>

                {editSkillId ? (
                  <>
                    <SkillCommandsSection
                      skillId={editSkillId}
                      skillName={skName}
                      readOnly={skills.find((x) => x.id === editSkillId)?.source === 'BUILTIN'}
                      onChanged={() => void refreshAll()}
                    />
                    <SkillFilesSection
                      skillId={editSkillId}
                      readOnly={skills.find((x) => x.id === editSkillId)?.source === 'BUILTIN'}
                      onChanged={() => void refreshAll()}
                    />
                  </>
                ) : (
                  <div
                    className="p-3.5 rounded-xl border border-dashed text-[11.5px] leading-relaxed"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--text-muted)', background: 'var(--bg)' }}
                  >
                    <strong className="text-[var(--text)]">Save this skill first</strong> to unlock{' '}
                    <span className="font-mono">Commands</span> (<span className="font-mono">commands/*.md</span>),{' '}
                    <span className="font-mono">Skill files</span> (upload, folders, <span className="font-mono">references/</span>, <span className="font-mono">scripts/</span>), and{' '}
                    <span className="font-mono">Sharing</span>.
                  </div>
                )}

                <section className="rounded-xl border p-4 space-y-3" style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}>
                  <h3 className="text-[13px] font-semibold">Options</h3>
                  <div className="flex items-start gap-4">
                    <span className="w-20 shrink-0 text-[11.5px] pt-0.5" style={{ color: 'var(--text-muted)' }}>Injection</span>
                    <div className="min-w-0 flex-1 space-y-2">
                      <label className="flex items-center gap-2 cursor-pointer text-[12px] font-medium">
                        <input
                          type="checkbox"
                          checked={skAutoInject}
                          onChange={(e) => setSkAutoInject(e.target.checked)}
                          className="w-3.5 h-3.5"
                        />
                        <span>Auto-inject into every thread</span>
                      </label>
                      <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        Loaded automatically into every conversation without needing to be enabled.
                      </p>
                      {skAutoInject && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="text-[11px] mr-1" style={{ color: 'var(--text-muted)' }}>Workspace</span>
                          {([
                            ['both', 'Local + Remote'],
                            ['local', 'Local only'],
                            ['remote', 'Remote only'],
                          ] as const).map(([key, label]) => (
                            <button
                              key={key}
                              type="button"
                              onClick={() => setSkAutoScope(key)}
                              className="h-7 px-2.5 rounded-md border text-[11px] font-medium transition-colors"
                              style={
                                skAutoScope === key
                                  ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)', color: 'var(--accent)' }
                                  : { borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }
                              }
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </section>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              {/* Underline sub-tabs */}
              <div className="flex flex-wrap items-center gap-5 border-b" style={{ borderColor: 'var(--border-muted)' }}>
                {([
                  ['all', 'All', skills.length],
                  ['official', 'Official', skills.filter((s) => s.source === 'BUILTIN').length],
                  ['custom', 'My Skills', skills.filter((s) => s.source !== 'BUILTIN').length],
                  ['shared', 'Shared with me', skills.filter((s) => sharedSet.has(`skill:${s.id}`)).length],
                ] as const).map(([k, lbl, cnt]) => {
                  const active = skillFilter === k;
                  return (
                    <button
                      key={k}
                      className="pb-2.5 border-b-2 flex items-center gap-1.5 -mb-[1px]"
                      style={{
                        borderBottomColor: active ? 'var(--accent)' : 'transparent',
                        color: active ? 'var(--text)' : 'var(--text-muted)',
                        fontWeight: active ? 600 : 400,
                      }}
                      onClick={() => setSkillFilter(k)}
                    >
                      <span>{lbl}</span>
                      <span className="px-1.5 rounded-full text-[10px] font-mono" style={{ background: active ? 'var(--btn-primary-bg)' : 'var(--bg-subtle)', color: active ? 'var(--btn-primary-fg)' : 'var(--text-dim)' }}>{cnt}</span>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-2">
                {filteredSkills.map((s) => {
                  const isOfficial = s.source === 'BUILTIN';
                  const shareLabel = !isOfficial ? summarizeResourceShares(shares, 'skill', s.id) : 'Official';
                  return (
                    <div
                      key={s.id}
                      onClick={() => openEditSkill(s)}
                      className="p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors hover:border-[var(--border-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                    >
                      <div className="flex items-center gap-3.5 min-w-0 flex-1">
                        <SkillTile name={s.name} />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[13px]">{s.name.startsWith('/') ? s.name : `/${s.name}`}</span>
                            <span className="px-2 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--bg)', color: 'var(--text-muted)' }}>
                              {isOfficial ? 'Official' : 'Custom'}
                            </span>
                            {s.isAutoInject && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] flex items-center gap-1" style={{ background: 'var(--btn-sec-bg)', color: 'var(--warning)' }}>
                                <Zap size={10} /> auto-inject{s.autoInjectScope && s.autoInjectScope !== 'both' ? ` · ${s.autoInjectScope}` : ''}
                              </span>
                            )}
                            {(s.commands?.length ?? 0) > 0 && (
                              <span
                                className="px-2 py-0.5 rounded-full text-[10px] flex items-center gap-1"
                                style={{ background: 'var(--bg)', color: 'var(--text-muted)' }}
                                title={(s.commands ?? []).map((c) => `/${s.name} ${c.name}`).join(', ')}
                              >
                                <Terminal size={10} /> {s.commands!.length} cmd{s.commands!.length === 1 ? '' : 's'}
                              </span>
                            )}
                            {!isOfficial && shareLabel !== 'Private' && (
                              <span className="px-2 py-0.5 rounded-full text-[10px]" style={{ background: 'var(--btn-sec-bg)', color: 'var(--success)' }}>
                                {shareLabel}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-[12px]" style={{ color: 'var(--text-muted)' }}>
                            {s.description || 'No description.'}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <Switch
                          checked={s.isAutoInject}
                          disabled={isOfficial}
                          ariaLabel={`Auto inject ${s.name}`}
                          onCheckedChange={async (checked) => {
                            if (isOfficial) return;
                            await vcoreApi.updateSkill(s.id, { isAutoInject: checked });
                            await refreshAll();
                          }}
                        />
                        <button
                          className="h-7 px-2.5 rounded-lg border hover:bg-[var(--bg-hover)]"
                          style={{ borderColor: 'var(--border)' }}
                          onClick={async () => {
                            const r = await vcoreApi.materializeSkill(s.id);
                            setNotice(`Materialized to ${r.path}`);
                          }}
                        >
                          Write .skills/
                        </button>
                        <button
                          className="h-7 px-2.5 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1"
                          style={{ borderColor: 'var(--border)' }}
                          title="Duplicate skill (including files & commands)"
                          onClick={async () => {
                            const copy = await vcoreApi.duplicateSkill(s.id);
                            setNotice(`Duplicated to /${copy.name}`);
                            await refreshAll();
                          }}
                        >
                          <Copy size={11} /> {isOfficial ? 'Copy to mine' : ''}
                        </button>
                        {isOfficial && (
                          <button
                            className="h-7 px-2.5 rounded-lg border hover:bg-[var(--bg-hover)] flex items-center gap-1"
                            style={{ borderColor: 'var(--border)' }}
                            title="View skill files & commands"
                            onClick={() => openEditSkill(s)}
                          >
                            View
                          </button>
                        )}
                        {!isOfficial && (
                          <>
                            <button className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }} title="Share Skill" onClick={() => setShareState({ open: true, type: 'skill', id: s.id, name: s.name })}>
                              <Share2 size={11} />
                            </button>
                            <button className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }} onClick={() => openEditSkill(s)} title="Edit">
                              <Pencil size={11} />
                            </button>
                            <button className="h-7 px-2 rounded-lg border hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)', color: 'var(--error)' }} onClick={() => setConfirmDelete({ label: 'skill', name: s.name, run: async () => { await vcoreApi.deleteSkill(s.id); await refreshAll(); } })} title="Delete">
                              <Trash2 size={11} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )
        )}

        {/* MCP & ACP TAB (Full VCORE MCP Servers + 150+ Official Catalog) */}
        {tab === 'mcp' && (
          <McpServersPanel
            templates={templates}
            servers={mcpServers}
            acpInfo={acpInfo}
            shares={shares}
            onRefresh={refreshAll}
            onShare={(target) => setShareState({ open: true, ...target })}
            onNotice={setNotice}
          />
        )}

        {/* VAULT TAB */}
        {tab === 'vault' && (
          <div className="space-y-4">
            <form
              className="p-4 rounded-xl border grid grid-cols-1 md:grid-cols-4 gap-2"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!credCode.trim() || !credSecret.trim()) return;
                await vcoreApi.upsertCredential({
                  code: credCode.trim(),
                  data: { token: credSecret.trim() },
                  allowedHosts: credHosts.split(',').map((s) => s.trim()).filter(Boolean),
                });
                setCredCode(''); setCredSecret('');
                await refreshAll();
              }}
            >
              <input className="h-8 px-2.5 rounded-lg border outline-none font-mono" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Code (e.g. github)" value={credCode} onChange={(e) => setCredCode(e.target.value)} required />
              <input type="password" className="h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Secret value ({cred.<code>.token})" value={credSecret} onChange={(e) => setCredSecret(e.target.value)} required />
              <input className="h-8 px-2.5 rounded-lg border outline-none font-mono" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Allowed hosts (comma-sep)" value={credHosts} onChange={(e) => setCredHosts(e.target.value)} />
              <button type="submit" className="h-8 rounded-lg font-medium" style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}>Save Credential</button>
            </form>
            <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
              {creds.length === 0 ? (
                <div className="p-6 text-center" style={{ color: 'var(--text-muted)' }}>No vault secrets saved yet. Add a token above with host pinning.</div>
              ) : (
                creds.map((c) => (
                  <div key={c.id} className="p-3.5 flex items-center justify-between">
                    <div>
                      <div className="font-mono font-medium">{`{cred.${c.code}.token}`}</div>
                      <div style={{ color: 'var(--text-muted)' }}>Pinned Hosts: {c.allowedHosts.join(', ') || 'none'}</div>
                    </div>
                    <button className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]" title="Delete" onClick={() => setConfirmDelete({ label: 'credential', name: c.code, run: async () => { await vcoreApi.deleteCredential(c.id); await refreshAll(); } })}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* WORKFLOWS TAB */}
        {tab === 'workflows' && (
          <WorkflowStudio
            workflows={workflows}
            shares={shares}
            onRefresh={refreshAll}
            onShare={(target) => setShareState({ open: true, ...target })}
            onNotice={setNotice}
          />
        )}

        {/* AUTOMATIONS TAB (formerly Scheduler) */}
        {tab === 'scheduler' && (
          <AutomationsPanel
            automations={automations}
            workflows={workflows}
            assistants={assistants}
            users={users}
            activeThreadId={activeThreadId}
            onRefresh={refreshAll}
            onNotice={setNotice}
          />
        )}

        {tab === 'artifacts' && <ArtifactsPanel onFix={onArtifactFix} thread={activeThreadId} share={a => setShareState({ open: true, type: 'artifact', id: a.id, name: a.title })} />}

        {/* CHANNELS TAB */}
        {tab === 'channels' && (
          <div className="space-y-4">
            <form
              className="p-4 rounded-xl border grid grid-cols-1 md:grid-cols-3 gap-2 items-center"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!chName.trim()) return;
                await vcoreApi.createChannel({ name: chName.trim(), platform: chPlatform });
                setChName('');
                await refreshAll();
              }}
            >
              <input className="h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Channel Name" value={chName} onChange={(e) => setChName(e.target.value)} required />
              <Combobox
                className="w-full"
                value={chPlatform}
                options={[
                  { value: 'telegram', label: 'Telegram' },
                  { value: 'slack', label: 'Slack' },
                  { value: 'discord', label: 'Discord' },
                  { value: 'whatsapp', label: 'WhatsApp' },
                ]}
                onChange={setChPlatform}
              />
              <button type="submit" className="h-8 rounded-lg font-medium" style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}>Add Channel</button>
            </form>
            <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
              {channels.length === 0 ? (
                <div className="p-6 text-center" style={{ color: 'var(--text-muted)' }}>No external messaging channels connected yet.</div>
              ) : (
                channels.map((c) => (
                  <div key={c.id} className="p-3.5 flex items-center justify-between">
                    <div>
                      <div className="font-medium uppercase">{c.platform} · {c.name}</div>
                      <div className="font-mono" style={{ color: 'var(--text-muted)' }}>Webhook Token: {c.webhookToken}</div>
                    </div>
                    <button className="p-1.5 rounded hover:bg-[var(--bg-hover)]" title="Delete" onClick={() => setConfirmDelete({ label: 'channel', name: c.name, run: async () => { await vcoreApi.deleteChannel(c.id); await refreshAll(); } })}><Trash2 size={12} /></button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {confirmResetAsst && (
        <ConfirmDialog
          variant="primary"
          title="Reset official assistant?"
          message={
            <>
              Reset <span className="font-semibold text-[var(--text)]">{confirmResetAsst.name}</span> back to its default name, avatar, system prompt, starter prompts, skills, MCP servers, and model?
            </>
          }
          confirmText="Reset to Default"
          onNo={() => setConfirmResetAsst(null)}
          onYes={async () => {
            await vcoreApi.resetAssistant(confirmResetAsst.id);
            setAsstEditorOpen(false);
            setNotice(`Reset "${confirmResetAsst.name}" to default.`);
            await refreshAll();
          }}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          variant="danger"
          title={`Delete ${confirmDelete.label}?`}
          message={
            <>
              Are you sure you want to delete <span className="font-semibold text-[var(--text)]">{confirmDelete.name}</span>? This action cannot be undone.
            </>
          }
          confirmText="Delete"
          onNo={() => setConfirmDelete(null)}
          onYes={confirmDelete.run}
        />
      )}

      {shareState && (
        <ShareDialog
          open={shareState.open}
          resourceType={shareState.type}
          resourceId={shareState.id}
          resourceName={shareState.name}
          users={users}
          shares={shares}
          onSharesChange={onSharesChange}
          onClose={() => setShareState(null)}
        />
      )}

      {importOpen && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(3px)' }}
          {...importBackdrop}
        >
          <form
            role="dialog"
            aria-modal="true"
            onSubmit={submitImportSkill}
            className="w-full max-w-lg rounded-2xl border p-5 space-y-4 shadow-2xl text-xs"
            style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-semibold">Import skill</h3>
                <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Import a standardized skill folder (<span className="font-mono">SKILL.md</span>, <span className="font-mono">commands/</span>, <span className="font-mono">references/</span>, <span className="font-mono">scripts/</span>).
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                disabled={importBusy}
                onClick={() => setImportOpen(false)}
                className="h-7 w-7 rounded-lg inline-flex items-center justify-center hover:bg-[var(--bg-hover)]"
              >
                <X size={14} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg border" style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border)' }}>
              <button
                type="button"
                onClick={() => { setImportMode('github'); setImportErr(null); }}
                className="h-8 rounded-md font-medium inline-flex items-center justify-center gap-1.5"
                style={importMode === 'github' ? { background: 'var(--bg-elevated)', color: 'var(--text)' } : { color: 'var(--text-muted)' }}
              >
                <Github size={13} /> GitHub URL
              </button>
              <button
                type="button"
                onClick={() => { setImportMode('folder'); setImportErr(null); }}
                className="h-8 rounded-md font-medium inline-flex items-center justify-center gap-1.5"
                style={importMode === 'folder' ? { background: 'var(--bg-elevated)', color: 'var(--text)' } : { color: 'var(--text-muted)' }}
              >
                <FolderOpen size={13} /> Local folder
              </button>
            </div>

            {importMode === 'github' ? (
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>GitHub repository or folder URL *</span>
                  <input
                    autoFocus
                    required
                    value={importUrl}
                    onChange={(e) => setImportUrl(e.target.value)}
                    placeholder="https://github.com/owner/repo/tree/main/skills/my-skill"
                    className="w-full h-9 px-3 rounded-lg border font-mono text-[11.5px] outline-none"
                    style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>GitHub token (optional, private repos)</span>
                  <input
                    type="password"
                    value={importToken}
                    onChange={(e) => setImportToken(e.target.value)}
                    placeholder="ghp_..."
                    className="w-full h-8 px-3 rounded-lg border font-mono text-[11px] outline-none"
                    style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                  />
                </label>
              </div>
            ) : (
              <div className="space-y-1">
                <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>Skill folder path *</span>
                <div className="flex gap-2">
                  <input
                    autoFocus
                    required
                    value={importFolder}
                    onChange={(e) => setImportFolder(e.target.value)}
                    placeholder="X:\path\to\my-skill"
                    className="flex-1 h-9 px-3 rounded-lg border font-mono text-[11.5px] outline-none"
                    style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                  />
                  {isTauriDesktop() && (
                    <button
                      type="button"
                      className="h-9 px-3 rounded-lg border inline-flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border)' }}
                      onClick={async () => {
                        const dir = await window.__TAURI_INTERNALS__?.invoke<string | null>('pick_directory_dialog', {
                          initialDir: importFolder || undefined,
                        });
                        if (dir) setImportFolder(dir);
                      }}
                    >
                      <FolderOpen size={13} /> Browse
                    </button>
                  )}
                </div>
              </div>
            )}

            <label className="block space-y-1">
              <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>Custom slug (optional)</span>
              <input
                value={importName}
                onChange={(e) => setImportName(e.target.value)}
                placeholder="Defaults to SKILL.md name or folder name"
                className="w-full h-8 px-3 rounded-lg border font-mono text-[11px] outline-none"
                style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
              />
            </label>

            {importErr && (
              <div className="px-3 py-2 rounded-lg border text-[11px]" style={{ borderColor: 'var(--error)', color: 'var(--error)' }}>
                {importErr}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-muted)' }}>
              <button
                type="button"
                disabled={importBusy}
                onClick={() => setImportOpen(false)}
                className="h-8 px-3 rounded-lg border hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={importBusy || (importMode === 'github' ? !importUrl.trim() : !importFolder.trim())}
                className="h-8 px-4 rounded-lg font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
              >
                {importBusy && <Loader2 size={12} className="animate-spin" />}
                Import skill
              </button>
            </div>
          </form>
        </div>
      )}
      {asstCropSrc && (
        <AvatarCropModal
          imageSrc={asstCropSrc}
          title="Crop assistant avatar"
          shape="rounded"
          outputSize={256}
          onClose={() => setAsstCropSrc(null)}
          onSave={(dataUrl) => {
            setAsstAvatar(dataUrl);
            setAsstCropSrc(null);
          }}
        />
      )}
    </div>
  );
}
