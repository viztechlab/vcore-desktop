import {AgentSettings} from './AgentSettings';
import { useKeyedState } from '../lib/use-keyed-state';
import {ConfirmDialog as AreaConfirm} from './ConfirmDialog';
import {lazy,Suspense} from 'react';
const WorkingAreas=lazy(()=>import('../areas/WorkingAreas'));
import {Building2,Bell} from 'lucide-react';
import {NotificationSettings} from './NotificationSettings';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Camera, Check, ChevronRight, Compass, Cpu, Database, Download, Globe, Headphones, Keyboard, Palette, Pencil, Power, PowerOff, Search, Server, SlidersHorizontal, Smartphone, Sparkles, Trash2, UserCircle, Users, X } from 'lucide-react';
import { AppearanceSettings } from './AppearanceSettings';
import { AudioSettings } from './AudioSettings';
import { AvatarPicker } from './ui/AvatarPicker';
import { DownloadSettings } from './DownloadSettings';
import { ShortcutsSettings } from './ShortcutsSettings';
import { buildDynamicSettingsIndex, searchSettingsIndex, type SettingSearchResult } from '../lib/settings-search';
import { AppMode, AvatarDto, MaintenanceStatus, ModeStatus, ProviderDto, RemoteWorkspaceDto, ShareGrantDto, UserDto, vcoreApi } from '../lib/api';
import { AiBackendsPanel } from './AiBackendsPanel';
import { AvatarStudio } from './AvatarStudio';
import { AvatarCropModal, readImageFileAsDataUrl } from './AvatarCropModal';
import { RemoteAgentsPanel } from './RemoteAgentsPanel';
import { PairingSettings } from './PairingSettings';
import { PilotSettings } from './PilotSettings';
import { PreferencesSettings } from './PreferencesSettings';
import { UserProfilePanel } from './UserProfilePanel';
import { tauriBridge } from '../lib/tauri';

export type SettingsSection = 'agent' | 'preferences' | 'appearance' | 'shortcuts' | 'notifications' | 'audio' | 'downloads' | 'profile' | 'avatars' | 'areas' | 'backends' | 'pilot' | 'mode' | 'pairing' | 'users' | 'remotes' | 'maintenance';

interface Props {
  approvals: import('react').ComponentProps<typeof AgentSettings>['approvals'];
  projects: {id:string;name:string}[];
  serverOnline: boolean;
  onRemoteOpen:(id:string)=>Promise<void>;
  onOpenPilot?: () => void;
  modeStatus: ModeStatus;
  onModeChange: (next: ModeStatus) => void;
  providers: ProviderDto[];
  onProvidersChange: (next: ProviderDto[]) => void;
  users: UserDto[];
  currentUser: UserDto | null;
  onUsersChange: (next: UserDto[]) => void;
  onCurrentUserUpdated?: (next: UserDto) => void;
  initialSection?: SettingsSection;
  focusSearchNonce?: number;
  remoteWorkspaces: RemoteWorkspaceDto[];
  onRefreshRemotes: () => Promise<void>;
  maintStatus: MaintenanceStatus | null;
  onMaintChange: (next: MaintenanceStatus) => void;
  shares: ShareGrantDto[];
  onSharesChange: (next: ShareGrantDto[]) => void;

  onBack: () => void;
}

function renderHighlighted(text: string, query: string) {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return text;
  const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(${escaped.join('|')})`, 'ig');
  const parts = text.split(re);
  let offset = 0;
  return parts.map((part) => {
    const start = offset;
    offset += part.length;
    return tokens.some((t) => part.toLowerCase() === t) ? (
      <mark
        key={start}
        className="rounded px-0.5"
        style={{ background: 'var(--accent-soft)', color: 'var(--text)' }}
      >
        {part}
      </mark>
    ) : (
      <span key={start}>{part}</span>
    );
  });
}

export function SettingsView(props: Props) {
  const [areaDirty,setAreaDirty]=useState(false)
  const [leave,setLeave]=useState<(()=>void)|null>(null)
  function navigate(go:()=>void){if(section==='areas'&&areaDirty)setLeave(()=>go);else go()}
  const [storage,setStorage]=useState<Record<string,number>>();
  const [storageError,setStorageError]=useState('');
  const [section, setSection] = useState<SettingsSection>(props.initialSection || 'backends');
  const [prevInitialSection, setPrevInitialSection] = useState(props.initialSection);
  if (prevInitialSection !== props.initialSection) {
    setPrevInitialSection(props.initialSection);
    if (props.initialSection) setSection(props.initialSection);
  }
  const [joinUrl, setJoinUrl] = useState(props.modeStatus.joinUrl || '');
  const [hostPort, setHostPort] = useState(String(props.modeStatus.port || 8790));
  const [uUsername, setUUsername] = useState('');
  const [uDisplay, setUDisplay] = useState('');
  const [uPass, setUPass] = useState('');
  const [uAdmin, setUAdmin] = useState(false);
  const [userErr, setUserErr] = useState<string | null>(null);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editUserForm, setEditUserForm] = useState({
    displayName: '',
    email: '',
    phone: '',
    nickname: '',
    bio: '',
    password: '',
    isAdmin: false,
    isActive: true,
    avatarUrl: '',
    sceneAvatarId: '',
  });
  const [avatars, setAvatars] = useState<AvatarDto[]>([]);
  const userAvatarFileRef = useRef<HTMLInputElement | null>(null);
  const [userAvatarCropSrc, setUserAvatarCropSrc] = useState<string | null>(null);
  const [userBusyId, setUserBusyId] = useState<string | null>(null);
  const [deleteUserTarget, setDeleteUserTarget] = useState<UserDto | null>(null);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [installMode, setInstallMode] = useState<'installer' | 'portable' | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<Awaited<ReturnType<typeof tauriBridge.checkForUpdates>> | null>(null);
  const [updateProgress, setUpdateProgress] = useState<Awaited<ReturnType<typeof tauriBridge.getUpdateProgress>> | null>(null);

  useEffect(() => {
    let active = true;
    tauriBridge.getAppVersion().then((v) => { if (active) setAppVersion(v); }).catch(() => {});
    tauriBridge.getInstallMode().then((m) => { if (active) setInstallMode(m); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const [searchQuery, setSearchQuery] = useState('');
  const [pendingHighlight, setPendingHighlight] = useState<{ section: SettingsSection; text: string; nonce: number } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!props.focusSearchNonce) return;
    const t = window.setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(t);
  }, [props.focusSearchNonce]);

  useEffect(() => {
    if (!props.serverOnline) return;
    void vcoreApi.listAvatars().then(setAvatars).catch(() => {});
  }, [props.serverOnline]);

  async function handleUserAvatarPick(file: File | undefined) {
    if (!file) return;
    setUserErr(null);
    if (!file.type.startsWith('image/')) {
      setUserErr('Please select an image file (PNG, JPG, WebP, etc.).');
      return;
    }
    try {
      const dataUrl = await readImageFileAsDataUrl(file);
      setUserAvatarCropSrc(dataUrl);
    } catch (err) {
      setUserErr(err instanceof Error ? err.message : 'Failed to process image.');
    }
  }

  const currentUserId = props.currentUser?.id
    ?? props.users.find((u) => u.username === 'local')?.id
    ?? null;
  const activeAdminCount = props.users.filter((u) => u.isAdmin && u.isActive).length;
  const userActionBtn =
    'h-7 px-2.5 rounded-lg border inline-flex items-center gap-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:cursor-not-allowed';

  const navGroups: Array<{
    title: string;
    items: Array<{ id: SettingsSection; label: string; icon: typeof Cpu }>;
  }> = [
    {
      title: 'Preferences',
      items: [
        { id: 'preferences', label: 'General', icon: SlidersHorizontal },
        { id: 'agent', label: 'Agent', icon: Cpu },
        { id: 'appearance', label: 'Appearance', icon: Palette },
        { id: 'audio', label: 'Voice & Audio', icon: Headphones },
        { id: 'shortcuts', label: 'Keyboard Shortcuts', icon: Keyboard },
        { id: 'notifications', label: 'Notifications', icon: Bell },
        { id: 'downloads', label: 'Downloads', icon: Download },
      ],
    },
    {
      title: 'Agent & Studio',
      items: [
        { id: 'backends', label: 'AI Backends', icon: Cpu },
        { id: 'pilot', label: 'VCORE Pilot', icon: Compass },
        { id: 'avatars', label: 'Avatars', icon: Sparkles },
        { id: 'areas', label: 'Working Areas', icon: Building2 },
      ],
    },
    {
      title: 'Connectivity',
      items: [
        { id: 'pairing', label: 'Pairing', icon: Smartphone },
        { id: 'mode', label: 'Mode & Network', icon: Globe },
        { id: 'remotes', label: 'Remote Workspaces', icon: Server },
      ],
    },
    {
      title: 'Account & System',
      items: [
        { id: 'profile', label: 'Profile', icon: UserCircle },
        { id: 'users', label: 'Users & Access', icon: Users },
        { id: 'maintenance', label: 'Storage & Updates', icon: Database },
      ],
    },
  ];
  const navItems = navGroups.flatMap((g) => g.items);

  const sectionLabels = Object.fromEntries(navItems.map((i) => [i.id, i.label])) as Record<SettingsSection, string>;

  const searchEntries = useMemo(
    () =>
      buildDynamicSettingsIndex({
        providers: props.providers,
        users: props.users,
        remoteWorkspaces: props.remoteWorkspaces,
      }),
    [props.providers, props.users, props.remoteWorkspaces],
  );

  const searchResults = useMemo(
    () => searchSettingsIndex(searchEntries, sectionLabels, searchQuery),
    [searchEntries, sectionLabels, searchQuery],
  );

  const matchCountBySection = useMemo(() => {
    const map = new Map<SettingsSection, number>();
    for (const r of searchResults) {
      map.set(r.entry.section, (map.get(r.entry.section) ?? 0) + 1);
    }
    return map;
  }, [searchResults]);

  const [activeSearchIdx, setActiveSearchIdx] = useKeyedState(searchQuery, 0);

  // Ctrl+F or "/" focuses the Settings search box
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || (e.target as HTMLElement | null)?.isContentEditable) return;
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Scroll to and briefly highlight the matched setting after navigating from search results
  const [prevEmptyHighlight, setPrevEmptyHighlight] = useState(pendingHighlight);
  if (prevEmptyHighlight !== pendingHighlight) {
    setPrevEmptyHighlight(pendingHighlight);
    if (pendingHighlight && pendingHighlight.section === section && !pendingHighlight.text.trim()) {
      setPendingHighlight(null);
    }
  }
  useEffect(() => {
    if (!pendingHighlight || pendingHighlight.section !== section) return;
    const needle = pendingHighlight.text.trim().toLowerCase();
    if (!needle) return;

    let timer2: number | null = null;
    const attempt = (): boolean => {
      const root = contentScrollRef.current;
      if (!root) return false;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let hitEl: HTMLElement | null = null;
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const val = (node.textContent || '').trim().toLowerCase();
        if (val && val.includes(needle)) {
          const parent = node.parentElement;
          if (parent && parent.offsetParent !== null) {
            hitEl = parent;
            break;
          }
        }
      }
      if (!hitEl) return false;
      const targetRow =
        (hitEl.closest('.p-4, .py-2\\.5, .p-3, label, section > div') as HTMLElement | null) || hitEl;
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetRow.classList.remove('vc-setting-flash');
      void targetRow.offsetWidth;
      targetRow.classList.add('vc-setting-flash');
      window.setTimeout(() => targetRow.classList.remove('vc-setting-flash'), 1850);
      setPendingHighlight(null);
      return true;
    };

    const timer1 = window.setTimeout(() => {
      if (!attempt()) {
        timer2 = window.setTimeout(() => {
          attempt();
          setPendingHighlight(null);
        }, 280);
      }
    }, 70);

    return () => {
      window.clearTimeout(timer1);
      if (timer2 !== null) window.clearTimeout(timer2);
    };
  }, [pendingHighlight, section]);

  function openSearchResult(res: SettingSearchResult) {
    const go = () => {
      setSearchQuery('');
      setSection(res.entry.section);
      setPendingHighlight({
        section: res.entry.section,
        text: res.entry.matchText || res.entry.title,
        nonce: Date.now(),
      });
    };
    if (res.entry.section !== section) navigate(go);
    else go();
  }

  const [modeError,setModeError]=useState("")
  async function handleModeSwitch(mode: AppMode) {
    if (!props.serverOnline) return;
    setModeError("");try{const next = await vcoreApi.setMode({
      mode,
      port: Number(hostPort) || 8790,
      joinUrl: mode === 'join' ? joinUrl.trim() || undefined : undefined,
      mdnsEnabled: props.modeStatus.mdnsEnabled,
    });
    props.onModeChange(next);}catch(e){setModeError(String(e))}
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setUserErr(null);
    try {
      const created = await vcoreApi.createUser({
        username: uUsername.trim(),
        displayName: uDisplay.trim(),
        password: uPass,
        isAdmin: uAdmin,
      });
      props.onUsersChange([...props.users, created]);
      setUUsername('');
      setUDisplay('');
      setUPass('');
      setUAdmin(false);
    } catch (err) {
      setUserErr(err instanceof Error ? err.message : 'Failed to create user');
    }
  }

  function startEditUser(u: UserDto) {
    setUserErr(null);
    setEditingUserId(u.id);
    setEditUserForm({
      displayName: u.displayName || '',
      email: u.email || '',
      phone: u.phone || '',
      nickname: u.nickname || '',
      bio: u.bio || '',
      password: '',
      isAdmin: Boolean(u.isAdmin),
      isActive: Boolean(u.isActive),
      avatarUrl: u.avatarUrl || '',
      sceneAvatarId: u.sceneAvatarId || '',
    });
  }

  async function handleUpdateUser(e: FormEvent, u: UserDto) {
    e.preventDefault();
    setUserErr(null);
    setUserBusyId(u.id);
    try {
      const updated = await vcoreApi.updateUser(u.id, {
        displayName: editUserForm.displayName.trim(),
        email: editUserForm.email,
        phone: editUserForm.phone,
        nickname: editUserForm.nickname,
        bio: editUserForm.bio,
        isAdmin: editUserForm.isAdmin,
        isActive: editUserForm.isActive,
        avatarUrl: editUserForm.avatarUrl,
        sceneAvatarId: editUserForm.sceneAvatarId,
        ...(editUserForm.password.trim() ? { password: editUserForm.password } : {}),
      });
      props.onUsersChange(props.users.map((x) => (x.id === updated.id ? updated : x)));
      if (props.currentUser?.id === updated.id) props.onCurrentUserUpdated?.(updated);
      setEditingUserId(null);
      setEditUserForm((f) => ({ ...f, password: '' }));
    } catch (err) {
      setUserErr(err instanceof Error ? err.message : 'Failed to update user');
    } finally {
      setUserBusyId(null);
    }
  }

  async function handleToggleUserActive(u: UserDto) {
    setUserErr(null);
    setUserBusyId(u.id);
    try {
      const updated = await vcoreApi.updateUser(u.id, { isActive: !u.isActive });
      props.onUsersChange(props.users.map((x) => (x.id === updated.id ? updated : x)));
      if (props.currentUser?.id === updated.id) props.onCurrentUserUpdated?.(updated);
    } catch (err) {
      setUserErr(err instanceof Error ? err.message : 'Failed to update user');
    } finally {
      setUserBusyId(null);
    }
  }

  async function handleDeleteUser(u: UserDto) {
    setUserErr(null);
    setUserBusyId(u.id);
    try {
      await vcoreApi.deleteUser(u.id);
      props.onUsersChange(props.users.filter((x) => x.id !== u.id));
      if (editingUserId === u.id) setEditingUserId(null);
    } catch (err) {
      setUserErr(err instanceof Error ? err.message : 'Failed to delete user');
      throw err;
    } finally {
      setUserBusyId(null);
    }
  }

  return (
    <div className="flex-1 flex flex-col md:flex-row min-h-0 min-w-0">
      {/* Responsive Settings Navigation: top horizontal pill bar on mobile, split sidebar on md+ */}
      <aside
        className="w-full md:w-56 md:min-w-56 border-b md:border-b-0 md:border-r flex flex-col p-2.5 md:p-3 gap-1.5 md:gap-1 shrink-0"
        style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-sidebar)' }}
      >
        <div className="flex items-center justify-between md:block">
          <button
            className="h-8 px-2.5 md:mb-2 rounded-lg flex items-center gap-2 text-xs font-medium hover:bg-[var(--bg-hover)] text-left"
            style={{ color: 'var(--text-muted)' }}
            onClick={()=>navigate(props.onBack)}
          >
            <ArrowLeft size={14} /> Back to Workspace
          </button>
          <div className="hidden md:block px-2.5 pb-1 text-[11px] font-medium" style={{ color: 'var(--text-dim)' }}>Settings</div>
        </div>
        <div className="relative md:mb-1.5">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
            style={{ color: 'var(--text-dim)' }}
          />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setSearchQuery('');
                searchInputRef.current?.blur();
              } else if (e.key === 'ArrowDown' && searchResults.length > 0) {
                e.preventDefault();
                setActiveSearchIdx((i) => (i + 1) % searchResults.length);
              } else if (e.key === 'ArrowUp' && searchResults.length > 0) {
                e.preventDefault();
                setActiveSearchIdx((i) => (i - 1 + searchResults.length) % searchResults.length);
              } else if (e.key === 'Enter' && searchResults.length > 0) {
                e.preventDefault();
                const pick = searchResults[Math.min(activeSearchIdx, searchResults.length - 1)];
                if (pick) openSearchResult(pick);
              }
            }}
            placeholder="Search settings…"
            aria-label="Search settings"
            className="w-full h-8 pl-7 pr-7 rounded-lg border text-xs outline-none"
            style={{
              background: 'var(--input-bg)',
              borderColor: searchQuery ? 'var(--border-hover)' : 'var(--input-border)',
              color: 'var(--text)',
            }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
              aria-label="Clear settings search"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
            >
              <X size={12} />
            </button>
          )}
        </div>
        <div className="flex flex-row md:flex-col gap-1 md:gap-3 vc-scroll-x-clean md:overflow-y-auto pb-0.5 md:pb-2 md:flex-1 md:min-h-0">
          {navGroups.map((group) => (
            <div key={group.title} className="flex flex-row md:flex-col gap-1 md:gap-0.5 shrink-0">
              <div
                className="hidden md:block px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider select-none"
                style={{ color: 'var(--text-dim)' }}
              >
                {group.title}
              </div>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = !searchQuery.trim() && section === item.id;
                const matchCount = searchQuery.trim() ? (matchCountBySection.get(item.id) ?? 0) : 0;
                const dimmed = Boolean(searchQuery.trim()) && matchCount === 0;
                return (
                  <button
                    key={item.id}
                    className="h-8 px-2.5 rounded-lg flex items-center gap-2 text-xs text-left shrink-0 transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: active ? 'var(--bg-active)' : 'transparent',
                      color: active ? 'var(--text)' : 'var(--text-muted)',
                      fontWeight: active ? 500 : 400,
                      opacity: dimmed ? 0.42 : 1,
                    }}
                    onClick={() => {
                      const firstInSection = searchQuery.trim()
                        ? searchResults.find((r) => r.entry.section === item.id)
                        : null;
                      if (firstInSection) {
                        openSearchResult(firstInSection);
                      } else {
                        setSearchQuery('');
                        if (item.id !== section) navigate(() => setSection(item.id));
                      }
                    }}
                  >
                    <Icon size={14} className="shrink-0" />
                    <span className="whitespace-nowrap flex-1">{item.label}</span>
                    {matchCount > 0 && (
                      <span
                        className="px-1.5 py-0.5 rounded-full text-[10px] font-mono tabular-nums"
                        style={{ background: 'var(--bg-active)', color: 'var(--text)' }}
                      >
                        {matchCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </aside>
      {leave&&<AreaConfirm title="Leave Working Areas?" message="Your draft has unsaved changes." variant="danger" confirmText="Discard and leave" onYes={leave} onNo={()=>setLeave(null)}/>}

      <div ref={contentScrollRef} className="flex-1 overflow-y-auto p-3.5 sm:p-6 md:p-8 min-w-0">
        {searchQuery.trim() ? (
          <div className="max-w-3xl mx-auto space-y-4 text-xs">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold tracking-tight">
                  Search results for &ldquo;{searchQuery.trim()}&rdquo;
                </h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {searchResults.length === 0
                    ? 'No matching settings found.'
                    : `${searchResults.length} matching setting${searchResults.length === 1 ? '' : 's'} across ${matchCountBySection.size} section${matchCountBySection.size === 1 ? '' : 's'}. Click any item to jump directly to it.`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="h-7 px-2.5 rounded-lg border text-[11px] hover:bg-[var(--bg-hover)] shrink-0"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              >
                Clear search
              </button>
            </div>

            {searchResults.length === 0 ? (
              <div
                className="p-6 rounded-xl border text-center space-y-2"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
              >
                <div className="font-medium" style={{ color: 'var(--text)' }}>
                  No settings matched &ldquo;{searchQuery.trim()}&rdquo;
                </div>
                <p style={{ color: 'var(--text-muted)' }}>
                  Try searching for keywords like <span className="font-mono">theme</span>,{' '}
                  <span className="font-mono">https</span>, <span className="font-mono">voice</span>,{' '}
                  <span className="font-mono">smtp</span>, <span className="font-mono">font</span>,{' '}
                  <span className="font-mono">download</span>, or an AI model name.
                </p>
              </div>
            ) : (
              <div
                className="rounded-xl border divide-y overflow-hidden"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
              >
                {searchResults.map((res, idx) => {
                  const navMeta = navItems.find((n) => n.id === res.entry.section);
                  const SecIcon = navMeta?.icon || SlidersHorizontal;
                  const isActive = idx === activeSearchIdx;
                  return (
                    <button
                      key={res.entry.id}
                      type="button"
                      onMouseEnter={() => setActiveSearchIdx(idx)}
                      onClick={() => openSearchResult(res)}
                      className="w-full p-3.5 text-left flex items-center justify-between gap-3 transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        borderColor: 'var(--border-muted)',
                        background: isActive ? 'var(--bg-hover)' : 'transparent',
                      }}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                          <SecIcon size={12} className="shrink-0" />
                          <span className="font-medium" style={{ color: 'var(--text-muted)' }}>
                            {res.sectionLabel}
                          </span>
                          <span>&rsaquo;</span>
                          <span>{res.entry.group}</span>
                          {res.entry.badge && (
                            <span
                              className="px-1.5 py-0.5 rounded font-mono text-[10px] border"
                              style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--text-muted)' }}
                            >
                              {res.entry.badge}
                            </span>
                          )}
                        </div>
                        <div className="font-semibold text-[13px]" style={{ color: 'var(--text)' }}>
                          {renderHighlighted(res.entry.title, searchQuery)}
                        </div>
                        <div className="leading-snug" style={{ color: 'var(--text-muted)' }}>
                          {renderHighlighted(res.entry.description, searchQuery)}
                        </div>
                      </div>
                      <ChevronRight size={15} className="shrink-0" style={{ color: 'var(--text-dim)' }} />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
        <div className={section==='areas'?'min-w-0':'max-w-4xl mx-auto'}>
          {section==='areas'&&<Suspense fallback="Loading Working Areas..."><WorkingAreas onDirty={setAreaDirty} user={props.currentUser||props.users[0]||null}/></Suspense>}
          {section === 'profile' && (
            <UserProfilePanel openStudio={()=>setSection('avatars')}
              serverOnline={props.serverOnline}
              user={props.currentUser || props.users[0] || null}
              onUserUpdated={(updated) => {
                props.onUsersChange(props.users.map((u) => (u.id === updated.id ? updated : u)));
                props.onCurrentUserUpdated?.(updated);
              }}
            />
          )}

          {section === 'preferences' && <PreferencesSettings />}
          {section === 'agent' && <AgentSettings approvals={props.approvals} projects={props.projects} providers={props.providers}/>}
          {section === 'appearance' && <AppearanceSettings />}
          {section === 'shortcuts' && <ShortcutsSettings />}
          {section==='notifications' && <NotificationSettings/>}
          {section==='audio' && <AudioSettings />}
          {section==='downloads' && <DownloadSettings/>}
          {section === 'avatars' && (
            <AvatarStudio serverOnline={props.serverOnline} />
          )}

          {section === 'backends' && (
            <AiBackendsPanel
              serverOnline={props.serverOnline}
              providers={props.providers}
              onProvidersChange={props.onProvidersChange}
              users={props.users}
              shares={props.shares}
              onSharesChange={props.onSharesChange}
            />
          )}

          {section === 'pilot' && (
            <PilotSettings providers={props.providers} onOpenPilot={props.onOpenPilot} onOpenAudio={() => navigate(() => setSection('audio'))} />
          )}

          {section === 'mode' && (
            <div className="space-y-4 text-xs">
              <div>
                <h2 className="text-base font-semibold tracking-tight">Deployment Mode &amp; Networking</h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Private workspaces stay on this device. Only invited Team channels sync with a host.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {(
                  [
                    { id: 'local', title: 'LOCAL Mode', desc: 'Single-user embedded SQLite WAL with zero login wall.' },
                    { id: 'host', title: 'HOST Mode', desc: 'Share invited Team channels over TLS. Private chats stay here.' },
                    { id: 'join', title: 'JOIN Mode', desc: 'Enter the host address below, then select Join. Personal files stay local.' },
                  ] as const
                ).map((card) => {
                  const active = props.modeStatus.mode === card.id;
                  return (
                    <button
                      key={card.id}
                      className="p-4 rounded-xl border text-left space-y-1.5 transition-colors"
                      style={{
                        borderColor: active ? 'var(--border-hover)' : 'var(--border)',
                        background: active ? 'var(--bg-elevated)' : 'var(--bg-subtle)',
                      }}
                      onClick={() => handleModeSwitch(card.id)}
                    >
                      <div className="flex items-center justify-between font-semibold">
                        <span>{card.title}</span>
                        {active && <span className="w-2 h-2 rounded-full" style={{ background: 'var(--success)' }} />}
                      </div>
                      <p style={{ color: 'var(--text-muted)' }}>{card.desc}</p>
                    </button>
                  );
                })}
              </div>

              <div className="p-4 rounded-xl border space-y-3" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="space-y-1 block">
                    <span style={{ color: 'var(--text-muted)' }}>Team port</span>
                    <input className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} value={hostPort} onChange={(e) => setHostPort(e.target.value)} />
                  </label>
                  <label className="space-y-1 block">
                    <span style={{ color: 'var(--text-muted)' }}>Host IP and Team port</span>
                    <input className="w-full h-8 px-2.5 rounded-lg border font-mono outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} value={joinUrl} onChange={(e) => setJoinUrl(e.target.value)} placeholder="192.168.1.8:8790" />
                  </label>
                </div>
                <div className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                  {modeError&&<p role='alert'>{modeError}</p>}Private API · {props.modeStatus.bindAddr} {props.modeStatus.mode==='host'&&<> · Team addresses {props.modeStatus.lanAddresses.map(ip=>ip+':'+props.modeStatus.port).join(', ')}</>}
                </div>
              </div>
            </div>
          )}

          {section === 'users' && (
            <div className="space-y-4 text-xs">
              <div>
                <h2 className="text-base font-semibold tracking-tight">Workspace Users &amp; Access</h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Manage multi-user accounts for HOST mode and inspect share grants.
                </p>
              </div>
              <form onSubmit={handleCreateUser} className="p-4 rounded-xl border grid grid-cols-1 md:grid-cols-5 gap-2.5 items-end" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
                <input className="h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Username" value={uUsername} onChange={(e) => setUUsername(e.target.value)} required />
                <input className="h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Display Name" value={uDisplay} onChange={(e) => setUDisplay(e.target.value)} required />
                <input type="password" className="h-8 px-2.5 rounded-lg border outline-none" style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }} placeholder="Password" value={uPass} onChange={(e) => setUPass(e.target.value)} required />
                <label className="flex items-center gap-2 h-8 px-2 cursor-pointer">
                  <input type="checkbox" checked={uAdmin} onChange={(e) => setUAdmin(e.target.checked)} />
                  <span>Admin</span>
                </label>
                <button type="submit" className="h-8 rounded-lg font-medium" style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}>Add User</button>
              </form>
              {userErr && (
                <div role="alert" className="px-3 py-2 rounded-lg border text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--error)', background: 'var(--bg-subtle)' }}>
                  {userErr}
                </div>
              )}

              <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
                {props.users.map((u) => {
                  const isSelf = currentUserId === u.id;
                  const isLastActiveAdmin = u.isAdmin && u.isActive && activeAdminCount <= 1;
                  const busy = userBusyId === u.id;
                  const editing = editingUserId === u.id;
                  const avatarInitial = (editUserForm.displayName || u.displayName || u.username || 'U')
                    .trim()
                    .charAt(0)
                    .toUpperCase();
                  return (
                    <div key={u.id} className="p-3 space-y-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-medium">
                            {u.displayName}{' '}
                            <span className="font-mono" style={{ color: 'var(--text-dim)' }}>@{u.username}</span>
                            {isSelf && (
                              <span className="ml-1.5 align-middle px-1.5 py-0.5 rounded text-[9.5px] border" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>You</span>
                            )}
                          </div>
                          <div style={{ color: 'var(--text-muted)' }}>
                            Status: {u.presenceStatus} {u.isAdmin ? '· Administrator' : ''}
                            {u.email ? ` · ${u.email}` : ''}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <span
                            className="px-2 py-0.5 rounded-full text-[10px] border"
                            style={u.isActive
                              ? { borderColor: 'var(--border)', color: 'var(--success)' }
                              : { borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                          >
                            {u.isActive ? 'Active' : 'Disabled'}
                          </span>
                          <button
                            type="button"
                            className={userActionBtn}
                            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                            disabled={busy}
                            onClick={() => (editing ? setEditingUserId(null) : startEditUser(u))}
                            title={editing ? 'Close editor' : 'Edit user'}
                          >
                            {editing ? <X size={12} /> : <Pencil size={12} />} {editing ? 'Cancel' : 'Edit'}
                          </button>
                          <button
                            type="button"
                            className={userActionBtn}
                            style={{ borderColor: 'var(--border)', color: u.isActive ? 'var(--text)' : 'var(--success)' }}
                            disabled={busy || isSelf || (u.isActive && isLastActiveAdmin)}
                            onClick={() => void handleToggleUserActive(u)}
                            title={
                              isSelf
                                ? 'You cannot deactivate your own account'
                                : u.isActive && isLastActiveAdmin
                                  ? 'At least one active admin is required'
                                  : u.isActive ? 'Deactivate user' : 'Activate user'
                            }
                          >
                            {u.isActive ? <PowerOff size={12} /> : <Power size={12} />}
                            {u.isActive ? 'Deactivate' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            className={userActionBtn}
                            style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                            disabled={busy || isSelf || (u.isAdmin && u.isActive && isLastActiveAdmin)}
                            onClick={() => setDeleteUserTarget(u)}
                            title={
                              isSelf
                                ? 'You cannot delete your own account'
                                : u.isAdmin && u.isActive && isLastActiveAdmin
                                  ? 'At least one active admin is required'
                                  : 'Delete user'
                            }
                          >
                            <Trash2 size={12} /> Delete
                          </button>
                        </div>
                      </div>

                      {editing && (
                        <form
                          onSubmit={(e) => handleUpdateUser(e, u)}
                          className="p-3 rounded-lg border grid grid-cols-1 sm:grid-cols-2 gap-2.5"
                          style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                        >
                          <input
                            ref={userAvatarFileRef}
                            type="file"
                            accept="image/*"
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              void handleUserAvatarPick(e.target.files?.[0]);
                              e.target.value = '';
                            }}
                          />
                          <div
                            className="sm:col-span-2 flex flex-wrap items-center gap-3 rounded-lg border p-3"
                            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                          >
                            <div className="relative shrink-0">
                              {editUserForm.avatarUrl ? (
                                <img
                                  src={editUserForm.avatarUrl}
                                  alt={editUserForm.displayName || u.username}
                                  className="w-14 h-14 rounded-full object-cover border"
                                  style={{ borderColor: 'var(--border-strong)' }}
                                />
                              ) : (
                                <div
                                  className="w-14 h-14 rounded-full flex items-center justify-center text-lg font-semibold border"
                                  style={{
                                    background: 'var(--bg-elevated)',
                                    borderColor: 'var(--border-strong)',
                                    color: 'var(--text)',
                                  }}
                                >
                                  {avatarInitial}
                                </div>
                              )}
                            </div>
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="font-medium" style={{ color: 'var(--text)' }}>
                                Avatar picture
                              </div>
                              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                Chat photo shown in the sidebar, user list and across workspaces.
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                <button
                                  type="button"
                                  className={userActionBtn}
                                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                                  disabled={busy}
                                  onClick={() => userAvatarFileRef.current?.click()}
                                >
                                  <Camera size={12} /> Upload photo
                                </button>
                                {editUserForm.avatarUrl && (
                                  <button
                                    type="button"
                                    className={userActionBtn}
                                    style={{ borderColor: 'var(--border)', color: 'var(--error)' }}
                                    disabled={busy}
                                    onClick={() => setEditUserForm((f) => ({ ...f, avatarUrl: '' }))}
                                    title="Remove profile picture"
                                  >
                                    <Trash2 size={12} /> Remove
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="sm:col-span-2 space-y-1.5">
                            <span className="text-[11px] font-medium block" style={{ color: 'var(--text-muted)' }}>
                              Scene avatar
                            </span>
                            <AvatarPicker
                              value={editUserForm.sceneAvatarId}
                              avatars={avatars}
                              onChange={(v) => setEditUserForm((f) => ({ ...f, sceneAvatarId: v }))}
                              emptyLabel="Default character"
                              emptySublabel="Use standard Virtual Office sprite"
                              ariaLabel="Scene avatar"
                              onOpenStudio={() => setSection('avatars')}
                              className="max-w-sm"
                            />
                            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                              Character this user appears as in Virtual Office and rooms. Kept separate from the chat photo.
                            </div>
                          </div>
                          <label className="space-y-1 block">
                            <span style={{ color: 'var(--text-muted)' }}>Display Name</span>
                            <input
                              className="w-full h-8 px-2.5 rounded-lg border outline-none"
                              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                              value={editUserForm.displayName}
                              onChange={(e) => setEditUserForm((f) => ({ ...f, displayName: e.target.value }))}
                              required
                            />
                          </label>
                          <label className="space-y-1 block">
                            <span style={{ color: 'var(--text-muted)' }}>Username</span>
                            <input
                              className="w-full h-8 px-2.5 rounded-lg border outline-none font-mono disabled:opacity-60"
                              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                              value={u.username}
                              disabled
                            />
                          </label>
                          <label className="space-y-1 block">
                            <span style={{ color: 'var(--text-muted)' }}>Email</span>
                            <input
                              type="email"
                              className="w-full h-8 px-2.5 rounded-lg border outline-none"
                              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                              value={editUserForm.email}
                              onChange={(e) => setEditUserForm((f) => ({ ...f, email: e.target.value }))}
                              placeholder="user@example.com"
                            />
                          </label>
                          <label className="space-y-1 block">
                            <span style={{ color: 'var(--text-muted)' }}>Phone</span>
                            <input
                              className="w-full h-8 px-2.5 rounded-lg border outline-none"
                              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                              value={editUserForm.phone}
                              onChange={(e) => setEditUserForm((f) => ({ ...f, phone: e.target.value }))}
                            />
                          </label>
                          <label className="space-y-1 block">
                            <span style={{ color: 'var(--text-muted)' }}>Nickname</span>
                            <input
                              className="w-full h-8 px-2.5 rounded-lg border outline-none"
                              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                              value={editUserForm.nickname}
                              onChange={(e) => setEditUserForm((f) => ({ ...f, nickname: e.target.value }))}
                            />
                          </label>
                          <label className="space-y-1 block">
                            <span style={{ color: 'var(--text-muted)' }}>New Password</span>
                            <input
                              type="password"
                              className="w-full h-8 px-2.5 rounded-lg border outline-none"
                              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                              value={editUserForm.password}
                              onChange={(e) => setEditUserForm((f) => ({ ...f, password: e.target.value }))}
                              placeholder="Leave blank to keep current password"
                              minLength={editUserForm.password ? 4 : undefined}
                              autoComplete="new-password"
                            />
                          </label>
                          <label className="space-y-1 block sm:col-span-2">
                            <span style={{ color: 'var(--text-muted)' }}>Bio</span>
                            <input
                              className="w-full h-8 px-2.5 rounded-lg border outline-none"
                              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
                              value={editUserForm.bio}
                              onChange={(e) => setEditUserForm((f) => ({ ...f, bio: e.target.value }))}
                            />
                          </label>
                          <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3 pt-0.5">
                            <div className="flex flex-wrap items-center gap-4">
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={editUserForm.isAdmin}
                                  disabled={isSelf}
                                  onChange={(e) => setEditUserForm((f) => ({ ...f, isAdmin: e.target.checked }))}
                                />
                                <span>Administrator</span>
                              </label>
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={editUserForm.isActive}
                                  disabled={isSelf}
                                  onChange={(e) => setEditUserForm((f) => ({ ...f, isActive: e.target.checked }))}
                                />
                                <span>Active</span>
                              </label>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                className={userActionBtn}
                                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                                disabled={busy}
                                onClick={() => setEditingUserId(null)}
                              >
                                <X size={12} /> Cancel
                              </button>
                              <button
                                type="submit"
                                className="h-7 px-3 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-40"
                                style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                                disabled={busy}
                              >
                                <Check size={12} /> {busy ? 'Saving…' : 'Save Changes'}
                              </button>
                            </div>
                          </div>
                        </form>
                      )}
                    </div>
                  );
                })}
              </div>

              {deleteUserTarget && (
                <AreaConfirm
                  title={`Delete user @${deleteUserTarget.username}?`}
                  message={
                    <>
                      <strong>{deleteUserTarget.displayName}</strong> ({deleteUserTarget.username}) will be permanently
                      deleted, including their private threads, messages, projects, memberships and owned data. This
                      cannot be undone.
                    </>
                  }
                  variant="danger"
                  confirmText="Delete User"
                  onYes={() => handleDeleteUser(deleteUserTarget)}
                  onNo={() => setDeleteUserTarget(null)}
                />
              )}
            </div>
          )}

          {section === 'pairing' && <PairingSettings serverOnline={props.serverOnline} />}

          {section === 'remotes' && (
            <RemoteAgentsPanel onRemoteOpen={props.onRemoteOpen}
              serverOnline={props.serverOnline}
              workspaces={props.remoteWorkspaces}
              onRefresh={props.onRefreshRemotes}
            />
          )}

          {section === 'maintenance' && (
            <div className="space-y-4 text-xs">
              <div>
                <h2 className="text-base font-semibold tracking-tight">Storage &amp; Updates</h2>
                <button className="my-2 rounded-lg border border-[var(--border-muted)] px-3 py-2 hover:bg-[var(--bg-hover)]" onClick={async()=>{
                  try {setStorageError('');setStorage(await vcoreApi.storageReport());}
                  catch(e){setStorageError(String(e));}
                }}>Inspect storage</button>
                {storageError&&<p role="alert">{storageError}</p>}
                {storage&&<div className="mb-3 rounded-lg bg-[var(--bg-subtle)] p-3">
                  <strong>{storage.messages} messages / {storage.assets} channel files</strong>
                  <p className="my-2">{storage.runs} recorded runs / {storage.tokens.toLocaleString()} reported tokens / USD {storage.usd.toFixed(4)} estimated across {storage.priced} priced runs</p>
                  {Object.entries({content:'Message text',tools:'Tool calls',metadata:'Message metadata',music:'Music',attachments:'Channel attachments',reusable:'Reusable SQLite space'}).map(([key,label])=>
                    <div className="mt-1 flex justify-between" key={key}><span>{label}</span><span className="tabular-nums">{(storage[key]/1048576).toFixed(2)} MiB</span></div>)}
                  <p className="mt-2 text-[var(--text-muted)]">File sizes are logical totals before deduplication. SQLite reuses free pages automatically.</p>
                </div>}
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  SQLite WAL checkpointing and desktop auto-updater status.
                </p>
              </div>
              <div className="p-4 rounded-xl border flex items-center justify-between" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
                <div>
                  <div className="font-semibold">Embedded SQLite WAL Database</div>
                  <div style={{ color: 'var(--text-muted)' }}>
                    {props.maintStatus
                      ? `WAL: ${props.maintStatus.walMode} · ${Math.round(props.maintStatus.dbSizeBytes / 1024)} KB · ${props.maintStatus.roomsCount} rooms · ${props.maintStatus.avatarsCount} avatars · ${props.shares.length} shares`
                      : 'SQLite WAL checkpoint & access policy controls'}
                  </div>
                </div>
                <button
                  className="px-3 py-1.5 rounded-lg border font-medium hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border)' }}
                  onClick={async () => {
                    if (!props.serverOnline) return;
                    props.onMaintChange(await vcoreApi.runMaintenanceSweep());
                  }}
                >
                  Run WAL Sweep
                </button>
              </div>

              <div className="p-4 rounded-xl border space-y-3" style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold">Desktop Auto-Updater</span>
                      {appVersion && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[11px] font-mono"
                          style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                        >
                          v{appVersion}
                        </span>
                      )}
                      {installMode && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[11px] capitalize"
                          style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                        >
                          {installMode}
                        </span>
                      )}
                    </div>
                    <div className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                      {updateProgress && updateProgress.stage !== 'idle'
                        ? updateProgress.message
                        : updateMsg || 'Checks GitHub Releases for newer Installer or Portable builds'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {updateInfo?.updateAvailable && !updateInstalling && (
                      <button
                        className="px-3 py-1.5 rounded-lg font-medium text-white flex items-center gap-1.5"
                        style={{ background: 'var(--accent)' }}
                        onClick={async () => {
                          setUpdateInstalling(true);
                          setUpdateMsg(null);
                          const poll = window.setInterval(() => {
                            tauriBridge.getUpdateProgress().then(setUpdateProgress).catch(() => {});
                          }, 300);
                          try {
                            await tauriBridge.installUpdate();
                          } catch (err) {
                            const msg = err instanceof Error ? err.message : String(err);
                            setUpdateMsg(`Update failed: ${msg}`);
                            setUpdateInstalling(false);
                          } finally {
                            window.clearInterval(poll);
                          }
                        }}
                      >
                        <Download size={14} />
                        Download &amp; Install v{updateInfo.latestVersion}
                      </button>
                    )}
                    <button
                      className="px-3 py-1.5 rounded-lg border font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50"
                      style={{ borderColor: 'var(--border)' }}
                      disabled={updateChecking || updateInstalling}
                      onClick={async () => {
                        setUpdateChecking(true);
                        setUpdateProgress(null);
                        try {
                          const info = await tauriBridge.checkForUpdates();
                          if (!info) {
                            setUpdateInfo(null);
                            setUpdateMsg('Desktop updater is only available in the native app.');
                            return;
                          }
                          setUpdateInfo(info);
                          setAppVersion(info.currentVersion);
                          setInstallMode(info.installMode);
                          if (info.updateAvailable) {
                            const mb = info.asset?.size
                              ? ` (${(info.asset.size / (1024 * 1024)).toFixed(1)} MB)`
                              : '';
                            setUpdateMsg(`New version v${info.latestVersion} available for ${info.installMode}${mb}.`);
                          } else {
                            setUpdateMsg(`Up to date - running v${info.currentVersion} (${info.installMode}).`);
                          }
                        } catch (err) {
                          setUpdateInfo(null);
                          const msg = err instanceof Error ? err.message : String(err);
                          setUpdateMsg(`Update check failed: ${msg}`);
                        } finally {
                          setUpdateChecking(false);
                        }
                      }}
                    >
                      {updateChecking ? 'Checking...' : 'Check Updates'}
                    </button>
                  </div>
                </div>

                {updateProgress && (updateProgress.stage === 'downloading' || updateProgress.stage === 'verifying' || updateProgress.stage === 'applying') && (
                  <div className="space-y-1">
                    <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
                      <div
                        className="h-full rounded-full transition-all duration-200"
                        style={{
                          width: `${Math.max(4, updateProgress.percent ?? 100)}%`,
                          background: 'var(--accent)',
                        }}
                      />
                    </div>
                  </div>
                )}

                {updateInfo?.updateAvailable && updateInfo.notes && (
                  <div
                    className="text-xs rounded-lg p-2.5 whitespace-pre-wrap max-h-32 overflow-y-auto"
                    style={{ background: 'var(--bg)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}
                  >
                    {updateInfo.notes}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
        )}
      </div>
      {userAvatarCropSrc && (
        <AvatarCropModal
          imageSrc={userAvatarCropSrc}
          title="Crop user photo"
          shape="round"
          outputSize={256}
          onClose={() => setUserAvatarCropSrc(null)}
          onSave={(dataUrl) => {
            setEditUserForm((f) => ({ ...f, avatarUrl: dataUrl }));
            setUserAvatarCropSrc(null);
          }}
        />
      )}
    </div>
  );
}
