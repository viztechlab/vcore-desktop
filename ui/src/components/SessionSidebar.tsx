import { sortedCopy } from '../lib/array-order';
import { lastPathSegment } from '../lib/path-segment';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { readSidebarCollapsed, writeSidebarCollapsed } from '../lib/ui-state';
import { ConfirmDialog } from './ConfirmDialog';
import { RoomEditDialog } from './RoomEditDialog';
import { call } from '../rooms/Entry';
import { toast } from '../lib/toast';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlarmClock, ArrowDownToLine, Hash, Archive, Blocks, Bot, Check, ChevronDown, ChevronRight, CircleUser, Compass, Copy, DoorOpen, EyeOff, Folder, FolderPlus, HardDrive, List, Mail, MessageSquare,
  MoreHorizontal, PanelLeft, Pencil, Pin, Plus, Search, Settings, SlidersHorizontal, Timer, Trash2, Users, X,
} from 'lucide-react';
import { AssistantDto, ManualPresenceStatus, ModeStatus, PresenceSnapshot, ProjectDto, ThreadDto, UpsertProjectPayload, UserDto, vcoreApi } from '../lib/api';
import { ProjectFolderPicker, projectPath, useWorkspaceMachines } from './ProjectFolderPicker';
import { ProjectSettingsModal } from './ProjectSettingsModal';
import { AppLogoMenu } from './AppLogoMenu';
import type { ProfilesSnapshot } from '../lib/tauri';
import { useBackdropDismiss } from '../lib/use-backdrop-dismiss';
import { StatusBubble, StatusEditorModal } from './StatusEditorModal';
import { Combobox } from './ui/Combobox';

/** Discord-style presence choices (web cowork `PRESENCE_OPTIONS` parity). */
const PRESENCE_OPTIONS: Array<{ value: ManualPresenceStatus; label: string; hint: string; dot: string }> = [
  { value: 'online', label: 'Online', hint: 'Show as online', dot: '#22c55e' },
  { value: 'idle', label: 'Idle', hint: 'Show as idle', dot: '#f59e0b' },
  { value: 'dnd', label: 'Do Not Disturb', hint: 'Mute notifications and show as busy', dot: '#ef4444' },
  { value: 'invisible', label: 'Invisible', hint: 'Appear offline while staying connected', dot: '#6b7280' },
];
const PRESENCE_DOT: Record<string, string> = {
  online: '#22c55e',
  idle: '#f59e0b',
  dnd: '#ef4444',
  offline: '#6b7280',
};
const PRESENCE_LABEL: Record<string, string> = {
  online: 'Online',
  idle: 'Idle',
  dnd: 'Do Not Disturb',
  offline: 'Offline',
};

/** Compact relative age label matching Antigravity sidebar (now, 2m, 14h, 2d, 7mo, 1y). */
function formatShortAge(iso?: string | null, nowMs: number = Date.now()): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo`;
  const years = Math.floor(days / 365);
  return `${years}y`;
}

/** Zero-prop memoized spinner so React never touches its DOM node during streaming re-renders. */
const ThreadAvatarSpinner = memo(function ThreadAvatarSpinner() {
  return (
    <>
      <span aria-hidden="true" className="vcore-avatar-ring-wrap">
        <span className="vcore-avatar-ring-spin" />
      </span>
      <span aria-hidden="true" className="vcore-avatar-ring-mask" />
    </>
  );
});

interface Props {
  width: number;
  threads: ThreadDto[];
  activeThreadId: string | null;
  /**
   * True only while the chat view is on screen. A conversation row is the
   * "where am I" marker, so it must NOT stay highlighted while another view
   * owns the stage (Studio/rooms, Settings, Avatars) - activeThreadId is still
   * remembered there, but the user is not looking at that chat.
   */
  chatActive?: boolean;
  streamingThreads?: Record<string, boolean>;
  waitingThreads?: Record<string, boolean>;
  unreadThreadIds?: Set<string>;
  onMarkThreadRead?: (id: string) => void;
  onMarkThreadUnread?: (id: string) => void;
  scheduledThreadIds?: Set<string>;
  assistants: AssistantDto[];
  projects: ProjectDto[];
  currentUser: UserDto | null;
  modeStatus: ModeStatus;
  serverOnline: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  onGoBack: () => void;
  onGoForward: () => void;
  onToggleSidebar: () => void;
  onHeaderMouseDown?: (e: ReactMouseEvent<HTMLElement>) => void;
  onHeaderDoubleClick?: (e: ReactMouseEvent<HTMLElement>) => void;
  onSelectThread: (id: string) => void;
  onNewThread: () => void;
  onNewDirect?: () => void;
  onCloseDirectThread?: (id: string) => Promise<void>;
  onNewChatInProject: (projectId: string) => void;
  onCreateThread: (threadType: 'space' | 'team' | 'direct', title: string) => Promise<void>;
  onPatchThread: (
    id: string,
    patch: { title?: string; archived?: boolean; pinned?: boolean; projectId?: string },
  ) => Promise<void>;
  onDeleteThread: (id: string) => Promise<void>;
  onCreateProject: (payload: UpsertProjectPayload) => Promise<void>;
  onUpdateProject: (id: string, payload: UpsertProjectPayload) => Promise<void>;
  onProjectDetected?: (updated: ProjectDto) => void;
  onDeleteProject: (id: string) => Promise<void>;
  /** Persist the new project order after a sidebar drag. */
  onReorderProjects?: (ids: string[]) => void;
  onNewTeam:()=>void;
  onEditTeam?: (threadId: string) => void;
  onCreateScheduleTask?: (threadId: string) => void;
  onOpenGeneral: () => void;
  /** Joined rooms shown in the collapsible Rooms section. */
  rooms?: SidebarRoom[];
  activeRoomId?: string | null;
  onOpenRoom?: (room: SidebarRoom) => void;
  onOpenRoomsList?: () => void;
  onNewRoom?: () => void;
  onOpenAutomations: () => void;
  onOpenStudio: () => void;
  /** True while the General room is the room on screen (marks its entry). */
  generalActive?: boolean;
  studioActive: boolean;
  onOpenProfile: () => void;
  onOpenSettings: () => void;
  onOpenPilot?: () => void;
  onOpenPalette?: () => void;
  updateAvailable?: boolean;
  updateVersion?: string | null;
  updateInstalling?: boolean;
  onCheckUpdates?: () => void;
  onOpenUpdate?: () => void;
  profilesSnapshot?: ProfilesSnapshot | null;
  onProfilesChange?: (next: ProfilesSnapshot) => void;
  onOpenNewProfile?: () => void;
  onOpenManageProfiles?: () => void;
  /** Discord-style presence of the signed-in user (status dot + status message). */
  myPresence?: PresenceSnapshot | null;
  onSetPresenceStatus?: (status: ManualPresenceStatus) => void | Promise<void>;
  onSaveStatusMessage?: (message: string | null, minutes: number) => Promise<void> | void;
  onStartResize: (clientX: number) => void;
}

export type SidebarRoom = {
  id: string;
  name: string;
  kind: string;
  source?: string;
  via: string;
  access?: string;
  audio?: boolean;
  archived?: boolean;
  admin?: boolean;
  manage?: boolean;
};

function roomMenuCapabilities(room: SidebarRoom) {
  const canEdit = Boolean(room.manage && !room.archived && room.kind !== 'TEAM');
  const canHide = Boolean(room.admin && !room.archived);
  const canDelete = Boolean(room.admin && room.kind !== 'GENERAL');
  return { canEdit, canHide, canDelete, any: canEdit || canHide || canDelete };
}

type ThreadKind = 'ai' | 'space' | 'team' | 'direct';

interface DialogState {
  kind: 'project' | 'space' | 'team' | 'direct';
  id?: string;
  name: string;
  workspaceKey?: string;
  workspaceFolders?: string[];
  error?: string;
}

function SidebarIconButton({
  title,
  active,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      className={`w-6 h-6 flex items-center justify-center rounded-[6px] bg-transparent border-0 transition-colors ${
        active
          ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
          : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)]'
      }`}
    >
      {children}
    </button>
  );
}

function MiniActionButton({
  title,
  danger,
  onClick,
  children,
}: {
  title: string;
  danger?: boolean;
  onClick: (e: ReactMouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick(e);
      }}
      className={`w-5 h-5 flex items-center justify-center rounded-[4px] bg-transparent border-0 transition-colors ${
        danger
          ? 'text-[var(--text-muted)] hover:text-[var(--error)] hover:bg-[var(--bg-hover)]'
          : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)]'
      }`}
    >
      {children}
    </button>
  );
}

function MenuItem({
  icon,
  label,
  danger,
  checked,
  right,
  title,
  onMouseEnter,
  onClick,
}: {
  icon?: ReactNode;
  label: string;
  danger?: boolean;
  checked?: boolean;
  right?: ReactNode;
  title?: string;
  onMouseEnter?: () => void;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      title={title}
      className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)] ${
        danger ? 'text-[var(--error)]' : 'text-[var(--text)]'
      }`}
    >
      {icon ? <span className="shrink-0 opacity-80">{icon}</span> : null}
      <span className="flex-1 truncate">{label}</span>
      {checked ? <Check size={12} className="shrink-0" /> : null}
      {right ? <span className="shrink-0 opacity-70">{right}</span> : null}
    </button>
  );
}

const EMPTY_STREAMING_THREADS: Record<string, boolean> = {};
const EMPTY_WAITING_THREADS: Record<string, boolean> = {};
const EMPTY_ROOMS: SidebarRoom[] = [];

function isPinned(t: ThreadDto): boolean {
  return Boolean((t.settingsJson as Record<string, unknown> | undefined)?.pinned);
}

function isArchived(t: ThreadDto): boolean {
  return Boolean((t.settingsJson as Record<string, unknown> | undefined)?.archived);
}

function kindOf(t: ThreadDto): ThreadKind {
  const raw = (t.threadType || 'ai').toLowerCase();
  if (raw === 'space') return 'space';
  if (raw === 'team' || raw === 'channel') return 'team';
  if (raw === 'dm' || raw === 'direct') return 'direct';
  return 'ai';
}

const sidebarPlusBtn = (title: string, onClick: () => void) => (
  <MiniActionButton title={title} onClick={onClick}>
    <Plus className="w-3.5 h-3.5" />
  </MiniActionButton>
);

const pathBaseName = (p: string) => p.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || p;

export function SessionSidebar({
  width,
  threads,
  activeThreadId,
  chatActive = true,
  streamingThreads = EMPTY_STREAMING_THREADS,
  waitingThreads = EMPTY_WAITING_THREADS,
  unreadThreadIds,
  onMarkThreadRead,
  onMarkThreadUnread,
  scheduledThreadIds,
  assistants,
  projects,
  currentUser,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onToggleSidebar,
  onSelectThread,
  onNewThread,
  onNewDirect,
  onCloseDirectThread,
  onNewChatInProject,
  onCreateThread,
  onPatchThread,
  onDeleteThread,
  onCreateProject,
  onUpdateProject,
  onProjectDetected,
  onDeleteProject,
  onReorderProjects,
  onNewTeam,
  onEditTeam,
  onCreateScheduleTask,
  onOpenGeneral,
  rooms = EMPTY_ROOMS,
  activeRoomId = null,
  onOpenRoom,
  onOpenRoomsList,
  onNewRoom,
  onOpenAutomations,
  onOpenStudio,
  generalActive = false,
  studioActive,
  onOpenProfile,
  onOpenSettings,
  onOpenPilot,
  onOpenPalette,
  updateAvailable,
  updateVersion,
  updateInstalling,
  onCheckUpdates,
  onOpenUpdate,
  profilesSnapshot,
  onProfilesChange,
  onOpenNewProfile,
  onOpenManageProfiles,
  myPresence,
  onSetPresenceStatus,
  onSaveStatusMessage,
}: Props) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [contentMatches,setContentMatches]=useState<{query:string;ids:Set<string>}>();
  useEffect(()=>{
    const text=query.trim().toLowerCase();
    if(text.length<2)return;
    let live=true;
    const timer=window.setTimeout(()=>{
      void vcoreApi.searchMessages(text).then(ids=>{
        if(live)setContentMatches({query:text,ids:new Set(ids)});
      }).catch(()=>undefined);
    },220);
    return ()=>{live=false;window.clearTimeout(timer);};
  },[query]);
  const [showArchivedOnly, setShowArchivedOnly] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(true);
  const [groupBy, setGroupBy] = useState<'project' | 'workspace' | 'status' | 'none'>('project');
  const [sortBy, setSortBy] = useState<'updated' | 'created' | 'title'>('updated');
  const [filterKind, setFilterKind] = useState<'all' | 'working' | 'team' | 'ai'>('all');
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const [subtitleMode, setSubtitleMode] = useState<'preview' | 'hidden'>(() => {
    try {
      return localStorage.getItem('vcore.sidebar.subtitleMode') === 'hidden' ? 'hidden' : 'preview';
    } catch {
      return 'preview';
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('vcore.sidebar.subtitleMode', subtitleMode);
    } catch {
      // ignore storage errors
    }
  }, [subtitleMode]);
  const [showDecorations, setShowDecorations] = useState<boolean>(() => {
    try {
      return localStorage.getItem('vcore.sidebar.showDecorations') !== '0';
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('vcore.sidebar.showDecorations', showDecorations ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [showDecorations]);
  const [autoPin, setAutoPin] = useState<boolean>(() => {
    try { return localStorage.getItem('vcore.sidebar.autoPin') === '1'; } catch { return false; }
  });
  const viewMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!viewMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (viewMenuRef.current && !viewMenuRef.current.contains(e.target as Node)) setViewMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [viewMenuOpen]);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => readSidebarCollapsed());

  useEffect(() => {
    writeSidebarCollapsed(collapsed);
  }, [collapsed]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const sidebarRef = useRef<HTMLElement | null>(null);
  const renameSessionRef = useRef<{ id: string; done: boolean } | null>(null);
  const [menuThreadId, setMenuThreadId] = useState<string | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<{ left: number; top?: number; bottom?: number; width: number } | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [projectModal, setProjectModal] = useState<{ open: boolean; project: ProjectDto | null }>({
    open: false,
    project: null,
  });
  const [dmUsers, setDmUsers] = useState<UserDto[]>([]);
  useEffect(() => {
    if (dialog?.kind !== 'direct') return;
    let alive = true;
    vcoreApi.listUsers().then((list) => {
      if (alive) setDmUsers(list);
    }).catch(() => {
      if (alive) setDmUsers([]);
    });
    return () => { alive = false; };
  }, [dialog?.kind]);
  const closeDialogBackdrop = useCallback(() => {
    if (!dialogBusy) setDialog(null);
  }, [dialogBusy]);
  const dialogBackdrop = useBackdropDismiss(closeDialogBackdrop);
  // ── Bottom-left profile & presence popover (web cowork profile panel parity)
  const [profileOpen, setProfileOpen] = useState(false);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const [statusEditorOpen, setStatusEditorOpen] = useState(false);
  const [statusSaving, setStatusSaving] = useState(false);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const profilePopupRef = useRef<HTMLDivElement | null>(null);
  const [profilePopupPos, setProfilePopupPos] = useState<{ left: number; bottom: number } | null>(null);
  const [prevProfileOpen, setPrevProfileOpen] = useState(profileOpen);
  if (prevProfileOpen !== profileOpen) {
    setPrevProfileOpen(profileOpen);
    if (!profileOpen) setProfilePopupPos(null);
  }
  useLayoutEffect(() => {
    if (!profileOpen) return;
    const place = () => {
      const footer = footerRef.current;
      if (!footer) return;
      const rect = footer.getBoundingClientRect();
      const popoverWidth = Math.min(280, window.innerWidth - 16);
      const left = Math.max(8, Math.min(rect.left + 8, window.innerWidth - popoverWidth - 8));
      const bottom = Math.max(8, window.innerHeight - rect.top + 8);
      setProfilePopupPos((prev) =>
        prev && prev.left === left && prev.bottom === bottom ? prev : { left, bottom }
      );
    };
    const raf = window.requestAnimationFrame(place);
    window.addEventListener('resize', place);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', place);
    };
  }, [profileOpen]);
  useEffect(() => {
    if (!profileOpen && !statusMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      // The status editor is a portal at body level: its clicks are not "outside".
      if (target?.closest?.('[data-status-modal]')) return;
      if (footerRef.current && footerRef.current.contains(e.target as Node)) return;
      if (profilePopupRef.current && profilePopupRef.current.contains(e.target as Node)) return;
      setProfileOpen(false);
      setStatusMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (statusMenuOpen) setStatusMenuOpen(false);
      else setProfileOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [profileOpen, statusMenuOpen]);
  const presenceStatus = myPresence?.status ?? (currentUser?.presenceStatus || 'offline');
  const manualStatus = myPresence?.manualStatus ?? (currentUser?.presenceManualStatus || 'online');
  const presenceDot = PRESENCE_DOT[presenceStatus] ?? PRESENCE_DOT.offline;
  const presenceLabel = PRESENCE_LABEL[presenceStatus] ?? 'Offline';
  const statusMessage = myPresence ? myPresence.message : currentUser?.presenceMessage;
  async function saveStatusMessage(next: string | null, minutes: number) {
    setStatusSaving(true);
    try {
      await onSaveStatusMessage?.(next, minutes);
    } finally {
      setStatusSaving(false);
    }
  }
  const projectSources = useWorkspaceMachines(dialog?.kind === 'project');
  const [projectFolderPicker, setProjectFolderPicker] = useState(false);
  const [projectSubmenuOpen, setProjectSubmenuOpen] = useState(false);
  const [copySubmenuOpen, setCopySubmenuOpen] = useState(false);
  const [projectQuery, setProjectQuery] = useState('');
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const projectSearchRef = useRef<HTMLInputElement | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'thread'; id: string; title: string }
    | { kind: 'project'; id: string; name: string }
    | { kind: 'room'; room: SidebarRoom }
    | null
  >(null);
  const [roomMenu, setRoomMenu] = useState<{ room: SidebarRoom; left: number; top: number } | null>(null);
  const [editingRoom, setEditingRoom] = useState<SidebarRoom | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [prevDialog, setPrevDialog] = useState(dialog);
  if (prevDialog !== dialog) {
    setPrevDialog(dialog);
    if (!dialog || dialog.kind !== 'project') setProjectFolderPicker(false);
  }

  const projectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  function projectIdOf(t: ThreadDto): string | null {
    if (isPinned(t) || isArchived(t)) return null;
    const pid = (t.settingsJson as Record<string, unknown> | undefined)?.projectId;
    return typeof pid === 'string' && projectsById.has(pid) ? pid : null;
  }

  function matchThread(t: ThreadDto): boolean {
    if (filterKind === 'working' && !streamingThreads[t.id] && !waitingThreads[t.id]) return false;
    if (filterKind === 'team' && kindOf(t) !== 'team') return false;
    if (filterKind === 'ai' && kindOf(t) !== 'ai') return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const hay = `${t.title} ${t.lastMessageSender || ''} ${t.lastMessagePreview || ''}`.toLowerCase();
    return hay.includes(q) || (contentMatches?.query===q && contentMatches.ids.has(t.id));
  }

  const orderedThreads = useMemo(
    () => sortedCopy(threads, (a, b) => {
      if (sortBy === 'title') {
        return (a.title || '').localeCompare(b.title || '') || a.id.localeCompare(b.id);
      }
      const rawA = sortBy === 'created' ? a.createdAt : (a.lastMessageAt ?? a.createdAt);
      const rawB = sortBy === 'created' ? b.createdAt : (b.lastMessageAt ?? b.createdAt);
      const msA = rawA ? Date.parse(rawA) : NaN;
      const msB = rawB ? Date.parse(rawB) : NaN;
      const diff = (Number.isFinite(msB) ? msB : 0) - (Number.isFinite(msA) ? msA : 0);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    }),
    [threads, sortBy],
  );

  const pinnedThreads = orderedThreads.filter((t) => isPinned(t) && !isArchived(t) && matchThread(t));
  const archivedThreads = orderedThreads.filter((t) => isArchived(t) && matchThread(t));
  const live = (t: ThreadDto) => !isArchived(t);
  const spaceThreads = orderedThreads.filter((t) => kindOf(t) === 'space' && !isPinned(t) && live(t) && !projectIdOf(t) && matchThread(t));
  const aiThreads = orderedThreads.filter((t) => kindOf(t) === 'ai' && !isPinned(t) && live(t) && !projectIdOf(t) && matchThread(t));
  const teamThreads = orderedThreads.filter((t) => kindOf(t) === 'team' && !isPinned(t) && live(t) && !projectIdOf(t) && matchThread(t));
  const directThreads = orderedThreads.filter((t) => kindOf(t) === 'direct' && !isPinned(t) && live(t) && !projectIdOf(t) && matchThread(t));
  const threadsInProject = (projectId: string) =>
    orderedThreads.filter((t) => projectIdOf(t) === projectId && matchThread(t));

  const menuThread = menuThreadId ? threads.find((t) => t.id === menuThreadId) || null : null;
  const menuProject = (() => {
    const pid = (menuThread?.settingsJson as Record<string, unknown> | undefined)?.projectId;
    return typeof pid === 'string' ? projectsById.get(pid) : undefined;
  })();

  const projectMatches = useMemo(() => {
    const q = projectQuery.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => {
      const hay = `${p.name} ${p.defaultWorkspaceKey ?? ''} ${(p.workspaceFolders ?? []).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [projects, projectQuery]);

  const submenuPositionFor = useCallback(
    (menuWidth: number): {
      left: number;
      width: number;
      maxHeight: number;
      top?: number;
      bottom?: number;
    } | null => {
      if (!menuAnchor) return null;
      const preferredLeft = menuAnchor.left + menuAnchor.width + 6;
      const flip = preferredLeft + menuWidth > window.innerWidth - 6;
      const left = Math.max(
        6,
        Math.min(flip ? menuAnchor.left - menuWidth - 6 : preferredLeft, window.innerWidth - menuWidth - 6),
      );
      const available = menuAnchor.top !== undefined
        ? window.innerHeight - menuAnchor.top - 12
        : window.innerHeight - (menuAnchor.bottom ?? 12) - 12;
      return {
        left,
        width: menuWidth,
        ...(menuAnchor.top !== undefined ? { top: menuAnchor.top } : { bottom: menuAnchor.bottom }),
        maxHeight: Math.max(180, Math.min(340, available)),
      };
    },
    [menuAnchor],
  );
  const projectSubmenuPosition = useMemo(() => submenuPositionFor(252), [submenuPositionFor]);
  const copySubmenuPosition = useMemo(() => submenuPositionFor(220), [submenuPositionFor]);

  async function copyText(text: string, field: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand('copy');
      } catch {
        // ignore
      }
      document.body.removeChild(area);
    }
    setCopiedField(field);
    window.setTimeout(() => {
      setCopiedField((cur) => (cur === field ? null : cur));
    }, 1400);
  }

  function moveMenuThreadToProject(projectId: string) {
    if (!menuThread) return;
    const id = menuThread.id;
    setMenuThreadId(null);
    setMenuAnchor(null);
    setProjectSubmenuOpen(false);
    setCopySubmenuOpen(false);
    setProjectQuery('');
    void onPatchThread(id, { projectId });
  }

  useEffect(() => {
    if (!searchOpen) return;
    requestAnimationFrame(() => searchInputRef.current?.focus());
  }, [searchOpen]);

  useEffect(() => {
    if (!projectSubmenuOpen) return;
    const raf = requestAnimationFrame(() => projectSearchRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [projectSubmenuOpen]);

  useEffect(() => {
    if (!menuThreadId) return;
    const close = () => {
      setMenuThreadId(null);
      setMenuAnchor(null);
      setProjectSubmenuOpen(false);
      setCopySubmenuOpen(false);
      setProjectQuery('');
    };
    const onDown = (e: MouseEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest('[data-thread-menu]')) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    // Scrolling the project submenu's own list must not dismiss the menu.
    const onScroll = (e: Event) => {
      if (e.target instanceof HTMLElement && e.target.closest('[data-thread-menu]')) return;
      close();
    };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuThreadId]);

  useEffect(() => {
    if (!roomMenu) return;
    const close = () => setRoomMenu(null);
    const onDown = (e: MouseEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest('[data-room-menu]')) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof HTMLElement && e.target.closest('[data-room-menu]')) return;
      close();
    };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [roomMenu]);

  function toggleSection(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function showThreadMenu(
    t: ThreadDto,
    anchor: { left: number; top?: number; bottom?: number },
    menuWidth = 208,
  ) {
    setRoomMenu(null);
    setProjectSubmenuOpen(false);
    setCopySubmenuOpen(false);
    setProjectQuery('');
    setCopiedField(null);
    setMenuAnchor({ ...anchor, width: menuWidth });
    setMenuThreadId(t.id);
  }

  function roomMenuHeight(room: SidebarRoom): number {
    const caps = roomMenuCapabilities(room);
    const items = (caps.canEdit ? 1 : 0) + (caps.canHide ? 1 : 0) + (caps.canDelete ? 1 : 0);
    return 10 + items * 32;
  }

  function openRoomMenu(e: ReactMouseEvent<HTMLButtonElement>, room: SidebarRoom) {
    e.stopPropagation();
    if (roomMenu?.room.id === room.id) {
      setRoomMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 190;
    const height = roomMenuHeight(room);
    const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
    const top =
      rect.bottom + 4 + height <= window.innerHeight - 8
        ? rect.bottom + 4
        : Math.max(8, rect.top - height - 4);
    setMenuThreadId(null);
    setMenuAnchor(null);
    setRoomMenu({ room, left, top });
  }

  function openRoomContextMenu(e: ReactMouseEvent<HTMLDivElement>, room: SidebarRoom) {
    if (!roomMenuCapabilities(room).any) return;
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 190;
    const height = roomMenuHeight(room);
    const left = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
    const top =
      e.clientY + height <= window.innerHeight - 8
        ? e.clientY
        : Math.max(8, e.clientY - height);
    setMenuThreadId(null);
    setMenuAnchor(null);
    setRoomMenu({ room, left, top });
  }

  async function hideRoom(room: SidebarRoom) {
    setRoomMenu(null);
    try {
      await call('archive', { via: room.via, room: room.id });
      window.dispatchEvent(new Event('vcore-rooms-changed'));
    } catch (e) {
      toast.error('Could not hide room', e instanceof Error ? e.message : String(e));
    }
  }

  function openThreadMenu(e: ReactMouseEvent<HTMLButtonElement>, t: ThreadDto) {
    e.stopPropagation();
    if (menuThreadId === t.id) {
      setMenuThreadId(null);
      setMenuAnchor(null);
      setProjectSubmenuOpen(false);
      setCopySubmenuOpen(false);
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    const menuWidth = 208;
    const left = Math.max(6, Math.min(r.right - menuWidth, window.innerWidth - menuWidth - 6));
    const spaceBelow = window.innerHeight - r.bottom;
    if (spaceBelow < 260) {
      showThreadMenu(t, { left, bottom: window.innerHeight - r.top + 6 }, menuWidth);
    } else {
      showThreadMenu(t, { left, top: r.bottom + 4 }, menuWidth);
    }
  }

  function openThreadContextMenu(e: ReactMouseEvent<HTMLDivElement>, t: ThreadDto) {
    if (e.target instanceof HTMLElement && e.target.closest('input, textarea')) return;
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 208;
    const left = Math.max(6, Math.min(e.clientX, window.innerWidth - menuWidth - 6));
    const spaceBelow = window.innerHeight - e.clientY;
    if (spaceBelow < 260) {
      showThreadMenu(t, { left, bottom: Math.max(6, window.innerHeight - e.clientY) }, menuWidth);
    } else {
      showThreadMenu(t, { left, top: e.clientY }, menuWidth);
    }
  }

  function openRename(t: ThreadDto) {
    renameSessionRef.current = { id: t.id, done: false };
    setEditingId(t.id);
    setEditTitle(t.title);
    setMenuThreadId(null);
    setMenuAnchor(null);
  }

  function cancelRename() {
    if (renameSessionRef.current) renameSessionRef.current.done = true;
    setEditingId(null);
  }

  async function commitRename(t: ThreadDto) {
    const session = renameSessionRef.current;
    if (!session || session.id !== t.id || session.done) return;
    session.done = true;
    const next = editTitle.trim();
    setEditingId(null);
    if (!next || next === (t.title || '').trim()) return;
    await onPatchThread(t.id, { title: next });
  }

  // F2 renames the focused (or active) conversation row while the sidebar has focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F2' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (document.querySelector('dialog[open]')) return;
      const aside = sidebarRef.current;
      const active = document.activeElement as HTMLElement | null;
      if (!aside || !active || !aside.contains(active)) return;
      if (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable) return;
      if (editingId) return;
      const rowId = active.closest('[data-thread-id]')?.getAttribute('data-thread-id');
      const target = rowId
        ? threads.find((t) => t.id === rowId)
        : activeThreadId
          ? threads.find((t) => t.id === activeThreadId)
          : undefined;
      if (!target || target.threadType === 'direct') return;
      e.preventDefault();
      openRename(target);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, activeThreadId, editingId]);

  function avatarFor(t: ThreadDto): string {
    const code = typeof (t.settingsJson as Record<string, unknown> | undefined)?.assistantCode === 'string'
      ? String((t.settingsJson as Record<string, unknown>).assistantCode)
      : 'vcore-ai';
    return assistants.find((a) => a.code === code)?.avatar || `/assets/avatars/${code}.jpg`;
  }

  function renderThreadAvatar(t: ThreadDto) {
    if (scheduledThreadIds?.has(t.id)) {
      return (
        <span
          title="Has an active scheduled task"
          className="w-7 h-7 rounded-[4px] flex items-center justify-center shrink-0"
          style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
        >
          <AlarmClock size={15} />
        </span>
      );
    }
    const kind = kindOf(t);
    if (kind === 'ai') {
      return (
        <img
          src={avatarFor(t)}
          alt=""
          className="w-7 h-7 rounded-[4px] object-cover shrink-0"
          onError={(e) => {
            const img = e.currentTarget;
            if (!img.dataset.fallback) {
              img.dataset.fallback = '1';
              img.src = '/assets/avatars/vcore-ai.jpg';
            }
          }}
        />
      );
    }
    if (kind === 'team') {
      const settings = (t.settingsJson ?? {}) as Record<string, unknown>;
      const customTeamAvatar = typeof settings.teamAvatar === 'string' && settings.teamAvatar.trim() ? settings.teamAvatar : null;
      const leaderCode =
        (typeof settings.leaderAssistantCode === 'string' && settings.leaderAssistantCode.trim()) ||
        (typeof settings.assistantCode === 'string' && settings.assistantCode.trim()) ||
        'vcore-ai';
      const leaderAsst = assistants.find((a) => a.code === leaderCode);
      const src = customTeamAvatar || leaderAsst?.avatar || `/assets/avatars/${leaderCode}.jpg`;
      return (
        <img
          src={src}
          alt=""
          className="w-7 h-7 rounded-[4px] object-cover shrink-0"
          onError={(e) => {
            const img = e.currentTarget;
            if (!img.dataset.fallback) {
              img.dataset.fallback = '1';
              img.src = '/assets/avatars/vcore-ai.jpg';
            }
          }}
        />
      );
    }
    if (kind === 'direct') {
      const peerName = t.peerDisplayName?.trim() || t.peerUsername?.trim() || t.title.replace(/^DM\s*[·-]\s*/i, '').trim() || 'U';
      const initial = (peerName[0] || 'U').toUpperCase();
      const online = (t.peerPresenceStatus || '').toLowerCase() === 'online';
      const away = ['away', 'idle'].includes((t.peerPresenceStatus || '').toLowerCase());
      const busy = ['busy', 'dnd'].includes((t.peerPresenceStatus || '').toLowerCase());
      const dotColor = online ? '#22c55e' : away ? '#f59e0b' : busy ? '#ef4444' : 'var(--text-dim)';
      return (
        <span className="relative w-7 h-7 shrink-0">
          {t.peerAvatarUrl ? (
            <img
              src={t.peerAvatarUrl}
              alt={peerName}
              className="w-7 h-7 rounded-full object-cover border"
              style={{ borderColor: 'var(--border)' }}
            />
          ) : (
            <span
              className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-semibold uppercase border"
              style={{ background: 'var(--accent-soft)', color: 'var(--accent)', borderColor: 'var(--border)' }}
            >
              {initial}
            </span>
          )}
          <span
            className="absolute -right-0.5 -bottom-0.5 w-2.5 h-2.5 rounded-full border-2"
            style={{ background: dotColor, borderColor: 'var(--bg-sidebar)' }}
            title={t.peerPresenceMessage || t.peerPresenceStatus || 'offline'}
          />
        </span>
      );
    }
    if (kind === 'space') {
      // My Space rooms are personal: show the owner's own avatar (web
      // `page.tsx` space branch: `userAvatar ? <UserAvatar/> : <HardDrive/>`).
      // Same 4px rounded square as the AI/team rows - not a circle and no
      // border. No avatar set -> the same square with the initial.
      const name = currentUser?.displayName || currentUser?.username || 'My Space';
      if (currentUser?.avatarUrl) {
        return (
          <img
            src={currentUser.avatarUrl}
            alt={name}
            title={name}
            className="w-7 h-7 rounded-[4px] object-cover shrink-0"
          />
        );
      }
      return (
        <span
          className="w-7 h-7 rounded-[4px] flex items-center justify-center shrink-0 text-[11px] font-semibold uppercase"
          style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
        >
          {(name[0] || 'V').toUpperCase()}
        </span>
      );
    }
    const initialSource = currentUser?.displayName || currentUser?.username || 'V';
    const initial = (initialSource[0] || 'V').toUpperCase();
    return (
      <span
        className="w-7 h-7 rounded-[4px] flex items-center justify-center shrink-0 text-[11px] font-semibold uppercase"
        style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
      >
        {initial}
      </span>
    );
  }

  function renderThreadRow(t: ThreadDto, alignWithParentIcon = false) {
    const active = chatActive && t.id === activeThreadId;
    const unread = Boolean(unreadThreadIds?.has(t.id));
    const isEditing = editingId === t.id;
    const kind = kindOf(t);
    const label =
      kind === 'direct'
        ? t.peerDisplayName?.trim() || t.peerUsername?.trim() || t.title.replace(/^DM\s*[·-]\s*/i, '').trim() || t.title
        : t.title;
    const preview = t.lastMessagePreview
      ? `${t.lastMessageSender ? `${t.lastMessageSender}: ` : ''}${t.lastMessagePreview.slice(0, 60)}`
      : null;
    const rawTime = sortBy === 'created' ? t.createdAt : (t.lastMessageAt ?? t.createdAt);
    const shortAge = formatShortAge(rawTime, nowTick);
    const fullTimeTitle = rawTime && !Number.isNaN(Date.parse(rawTime))
      ? new Date(rawTime).toLocaleString()
      : undefined;

    return (
      <div
        key={t.id}
        role="button"
        tabIndex={0}
        data-thread-id={t.id}
        data-active={active ? 'true' : 'false'}
        onContextMenu={(e) => openThreadContextMenu(e, t)}
        onClick={() => {
          if (!isEditing) onSelectThread(t.id);
        }}
        onKeyDown={(e) => {
          if (isEditing) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectThread(t.id);
          } else if (e.key === 'F2' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
            e.preventDefault();
            e.stopPropagation();
            if (t.threadType !== 'direct') openRename(t);
          }
        }}
        className={`cowork-row group relative w-full flex items-center ${
          showDecorations
            ? 'gap-2 pl-2 pr-1 py-1.5'
            : `gap-1.5 ${alignWithParentIcon ? 'pl-7' : 'pl-2'} pr-1 ${
                subtitleMode === 'hidden' ? 'py-1' : 'py-0.5'
              }`
        } rounded-[4px] text-left text-[12px] cursor-pointer select-none transition-colors ${
          waitingThreads[t.id] ? 'vcore-waiting-row' : ''
        }`}
      >
        {showDecorations ? (
          <span className="relative w-7 h-7 rounded-[6px] flex items-center justify-center text-[11px] shrink-0">
            {streamingThreads[t.id] && <ThreadAvatarSpinner />}
            <span className="relative z-[1] w-7 h-7 rounded-[4px] overflow-hidden flex items-center justify-center">
              {renderThreadAvatar(t)}
            </span>
            {waitingThreads[t.id] && (
              <span
                aria-hidden="true"
                className="vcore-waiting-dot pointer-events-none absolute -bottom-0.5 -right-0.5 z-[2] w-2.5 h-2.5 rounded-full border"
              />
            )}
          </span>
        ) : streamingThreads[t.id] || waitingThreads[t.id] ? (
          <span
            aria-hidden="true"
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              alignWithParentIcon ? 'absolute left-3.5' : ''
            } ${
              waitingThreads[t.id] ? 'animate-pulse' : 'animate-ping'
            }`}
            style={{ background: waitingThreads[t.id] ? '#facc15' : 'var(--brand)' }}
          />
        ) : null}

        {isEditing ? (
          <div className="flex-1 flex items-center gap-1 min-w-0">
            <input
              autoFocus
              className="flex-1 h-6 px-1.5 rounded border text-xs outline-none min-w-0"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              onBlur={() => void commitRename(t)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitRename(t);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelRename();
                }
              }}
            />
            <button
              type="button"
              className="p-0.5 rounded hover:bg-[var(--bg-hover)]"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                void commitRename(t);
              }}
            >
              <Check size={12} />
            </button>
            <button
              type="button"
              className="p-0.5 rounded hover:bg-[var(--bg-hover)]"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                cancelRename();
              }}
            >
              <X size={12} />
            </button>
          </div>
        ) : (
          <>
            <span className="flex-1 min-w-0">
              <span className="flex items-center gap-1 min-w-0">
                <span
                  className={`block min-w-0 flex-1 truncate ${
                    active || unread ? 'font-medium' : 'font-normal'
                  } ${
                    subtitleMode === 'hidden' ? 'text-[13px] leading-snug' : 'text-[12.5px] leading-tight'
                  }`}
                >
                  {label || t.title}
                </span>
                {isPinned(t) && !isArchived(t) ? (
                  <Pin className="w-2.5 h-2.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                ) : null}
              </span>
              {waitingThreads[t.id] ? (
                <span className="block truncate text-[10px] leading-tight font-semibold animate-pulse" style={{ color: '#facc15' }}>
                  Waiting for your answer
                </span>
              ) : subtitleMode !== 'hidden' && preview ? (
                <span className="block truncate text-[10.5px] leading-tight" style={{ color: 'var(--text-muted)' }}>
                  {preview}
                </span>
              ) : null}
            </span>
            {/* Antigravity row tail: ONE right-aligned slot. Unread wins it with
                a blue dot; otherwise the last-activity time shows. Hovering the
                row swaps whichever is there for the "..." menu button, so the
                three never stack or shift the title. */}
            <span className="relative flex items-center justify-end shrink-0 min-w-5 h-5">
              {unread ? (
                <span
                  aria-label="Unread"
                  title="Unread"
                  className={`w-2 h-2 rounded-full ${menuThreadId === t.id ? 'hidden' : 'group-hover:hidden'}`}
                  style={{ background: '#4f8cff' }}
                />
              ) : shortAge ? (
                <span
                  title={fullTimeTitle ? `${sortBy === 'created' ? 'Created' : 'Last activity'}: ${fullTimeTitle}` : undefined}
                  className={`text-[11px] tabular-nums leading-none whitespace-nowrap ${
                    menuThreadId === t.id ? 'hidden' : 'group-hover:hidden'
                  }`}
                  style={{ color: 'var(--text-dim)' }}
                >
                  {shortAge}
                </span>
              ) : null}
              <button
                type="button"
                data-thread-menu="1"
                title="More actions"
                aria-label="More actions"
                onClick={(e) => openThreadMenu(e, t)}
                className={`absolute inset-0 items-center justify-center rounded-[4px] bg-transparent border-0 transition-opacity ${
                  menuThreadId === t.id
                    ? 'flex opacity-100'
                    : unread || shortAge
                      ? 'hidden group-hover:flex opacity-100'
                      : 'flex opacity-0 group-hover:opacity-100'
                }`}
                style={{ color: 'var(--text-muted)' }}
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
              </button>
            </span>
          </>
        )}
      </div>
    );
  }

  /** Project groups can be dragged to reorder (OpenCode group_drag parity). */
  const projectSectionRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const projectPressRef = useRef<{
    id: string;
    pointerId: number;
    startX: number;
    startY: number;
    touch: boolean;
    ids: string[];
  } | null>(null);
  const projectDragRef = useRef<{
    id: string;
    ids: string[];
    slots: { id: string; top: number; height: number }[];
    from: number;
    to: number;
    dy: number;
  } | null>(null);
  const projectSuppressClickRef = useRef(false);
  const projectSuppressTimerRef = useRef<number | null>(null);

  function suppressProjectClick(): void {
    projectSuppressClickRef.current = true;
    if (projectSuppressTimerRef.current !== null) {
      window.clearTimeout(projectSuppressTimerRef.current);
    }
    projectSuppressTimerRef.current = window.setTimeout(() => {
      projectSuppressClickRef.current = false;
      projectSuppressTimerRef.current = null;
    }, 250);
  }

  function consumeProjectClickSuppress(): boolean {
    if (!projectSuppressClickRef.current) return false;
    projectSuppressClickRef.current = false;
    if (projectSuppressTimerRef.current !== null) {
      window.clearTimeout(projectSuppressTimerRef.current);
      projectSuppressTimerRef.current = null;
    }
    return true;
  }

  function clearProjectDragStyles(): void {
    projectDragRef.current = null;
    document.body.style.cursor = '';
    for (const el of projectSectionRefs.current.values()) {
      el.style.transition = 'transform 150ms ease, box-shadow 150ms ease';
      el.style.transform = '';
      el.style.zIndex = '';
      el.style.position = '';
      el.style.boxShadow = '';
      el.style.willChange = '';
    }
    window.setTimeout(() => {
      if (projectDragRef.current) return;
      for (const el of projectSectionRefs.current.values()) el.style.transition = '';
    }, 180);
  }

  function applyProjectDragStyles(): void {
    const drag = projectDragRef.current;
    if (!drag) return;
    const step = drag.slots[drag.from].height + 4;
    for (let i = 0; i < drag.ids.length; i++) {
      const id = drag.ids[i];
      const el = projectSectionRefs.current.get(id);
      if (!el) continue;
      el.style.position = 'relative';
      if (id === drag.id) {
        el.style.transition = 'none';
        el.style.transform = `translateY(${drag.dy}px)`;
        el.style.zIndex = '30';
        el.style.boxShadow = '0 10px 24px rgba(0, 0, 0, 0.28)';
        el.style.willChange = 'transform';
      } else {
        const offset =
          drag.from < i && i <= drag.to
            ? -step
            : drag.to <= i && i < drag.from
              ? step
              : 0;
        el.style.transition = 'transform 150ms ease';
        el.style.transform = offset ? `translateY(${offset}px)` : '';
        el.style.zIndex = '';
        el.style.boxShadow = '';
      }
    }
  }

  function startProjectDrag(e: React.PointerEvent<HTMLDivElement>, id: string): void {
    if (e.pointerType !== 'touch' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button,a,input,[role="button"],[data-no-drag]')) return;
    const ids = projects.map((p) => p.id);
    if (ids.length < 2) return;
    projectPressRef.current = {
      id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      touch: e.pointerType === 'touch',
      ids,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* already gone */
    }
  }

  function moveProjectDrag(e: React.PointerEvent<HTMLDivElement>): void {
    const press = projectPressRef.current;
    if (!press || press.pointerId !== e.pointerId) return;
    let drag = projectDragRef.current;
    if (!drag) {
      const dx = e.clientX - press.startX;
      const dy = e.clientY - press.startY;
      if (Math.hypot(dx, dy) < (press.touch ? 8 : 4)) return;
      const slots = press.ids
        .map((id) => {
          const el = projectSectionRefs.current.get(id);
          if (!el) return null;
          const rect = el.getBoundingClientRect();
          return { id, top: rect.top, height: rect.height };
        })
        .filter((s): s is { id: string; top: number; height: number } => Boolean(s));
      const from = slots.findIndex((s) => s.id === press.id);
      if (from < 0 || slots.length < 2) {
        projectPressRef.current = null;
        return;
      }
      drag = { id: press.id, ids: press.ids, slots, from, to: from, dy: 0 };
      projectDragRef.current = drag;
      document.body.style.cursor = 'grabbing';
      e.preventDefault();
    }
    const own = drag.slots[drag.from];
    const first = drag.slots[0];
    const last = drag.slots[drag.slots.length - 1];
    const minDy = first.top - own.top;
    const maxDy = Math.max(minDy, last.top + last.height - (own.top + own.height));
    const dy = Math.max(minDy, Math.min(maxDy, e.clientY - press.startY));
    let to = drag.from;
    if (dy < 0) {
      const top = own.top + dy;
      let passed = 0;
      for (let i = 0; i < drag.from; i++) {
        const s = drag.slots[i];
        if (top < s.top + s.height / 2) passed++;
      }
      to = drag.from - passed;
    } else if (dy > 0) {
      const bottom = own.top + own.height + dy;
      let passed = 0;
      for (let i = drag.from + 1; i < drag.slots.length; i++) {
        const s = drag.slots[i];
        if (bottom > s.top + s.height / 2) passed++;
      }
      to = drag.from + passed;
    }
    drag.dy = dy;
    drag.to = to;
    applyProjectDragStyles();
  }

  function endProjectDrag(e: React.PointerEvent<HTMLDivElement>): void {
    const press = projectPressRef.current;
    if (!press || press.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* already gone */
    }
    projectPressRef.current = null;
    const drag = projectDragRef.current;
    if (!drag) return;
    suppressProjectClick();
    if (drag.from !== drag.to) {
      const ids = [...drag.ids];
      const [moved] = ids.splice(drag.from, 1);
      ids.splice(drag.to, 0, moved);
      onReorderProjects?.(ids);
    }
    window.requestAnimationFrame(() => clearProjectDragStyles());
  }

  function cancelProjectDrag(e?: React.PointerEvent<HTMLDivElement>): void {
    const press = projectPressRef.current;
    if (!press) return;
    if (e && press.pointerId !== e.pointerId) return;
    if (e) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* already gone */
      }
    }
    projectPressRef.current = null;
    if (projectDragRef.current) {
      suppressProjectClick();
      window.requestAnimationFrame(() => clearProjectDragStyles());
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (projectPressRef.current || projectDragRef.current)) {
        cancelProjectDrag();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function renderThreadSection({
    sectionKey,
    title,
    icon,
    threads: list,
    emptyText,
    action,
    hideEmpty,
    dragHandle,
  }: {
    sectionKey: string;
    title: string;
    icon: ReactNode;
    threads: ThreadDto[];
    emptyText?: string;
    action?: ReactNode;
    hideEmpty?: boolean;
    dragHandle?: {
      sectionRef: (el: HTMLDivElement | null) => void;
      onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
      onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
      onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
      onPointerCancel: (e: React.PointerEvent<HTMLDivElement>) => void;
      consumeClickSuppress: () => boolean;
    };
  }) {
    const isCollapsed = collapsed.has(sectionKey);
    return (
      <div key={sectionKey} ref={dragHandle?.sectionRef}>
        <div
          className="group/label flex items-center gap-1.5 px-2 h-7 select-none sticky top-0 z-10 cursor-pointer"
          style={{
            background: 'var(--bg-sidebar)',
            touchAction: dragHandle ? 'none' : undefined,
            cursor: dragHandle ? 'grab' : undefined,
          }}
          onClick={(e) => {
            if (dragHandle?.consumeClickSuppress()) {
              e.preventDefault();
              return;
            }
            toggleSection(sectionKey);
          }}
          onPointerDown={dragHandle?.onPointerDown}
          onPointerMove={dragHandle?.onPointerMove}
          onPointerUp={dragHandle?.onPointerUp}
          onPointerCancel={dragHandle?.onPointerCancel}
          title={
            dragHandle
              ? 'Drag to reorder · Click to expand or collapse'
              : isCollapsed
                ? `Expand ${title}`
                : `Collapse ${title}`
          }
        >
          <span
            className="flex items-center text-[12.5px] font-normal leading-none transition-colors min-w-0 text-[var(--text-muted)] group-hover/label:text-[var(--text)]"
          >
            {icon}
            <span className={`${icon ? 'ml-1.5' : ''} truncate`}>{title}</span>
          </span>
          <span
            className="ml-1 flex items-center justify-center opacity-0 group-hover/label:opacity-100 transition-opacity shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <ChevronRight
              className={`w-3 h-3 transition-transform duration-150 ${isCollapsed ? '' : 'rotate-90'}`}
            />
          </span>
          {action ? (
            <span className="ml-auto flex items-center opacity-0 group-hover/label:opacity-100 transition-opacity shrink-0">
              {action}
            </span>
          ) : null}
        </div>
        {!isCollapsed &&
          (list.length === 0 ? (
            hideEmpty ? null : (
              <p className="px-2 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {emptyText ?? 'Nothing yet'}
              </p>
            )
          ) : (
            <div className="cowork-section-scroll space-y-0.5 max-h-[300px] overflow-y-auto">
              {list.map((t) => renderThreadRow(t, Boolean(icon)))}
            </div>
          ))}
      </div>
    );
  }

  async function submitDialog(e: { preventDefault: () => void }) {
    e.preventDefault();
    if (!dialog || dialogBusy) return;
    const name = dialog.kind === 'space' ? dialog.name.trim() || 'My Space' : dialog.name.trim();
    if (!name) {
      setDialog({ ...dialog, error: 'Name is required' });
      return;
    }
    setDialogBusy(true);
    try {
      if (dialog.kind === 'project') {
        const folders = dialog.workspaceFolders ?? [];
        const ws = (dialog.workspaceKey || folders[0] || '').trim();
        if (dialog.id) {
          await onUpdateProject(dialog.id, { name, defaultWorkspaceKey: ws, workspaceFolders: folders });
        } else {
          await onCreateProject({ name, defaultWorkspaceKey: ws, workspaceFolders: folders });
        }
      } else if (dialog.kind === 'space') {
        await onCreateThread('space', name);
      } else if (dialog.kind === 'team') {
        await onCreateThread('team', name);
      } else {
        await onCreateThread('direct', `DM · ${name}`);
      }
      setDialog(null);
    } catch (err) {
      setDialog({ ...dialog, error: err instanceof Error ? err.message : 'Something went wrong' });
    } finally {
      setDialogBusy(false);
    }
  }

  const sectionIcon = 'w-3.5 h-3.5 shrink-0';
  const plusBtn = sidebarPlusBtn;

  const currentUserInitial = (currentUser?.displayName || currentUser?.username || 'U')[0].toUpperCase();

  return (
    <>
      <aside
        ref={sidebarRef}
        className="flex flex-col min-h-0 h-full select-none shrink-0"
        style={{ width, background: 'var(--bg-sidebar)' }}
      >
        {/* Window chrome: brand + navigation + collapse */}
        <div
          data-tauri-drag-region
          className="h-[38px] min-h-[38px] px-2.5 flex items-center justify-between gap-1"
        >
          <div className="flex items-center gap-1 min-w-0">
            <AppLogoMenu
              onNewConversation={onNewThread}
              onCreateProject={() => setProjectModal({ open: true, project: null })}
              onOpenPalette={() => onOpenPalette?.()}
              onOpenSettings={onOpenSettings}
              profilesSnapshot={profilesSnapshot}
              onProfilesChange={onProfilesChange}
              onOpenNewProfile={onOpenNewProfile}
              onOpenManageProfiles={onOpenManageProfiles}
              updateAvailable={updateAvailable}
              latestVersion={updateVersion}
              onCheckUpdates={onCheckUpdates}
            />
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              disabled={!canGoBack}
              className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              style={{ color: 'var(--text-muted)' }}
              title="Back"
              onClick={onGoBack}
            >
              <ChevronRight size={14} className="rotate-180" />
            </button>
            <button
              type="button"
              disabled={!canGoForward}
              className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              style={{ color: 'var(--text-muted)' }}
              title="Forward"
              onClick={onGoForward}
            >
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors"
              style={{ color: 'var(--text-muted)' }}
              title="Toggle Sidebar"
              onClick={onToggleSidebar}
            >
              <PanelLeft size={14} />
            </button>
          </div>
        </div>

        {/* Cowork header toolbar: archive + search + new actions */}
        <div className="px-3 py-2">
          <div className="flex items-center">
            <div className="flex items-center gap-0.5">
              <SidebarIconButton
                title={showArchivedOnly ? 'Back to all conversations' : 'Archived conversations'}
                active={showArchivedOnly}
                onClick={() => setShowArchivedOnly((v) => !v)}
              >
                <Archive className="w-3.5 h-3.5" />
              </SidebarIconButton>
              <SidebarIconButton title="Automations" onClick={onOpenAutomations}>
                <AlarmClock className="w-3.5 h-3.5" />
              </SidebarIconButton>
            </div>
            <div className="ml-auto flex items-center gap-0.5">
              <SidebarIconButton
                title={searchOpen ? 'Close search' : 'Search conversations'}
                active={searchOpen}
                onClick={() => {
                  setSearchOpen((v) => {
                    if (v) setQuery('');
                    return !v;
                  });
                }}
              >
                <Search className="w-3.5 h-3.5" />
              </SidebarIconButton>
              <SidebarIconButton
                title="New project"
                onClick={() => setProjectModal({ open: true, project: null })}
              >
                <FolderPlus className="w-3.5 h-3.5" />
              </SidebarIconButton>
              <SidebarIconButton
                title="New team chat"
                onClick={onNewTeam}
              >
                <span className="relative inline-flex items-center justify-center">
                  <Users className="w-3.5 h-3.5" />
                  <Plus className="absolute -right-1.5 -bottom-0.5 w-2 h-2" strokeWidth={3} />
                </span>
              </SidebarIconButton>
              <SidebarIconButton title="New chat" onClick={onNewThread}>
                <Plus className="w-3.5 h-3.5" />
              </SidebarIconButton>
            </div>
          </div>

          {searchOpen && (
            <div
              className="mt-2 flex items-center gap-1.5 rounded-[4px] border px-2 transition-colors"
              style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)' }}
            >
              <Search className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                ref={searchInputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setQuery('');
                    setSearchOpen(false);
                  }
                }}
                placeholder="Search conversations..."
                className="w-full bg-transparent border-0 py-1 text-[12px] outline-none"
                style={{ color: 'var(--text)' }}
              />
              <button
                type="button"
                title="Close search"
                aria-label="Close search"
                onClick={() => {
                  setQuery('');
                  setSearchOpen(false);
                }}
                className="bg-transparent border-0 p-0"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        {/* Sections */}
        <div className="flex-1 min-h-0 overflow-y-auto px-2 py-1 pb-2 space-y-1">
          <button
            type="button"
            onClick={onNewThread}
            className="w-full h-8 px-2.5 rounded-lg border flex items-center gap-2 text-[13px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text)' }}
            title="New Conversation (Ctrl+N)"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span className="truncate flex-1 text-left">New Conversation</span>
            <span className="text-[10px] font-mono shrink-0" style={{ color: 'var(--text-dim)' }}>
              Ctrl+N
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenStudio}
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2 text-[13px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={
              studioActive
                ? { background: 'var(--bg-active)', color: 'var(--text)' }
                : { color: 'var(--text-muted)' }
            }
          >
            <Blocks className="w-4 h-4 shrink-0" />
            <span className="truncate">VCORE AI Studio</span>
          </button>

          {/* Rooms: joined rooms, collapsible (replaces the old flat General entry). */}
          <div>
            <div
              className="group/label flex items-center gap-1.5 px-2 h-7 mt-1 select-none cursor-pointer"
              onClick={() => toggleSection('rooms')}
              title={collapsed.has('rooms') ? 'Expand Rooms' : 'Collapse Rooms'}
            >
              <span
                className="flex items-center text-[11.5px] font-medium tracking-[0.01em] leading-none min-w-0 transition-colors text-[var(--text-muted)] group-hover/label:text-[var(--text)]"
              >
                <span className="truncate">Rooms</span>
              </span>
              <span
                className="ml-1 flex items-center justify-center shrink-0"
                style={{ color: 'var(--text-muted)' }}
              >
                <ChevronRight
                  className={`w-3 h-3 transition-transform duration-150 ${collapsed.has('rooms') ? '' : 'rotate-90'}`}
                />
              </span>
              <span className="ml-auto flex items-center shrink-0">
                {(onOpenRoomsList || onNewRoom) && (
                  <span
                    className="hidden group-hover/label:flex items-center gap-0.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {onOpenRoomsList && (
                      <MiniActionButton title="Open rooms list" onClick={onOpenRoomsList}>
                        <List className="w-3.5 h-3.5" />
                      </MiniActionButton>
                    )}
                    {onNewRoom && (
                      <MiniActionButton title="New room" onClick={onNewRoom}>
                        <Plus className="w-3.5 h-3.5" />
                      </MiniActionButton>
                    )}
                  </span>
                )}
              </span>
            </div>
            {!collapsed.has('rooms') &&
              (rooms.length > 0 ? (
                <div className="space-y-0.5">
                  {rooms.map((r) => {
                    const active = r.kind === 'GENERAL' ? generalActive : activeRoomId === r.id;
                    const caps = roomMenuCapabilities(r);
                    const roomMenuOpen = roomMenu?.room.id === r.id;
                    return (
                      <div
                        key={r.id}
                        className="group/room relative"
                        onContextMenu={(e) => openRoomContextMenu(e, r)}
                      >
                        <button
                          type="button"
                          onClick={() => (r.kind === 'GENERAL' ? onOpenGeneral() : onOpenRoom?.(r))}
                          data-active={active ? 'true' : 'false'}
                          aria-current={active ? 'page' : undefined}
                          title={r.name}
                          className={`w-full flex items-center gap-2 h-8 pl-2.5 ${
                            caps.any ? 'pr-8' : 'pr-2.5'
                          } text-[13px] rounded-lg hover:bg-[var(--bg-hover)] group-hover/room:bg-[var(--bg-hover)] transition-colors ${
                            active ? 'font-medium' : 'font-normal'
                          }`}
                          style={
                            active
                              ? { background: 'var(--bg-active)', color: 'var(--text)' }
                              : { color: 'var(--text)' }
                          }
                        >
                          {r.kind === 'GENERAL' ? (
                            <Hash size={15} className="shrink-0" />
                          ) : r.kind === 'TEAM' ? (
                            <Users size={15} className="shrink-0" />
                          ) : (
                            <DoorOpen size={15} className="shrink-0" />
                          )}
                          <span className="truncate">{r.name}</span>
                        </button>
                        {caps.any && (
                          <button
                            type="button"
                            data-room-menu="1"
                            title="Room actions"
                            aria-label={`Room actions for ${r.name}`}
                            aria-haspopup="menu"
                            aria-expanded={roomMenuOpen}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => openRoomMenu(e, r)}
                            className={`absolute right-1 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-active)] transition-opacity cursor-pointer ${
                              roomMenuOpen
                                ? 'opacity-100'
                                : 'opacity-0 group-hover/room:opacity-100 focus-visible:opacity-100'
                            }`}
                          >
                            <MoreHorizontal className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="px-2 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  No rooms joined yet
                </p>
              ))}
          </div>
          {showArchivedOnly ? (
            renderThreadSection({
              sectionKey: 'archived-view',
              title: 'Archived',
              icon: <Archive className={sectionIcon} />,
              threads: archivedThreads,
              emptyText: 'Nothing archived',
            })
          ) : (
            <>
              {pinnedThreads.length > 0 &&
                renderThreadSection({
                  sectionKey: 'pinned',
                  title: 'Pinned',
                  icon: <Pin className={sectionIcon} />,
                  threads: pinnedThreads,
                })}

              {/* Projects header (Antigravity parity: plain "Projects" label + FolderPlus + SlidersHorizontal view options) */}
              <div className="relative" ref={viewMenuRef}>
                <div
                  className="group/label flex items-center gap-1.5 px-2 h-7 select-none sticky top-0 z-10 cursor-pointer"
                  style={{ background: 'var(--bg-sidebar)' }}
                  onClick={() => toggleSection('projects')}
                  title={collapsed.has('projects') ? 'Expand Projects' : 'Collapse Projects'}
                >
                  <span
                    className="flex items-center text-[11.5px] font-medium tracking-[0.01em] leading-none transition-colors min-w-0 text-[var(--text-muted)] group-hover/label:text-[var(--text)]"
                  >
                    <span className="truncate">Projects</span>
                  </span>
                  <span
                    className="ml-1 flex items-center justify-center opacity-0 group-hover/label:opacity-100 transition-opacity shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <ChevronRight
                      className={`w-3 h-3 transition-transform duration-150 ${collapsed.has('projects') ? '' : 'rotate-90'}`}
                    />
                  </span>
                  <span className="ml-auto flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <MiniActionButton
                      title="New project"
                      onClick={() => setDialog({ kind: 'project', name: '', workspaceKey: '' })}
                    >
                      <FolderPlus className="w-3.5 h-3.5" />
                    </MiniActionButton>
                    <MiniActionButton
                      title="Project view & filter options"
                      onClick={() => setViewMenuOpen((v) => !v)}
                    >
                      <SlidersHorizontal
                        className="w-3.5 h-3.5"
                        style={viewMenuOpen || groupBy !== 'project' || sortBy !== 'updated' || filterKind !== 'all' ? { color: 'var(--brand-text)' } : undefined}
                      />
                    </MiniActionButton>
                  </span>
                </div>
                {viewMenuOpen && (
                  <div
                    className="absolute right-1 top-full mt-1 z-50 w-60 rounded-xl border p-1.5 shadow-2xl text-xs space-y-1"
                    style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                  >
                    <div className="px-2 pt-1 pb-0.5 flex items-center justify-between text-[11px]">
                      <span className="font-medium">Group By</span>
                      <span className="text-[10.5px] capitalize" style={{ color: 'var(--text-muted)' }}>{groupBy}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1 px-1">
                      {([['project', 'Project'], ['workspace', 'Workspace'], ['status', 'Status'], ['none', 'None']] as const).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setGroupBy(val)}
                          className="px-2 py-1 rounded-md text-left text-[11px] flex items-center justify-between hover:bg-[var(--bg-hover)]"
                          style={groupBy === val ? { background: 'var(--brand-soft)', color: 'var(--brand-text)' } : undefined}
                        >
                          <span>{lbl}</span>
                          {groupBy === val && <Check size={11} />}
                        </button>
                      ))}
                    </div>
                    <div className="px-2 pt-1 pb-0.5 flex items-center justify-between text-[11px]">
                      <span className="font-medium">Sort By</span>
                      <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                        {sortBy === 'updated' ? 'Last Updated' : sortBy === 'created' ? 'Created' : 'Title'}
                      </span>
                    </div>
                    <div className="px-1 space-y-0.5">
                      {([['updated', 'Last Updated'], ['created', 'Created'], ['title', 'Title (A-Z)']] as const).map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setSortBy(val)}
                          className="w-full px-2 py-1 rounded-md text-left text-[11px] flex items-center justify-between hover:bg-[var(--bg-hover)]"
                          style={sortBy === val ? { background: 'var(--brand-soft)', color: 'var(--brand-text)' } : undefined}
                        >
                          <span>{lbl}</span>
                          {sortBy === val && <Check size={11} />}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowArchivedOnly((v) => !v)}
                      className="w-full px-2 py-1.5 rounded-md flex items-center justify-between text-[11px] hover:bg-[var(--bg-hover)]"
                    >
                      <span>Archived Only</span>
                      <span
                        className="w-7 h-4 rounded-full p-0.5 flex items-center transition-colors"
                        style={{ background: showArchivedOnly ? 'var(--brand)' : 'var(--border-strong)', justifyContent: showArchivedOnly ? 'flex-end' : 'flex-start' }}
                      >
                        <span className="w-3 h-3 rounded-full bg-white" />
                      </span>
                    </button>
                    <div className="my-1 h-px" style={{ background: 'var(--border-muted)' }} />
                    <button
                      type="button"
                      onClick={() => setAdvancedOpen((v) => !v)}
                      className="w-full px-2 py-1 rounded-md flex items-center justify-between text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <span>Advanced</span>
                      <ChevronRight className={`w-3 h-3 transition-transform ${advancedOpen ? '-rotate-90' : 'rotate-90'}`} />
                    </button>
                    {advancedOpen && (
                      <div className="space-y-1 pt-0.5">
                        <div className="px-2 text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Filters</div>
                        <div className="grid grid-cols-2 gap-1 px-1">
                          {([['all', 'All'], ['working', 'Working'], ['ai', 'AI Chats'], ['team', 'Teams']] as const).map(([val, lbl]) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() => setFilterKind(val)}
                              className="px-2 py-1 rounded-md text-left text-[11px] flex items-center justify-between hover:bg-[var(--bg-hover)]"
                              style={filterKind === val ? { background: 'var(--brand-soft)', color: 'var(--brand-text)' } : undefined}
                            >
                              <span>{lbl}</span>
                              {filterKind === val && <Check size={11} />}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => setSubtitleMode((m) => (m === 'preview' ? 'hidden' : 'preview'))}
                          className="w-full px-2 py-1 rounded-md flex items-center justify-between text-[11px] hover:bg-[var(--bg-hover)]"
                        >
                          <span>Subtitle</span>
                          <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{subtitleMode === 'preview' ? 'Preview' : 'Hidden'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowDecorations((v) => !v)}
                          className="w-full px-2 py-1 rounded-md flex items-center justify-between text-[11px] hover:bg-[var(--bg-hover)]"
                        >
                          <span>Decorations</span>
                          <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>{showDecorations ? 'Avatars' : 'Compact'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const next = !autoPin;
                            setAutoPin(next);
                            try { localStorage.setItem('vcore.sidebar.autoPin', next ? '1' : '0'); } catch {}
                          }}
                          className="w-full px-2 py-1 rounded-md flex items-center justify-between text-[11px] hover:bg-[var(--bg-hover)]"
                        >
                          <span>Auto Pin</span>
                          <span
                            className="w-7 h-4 rounded-full p-0.5 flex items-center transition-colors"
                            style={{ background: autoPin ? 'var(--brand)' : 'var(--border-strong)', justifyContent: autoPin ? 'flex-end' : 'flex-start' }}
                          >
                            <span className="w-3 h-3 rounded-full bg-white" />
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setViewMenuOpen(false)}
                          className="w-full px-2 py-1 rounded-md text-left text-[11px] hover:bg-[var(--bg-hover)]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          Mark All as Read
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
              {groupBy === 'project' && !collapsed.has('projects') && (
                <div className="space-y-1">
                  {projects.length === 0 ? (
                    <p className="px-2 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      No projects yet.
                    </p>
                  ) : (
                    // oxlint-disable-next-line react/refs -- dragHandle only writes projectSectionRefs inside ref/pointer callbacks
                    projects.map((p) => {
                      const pIcon = p.iconUrlOverride || p.iconUrl;
                      return renderThreadSection({
                        sectionKey: `project:${p.id}`,
                        title: p.name,
                        icon: pIcon ? (
                          <img
                            src={pIcon}
                            alt=""
                            className="w-3.5 h-3.5 rounded-[3px] object-contain shrink-0"
                          />
                        ) : (
                          <Folder
                            className={sectionIcon}
                            style={p.color ? { color: p.color } : undefined}
                          />
                        ),
                        threads: threadsInProject(p.id),
                        emptyText: 'No chats in this project',
                        action: (
                          <span className="flex items-center gap-0.5 -mr-1">
                            {plusBtn('New chat in project', () => onNewChatInProject(p.id))}
                            <MiniActionButton
                              title="Project settings"
                              onClick={() => setProjectModal({ open: true, project: p })}
                            >
                              <Pencil className="w-3 h-3" />
                            </MiniActionButton>
                            <MiniActionButton
                              title="Delete project"
                              danger
                              onClick={() => setConfirmDelete({ kind: 'project', id: p.id, name: p.name })}
                            >
                              <Trash2 className="w-3 h-3" />
                            </MiniActionButton>
                          </span>
                        ),
                        dragHandle: {
                          sectionRef: (el) => {
                            if (el) projectSectionRefs.current.set(p.id, el);
                            else projectSectionRefs.current.delete(p.id);
                          },
                          onPointerDown: (e) => startProjectDrag(e, p.id),
                          onPointerMove: moveProjectDrag,
                          onPointerUp: endProjectDrag,
                          onPointerCancel: cancelProjectDrag,
                          consumeClickSuppress: consumeProjectClickSuppress,
                        },
                      });
                    })
                  )}
                </div>
              )}

              {groupBy === 'workspace' && !collapsed.has('projects') && (() => {
                const liveAll = orderedThreads.filter((t) => !isPinned(t) && live(t) && matchThread(t));
                const byWs = new Map<string, ThreadDto[]>();
                for (const t of liveAll) {
                  const rawWs = String(t.workspaceKey || (t.settingsJson as any)?.workspace || '').trim();
                  const label = rawWs
                    ? lastPathSegment(rawWs.replace(/\\/g, '/')) || rawWs
                    : 'Default workspace';
                  const list = byWs.get(label) ?? [];
                  list.push(t);
                  byWs.set(label, list);
                }
                return (
                  <div className="space-y-1">
                    {Array.from(byWs.entries()).map(([wsLabel, list]) =>
                      renderThreadSection({
                        sectionKey: `ws:${wsLabel}`,
                        title: wsLabel,
                        icon: <Folder className={sectionIcon} />,
                        threads: list,
                      }),
                    )}
                  </div>
                );
              })()}

              {groupBy === 'status' && !collapsed.has('projects') && (() => {
                const liveAll = orderedThreads.filter((t) => !isPinned(t) && live(t) && matchThread(t));
                const working = liveAll.filter((t) => streamingThreads[t.id] && !waitingThreads[t.id]);
                const waiting = liveAll.filter((t) => waitingThreads[t.id]);
                const idle = liveAll.filter((t) => !streamingThreads[t.id] && !waitingThreads[t.id]);
                return (
                  <div className="space-y-1">
                    {working.length > 0 && renderThreadSection({ sectionKey: 'st:working', title: 'Working', icon: null, threads: working })}
                    {waiting.length > 0 && renderThreadSection({ sectionKey: 'st:waiting', title: 'Waiting for answer', icon: null, threads: waiting })}
                    {renderThreadSection({ sectionKey: 'st:idle', title: 'Idle', icon: null, threads: idle, emptyText: 'No conversations' })}
                  </div>
                );
              })()}

              {groupBy === 'none' && !collapsed.has('projects') && (
                <div className="space-y-0.5 pt-1">
                  {orderedThreads
                    .filter((t) => !isPinned(t) && live(t) && matchThread(t))
                    .map((t) => renderThreadRow(t))}
                </div>
              )}

              {groupBy === 'project' && renderThreadSection({
                sectionKey: 'space',
                title: 'My Space',
                icon: <HardDrive className={sectionIcon} />,
                threads: spaceThreads,
                emptyText: 'No space rooms yet',
                action: plusBtn('New Space', () => setDialog({ kind: 'space', name: '' })),
              })}
              {groupBy === 'project' && renderThreadSection({
                sectionKey: 'ai',
                title: 'My AI chats',
                icon: <Bot className={sectionIcon} />,
                threads: aiThreads,
                emptyText: 'No AI chats yet',
                action: plusBtn('New chat', onNewThread),
              })}
              {groupBy === 'project' && renderThreadSection({
                sectionKey: 'team',
                title: 'Team channels',
                icon: <Users className={sectionIcon} />,
                threads: teamThreads,
                emptyText: 'No team channels yet',
                action: plusBtn('New Team', onNewTeam),
              })}
              {groupBy === 'project' && renderThreadSection({
                sectionKey: 'direct',
                title: 'Direct messages',
                icon: <MessageSquare className={sectionIcon} />,
                threads: directThreads,
                emptyText: 'No DMs yet',
                action: plusBtn('New Direct Message', () => {
                  if (onNewDirect) onNewDirect();
                  else setDialog({ kind: 'direct', name: '' });
                }),
              })}
              {archivedThreads.length > 0 &&
                renderThreadSection({
                  sectionKey: 'archived',
                  title: 'Archived',
                  icon: <Archive className={sectionIcon} />,
                  threads: archivedThreads,
                  emptyText: 'Nothing archived',
                })}
            </>
          )}
        </div>

        <div id="vc-mini-slot" className="shrink-0 mx-2" />
        {/* Footer */}
        <div ref={footerRef} className="relative px-2 py-1.5">
          <div className="w-full rounded-xl px-1.5 py-1 flex items-center justify-between gap-1.5 transition-colors has-[>[data-profile-trigger]:hover]:bg-[var(--bg-hover)] has-[>[data-profile-trigger][aria-expanded='true']]:bg-[var(--bg-hover)]">
            <button
              type="button"
              data-profile-trigger=""
              onClick={() => setProfileOpen((v) => !v)}
              title="Profile, status & settings"
              aria-haspopup="menu"
              aria-expanded={profileOpen}
              className="min-w-0 flex-1 flex items-center gap-2 px-1 py-0.5 text-left cursor-pointer"
            >
              <span className="relative shrink-0">
                {currentUser?.avatarUrl ? (
                  <img
                    src={currentUser.avatarUrl}
                    alt={currentUser.displayName || currentUser.username}
                    className="w-7 h-7 rounded-full object-cover border"
                    style={{ borderColor: 'var(--border-strong)' }}
                  />
                ) : (
                  <span
                    className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-semibold border"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                  >
                    {currentUserInitial}
                  </span>
                )}
                {/* Discord parity: the avatar itself carries the presence dot. */}
                <span
                  aria-hidden="true"
                  className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2"
                  title={presenceLabel}
                  style={{ background: presenceDot, borderColor: 'var(--bg-sidebar)' }}
                />
              </span>
              <div className="min-w-0">
                <div className="text-xs font-medium truncate">
                  {currentUser?.displayName || currentUser?.username || 'User'}
                </div>
                {(statusMessage || currentUser?.email || currentUser?.username) && (
                  <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                    {statusMessage || currentUser?.email || `@${currentUser?.username}`}
                  </div>
                )}
              </div>
            </button>
            <div className="flex items-center gap-0.5 shrink-0">
              {/* Footer actions: the quick search (the same Command Palette that
                  Ctrl+K opens) and the Settings gear. The Teams board entry and
                  the old message-search shortcut were dropped from this footer on
                  request - message search in a thread stays on the chat anchor
                  rail's lens / Ctrl+F, and the Teams board is reachable from a
                  team view. */}
              {(updateAvailable || updateInstalling) && onOpenUpdate && (
                <button
                  type="button"
                  className="relative p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors"
                  title={
                    updateInstalling
                      ? 'Installing update...'
                      : updateVersion
                        ? `Update available: v${updateVersion} - Click to install`
                        : 'Update available - Click to install'
                  }
                  aria-label="Update available"
                  onClick={onOpenUpdate}
                >
                  <ArrowDownToLine
                    size={14}
                    className={updateInstalling ? 'animate-pulse' : undefined}
                    style={{ color: 'var(--accent)' }}
                  />
                  <span
                    className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full"
                    style={{ background: 'var(--accent)' }}
                  />
                </button>
              )}
              <button
                type="button"
                className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors"
                title="Search (Ctrl+K)"
                aria-label="Search (Ctrl+K)"
                onClick={() => onOpenPalette?.()}
              >
                <Search size={14} style={{ color: 'var(--text-muted)' }} />
              </button>
              {onOpenPilot && (
                <button
                  type="button"
                  className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors"
                  title="Open VCORE Pilot (Ctrl+Shift+Space)"
                  aria-label="Open VCORE Pilot"
                  onClick={onOpenPilot}
                >
                  <Compass size={14} style={{ color: 'var(--text-muted)' }} />
                </button>
              )}
              <button
                type="button"
                className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors"
                title="Settings & AI Backends"
                onClick={onOpenSettings}
              >
                <Settings size={14} style={{ color: 'var(--text-muted)' }} />
              </button>
            </div>
          </div>

          {/* Profile panel (web cowork profile menu): banner, avatar + custom
              status bubble, identity, presence chip with its four statuses, and
              the way into the full Profile & Settings page. */}
          {profileOpen && profilePopupPos && typeof document !== 'undefined' && createPortal(
            <div
              ref={profilePopupRef}
              role="menu"
              className="fixed z-[180] w-[280px] max-w-[calc(100vw-16px)] rounded-2xl border shadow-2xl"
              style={{
                left: profilePopupPos.left,
                bottom: profilePopupPos.bottom,
                background: 'var(--bg-popover)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text)',
              }}
            >
              <div className="overflow-hidden rounded-2xl">
                <div className="border-b" style={{ borderColor: 'var(--border)' }}>
                  <div
                    className="h-16 border-b"
                    style={{
                      background: 'linear-gradient(135deg, var(--bg-elevated) 0%, var(--bg-subtle) 100%)',
                      borderColor: 'var(--border)',
                    }}
                  />
                  <div className="-mt-10 flex flex-col gap-3 px-5 pb-5">
                    <div className="flex items-end gap-3">
                      <span className="relative shrink-0">
                        {currentUser?.avatarUrl ? (
                          <img
                            src={currentUser.avatarUrl}
                            alt=""
                            className="w-20 h-20 rounded-full object-cover"
                            style={{ border: '4px solid var(--bg-popover)' }}
                          />
                        ) : (
                          <span
                            className="w-20 h-20 rounded-full flex items-center justify-center text-3xl font-bold"
                            style={{
                              background: 'var(--bg-elevated)',
                              color: 'var(--text)',
                              border: '4px solid var(--bg-popover)',
                            }}
                          >
                            {currentUserInitial}
                          </span>
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => setStatusEditorOpen(true)}
                        title={statusMessage ? 'Edit your custom status' : 'Set a custom status'}
                        className="group flex-1 min-w-0 flex items-center rounded-lg border-0 bg-transparent cursor-pointer text-left py-1"
                      >
                        <StatusBubble
                          text={statusMessage}
                          placeholder="Set a custom status"
                          className="flex-1 min-w-0"
                          action={
                            <Pencil
                              size={11}
                              className="shrink-0 opacity-0 group-hover:opacity-70 transition-opacity"
                              style={{ color: 'var(--text-muted)' }}
                            />
                          }
                        />
                      </button>
                    </div>
                    <div className="min-w-0 text-left">
                      <div className="text-base font-bold truncate">
                        {currentUser?.displayName || currentUser?.username || 'User'}
                      </div>
                      {currentUser?.username && (
                        <div
                          className="flex items-center gap-1.5 text-[11px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <Mail size={11} className="shrink-0 opacity-70" />
                          <span className="truncate" title={currentUser.email || `@${currentUser.username}`}>
                            {currentUser.email || `@${currentUser.username}`}
                          </span>
                        </div>
                      )}
                      <div className="relative mt-2 w-full">
                        <button
                          type="button"
                          onClick={() => setStatusMenuOpen((v) => !v)}
                          aria-haspopup="menu"
                          aria-expanded={statusMenuOpen}
                          title="Change your status"
                          className="inline-flex items-center gap-1.5 max-w-full rounded-full border px-2.5 py-1 text-[12px] font-semibold cursor-pointer transition-colors"
                          style={
                            statusMenuOpen
                              ? { borderColor: 'var(--border-strong)', background: 'var(--bg-active)', color: 'var(--text)' }
                              : { borderColor: 'var(--border)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }
                          }
                        >
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: presenceDot }} />
                          <span className="truncate">{presenceLabel}</span>
                          <ChevronDown
                            size={12}
                            className={`shrink-0 transition-transform ${statusMenuOpen ? 'rotate-180' : ''}`}
                          />
                        </button>
                        {statusMenuOpen && (
                          <div
                            role="menu"
                            className="absolute left-0 bottom-[calc(100%+6px)] z-[90] w-48 rounded-xl border shadow-xl overflow-hidden"
                            style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)' }}
                          >
                            {PRESENCE_OPTIONS.map((option) => {
                              const active = manualStatus === option.value;
                              return (
                                <button
                                  key={option.value}
                                  type="button"
                                  role="menuitemradio"
                                  aria-checked={active}
                                  title={option.hint}
                                  onClick={() => {
                                    setStatusMenuOpen(false);
                                    void onSetPresenceStatus?.(option.value);
                                  }}
                                  className="w-full flex items-center gap-2.5 px-3 py-2 text-left text-[12px] border-0 cursor-pointer transition-colors"
                                  style={{
                                    background: active ? 'var(--bg-active)' : 'transparent',
                                    color: 'var(--text)',
                                    fontWeight: active ? 600 : 400,
                                  }}
                                >
                                  <span className="w-2 h-2 rounded-full shrink-0" style={{ background: option.dot }} />
                                  <span className="flex-1 truncate">{option.label}</span>
                                  {active && <Check size={12} className="shrink-0" />}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
                <div className="p-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onOpenProfile();
                    }}
                    className="w-full flex items-center gap-2 px-2 py-2 rounded-lg text-left text-xs hover:bg-[var(--bg-hover)] transition-colors"
                    style={{ color: 'var(--text)' }}
                  >
                    <CircleUser size={14} style={{ color: 'var(--text-muted)' }} />
                    Profile &amp; Settings
                  </button>
                </div>
              </div>
            </div>,
            document.body
          )}
        </div>
      </aside>

      <StatusEditorModal
        open={statusEditorOpen}
        onClose={() => setStatusEditorOpen(false)}
        message={statusMessage ?? null}
        status={presenceStatus}
        displayName={currentUser?.displayName || currentUser?.username || 'User'}
        username={currentUser?.username ? `@${currentUser.username}` : ''}
        avatarUrl={currentUser?.avatarUrl ?? null}
        initials={currentUserInitial}
        saving={statusSaving}
        onSave={saveStatusMessage}
      />

      {/* Row action menu (+ searchable Move to project cascade) */}
      {menuThread && menuAnchor && projectSubmenuPosition &&
        createPortal(
          <>
            <div
              data-thread-menu="1"
              className="fixed z-[9999] rounded-lg border py-1 text-xs shadow-xl"
              style={{
                left: menuAnchor.left,
                top: menuAnchor.top,
                bottom: menuAnchor.bottom,
                width: menuAnchor.width,
                background: 'var(--bg-popover)',
                borderColor: 'var(--border-strong)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {menuThread.threadType !== 'direct' && (
                <MenuItem icon={<Pencil size={12} />} label="Rename" onClick={() => openRename(menuThread)} />
              )}
              <MenuItem
                icon={<Copy size={12} />}
                label="Copy"
                right={<ChevronRight size={12} />}
                title="Copy thread name, ID, or project name"
                onMouseEnter={() => {
                  setCopySubmenuOpen(true);
                  setProjectSubmenuOpen(false);
                }}
                onClick={() => {
                  setCopySubmenuOpen(true);
                  setProjectSubmenuOpen(false);
                }}
              />
              {(unreadThreadIds?.has(menuThread.id) ? onMarkThreadRead : onMarkThreadUnread) && (
                <MenuItem
                  icon={unreadThreadIds?.has(menuThread.id) ? <Check size={12} /> : <Mail size={12} />}
                  label={unreadThreadIds?.has(menuThread.id) ? 'Mark as read' : 'Mark as unread'}
                  onClick={() => {
                    const id = menuThread.id;
                    setMenuThreadId(null);
                    setMenuAnchor(null);
                    setCopySubmenuOpen(false);
                    setProjectSubmenuOpen(false);
                    if (unreadThreadIds?.has(id)) onMarkThreadRead?.(id);
                    else onMarkThreadUnread?.(id);
                  }}
                />
              )}
              <MenuItem
                icon={<Pin size={12} />}
                label={isPinned(menuThread) ? 'Unpin' : 'Pin'}
                onClick={() => {
                  setMenuThreadId(null);
                  void onPatchThread(menuThread.id, { pinned: !isPinned(menuThread) });
                }}
              />
              {menuThread.threadType !== 'direct' && menuThread.threadType !== 'space' && onCreateScheduleTask && (
                <MenuItem
                  icon={<Timer size={12} />}
                  label="Create Schedule Task"
                  title="Schedule a recurring or one-time prompt in this thread"
                  onClick={() => {
                    const id = menuThread.id;
                    setMenuThreadId(null);
                    setMenuAnchor(null);
                    onCreateScheduleTask(id);
                  }}
                />
              )}
              {menuThread.threadType !== 'direct' && projects.length > 0 && (
                <>
                  <div className="my-1 h-px" style={{ background: 'var(--border-muted)' }} />
                  <MenuItem
                    icon={<Folder size={12} />}
                    label="Move to project"
                    title="Move this chat into a project"
                    right={<ChevronRight size={12} />}
                    onMouseEnter={() => {
                      setProjectSubmenuOpen(true);
                      setCopySubmenuOpen(false);
                    }}
                    onClick={() => {
                      setProjectSubmenuOpen(true);
                      setCopySubmenuOpen(false);
                    }}
                  />
                </>
              )}
              {menuThread.threadType === 'team' && onEditTeam && (
                <>
                  <div className="my-1 h-px" style={{ background: 'var(--border-muted)' }} />
                  <MenuItem
                    icon={<SlidersHorizontal size={12} />}
                    label="Edit team"
                    onClick={() => {
                      const id = menuThread.id;
                      setMenuThreadId(null);
                      onEditTeam(id);
                    }}
                  />
                </>
              )}
              <div className="my-1 h-px" style={{ background: 'var(--border-muted)' }} />
              {menuThread.threadType === 'direct' ? (
                <MenuItem
                  icon={<X size={12} />}
                  label="Close chat"
                  title="Hide this direct message from your sidebar (history is kept and returns if they message you)"
                  onClick={() => {
                    const id = menuThread.id;
                    setMenuThreadId(null);
                    if (onCloseDirectThread) {
                      void onCloseDirectThread(id);
                    } else {
                      void onPatchThread(id, { archived: true });
                    }
                  }}
                />
              ) : (
                <>
                  <MenuItem
                    icon={<Archive size={12} />}
                    label={isArchived(menuThread) ? 'Restore from archive' : 'Archive'}
                    onClick={() => {
                      const id = menuThread.id;
                      setMenuThreadId(null);
                      void onPatchThread(id, { archived: !isArchived(menuThread) });
                    }}
                  />
                  <MenuItem
                    icon={<Trash2 size={12} />}
                    label={menuThread.threadType === 'team' ? 'Delete team' : 'Delete'}
                    danger
                    onClick={() => {
                      const target = menuThread;
                      setMenuThreadId(null);
                      setConfirmDelete({ kind: 'thread', id: target.id, title: target.title || 'Untitled chat' });
                    }}
                  />
                </>
              )}
            </div>
            {copySubmenuOpen && copySubmenuPosition && (
              <div
                data-thread-menu="1"
                data-copy-submenu="1"
                className="fixed z-[10000] rounded-lg border py-1 text-xs shadow-xl"
                style={{
                  left: copySubmenuPosition.left,
                  top: copySubmenuPosition.top,
                  bottom: copySubmenuPosition.bottom,
                  width: copySubmenuPosition.width,
                  background: 'var(--bg-popover)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                <MenuItem
                  icon={<MessageSquare size={12} />}
                  label={copiedField === 'thread-name' ? 'Copied thread name' : 'Thread Name'}
                  title={menuThread.title || 'Untitled'}
                  onClick={() => void copyText(menuThread.title?.trim() || 'Untitled', 'thread-name')}
                />
                <MenuItem
                  icon={<Hash size={12} />}
                  label={copiedField === 'thread-id' ? 'Copied thread ID' : 'Thread ID'}
                  title={menuThread.id}
                  onClick={() => void copyText(menuThread.id, 'thread-id')}
                />
                {menuProject && (
                  <MenuItem
                    icon={<Folder size={12} />}
                    label={copiedField === 'project-name' ? 'Copied project name' : 'Project Name'}
                    title={menuProject.name}
                    onClick={() => void copyText(menuProject.name, 'project-name')}
                  />
                )}
              </div>
            )}
            {projectSubmenuOpen && projects.length > 0 && (
              <div
                data-thread-menu="1"
                data-project-submenu="1"
                className="fixed z-[10000] rounded-lg border py-1 flex flex-col shadow-xl text-xs"
                style={{
                  left: projectSubmenuPosition.left,
                  top: projectSubmenuPosition.top,
                  bottom: projectSubmenuPosition.bottom,
                  width: projectSubmenuPosition.width,
                  maxHeight: projectSubmenuPosition.maxHeight,
                  background: 'var(--bg-popover)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                <div
                  className="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider shrink-0"
                  style={{ color: 'var(--text-dim)' }}
                >
                  Move to project
                </div>
                <div className="px-2 pb-1.5 shrink-0">
                  <div className="relative">
                    <Search
                      size={11}
                      className="absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
                      style={{ color: 'var(--text-dim)' }}
                    />
                    <input
                      ref={projectSearchRef}
                      value={projectQuery}
                      onChange={(e) => setProjectQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && projectQuery.trim() && projectMatches.length > 0) {
                          e.preventDefault();
                          moveMenuThreadToProject(projectMatches[0].id);
                        }
                      }}
                      placeholder="Search projects…"
                      aria-label="Search projects"
                      className="w-full pl-6 pr-2 py-1 rounded-md border text-[11px] outline-none"
                    />
                  </div>
                </div>
                <div className="overflow-y-auto min-h-0 px-1">
                  <MenuItem
                    icon={<Folder size={12} />}
                    label="No project"
                    checked={!projectIdOf(menuThread)}
                    onClick={() => moveMenuThreadToProject('')}
                  />
                  {projectMatches.map((p) => (
                    <MenuItem
                      key={p.id}
                      icon={<Folder size={12} />}
                      label={p.name}
                      checked={projectIdOf(menuThread) === p.id}
                      onClick={() => moveMenuThreadToProject(p.id)}
                    />
                  ))}
                  {projectMatches.length === 0 && (
                    <div className="px-2.5 py-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      No projects match “{projectQuery.trim()}”.
                    </div>
                  )}
                </div>
              </div>
            )}
          </>,
          document.body,
        )}

      {roomMenu &&
        (() => {
          const r = roomMenu.room;
          const caps = roomMenuCapabilities(r);
          // oxlint-disable-next-line unicorn/consistent-function-scoping -- Closes room menu state inside portal render.
          const close = () => setRoomMenu(null);
          return createPortal(
            <div
              data-room-menu="1"
              role="menu"
              className="fixed z-[9999] rounded-lg border py-1 text-xs shadow-xl"
              style={{
                left: roomMenu.left,
                top: roomMenu.top,
                width: 190,
                background: 'var(--bg-popover)',
                borderColor: 'var(--border-strong)',
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              {caps.canEdit && (
                <MenuItem
                  icon={<Pencil size={12} />}
                  label="Edit room"
                  onClick={() => {
                    close();
                    setEditingRoom(r);
                  }}
                />
              )}
              {caps.canHide && (
                <MenuItem
                  icon={<EyeOff size={12} />}
                  label="Hide room"
                  onClick={() => void hideRoom(r)}
                />
              )}
              {caps.canDelete && (
                <MenuItem
                  icon={<Trash2 size={12} />}
                  label="Delete room"
                  danger
                  onClick={() => {
                    close();
                    setConfirmDelete({ kind: 'room', room: r });
                  }}
                />
              )}
            </div>,
            document.body,
          );
        })()}

      {editingRoom && (
        <RoomEditDialog
          key={editingRoom.id}
          room={editingRoom}
          onClose={() => setEditingRoom(null)}
        />
      )}

      <ProjectSettingsModal
        open={projectModal.open}
        project={projectModal.project}
        assistants={assistants}
        onClose={() => setProjectModal({ open: false, project: null })}
        onSave={async (payload, existingId) => {
          if (existingId) {
            await onUpdateProject(existingId, payload);
          } else {
            await onCreateProject(payload);
          }
        }}
        onDetected={(updated) => onProjectDetected?.(updated)}
      />

      {/* Create / rename dialog */}
      {dialog &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ background: 'rgba(0,0,0,0.55)' }}
            {...dialogBackdrop}
          >
            <form
              onSubmit={submitDialog}
              onClick={(e) => e.stopPropagation()}
              className={`w-full rounded-2xl border p-5 space-y-4 text-xs shadow-2xl ${
                dialog.kind === 'project' ? 'max-w-[30rem]' : 'max-w-[22rem]'
              }`}
              style={{ background: 'var(--bg-popover)', borderColor: 'var(--border-strong)' }}
            >
              <div className="flex items-center justify-between">
                <div className="text-sm font-semibold">
                  {dialog.kind === 'project'
                    ? dialog.id
                      ? 'Project settings'
                      : 'New project'
                    : dialog.kind === 'space'
                      ? 'New Space'
                      : dialog.kind === 'team'
                        ? 'New team chat'
                        : 'New Direct Message'}
                </div>
                <button
                  type="button"
                  className="p-1 rounded hover:bg-[var(--bg-hover)]"
                  onClick={() => setDialog(null)}
                  aria-label="Close dialog"
                >
                  <X size={14} />
                </button>
              </div>

              {dialog.kind === 'direct' ? (
                <div className="block space-y-1">
                  <span style={{ color: 'var(--text-muted)' }}>User</span>
                  <Combobox
                    className="w-full"
                    searchable
                    searchPlaceholder="Search users…"
                    placeholder={dmUsers.length ? 'Select a workspace user…' : 'No users found'}
                    value={dialog.name}
                    options={dmUsers
                      .filter((u) => u.isActive && u.id !== currentUser?.id)
                      .map((u) => ({
                        value: u.username,
                        label: u.displayName || u.username,
                        sublabel: `@${u.username}`,
                        avatar: u.avatarUrl || undefined,
                        badge: u.isAdmin ? 'Admin' : undefined,
                      }))}
                    onChange={(v) => setDialog({ ...dialog, name: v, error: undefined })}
                    ariaLabel="Select user"
                  />
                </div>
              ) : (
                <label className="block space-y-1">
                  <span style={{ color: 'var(--text-muted)' }}>
                    {dialog.kind === 'project'
                      ? 'Project name'
                      : dialog.kind === 'space'
                        ? 'Room name'
                        : 'Team channel name'}
                  </span>
                  <input
                    autoFocus
                    className="w-full h-8 px-2.5 rounded-lg border outline-none"
                    style={{ background: 'var(--input-bg)', borderColor: 'var(--input-border)', color: 'var(--text)' }}
                    value={dialog.name}
                    onChange={(e) => setDialog({ ...dialog, name: e.target.value, error: undefined })}
                    placeholder={
                      dialog.kind === 'project'
                        ? 'e.g. ERP rollout'
                        : dialog.kind === 'space'
                          ? 'e.g. My notes'
                          : 'e.g. Finance squad'
                    }
                  />
                </label>
              )}

              {dialog.kind === 'project' && (() => {
                const folders = dialog.workspaceFolders ?? [];
                const activeDefault = dialog.workspaceKey || folders[0] || '';
                const baseName = pathBaseName;
                return (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium" style={{ color: 'var(--text-muted)' }}>
                        Workspace folders ({folders.length})
                      </span>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                        onClick={() => setProjectFolderPicker(true)}
                      >
                        <FolderPlus size={12} /> Add folder…
                      </button>
                    </div>

                    {folders.length === 0 ? (
                      <div
                        className="rounded-xl border border-dashed p-3.5 text-center space-y-1.5"
                        style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                      >
                        <div style={{ color: 'var(--text-muted)' }}>No folders added yet</div>
                        <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                          Choose a folder on this computer or a remote workspace.
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                        {folders.map((folderPath) => {
                          const isDefault = activeDefault === folderPath;
                          return (
                            <div
                              key={folderPath}
                              className="flex items-center gap-2 px-2.5 py-2 rounded-xl border"
                              style={{
                                borderColor: isDefault ? 'var(--accent)' : 'var(--border)',
                                background: isDefault ? 'var(--accent-soft)' : 'var(--bg)',
                              }}
                            >
                              <Folder
                                size={14}
                                className="shrink-0"
                                style={{ color: isDefault ? 'var(--accent)' : 'var(--text-muted)' }}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium" style={{ color: 'var(--text)' }}>
                                  {baseName(folderPath)}
                                </div>
                                <div className="truncate text-[10px] font-mono" style={{ color: 'var(--text-dim)' }}>
                                  {projectPath(folderPath, projectSources.machines)}
                                </div>
                              </div>
                              {isDefault ? (
                                <span
                                  className="px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0"
                                  style={{ background: 'var(--accent)', color: 'var(--accent-fg, #fff)' }}
                                >
                                  Default
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="px-2 py-0.5 rounded-md border text-[10px] hover:bg-[var(--bg-hover)] shrink-0"
                                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                                  onClick={() => setDialog({ ...dialog, workspaceKey: folderPath })}
                                >
                                  Set default
                                </button>
                              )}
                              <button
                                type="button"
                                className="p-1 rounded hover:bg-[var(--bg-hover)] shrink-0"
                                style={{ color: 'var(--text-muted)' }}
                                title="Remove folder"
                                onClick={() => {
                                  const next = folders.filter((x) => x !== folderPath);
                                  const nextDef = isDefault ? next[0] || '' : activeDefault;
                                  setDialog({
                                    ...dialog,
                                    workspaceFolders: next,
                                    workspaceKey: nextDef,
                                  });
                                }}
                              >
                                <X size={12} />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <p className="text-[10.5px] leading-4" style={{ color: 'var(--text-dim)' }}>
                      New chats start in the <strong>Default</strong> folder. Switch folders from the chat header.
                    </p>
                  </div>
                );
              })()}

              {dialog.error && (
                <div className="text-[11px]" style={{ color: 'var(--error)' }}>
                  {dialog.error}
                </div>
              )}

              <div className="flex justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  className="h-8 px-3 rounded-lg border hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border)' }}
                  onClick={() => setDialog(null)}
                  disabled={dialogBusy}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-8 px-3 rounded-lg font-medium disabled:opacity-50"
                  style={{ background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)' }}
                  disabled={dialogBusy}
                >
                  {dialogBusy
                    ? 'Saving…'
                    : dialog.kind === 'project'
                      ? dialog.id
                        ? 'Save'
                        : 'Create project'
                      : dialog.kind === 'space'
                        ? 'Create room'
                        : dialog.kind === 'team'
                          ? 'Create channel'
                          : 'Start chat'}
                </button>
              </div>
            </form>
          </div>,
          document.body,
        )}

      {projectFolderPicker && dialog?.kind === 'project' && (
        <ProjectFolderPicker sources={projectSources}
          initialPath={dialog.workspaceKey || null}
          onSelect={(path) => {
            const cur = dialog.workspaceFolders ?? [];
            const next = cur.includes(path) ? cur : [...cur, path];
            setDialog({
              ...dialog,
              workspaceFolders: next,
              workspaceKey: dialog.workspaceKey || path,
            });
            setProjectFolderPicker(false);
          }}
          onClose={() => setProjectFolderPicker(false)}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          variant="danger"
          title={
            confirmDelete.kind === 'thread'
              ? 'Delete conversation?'
              : confirmDelete.kind === 'project'
                ? 'Delete project?'
                : `Delete ${confirmDelete.room.name}?`
          }
          message={
            confirmDelete.kind === 'thread' ? (
              <>
                Are you sure you want to delete <span className="font-semibold text-[var(--text)]">{confirmDelete.title}</span>? This action cannot be undone.
              </>
            ) : confirmDelete.kind === 'project' ? (
              <>
                Are you sure you want to delete project <span className="font-semibold text-[var(--text)]">{confirmDelete.name}</span>? Chats inside will be ungrouped.
              </>
            ) : (
              <>
                Permanently delete <strong className="font-semibold text-[var(--text)]">{confirmDelete.room.name}</strong>? Its room chat, memberships and shared data will be removed. This cannot be undone.
              </>
            )
          }
          confirmText={confirmDelete.kind === 'room' ? 'Delete room' : 'Delete'}
          onNo={() => setConfirmDelete(null)}
          onYes={async () => {
            if (confirmDelete.kind === 'thread') {
              await onDeleteThread(confirmDelete.id);
            } else if (confirmDelete.kind === 'project') {
              await onDeleteProject(confirmDelete.id);
            } else {
              const room = confirmDelete.room;
              try {
                await call('delete', { via: room.via, room: room.id });
                window.dispatchEvent(new Event('vcore-rooms-changed'));
              } catch (e) {
                toast.error('Could not delete room', e instanceof Error ? e.message : String(e));
              }
            }
          }}
        />
      )}
    </>
  );
}
