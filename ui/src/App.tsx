import { findLastMatching, sortedCopy } from './lib/array-order';
import { useCommittedRef } from './lib/use-committed-ref';
import { useKeyedState } from './lib/use-keyed-state';
import { useRealtimeWork } from './lib/performance-mode';
import { badgeTimer } from './lib/performance-mode';
import { TeamMusic, MusicProvider } from './components/TeamMedia';
import { NewTeam } from './components/NewTeam';
import { NewDirectMessageModal } from './components/NewDirectMessageModal';
import { AutomationModal } from './components/AutomationsPanel';
import {notifyDesktop} from './components/NotificationSettings';
import {applyDesktopPrefEvent, hydrateDesktopPrefs} from './lib/desktop-prefs';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { io, Socket } from 'socket.io-client';
import {
  ArrowLeft, ArrowRight, BookMarked, BookOpen, Bot, ChartPie, Columns2, Copy, Folder, FolderKanban, HardDrive,
  GitBranch, Globe, Minimize, Minus, Moon, PanelLeft, PanelRight, Scan, Search, Square, Sun, Terminal, X,
} from 'lucide-react';
import { SubagentsPanel, extractSubagents } from './components/SubagentsPanel';
import { Combobox } from './components/ui/Combobox';
import { uploadFile } from './components/explorer-support';
import {
  AssistantDto, getApiBase, MaintenanceStatus, ManualPresenceStatus, MessageDto, ModeStatus, NoteDto, PlanDto, PresenceSnapshot, ProviderDto, ThinkingProfileDto,
  ProjectDto, RemoteWorkspaceDto, req, ShareGrantDto, SkillDto, ThreadContextInfo, ThreadDto, ThreadWorkspaceInfo, TodoDto, UserDto, vcoreApi,
} from './lib/api';
import { isTauriDesktop, profilesBridge, tauriBridge, windowControls, type ProfilesSnapshot } from './lib/tauri';
import { ManageProfilesModal, NewProfileModal, StartupProfilePicker } from './components/ProfilesManager';
import { ChatStage, LiveToolChip, type ActiveGoalState, type ChannelMentionTarget, type SideQuestionState } from './components/ChatStage';
import { type PendingQuestionPayload } from './components/QuestionCard';
import { AppLogoMenu } from './components/AppLogoMenu';
import { UpdateModal, type DesktopUpdateInfo, type DesktopUpdateProgress } from './components/UpdateModal';
import { SplashScreen } from './components/SplashScreen';
import { CommandPalette } from './components/CommandPalette';
import { ExplorerPanel } from './components/ExplorerPanel';
import { effortFor, modelKey, profileFor } from './lib/thinking';
import {
  clearLastThread,
  clearThreadPanel,
  ExecMode,
  KnowledgeTab,
  PermMode,
  readExecMode,
  readKnowledgeTab,
  readLastNonRoomStudioTab,
  readLastThread,
  readPermMode,
  readPreviewWidth,
  readRightExpanded,
  readRightOpen,
  readRoomLaunch,
  readRightTab,
  readRightWidth,
  readSelectedAssistant,
  readSettingsSection,
  readSidebarOpen,
  readSidebarWidth,
  readStudioTab,
  readThreadManualUnreadIds,
  readThreadPanel,
  readThreadReadAtMap,
  readViewMode,
  RightTab,
  StudioTab,
  ViewMode,
  writeExecMode,
  writeKnowledgeTab,
  writeLastThread,
  writePermMode,
  writePreviewWidth,
  writeRightExpanded,
  writeRightOpen,
  writeRightTab,
  writeRightWidth,
  writeRoomLaunch,
  writeSelectedAssistant,
  writeSettingsSection,
  writeSidebarOpen,
  writeSidebarWidth,
  writeTheme,
  writeThreadManualUnreadIds,
  writeThreadPanel,
  writeThreadReadAtMap,
  writeViewMode,
} from './lib/ui-state';
import { buildExplorerClipboardText } from './components/explorer-support';
import { matchAllMentionNames, sanitizeMentionName } from './lib/composer-intents';
import { matchesShortcut, readShortcuts } from './lib/shortcuts';

import { LoginOverlay } from './components/LoginOverlay';
import type {PreviewTarget} from './components/PreviewColumn';
import { SessionSidebar, type SidebarRoom } from './components/SessionSidebar';
import { ConfirmDialog } from './components/ConfirmDialog';
import { CollapsibleWidth } from './components/ui/CollapsibleWidth';
import { MobileSlideDrawer, ResponsiveRightPanel } from './components/ui/MobileSlideDrawer';
import { PANEL_SPRING_DURATION, Spring, prefersReducedMotion } from './lib/motion';
import { SessionContextPanel } from './components/SessionContextPanel';
import type { SettingsSection } from './components/SettingsView';
import {RoomButton,type Launch,type RoomActive,type RoomChatBridge,type RoomFeed} from './rooms/Entry'
import { useChannels, post, TeamsBoardModal } from './components/TeamsBoardModal';
import {
  TEAM_AGG_SLOT,
  TeamActivityBoard,
  TeamChannelHeader,
  TeamParallelView,
  type TeamViewMode,
  buildTeamMemberSlots,
  filterMessagesForSlot,
  useTeamChannelInfo,
} from './components/TeamWorkspaceViews';
import { TeamEditModal } from './components/TeamEditModal';

import { ChatHeader } from './components/ChatHeader';
import { ProjectSettingsModal } from './components/ProjectSettingsModal';
import { WorkspaceFootnote } from './components/WorkspaceFootnote';
import { LocalFileMenu } from './components/LocalFileMenu';
import { openFileOnComputer, revealFileOnComputer } from './lib/local-files';
import { toast } from './lib/toast';
import { PilotBar } from './pilot/PilotBar';
import { pilotWindows } from './lib/pilot-api';
import { useIsMobile, useMediaQuery } from './lib/use-viewport';
import { useMobileSwipe } from './lib/use-mobile-swipe';
import { useBackdropDismiss } from './lib/use-backdrop-dismiss';
import {
  applyPreferencesToDocument,
  updatePreferences,
  usePreferences,
} from './lib/preferences';

const TerminalPanel = lazy(() => import('./components/TerminalPanel').then(m=>({default:m.TerminalPanel})));
const GitPanel = lazy(() => import('./components/GitPanel').then(m=>({default:m.GitPanel})));
const PreviewColumn = lazy(() => import('./components/PreviewColumn').then(m=>({default:m.PreviewColumn})));
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })));
const AvatarStudio = lazy(() => import('./components/AvatarStudio').then((m) => ({ default: m.AvatarStudio })));
const ExtensionsHub = lazy(() => import('./components/ExtensionsHub').then((m) => ({ default: m.ExtensionsHub })));
const BrowserPanel = lazy(() => import('./components/BrowserPanel').then((m) => ({ default: m.BrowserPanel })));
const WorkspaceSearchPanel = lazy(() => import('./components/WorkspaceSearchPanel').then((m) => ({ default: m.WorkspaceSearchPanel })));
const KnowledgePanel = lazy(() => import('./components/KnowledgePanel').then((m) => ({ default: m.KnowledgePanel })));
const MemoryPanel = lazy(() => import('./components/MemoryPanel').then((m) => ({ default: m.MemoryPanel })));

function draftPermission(project: ProjectDto | null, fallback: PermMode, workspace = project?.defaultWorkspaceKey): PermMode {
  return project?.defaultPermissionMode ?? (workspace?.startsWith('remote:') ? 'ask' : fallback);
}

export function App() {
  const [appPrefs] = usePreferences();
  const lightSystemTheme = useMediaQuery('(prefers-color-scheme: light)');
  const theme = appPrefs.themeMode === 'dark' || appPrefs.themeMode === 'light'
    ? appPrefs.themeMode
    : lightSystemTheme ? 'light' : 'dark';
  const [modeStatus, setModeStatus] = useState<ModeStatus>({
    mode: 'local', port: 8788, bindAddr: '127.0.0.1:8788', hostInitialized: false, mdnsEnabled: true, lanAddresses: ['127.0.0.1'],
  });
  const [serverOnline, setServerOnline] = useState(false);
  // The room the user was standing in last is restored on start (viewMode
  // 'studio' + this launch re-enters it), so reopening the app lands back in
  // the room instead of the room list.
  const [roomLaunch, launchRoom] = useState<(Launch & { serial?: number }) | undefined>(() => {
    const stored = readRoomLaunch();
    return stored ? { ...stored, serial: 0 } : undefined;
  });
  function openRooms(launch: Launch) {
    if (!launch.create) {
      writeRoomLaunch({
        ...(launch.general ? { general: true } : {}),
        ...(launch.id ? { id: launch.id, name: launch.name, team: launch.team, via: launch.via } : {}),
        ...(launch.source ? { source: launch.source, name: launch.name, team: launch.team, via: launch.via } : {}),
      });
    }
    launchRoom(previous => ({ ...launch, serial: (previous?.serial ?? 0) + 1 }));
    navigateTo('studio', activeThreadId);
  }
  /** The room currently open inside Studio, so the sidebar can mark it (null =
   *  the room list, or Studio itself is not on screen). */
  const [activeRoom, setActiveRoom] = useState<RoomActive | null>(null);
  /** Joined, non-archived rooms shown in the collapsible sidebar Rooms section. */
  const [sidebarRooms, setSidebarRooms] = useState<SidebarRoom[]>([]);
  useEffect(() => {
    if (!serverOnline) return;
    let alive = true;
    const loadSidebarRooms = () => {
      void req<{
        rooms?: {
          id: string;
          name: string;
          kind: string;
          source?: string;
          via?: string;
          joined?: boolean;
          archived?: boolean;
          admin?: boolean;
          manage?: boolean;
          access?: string;
          audio?: boolean;
        }[];
      }>('/api/studio', {
        method: 'POST',
        body: JSON.stringify({ cmd: 'list', via: 'local' }),
      })
        .then((res) => {
          if (!alive) return;
          const joined: SidebarRoom[] = sortedCopy(
            (res.rooms ?? [])
              .filter((r) => r.joined && !r.archived)
              .map((r) => ({
                id: r.id,
                name: r.name,
                kind: r.kind,
                source: r.source,
                via: r.via || 'local',
                admin: Boolean(r.admin),
                manage: Boolean(r.manage),
                access: r.access || 'INVITE_ONLY',
                audio: Boolean(r.audio),
                archived: Boolean(r.archived),
              })),
            (a, b) =>
              a.kind === 'GENERAL'
                ? -1
                : b.kind === 'GENERAL'
                  ? 1
                  : a.name.localeCompare(b.name),
          );
          setSidebarRooms(joined);
        })
        .catch(() => {});
    };
    loadSidebarRooms();
    const stopBadge = badgeTimer(loadSidebarRooms, 15000);
    const onChanged = () => loadSidebarRooms();
    window.addEventListener('vcore-rooms-changed', onChanged);
    return () => {
      alive = false;
      stopBadge();
      window.removeEventListener('vcore-rooms-changed', onChanged);
    };
  }, [serverOnline]);
  const [assistants, setAssistants] = useState<AssistantDto[]>([]);
  const [threads, setThreads] = useState<ThreadDto[]>([]);
  const startFreshRef = useRef<((opts?: { projectId?: string | null; assistantCode?: string | null }) => void) | null>(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const threadRef = useCommittedRef(activeThreadId);
  const historyWindows = useRef(new Map<string, number>());
  const [olderThread, setOlderThread] = useState<string | null>(null);
  const listChatMessages = useCallback(async (id: string, preview?: (rows: MessageDto[]) => void) => {
    const size = historyWindows.current.get(id) ?? 100;
    let older = false;
    const rows = await vcoreApi.listMessages(id, preview, size || undefined, value => { older = value; });
    if (older) {
      const loaded = new Set(rows.map(row => row.id));
      // A quote can be outside the requested window.
      if (rows.some(row => row.replyToId && !loaded.has(row.replyToId))) {
        historyWindows.current.set(id, 0);
        const all = await vcoreApi.listMessages(id);
        if (threadRef.current === id) setOlderThread(null);
        return all;
      }
    }
    if (threadRef.current === id) setOlderThread(older ? id : null);
    return rows;
  }, [threadRef]);

  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [liveTools, setLiveTools] = useState<Record<string, LiveToolChip[]>>({});
  const [liveFocusByThread, setLiveFocusByThread] = useState<Record<string, string>>({});
  /** Stable empty tool map for the room "chat to everyone" feed (no thread). */
  const NO_LIVE_TOOLS = useMemo<Record<string, LiveToolChip[]>>(() => ({}), []);
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [skills, setSkills] = useState<SkillDto[]>([]);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [pendingProjectId, setPendingProjectId] = useState<string | null>(null);
  const [pendingWorkspaceKey, setPendingWorkspaceKey] = useState<string | null>(null);
  const [threadWorkspace, setThreadWorkspace] = useState<ThreadWorkspaceInfo | null>(null);
  const [selectedProviderId, setSelectedProviderId] = useState<string>(() => localStorage.getItem('vcore.providerId') || '');
  const [profiles, setProfiles] = useState<ThinkingProfileDto[]>([]);
  const [efforts, setEfforts] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem('vcore.efforts');
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, string>)
        : {};
    } catch {
      return {};
    }
  });
  const [users, setUsers] = useState<UserDto[]>([]);
  const [remoteWorkspaces, setRemoteWorkspaces] = useState<RemoteWorkspaceDto[]>([]);
  const [maintStatus, setMaintStatus] = useState<MaintenanceStatus | null>(null);
  const [shares, setShares] = useState<ShareGrantDto[]>([]);
  const [previews, setPreviews] = useState<Record<string, PreviewTarget>>({});
  const [previewThreadOverride, setPreviewThreadOverride] = useState<string | null>(null);
  const previewThreadId = previewThreadOverride || activeThreadId;
  function setPreviewTarget(target: PreviewTarget, threadIdOverride?: string | null) {
    const tid = threadIdOverride || previewThreadOverride || activeThreadId;
    if (tid) setPreviews((prev) => ({ ...prev, [tid]: target }));
  }
  const [newTeam,showNewTeam]=useState(false)
  const [dmCreateOpen, setDmCreateOpen] = useState(false);
  const [embeddedPilotOpen, setEmbeddedPilotOpen] = useState(false);
  function handleOpenPilot() {
    if (pilotWindows.isNativeAvailable()) {
      void pilotWindows.openBar();
    } else {
      setEmbeddedPilotOpen((prev) => !prev);
    }
  }
  const [profilesSnapshot, setProfilesSnapshot] = useState<ProfilesSnapshot | null>(null);
  const [newProfileOpen, setNewProfileOpen] = useState(false);
  const [manageProfilesOpen, setManageProfilesOpen] = useState(false);
  const [startupPickerOpen, setStartupPickerOpen] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<DesktopUpdateInfo | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<DesktopUpdateProgress | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const handleCheckForUpdates = useCallback(async (opts?: { silent?: boolean; openModal?: boolean }) => {
    if (!isTauriDesktop()) {
      if (opts?.openModal) {
        setUpdateError('Desktop auto-updater is only available in the native app.');
        setUpdateModalOpen(true);
      }
      return;
    }
    if (opts?.openModal) {
      setUpdateModalOpen(true);
    }
    setUpdateChecking(true);
    setUpdateError(null);
    try {
      const info = await tauriBridge.checkForUpdates();
      if (info) {
        setUpdateInfo(info);
      }
    } catch (err) {
      if (!opts?.silent) {
        setUpdateError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setUpdateChecking(false);
    }
  }, []);

  const handleInstallUpdate = useCallback(async () => {
    if (!isTauriDesktop() || updateInstalling) return;
    setUpdateInstalling(true);
    setUpdateError(null);
    setUpdateProgress({
      stage: 'downloading',
      downloadedBytes: 0,
      totalBytes: updateInfo?.asset?.size ?? null,
      percent: 0,
      message: 'Starting update download...',
    });
    const poll = window.setInterval(() => {
      tauriBridge.getUpdateProgress().then((p) => { if (p) setUpdateProgress(p); }).catch(() => {});
    }, 300);
    try {
      await tauriBridge.installUpdate();
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : String(err));
      setUpdateInstalling(false);
    } finally {
      window.clearInterval(poll);
    }
  }, [updateInstalling, updateInfo?.asset?.size]);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    // Silent async auto-check on startup (3s delay so boot stays snappy) + every 6 hours.
    const initialTimer = window.setTimeout(() => {
      void handleCheckForUpdates({ silent: true });
    }, 3_000);
    const periodicTimer = window.setInterval(() => {
      void handleCheckForUpdates({ silent: true });
    }, 6 * 60 * 60 * 1000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(periodicTimer);
    };
  }, [handleCheckForUpdates]);
  useEffect(() => {
    if (!isTauriDesktop()) return;
    void profilesBridge
      .list()
      .then((snap) => {
        if (!snap) return;
        setProfilesSnapshot(snap);
        if (snap.shouldPromptOnStartup) setStartupPickerOpen(true);
      })
      .catch(() => undefined);
  }, []);
  const currentProfile = useMemo(
    () => profilesSnapshot?.profiles.find((p) => p.isCurrent) ?? null,
    [profilesSnapshot],
  );
  const [scheduleModalThreadId, setScheduleModalThreadId] = useState<string | null>(null);
  const [scheduledThreadIds, setScheduledThreadIds] = useState<Set<string>>(() => new Set());
  const refreshScheduledThreads = useCallback(async () => {
    try {
      const list = await vcoreApi.listAutomations();
      const ids = new Set<string>();
      for (const a of list) {
        if (a.status !== 'active') continue;
        const act = a.action as Record<string, unknown> | undefined;
        if (act?.type === 'prompt' && typeof act.threadId === 'string' && act.threadId.trim()) {
          ids.add(act.threadId.trim());
        }
      }
      setScheduledThreadIds(ids);
    } catch {
      // non-fatal
    }
  }, []);
  useEffect(() => {
    if (!serverOnline) return;
    const initTimer = window.setTimeout(() => { void refreshScheduledThreads(); }, 0);
    const onChanged = () => { void refreshScheduledThreads(); };
    window.addEventListener('vcore-automations-changed', onChanged);
    return () => {
      window.clearTimeout(initTimer);
      window.removeEventListener('vcore-automations-changed', onChanged);
    };
  }, [serverOnline, refreshScheduledThreads]);
  const [teamsOpen, setTeamsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<'all' | 'conversations'>('all');
  const [settingsFocusSearchNonce, setSettingsFocusSearchNonce] = useState(0);
  const [studioTabReq, setStudioTabReq] = useState<{ tab: StudioTab; nonce: number } | null>(null);
  const [authUser, setAuthUser] = useState<UserDto | null>(null);
  const profile=authUser||users[0];
  /** Discord-style presence of the signed-in user (sidebar status dot + message). */
  const [myPresence, setMyPresence] = useState<PresenceSnapshot | null>(null);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    () => readSettingsSection() as SettingsSection,
  );
  useEffect(() => {
    writeSettingsSection(settingsSection);
  }, [settingsSection]);
  const [threadContext, setThreadContext] = useState<ThreadContextInfo | null>(null);
  type QueueItem = {
    text: string;
    model: { assistantCode: string; providerId?: string; thinkingLevel?: string };
  };
  const activeKey = activeThreadId ?? '__new__';
  const [commandQueueByThread, setCommandQueueByThread] = useState<Record<string, QueueItem[]>>({});
  const commandQueue = useMemo(() => commandQueueByThread[activeKey] ?? [], [commandQueueByThread, activeKey]);
  const setCommandQueue = (upd: QueueItem[] | ((prev: QueueItem[]) => QueueItem[])) => {
    setCommandQueueByThread((prev) => {
      const cur = prev[activeKey] ?? [];
      const next = typeof upd === 'function' ? upd(cur) : upd;
      return { ...prev, [activeKey]: next };
    });
  };
  const [replyTarget, setReplyTarget] = useKeyedState<MessageDto | null>(activeKey, null);
  const [redoItem, setRedoItem] = useState<{ threadId: string; text: string } | null>(null);
  const [gitChangeCount, setGitChangeCount] = useKeyedState<number>(activeThreadId && serverOnline ? activeThreadId : null, 0);
  const [bgRunningCount, setBgRunningCount] = useKeyedState<number>(activeThreadId && serverOnline ? activeThreadId : null, 0);
  const [selectedSubagentId, setSelectedSubagentId] = useState<string | null>(null);
  const [scrollToBottomSignal, setScrollToBottomSignal] = useState(0);
  const [focusComposerSignal, setFocusComposerSignal] = useState(0);
  const [pendingQuestionByThread, setPendingQuestionByThread] = useState<
    Record<string, PendingQuestionPayload | null>
  >({});
  const pendingQuestion = pendingQuestionByThread[activeKey] ?? null;
  const setPendingQuestion = (val: PendingQuestionPayload | null) => {
    setPendingQuestionByThread((prev) => ({ ...prev, [activeKey]: val }));
  };
  const [isStreaming, setIsStreaming] = useKeyedState(activeThreadId, false);
  const [runningTeamSlotByThread, setRunningTeamSlotByThread] = useState<Record<string, string | null>>({});
  const [streamingThreads, setStreamingThreads] = useState<Record<string, boolean>>({});
  const streamingThreadsRef = useCommittedRef(streamingThreads);
  useRealtimeWork(Object.values(streamingThreads).some(Boolean));
  const [waitingThreads, setWaitingThreads] = useState<Record<string, boolean>>({});
  /** Busy state of the thread on screen - never leak another thread's run. */
  const activeStreaming = activeThreadId ? Boolean(streamingThreads[activeThreadId]) : isStreaming;
  const runningSubagentCount = useMemo(
    () => extractSubagents(messages, liveTools, activeStreaming).filter((s) => s.status === 'running').length,
    [messages, liveTools, activeStreaming],
  );

  // Knowledge state
  const [knowledgeTab] = useState<KnowledgeTab>(() => readKnowledgeTab());
  const [, setNotes] = useState<NoteDto[]>([]);
  const [todos, setTodos] = useState<TodoDto[]>([]);
  // Card dismiss is stored PER THREAD as the exact todo-list signature the
  // user dismissed (id + text + completed + note). The chat card stays hidden
  // until the agent changes that list (add/edit/reopen/finish/delete), which
  // changes the signature and re-shows the card. Persisted in localStorage as
  // Record<threadId, signature> so it survives reloads too.
  const [dismissedTodoSigs, setDismissedTodoSigs] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem('vcore.todoDismissedSigs');
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });
  const todoSignature = useCallback(
    (list: TodoDto[]) =>
      list.map((t) => `${t.id}|${t.completed ? 1 : 0}|${t.text}|${t.note ?? ''}`).join('\n'),
    [],
  );
  const todosDismissed =
    !!activeThreadId &&
    dismissedTodoSigs[activeThreadId] !== undefined &&
    dismissedTodoSigs[activeThreadId] === todoSignature(todos);
  const [, setPlans] = useState<PlanDto[]>([]);

  const [selectedAssistant, setSelectedAssistant] = useState<string>(() => readSelectedAssistant());
  const [execMode, setExecMode] = useState<ExecMode>(() => readExecMode());
  const [permMode, setPermMode] = useState<PermMode>(() => readPermMode());
  const [viewMode, setViewMode] = useState<ViewMode>(() => readViewMode());

  // Per-thread read state (sidebar unread dot + Mark as read/unread).
  const [threadReadAt, setThreadReadAt] = useState<Record<string, string>>(() => readThreadReadAtMap());
  const [manualUnreadIds, setManualUnreadIds] = useState<Set<string>>(() => new Set(readThreadManualUnreadIds()));
  const threadsRef = useCommittedRef<ThreadDto[]>(threads);
  const manualUnreadRef = useCommittedRef<Set<string>>(manualUnreadIds);
  const readBaselineRef = useRef(false);
  const [attentionNonce, setAttentionNonce] = useState(0);

  useEffect(() => {
    if (threads.length === 0 || readBaselineRef.current) return;
    readBaselineRef.current = true;
    setThreadReadAt((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const t of threads) {
        if (t.id in next) continue;
        const raw = t.lastMessageAt || t.createdAt || '';
        const ms = Date.parse(raw);
        next[t.id] = Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString();
        changed = true;
      }
      if (!changed) return prev;
      writeThreadReadAtMap(next);
      return next;
    });
  }, [threads]);

  const markThreadRead = useCallback((id: string, clearManual = true) => {
    const t = threadsRef.current.find((x) => x.id === id);
    const targetRaw = t?.lastMessageAt || t?.createdAt || new Date().toISOString();
    const targetMs = Date.parse(targetRaw);
    const target = Number.isFinite(targetMs) ? new Date(targetMs).toISOString() : new Date().toISOString();
    setThreadReadAt((prev) => {
      const prevMs = prev[id] ? Date.parse(prev[id]) : NaN;
      if (Number.isFinite(prevMs) && prevMs >= Date.parse(target)) return prev;
      const next = { ...prev, [id]: target };
      writeThreadReadAtMap(next);
      return next;
    });
    if (clearManual) {
      setManualUnreadIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        writeThreadManualUnreadIds([...next]);
        return next;
      });
    }
  }, [threadsRef]);

  const markThreadUnread = useCallback((id: string) => {
    setManualUnreadIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      writeThreadManualUnreadIds([...next]);
      return next;
    });
  }, []);

  const unreadThreadIds = useMemo(() => {
    const ids = new Set<string>();
    // The thread the user is looking at, in a focused window, is never
    // "unread": it gets read on the very next tick anyway, so reporting it
    // for even one render makes the blue dot flash in and out (it appeared
    // between last_message_at bumping and the markThreadRead effect running).
    const focusedOnApp =
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      document.hasFocus();
    const viewing = focusedOnApp && viewMode === 'chat' ? activeThreadId : null;
    for (const t of threads) {
      if (manualUnreadIds.has(t.id)) {
        ids.add(t.id);
        continue;
      }
      if (t.id === viewing) continue;
      if (!t.lastMessageAt) continue;
      const lastMs = Date.parse(t.lastMessageAt);
      if (!Number.isFinite(lastMs)) continue;
      const readAt = threadReadAt[t.id];
      if (!readAt) {
        if (Object.keys(threadReadAt).length > 0) ids.add(t.id);
        continue;
      }
      const readMs = Date.parse(readAt);
      if (!Number.isFinite(readMs) || lastMs > readMs) ids.add(t.id);
    }
    return ids;
  }, [threads, threadReadAt, manualUnreadIds, activeThreadId, viewMode]);

  useEffect(() => {
    if (!activeThreadId || viewMode !== 'chat') return;
    if (typeof document === 'undefined' || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    markThreadRead(activeThreadId, true);
  }, [activeThreadId, viewMode, markThreadRead]);

  const activeThreadLastMessageAt = activeThreadId
    ? threads.find((t) => t.id === activeThreadId)?.lastMessageAt ?? null
    : null;

  // Incoming messages in the open, visible thread count as read unless the
  // user explicitly marked that thread unread.
  useEffect(() => {
    if (!activeThreadId || viewMode !== 'chat' || !activeThreadLastMessageAt) return;
    if (typeof document === 'undefined' || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    if (manualUnreadRef.current.has(activeThreadId)) return;
    markThreadRead(activeThreadId, false);
  }, [manualUnreadRef, activeThreadId, viewMode, activeThreadLastMessageAt, attentionNonce, markThreadRead]);

  useEffect(() => {
    const bump = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible' || !document.hasFocus()) return;
      setAttentionNonce((n) => n + 1);
    };
    window.addEventListener('focus', bump);
    document.addEventListener('visibilitychange', bump);
    return () => {
      window.removeEventListener('focus', bump);
      document.removeEventListener('visibilitychange', bump);
    };
  }, []);

  useEffect(() => {
    if (!serverOnline) return;
    let live = true;
    const loadSkills = () => {
      void vcoreApi.listSkills(true).then((rows) => { if (live) setSkills(rows); }).catch(() => {});
    };
    loadSkills();
    const onSkills = () => loadSkills();
    window.addEventListener('vcore-skills-changed', onSkills);
    return () => {
      live = false;
      window.removeEventListener('vcore-skills-changed', onSkills);
    };
  }, [serverOnline, viewMode]);
  /** The General room is the one sidebar entry a room can be marked on. */
  const generalRoomActive = viewMode === 'studio' && activeRoom?.kind === 'GENERAL';
  const isMobile = useIsMobile();
  const [rightTab, setRightTab] = useState<RightTab>(() => readRightTab());
  const [browserLane, setBrowserLane] = useState<'native' | 'agent'>('native');
  const [browserOpenReq, setBrowserOpenReq] = useState<{ url: string; nonce: number } | null>(null);
  const [rightOpen, setRightOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 240 && window.innerWidth < 768 ? false : readRightOpen(),
  );
  const [rightExpanded, setRightExpanded] = useState<boolean>(() => readRightExpanded());
  useEffect(() => {
    const onInspect = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string }>).detail;
      setSelectedSubagentId(detail?.id ?? null);
      setRightTab('subagents');
      setRightOpen(true);
      setRightExpanded(false);
    };
    window.addEventListener('vcore:inspect-subagent', onInspect);
    return () => window.removeEventListener('vcore:inspect-subagent', onInspect);
  }, []);
  const [revealRequest, setRevealRequest] = useKeyedState<{ path: string; nonce: number } | null>(activeThreadId, null);
  const [localFileMenu, setLocalFileMenu] = useKeyedState<{ x: number; y: number; path: string } | null>(activeThreadId, null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 240 && window.innerWidth < 768 ? false : readSidebarOpen(),
  );
  const closeMobileSidebar = useCallback(() => setSidebarOpen(false), []);
  const mobileSidebarBackdrop = useBackdropDismiss(closeMobileSidebar);

  // When crossing into a mobile viewport, collapse inline side panels so content stays full-width.
  // Ignore minimized / hidden desktop windows (Windows WebView2 shrinks innerWidth on minimize).
  const [prevIsMobile, setPrevIsMobile] = useState(isMobile);
  if (prevIsMobile !== isMobile) {
    setPrevIsMobile(isMobile);
    if (
      isMobile &&
      !(typeof document !== 'undefined' && document.hidden) &&
      !(typeof window !== 'undefined' && window.innerWidth < 240)
    ) {
      setSidebarOpen(false);
      setRightOpen(false);
    }
  }

  useEffect(() => {
    if (!isMobile || !sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isMobile, sidebarOpen]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewRefresh, setPreviewRefresh] = useState<Record<string,number>>({});
  const [openEditorPathsByThread, setOpenEditorPathsByThread] = useState<Record<string, string[]>>({});

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => readSidebarWidth());
  const [rightWidth, setRightWidth] = useState<number>(() => readRightWidth());
  const [previewWidth, setPreviewWidth] = useState<number>(() => readPreviewWidth());
  const pendingTerminal = useRef<{thread:string|null; count:number}>({thread:null,count:0});
  const [terminalRequest,requestTerminal] = useState(0);
  const [terminalFocus,setTerminalFocus]=useState<{threadId:string;id:string}|null>(null);
  useEffect(()=>{
    const show=(ev:Event)=>{
      const id=(ev as CustomEvent<string>).detail;
      if(!activeThreadId || !id)return;
      setTerminalFocus({threadId:activeThreadId,id});
      setRightTab('terminal');setRightOpen(true);
    };
    window.addEventListener('vcore:terminal',show);
    return ()=>window.removeEventListener('vcore:terminal',show);
  },[activeThreadId]);
  const [composerText, setComposerText] = useState('');
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  // Reset thread-local selections before the next thread can render them.
  const [selectionThread, setSelectionThread] = useState(activeThreadId);
  if (selectionThread !== activeThreadId) {
    setSelectionThread(activeThreadId);
    setWorkspaceFiles([]);
    setSelectedSubagentId(null);
    setPreviewThreadOverride(null);
  }
  const [statusErrorByThread, setStatusErrorByThread] = useState<Record<string, string | null>>({});
  const [clearConfirm, setClearConfirm] = useState<{
    title: string;
    message: string;
    run: () => Promise<void> | void;
  } | null>(null);
  const [sideQuestionByThread, setSideQuestionByThread] = useState<Record<string, SideQuestionState | null>>({});
  const activeSideQuestion = sideQuestionByThread[activeThreadId || '_global'] ?? null;
  const statusError = statusErrorByThread[activeKey] ?? null;
  const setStatusError = (val: string | null) => {
    setStatusErrorByThread((prev) => ({ ...prev, [activeKey]: val }));
  };
  const [isMaximized, setIsMaximized] = useState(true);
  const [navHistory, setNavHistory] = useState<Array<{ viewMode: ViewMode; threadId: string | null }>>([
    { viewMode: readViewMode(), threadId: null },
  ]);
  const [navIndex, setNavIndex] = useState(0);
  const inTauri = isTauriDesktop();
  const draggingRef = useRef<{ target: 'sidebar' | 'preview' | 'right'; startX: number; startW: number } | null>(null);
  // Maximize / restore right-panel motion (one spring drives layout + inner fill).
  const mainRef = useRef<HTMLElement | null>(null);
  const rightPanelWrapRef = useRef<HTMLDivElement | null>(null);
  const rightPanelInnerRef = useRef<HTMLDivElement | null>(null);
  const maxSpringRef = useRef<Spring | null>(null);
  const maxRafRef = useRef<number | null>(null);
  const maxValueRef = useRef(0);
  const maxInitRef = useRef(false);
  const rightWidthForMaxRef = useCommittedRef(rightWidth);
  const sidebarOpenRef = useCommittedRef(sidebarOpen);
  const sidebarWidthRef = useCommittedRef(sidebarWidth);
  const socketRef = useRef<Socket | null>(null);
  const joinedThreadRef = useRef<string | null>(null);
  const joinedWaitersRef = useRef<Map<string, Array<() => void>>>(new Map());
  const waitForThreadSocket = useCallback((tid: string, timeoutMs = 1200): Promise<void> => {
    if (joinedThreadRef.current === tid && socketRef.current?.connected) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(done, timeoutMs);
      const list = joinedWaitersRef.current.get(tid) ?? [];
      list.push(done);
      joinedWaitersRef.current.set(tid, list);
    });
  }, []);
  const mergeFetchedMessages = useCallback(
    (prev: MessageDto[], fetched: MessageDto[], tid: string, fetchStartedAtMs?: number): MessageDto[] => {
      const sameThreadPrev = prev.filter((m) => m.threadId === tid || (m.threadId === '__pending__' && m.id.startsWith('u-')));
      if (sameThreadPrev.length === 0) return fetched;
      // A stale empty fetch fired right as a brand-new thread was created must
      // never wipe out optimistic or socket-delivered messages already on screen.
      if (fetched.length === 0) return sameThreadPrev;
      const prevById = new Map(sameThreadPrev.map((m) => [m.id, m]));
      const fetchedIds = new Set(fetched.map((m) => m.id));
      const merged = fetched.map((row) => {
        const live = prevById.get(row.id);
        if (!live || row.status !== 'streaming') return row;
        const liveThinking = typeof live.metadataJson?.thinking === 'string' ? live.metadataJson.thinking : '';
        const rowThinking = typeof row.metadataJson?.thinking === 'string' ? row.metadataJson.thinking : '';
        const mergedMeta = {
          ...live.metadataJson,
          ...row.metadataJson,
          ...(liveThinking.length > rowThinking.length ? { thinking: liveThinking } : {}),
          ...(live.metadataJson?.stepStartedAt && !row.metadataJson?.stepStartedAt
            ? { stepStartedAt: live.metadataJson.stepStartedAt }
            : {}),
        };
        return {
          ...row,
          content: (live.content?.length ?? 0) > (row.content?.length ?? 0) ? live.content : row.content,
          metadataJson: Object.keys(mergedMeta).length > 0 ? mergedMeta : row.metadataJson,
        };
      });
      let addedFromPrev = false;
      for (const m of sameThreadPrev) {
        if (fetchedIds.has(m.id)) continue;
        if (m.id.startsWith('u-')) {
          const tempMs = m.createdAt ? Date.parse(m.createdAt) : Number.NaN;
          const alreadyPersisted = fetched.some((f) => {
            if (f.senderType !== 'user' || f.content !== m.content) return false;
            if (!Number.isFinite(tempMs)) return true;
            const fetchedMs = f.createdAt ? Date.parse(f.createdAt) : Number.NaN;
            return !Number.isFinite(fetchedMs) || fetchedMs >= tempMs - 5000;
          });
          if (!alreadyPersisted) {
            merged.push(m);
            addedFromPrev = true;
          }
        } else if (m.status === 'streaming') {
          merged.push(m);
          addedFromPrev = true;
        } else if (
          fetchStartedAtMs != null &&
          m.createdAt &&
          Date.parse(m.createdAt) >= fetchStartedAtMs - 5000
        ) {
          // Real persisted message delivered over Socket.IO while this fetch was in flight.
          merged.push(m);
          addedFromPrev = true;
        }
      }
      if (addedFromPrev) {
        merged.sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''));
      }
      return merged;
    },
    [],
  );
  const panelPersistThreadRef = useRef<string | null>(null);
  const initialThreadRestoredRef = useRef(false);

  useEffect(() => {
    applyPreferencesToDocument(appPrefs);
  }, [appPrefs]);

  const defaultModeKey = !activeThreadId && !pendingProjectId ? `${appPrefs.defaultExecMode}|${appPrefs.defaultPermMode}` : null;
  const [prevDefaultModeKey, setPrevDefaultModeKey] = useState(defaultModeKey);
  if (prevDefaultModeKey !== defaultModeKey) {
    setPrevDefaultModeKey(defaultModeKey);
    if (defaultModeKey) {
      setExecMode(appPrefs.defaultExecMode);
      setPermMode(appPrefs.defaultPermMode);
    }
  }

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : '');
    writeTheme(theme);
  }, [theme]);

  useEffect(() => { writeViewMode(viewMode); }, [viewMode]);
  useEffect(() => { writeSidebarOpen(sidebarOpen); }, [sidebarOpen]);
  useEffect(() => { writeSidebarWidth(sidebarWidth); }, [sidebarWidth]);
  useEffect(() => { writeRightOpen(rightOpen); }, [rightOpen]);
  useEffect(() => { writeRightExpanded(rightExpanded); }, [rightExpanded]);
  useEffect(() => { writeRightWidth(rightWidth); }, [rightWidth]);
  useEffect(() => { writePreviewWidth(previewWidth); }, [previewWidth]);
  useEffect(() => { writeRightTab(rightTab); }, [rightTab]);
  useEffect(() => { writeKnowledgeTab(knowledgeTab); }, [knowledgeTab]);
  useEffect(() => { writeSelectedAssistant(selectedAssistant); }, [selectedAssistant]);
  useEffect(() => { writeExecMode(execMode); }, [execMode]);
  useEffect(() => { writePermMode(permMode); }, [permMode]);

  // Persist last opened thread (cleared only on explicit New Chat or delete).
  useEffect(() => {
    if (!initialThreadRestoredRef.current) return;
    if (activeThreadId && activeThreadId !== 'local-preview') {
      writeLastThread(activeThreadId);
    }
  }, [activeThreadId]);

  // Restore per-thread right panel (Explorer / Git / Browser / Terminal / Context / Knowledge)
  // before persisting changes, mirroring DPCORE's `cowork:panel-rail:active-thread:<id>`.
  // Skipped when the user enabled "Keep right panel state across chats" in Preferences.
  const panelRestoreKey = `${activeThreadId ?? ''}|${appPrefs.sharedRightPanel ? 1 : 0}`;
  const [prevPanelRestoreKey, setPrevPanelRestoreKey] = useState(panelRestoreKey);
  if (prevPanelRestoreKey !== panelRestoreKey) {
    setPrevPanelRestoreKey(panelRestoreKey);
    if (activeThreadId && !appPrefs.sharedRightPanel) {
      const remembered = readThreadPanel(activeThreadId);
      if (remembered) {
        setRightTab(remembered.tab);
        setRightOpen(remembered.open);
      }
    }
  }
  useEffect(() => {
    panelPersistThreadRef.current = activeThreadId ?? null;
  }, [activeThreadId, appPrefs.sharedRightPanel]);

  useEffect(() => {
    if (!activeThreadId || panelPersistThreadRef.current !== activeThreadId) return;
    writeThreadPanel(activeThreadId, { tab: rightTab, open: rightOpen });
  }, [activeThreadId, rightTab, rightOpen]);

  useEffect(() => {
    if (!inTauri) return;
    const syncMax = () => {
      windowControls.isMaximized().then((v) => {
        if (typeof v === 'boolean') setIsMaximized(v);
      }).catch(() => undefined);
    };
    syncMax();
    window.addEventListener('resize', syncMax);
    return () => window.removeEventListener('resize', syncMax);
  }, [inTauri]);

  // Global customizable shortcuts (managed in Settings -> Keyboard Shortcuts)
  const navHistoryActionsRef = useRef<{ back: () => void; forward: () => void }>({
    back: () => {},
    forward: () => {},
  });
  const globalShortcutActionsRef = useRef<{
    openAutomations: () => void;
    selectAdjacentThread: (delta: -1 | 1) => void;
    cycleRightTab: (delta: -1 | 1) => void;
    pinActiveThread: () => void;
    archiveActiveThread: () => void;
    toggleMaximizeSidePanel: () => void;
    toggleOverviewPanel: () => void;
    toggleTerminal: () => void;
    newTerminalTab: () => void;
  }>({
    openAutomations: () => {},
    selectAdjacentThread: () => {},
    cycleRightTab: () => {},
    pinActiveThread: () => {},
    archiveActiveThread: () => {},
    toggleMaximizeSidePanel: () => {},
    toggleOverviewPanel: () => {},
    toggleTerminal: () => {},
    newTerminalTab: () => {},
  });
  useEffect(() => {
    const applyDocZoom = (delta: number | 'reset') => {
      const html = document.documentElement;
      const cur = parseFloat(html.dataset.zoom || '1') || 1;
      const next = delta === 'reset' ? 1 : Math.max(0.75, Math.min(1.5, Number((cur + delta).toFixed(2))));
      html.dataset.zoom = String(next);
      (html.style as unknown as Record<string, string>).zoom = String(next);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const map = readShortcuts();
      if (matchesShortcut(e, map.openConversationPicker)) {
        e.preventDefault();
        setPaletteMode('conversations');
        setPaletteOpen((v) => !v);
      } else if (matchesShortcut(e, map.commandPalette)) {
        e.preventDefault();
        setPaletteMode('all');
        setPaletteOpen((v) => !v);
      } else if (matchesShortcut(e, map.openFileSearch) || matchesShortcut(e, map.searchWorkspace)) {
        e.preventDefault();
        setRightOpen(true);
        setRightTab('search');
        setRightExpanded(false);
      } else if (matchesShortcut(e, map.newConversation)) {
        e.preventDefault();
        startFreshRef.current?.();
      } else if (matchesShortcut(e, map.openKeyboardShortcuts)) {
        e.preventDefault();
        setSettingsSection('shortcuts');
        setViewMode('settings');
      } else if (matchesShortcut(e, map.searchSettings)) {
        e.preventDefault();
        setViewMode('settings');
        setSettingsFocusSearchNonce((n) => n + 1);
      } else if (matchesShortcut(e, map.openSettings)) {
        e.preventDefault();
        setViewMode((v) => (v === 'settings' ? 'chat' : 'settings'));
      } else if (matchesShortcut(e, map.openAutomations)) {
        e.preventDefault();
        globalShortcutActionsRef.current.openAutomations();
      } else if (matchesShortcut(e, map.selectPrevConversation)) {
        e.preventDefault();
        globalShortcutActionsRef.current.selectAdjacentThread(-1);
      } else if (matchesShortcut(e, map.selectNextConversation)) {
        e.preventDefault();
        globalShortcutActionsRef.current.selectAdjacentThread(1);
      } else if (matchesShortcut(e, map.prevSidePanelTab)) {
        e.preventDefault();
        globalShortcutActionsRef.current.cycleRightTab(-1);
      } else if (matchesShortcut(e, map.nextSidePanelTab)) {
        e.preventDefault();
        globalShortcutActionsRef.current.cycleRightTab(1);
      } else if (matchesShortcut(e, map.pinConversation)) {
        e.preventDefault();
        globalShortcutActionsRef.current.pinActiveThread();
      } else if (matchesShortcut(e, map.archiveConversation)) {
        e.preventDefault();
        globalShortcutActionsRef.current.archiveActiveThread();
      } else if (matchesShortcut(e, map.toggleSidebar)) {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (matchesShortcut(e, map.toggleRightPanel)) {
        e.preventDefault();
        setRightOpen((v) => !v);
      } else if (matchesShortcut(e, map.toggleMaximizeSidePanel)) {
        e.preventDefault();
        globalShortcutActionsRef.current.toggleMaximizeSidePanel();
      } else if (matchesShortcut(e, map.toggleOverviewPanel)) {
        e.preventDefault();
        globalShortcutActionsRef.current.toggleOverviewPanel();
      } else if (matchesShortcut(e, map.toggleTerminal)) {
        e.preventDefault();
        globalShortcutActionsRef.current.toggleTerminal();
      } else if (matchesShortcut(e, map.newTerminalTab)) {
        e.preventDefault();
        globalShortcutActionsRef.current.newTerminalTab();
      } else if (matchesShortcut(e, map.terminalAddToChat)) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('vcore:terminal-action', { detail: 'add-to-chat' }));
      } else if (matchesShortcut(e, map.terminalSelectAll)) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('vcore:terminal-action', { detail: 'select-all' }));
      } else if (matchesShortcut(e, map.goBack)) {
        e.preventDefault();
        navHistoryActionsRef.current.back();
      } else if (matchesShortcut(e, map.goForward)) {
        e.preventDefault();
        navHistoryActionsRef.current.forward();
      } else if (matchesShortcut(e, map.focusComposer)) {
        e.preventDefault();
        const el = document.querySelector<HTMLTextAreaElement>('[data-composer-input]');
        el?.focus();
      } else if (matchesShortcut(e, map.zoomIn)) {
        e.preventDefault();
        applyDocZoom(0.1);
      } else if (matchesShortcut(e, map.zoomOut)) {
        e.preventDefault();
        applyDocZoom(-0.1);
      } else if (matchesShortcut(e, map.resetZoom)) {
        e.preventDefault();
        applyDocZoom('reset');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const loadRemotes = async () => {
    try {
      setRemoteWorkspaces(await vcoreApi.listRemoteWorkspaces());
    } catch {
      // ignore offline
    }
  };

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    let attempts = 0;

    async function bootstrap() {
      if (cancelled) return;
      try {
        const [m, a, t, p, u, r, prj] = await Promise.all([
          vcoreApi.getMode(),
          vcoreApi.listAssistants().catch(() => []),
          vcoreApi.listThreads().catch(() => []),
          vcoreApi.listProviders().catch(() => []),
          vcoreApi.listUsers().catch(() => []),
          vcoreApi.listRemoteWorkspaces().catch(() => []),
          vcoreApi.listProjects().catch(() => []),
        ]);
        if (cancelled) return;
        setModeStatus(m);
        setAssistants(a);
        setThreads(t);
        const initialRunning: Record<string, boolean> = {};
        for (const item of t) {
          if (item.running) initialRunning[item.id] = true;
        }
        if (Object.keys(initialRunning).length > 0) {
          setStreamingThreads((prev) => ({ ...prev, ...initialRunning }));
        }
        const lastId = readLastThread();
        const restored = lastId ? t.find((x) => x.id === lastId) : undefined;
        if (restored) {
          setActiveThreadId(restored.id);
          if (restored.running) setIsStreaming(true);
          setNavHistory([{ viewMode: readViewMode(), threadId: restored.id }]);
        } else {
          if (lastId) clearLastThread(); // stale id (deleted on server)
          if (t[0]) {
            setActiveThreadId(t[0].id);
            if (t[0].running) setIsStreaming(true);
            setNavHistory([{ viewMode: readViewMode(), threadId: t[0].id }]);
          }
        }
        initialThreadRestoredRef.current = true;
        setProviders(p);
        vcoreApi.listThinkingProfiles().then(setProfiles).catch(() => setProfiles([]));
        if (p.length > 0) {
          setSelectedProviderId((prev) => {
            if (prev && p.some((x) => x.id === prev)) return prev;
            const def = p.find((x) => x.isDefault) || p[0];
            return def.id;
          });
        }
        setUsers(u);
        if(localStorage.getItem('vcore.accessToken'))setAuthUser(u.find(user=>user.id===localStorage.getItem('vcore.profileUser'))??null);
        setRemoteWorkspaces(r);
        setProjects(prj);
        vcoreApi.getMaintenanceStatus().then(setMaintStatus).catch(() => undefined);
        vcoreApi.listShares().then(setShares).catch(() => undefined);
        setServerOnline(true);
        void hydrateDesktopPrefs();
      } catch {
        if (cancelled) return;
        setServerOnline(false);
        // Embedded server may still be binding :8788 / running migrations on cold start.
        if (attempts < 15) {
          attempts += 1;
          timer = window.setTimeout(() => void bootstrap(), 800);
        }
      }
    }

    void bootstrap();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [setIsStreaming]);

  // Discord-style presence (web cowork parity): load my snapshot and write the
  // manual status / custom status message back through the presence endpoint.
  // `listUsers` is refreshed after each write so every surface that reads the
  // user's presence (DM rows, profile cards) sees the new value.
  useEffect(() => {
    const id = profile?.id;
    if (!serverOnline || !id) return;
    let cancelled = false;
    vcoreApi
      .getPresence(id)
      .then((snap) => {
        if (!cancelled) setMyPresence(snap);
      })
      .catch(() => {
        /* presence is cosmetic */
      });
    return () => {
      cancelled = true;
    };
  }, [profile?.id, serverOnline]);

  async function handleSetPresenceStatus(status: ManualPresenceStatus) {
    const id = profile?.id;
    if (!id) return;
    try {
      const snap = await vcoreApi.setPresence(id, { status });
      setMyPresence(snap);
      void vcoreApi.listUsers().then(setUsers).catch(() => {});
    } catch (e) {
      console.warn('Failed to update presence status', e);
    }
  }

  async function handleSaveStatusMessage(message: string | null, minutes: number) {
    const id = profile?.id;
    if (!id) return;
    try {
      const snap = await vcoreApi.setPresence(id, { message, expiresInMinutes: minutes });
      setMyPresence(snap);
      void vcoreApi.listUsers().then(setUsers).catch(() => {});
    } catch (e) {
      console.warn('Failed to save status message', e);
    }
  }

  useEffect(() => {
    if (selectedProviderId) localStorage.setItem('vcore.providerId', selectedProviderId);
  }, [selectedProviderId]);

  useEffect(() => {
    try {
      localStorage.setItem('vcore.efforts', JSON.stringify(efforts));
    } catch {
      /* storage blocked */
    }
  }, [efforts]);

  // Per-thread model / thinking effort / mode / permission / assistant memory
  // (DPCORE thread.settings parity): switching chats restores what THAT chat
  // last used instead of leaving the previous thread's pick on screen. New
  // chats keep the global last-used values already held in state.
  const [appliedSettingsThread, setAppliedSettingsThread] = useState<string | null>(null);
  if (!activeThreadId) {
    if (appliedSettingsThread !== null) setAppliedSettingsThread(null);
  } else if (appliedSettingsThread !== activeThreadId && providers.length > 0) {
    const thread = threads.find((t) => t.id === activeThreadId);
    if (thread) {
      setAppliedSettingsThread(activeThreadId);
      const s = (thread.settingsJson ?? {}) as Record<string, unknown>;
      const savedModelId = typeof s.modelId === 'string' ? s.modelId.trim() : '';
      const provider = savedModelId ? providers.find((p) => p.id === savedModelId) : undefined;
      if (provider) {
        setSelectedProviderId(provider.id);
        const savedThinking = typeof s.thinking === 'string' ? s.thinking.trim().toLowerCase() : '';
        setEfforts((prev) => {
          const key = modelKey(provider);
          if ((prev[key] ?? '') === savedThinking) return prev;
          return { ...prev, [key]: savedThinking };
        });
      }
      if (s.mode === 'agent' || s.mode === 'plan' || s.mode === 'ask') setExecMode(s.mode);
      if (
        s.permissionMode === 'auto' ||
        s.permissionMode === 'ask' ||
        s.permissionMode === 'allow' ||
        s.permissionMode === 'deny-readonly'
      ) {
        setPermMode(s.permissionMode);
      }
      if (
        typeof s.assistantCode === 'string' &&
        s.assistantCode &&
        assistants.some((a) => a.code === s.assistantCode)
      ) {
        setSelectedAssistant(s.assistantCode);
      }
    }
  }

  const activeThreadWsKey = threads.find((t) => t.id === activeThreadId)?.workspaceKey ?? null;

  const [prevWsThreadKey, setPrevWsThreadKey] = useState<string | null>(activeThreadId && serverOnline ? activeThreadId : null);
  const wsThreadKey = activeThreadId && serverOnline ? activeThreadId : null;
  if (prevWsThreadKey !== wsThreadKey) {
    setPrevWsThreadKey(wsThreadKey);
    if (!wsThreadKey) setThreadWorkspace(null);
  }
  useEffect(() => {
    if (!activeThreadId || !serverOnline) return;
    let cancelled = false;
    vcoreApi.getThreadWorkspace(activeThreadId)
      .then((info) => {
        if (!cancelled) setThreadWorkspace(info);
      })
      .catch(() => {
        if (!cancelled) setThreadWorkspace(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeThreadId, serverOnline, activeThreadWsKey, projects]);

  const [prevKnowledgeThreadKey, setPrevKnowledgeThreadKey] = useState<string | null>(activeThreadId);
  if (prevKnowledgeThreadKey !== activeThreadId) {
    setPrevKnowledgeThreadKey(activeThreadId);
    setTodos([]);
    setNotes([]);
    setPlans([]);
    if (!activeThreadId) setThreadContext(null);
  }
  useEffect(() => {
    if (!activeThreadId || !serverOnline) return;
    // Live tool state is keyed by message id and survives thread switches:
    // clearing it here restarted a running generate_image card from 0% when
    // the user came back (the server's persisted row only holds the original
    // arguments, not the latest progress frame).
    // Restore any live pending question for this thread from the server.
    vcoreApi
      .listPendingQuestions(activeThreadId)
      .then((res) => {
        const latest = res?.questions?.[res.questions.length - 1] ?? null;
        setPendingQuestionByThread((prev) => ({
          ...prev,
          [activeThreadId]: latest
            ? {
                questionId: latest.questionId,
                threadId: latest.threadId,
                questions: latest.questions,
                askedAt: latest.askedAt,
              }
            : null,
        }));
        setWaitingThreads((prev) => ({ ...prev, [activeThreadId]: Boolean(latest) }));
        if (latest) {
          // The run is parked on this prompt: mark it live so the composer's
          // Stop button stays reachable and can cancel the waiting turn.
          setIsStreaming(true);
          setStreamingThreads((prev) => ({ ...prev, [activeThreadId]: true }));
        }
      })
      .catch(() => {});
    vcoreApi
      .redoStatus(activeThreadId)
      .then((rs) => {
        if (rs?.canRedo) {
          setRedoItem({ threadId: activeThreadId, text: rs.content ?? '' });
        } else {
          setRedoItem((prev) => (prev?.threadId === activeThreadId ? null : prev));
        }
      })
      .catch(() => {});

    (async () => {
      try {
        const fetchStartedAt = Date.now();
        const [msgs, ns, ts, ps, ctxInfo] = await Promise.all([
          listChatMessages(activeThreadId, latest => {
            if (threadRef.current === activeThreadId) setMessages(prev =>
              prev.some(m => m.threadId === activeThreadId) ? prev : mergeFetchedMessages(prev, latest, activeThreadId, fetchStartedAt));
          }),
          vcoreApi.listNotes(activeThreadId),
          vcoreApi.listTodos(activeThreadId),
          vcoreApi.listPlans(activeThreadId),
          vcoreApi.getThreadContext(activeThreadId).catch(() => null),
        ]);
        if (threadRef.current !== activeThreadId) return;
        setMessages((prev) => mergeFetchedMessages(prev, msgs, activeThreadId, fetchStartedAt));
        if (msgs.some((m) => m.status === 'streaming')) {
          setIsStreaming(true);
          setStreamingThreads((prev) => ({ ...prev, [activeThreadId]: true }));
        }
        setNotes(ns);
        setTodos(ts);
        setPlans(ps);
        setThreadContext(ctxInfo);
      } catch {
        // Ignore transient offline read
      }
    })();

    const pairToken = localStorage.getItem('vcore.pairToken');
    const sock = io(`${getApiBase()}/cowork`, {
      transports: ['websocket', 'polling'],
      ...(pairToken ? { query: { token: pairToken } } : {}),
    });
    socketRef.current = sock;
    sock.on('connect', () => {
      sock.emit('thread:join', activeThreadId);
      joinedThreadRef.current = activeThreadId;
      const waiters = joinedWaitersRef.current.get(activeThreadId);
      if (waiters) {
        joinedWaitersRef.current.delete(activeThreadId);
        waiters.forEach((fn) => fn());
      }
      // After a reconnect, events may have been missed while offline. Reload
      // the persisted rows so a finished/cancelled turn never keeps its live
      // spinner from the stale local copy.
      const fetchStartedAt = Date.now();
      void listChatMessages(activeThreadId)
        .then((msgs) => {
          if (socketRef.current === sock && msgs) {
            setMessages((prev) => mergeFetchedMessages(prev, msgs, activeThreadId, fetchStartedAt));
            if (!msgs.some((m) => m.status === 'streaming')) setLiveTools({});
          }
        })
        .catch(() => {});
    });
    sock.on('pilot:verification', () => {
      if (pilotWindows.isNativeAvailable()) void pilotWindows.openBar();
    });
    sock.on('settings:changed', applyDesktopPrefEvent);
    sock.on('db_studio:sync', (payload: unknown) => {
      window.dispatchEvent(new CustomEvent('vcore:db-studio-sync', { detail: payload }));
    });
    sock.on('message:new', (ev: MessageDto | { payload?: { messageId?: string; senderId?: string; senderName?: string; content?: string } }) => {
      // Case A: Posted/persisted MessageDto from another device (or current user confirm)
      const rawMsg = ev as MessageDto;
      if (rawMsg?.id) {
        if (rawMsg.threadId !== activeThreadId) return;
        setMessages((prev) => {
          if (prev.some((x) => x.id === rawMsg.id)) return prev;
          // Replace optimistic temp user bubble if this is the persisted copy of our own send
          if (rawMsg.senderType === 'user') {
            const tempIdx = prev.findIndex((x) => x.id.startsWith('u-') && x.content === rawMsg.content);
            if (tempIdx >= 0) {
              const copy = [...prev];
              copy[tempIdx] = rawMsg;
              return copy;
            }
          }
          return [...prev, rawMsg];
        });
        return;
      }
      // Case B: Streaming assistant message placeholder from AgentEvent::MessageNew
      const p = (ev as { payload?: { messageId?: string; senderId?: string; senderName?: string; content?: string } })?.payload;
      if (!p?.messageId) return;
      const nowIso = new Date().toISOString();
      const next = {
        id: p.messageId,
        threadId: activeThreadId,
        senderType: 'assistant' as const,
        senderId: p.senderId,
        senderName: p.senderName || 'Assistant',
        content: p.content || '',
        status: 'streaming',
        createdAt: nowIso,
      };
      setThreads((prev) =>
        prev.map((t) =>
          t.id === activeThreadId
            ? {
                ...t,
                lastMessageAt: nowIso,
                lastMessageSender: next.senderName,
                ...(next.content ? { lastMessagePreview: next.content.replace(/\s+/g, ' ').slice(0, 120) } : {}),
              }
            : t,
        ),
      );
      setMessages((prev) =>
        prev.some((m) => m.id === next.id)
          ? prev.map((m) => (m.id === next.id ? { ...m, ...next } : m))
          : [...prev, next],
      );
    });
    sock.on('agent:status', (ev: { payload?: { status?: string; threadId?: string; assistantCode?: string } }) => {
      const tid = ev?.payload?.threadId || activeThreadId;
      const status = ev?.payload?.status;
      const activeCode = ev?.payload?.assistantCode;
      // "waiting" = the run is parked on a question/permission prompt: the turn
      // is still live, so the composer must keep its Stop button.
      const running = status === 'running' || status === 'waiting';
      setStreamingThreads((prev) => ({ ...prev, [tid]: running }));
      if (running && activeCode) {
        setRunningTeamSlotByThread((prev) => {
          const cur = prev[tid];
          if (cur && (cur === activeCode || cur.startsWith(`${activeCode}#`))) return prev;
          return { ...prev, [tid]: activeCode };
        });
      }
      if (tid === activeThreadId) {
        setIsStreaming(running);
        if (status === 'running') {
          setPendingQuestion(null);
          setWaitingThreads((prev) => ({ ...prev, [tid]: false }));
        }
      }
      if (!running) {
        // Make sure buffered deltas are folded into state before we replace the
        // list with the server's persisted copy below.
        flushDeltas();
        setLiveFocusByThread((prev) => {
          if (!prev[tid]) return prev;
          const next = { ...prev };
          delete next[tid];
          return next;
        });
        setRunningTeamSlotByThread((prev) => (prev[tid] ? { ...prev, [tid]: null } : prev));
        setPreviewRefresh(prev=>({...prev,[tid]:(prev[tid]??0)+1}));
        if (tid === activeThreadId) {
          const fetchStartedAt = Date.now();
          Promise.all([
            vcoreApi.getThreadContext(activeThreadId).catch(() => null),
            listChatMessages(activeThreadId).catch(() => null),
            vcoreApi.listThreads().catch(() => null),
          ]).then(([ctx, msgs, nextThreads]) => {
            if (threadRef.current !== tid) return;
            if (ctx) setThreadContext(ctx as ThreadContextInfo);
            if (msgs) {
              // Merge instead of blindly overwriting: a queued or follow-up user turn
              // may have already appended an optimistic/socket bubble while this
              // post-run fetch was in flight.
              setMessages((prev) => mergeFetchedMessages(prev, msgs, tid, fetchStartedAt));
              if (!streamingThreadsRef.current[tid]) {
                setLiveTools({});
              }
            }
            if (nextThreads) setThreads(nextThreads);
          });
        } else {
          void vcoreApi.listThreads().then(setThreads).catch(() => {});
        }
      }
    });
    sock.on('agent:focus', (ev: { payload?: { threadId?: string; focus?: string } }) => {
      const tid = ev?.payload?.threadId || activeThreadId;
      const focus = (ev?.payload?.focus ?? '').trim();
      if (!tid) return;
      setLiveFocusByThread((prev) => {
        if (!focus) {
          if (!prev[tid]) return prev;
          const next = { ...prev };
          delete next[tid];
          return next;
        }
        return prev[tid] === focus ? prev : { ...prev, [tid]: focus };
      });
    });
    sock.on('agent:error', (ev: { payload?: { message?: string; threadId?: string } }) => {
      const tid = ev?.payload?.threadId || activeThreadId;
      setStreamingThreads((prev) => ({ ...prev, [tid]: false }));
      setWaitingThreads((prev) => ({ ...prev, [tid]: false }));
      setLiveFocusByThread((prev) => {
        if (!prev[tid]) return prev;
        const next = { ...prev };
        delete next[tid];
        return next;
      });
      if (tid === activeThreadId) {
        if (ev?.payload?.message) setStatusError(ev.payload.message);
        setIsStreaming(false);
      }
    });
    sock.on('agent:question', (ev: { payload?: PendingQuestionPayload }) => {
      const p = ev?.payload;
      if (!p) return;
      const tid = p.threadId || activeThreadId;
      setWaitingThreads((prev) => ({ ...prev, [tid]: true }));
      setPendingQuestionByThread((prev) => ({ ...prev, [tid]: p }));
    });
    sock.on('agent:question_resolved', (ev: { payload?: { threadId?: string; questionId?: string } }) => {
      const tid = ev?.payload?.threadId || activeThreadId;
      setWaitingThreads((prev) => ({ ...prev, [tid]: false }));
      setPendingQuestionByThread((prev) => ({ ...prev, [tid]: null }));
    });
    sock.on('browser:open', (ev: { payload?: { url?: string; lane?: string } }) => {
      const url = ev?.payload?.url;
      if (!url) return;
      if (ev?.payload?.lane === 'agent') setBrowserLane('agent');
      else setBrowserLane('native');
      setRightTab('browser');
      setRightOpen(true);
      setBrowserOpenReq({ url, nonce: Date.now() });
    });
    sock.on('terminal:focus',(ev:{payload?:{sessionId?:string}})=>{
      if(ev.payload?.sessionId)window.dispatchEvent(new CustomEvent('vcore:terminal',{detail:ev.payload.sessionId}));
    });
    sock.on('background:done', (ev: { payload?: { threadId?: string } }) => {
      const tid = ev?.payload?.threadId;
      window.dispatchEvent(new CustomEvent('vcore:bg-done'));
      window.dispatchEvent(new CustomEvent('vcore:bg-refresh'));
      if (tid && tid === activeThreadId && activeThreadId) {
        // The server persisted a "Background process finished" system note; reload
        // the thread so it shows before the wake run streams its reply.
        const fetchStartedAt = Date.now();
        listChatMessages(activeThreadId)
          .then((msgs) => {
            if (msgs && threadRef.current === tid) {
              setMessages((prev) => mergeFetchedMessages(prev, msgs, tid, fetchStartedAt));
              if (!streamingThreadsRef.current[tid]) {
                setLiveTools({});
              }
            }
          })
          .catch(() => {});
      }
    });
    sock.on('preview:open', (ev: { payload?: { path?: string } }) => {
      const path = ev?.payload?.path;
      if (!path) return;
      setPreviewTarget({ kind: 'file', path });
      setPreviewOpen(true);
    });
    // Batch high-frequency streaming deltas instead of re-rendering the whole
    // app per token. The MessageRow's adaptive drip pacer consumes each batch
    // smoothly at 60 fps while this buffer throttles parent renders (~15 fps):
    // the arrival batches look like OpenCode's 32-100 ms server batches.
    const pendingTextDeltas = new Map<string, string>();
    const pendingThinkingDeltas = new Map<string, string>();
    let deltaTimer: number | null = null;
    let lastDeltaFlush = 0;
    const DELTA_FLUSH_MS = 64;
    const cancelDeltaFlush = () => {
      if (deltaTimer !== null) {
        window.clearTimeout(deltaTimer);
        deltaTimer = null;
      }
    };
    const flushDeltas = () => {
      cancelDeltaFlush();
      if (pendingTextDeltas.size === 0 && pendingThinkingDeltas.size === 0) return;
      const textBatch = new Map(pendingTextDeltas);
      const thinkingBatch = new Map(pendingThinkingDeltas);
      pendingTextDeltas.clear();
      pendingThinkingDeltas.clear();
      lastDeltaFlush = performance.now();
      setMessages((prev) =>
        prev.map((m) => {
          const td = textBatch.get(m.id);
          const tk = thinkingBatch.get(m.id);
          if (!td && !tk) return m;
          return {
            ...m,
            ...(td ? { content: m.content + td } : {}),
            ...(tk
              ? {
                  metadataJson: {
                    ...m.metadataJson,
                    thinking: (m.metadataJson?.thinking || '') + tk,
                  },
                }
              : {}),
          };
        }),
      );
    };
    const scheduleDeltaFlush = () => {
      if (deltaTimer !== null) return;
      const wait = Math.max(0, DELTA_FLUSH_MS - (performance.now() - lastDeltaFlush));
      if (wait <= 0) {
        flushDeltas();
        return;
      }
      deltaTimer = window.setTimeout(() => {
        deltaTimer = null;
        flushDeltas();
      }, wait);
    };

    sock.on('message:delta', (ev: { payload?: { messageId: string; delta: string } }) => {
      const p = ev?.payload;
      if (!p?.messageId || !p.delta) return;
      pendingTextDeltas.set(p.messageId, (pendingTextDeltas.get(p.messageId) ?? '') + p.delta);
      scheduleDeltaFlush();
    });
    sock.on('message:thinking', (ev: { payload?: { messageId: string; delta: string } }) => {
      const p = ev?.payload;
      if (!p?.messageId || !p.delta) return;
      pendingThinkingDeltas.set(p.messageId, (pendingThinkingDeltas.get(p.messageId) ?? '') + p.delta);
      scheduleDeltaFlush();
    });
    sock.on('message:tool', (ev: {
      payload?: {
        messageId?: string;
        toolCallId?: string;
        name?: string;
        status?: string;
        args?: unknown;
        result?: unknown;
        durationMs?: number;
      };
    }) => {
      const p = ev?.payload;
      if (!p?.messageId || !p.toolCallId) return;
      const status =
        p.status === 'done' || p.status === 'ok' || p.status === 'sent'
          ? 'ok'
          : p.status === 'error' || p.status === 'failed'
            ? 'error'
            : 'running';
      const msgId = p.messageId;
      const toolId = p.toolCallId;
      if (status === 'ok' && p.name) {
        const current = () => socketRef.current === sock && sock.connected;
        if (p.name === 'automation') window.dispatchEvent(new Event('vcore-automations-changed'));
        if (p.name === 'vcore_settings') {
          window.dispatchEvent(new Event('vcore-skills-changed'));
          void vcoreApi.listProviders().then(rows => { if (current()) setProviders(rows); }).catch(() => {});
        }
        if (/^todo(_(add|update|delete)|write)$/.test(p.name)) {
          // Agent edited the todo list: the signature changes on refetch, so
          // a previously dismissed card reappears on its own (no flag flip needed).
          void vcoreApi.listTodos(activeThreadId).then(rows => { if (current()) setTodos(rows); }).catch(() => {});
        }
        if (/^plan_(create|update|delete)$/.test(p.name))
          void vcoreApi.listPlans(activeThreadId).then(rows => { if (current()) setPlans(rows); }).catch(() => {});
        if (/^note_(create|delete)$/.test(p.name))
          void vcoreApi.listNotes(activeThreadId).then(rows => { if (current()) setNotes(rows); }).catch(() => {});
        if (/^(apply_patch|git|edit|write_file|move_file|delete_file|terminal_run)$/.test(p.name) ||
            (p.name === 'agy_step' && /write|edit|replace|command|delete|patch/.test(String((p.args as { tool?: string })?.tool))))
          window.dispatchEvent(new Event('vcore:git-refresh'));
        if (p.name === 'apply_patch' || p.name === 'git')
          setPreviewRefresh(prev => ({ ...prev, [activeThreadId]: (prev[activeThreadId] ?? 0) + 1 }));
      }
      // Progress frames re-send the tool args including `startedAt` (epoch ms);
      // capture it on the live entry so a remounted card (thread switch) can
      // resume the real elapsed time instead of restarting at 0%.
      const argsStartedAt =
        p.args && typeof p.args === 'object' && typeof (p.args as { startedAt?: unknown }).startedAt === 'number'
          ? (p.args as { startedAt: number }).startedAt
          : undefined;
      setLiveTools((prev) => {
        const list = prev[msgId] || [];
        const exists = list.some((x) => x.id === toolId);
        const next = exists
          ? list.map((x) =>
              x.id === toolId
                ? {
                    ...x,
                    name: p.name || x.name,
                    status,
                    args: p.args ?? x.args,
                    result: p.result ?? x.result,
                    durationMs: p.durationMs ?? x.durationMs,
                    startedAt: argsStartedAt ?? x.startedAt ?? (status === 'running' ? Date.now() : undefined),
                  }
                : x
            )
          : [
              ...list,
              {
                id: toolId,
                name: p.name || 'tool',
                status,
                args: p.args,
                result: p.result,
                durationMs: p.durationMs,
                startedAt: argsStartedAt ?? (status === 'running' ? Date.now() : undefined),
              },
            ];
        return { ...prev, [msgId]: next };
      });
      // Mirror live tool calls into messages.toolCallsJson so SessionContextPanel
      // shows reasoning + tool names live during streaming (not only after reload).
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== msgId) return m;
          const existing = Array.isArray(m.toolCallsJson) ? m.toolCallsJson : [];
          const has = existing.some((x) => (x as { id?: string }).id === toolId);
          const updated = has
            ? existing.map((x) =>
                x.id === toolId
                  ? {
                      ...x,
                      name: p.name || x.name || 'tool',
                      status,
                      args: p.args ?? x.args,
                      result: p.result ?? x.result,
                    }
                  : x,
              )
            : [
                ...existing,
                {
                  id: toolId,
                  name: p.name || 'tool',
                  status,
                  args: p.args,
                  result: p.result,
                },
              ];
          return { ...m, toolCallsJson: updated };
        }),
      );
    });
    sock.on('message:usage', (ev: {
      payload?: {
        threadId?: string;
        messageId?: string;
        usage?: {
          inputTokens?: number;
          outputTokens?: number;
          reasoningTokens?: number;
          cachedReadTokens?: number;
          cachedWriteTokens?: number;
          totalTokens?: number;
          input_tokens?: number;
          output_tokens?: number;
          reasoning_tokens?: number;
          cached_read_tokens?: number;
          cached_write_tokens?: number;
          thought_tokens?: number;
          total_tokens?: number;
        };
      };
    }) => {
      const p = ev?.payload;
      if (!p?.usage) return;
      const u = p.usage;
      const inputTokens = u.inputTokens ?? u.input_tokens ?? 0;
      const outputTokens = u.outputTokens ?? u.output_tokens ?? 0;
      const reasoningTokens = u.reasoningTokens ?? u.reasoning_tokens ?? u.thought_tokens ?? 0;
      const cachedReadTokens = u.cachedReadTokens ?? u.cached_read_tokens ?? 0;
      const cachedWriteTokens = u.cachedWriteTokens ?? u.cached_write_tokens ?? 0;
      const totalTokens = u.totalTokens || u.total_tokens || inputTokens + outputTokens;
      if (!totalTokens) return;
      if (p.messageId) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === p.messageId
              ? {
                  ...m,
                  usageJson: { inputTokens, outputTokens, reasoningTokens, cachedReadTokens, cachedWriteTokens, totalTokens },
                }
              : m,
          ),
        );
      }
      setThreadContext((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          usage: {
            inputTokens,
            outputTokens,
            reasoningTokens,
            cachedReadTokens,
            cachedWriteTokens,
          },
        };
      });
    });
    sock.on(
      'message:updated',
      (ev: {
        payload?: { messageId?: string; status?: string; content?: string; editedAt?: string | null; metadataJson?: MessageDto['metadataJson'] };
        message?: MessageDto;
      }) => {
        const p = ev?.payload;
        const msgId = p?.messageId ?? ev?.message?.id;
        if (!msgId) return;
        const status = p?.status ?? ev?.message?.status ?? 'sent';
        // Flush any buffered tail before the status flips so the row's drain
        // reaches the final persisted text instead of missing the last batch.
        flushDeltas();
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== msgId) return m;
            if (ev?.message) return { ...m, ...ev.message };
            return {
              ...m,
              status,
              ...(p?.content !== undefined ? { content: p.content } : {}),
              ...(p?.editedAt !== undefined ? { editedAt: p.editedAt } : {}),
              ...(p?.metadataJson !== undefined ? { metadataJson: p.metadataJson } : {}),
            };
          }),
        );
      },
    );
    sock.on(
      'message:deleted',
      (ev: {
        payload?: { messageId?: string; softDelete?: boolean; deletedAt?: string; content?: string };
      }) => {
        const p = ev?.payload;
        const id = p?.messageId;
        if (!id) return;
        if (p?.softDelete) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === id
                ? {
                    ...m,
                    content: p.content || 'This message was deleted.',
                    contentType: 'text',
                    deletedAt: p.deletedAt || new Date().toISOString(),
                    toolCallsJson: null,
                    metadataJson: null,
                  }
                : m,
            ),
          );
          return;
        }
        setMessages((prev) => prev.filter((m) => m.id !== id));
      },
    );

    return () => {
      cancelDeltaFlush();
      pendingTextDeltas.clear();
      pendingThinkingDeltas.clear();
      if (joinedThreadRef.current === activeThreadId) {
        joinedThreadRef.current = null;
      }
      sock.emit('thread:leave', activeThreadId);
      sock.disconnect();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- thread socket reconnects only when activeThreadId or serverOnline changes
  }, [activeThreadId, serverOnline]);

  // Global background socket: tracks streaming / waiting-for-answer status across
  // ALL threads even when the user switches to a different conversation.
  const bgSocketRef = useRef<Socket | null>(null);
  const bgJoinedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!serverOnline) return;
    const pairToken = localStorage.getItem('vcore.pairToken');
    const bgSock = io(`${getApiBase()}/cowork`, {
      transports: ['websocket', 'polling'],
      ...(pairToken ? { query: { token: pairToken } } : {}),
    });
    bgSocketRef.current = bgSock;
    const joinAll = () => {
      for (const id of bgJoinedRef.current) {
        bgSock.emit('thread:join', id);
      }
    };
    bgSock.on('connect', joinAll);
    bgSock.on('settings:changed', applyDesktopPrefEvent);
    const activeRuns=new Set<string>();
    bgSock.on('agent:error',(ev:{payload?:{threadId?:string}})=>{
       const tid = ev.payload?.threadId || '';
       activeRuns.delete(tid);
       notifyDesktop('errors','Assistant stopped','Open Cowork to review the error.', tid ? { threadId: tid } : undefined);
    });
    bgSock.on('agent:status', (ev: { payload?: { status?: string; threadId?: string } }) => {
      const tid = ev?.payload?.threadId;
      if (!tid) return;
      const status = ev?.payload?.status;
      const running = status === 'running' || status === 'waiting';
      if(running)activeRuns.add(tid);
      if(status==='idle'&&activeRuns.delete(tid)) notifyDesktop('agents','Assistant finished','Your response is ready.', { threadId: tid });
      setStreamingThreads((prev) => (prev[tid] === running ? prev : { ...prev, [tid]: running }));
      if (!running) {
        setWaitingThreads((prev) => (prev[tid] ? { ...prev, [tid]: false } : prev));
        // Unread parity: a background turn just finished, so the thread's
        // lastMessageAt / lastMessagePreview changed server-side. Pull the
        // fresh list - without it the sidebar never learns about the reply and
        // the unread dot (lastMessageAt > readAt) never appears. The active
        // thread's own handler below also refreshes, but this covers the case
        // the user is looking at a different conversation.
        void vcoreApi.listThreads().then(setThreads).catch(() => {});
        setLiveFocusByThread((prev) => {
          if (!prev[tid]) return prev;
          const next = { ...prev };
          delete next[tid];
          return next;
        });
      }
    });
    bgSock.on('agent:focus', (ev: { payload?: { threadId?: string; focus?: string } }) => {
      const tid = ev?.payload?.threadId;
      const focus = (ev?.payload?.focus ?? '').trim();
      if (!tid) return;
      setLiveFocusByThread((prev) => {
        if (!focus) {
          if (!prev[tid]) return prev;
          const next = { ...prev };
          delete next[tid];
          return next;
        }
        return prev[tid] === focus ? prev : { ...prev, [tid]: focus };
      });
    });
    bgSock.on('agent:question', (ev: { payload?: PendingQuestionPayload }) => {
      const p = ev?.payload;
      notifyDesktop(
        'questions',
        'Input needed',
        'An assistant is waiting for your answer.',
        p?.threadId ? { threadId: p.threadId } : undefined,
      );
      if (!p?.threadId) return;
      setWaitingThreads((prev) => ({ ...prev, [p.threadId!]: true }));
      setPendingQuestionByThread((prev) => ({ ...prev, [p.threadId!]: p }));
    });
    bgSock.on('agent:question_resolved', (ev: { payload?: { threadId?: string } }) => {
      const tid = ev?.payload?.threadId;
      if (!tid) return;
      setWaitingThreads((prev) => ({ ...prev, [tid]: false }));
      setPendingQuestionByThread((prev) => ({ ...prev, [tid]: null }));
    });
    bgSock.on('agent:error', (ev: { payload?: { threadId?: string } }) => {
      const tid = ev?.payload?.threadId;
      if (!tid) return;
      setStreamingThreads((prev) => ({ ...prev, [tid]: false }));
      setWaitingThreads((prev) => ({ ...prev, [tid]: false }));
    });
    bgSock.on('cowork:thread-created', () => {
      void vcoreApi.listThreads().then(setThreads).catch(() => {});
    });
    bgSock.on('cowork:thread-updated', (ev?: { threadId?: string; title?: string }) => {
      if (ev?.threadId && typeof ev.title === 'string' && ev.title.trim()) {
        const nextTitle = ev.title.trim();
        setThreads((prev) =>
          prev.map((t) => (t.id === ev.threadId ? { ...t, title: nextTitle } : t)),
        );
      }
      void vcoreApi.listThreads().then(setThreads).catch(() => {});
    });
    bgSock.on('cowork:thread-deleted', (ev: { threadId?: string }) => {
      const deletedId = ev?.threadId;
      void vcoreApi.listThreads().then(setThreads).catch(() => {});
      if (deletedId && threadRef.current === deletedId) {
        setActiveThreadId(null);
        setMessages([]);
      }
    });
    const syncOnVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void vcoreApi.listThreads().then((rows) => {
        setThreads(rows);
        setStreamingThreads((prev) => {
          const next = { ...prev };
          for (const item of rows) {
            next[item.id] = Boolean(item.running);
          }
          return next;
        });
      }).catch(() => {});
      const tid = threadRef.current;
      if (tid) {
        void listChatMessages(tid).then((msgs) => {
          if (threadRef.current === tid && msgs) {
            setMessages((prev) => mergeFetchedMessages(prev, msgs, tid));
          }
        }).catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', syncOnVisible);
    return () => {
      document.removeEventListener('visibilitychange', syncOnVisible);
      bgSock.disconnect();
      bgSocketRef.current = null;
    };
  }, [threadRef, serverOnline, mergeFetchedMessages, listChatMessages]);

  useEffect(() => {
    const bgSock = bgSocketRef.current;
    const ids = new Set<string>(threads.slice(0, 40).map((t) => t.id));
    for (const id of Object.keys(streamingThreads)) if (streamingThreads[id]) ids.add(id);
    for (const id of Object.keys(waitingThreads)) if (waitingThreads[id]) ids.add(id);
    if (bgSock?.connected) {
      for (const id of ids) {
        if (!bgJoinedRef.current.has(id)) bgSock.emit('thread:join', id);
      }
    }
    bgJoinedRef.current = ids;
  }, [threads, streamingThreads, waitingThreads, serverOnline]);

  // Keep the Source Control badge on the slim right rail live.
  useEffect(() => {
    if (!activeThreadId || !serverOnline) return;
    let active = true;
    const poll = () => {
      vcoreApi
        .scStatus(activeThreadId)
        .then((st) => {
          if (!active) return;
          if (!st?.initialized) {
            setGitChangeCount(0);
          } else {
            setGitChangeCount((st.staged?.length ?? 0) + (st.unstaged?.length ?? 0) + (st.untracked?.length ?? 0));
          }
        })
        .catch(() => active && setGitChangeCount(0));
    };
    poll();
    const stopBadge = badgeTimer(poll, 8000);
    let refreshTimer=0;
    const refresh=()=>{
      clearTimeout(refreshTimer);
      refreshTimer=window.setTimeout(poll,400);
    };
    window.addEventListener('vcore:git-refresh',refresh);
    return () => {
      active = false;
      stopBadge();
      clearTimeout(refreshTimer);
      window.removeEventListener('vcore:git-refresh',refresh);
    };
  }, [activeThreadId, serverOnline, activeThreadWsKey, setGitChangeCount]);

  // Terminal rail badge: number of running background tasks in this chat.
  useEffect(() => {
    if (!activeThreadId || !serverOnline) return;
    let active = true;
    const poll = () => {
      vcoreApi
        .listTerminalSessions(activeThreadId)
        .then((list) => {
          if (!active) return;
          setBgRunningCount(
            (Array.isArray(list) ? list : []).filter((s) => s.background && !s.exited).length,
          );
        })
        .catch(() => active && setBgRunningCount(0));
    };
    const refresh = () => poll();
    poll();
    const stopBadge = badgeTimer(poll, 2500);
    window.addEventListener('vcore:bg-refresh', refresh);
    window.addEventListener('vcore:bg-done', refresh);
    return () => {
      active = false;
      stopBadge();
      window.removeEventListener('vcore:bg-refresh', refresh);
      window.removeEventListener('vcore:bg-done', refresh);
    };
  }, [activeThreadId, serverOnline, setBgRunningCount]);

  const handleSendRef = useCommittedRef(handleSend);
  useEffect(() => {
    const threadBusy = activeStreaming;
    if (!threadBusy && commandQueue.length > 0) {
      const [next, ...rest] = commandQueue;
      const timer = window.setTimeout(() => {
        setCommandQueueByThread((prev) => ({ ...prev, [activeKey]: rest }));
        void handleSendRef.current(next.text, next.model, { bypassQueue: true });
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [activeStreaming, commandQueue, activeKey, handleSendRef]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!draggingRef.current) return;
      const d = draggingRef.current;
      if (d.target === 'sidebar') {
        setSidebarWidth(Math.max(196, Math.min(380, d.startW + (e.clientX - d.startX))));
      } else if (d.target === 'preview') {
        const leftUsed = sidebarOpenRef.current ? sidebarWidthRef.current : 0;
        const maxW = Math.max(300, window.innerWidth - leftUsed - 40 - 320);
        setPreviewWidth(Math.max(260, Math.min(maxW, d.startW - (e.clientX - d.startX))));
      } else {
        const leftUsed = sidebarOpenRef.current ? sidebarWidthRef.current : 0;
        const maxW = Math.max(320, window.innerWidth - leftUsed - 40 - 320);
        setRightWidth(Math.max(290, Math.min(maxW, d.startW - (e.clientX - d.startX))));
      }
    };
    const onUp = () => { draggingRef.current = null; };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [sidebarWidthRef, sidebarOpenRef]);

  /**
   * Persist the active thread's composer selection (model, thinking effort,
   * mode, permission mode, assistant) into `thread.settingsJson`, DPCORE
   * parity. Optimistic on the local thread row, then reconciled with the
   * server; failures are non-fatal (the choice still applies to the next run).
   */
  async function saveThreadSettings(threadId: string | null, patch: Record<string, unknown>) {
    if (!threadId || threadId === 'local-preview' || !serverOnline) return;
    const entries = Object.entries(patch);
    if (entries.length === 0) return;
    const merge = (base: Record<string, unknown> | undefined) => {
      const next: Record<string, unknown> = { ...base };
      for (const [key, value] of entries) {
        if (value == null || value === '') delete next[key];
        else next[key] = value;
      }
      return next;
    };
    setThreads((prev) =>
      prev.map((t) =>
        t.id === threadId ? { ...t, settingsJson: merge(t.settingsJson as Record<string, unknown>) } : t
      )
    );
    try {
      const updated = await vcoreApi.updateThread(threadId, { settings: patch });
      setThreads((prev) =>
        prev.map((t) =>
          t.id === threadId
            ? {
                ...t,
                ...updated,
                // Keep any newer optimistic keys that raced this response.
                settingsJson: {
                  ...((updated.settingsJson ?? {}) as Record<string, unknown>),
                  ...merge(t.settingsJson as Record<string, unknown>),
                },
              }
            : t
        )
      );
    } catch {
      // Offline/transient: selection still applies to the next send.
    }
  }

  const [silentTeam,setSilentTeam]=useState<string|null>(null)
  const [teamEditOpen, setTeamEditOpen] = useState(false);
  const [teamViewMode, setTeamViewMode] = useState<TeamViewMode>('single');
  const [teamSlot, setTeamSlot] = useState<string>(TEAM_AGG_SLOT);


  const activeIsTeam = threads.find((t) => t.id === activeThreadId)?.threadType === 'team';
  const activeIsDirect = threads.find((t) => t.id === activeThreadId)?.threadType === 'direct';
  const activeIsSpace = threads.find((t) => t.id === activeThreadId)?.threadType === 'space';
  const activeDirectThread = activeIsDirect ? threads.find((t) => t.id === activeThreadId) || null : null;
  const activeDirectPeer: UserDto | null = useMemo(() => {
    if (!activeDirectThread) return null;
    if (activeDirectThread.peerUserId) {
      const fromList = users.find((u) => u.id === activeDirectThread.peerUserId);
      if (fromList) return fromList;
      return {
        id: activeDirectThread.peerUserId,
        username: activeDirectThread.peerUsername || activeDirectThread.title,
        displayName: activeDirectThread.peerDisplayName || activeDirectThread.peerUsername || activeDirectThread.title,
        avatarUrl: activeDirectThread.peerAvatarUrl ?? null,
        isAdmin: false,
        isActive: true,
        presenceStatus: activeDirectThread.peerPresenceStatus || 'offline',
        presenceMessage: activeDirectThread.peerPresenceMessage ?? null,
      };
    }
    return null;
  }, [activeDirectThread, users]);

  // Lightweight live sync for an open user-to-user DM thread.
  useEffect(() => {
    if (!activeIsDirect || !activeThreadId || !serverOnline) return;
    let alive = true;
    const tick = () => {
      void listChatMessages(activeThreadId)
        .then((rows) => {
          if (!alive || threadRef.current !== activeThreadId) return;
          setMessages((prev) => (prev.length === rows.length && prev[prev.length - 1]?.id === rows[rows.length - 1]?.id ? prev : rows));
        })
        .catch(() => {});
    };
    const timer = window.setInterval(tick, 3000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [threadRef, activeIsDirect, activeThreadId, serverOnline, listChatMessages]);
  const { info: teamInfo, error: teamInfoError, refresh: refreshTeamInfo } = useTeamChannelInfo(
    activeIsTeam ? activeThreadId : null,
    Boolean(activeIsTeam && serverOnline),
    messages.length,
  );

  // Restore saved team layout mode per thread and reset slot to Team aggregate on thread switch.
  const teamViewKey = `${activeThreadId ?? ''}|${activeIsTeam ? 1 : 0}`;
  const [prevTeamViewKey, setPrevTeamViewKey] = useState(teamViewKey);
  if (prevTeamViewKey !== teamViewKey) {
    setPrevTeamViewKey(teamViewKey);
    setTeamSlot(TEAM_AGG_SLOT);
    if (!activeThreadId || !activeIsTeam) {
      setTeamViewMode('single');
    } else {
      try {
        const saved = window.localStorage.getItem(`vcore.teamView.${activeThreadId}`);
        setTeamViewMode(saved === 'parallel' || saved === 'board' ? saved : 'single');
      } catch {
        setTeamViewMode('single');
      }
    }
  }

  const changeTeamViewMode = (mode: TeamViewMode) => {
    setTeamViewMode(mode);
    if (activeThreadId) {
      try {
        window.localStorage.setItem(`vcore.teamView.${activeThreadId}`, mode);
      } catch {
        // ignore
      }
    }
  };
  const streamingRefForTeam = useCommittedRef(activeStreaming);
  const {errors:channelErrors,unread}=useChannels(serverOnline&&modeStatus.mode!=='local',activeThreadId,()=>{
    const id=activeThreadId
    if(id)void listChatMessages(id).then(rows=>{
      if(threadRef.current===id)setMessages(prev=>{
        if(!streamingRefForTeam.current)return rows
        const known=new Set(prev.map(m=>m.id))
        return [...prev,...rows.filter(r=>!known.has(r.id)&&r.metadataJson?.teamPeer===true)]
      })
    }).catch(e=>setStatusError(String(e)))
  })
  const channelAssistants:AssistantDto[]=activeIsTeam&&teamInfo&&!teamInfo.owner&&teamInfo.ownerAssistants?
    teamInfo.ownerAssistants.map((a,i)=>({...a,avatar:a.avatar||'',assistantType:'CUSTOM',category:'Team',description:'Runs on the team owner’s desktop',systemPrompt:'',defaultPrompts:[],sortOrder:i,isOfficial:false})):assistants
  async function handleSend(override?: string, model: (typeof commandQueue)[number]['model'] = {
    assistantCode: selectedAssistant,
    providerId: activeProvider?.id,
    thinkingLevel: activeProvider ? effortFor(profileFor(activeProvider, profiles),
      efforts[modelKey(activeProvider)], activeProvider.thinkingLevel) : undefined,
  }, opts?: { bypassQueue?: boolean }) {
    const text = (override ?? [composerText, buildExplorerClipboardText(workspaceFiles)].filter(Boolean).join('\n')).trim();
    if (!text) return;
    setStatusError(null);

    // Antigravity `/btw` side question: ephemeral, read-only, works even while
    // the main assistant is busy without queuing or polluting chat history.
    const btwCmd = text.match(/^\/btw(?:\s+([\s\S]+))?$/i);
    if (btwCmd) {
      const q = (btwCmd[1] ?? '').trim();
      if (!q) {
        setComposerText('/btw ');
        return;
      }
      if (!override) {
        setComposerText('');
        setWorkspaceFiles([]);
      }
      const key = activeThreadId || '_global';
      setSideQuestionByThread((prev) => ({
        ...prev,
        [key]: { question: q, answer: null, loading: true, error: null },
      }));
      vcoreApi
        .askSideQuestion(activeThreadId || '_global', q, activeProvider?.id)
        .then((res) => {
          setSideQuestionByThread((prev) => ({
            ...prev,
            [key]: {
              question: q,
              answer: res.answer,
              loading: false,
              error: null,
              model: res.model ?? null,
            },
          }));
        })
        .catch((err) => {
          setSideQuestionByThread((prev) => ({
            ...prev,
            [key]: {
              question: q,
              answer: null,
              loading: false,
              error: err instanceof Error ? err.message : 'Side question failed.',
            },
          }));
        });
      return;
    }

    // Antigravity `/goal stop`: stop autonomous Goal Mode cleanly.
    if (/^\/goal\s+stop\s*$/i.test(text)) {
      if (!override) {
        setComposerText('');
        setWorkspaceFiles([]);
      }
      if (activeStreaming) await handleStop();
      if (activeThreadId) {
        const curGoal = (threads.find((t) => t.id === activeThreadId)?.settingsJson?.activeGoal ?? null) as ActiveGoalState | null;
        if (curGoal) {
          void saveThreadSettings(activeThreadId, {
            activeGoal: { ...curGoal, status: 'stopped' },
          });
        }
      }
      return;
    }
    const goalStart = text.match(/^\/goal\s+([\s\S]+)$/i);
    if (goalStart && activeThreadId) {
      const obj = goalStart[1].trim();
      if (obj) {
        setThreads((prev) =>
          prev.map((t) =>
            t.id === activeThreadId
              ? {
                  ...t,
                  settingsJson: {
                    ...t.settingsJson,
                    activeGoal: { objective: obj, status: 'active', round: 1, maxRounds: 8 },
                  },
                }
              : t,
          ),
        );
      }
    }

    // Direct messages and My Space rooms are plain personal chat/notes - no
    // AI assistant is invoked (Cowork web parity: space/DM never trigger a
    // run). Messages are simply stored; /clear and /new stay available.
    if (activeThreadId && (activeThread?.threadType === 'direct' || activeThread?.threadType === 'space')) {
      if (!override) {
        setComposerText('');
        setWorkspaceFiles([]);
      }
      if (text === '/clear' || text === '/new') {
        await runSlashCommand(text.slice(1));
        return;
      }
      const pendingReply = replyTarget;
      try {
        await vcoreApi.postMessage(activeThreadId, {
          content: text,
          replyToId: pendingReply?.id,
        });
        clearPendingRedo(activeThreadId);
        const [rows, updatedThreads] = await Promise.all([
          listChatMessages(activeThreadId),
          vcoreApi.listThreads().catch(() => null),
        ]);
        if (threadRef.current === activeThreadId) {
          setMessages(rows);
          setReplyTarget(null);
        }
        if (updatedThreads) setThreads(updatedThreads);
      } catch (e) {
        setStatusError(e instanceof Error ? e.message : String(e));
        setComposerText(text);
      }
      return;
    }

    const themeMode = /^\/theme\s+(dark|light|system)$/i.exec(text)?.[1]?.toLowerCase();
    if (themeMode === 'dark' || themeMode === 'light' || themeMode === 'system') {
      if (!override) setComposerText('');
      updatePreferences({ themeMode });
      return;
    }
    if (/^\/(pair|theme|context|diff|agents|schedule|browser)$/i.test(text)) {
      if (!override) setComposerText('');
      await runSlashCommand(text.slice(1).toLowerCase());
      return;
    }

    // `@Assistant` mentions address that assistant (DPCORE mention parity):
    // route this run to the named assistant even if another one was selected.
    const mentions = matchAllMentionNames(
      text,
      channelAssistants.map((a) => ({ id: a.code, name: a.name })),
    );
    const mentionHit=mentions[0];
    const mentionedAssistant = mentionHit
      ? channelAssistants.find((a) => a.code === mentionHit.id)
      : undefined;
    let runModel = model;
    if (mentionedAssistant && mentionedAssistant.code !== model.assistantCode) {
      runModel = { ...model, assistantCode: mentionedAssistant.code };
      setSelectedAssistant(mentionedAssistant.code);
    }
    // A new user message supersedes any pending agent question: dismiss it on
    // the server so the blocked run unblocks cleanly instead of waiting forever.
    if (pendingQuestion && activeThreadId) {
      const qid = pendingQuestion.questionId;
      setPendingQuestion(null);
      setWaitingThreads((prev) => ({ ...prev, [activeThreadId]: false }));
      vcoreApi.dismissQuestion(activeThreadId, qid).catch(() => {});
    } else {
      setPendingQuestion(null);
    }
    if (!override) {
      setComposerText('');
      setWorkspaceFiles([]);
    }

    if (text === '/compact' || text === '/plan' || text === '/clear' || text === '/new' || text === '/stop') {
      await runSlashCommand(text.slice(1));
      return;
    }
    const modeCmd = text.match(/^\/mode(?:\s+(\S+))?\s*$/i);
    if (modeCmd) {
      const raw = modeCmd[1]?.toLowerCase();
      if (raw !== 'agent' && raw !== 'plan' && raw !== 'ask') {
        // Incomplete/unknown argument: keep the draft so the user can fix it
        // (the slash menu description shows the accepted values).
        setComposerText(text);
        return;
      }
      setExecMode(raw);
      void saveThreadSettings(activeThreadId, { mode: raw });
      return;
    }
    const permCmd = text.match(/^\/permission(?:\s+(\S+))?\s*$/i);
    if (permCmd) {
      const raw = permCmd[1]?.toLowerCase();
      const perm: 'ask' | 'allow' | 'deny-readonly' | null =
        raw === 'ask'
          ? 'ask'
          : raw === 'allow' || raw === 'all'
            ? 'allow'
            : raw === 'read-only' || raw === 'readonly' || raw === 'deny-readonly' || raw === 'deny'
              ? 'deny-readonly'
              : null;
      if (!perm) {
        setComposerText(text);
        return;
      }
      setPermMode(perm);
      void saveThreadSettings(activeThreadId, { permissionMode: perm });
      return;
    }
    // Any real user message supersedes a pending Redo branch (matches server).
    if (activeThreadId && !/^\/(undo|redo)\b/i.test(text)) {
      clearPendingRedo(activeThreadId);
    }
    const threadBusy = activeStreaming;
    if (threadBusy && !opts?.bypassQueue) {
      if (appPrefs.followUpBehavior === 'steer') {
        setCommandQueue((q) => [{ text, model: runModel }, ...q]);
        await handleStop();
      } else {
        setCommandQueue((q) => [...q, { text, model: runModel }]);
      }
      return;
    }

    const pendingReply = activeThreadId ? replyTarget : null;
    if(activeThreadId && activeThread?.threadType==='team' && silentTeam===activeThreadId && !mentionedAssistant){
      try{
        await post('/api/ai-cowork/threads/'+activeThreadId+'/messages',{content:text,replyToId:pendingReply?.id})
        const rows=await listChatMessages(activeThreadId)
        if(threadRef.current===activeThreadId){setMessages(rows);setReplyTarget(null)}
      }catch(e){setStatusError(String(e));setComposerText(text)}
      return
    }
    if(activeThreadId&&activeIsTeam&&activeThread?.settingsJson?.liveGuest){
      try{
        if(!teamInfo || teamInfo.owner) throw new Error('Waiting for the team host')
        const codes=teamInfo.assistants
        const selected=teamSlot===TEAM_AGG_SLOT?(codes.includes(runModel.assistantCode??'')?runModel.assistantCode:teamInfo.leader):teamSlot.split('#')[0]
        const addressed=text.match(/^\[slot:([^#\]]+)#\d+\]/)?.[1]
        const code=addressed??mentionedAssistant?.code??selected??codes[0]
        if(!codes.length) await post('/api/ai-cowork/threads/'+activeThreadId+'/messages',{content:text,replyToId:pendingReply?.id})
        else await post('/api/channels/'+activeThreadId+'/action',{op:'owner_turn',code,text,reply:pendingReply?.id,others:mentions.map(m=>m.id)})
        await post('/api/channels/'+activeThreadId+'/action',{op:'sync'})
        const rows=await listChatMessages(activeThreadId)
        if(threadRef.current===activeThreadId){setMessages(rows);setReplyTarget(null)}
      }catch(e){setStatusError(String(e));if(!String(e).includes("Message posted."))setComposerText(text)}
      return
    }
    setReplyTarget(null);

    const runMode = /^\/plan\s+/i.test(text) ? 'plan' : execMode;
    if (runMode !== execMode) setExecMode(runMode);
    let tid = activeThreadId;
    const isNewThread = !tid;
    const activityAt = new Date().toISOString();
    const previewSnippet = text.replace(/\s+/g, ' ').slice(0, 120);
    const tempUserMsgId = 'u-' + Date.now();
    // Show the user's message immediately (0ms) even before createThread returns,
    // so New Conversation never blanks out while waiting for the server.
    setMessages((prev) => [
      ...prev,
      {
        id: tempUserMsgId,
        threadId: tid || '__pending__',
        senderType: 'user',
        senderName: 'User',
        content: text,
        status: 'sent',
        replyToId: pendingReply?.id ?? null,
        createdAt: activityAt,
      },
    ]);
    if (!tid) {
      if (serverOnline) {
        const cleanInitialTitle = text
          .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
          .replace(/@pasted-image[^\s]*/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 48);
        const created = await vcoreApi.createThread({
          title: cleanInitialTitle || 'New conversation',
          assistantCode: runModel.assistantCode,
          projectId: pendingProjectId ?? undefined,
          workspaceKey: pendingWorkspaceKey ?? undefined,
          settings: {
            modelId: runModel.providerId ?? null,
            thinking: runModel.thinkingLevel ?? null,
            mode: runMode,
            permissionMode: permMode,
            assistantCode: runModel.assistantCode,
          },
        });
        tid = created.id;
        setThreads((prev) => [created, ...prev]);
        setMessages((prev) =>
          prev.map((m) => (m.id === tempUserMsgId ? { ...m, threadId: created.id } : m)),
        );
        setActiveThreadId(created.id);
        setPendingProjectId(null);
        setPendingWorkspaceKey(null);
      } else {
        tid = 'local-preview';
        setMessages((prev) =>
          prev.map((m) => (m.id === tempUserMsgId ? { ...m, threadId: 'local-preview' } : m)),
        );
        setActiveThreadId(tid);
      }
    }

    setThreads((prev) =>
      prev.map((t) =>
        t.id === tid
          ? {
              ...t,
              lastMessageAt: activityAt,
              lastMessageSender: authUser?.displayName || authUser?.username || 'User',
              lastMessagePreview: previewSnippet,
            }
          : t,
      ),
    );

    if (serverOnline && tid !== 'local-preview') {
      // Backfill threads created before per-thread selection existed (or any
      // drift): remember what this run actually uses so the next visit to the
      // thread restores it.
      const cur = (threads.find((t) => t.id === tid)?.settingsJson ?? {}) as Record<string, unknown>;
      const moved =
        (typeof cur.modelId === 'string' ? cur.modelId : '') !== (runModel.providerId ?? '') ||
        (typeof cur.thinking === 'string' ? cur.thinking : '') !== (runModel.thinkingLevel ?? '') ||
        (typeof cur.mode === 'string' ? cur.mode : '') !== runMode ||
        (typeof cur.permissionMode === 'string' ? cur.permissionMode : '') !== permMode ||
        (typeof cur.assistantCode === 'string' ? cur.assistantCode : '') !== runModel.assistantCode;
      if (moved) {
        void saveThreadSettings(tid, {
          modelId: runModel.providerId ?? null,
          thinking: runModel.thinkingLevel ?? null,
          mode: runMode,
          permissionMode: permMode,
          assistantCode: runModel.assistantCode,
        });
      }
      setIsStreaming(true);
      setStreamingThreads((prev) => ({ ...prev, [tid!]: true }));
      if (isNewThread) {
        // Wait for the thread socket to connect and join `thread:{tid}` before
        // starting the run so early streaming/thinking/tool events are never missed.
        await waitForThreadSocket(tid, 1200);
      }
      try {
        await vcoreApi.runAgent(tid, {
          prompt: text,
          teamAssistants:activeThread?.threadType==='team'?Array.from(new Set(mentions.map(m=>m.id))).slice(1):undefined,
          ...runModel,
          mode: runMode,
          permissionMode: permMode,
          replyToId: pendingReply?.id || undefined,
        });
      } catch (e) {
        setIsStreaming(false);
        setStreamingThreads((prev) => ({ ...prev, [tid!]: false }));
        setStatusError(e instanceof Error ? e.message : 'Failed to start agent run');
      }
    }
  }

  async function handleStop() {
    if (activeThreadId && serverOnline) {
      await vcoreApi.stopAgent(activeThreadId);
      setIsStreaming(false);
      setStreamingThreads((prev) => ({ ...prev, [activeThreadId]: false }));
      setWaitingThreads((prev) => ({ ...prev, [activeThreadId]: false }));
      // Stopping the run discards the pending question as well.
      setPendingQuestion(null);
      // Re-read persisted rows so a cancelled tool call (marked stopped on the
      // server) replaces its live "running" chip immediately. A second read
      // covers the brief window while the server finalizes the cancelled step.
      const stopThreadId = activeThreadId;
      const refreshAfterStop = () => {
        const fetchStartedAt = Date.now();
        listChatMessages(stopThreadId)
          .then((msgs) => {
            if (msgs && threadRef.current === stopThreadId) {
              setMessages((prev) => mergeFetchedMessages(prev, msgs, stopThreadId, fetchStartedAt));
              if (!streamingThreadsRef.current[stopThreadId]) {
                setLiveTools({});
              }
            }
          })
          .catch(() => {});
      };
      refreshAfterStop();
      window.setTimeout(refreshAfterStop, 700);
    }
  }

  async function refreshThreads() {
    try {
      setThreads(await vcoreApi.listThreads());
    } catch {
      // transient failure: keep the current list
    }
  }

  async function handleEditMessage(messageId: string, content: string): Promise<boolean> {
    if (!activeThreadId || !serverOnline) return false;
    setStatusError(null);
    try {
      const updated = await vcoreApi.editMessage(activeThreadId, messageId, content);
      setMessages((prev) => prev.map((m) => (m.id === updated.id ? { ...m, ...updated } : m)));
      return true;
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : 'Failed to edit message');
      return false;
    }
  }

  async function handleDeleteMessages(
    messageIds: string[],
    scope: 'me' | 'everyone',
  ): Promise<boolean> {
    if (!activeThreadId || !serverOnline || messageIds.length === 0) return false;
    setStatusError(null);
    try {
      const res = await vcoreApi.deleteMessages(activeThreadId, messageIds, scope);
      const removedSet = new Set(res.removedIds ?? []);
      const softSet = new Set(res.softDeletedIds ?? []);
      const deletedTs = res.deletedAt || new Date().toISOString();
      setMessages((prev) =>
        prev
          .filter((m) => !removedSet.has(m.id))
          .map((m) =>
            softSet.has(m.id)
              ? Object.assign({}, m, {
                  content: 'This message was deleted.',
                  contentType: 'text',
                  deletedAt: deletedTs,
                  toolCallsJson: null,
                  metadataJson: null,
                })
              : m,
          ),
      );
      void refreshThreads();
      return true;
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : 'Failed to delete message');
      return false;
    }
  }

  async function handleUndoMessage(messageId: string, revertFiles = true) {
    if (!activeThreadId || !serverOnline) return;
    const threadId = activeThreadId;
    setStatusError(null);
    let targetId = messageId;
    const targetText = messages.find((m) => m.id === messageId)?.content ?? '';
    const originalIdx = messages.findIndex((m) => m.id === messageId);
    if (activeStreaming) {
      try {
        await vcoreApi.stopAgent(threadId);
      } catch {
        // best-effort interrupt
      }
      setIsStreaming(false);
      setStreamingThreads((prev) => ({ ...prev, [threadId]: false }));
      await new Promise((r) => setTimeout(r, 300));
    }
    // An optimistic user row still carries the temporary `u-...` id; resolve
    // it to the persisted row before asking the server to cut the tail.
    if (targetId.startsWith('u-')) {
      try {
        const persisted = await listChatMessages(threadId);
        const known = new Set(messages.map((m) => m.id));
        const pending = persisted.filter((m) => !known.has(m.id));
        const match =
          pending.find((m) => m.senderType === 'user' && m.content === targetText) ||
          findLastMatching(persisted, (m) => m.senderType === 'user' && m.content === targetText);
        if (match) targetId = match.id;
      } catch {
        // fall through: the API will report if the id is unknown
      }
    }
    if (originalIdx >= 0) setMessages((prev) => prev.slice(0, originalIdx));
    try {
      const res = await vcoreApi.undoMessage(threadId, targetId, revertFiles);
      setRedoItem({ threadId, text: res.revertedMessage?.content ?? '' });
      if (res.revertedMessage?.content) {
        setComposerText(res.revertedMessage.content);
      }
      setReplyTarget(null);
      setLiveTools({});
      const [msgs, ctx] = await Promise.all([
        listChatMessages(threadId).catch(() => null),
        vcoreApi.getThreadContext(threadId).catch(() => null),
      ]);
      if (msgs) setMessages(msgs);
      if (ctx) setThreadContext(ctx);
      void refreshThreads();
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : 'Failed to undo message');
      listChatMessages(threadId).then(setMessages).catch(() => undefined);
    }
  }

  function clearPendingRedo(threadId: string | null | undefined) {
    if (!threadId) return;
    if (redoItem?.threadId === threadId) {
      setRedoItem(null);
      if (serverOnline) {
        vcoreApi.dismissRedo(threadId).catch(() => {});
      }
    }
  }

  async function handleRedoMessage() {
    if (!redoItem || redoItem.threadId !== activeThreadId || !serverOnline) return;
    const threadId = activeThreadId;
    const prevText = redoItem.text;
    setRedoItem(null);
    setStatusError(null);
    try {
      const res = await vcoreApi.redoMessage(threadId);
      if (res.ok) {
        if (composerText.trim() === prevText.trim()) {
          setComposerText('');
        }
        const [msgs, ctx] = await Promise.all([
          listChatMessages(threadId).catch(() => null),
          vcoreApi.getThreadContext(threadId).catch(() => null),
        ]);
        if (msgs) setMessages(msgs);
        if (ctx) setThreadContext(ctx);
        setScrollToBottomSignal((n) => n + 1);
        void refreshThreads();
      }
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : 'Failed to redo message');
    }
  }

  /** `/clear` asks first; confirming clears the captured thread/channel. */
  function requestClearConversation() {
    const threadId = activeThreadId;
    const isTeam = activeIsTeam;
    if (isTeam && teamInfo && !teamInfo.owner) {
      setStatusError('Only the team owner can clear this channel.');
      return;
    }
    const label = activeThread?.title?.trim() || '';
    setClearConfirm({
      title: isTeam ? 'Clear team channel?' : 'Clear conversation?',
      message: isTeam
        ? label
          ? `Delete all messages in team channel "${label}" for everyone? This cannot be undone.`
          : 'Delete all messages in this team channel for everyone? This cannot be undone.'
        : label
          ? `Delete all messages in "${label}"? This cannot be undone.`
          : 'Delete all messages in this conversation? This cannot be undone.',
      run: async () => {
        setReplyTarget(null);
        setLiveTools({});
        if (threadId && serverOnline) {
          if (isTeam) {
            try {
              await post('/api/channels/' + threadId + '/action', { op: 'clear' });
            } catch (e) {
              setStatusError(
                e instanceof Error ? e.message : 'Only the team owner can clear this channel.',
              );
              return;
            }
          } else {
            await vcoreApi.clearThreadMessages(threadId).catch(() => undefined);
          }
          if (!threadRef.current || threadRef.current === threadId) {
            setMessages([]);
            setThreadContext(null);
          }
          void refreshThreads();
        } else {
          setMessages([]);
        }
      },
    });
  }

  /** Slash-command dispatcher for menu actions that touch App-level state. */
  async function runSlashCommand(key: string) {
    setStatusError(null);
    switch (key) {
      case 'theme':
      case 'pair':
        launchRoom(undefined);
        setSettingsSection(key === 'pair' ? 'pairing' : 'appearance');
        navigateTo('settings', activeThreadId);
        if (isMobile) setSidebarOpen(false);
        return;
      case 'schedule':
        if (activeThreadId) setScheduleModalThreadId(activeThreadId);
        else openAutomations();
        return;
      case 'context':
      case 'browser':
      case 'diff':
      case 'agents':
        setRightTab(key === 'diff' ? 'git' : key === 'agents' ? 'subagents' : key);
        setRightOpen(true);
        return;
      case 'new': {
        startFreshConversation();
        return;
      }
      case 'stop':
        await handleStop();
        return;
      case 'compact': {
        if (!activeThreadId || !serverOnline) return;
        try {
          await vcoreApi.compactThread(activeThreadId);
          setMessages(await listChatMessages(activeThreadId));
        } catch (e) {
          setStatusError(e instanceof Error ? e.message : 'Failed to compact conversation');
        }
        return;
      }
      case 'clear': {
        requestClearConversation();
        return;
      }
      case 'plan':
        setExecMode('plan');
        void saveThreadSettings(activeThreadId, { mode: 'plan' });
        return;
      case 'approve': {
        if (execMode !== 'plan') return;
        if (serverOnline && activeThreadId) await vcoreApi.approvePlan(activeThreadId);
        setExecMode('agent');
        void saveThreadSettings(activeThreadId, { mode: 'agent' });
        return;
      }
      case 'undo': {
        const lastUser = findLastMatching(messages, (m) => m.senderType === 'user');
        if (lastUser) await handleUndoMessage(lastUser.id);
        return;
      }
      case 'redo':
        await handleRedoMessage();
        return;
      default:
        return;
    }
  }

  async function handleForkMessage(messageId: string) {
    if (!activeThreadId || !serverOnline) return;
    setStatusError(null);
    try {
      const created = await vcoreApi.forkThread(activeThreadId, messageId);
      setThreads((prev) => [created, ...prev.filter((t) => t.id !== created.id)]);
      setPendingProjectId(null);
      setPendingWorkspaceKey(null);
      setReplyTarget(null);
      navigateTo('chat', created.id);
      void refreshThreads();
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : 'Failed to fork chat');
    }
  }

  async function handleForwardMessages(messageIds: string[], threadIds: string[], comment: string) {
    if (!activeThreadId || !serverOnline) return false;
    setStatusError(null);
    try {
      await vcoreApi.forwardMessages(activeThreadId, { threadIds, messageIds, comment });
      void refreshThreads();
      return true;
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : 'Failed to forward message');
      return false;
    }
  }

  async function handleWorkspaceChange(key: string | null) {
    if (!serverOnline) return;
    if (!activeThreadId) {
      if (key?.startsWith('remote:') || pendingProject) setPermMode(draftPermission(pendingProject, appPrefs.defaultPermMode, key));
      setPendingWorkspaceKey(key);
      return;
    }
    try {
      const updated = await vcoreApi.updateThread(activeThreadId, { workspaceKey: key ?? '' });
      const mode = updated.settingsJson?.permissionMode;
      if (threadRef.current === activeThreadId && (mode === 'auto' || mode === 'allow' || mode === 'ask' || mode === 'deny-readonly')) {
        setPermMode(mode);
      }
      setThreads((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      const info = await vcoreApi.getThreadWorkspace(activeThreadId).catch(() => null);
      setThreadWorkspace(info);
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : 'Failed to change workspace folder');
    }
  }

  const rightRailItems: Array<{ id: RightTab; label: string; icon: typeof Folder }> = [
    { id: 'context', label: 'Context', icon: ChartPie },
    { id: 'explorer', label: 'Explorer', icon: Folder },
    { id: 'search', label: 'Search (Ctrl+Shift+F)', icon: Search },
    { id: 'git', label: 'Git', icon: GitBranch },
    { id: 'browser', label: 'Dual Browser', icon: Globe },
    { id: 'terminal', label: 'Terminal & Run Task', icon: Terminal },
    { id: 'subagents', label: 'Subagents', icon: Bot },
    { id: 'knowledge', label: 'Project Knowledge', icon: BookMarked },
    { id: 'memory', label: 'Memory & Instruction', icon: BookOpen },
  ];

  function openAutomations() {
    launchRoom(undefined);
    writeRoomLaunch(null);
    setActiveRoom(null);
    setStudioTabReq({ tab: 'scheduler', nonce: Date.now() });
    navigateTo('studio', activeThreadId);
    if (isMobile) setSidebarOpen(false);
  }

  // Publish shortcut handlers only after React commits their render.
  useLayoutEffect(() => {
    globalShortcutActionsRef.current = {
      openAutomations,
      selectAdjacentThread: (delta) => {
        const visible = sortedCopy(
          threads.filter((t) => !(t.settingsJson as Record<string, unknown> | undefined)?.archived),
          (a, b) => {
            const ap = (a.settingsJson as Record<string, unknown> | undefined)?.pinned ? 1 : 0;
            const bp = (b.settingsJson as Record<string, unknown> | undefined)?.pinned ? 1 : 0;
            if (ap !== bp) return bp - ap;
            return (b.lastMessageAt || b.createdAt).localeCompare(a.lastMessageAt || a.createdAt);
          },
        );
        if (visible.length === 0) return;
        const idx = visible.findIndex((t) => t.id === activeThreadId);
        const nextIdx =
          idx < 0
            ? 0
            : (idx + delta + visible.length) % visible.length;
        navigateTo('chat', visible[nextIdx].id);
      },
      cycleRightTab: (delta) => {
        const order = rightRailItems.map((i) => i.id);
        if (!rightOpen) {
          setRightOpen(true);
          return;
        }
        const idx = order.indexOf(rightTab);
        const nextIdx = idx < 0 ? 0 : (idx + delta + order.length) % order.length;
        setRightTab(order[nextIdx]);
      },
      pinActiveThread: () => {
        if (!activeThreadId || !serverOnline) return;
        const cur = threads.find((t) => t.id === activeThreadId);
        if (!cur) return;
        const nextPinned = !(cur.settingsJson as Record<string, unknown> | undefined)?.pinned;
        void vcoreApi
          .updateThread(cur.id, { pinned: nextPinned })
          .then((updated) => {
            setThreads((prev) => prev.map((x) => (x.id === cur.id ? updated : x)));
            toast.info(nextPinned ? 'Conversation pinned' : 'Conversation unpinned');
          })
          .catch(() => {});
      },
      archiveActiveThread: () => {
        if (!activeThreadId || !serverOnline) return;
        const cur = threads.find((t) => t.id === activeThreadId);
        if (!cur) return;
        void vcoreApi
          .updateThread(cur.id, { archived: true })
          .then((updated) => {
            setThreads((prev) => prev.map((x) => (x.id === cur.id ? updated : x)));
            toast.info('Conversation archived');
          })
          .catch(() => {});
      },
      toggleMaximizeSidePanel: () => {
        if (!rightOpen) {
          setRightOpen(true);
          setRightExpanded(true);
        } else {
          setRightExpanded((v) => !v);
        }
      },
      toggleOverviewPanel: () => {
        if (rightOpen && rightTab === 'context') {
          setRightOpen(false);
        } else {
          setRightOpen(true);
          setRightTab('context');
          setRightExpanded(false);
        }
      },
      toggleTerminal: () => {
        if (rightOpen && rightTab === 'terminal') {
          setRightOpen(false);
        } else {
          setRightOpen(true);
          setRightTab('terminal');
          setRightExpanded(false);
        }
      },
      newTerminalTab: () => {
        setRightOpen(true);
        setRightTab('terminal');
        setRightExpanded(false);
        pendingTerminal.current = {thread:activeThreadId,count:pendingTerminal.current.thread===activeThreadId ? pendingTerminal.current.count+1 : 1};
        requestTerminal(n=>n+1);
      },
    };
  });

  function startFreshConversation(opts?: { projectId?: string | null; assistantCode?: string | null }) {
    const targetProject = opts?.projectId ? projects.find((p) => p.id === opts.projectId) ?? null : null;
    const nextAssistantCode =
      opts?.assistantCode ||
      (targetProject?.defaultAssistantCode && assistants.some((a) => a.code === targetProject.defaultAssistantCode)
        ? targetProject.defaultAssistantCode
        : undefined) ||
      assistants.find((a) => a.code === 'vcore-ai')?.code ||
      assistants[0]?.code ||
      'vcore-ai';
    const asst = assistants.find((a) => a.code === nextAssistantCode);
    const defaultProv =
      (asst?.defaultModelId ? providers.find((p) => p.id === asst.defaultModelId) : undefined) ||
      providers.find((p) => p.isDefault) ||
      providers[0];
    setSelectedAssistant(nextAssistantCode);
    if (defaultProv) setSelectedProviderId(defaultProv.id);
    setExecMode('agent');
    setPermMode(draftPermission(targetProject, appPrefs.defaultPermMode));
    setPendingProjectId(opts?.projectId ?? null);
    setPendingWorkspaceKey(null);
    setReplyTarget(null);
    setLiveTools({});
    setTodos([]);
    setNotes([]);
    setPlans([]);
    setThreadContext(null);
    setStatusError(null);
    setWorkspaceFiles([]);
    clearLastThread();
    navigateTo('chat', null);
    setFocusComposerSignal((n) => n + 1);
  }
  useLayoutEffect(() => {
    startFreshRef.current = startFreshConversation;
  });

  const canGoBack = navIndex > 0;
  const canGoForward = navIndex < navHistory.length - 1;

  function navigateTo(nextView: 'chat' | 'avatars' | 'studio' | 'settings', nextThreadId: string | null) {
    setViewMode(nextView);
    if (nextThreadId !== activeThreadId) {
      setActiveThreadId(nextThreadId);
      if (nextThreadId === null) setMessages([]);
    }
    setNavHistory((prev) => {
      const current = prev[navIndex];
      if (current && current.viewMode === nextView && current.threadId === nextThreadId) {
        return prev;
      }
      const next = [...prev.slice(0, navIndex + 1), { viewMode: nextView, threadId: nextThreadId }];
      setNavIndex(next.length - 1);
      return next;
    });
  }

  const navigateToRef = useCommittedRef(navigateTo);
  const setStatusErrorRef = useCommittedRef(setStatusError);
  const openRoomsRef = useCommittedRef(openRooms);
  const markThreadReadRef = useCommittedRef(markThreadRead);
  // Toast / browser-notification click → open the thread or room that produced
  // it. Rust re-emits the activation as `vcore:notification-activate` after
  // focusing the window; the web fallback dispatches the same event.
  useEffect(() => {
    const onActivate = (e: Event) => {
      const detail = (e as CustomEvent<{ threadId?: string; roomId?: string }>).detail;
      if (!detail) return;
      if (detail.threadId) {
        const id = detail.threadId;
        // The thread may not be in the list yet (a brand new one), so pull the
        // fresh list first and only then navigate - same shape as pilot-open.
        void vcoreApi.listThreads().then((rows) => {
          if (!rows.some((t) => t.id === id)) return;
          setThreads(rows);
          setPendingProjectId(null);
          setPendingWorkspaceKey(null);
          markThreadReadRef.current(id);
          navigateToRef.current('chat', id);
        }).catch(() => {});
        return;
      }
      if (detail.roomId) {
        const roomId = detail.roomId;
        const known = threadsRef.current.find((t) => t.id === roomId);
        openRoomsRef.current({
          id: roomId,
          name: known?.title,
          team: true,
        });
      }
    };
    window.addEventListener('vcore:notification-activate', onActivate);
    return () => window.removeEventListener('vcore:notification-activate', onActivate);
  }, [threadsRef, openRoomsRef, markThreadReadRef, navigateToRef]);
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__ || !profile?.id) return;
    const key = 'vcore.pilot.visible.' + profile.id;
    const publish = () => localStorage.setItem(key, viewMode === 'chat' ? activeThreadId ?? '' : '');
    publish();
    const open = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      void vcoreApi.listThreads().then(rows => {
        if (!rows.some(t => t.id === id && t.threadType === 'ai')) return;
        setThreads(rows);
        setPendingProjectId(null);
        setPendingWorkspaceKey(null);
        navigateToRef.current('chat', id);
      }).catch(() => setStatusErrorRef.current('Could not open the thread.'));
    };
    window.addEventListener('pilot-open-thread', open);
    const clear = () => localStorage.removeItem(key);
    window.addEventListener('pagehide', clear);
    return () => {
      window.removeEventListener('pilot-open-thread', open);
      window.removeEventListener('pagehide', clear);
      localStorage.removeItem(key);
    };
  }, [profile?.id, viewMode, activeThreadId, navIndex, navigateToRef, setStatusErrorRef]);

  function handleGoBack() {
    if (!canGoBack) return;
    const nextIdx = navIndex - 1;
    const target = navHistory[nextIdx];
    setNavIndex(nextIdx);
    setViewMode(target.viewMode);
    setActiveThreadId(target.threadId);
    if (target.threadId === null) setMessages([]);
  }

  function handleGoForward() {
    if (!canGoForward) return;
    const nextIdx = navIndex + 1;
    const target = navHistory[nextIdx];
    setNavIndex(nextIdx);
    setViewMode(target.viewMode);
    setActiveThreadId(target.threadId);
    if (target.threadId === null) setMessages([]);
  }
  useLayoutEffect(() => {
    navHistoryActionsRef.current = { back: handleGoBack, forward: handleGoForward };
  });

  function handleDragMouseDown(e: ReactMouseEvent<HTMLElement>) {
    if (!inTauri || e.button !== 0 || e.detail !== 1) return;
    if ((e.target as HTMLElement).closest('button, input, a, [role="button"]')) return;
    windowControls.startDragging().catch(() => undefined);
  }

  function handleDragDoubleClick(e: ReactMouseEvent<HTMLElement>) {
    if (!inTauri) return;
    if ((e.target as HTMLElement).closest('button, input, a, [role="button"]')) return;
    windowControls.toggleMaximize().then((v) => {
      if (typeof v === 'boolean') setIsMaximized(v);
    }).catch(() => undefined);
  }

  const activeThread = threads.find((t) => t.id === activeThreadId) || null;
  const rawActiveGoal = activeThread?.settingsJson?.activeGoal as ActiveGoalState | undefined;
  const activeGoal: ActiveGoalState | null =
    rawActiveGoal && typeof rawActiveGoal.objective === 'string' && rawActiveGoal.status === 'active'
      ? rawActiveGoal
      : null;
  const teamCanUse = !activeIsTeam || !teamInfo || teamInfo.owner || Boolean(teamInfo.canUse ?? teamInfo.write);
  const teamCanEditFiles = !activeIsTeam || !teamInfo || teamInfo.owner || Boolean(teamInfo.write);
  const teamCanRunTerminal = !activeIsTeam || !teamInfo || teamInfo.owner || Boolean(teamInfo.execute);
  const pendingProject = pendingProjectId ? projects.find((p) => p.id === pendingProjectId) || null : null;
  const workspaceInfoCurrent =
    activeThreadId && threadWorkspace?.threadId === activeThreadId ? threadWorkspace : null;
  const workspaceDisplayKey = activeThreadId
    ? workspaceInfoCurrent?.workspaceKey ?? activeThread?.workspaceKey ?? null
    : pendingWorkspaceKey ?? pendingProject?.defaultWorkspaceKey ?? null;
  const workspaceLocked = activeThreadId
    ? Boolean(workspaceInfoCurrent?.locked)
    : Boolean(pendingProject?.defaultWorkspaceKey);
  const workspaceProjectName = activeThreadId
    ? workspaceInfoCurrent?.projectName ?? null
    : pendingProject?.name ?? null;
  const workspaceResolvedPath = activeThreadId ? workspaceInfoCurrent?.path ?? null : null;
  // Open File / Reveal in File Explorer only work for files on THIS computer.
  // Live/remote workspaces (channel links, remote SSH agents) resolve files on
  // another machine, so those actions stay hidden there.
  const workspaceIsLocal = Boolean(
    activeThreadId && serverOnline && workspaceInfoCurrent && !workspaceInfoCurrent.isRemote,
  );
  const workspaceThreads = threads.map((t) => ({
    id: t.id,
    title: t.title,
    workspaceKey: t.workspaceKey ?? null,
  }));
  const pickerProjectId = activeThreadId
    ? ((activeThread?.settingsJson as Record<string, unknown> | undefined)?.projectId as string | undefined)
    : pendingProjectId ?? undefined;
  const workspacePickerProps = {
    allowRemote: (!activeThreadId || activeThread?.threadType === 'ai') && !activeThread?.settingsJson?.desktopAgent && !activeThread?.settingsJson?.roomThreadFor,
    value: workspaceDisplayKey,
    onChange: handleWorkspaceChange,
    threads: workspaceThreads,
    currentThreadId: activeThreadId,
    variant: (!activeThreadId && pendingProjectId ? 'project' : 'chat') as 'chat' | 'project',
    locked: activeIsTeam || !!activeThread?.settingsJson?.desktopAgent || !!activeThread?.settingsJson?.roomThreadFor,
    lockedProjectName: workspaceProjectName,
    resolvedPath: workspaceResolvedPath,
    projectName: projects.find((p) => p.id === pickerProjectId)?.name ?? workspaceProjectName,
    projectDefaultFolder: projects.find((p) => p.id === pickerProjectId)?.defaultWorkspaceKey ?? null,
    projectFolders: projects.find((p) => p.id === pickerProjectId)?.workspaceFolders ?? [],
    disabled: !serverOnline,
  };

  const [headerProject,setHeaderProject]=useState<ProjectDto|null>(null);
  const onPatchThread: React.ComponentProps<typeof SessionSidebar>['onPatchThread'] = async (id, patch) => {
    const updated = await vcoreApi.updateThread(id, patch);
    setThreads((prev) => prev.map((x) => (x.id === id ? updated : x)));
  };
  const onDeleteThread: React.ComponentProps<typeof SessionSidebar>['onDeleteThread'] = async (id) => {
    await vcoreApi.deleteThread(id);
    if (readLastThread() === id) clearLastThread();
    clearThreadPanel(id);
    setThreads((prev) => prev.filter((x) => x.id !== id));
    if (activeThreadId === id) {
      startFreshConversation();
    }
  };
  const onUpdateProject: React.ComponentProps<typeof SessionSidebar>['onUpdateProject'] = async (id, payload) => {
    const updated = await vcoreApi.updateProject(id, payload);
    if (pendingProjectId === id) {
      setPendingWorkspaceKey(null);
      setPermMode(draftPermission(updated, appPrefs.defaultPermMode));
    }
    void refreshThreads();
    setProjects((prev) => prev.map((x) => (x.id === id ? updated : x)));
  };
  const onProjectDetected: React.ComponentProps<typeof SessionSidebar>['onProjectDetected'] = (updated) => {
    setProjects((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
  };
  const activeThreadTitle = (() => {
    const t = threads.find((x) => x.id === activeThreadId);
    if (t) {
      if (t.threadType === 'direct') {
        return t.peerDisplayName?.trim() || t.peerUsername?.trim() || t.title.replace(/^DM\s*[·-]\s*/i, '').trim() || t.title;
      }
      return t.title;
    }
    return viewMode === 'chat'
      ? 'New Conversation'
      : viewMode === 'avatars'
        ? 'Avatar Studio'
        : viewMode === 'studio'
          ? 'VCORE AI Studio'
          : 'Settings';
  })();

  const activeProvider =
    providers.find((p) => p.id === selectedProviderId) ||
    providers.find((p) => p.isDefault) ||
    providers[0] ||
    null;
  const contextLimit =
    activeProvider?.effectiveContextWindow ?? activeProvider?.contextWindow ?? 0;
  const contextModelLabel = activeProvider
    ? `${activeProvider.providerType} / ${activeProvider.modelId}`
    : null;
  const contextUsage =
    threadContext && activeThreadId && threadContext.threadId === activeThreadId
      ? {
          inputTokens: threadContext.usage.inputTokens,
          outputTokens: threadContext.usage.outputTokens,
          reasoningTokens: threadContext.usage.reasoningTokens,
          cachedReadTokens: threadContext.usage.cachedReadTokens,
          cachedWriteTokens: threadContext.usage.cachedWriteTokens,
        }
      : null;

  const rightPanelAllowed = viewMode !== 'studio' && viewMode !== 'settings';
  const rightMaximized = rightPanelAllowed && rightOpen && rightExpanded;

  useMobileSwipe({
    enabled: isMobile,
    sidebarOpen,
    rightOpen,
    rightAllowed: rightPanelAllowed,
    previewOpen,
    onOpenSidebar: () => setSidebarOpen(true),
    onCloseSidebar: () => setSidebarOpen(false),
    onOpenRight: () => setRightOpen(true),
    onCloseRight: () => {
      setRightExpanded(false);
      setRightOpen(false);
    },
  });

  // Maximize / restore right panel with one spring driving the layout:
  // main flex-grow 1-m, docked right panel grows from rightWidth to full width,
  // its inner box switches to 100% so content expands with it, sidebar &
  // preview collapse through their own springs on the same target change.
  useLayoutEffect(() => {
    const reduced = prefersReducedMotion();
    const applyMax = (raw: number) => {
      const m = Math.min(1, Math.max(0, raw));
      const main = mainRef.current;
      if (main) {
        if (m <= 0.0005) {
          main.style.flexGrow = '';
          main.style.minWidth = '';
          main.style.overflow = '';
          main.removeAttribute('aria-hidden');
          (main as HTMLElement & { inert: boolean }).inert = false;
        } else {
          main.style.flexGrow = String(1 - m);
          main.style.minWidth = `${320 * (1 - m)}px`;
          main.style.overflow = 'hidden';
          const hidden = m > 0.5;
          if (hidden) main.setAttribute('aria-hidden', 'true');
          else main.removeAttribute('aria-hidden');
          (main as HTMLElement & { inert: boolean }).inert = hidden;
        }
      }
      const rw = rightPanelWrapRef.current;
      if (rw) {
        rw.style.flexGrow = m <= 0.0005 ? '' : String(m);
        rw.style.minWidth = m > 0.0005 ? '0px' : '';
      }
      const ri = rightPanelInnerRef.current;
      if (ri) {
        ri.style.width = m > 0.0005 ? '100%' : `${rightWidthForMaxRef.current}px`;
      }
    };
    const target = rightMaximized ? 1 : 0;
    let spring = maxSpringRef.current;
    if (!spring) {
      spring = Spring.fromDuration(0, PANEL_SPRING_DURATION, 0);
      maxSpringRef.current = spring;
    }
    if (!maxInitRef.current || reduced) {
      maxInitRef.current = true;
      if (maxRafRef.current !== null) {
        cancelAnimationFrame(maxRafRef.current);
        maxRafRef.current = null;
      }
      spring.snap(target);
      maxValueRef.current = target;
      applyMax(target);
      return;
    }
    spring.set(target);
    if (spring.resting) {
      maxValueRef.current = target;
      applyMax(target);
      return;
    }
    if (maxRafRef.current !== null) return;
    let last = performance.now();
    const frame = (ts: number) => {
      maxRafRef.current = null;
      const s = maxSpringRef.current;
      if (!s) return;
      const dt = Math.min(0.1, Math.max(0, (ts - last) / 1000));
      last = ts;
      const v = s.step(dt);
      maxValueRef.current = v;
      applyMax(v);
      if (s.resting) {
        maxValueRef.current = target;
        applyMax(s.target);
        return;
      }
      maxRafRef.current = requestAnimationFrame(frame);
    };
    maxRafRef.current = requestAnimationFrame(frame);
  }, [rightWidthForMaxRef, rightMaximized, rightPanelAllowed, rightOpen]);

  useEffect(
    () => () => {
      if (maxRafRef.current !== null) {
        cancelAnimationFrame(maxRafRef.current);
        maxRafRef.current = null;
      }
    },
    []
  );

  /**
   * Open a workspace file in the Preview panel. Chat prose often names files by
   * bare basename ("wide-test.png") while they live in a subfolder
   * (.vcore/generated/...): resolve the name to the real workspace path first,
   * otherwise the preview opens a nonexistent root path and shows a broken
   * image. Falls back to the given path when nothing resolves.
   */
  const openPreviewFile = (path: string, threadIdOverride?: string | null) => {
    const tid = threadIdOverride || activeThreadId;
    setPreviewThreadOverride(threadIdOverride || null);
    if (!tid || !serverOnline || !path) {
      setPreviewTarget({ kind: 'file', path }, tid);
      setPreviewOpen(true);
      return;
    }
    void vcoreApi
      .fsResolve(tid, path)
      .then((res) => setPreviewTarget({ kind: 'file', path: res?.path || path }, tid))
      .catch(() => setPreviewTarget({ kind: 'file', path }, tid))
      .finally(() => setPreviewOpen(true));
  };

  const handleFileContextMenu = (event: ReactMouseEvent<HTMLElement>, path: string) => {
    if (!workspaceIsLocal || !path) return;
    event.preventDefault();
    event.stopPropagation();
    setLocalFileMenu({ x: event.clientX, y: event.clientY, path });
  };

  const runLocalFileMenuAction = (path: string, action: 'open' | 'reveal') => {
    const tid = activeThreadId;
    if (!tid || !workspaceIsLocal) return;
    const task = action === 'open' ? openFileOnComputer(tid, path) : revealFileOnComputer(tid, path);
    void task.catch((e: unknown) => {
      const fallback = action === 'reveal' ? 'Could not open File Explorer.' : 'Could not open file.';
      toast.error(e instanceof Error && e.message ? e.message : fallback);
    });
  };

  const revealFileInExplorerPanel = (path: string) => {
    setLocalFileMenu(null);
    setRightOpen(true);
    setRightTab('explorer');
    setRightExpanded(false);
    setRevealRequest({ path, nonce: Date.now() });
  };

  /**
   * The real chat component for the active thread. `compact` is the Rooms
   * side-panel variant (Cowork web `ChatView variant="floating"` parity):
   * the same messages, streaming, attachments and mentions, tighter.
   */
  const mentionableChannels = useMemo<ChannelMentionTarget[]>(() => {
    const out: ChannelMentionTarget[] = [];
    const seenSources = new Set<string>();
    const seenNames = new Set<string>();
    for (const r of sidebarRooms) {
      const name = r.name.trim();
      if (!name) continue;
      if (r.source) seenSources.add(r.source);
      seenNames.add(name.toLowerCase());
      out.push({
        id: r.id,
        name,
        kind: 'room',
        subtitle: r.kind === 'GENERAL' ? 'General Room' : r.kind === 'TEAM' ? 'Team Room' : 'Room',
        roomKind: r.kind,
        source: r.source,
        via: r.via,
      });
    }
    for (const t of threads) {
      if (t.settingsJson?.archived || t.settingsJson?.desktopAgent) continue;
      const isTeamThread = Boolean(
        t.threadType === 'team' || t.settingsJson?.teamChannel || t.settingsJson?.teamId,
      );
      if (!isTeamThread) continue;
      const title = (t.title || '').trim();
      if (!title || seenSources.has(t.id) || seenNames.has(title.toLowerCase())) continue;
      seenSources.add(t.id);
      seenNames.add(title.toLowerCase());
      out.push({
        id: t.id,
        name: title,
        kind: 'team',
        subtitle: 'Team Channel',
        threadId: t.id,
      });
    }
    for (const t of threads) {
      if (t.settingsJson?.archived || t.settingsJson?.desktopAgent) continue;
      if (seenSources.has(t.id)) continue;
      const isDm = t.threadType === 'direct' || Boolean(t.peerUserId);
      const isSpace = t.threadType === 'space' || Boolean(t.settingsJson?.isSpace);
      const title = (
        (isDm ? t.peerDisplayName || t.peerUsername || t.title : t.title) || ''
      ).trim();
      if (!title || seenNames.has(title.toLowerCase())) continue;
      seenNames.add(title.toLowerCase());
      out.push({
        id: t.id,
        name: title,
        kind: 'thread',
        subtitle: isDm ? 'Direct Message' : isSpace ? 'Space' : 'Thread',
        threadId: t.id,
      });
    }
    return out;
  }, [sidebarRooms, threads]);

  const handleOpenMentionedChannel = (ch: ChannelMentionTarget) => {
    if (ch.kind === 'room') {
      if (ch.roomKind === 'GENERAL') {
        openRooms({ general: true });
      } else {
        openRooms({
          id: ch.id,
          name: ch.name,
          via: ch.via,
          team: ch.roomKind === 'TEAM',
          source: ch.source,
        });
      }
      return;
    }
    if (ch.threadId) {
      setPendingProjectId(null);
      setPendingWorkspaceKey(null);
      navigateTo('chat', ch.threadId);
    }
  };

  // These views group messages across the entire session.
  useEffect(() => {
    if (!activeThreadId || olderThread !== activeThreadId) return;
    if (!(rightOpen && rightTab === 'subagents') &&
        !(activeIsTeam && (teamViewMode !== 'single' || teamSlot !== TEAM_AGG_SLOT))) return;
    historyWindows.current.set(activeThreadId, 0);
    const started = Date.now();
    void listChatMessages(activeThreadId).then(rows => {
      if (threadRef.current === activeThreadId)
        setMessages(prev => mergeFetchedMessages(prev, rows, activeThreadId, started));
    }).catch(() => {});
  }, [activeThreadId, olderThread, rightOpen, rightTab, activeIsTeam, teamViewMode, teamSlot,
      listChatMessages, threadRef, mergeFetchedMessages]);

  async function expandHistory(all: boolean) {
    const id = activeThreadId;
    if (!id) return;
    const size = historyWindows.current.get(id) ?? 100;
    historyWindows.current.set(id, all || !size ? 0 : Math.max(size, messages.length) + 100);
    const started = Date.now();
    const rows = await listChatMessages(id);
    if (threadRef.current === id) setMessages(prev => mergeFetchedMessages(prev, rows, id, started));
  }

  function renderChatStage(compact: boolean) {
    return (
            <ChatStage indexedHistory={!activeIsTeam || teamSlot === TEAM_AGG_SLOT} loadHistory={activeThreadId && olderThread === activeThreadId ? expandHistory : undefined} compact={compact} teamChannel={activeIsTeam}
              isDirect={activeIsDirect}
              isSpace={activeIsSpace}
              peerUser={activeDirectPeer}
              users={users}
              onOpenEditTeam={() => setTeamEditOpen(true)}
              threadId={activeThreadId}
              messages={(() => {
                if (!activeIsTeam || teamSlot === TEAM_AGG_SLOT) return messages;
                const slots = buildTeamMemberSlots(channelAssistants, teamInfo?.assistants ?? [], teamInfo?.leader ?? null, teamInfo?.leaderSlot, teamInfo?.slotNames);
                const slot = slots.find((s) => s.slotId === teamSlot);
                if (!slot) return messages;
                const dupCount = slots.filter((s) => s.code === slot.code).length;
                return filterMessagesForSlot(messages, slot, dupCount).map((m) =>
                  m.senderType === 'user' && m.content?.startsWith('[slot:')
                    ? Object.assign({}, m, { content: m.content.replace(/^\[slot:[^\]]+\]\s*/i, '') })
                    : m,
                );
              })()}
              currentUser={authUser || users[0] || null}
              liveTools={liveTools}
              liveFocus={activeThreadId ? liveFocusByThread[activeThreadId] : undefined}
              channels={mentionableChannels}
              onOpenChannel={handleOpenMentionedChannel}
              assistants={channelAssistants}
              selectedAssistant={selectedAssistant}
              onSelectAssistant={(code) => {
                setSelectedAssistant(code);
                void saveThreadSettings(activeThreadId, { assistantCode: code });
              }}
              onStartNewChatWithAssistant={(code) => {
                startFreshConversation({ assistantCode: code });
              }}
              providers={providers}
              selectedProviderId={activeProvider?.id ?? ''}
              onSelectProviderId={(p, level) => {
                setSelectedProviderId(p.id);
                const key = modelKey(p);
                const effective =
                  level ?? effortFor(profileFor(p, profiles), efforts[key], p.thinkingLevel) ?? '';
                if (level) setEfforts(prev => ({ ...prev, [key]: level }));
                void saveThreadSettings(activeThreadId, {
                  modelId: p.id,
                  thinking: effective || null,
                });
              }}
              execMode={execMode}
              onExecModeChange={(m) => {
                setExecMode(m);
                void saveThreadSettings(activeThreadId, { mode: m });
              }}
              permMode={permMode}
              onPermModeChange={(m) => {
                setPermMode(m);
                void saveThreadSettings(activeThreadId, { permissionMode: m });
              }}
              profiles={profiles}
              efforts={efforts}
              composerText={composerText}
              workspaceFiles={workspaceFiles}
              onRemoveWorkspaceFile={path => setWorkspaceFiles(files => files.filter(file => file !== path))}
              onComposerTextChange={setComposerText}
              isStreaming={activeStreaming}
              commandQueue={commandQueue.map(item => item.text)}
              sideQuestion={activeSideQuestion}
              onDismissSideQuestion={() => {
                const key = activeThreadId || '_global';
                setSideQuestionByThread((prev) => ({ ...prev, [key]: null }));
              }}
              onContinueSideQuestionAsNewChat={async () => {
                const key = activeThreadId || '_global';
                const sq = sideQuestionByThread[key];
                if (!sq || sq.loading || !sq.answer) return;
                const cleanTitle = sq.question.replace(/\s+/g, ' ').trim().slice(0, 64) || 'New Conversation';
                const assistant = assistants.find((a) => a.code === selectedAssistant);
                const settings: Record<string, string | null> = {
                  mode: execMode,
                  permissionMode: permMode,
                };
                if (activeProvider?.id) settings.providerId = activeProvider.id;
                const wsPath = typeof activeThread?.settingsJson?.workspacePath === 'string'
                  ? activeThread.settingsJson.workspacePath
                  : undefined;
                const projId = typeof activeThread?.settingsJson?.projectId === 'string'
                  ? activeThread.settingsJson.projectId
                  : undefined;
                if (wsPath) settings.workspacePath = wsPath;
                if (projId) settings.projectId = projId;
                try {
                  const created = await vcoreApi.createThread({
                    title: cleanTitle,
                    threadType: 'ai',
                    assistantCode: selectedAssistant || undefined,
                    projectId: projId,
                    settings,
                  });
                  const userMsg = await vcoreApi.postMessage(created.id, {
                    content: sq.question,
                    senderType: 'user',
                    metadataJson: { fromBtw: true },
                  });
                  const assistantMsg = await vcoreApi.postMessage(created.id, {
                    content: sq.answer,
                    senderType: 'assistant',
                    senderName: assistant?.name || 'Assistant',
                    metadataJson: {
                      fromBtw: true,
                      ...(sq.model ? { model: sq.model } : {}),
                    },
                  });
                  setSideQuestionByThread((prev) => ({ ...prev, [key]: null }));
                  setThreads((prev) => [created, ...prev.filter((t) => t.id !== created.id)]);
                  setMessages([userMsg, assistantMsg]);
                  navigateTo('chat', created.id);
                  toast.success('Continued /btw in a new conversation.');
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : 'Failed to continue in a new conversation.');
                }
              }}
              activeGoal={activeGoal}
              onStopGoal={() => {
                void handleSend('/goal stop', undefined, { bypassQueue: true });
              }}
              onClearQueue={() => setCommandQueue([])}
              onRemoveQueued={(idx) => setCommandQueue((q) => q.filter((_, i) => i !== idx))}
              onEditQueued={(idx) => {
                const target = commandQueue[idx];
                if (!target) return;
                setCommandQueue((q) => q.filter((_, i) => i !== idx));
                setComposerText(target.text);
              }}
              onSendQueuedNow={async (idx) => {
                const target = commandQueue[idx];
                if (!target) return;
                // Move target to the front of queue and stop current stream so the effect sends it next
                setCommandQueue((q) => [target, ...q.filter((_, i) => i !== idx)]);
                if (activeStreaming) {
                  await handleStop();
                }
              }}
              todos={todosDismissed ? [] : todos}
              onTodoItemAction={async (td, action, note) => {
                if (!activeThreadId || !serverOnline) return;
                if (action === 'delete') {
                  setTodos((prev) => prev.filter((x) => x.id !== td.id));
                  await req(`/api/ai-cowork/threads/${activeThreadId}/knowledge/todos/${td.id}`, { method: 'DELETE' }).catch(() => {});
                } else {
                  const next = action === 'complete';
                  setTodos((prev) => prev.map((x) => (x.id === td.id ? { ...x, completed: next, note: note.trim() || x.note, noteBy: note.trim() ? 'user' : x.noteBy } : x)));
                  await vcoreApi.patchTodo(activeThreadId, td.id, next, note.trim() || undefined).catch(() => {});
                }
                if (note.trim()) {
                  await vcoreApi
                    .createNote(activeThreadId, `[Todo ${action}] ${td.text.replace(/^\[in_progress\]\s*/, '')}: ${note.trim()}`)
                    .catch(() => {});
                }
              }}
              onClearTodos={async () => {
                if (!activeThreadId || !serverOnline) return;
                const currentTodos = [...todos];
                setTodos([]);
                await Promise.all(
                  currentTodos.map((td) =>
                    req(`/api/ai-cowork/threads/${activeThreadId}/knowledge/todos/${td.id}`, { method: 'DELETE' }).catch(() => {}),
                  ),
                );
              }}
              onDismissTodos={() => {
                if (activeThreadId) {
                  const sig = todoSignature(todos);
                  const next = { ...dismissedTodoSigs, [activeThreadId]: sig };
                  setDismissedTodoSigs(next);
                  try {
                    localStorage.setItem('vcore.todoDismissedSigs', JSON.stringify(next));
                  } catch {
                    /* private mode / quota */
                  }
                }
              }}
              isTeam={activeIsTeam}
              teamInfo={teamInfo}
              teamActiveSlot={teamSlot}
              teamRunningSlotId={activeThreadId ? (runningTeamSlotByThread[activeThreadId] ?? null) : null}
              pendingQuestion={pendingQuestion}
              onAnswerQuestion={async (questionId, answers) => {
                if (!activeThreadId) return;
                setPendingQuestionByThread((prev) => ({ ...prev, [activeThreadId]: null }));
                setWaitingThreads((prev) => ({ ...prev, [activeThreadId]: false }));
                try {
                  await vcoreApi.replyQuestion(activeThreadId, questionId, answers);
                } catch (e) {
                  console.error('Failed to reply to question:', e);
                }
              }}
              onDismissQuestion={async (questionId) => {
                if (!activeThreadId) return;
                setPendingQuestionByThread((prev) => ({ ...prev, [activeThreadId]: null }));
                setWaitingThreads((prev) => ({ ...prev, [activeThreadId]: false }));
                try {
                  await vcoreApi.dismissQuestion(activeThreadId, questionId);
                } catch (e) {
                  console.error('Failed to dismiss question:', e);
                }
              }}
              statusError={statusError}
              scrollToBottomSignal={scrollToBottomSignal}
              focusComposerSignal={focusComposerSignal}
              tokenUsage={contextUsage}
              onOpenContextPanel={() => {
                setRightOpen(true);
                setRightTab('context');
              }}
              onSend={(override) => {
                if (activeIsTeam && !teamCanUse) {
                  setSilentTeam(activeThreadId);
                  void handleSend(override);
                  return;
                }
                if (activeIsTeam && activeThreadId) {
                  const slots = buildTeamMemberSlots(
                    channelAssistants,
                    teamInfo?.assistants ?? [],
                    teamInfo?.leader ?? null,
                    teamInfo?.leaderSlot,
                    teamInfo?.slotNames,
                  );
                  const targetSlot =
                    teamSlot !== TEAM_AGG_SLOT
                      ? slots.find((s) => s.slotId === teamSlot)
                      : slots.find((s) => s.isLeader) ?? slots[0];
                  if (targetSlot) {
                    setRunningTeamSlotByThread((prev) => ({ ...prev, [activeThreadId]: targetSlot.slotId }));
                  }
                  if (teamSlot !== TEAM_AGG_SLOT && targetSlot) {
                    const dupCount = slots.filter((s) => s.code === targetSlot.code).length;
                    if (dupCount > 1) {
                      const raw = (override ?? composerText).trim();
                      if (raw && !raw.startsWith('/')) {
                        if (!override) setComposerText('');
                        void handleSend(`[slot:${targetSlot.slotId}] ${raw}`);
                        return;
                      }
                    }
                  }
                }
                void handleSend(override);
              }}
              onStop={handleStop}
              onSlashCommand={(key) => runSlashCommand(key)}
              skills={skills}
              onApprovePlan={async () => {
                if (serverOnline && activeThreadId) await vcoreApi.approvePlan(activeThreadId);
                setExecMode('agent');
                void saveThreadSettings(activeThreadId, { mode: 'agent' });
              }}
              onOpenChange={(path,patch,id) => {
                setPreviewTarget({ kind: 'tool-diff', path, patch, id });
                setPreviewOpen(true);
              }}
              onOpenFilePreview={(path) => {
                openPreviewFile(path);
              }}
              onFileContextMenu={workspaceIsLocal ? handleFileContextMenu : undefined}
              workspaceLocal={workspaceIsLocal}
              projectControl={
                !activeThreadId && !activeIsDirect && !activeIsSpace && projects.length > 0 ? (
                  <Combobox
                    size="pill"
                    searchable={projects.length > 5}
                    value={pendingProjectId ?? ''}
                    placeholder="No project"
                    searchPlaceholder="Search projects…"
                    title="Assign this new conversation to a project"
                    options={[
                      { value: '', label: 'No project', sublabel: 'Keep in AI Chat', icon: <FolderKanban size={12} /> },
                      ...projects.map((p) => ({
                        value: p.id,
                        label: p.name,
                        sublabel: p.defaultWorkspaceKey || undefined,
                        icon: <FolderKanban size={12} />,
                      })),
                    ]}
                    onChange={(nextId) => {
                      const pid = nextId || null;
                      const proj = pid ? projects.find((p) => p.id === pid) ?? null : null;
                      setPendingProjectId(pid);
                      setPendingWorkspaceKey(null);
                      setPermMode(draftPermission(proj, appPrefs.defaultPermMode));
                      if (proj?.defaultAssistantCode && assistants.some((a) => a.code === proj.defaultAssistantCode)) {
                        setSelectedAssistant(proj.defaultAssistantCode);
                      }
                    }}
                  />
                ) : undefined
              }
              workspaceControl={
                !activeIsDirect && !activeIsSpace ? <WorkspaceFootnote {...workspacePickerProps} appearance="pill" /> : undefined
              }
              onOpenSettings={() => setViewMode('settings')}
              capabilityOverrides={(() => {
                const s = (activeThread?.settingsJson ?? {}) as Record<string, unknown>;
                return {
                  enabledSkills: Array.isArray(s.enabledSkills) ? (s.enabledSkills as string[]) : null,
                  disabledSkills: Array.isArray(s.disabledSkills) ? (s.disabledSkills as string[]) : null,
                  enabledMcpIds: Array.isArray(s.enabledMcpIds) ? (s.enabledMcpIds as string[]) : null,
                  disabledMcpIds: Array.isArray(s.disabledMcpIds) ? (s.disabledMcpIds as string[]) : null,
                  disabledTools: Array.isArray(s.disabledTools) ? (s.disabledTools as string[]) : null,
                };
              })()}
              onChangeCapabilityOverrides={(patch) => {
                void saveThreadSettings(activeThreadId, patch as Record<string, unknown>);
              }}
              onResetCapabilities={() => {
                void saveThreadSettings(activeThreadId, {
                  enabledSkills: null,
                  disabledSkills: null,
                  enabledMcpIds: null,
                  disabledMcpIds: null,
                  disabledTools: null,
                });
              }}
              replyTarget={replyTarget}
              onReply={(m) => setReplyTarget(m)}
              onCancelReply={() => setReplyTarget(null)}
              onEditMessage={handleEditMessage}
              onDeleteMessages={handleDeleteMessages}
              onUndoMessage={handleUndoMessage}
              canRedo={Boolean(redoItem && redoItem.threadId === activeThreadId)}
              onRedoMessage={handleRedoMessage}
              onForkMessage={handleForkMessage}
              onForwardMessages={handleForwardMessages}
              onOpenThread={(id) => {
                setPendingProjectId(null);
                setPendingWorkspaceKey(null);
                navigateTo('chat', id);
              }}
            />
    );
  }

  /**
   * The room's "chat to everyone" (studio_post rows, no cowork thread): the
   * SAME compact ChatStage as every other room panel, fed with the room's
   * posts (Cowork web RoomChatPanel parity - a room chat IS the floating
   * ChatView, never a second chat implementation). `plain` switches the
   * thread-only machinery off: this feed has no assistant, no runs, no undo.
   */
  function renderRoomFeed(feed: RoomFeed) {
    const me =
      authUser?.displayName || authUser?.username || users[0]?.displayName || users[0]?.username || '';
    const meKey = me.trim().toLowerCase();
    const roomMessages: MessageDto[] = feed.posts.map(([author, text, at], i) => {
      const authorKey = author.trim().toLowerCase();
      const matchedAsst = assistants.find(
        (a) => a.name.trim().toLowerCase() === authorKey || a.code.trim().toLowerCase() === authorKey,
      );
      if (matchedAsst) {
        return {
          id: `post-${i}-${at}`,
          threadId: '',
          senderType: 'assistant' as const,
          senderId: matchedAsst.code,
          senderName: author,
          content: text,
          status: 'sent',
          createdAt: at,
          metadataJson: null,
        };
      }
      const matchedUser = users.find(
        (u) =>
          (u.displayName && u.displayName.trim().toLowerCase() === authorKey) ||
          (u.username && u.username.trim().toLowerCase() === authorKey),
      );
      const isMe = authorKey === meKey;
      return {
        id: `post-${i}-${at}`,
        threadId: '',
        senderType: 'user' as const,
        senderId: matchedUser?.id,
        senderName: author,
        content: text,
        status: 'sent',
        createdAt: at,
        // Somebody else's post sits on the left under their name, like a team
        // channel message (`teamPeer`); mine stays the usual own bubble.
        metadataJson: isMe ? null : { teamPeer: true },
      };
    });
    return (
      <ChatStage
        compact
        plain
        placeholder={feed.placeholder}
        assetTeam={feed.assetTeam}
        uploadAttachment={feed.upload}
        roomMentions={feed.mentions}
        channels={mentionableChannels}
        onOpenChannel={handleOpenMentionedChannel}
        // Only `/clear` makes sense in a room's own feed, and only when the
        // viewer may manage the room - without `clear` the command is hidden.
        onSlashCommand={
          feed.clear
            ? (key) => {
                if (key !== 'clear') return;
                const clearFeed = feed.clear;
                setClearConfirm({
                  title: 'Clear room chat?',
                  message: "Delete all messages in this room's shared chat for everyone? This cannot be undone.",
                  run: async () => {
                    await clearFeed?.();
                  },
                });
              }
            : undefined
        }
        threadId={null}
        messages={roomMessages}
        liveTools={NO_LIVE_TOOLS}
        assistants={assistants}
        selectedAssistant=""
        onSelectAssistant={() => {}}
        providers={providers}
        selectedProviderId={activeProvider?.id ?? ''}
        onSelectProviderId={() => {}}
        execMode={execMode}
        onExecModeChange={setExecMode}
        permMode={permMode}
        onPermModeChange={setPermMode}
        profiles={profiles}
        efforts={efforts}
        composerText={composerText}
        workspaceFiles={[]}
        onRemoveWorkspaceFile={() => {}}
        onComposerTextChange={setComposerText}
        isStreaming={false}
        commandQueue={[]}
        onClearQueue={() => {}}
        pendingQuestion={null}
        onAnswerQuestion={() => {}}
        onDismissQuestion={() => {}}
        statusError={null}
        onSend={(override) => {
          const text = (override ?? composerText).trim();
          if (!text) return;
          if (!override) setComposerText('');
          void feed.onSend(text, { mode: execMode, permissionMode: permMode });
        }}
        onStop={() => {}}
        onApprovePlan={async () => {}}
        onOpenChange={() => {}}
        onOpenFilePreview={(path) => openPreviewFile(path, feed.workspaceThreadId ?? null)}
        onOpenSettings={() => setViewMode('settings')}
        replyTarget={null}
        onReply={() => {}}
        onCancelReply={() => {}}
        onUndoMessage={async () => {}}
        onForkMessage={async () => {}}
        onForwardMessages={async () => false}
        onOpenThread={() => {}}
        currentUser={authUser || users[0] || null}
        users={users}
      />
    );
  }

  /**
   * Rooms side panel bridge (Cowork web parity): the room's right panel hosts
   * the SAME ChatStage in compact mode and only decides WHICH thread it shows -
   * an assistant's own chats (with a picker), the DM with a person, or the team
   * channel. Switching the thread here never leaves the room.
   */
  function openRoomThread(id: string | null) {
    setPendingProjectId(null);
    setPendingWorkspaceKey(null);
    setActiveThreadId(id);
    if (id === null) setMessages([]);
    else markThreadRead(id);
  }
  async function openRoomDirect(userId: string) {
    const existing = threads.find((t) => t.threadType === 'direct' && t.peerUserId === userId);
    if (existing) {
      openRoomThread(existing.id);
      return;
    }
    try {
      const created = await vcoreApi.createThread({
        title: users.find((u) => u.id === userId)?.displayName || 'Direct message',
        threadType: 'direct',
        userIds: [userId],
      });
      setThreads((prev) => (prev.some((t) => t.id === created.id) ? prev : [created, ...prev]));
      openRoomThread(created.id);
    } catch (e) {
      console.warn('Failed to open direct message', e);
    }
  }
  /**
   * "New conversation" from the room panel: create the thread right here and
   * show it in the panel's compact ChatStage (the room stays open). The same
   * thread appears in Cowork, with the same history.
   */
  async function newRoomChatWith(assistantCode: string): Promise<string | null> {
    try {
      const asst = assistants.find((a) => a.code === assistantCode);
      const defaultProv =
        (asst?.defaultModelId ? providers.find((p) => p.id === asst.defaultModelId) : undefined) ||
        providers.find((p) => p.isDefault) ||
        providers[0];
      const created = await vcoreApi.createThread({
        title: 'New conversation',
        assistantCode,
        settings: {
          ...(defaultProv ? { modelId: defaultProv.id } : {}),
          mode: 'agent',
          permissionMode: 'allow',
          assistantCode,
        },
      });
      setThreads((prev) => (prev.some((t) => t.id === created.id) ? prev : [created, ...prev]));
      openRoomThread(created.id);
      setFocusComposerSignal((n) => n + 1);
      return created.id;
    } catch (e) {
      console.warn('Failed to start a room chat', e);
      return null;
    }
  }
  async function renameRoomThread(id: string, title: string) {
    try {
      const updated = await vcoreApi.updateThread(id, { title });
      setThreads((prev) => prev.map((t) => (t.id === id ? updated : t)));
    } catch (e) {
      console.warn('Failed to rename the chat', e);
    }
  }
  async function deleteRoomThread(id: string) {
    try {
      await vcoreApi.deleteThread(id);
      setThreads((prev) => prev.filter((t) => t.id !== id));
      if (activeThreadId === id) openRoomThread(null);
    } catch (e) {
      console.warn('Failed to delete the chat', e);
    }
  }
  /** Team rooms: point the shared team channel at one assistant's slot. */
  function selectTeamAssistant(code: string | null) {
    if (!code) {
      setTeamSlot(TEAM_AGG_SLOT);
      return;
    }
    const slots = buildTeamMemberSlots(
      channelAssistants,
      teamInfo?.assistants ?? [],
      teamInfo?.leader ?? null,
      teamInfo?.leaderSlot,
      teamInfo?.slotNames,
    );
    const slot = slots.find((sl) => sl.code === code);
    if (slot) setTeamSlot(slot.slotId);
    setSelectedAssistant(code);
  }
  const studioProjects = useMemo(
    () => projects.map((p) => ({ id: p.id, name: p.name })),
    [projects],
  );
  const dbThreadId = activeThread?.threadType === 'ai' ? activeThread.id : undefined;
  const dbSuggestion = useMemo(
    () =>
      viewMode === 'studio' && dbThreadId
        ? (findLastMatching(messages, (m) => m.threadId === dbThreadId && m.senderType === 'assistant')
            ?.content?.match(/`{3}(?:sql|sqlite|mysql|postgresql|tsql)\s*\n([\s\S]*?)`{3}/i)?.[1]
            ?.trim() ?? '')
        : '',
    [viewMode, messages, dbThreadId],
  );
  const roomChat: RoomChatBridge = {
    threads,
    activeThreadId,
    assistants,
    users,
    projects: studioProjects,
    openPreviewFile: (path, threadIdOverride) => openPreviewFile(path, threadIdOverride),
    addFileToChat: (path) =>
      setWorkspaceFiles((files) => (files.includes(path) ? files : [...files, path])),
    openThread: openRoomThread,
    openDirect: openRoomDirect,
    newChatWith: newRoomChatWith,
    openFullChat: (id) => {
      openRoomThread(id);
      navigateTo('chat', id);
    },
    renameThread: renameRoomThread,
    deleteThread: deleteRoomThread,
    refreshThreads: () => {
      void vcoreApi.listThreads().then(setThreads).catch(() => {});
    },
    selectTeamAssistant,
    renderStage: () => renderChatStage(true),
    renderRoomFeed,
  };

  const sidebarEl = (
        <SessionSidebar
          width={isMobile ? Math.min(300, typeof window !== 'undefined' ? Math.floor(window.innerWidth * 0.86) : 300) : sidebarWidth}
          threads={threads}
          activeThreadId={activeThreadId}
          chatActive={viewMode === 'chat'}
          streamingThreads={streamingThreads}
          waitingThreads={waitingThreads}
          scheduledThreadIds={scheduledThreadIds}
          assistants={assistants}
          projects={projects}
          currentUser={authUser || users[0] || null}
          modeStatus={modeStatus}
          serverOnline={serverOnline}
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          onGoBack={handleGoBack}
          onGoForward={handleGoForward}
          onToggleSidebar={() => setSidebarOpen(false)}
          onHeaderMouseDown={handleDragMouseDown}
          onHeaderDoubleClick={handleDragDoubleClick}
          unreadThreadIds={unreadThreadIds}
          onMarkThreadRead={(id) => markThreadRead(id)}
          onMarkThreadUnread={markThreadUnread}
          onSelectThread={(id) => {
            markThreadRead(id);
            setPendingProjectId(null);
            setPendingWorkspaceKey(null);
            navigateTo('chat', id);
            if (isMobile) setSidebarOpen(false);
          }}
          onNewThread={() => {
            startFreshConversation();
            if (isMobile) setSidebarOpen(false);
          }}
          onNewDirect={() => {
            setDmCreateOpen(true);
            if (isMobile) setSidebarOpen(false);
          }}
          onCreateScheduleTask={(threadId) => {
            setScheduleModalThreadId(threadId);
            if (isMobile) setSidebarOpen(false);
          }}
          onCloseDirectThread={async (id) => {
            await vcoreApi.closeDirectThread(id);
            if (readLastThread() === id) clearLastThread();
            clearThreadPanel(id);
            setThreads((prev) => prev.filter((x) => x.id !== id));
            if (activeThreadId === id) {
              startFreshConversation();
            }
          }}
          onNewChatInProject={(projectId) => {
            startFreshConversation({ projectId });
            if (isMobile) setSidebarOpen(false);
          }}
          onCreateThread={async (threadType, title) => {
            if(threadType==='team'){
              const team=await vcoreApi.createTeam({name:title})
              setThreads(await vcoreApi.listThreads())
              setSilentTeam(team.id)
              navigateTo('chat',team.id)
              if (isMobile) setSidebarOpen(false);
              return
            }
            const created = await vcoreApi.createThread({
              title,
              threadType,
              ...(threadType === 'space' ? {} : { assistantCode: selectedAssistant }),
            });
            setThreads((prev) => [created, ...prev]);
            navigateTo('chat', created.id);
            if (isMobile) setSidebarOpen(false);
          }}
          onPatchThread={onPatchThread}
          onDeleteThread={onDeleteThread}
          onCreateProject={async (payload) => {
            const created = await vcoreApi.createProject(payload);
            setProjects((prev) => [...prev, created]);
          }}
          onUpdateProject={onUpdateProject}
          onProjectDetected={onProjectDetected}
          onDeleteProject={async (id) => {
            await vcoreApi.deleteProject(id);
            setProjects((prev) => prev.filter((x) => x.id !== id));
            setThreads((prev) =>
              prev.map((t) => {
                const s = t.settingsJson as Record<string, unknown>;
                return s?.projectId === id ? { ...t, settingsJson: { ...s, projectId: undefined } } : t;
              }),
            );
          }}
          onReorderProjects={(ids) => {
            setProjects((prev) => {
              const byId = new Map(prev.map((p) => [p.id, p]));
              const ordered: ProjectDto[] = [];
              for (const id of ids) {
                const p = byId.get(id);
                if (p) {
                  ordered.push(p);
                  byId.delete(id);
                }
              }
              for (const p of prev) {
                if (byId.has(p.id)) ordered.push(p);
              }
              return ordered.map((p, i) => Object.assign({}, p, { sortOrder: i + 1 }));
            });
            void vcoreApi.reorderProjects(ids).catch(() => {
              void vcoreApi.listProjects().then(setProjects).catch(() => {});
            });
          }}
          onNewTeam={()=>{showNewTeam(true); if (isMobile) setSidebarOpen(false);}}
          onEditTeam={(id) => {
            navigateTo('chat', id);
            setTeamEditOpen(true);
            if (isMobile) setSidebarOpen(false);
          }}
          onOpenGeneral={()=>{openRooms({general:true}); if (isMobile) setSidebarOpen(false);}}
          rooms={sidebarRooms}
          activeRoomId={activeRoom?.id ?? null}
          onOpenRoom={(room)=>{openRooms({
            id: room.id,
            name: room.name,
            via: room.via,
            team: room.kind === 'TEAM',
            general: room.kind === 'GENERAL',
          }); if (isMobile) setSidebarOpen(false);}}
          onOpenRoomsList={() => {
            launchRoom(undefined);
            writeRoomLaunch(null);
            setActiveRoom(null);
            setStudioTabReq({ tab: 'rooms', nonce: Date.now() });
            navigateTo('studio', activeThreadId);
            if (isMobile) setSidebarOpen(false);
          }}
          onNewRoom={() => {openRooms({ create: true }); if (isMobile) setSidebarOpen(false);}}
          onOpenAutomations={openAutomations}
          onOpenStudio={() => {
            const currentStudioTab = readStudioTab();
            const leavingRoom = Boolean(activeRoom || roomLaunch || currentStudioTab === 'rooms');
            launchRoom(undefined);
            writeRoomLaunch(null);
            setActiveRoom(null);
            if (viewMode !== 'studio' || leavingRoom) {
              const targetTab = currentStudioTab === 'rooms' ? readLastNonRoomStudioTab() : currentStudioTab;
              setStudioTabReq({ tab: targetTab, nonce: Date.now() });
              navigateTo('studio', activeThreadId);
            } else {
              navigateTo('chat', activeThreadId);
            }
            if (isMobile) setSidebarOpen(false);
          }}
          generalActive={generalRoomActive}
          studioActive={viewMode === 'studio' && !generalRoomActive}
          onOpenProfile={() => {
            setSettingsSection('profile');
            navigateTo('settings', activeThreadId);
            if (isMobile) setSidebarOpen(false);
          }}
          myPresence={myPresence}
          onSetPresenceStatus={handleSetPresenceStatus}
          onSaveStatusMessage={handleSaveStatusMessage}
          onOpenSettings={() => {
            setSettingsSection('backends');
            navigateTo(viewMode === 'settings' ? 'chat' : 'settings', activeThreadId);
            if (isMobile) setSidebarOpen(false);
          }}
          onOpenPilot={() => {
            handleOpenPilot();
            if (isMobile) setSidebarOpen(false);
          }}
          onOpenPalette={() => {setPaletteOpen(true); if (isMobile) setSidebarOpen(false);}}
          updateAvailable={Boolean(updateInfo?.updateAvailable)}
          updateVersion={updateInfo?.latestVersion ?? null}
          updateInstalling={updateInstalling}
          onCheckUpdates={() => void handleCheckForUpdates({ openModal: true })}
          onOpenUpdate={() => setUpdateModalOpen(true)}
          profilesSnapshot={profilesSnapshot}
          onProfilesChange={setProfilesSnapshot}
          onOpenNewProfile={() => setNewProfileOpen(true)}
          onOpenManageProfiles={() => setManageProfilesOpen(true)}
          onStartResize={(startX) => { draggingRef.current = { target: 'sidebar', startX, startW: sidebarWidth }; }}
        />
  );

  return (
    <MusicProvider user={profile?.id} notify={setMyPresence}>
    <div className="flex h-[100dvh] w-screen overflow-hidden" style={{ background: 'var(--bg-sidebar)', color: 'var(--text)' }}>
      <SplashScreen ready={serverOnline} />
      <UpdateModal
        open={updateModalOpen}
        onClose={() => setUpdateModalOpen(false)}
        info={updateInfo}
        checking={updateChecking}
        installing={updateInstalling}
        progress={updateProgress}
        error={updateError}
        onCheckAgain={() => void handleCheckForUpdates({ openModal: true })}
        onInstall={() => void handleInstallUpdate()}
      />
      {headerProject && <ProjectSettingsModal open project={headerProject} assistants={assistants}
        onClose={()=>setHeaderProject(null)} onDetected={onProjectDetected}
        onSave={payload=>onUpdateProject(headerProject.id,payload)}/>}
      {/* Desktop Inline Sidebar vs Mobile Slide-Over Drawer */}
      {isMobile ? (
        <MobileSlideDrawer
          open={sidebarOpen}
          side="left"
          zIndex={920}
          withBackdrop
          dataAttr="data-mobile-sidebar"
          backdropProps={mobileSidebarBackdrop}
        >
          {sidebarEl}
        </MobileSlideDrawer>
      ) : (
        <CollapsibleWidth
          open={sidebarOpen && !rightMaximized}
          width={sidebarWidth}
          className="flex min-h-0 shrink-0"
          style={{ background: 'var(--bg)' }}
          innerClassName="flex h-full shrink-0"
          fade
        >
          {sidebarEl}
        </CollapsibleWidth>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Seamless Main Header (Breadcrumbs + View Switcher + Window Controls) */}
        <header
          data-tauri-drag-region
          className={`${isMobile ? 'h-11 min-h-[44px] px-2' : `h-[38px] min-h-[38px] pl-3 ${inTauri ? 'pr-0' : 'pr-3'}`} flex items-center justify-between gap-2 select-none`}
          style={{ background: 'var(--bg-sidebar)' }}
        >
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0" data-tauri-drag-region>
            {(isMobile || !sidebarOpen) && (
              <div className="flex items-center gap-0.5 shrink-0 mr-0.5 sm:mr-1">
                {!isMobile && (
                  <AppLogoMenu
                    onNewConversation={() => startFreshConversation()}
                    onOpenPalette={() => setPaletteOpen(true)}
                    onOpenSettings={() => navigateTo('settings', activeThreadId)}
                    profilesSnapshot={profilesSnapshot}
                    onProfilesChange={setProfilesSnapshot}
                    onOpenNewProfile={() => setNewProfileOpen(true)}
                    onOpenManageProfiles={() => setManageProfilesOpen(true)}
                    updateAvailable={Boolean(updateInfo?.updateAvailable)}
                    latestVersion={updateInfo?.latestVersion ?? null}
                    onCheckUpdates={() => void handleCheckForUpdates({ openModal: true })}
                  />
                )}
                <button
                  type="button"
                  className={`${isMobile ? 'w-9 h-9 flex items-center justify-center rounded-lg' : 'p-1.5 rounded-md'} hover:bg-[var(--bg-hover)] transition-colors`}
                  style={{ color: 'var(--text-muted)' }}
                  title="Show Sidebar"
                  aria-label="Open navigation menu"
                  onClick={() => setSidebarOpen(true)}
                >
                  <PanelLeft size={isMobile ? 18 : 14} />
                </button>
                {!isMobile && (
                  <>
                    <button
                      type="button"
                      disabled={!canGoBack}
                      className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                      style={{ color: 'var(--text-muted)' }}
                      title="Back"
                      onClick={handleGoBack}
                    >
                      <ArrowLeft size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={!canGoForward}
                      className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                      style={{ color: 'var(--text-muted)' }}
                      title="Forward"
                      onClick={handleGoForward}
                    >
                      <ArrowRight size={14} />
                    </button>
                    <button
                      type="button"
                      className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors"
                      style={{ color: 'var(--text-muted)' }}
                      title="Search or command… (Ctrl+K)"
                      onClick={() => setPaletteOpen(true)}
                    >
                      <Search size={14} />
                    </button>
                    <span className="h-3.5 w-px mx-1.5" style={{ background: 'var(--border)' }} />
                  </>
                )}
              </div>
            )}
            <div className="flex items-center gap-1.5 text-xs min-w-0 truncate" data-tauri-drag-region>
              {!isMobile && viewMode === 'chat' && activeThread?.threadType === 'ai' ? (
                <ChatHeader key={activeThread.id} thread={activeThread} project={projects.find(p=>p.id===pickerProjectId)}
                  path={workspaceResolvedPath} remote={!!workspaceInfoCurrent?.isRemote} local={workspaceIsLocal}
                  patch={onPatchThread} remove={onDeleteThread} error={setStatusError}
                  edit={()=>setHeaderProject(projects.find(p=>p.id===pickerProjectId)??null)}
                  panel={tab=>{setRightTab(tab);setRightOpen(true);setRightExpanded(false)}}/>
              ) : <>
              {!isMobile && (
                <>
                  <span className="shrink-0 font-medium" style={{ color: 'var(--text-dim)' }}>VCORE DESKTOP</span>
                  <span className="shrink-0" style={{ color: 'var(--text-dim)' }}>/</span>
                </>
              )}
              <span className={`truncate font-medium ${isMobile ? 'text-[13.5px]' : ''}`} style={{ color: 'var(--text)' }}>{activeThreadTitle}</span>
              </>}
              {currentProfile && !currentProfile.isDefault && (
                <button
                  type="button"
                  onClick={() => setManageProfilesOpen(true)}
                  title={`Active profile: ${currentProfile.name} (:${currentProfile.port}) - click to manage`}
                  className="ml-1 shrink-0 inline-flex items-center gap-1.5 h-5 px-2 rounded-full border text-[10.5px] font-medium hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                  style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-subtle)', color: 'var(--text)' }}
                >
                  <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: currentProfile.color }} />
                  <span className="truncate max-w-[120px]">{currentProfile.name}</span>
                </button>
              )}
            </div>
            {!isMobile && viewMode === 'chat' && !activeIsDirect && activeThreadId && (
              <div
                className="flex items-center gap-1 min-w-0 shrink-0 pl-2 ml-0.5 border-l"
                style={{ borderColor: 'var(--border-muted)' }}
                onMouseDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {activeIsSpace ? (
                  <span
                    className="flex items-center gap-1.5 text-[11px]"
                    style={{ color: 'var(--text-muted)' }}
                    title="My Space rooms share your personal workspace folder"
                  >
                    <HardDrive size={12} /> My Space workspace
                  </span>
                ) : (
                  <>
                    <WorkspaceFootnote {...workspacePickerProps} />
                    {activeThread && !activeThread.settingsJson?.desktopAgent && <RoomButton key={activeThread.id} thread={activeThread} open={openRooms}/>}
                    {activeThread?.threadType !== 'ai' && workspaceLocked && workspaceProjectName && (
                      <span className="text-[10.5px] truncate max-w-[120px]" style={{ color: 'var(--text-dim)' }} title={`Project: ${workspaceProjectName}`}>
                        {workspaceProjectName}
                      </span>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 h-full shrink-0" data-tauri-drag-region>
            {isMobile && (
              <button
                type="button"
                className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-muted)' }}
                onClick={() => setPaletteOpen(true)}
                title="Search"
                aria-label="Search"
              >
                <Search size={17} />
              </button>
            )}
            {!isMobile && viewMode !== 'settings' && (
              <button className="h-7 px-2.5 rounded-lg text-xs flex items-center gap-1.5 hover:bg-[var(--bg-hover)]" onClick={() => setPreviewOpen((v) => !v)}>
                <Columns2 size={13} /> Preview
              </button>
            )}
            <button
              className={`${isMobile ? 'w-9 h-9 flex items-center justify-center' : 'p-1.5'} rounded-lg hover:bg-[var(--bg-hover)]`}
              onClick={() => updatePreferences({ themeMode: theme === 'dark' ? 'light' : 'dark' })}
              title="Toggle Theme"
              aria-label="Toggle Theme"
            >
              {theme === 'dark' ? <Sun size={isMobile ? 17 : 15} /> : <Moon size={isMobile ? 17 : 15} />}
            </button>
            {viewMode !== 'settings' && (
              <button
                className={`${isMobile ? 'w-9 h-9 flex items-center justify-center' : 'p-1.5'} rounded-lg hover:bg-[var(--bg-hover)]`}
                onClick={() => setRightOpen((v) => !v)}
                title="Toggle Context Panel"
                aria-label="Toggle Context Panel"
              >
                <PanelRight size={isMobile ? 17 : 15} />
              </button>
            )}
            {inTauri && (
              <div className="flex items-center h-full ml-0.5">
                <span className="h-4 w-px mx-1" style={{ background: 'var(--border)' }} />
                <button
                  type="button"
                  className="w-10 h-full flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
                  style={{ color: 'var(--text-muted)' }}
                  onClick={() => windowControls.minimize().catch(() => undefined)}
                  title="Minimize"
                  aria-label="Minimize window"
                >
                  <Minus size={14} />
                </button>
                <button
                  type="button"
                  className="w-10 h-full flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
                  style={{ color: 'var(--text-muted)' }}
                  onClick={() => windowControls.toggleMaximize().then((v) => { if (typeof v === 'boolean') setIsMaximized(v); }).catch(() => undefined)}
                  title={isMaximized ? 'Restore' : 'Maximize'}
                  aria-label={isMaximized ? 'Restore window' : 'Maximize window'}
                >
                  {isMaximized ? <Copy size={12} /> : <Square size={12} />}
                </button>
                <button
                  type="button"
                  className="w-10 h-full flex items-center justify-center hover:bg-[#e81123] hover:text-white transition-colors"
                  style={{ color: 'var(--text-muted)' }}
                  onClick={() => windowControls.close().catch(() => undefined)}
                  title="Close"
                  aria-label="Close window"
                >
                  <X size={14} />
                </button>
              </div>
            )}
          </div>
        </header>

        {/* Main Workspace Row */}
        <div className={`flex-1 flex min-h-0 ${isMobile ? 'p-0' : `pb-2 pl-2 ${viewMode !== 'studio' && viewMode !== 'settings' ? 'pr-0' : 'pr-2'}`}`}>
        {!isMobile && sidebarOpen && !rightMaximized && (
          <div
            className="panel-splitter panel-splitter-curved"
            onPointerDown={(e) => { draggingRef.current = { target: 'sidebar', startX: e.clientX, startW: sidebarWidth }; }}
          />
        )}
        <div
          className={`flex-1 flex min-w-0 min-h-0 overflow-hidden ${isMobile ? 'rounded-none border-0 border-t' : 'rounded-[12px] border'}`}
          style={{ background: 'var(--bg)', borderColor: 'var(--border)' }}
        >

        <main
          ref={mainRef}
          className={`flex-1 flex flex-col min-h-0 ${isMobile ? 'min-w-0 w-full' : 'min-w-[320px]'}`}
          style={{ background: 'var(--bg)' }}
        >
          {viewMode === 'settings' ? (
            <Suspense fallback={<div className="flex-1 flex items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>Loading settings…</div>}>
            <SettingsView projects={projects}
              approvals={threads.flatMap(t => {
                const tools = t.settingsJson?.alwaysAllowedTools;
                if (t.threadType !== 'ai' || !Array.isArray(tools)) return [];
                return tools.filter((tool): tool is string => typeof tool === 'string').map(tool => ({
                  id: t.id, title: t.title, project: t.settingsJson?.projectId, tool,
                  running: Boolean(streamingThreads[t.id] || waitingThreads[t.id]),
                  revoke: async () => {
                    const updated = await vcoreApi.updateThread(t.id, { settings: { revokeTool: tool } });
                    setThreads(prev => prev.map(row => row.id === updated.id ? updated : row));
                  },
                }));
              })} onRemoteOpen={async id=>{setThreads(await vcoreApi.listThreads());navigateTo('chat',id)}}
              onOpenPilot={handleOpenPilot}
              serverOnline={serverOnline}
              modeStatus={modeStatus}
              onModeChange={setModeStatus}
              providers={providers}
              onProvidersChange={(next) => {
                setProviders(next);
                // Saving/editing a backend refreshes this list. Never snap the
                // chat to the global default just because a row changed - that
                // silently switched the active thread onto another backend
                // (e.g. the rate-limited Zen free tier). Keep the current
                // selection while its row still exists; only fall back when it
                // was deleted.
                setSelectedProviderId((prev) => {
                  if (prev && next.some((x) => x.id === prev)) return prev;
                  const selectedThread = activeThreadId
                    ? threads.find((t) => t.id === activeThreadId)
                    : undefined;
                  const savedRaw = selectedThread?.settingsJson?.modelId;
                  const saved = typeof savedRaw === 'string' ? savedRaw.trim() : '';
                  if (saved && next.some((x) => x.id === saved)) return saved;
                  const def = next.find((x) => x.isDefault) || next[0];
                  return def?.id ?? prev;
                });
              }}
              users={users}
              currentUser={authUser || users[0] || null}
              onUsersChange={setUsers}
              onCurrentUserUpdated={(updated) => {
                if (authUser?.id === updated.id) setAuthUser(updated);
              }}
              initialSection={settingsSection}
              focusSearchNonce={settingsFocusSearchNonce}
              remoteWorkspaces={remoteWorkspaces}
              onRefreshRemotes={loadRemotes}
              maintStatus={maintStatus}
              onMaintChange={setMaintStatus}
              shares={shares}
              onSharesChange={setShares}
              onBack={() => setViewMode('chat')}
            />
            </Suspense>
          ) : viewMode === 'avatars' ? (
            <div className="flex-1 overflow-y-auto p-6 md:p-8">
              <div className="max-w-4xl mx-auto">
                <Suspense fallback={<div className="py-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>Loading avatars…</div>}>
                <AvatarStudio serverOnline={serverOnline} />
                </Suspense>
              </div>
            </div>
          ) : viewMode === 'studio' ? (
            <Suspense fallback={<div className="flex-1 flex items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>Loading VCORE AI Studio…</div>}>
            <ExtensionsHub
              key={JSON.stringify(roomLaunch)}
              launch={roomLaunch}
              tabRequest={studioTabReq}
              onArtifactFix={(id, text) => {
                setComposerText(prev => [prev, text].filter(Boolean).join('\n\n'));
                navigateTo('chat', id);
              }}
              roomChat={roomChat}
              databaseChat={{
                threadId: activeThread?.threadType === 'ai' ? activeThread.id : undefined,
                threads,
                projects: studioProjects,
                render: () => renderChatStage(true),
                start: async (previous, name) => {
                  if (composerText.trim() || workspaceFiles.length) throw new Error('Finish your current chat draft before switching conversations.');
                  let thread = threads.find(t => t.id === previous && t.threadType === 'ai');
                  if (!thread) {
                    thread = await vcoreApi.createThread({
                      title: 'Database - ' + name,
                      settings: { mode: 'agent', permissionMode: 'ask', modelId: activeProvider?.id ?? null },
                    });
                    const created = thread;
                    setThreads(prev => [created, ...prev.filter(t => t.id !== created.id)]);
                  }
                  openRoomThread(thread.id);
                  setFocusComposerSignal(n => n + 1);
                  return thread.id;
                },
                createNew: async (name) => {
                  if (composerText.trim() || workspaceFiles.length) throw new Error('Finish your current chat draft before switching conversations.');
                  const created = await vcoreApi.createThread({
                    title: 'Database - ' + name,
                    settings: { mode: 'agent', permissionMode: 'ask', modelId: activeProvider?.id ?? null },
                  });
                  setThreads(prev => [created, ...prev.filter(t => t.id !== created.id)]);
                  openRoomThread(created.id);
                  setFocusComposerSignal(n => n + 1);
                  return created.id;
                },
                openThread: (id) => {
                  openRoomThread(id);
                  setFocusComposerSignal(n => n + 1);
                },
                renameThread: renameRoomThread,
                deleteThread: deleteRoomThread,
                refreshThreads: () => {
                  void vcoreApi.listThreads().then(setThreads).catch(() => {});
                },
                openFullChat: (id) => {
                  openRoomThread(id);
                  navigateTo('chat', id);
                },
                openPreviewFile: (path, threadIdOverride) => openPreviewFile(path, threadIdOverride),
                addFileToChat: (path) =>
                  setWorkspaceFiles((files) => (files.includes(path) ? files : [...files, path])),
                insert: text => {
                  setComposerText(prev => [prev, text].filter(Boolean).join('\n\n'));
                  setFocusComposerSignal(n => n + 1);
                },
                suggestion: dbSuggestion,
              }}
              serverOnline={serverOnline}
              activeThreadId={activeThreadId}
              assistants={assistants}
              onAssistantsChange={setAssistants}
              onStartChatWithAssistant={(code) => {
                startFreshConversation({ assistantCode: code });
              }}
              users={users}
              shares={shares}
              onSharesChange={setShares}
              onRoomActive={setActiveRoom}
            />
            </Suspense>
          ) : (
            <>
            {activeIsTeam && activeThread && (
              <TeamChannelHeader
                threadId={activeThread.id}
                info={teamInfo}
                error={channelErrors[activeThread.id] || teamInfoError}
                assistants={channelAssistants}
                viewMode={teamViewMode}
                onChangeViewMode={changeTeamViewMode}
                activeSlot={teamSlot}
                onSelectSlot={(slotId, code) => {
                  setTeamSlot(slotId);
                  if (slotId === TEAM_AGG_SLOT) {
                    const lead = teamInfo?.leader;
                    if (lead && channelAssistants.some((a) => a.code === lead)) {
                      setSelectedAssistant(lead);
                    }
                    setSilentTeam(null);
                  } else if (code) {
                    setSelectedAssistant(code);
                    setSilentTeam(null);
                  }
                }}
                isStreaming={activeStreaming}
                runningSlotId={activeThreadId ? runningTeamSlotByThread[activeThreadId] ?? null : null}
                isWaiting={Boolean(activeThreadId && waitingThreads[activeThreadId])}
                onOpenEditTeam={() => setTeamEditOpen(true)}
                onOpenPeople={() => setTeamsOpen(true)}
              />
            )}
            {activeThread?.settingsJson?.desktopAgent===true&&<div className="vc-channel">Desktop Agent · Live files · Private chat</div>}
            {activeIsTeam && activeThread && teamViewMode === 'board' ? (
              <TeamActivityBoard
                threadId={activeThread.id}
                messages={messages}
                assistants={channelAssistants}
                info={teamInfo}
                focusedSlotId={teamSlot}
                onRefreshInfo={() => void refreshTeamInfo()}
                onOpenSlotChat={(slot) => {
                  setTeamSlot(slot.slotId);
                  setSelectedAssistant(slot.code);
                  setSilentTeam(null);
                  changeTeamViewMode('single');
                }}
              />
            ) : activeIsTeam && activeThread && teamViewMode === 'parallel' ? (
              <TeamParallelView
                messages={messages}
                assistants={channelAssistants}
                info={teamInfo}
                focusedSlotId={teamSlot}
                isStreaming={activeStreaming}
                runningSlotId={activeThreadId ? runningTeamSlotByThread[activeThreadId] ?? null : null}
                onStop={handleStop}
                onSendToSlot={(slot, text) => {
                  setTeamSlot(slot.slotId);
                  setSelectedAssistant(slot.code);
                  setSilentTeam(null);
                  if (activeThreadId) {
                    setRunningTeamSlotByThread((prev) => ({ ...prev, [activeThreadId]: slot.slotId }));
                  }
                  const slots = buildTeamMemberSlots(channelAssistants, teamInfo?.assistants ?? [], teamInfo?.leader ?? null, teamInfo?.leaderSlot, teamInfo?.slotNames);
                  const dupCount = slots.filter((s) => s.code === slot.code).length;
                  const payload = dupCount > 1 ? `[slot:${slot.slotId}] ${text}` : text.startsWith('@') ? text : `@${slot.code} ${text}`;
                  void handleSend(payload);
                }}
              />
            ) : (
            <>
            {activeIsDirect && activeDirectThread && (
              <div
                className="flex items-center gap-2.5 px-4 py-2 border-b shrink-0"
                style={{ borderColor: 'var(--border-muted)', background: 'var(--bg-subtle)' }}
              >
                <span className="relative shrink-0">
                  {activeDirectPeer?.avatarUrl ? (
                    <img
                      src={activeDirectPeer.avatarUrl}
                      alt={activeDirectPeer.displayName || activeDirectPeer.username}
                      className="w-7 h-7 rounded-full object-cover border"
                      style={{ borderColor: 'var(--border)' }}
                    />
                  ) : (
                    <span
                      className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-semibold border"
                      style={{ background: 'var(--accent-soft)', color: 'var(--accent)', borderColor: 'var(--border)' }}
                    >
                      {((activeDirectPeer?.displayName || activeDirectPeer?.username || activeDirectThread.title || 'U')[0] || 'U').toUpperCase()}
                    </span>
                  )}
                  <span
                    className="absolute -right-0.5 -bottom-0.5 w-2.5 h-2.5 rounded-full border-2"
                    style={{
                      background:
                        (activeDirectPeer?.presenceStatus || '').toLowerCase() === 'online'
                          ? '#22c55e'
                          : ['away', 'idle'].includes((activeDirectPeer?.presenceStatus || '').toLowerCase())
                            ? '#f59e0b'
                            : ['busy', 'dnd'].includes((activeDirectPeer?.presenceStatus || '').toLowerCase())
                              ? '#ef4444'
                              : 'var(--text-dim)',
                      borderColor: 'var(--bg-subtle)',
                    }}
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[12.5px] font-semibold truncate" style={{ color: 'var(--text)' }}>
                      {activeDirectPeer?.displayName || activeDirectPeer?.username || activeDirectThread.title}
                    </span>
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded-full border shrink-0"
                      style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                    >
                      Direct message
                    </span>
                  </div>
                  <div className="text-[10.5px] truncate" style={{ color: 'var(--text-dim)' }}>
                    {activeDirectPeer?.username ? `@${activeDirectPeer.username} · ` : ''}
                    {activeDirectPeer?.presenceMessage || activeDirectPeer?.presenceStatus || 'offline'}
                  </div>
                </div>
              </div>
            )}
            {renderChatStage(false)}
            </>
            )}
            </>
          )}
        </main>

        {!isMobile && previewOpen && !rightMaximized && viewMode !== 'settings' && (
            <div
              className="panel-splitter"
              onPointerDown={(e) => { draggingRef.current = { target: 'preview', startX: e.clientX, startW: previewWidth }; }}
            />
        )}
        <div
          className={
            isMobile
              ? previewOpen && viewMode !== 'settings'
                ? 'fixed inset-0 z-[890] flex flex-col'
                : 'hidden'
              : 'contents'
          }
          style={isMobile && previewOpen && viewMode !== 'settings' ? { background: 'var(--bg)' } : undefined}
        >
        {Array.from(
          new Set(
            [...Object.keys(previews), activeThreadId, previewThreadId].filter(
              (v): v is string => Boolean(v && previews[v]),
            ),
          ),
        ).map((id) => (
            <Suspense key={id} fallback={null}><PreviewColumn teamLive={activeThread?.threadType==='team'||!!activeThread?.settingsJson?.desktopAgent}
              readOnly={!teamCanEditFiles}
              key={id}
              threadId={id}
              visible={previewOpen && !rightMaximized && viewMode !== 'settings' && id === previewThreadId}
              target={id ? previews[id] ?? null : null}
              refreshKey={id ? previewRefresh[id] ?? 0 : 0}
              width={isMobile ? (typeof window !== 'undefined' ? window.innerWidth : 390) : previewWidth}
              onClose={() => {
                setPreviewOpen(false);
                setPreviewThreadOverride(null);
              }}
              onOpenPathsChange={(paths) => {
                if (!id) return;
                setOpenEditorPathsByThread((prev) => {
                  const cur = prev[id];
                  if (cur && cur.length === paths.length && cur.every((p, i) => p === paths[i])) {
                    return prev;
                  }
                  return { ...prev, [id]: paths };
                });
              }}
            /></Suspense>
        ))}
        </div>

        {!isMobile && rightPanelAllowed && rightOpen && !rightMaximized && (
          <div
            className="panel-splitter"
            onPointerDown={(e) => { draggingRef.current = { target: 'right', startX: e.clientX, startW: rightWidth }; }}
          />
        )}
        {rightPanelAllowed && (
          <ResponsiveRightPanel
            isMobile={isMobile}
            open={rightOpen}
            width={rightWidth}
            className="flex min-h-0 shrink-0"
            style={{ background: 'var(--bg)' }}
            innerClassName="flex h-full shrink-0"
            fade={!isMobile}
            wrapRef={rightPanelWrapRef}
            innerRef={rightPanelInnerRef}
          >
            {isMobile && (
              <div
                className="flex items-center gap-1 px-2 py-1.5 border-b shrink-0"
                style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}
              >
                <div className="flex-1 flex items-center gap-1 vc-scroll-x-clean">
                  {rightRailItems
                    .filter((item) => item.id !== 'terminal' || teamCanRunTerminal)
                    .map((item) => {
                      const Icon = item.icon;
                      const active = rightTab === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setRightTab(item.id)}
                          className="h-8 px-2.5 rounded-lg text-[11.5px] font-medium inline-flex items-center gap-1.5 shrink-0 transition-colors"
                          style={
                            active
                              ? { background: 'var(--bg-active)', color: 'var(--text)' }
                              : { color: 'var(--text-muted)' }
                          }
                        >
                          <Icon size={13} />
                          <span>{item.label}</span>
                        </button>
                      );
                    })}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setRightExpanded(false);
                    setRightOpen(false);
                  }}
                  aria-label="Close panel"
                  className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X size={16} />
                </button>
              </div>
            )}
            <aside
              className={`flex-1 flex flex-col min-h-0 min-w-0 ${isMobile ? '' : 'border-l'}`}
              style={{
                width: '100%',
                minWidth: 0,
                background: 'var(--bg)',
                borderColor: 'var(--border-muted)',
              }}
            >
              {rightTab !== 'context' && rightTab !== 'explorer' && rightTab !== 'search' && rightTab !== 'git' && rightTab !== 'browser' && rightTab !== 'knowledge' && rightTab !== 'memory' && (
                <div className="h-10 min-h-10 px-3 border-b flex items-center justify-between text-xs font-medium" style={{ borderColor: 'var(--border-muted)' }}>
                  <span>{rightRailItems.find((i) => i.id === rightTab)?.label}</span>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
                      style={{ color: 'var(--text-muted)' }}
                      title={rightExpanded ? 'Minimize' : 'Maximize'}
                      aria-label={rightExpanded ? 'Minimize' : 'Maximize'}
                      onClick={() => setRightExpanded((v) => !v)}
                    >
                      {rightExpanded ? <Minimize size={14} /> : <Scan size={14} />}
                    </button>
                    <button
                      type="button"
                      className="p-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
                      style={{ color: 'var(--text-muted)' }}
                      title="Close panel"
                      onClick={() => {
                        setRightExpanded(false);
                        setRightOpen(false);
                      }}
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>
              )}
              {rightTab === 'knowledge' ? (
                <Suspense fallback={<div className="flex-1 flex items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>Loading knowledge…</div>}>
                  <KnowledgePanel
                    threadId={activeThreadId}
                    refreshKey={messages.length}
                    onTodosChanged={() => {
                      if (activeThreadId && serverOnline) {
                        void vcoreApi.listTodos(activeThreadId).then(setTodos).catch(() => {});
                      }
                    }}
                    onClose={() => {
                      setRightExpanded(false);
                      setRightOpen(false);
                    }}
                    onToggleExpand={() => setRightExpanded((v) => !v)}
                    panelExpanded={rightExpanded}
                  />
                </Suspense>
              ) : rightTab === 'memory' ? (
                <Suspense fallback={<div className="flex-1 flex items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>Loading memory…</div>}>
                  <MemoryPanel
                    threadId={activeThreadId}
                    onClose={() => {
                      setRightExpanded(false);
                      setRightOpen(false);
                    }}
                    onToggleExpand={() => setRightExpanded((v) => !v)}
                    panelExpanded={rightExpanded}
                  />
                </Suspense>
              ) : rightTab === 'browser' ? (
                <Suspense fallback={<div className="flex-1 flex items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>Loading browser…</div>}>
                <BrowserPanel
                  workspaceId={workspaceDisplayKey?.startsWith('remote:') ? workspaceDisplayKey.split(':')[1] : ''}
                  threadId={activeThreadId}
                  serverOnline={serverOnline}
                  lane={browserLane}
                  onLaneChange={setBrowserLane}
                  remoteWorkspaces={remoteWorkspaces}
                  visible={rightOpen && rightTab === 'browser' && viewMode === 'chat'}
                  externalOpenRequest={browserOpenReq}
                  onClose={() => {
                    setRightExpanded(false);
                    setRightOpen(false);
                  }}
                  onToggleExpand={() => setRightExpanded((v) => !v)}
                  panelExpanded={rightExpanded}
                  onAttachAnnotation={(text) => {
                    void (async () => {
                      if (activeThreadId && serverOnline) {
                        try {
                          const isRemote = text.includes('REMOTE BROWSER');
                          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
                          const fileName = `${isRemote ? 'remote' : 'local'}-browser-annotation-${stamp}.md`;
                          const targetRel = `.vcore/annotations/${fileName}`;
                          const file = new File([text], fileName, { type: 'text/markdown' });
                          await uploadFile(
                            `/api/ai-cowork/threads/${encodeURIComponent(activeThreadId)}/fm/upload?path=${encodeURIComponent(targetRel)}&mode=rename`,
                            file,
                            () => undefined,
                          );
                          setWorkspaceFiles((files) => (files.includes(targetRel) ? files : [...files, targetRel]));
                          if (viewMode !== 'chat') navigateTo('chat', activeThreadId);
                          return;
                        } catch {
                          // fall back to inline text if upload fails
                        }
                      }
                      setComposerText((prev) => (prev.trim() ? `${prev.trim()}\n\n${text}` : text));
                      if (viewMode !== 'chat') navigateTo('chat', activeThreadId);
                    })();
                  }}
                />
                </Suspense>
              ) : rightTab === 'explorer' ? (
                <ExplorerPanel
                  key={JSON.stringify([activeThreadId, workspaceResolvedPath])}
                  threadId={activeThreadId ?? ''}
                  workspaceKey={workspaceResolvedPath || activeThreadId || 'empty'}
                  notConnected={!activeThreadId || !serverOnline}
                  agentActive={activeStreaming||activeThread?.threadType==='team'||!!activeThread?.settingsJson?.desktopAgent||!!activeThread?.settingsJson?.remoteId}
                  refreshKey={messages.length}
                  onClose={() => setRightOpen(false)}
                  onToggleExpand={() => setRightExpanded(v => !v)}
                  panelExpanded={rightExpanded}
                  onAddToChat={path => {
                    setRightExpanded(false);
                    setWorkspaceFiles(files => files.includes(path) ? files : [...files, path]);
                    if (viewMode !== 'chat') navigateTo('chat', activeThreadId);
                  }}
                  workspacePath={workspaceResolvedPath}
                  localWorkspace={workspaceIsLocal}
                  readOnly={!teamCanEditFiles}
                  revealPath={revealRequest?.path ?? null}
                  revealNonce={revealRequest?.nonce}
                  onRevealHandled={() => setRevealRequest(null)}
                  onOpenFile={(path) => {
                    setRightExpanded(false);
                    openPreviewFile(path);
                  }}
                />
              ) : rightTab === 'search' ? (
                <Suspense fallback={<div className="flex-1 flex items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>Loading search…</div>}>
                  <WorkspaceSearchPanel
                    key={JSON.stringify([activeThreadId, workspaceResolvedPath])}
                    threadId={activeThreadId}
                    serverOnline={serverOnline}
                    openPaths={activeThreadId ? openEditorPathsByThread[activeThreadId] ?? [] : []}
                    onOpenMatch={(path, lineNumber, q, caseSensitive) => {
                      setRightExpanded(false);
                      setPreviewTarget({
                        kind: 'file',
                        path,
                        line: lineNumber,
                        highlight: q,
                        caseSensitive,
                        nonce: Date.now(),
                      });
                      setPreviewOpen(true);
                    }}
                    onFilesModified={() => {
                      if (activeThreadId) {
                        setPreviewRefresh((prev) => ({ ...prev, [activeThreadId]: (prev[activeThreadId] ?? 0) + 1 }));
                      }
                    }}
                    onClose={() => {
                      setRightExpanded(false);
                      setRightOpen(false);
                    }}
                    onToggleExpand={() => setRightExpanded((v) => !v)}
                    panelExpanded={rightExpanded}
                  />
                </Suspense>
              ) : rightTab === 'git' ? (
                <Suspense fallback={<div className="p-3 text-xs">Loading panel…</div>}><GitPanel
                  threadId={activeThreadId}
                  workspaceKey={activeThreadWsKey}
                  remoteWorkspace={Boolean(workspaceInfoCurrent?.isRemote || activeThreadWsKey?.startsWith('remote:'))}
                  serverOnline={serverOnline}
                  refreshKey={messages.length}
                  onClose={() => {
                    setRightExpanded(false);
                    setRightOpen(false);
                  }}
                  onToggleExpand={() => setRightExpanded((v) => !v)}
                  panelExpanded={rightExpanded}
                  onOpenDiff={(path, staged) => {
                    setRightExpanded(false);
                    setPreviewTarget({ kind: 'diff', path, staged });
                    setPreviewOpen(true);
                  }}
                  onOpenFile={(path) => {
                    setRightExpanded(false);
                    openPreviewFile(path);
                  }}
                  onRevealFile={revealFileInExplorerPanel}
                  localWorkspace={workspaceIsLocal}
                  onOpenLocalFile={(path) => runLocalFileMenuAction(path, 'open')}
                  onRevealLocalFile={(path) => runLocalFileMenuAction(path, 'reveal')}
                  onOpenCommitDiff={(hash, path) => {
                    setRightExpanded(false);
                    setPreviewTarget({ kind: 'commit-diff', hash, path });
                    setPreviewOpen(true);
                  }}
                /></Suspense>
              ) : rightTab === 'subagents' ? (
                <SubagentsPanel
                  threadId={activeThreadId}
                  messages={messages}
                  liveTools={liveTools}
                  isThreadRunning={activeStreaming}
                  selectedId={selectedSubagentId}
                  onSelectId={setSelectedSubagentId}
                  onStop={() => void handleStop()}
                  onOpenFile={(path) => openPreviewFile(path)}
                  onClose={() => {
                    setRightExpanded(false);
                    setRightOpen(false);
                  }}
                  onToggleExpand={() => setRightExpanded((v) => !v)}
                  panelExpanded={rightExpanded}
                />
              ) : rightTab === 'context' ? (
                <div className="flex-1 min-h-0 flex flex-col">
                  {olderThread && olderThread === activeThreadId && (
                    <button type="button" className="shrink-0 px-3 py-2 text-xs text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                      onClick={() => void expandHistory(true).catch(() => {})}>
                      Showing recent messages only. Load full history
                    </button>
                  )}
                  <SessionContextPanel
                    key={activeThreadId}
                    controls={activeThread?.threadType === 'ai' ? {
                      loadHistory: olderThread === activeThreadId ? () => void expandHistory(true).catch(() => {}) : undefined,
                      settings: activeThread.settingsJson ?? {},
                      running: activeStreaming,
                      fork: id => void handleForkMessage(id),
                      review: () => setRightTab('git'),
                      refresh: refreshThreads,
                      agentSettings: () => { setSettingsSection('agent'); setViewMode('settings'); },
                      cliWorkspace: activeThread.settingsJson?.desktopAgent || activeThread.settingsJson?.liveGuest || activeThread.settingsJson?.roomThreadFor ? undefined : typeof activeThread.settingsJson?.remoteId === 'string' ? {
                        groupMode: activeProvider?.cliDefaultMode,
                        name: String(activeThread.settingsJson.remoteName || 'remote workspace'),
                        openTerminal: () => { setRightTab('terminal'); setRightOpen(true); },
                      } : { name: 'this device', groupMode: activeProvider?.cliDefaultMode },
                      lab: activeThread.settingsJson?.desktopAgent || activeThread.settingsJson?.roomThreadFor ? undefined : {
                        models: providers.filter(p => p.isActive && p.providerType !== 'orchestrator'),
                        list: () => vcoreApi.agentCheckouts(activeThread.id),
                        merge: (ids, digest) => vcoreApi.mergeCheckouts(activeThread.id, ids, digest),
                        benchmark: (ids, prompt, expected) => vcoreApi.benchmark(activeThread.id, ids, prompt, expected),
                      },
                      worktree: activeThread.settingsJson?.remoteId || activeThread.settingsJson?.desktopAgent || activeThread.settingsJson?.roomThreadFor ? undefined : async () => {
                        const created = await vcoreApi.scWorktree(activeThread.id);
                        setThreads(prev => [created, ...prev.filter(t => t.id !== created.id)]);
                        setMessages([]);
                        navigateTo('chat', created.id);
                      },
                      save: async settings => {
                        const updated = await vcoreApi.updateThread(activeThread.id, { settings });
                        setThreads(prev => prev.map(t => t.id === updated.id ? updated : t));
                      },
                      resume: () => void handleSend('Resume the interrupted task. Inspect the current workspace, previous tool outcomes and pending steps first. Never repeat an uncertain external action without confirmation. Respect all prior stops and permission decisions.'),
                    } : undefined}
                    messages={messages}
                    tokenUsage={contextUsage}
                    contextLimit={contextLimit}
                    overheadTokens={0}
                    sessionTitle={activeThread?.title ?? null}
                    modelLabel={contextModelLabel}
                    providerId={activeProvider?.id ?? null}
                    providerType={activeProvider?.providerType ?? null}
                    createdAt={activeThread?.createdAt ?? null}
                    onClose={() => setRightOpen(false)}
                    onToggleExpand={() => setRightExpanded((v) => !v)}
                    panelExpanded={rightExpanded}
                  />
                </div>
              ) : !teamCanRunTerminal ? (
                <div className="flex-1 flex items-center justify-center p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  Terminal access requires Can Edit + Terminal permission in this team.
                </div>
              ) : (
                <Suspense fallback={<div className="p-3 text-xs">Loading panel…</div>}><TerminalPanel
                  defaultRemote={activeThread?.settingsJson?.desktopAgent||activeThread?.settingsJson?.liveGuest?'team-host':typeof activeThread?.settingsJson?.remoteId==='string'?activeThread.settingsJson.remoteId:undefined}
                  key={activeThreadId}
                  request={terminalRequest}
                  consumeRequests={()=>{
                    const pending=pendingTerminal.current;
                    pendingTerminal.current={thread:null,count:0};
                    return pending.thread===activeThreadId ? pending.count : 0;
                  }}
                  focus={terminalFocus?.threadId===activeThreadId ? terminalFocus : null}
                  onSelection={(text)=>setComposerText(old=>[old,'Terminal output', '```text',text.slice(-8000),'```'].filter(Boolean).join('\n'))}
                  threadId={activeThreadId}
                  serverOnline={serverOnline}
                  remoteWorkspaces={remoteWorkspaces}
                /></Suspense>
              )}
            </aside>
          </ResponsiveRightPanel>
        )}
        </div>

        {/* Slim Right Rail (desktop only; on mobile, tabs live in the Context Panel sheet header) */}
        {!isMobile && viewMode !== 'studio' && viewMode !== 'settings' && (
        <aside className="w-10 min-w-10 flex flex-col items-center py-2 gap-1" style={{ background: 'var(--bg-sidebar)' }}>
          {viewMode === 'chat' && activeIsTeam && activeThreadId && teamInfo?.audio && (
            <TeamMusic rail team={activeThreadId} member={teamInfo.member} owner={teamInfo.owner} />
          )}
          {rightRailItems.filter((item) => item.id !== 'terminal' || teamCanRunTerminal).map((item) => {
            const Icon = item.icon;
            const active = rightOpen && rightTab === item.id;
            return (
              <button
                key={item.id}
                className="relative p-1.5 rounded-lg hover:bg-[var(--bg-hover)] transition-colors"
                style={active ? { background: 'var(--bg-active)', color: 'var(--text)' } : { color: 'var(--text-muted)' }}
                title={item.id === 'git' && gitChangeCount > 0 ? `${item.label} (${gitChangeCount} changes)` : item.id === 'terminal' && bgRunningCount > 0 ? `${item.label} (${bgRunningCount} background running)` : item.id === 'subagents' && runningSubagentCount > 0 ? `${item.label} (${runningSubagentCount} running)` : item.label}
                onClick={() => {
                  if (rightOpen && rightTab === item.id) {
                    setRightOpen(false);
                  } else {
                    setRightOpen(true);
                    setRightTab(item.id);
                    setRightExpanded(false);
                  }
                }}
              >
                <Icon size={15} />
                {item.id === 'git' && gitChangeCount > 0 && (
                  <span
                    className="absolute -top-0.5 -right-1 min-w-[13px] h-[13px] px-[3px] rounded-full flex items-center justify-center text-[8px] font-semibold leading-none text-white shadow-sm"
                    style={{ background: '#2563eb' }}
                  >
                    {gitChangeCount > 99 ? '99+' : gitChangeCount}
                  </span>
                )}
                {item.id === 'terminal' && bgRunningCount > 0 && (
                  <span
                    className="absolute -top-0.5 -right-1 min-w-[13px] h-[13px] px-[3px] rounded-full flex items-center justify-center text-[8px] font-semibold leading-none text-white shadow-sm"
                    style={{ background: '#d97706' }}
                  >
                    {bgRunningCount > 99 ? '99+' : bgRunningCount}
                  </span>
                )}
                {item.id === 'subagents' && runningSubagentCount > 0 && (
                  <span
                    className="absolute -top-0.5 -right-1 min-w-[13px] h-[13px] px-[3px] rounded-full flex items-center justify-center text-[8px] font-semibold leading-none text-white shadow-sm animate-pulse"
                    style={{ background: '#7c3aed' }}
                  >
                    {runningSubagentCount > 99 ? '99+' : runningSubagentCount}
                  </span>
                )}
              </button>
            );
          })}
        </aside>
        )}
      </div>
      </div>

      <CommandPalette
        open={paletteOpen}
        mode={paletteMode}
        onClose={() => setPaletteOpen(false)}
        threads={threads}
        providers={providers}
        onSelectThread={(id) => {
          markThreadRead(id);
          navigateTo('chat', id);
        }}
        onSelectProvider={(id) => {
          setSelectedProviderId(id);
          const prov = providers.find((p) => p.id === id);
          if (prov) {
            const level =
              effortFor(profileFor(prov, profiles), efforts[modelKey(prov)], prov.thinkingLevel) ?? '';
            void saveThreadSettings(activeThreadId, { modelId: prov.id, thinking: level || null });
          }
        }}
        onNewThread={() => startFreshConversation()}
        onSetViewMode={(m) => navigateTo(m, activeThreadId)}
        onSetRightTab={(tab) => { setRightOpen(true); setRightTab(tab); }}
      />

      {newTeam&&<NewTeam threads={workspaceThreads} assistants={assistants} users={users.filter(u=>u.id!==profile?.id)} mode={modeStatus} close={()=>showNewTeam(false)} created={async(id,leader)=>{
        if(leader){await saveThreadSettings(id,{assistantCode:leader});setSelectedAssistant(leader)}
        setThreads(await vcoreApi.listThreads());setSilentTeam(leader?null:id);navigateTo('chat',id);showNewTeam(false);setTeamsOpen(false)
      }}/>}
      <TeamEditModal
        open={teamEditOpen}
        threadId={activeIsTeam ? activeThreadId : null}
        info={teamInfo}
        assistants={assistants}
        users={users.filter((u) => u.id !== profile?.id)}
        threads={workspaceThreads}
        mode={modeStatus}
        onClose={() => setTeamEditOpen(false)}
        onSaved={() => {
          void refreshTeamInfo();
          void refreshThreads();
        }}
        onDeleted={async (deletedId) => {
          setThreads((prev) => prev.filter((t) => t.id !== deletedId));
          if (readLastThread() === deletedId) clearLastThread();
          if (activeThreadId === deletedId) {
            startFreshConversation();
          }
        }}
        onOpenPeople={() => setTeamsOpen(true)}
      />
      <TeamsBoardModal onCreate={()=>{setTeamsOpen(false);showNewTeam(true)}} initialTeam={activeThread?.threadType==='team'?activeThread.id:undefined}
        mode={modeStatus} assistants={activeIsTeam ? channelAssistants : assistants} users={users}
        currentUser={authUser || users[0] || null} unread={unread}
        onOpenTeam={async(id,leader)=>{
          if(leader&&assistants.some(a=>a.code===leader)){setSelectedAssistant(leader);await saveThreadSettings(id,{assistantCode:leader})}
          setThreads(await vcoreApi.listThreads());navigateTo('chat',id);setSilentTeam(id)
        }}
        onChatUser={async (targetUser) => {
          const label = targetUser.displayName?.trim() || targetUser.username || 'User';
          const created = await vcoreApi.createThread({
            title: `DM · ${label}`,
            threadType: 'direct',
            userIds: [targetUser.id],
          });
          setTeamsOpen(false);
          setThreads((prev) => {
            const exists = prev.some((t) => t.id === created.id);
            return exists ? prev.map((t) => (t.id === created.id ? created : t)) : [created, ...prev];
          });
          navigateTo('chat', created.id);
        }}
        onChatAssistant={(code) => {
          setTeamsOpen(false);
          startFreshConversation({ assistantCode: code });
        }}
        onMention={(target) => {
          const token = `@${sanitizeMentionName(target.name)} `;
          const isSameThread = activeThreadId === target.teamId;
          const draftKey = `vcore.draft:${target.teamId}`;
          let base = '';
          if (isSameThread) {
            base = composerText;
          } else {
            try {
              base = window.localStorage.getItem(draftKey) ?? '';
            } catch {
              base = '';
            }
          }
          const sep = base && !/\s$/.test(base) ? ' ' : '';
          const next = `${base}${sep}${token}`;
          try {
            window.localStorage.setItem(draftKey, next);
          } catch {
            // ignore
          }
          setTeamsOpen(false);
          if (target.kind === 'assistant' && target.assistantCode) {
            setSelectedAssistant(target.assistantCode);
          }
          setTeamSlot(TEAM_AGG_SLOT);
          if (teamViewMode !== 'single') changeTeamViewMode('single');
          if (!isSameThread) {
            navigateTo('chat', target.teamId);
          } else {
            setComposerText(next);
          }
          window.requestAnimationFrame(() => {
            const el = document.querySelector<HTMLTextAreaElement>('textarea[data-composer-input]');
            if (!el) return;
            el.focus();
            const len = el.value.length;
            el.setSelectionRange(len, len);
          });
        }}
        open={teamsOpen}
        serverOnline={serverOnline}
        onClose={() => setTeamsOpen(false)}
        onOpenDmThread={async () => {
          setTeamsOpen(false);
          setDmCreateOpen(true);
        }}
        onStartDirectMessage={() => {
          setTeamsOpen(false);
          setDmCreateOpen(true);
        }}
      />

      <LocalFileMenu
        menu={localFileMenu}
        workspacePath={workspaceResolvedPath}
        onClose={() => setLocalFileMenu(null)}
        onOpen={(path) => runLocalFileMenuAction(path, 'open')}
        onReveal={(path) => runLocalFileMenuAction(path, 'reveal')}
        onPreview={(path) => openPreviewFile(path)}
      />

      <NewDirectMessageModal
        open={dmCreateOpen}
        currentUser={authUser || users[0] || null}
        users={users}
        serverOnline={serverOnline}
        onClose={() => setDmCreateOpen(false)}
        onCreated={(created) => {
          setDmCreateOpen(false);
          setThreads((prev) => {
            const exists = prev.some((t) => t.id === created.id);
            return exists ? prev.map((t) => (t.id === created.id ? created : t)) : [created, ...prev];
          });
          navigateTo('chat', created.id);
        }}
        onOpenUsersSettings={() => {
          setSettingsSection('users');
          navigateTo('settings', activeThreadId);
        }}
      />

      <AutomationModal
        open={Boolean(scheduleModalThreadId)}
        initialThreadId={scheduleModalThreadId}
        threads={threads}
        assistants={assistants}
        users={users}
        onClose={() => setScheduleModalThreadId(null)}
        onSaved={() => {
          void refreshScheduledThreads();
        }}
        onNotice={(msg) => toast.info(msg)}
      />

      <NewProfileModal
        open={newProfileOpen}
        snapshot={profilesSnapshot}
        onClose={() => setNewProfileOpen(false)}
        onCreated={setProfilesSnapshot}
        onNotice={(msg) => toast.info(msg)}
      />

      <ManageProfilesModal
        open={manageProfilesOpen}
        snapshot={profilesSnapshot}
        onClose={() => setManageProfilesOpen(false)}
        onRefresh={setProfilesSnapshot}
        onOpenNew={() => setNewProfileOpen(true)}
        onNotice={(msg) => toast.info(msg)}
      />

      <StartupProfilePicker
        open={startupPickerOpen}
        snapshot={profilesSnapshot}
        onContinue={() => setStartupPickerOpen(false)}
        onRefresh={setProfilesSnapshot}
        onOpenNew={() => setNewProfileOpen(true)}
        onNotice={(msg) => toast.info(msg)}
      />

      {clearConfirm && (
        <ConfirmDialog
          variant="danger"
          title={clearConfirm.title}
          message={clearConfirm.message}
          confirmText="Clear"
          onYes={() => clearConfirm.run()}
          onNo={() => setClearConfirm(null)}
        />
      )}

      {embeddedPilotOpen && (
        <PilotBar
          embedded
          onCloseEmbedded={() => setEmbeddedPilotOpen(false)}
          onOpenFullSettings={() => {
            setEmbeddedPilotOpen(false);
            setSettingsSection('pilot');
            navigateTo('settings', activeThreadId);
          }}
        />
      )}

      {serverOnline && modeStatus.mode === 'host' && !authUser && !localStorage.getItem('vcore.accessToken') && (
        <LoginOverlay
          modeStatus={modeStatus}
          onAuthenticated={(u) => {localStorage.setItem('vcore.profileUser',u.id);setAuthUser(u);void vcoreApi.listUsers().then(setUsers)}}
          onSwitchLocal={async () => {
            setModeStatus(await vcoreApi.setMode({ mode: 'local' }));
          }}
        />
      )}
    </div>
    </MusicProvider>
  );
}
